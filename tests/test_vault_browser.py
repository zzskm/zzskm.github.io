"""잠금 화면(vault/)의 브라우저 테스트 (로컬 서버 + 고정 픽스처).

저장소의 vault/ 코드 파일과 tests/fixtures/vault/site를 임시 폴더에 합쳐서 연다. 실제 금고 파일(vault/keys.json 등)은 읽지 않는다.
여기 나오는 코드와 키는 모두 테스트용이다(tests/fixtures/vault/fixture.json).
Playwright가 없으면 건너뛴다. VAULT_REQUIRE_BROWSER_TESTS=1이면 건너뛰지 않고 실패한다(CI).
"""
from __future__ import annotations

import functools
import http.server
import importlib.util
import json
import os
import re
import shutil
import tempfile
import threading
import unittest
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[1]
FIXTURE_DIR = ROOT / "tests" / "fixtures" / "vault"
FIXTURE = json.loads((FIXTURE_DIR / "fixture.json").read_text(encoding="utf-8"))
CODE_FILES = ("index.html", "vault-core.js", "vault.js", "page.js", "vault.css")
OWNER = FIXTURE["codes"]["owner"]
FAMILY = FIXTURE["codes"]["family"]
PAGE_ME, PAGE_FAMILY = FIXTURE["pages"]
TAB_TTL_MS = 12 * 60 * 60 * 1000

# 보관소(IndexedDB)와 웹 저장소에 무엇이 들어 있는지 그대로 꺼내 본다. 키는 꺼내 보려고 시도한 결과만 적는다.
DUMP_JS = """
async () => {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('zzskm-vault');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const records = await new Promise((resolve, reject) => {
    const request = db.transaction('keys', 'readonly').objectStore('keys').getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const out = [];
  for (const record of records) {
    let exported = 'rejected';
    try {
      await crypto.subtle.exportKey('raw', record.key);
      exported = 'exported';
    } catch (error) {
      exported = 'rejected';
    }
    out.push({
      id: record.id, holder: record.holder, scope: record.scope, kid: record.kid,
      rev: record.rev, slot: record.slot, salt: record.salt, expires: record.expires,
      fields: Object.keys(record).sort(), type: Object.prototype.toString.call(record.key),
      extractable: record.key.extractable, usages: [...record.key.usages], algorithm: record.key.algorithm.name, exported,
    });
  }
  db.close();
  return { records: out, local: { ...localStorage }, session: { ...sessionStorage }, now: Date.now() };
}
"""

# 보관된 기록 하나를 고쳐 쓴다(기한이 지난 키, 번호가 바뀐 키를 만든다).
PATCH_JS = """
async ([id, patch]) => {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('zzskm-vault');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  await new Promise((resolve, reject) => {
    const tx = db.transaction('keys', 'readwrite');
    const store = tx.objectStore('keys');
    const request = store.get(id);
    request.onsuccess = () => store.put({ ...request.result, ...patch });
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}
"""

# 이 모듈이 넣지 않았을 모양의 기록(꺼낼 수 있는 키)을 심는다.
PLANT_JS = """
async (scope) => {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['decrypt']);
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('zzskm-vault');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  await new Promise((resolve, reject) => {
    const tx = db.transaction('keys', 'readwrite');
    tx.objectStore('keys').put({ id: `device:${scope}`, holder: 'device', scope, kid: 1, key, expires: null });
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}
"""


class VaultBrowserTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        required = os.getenv("VAULT_REQUIRE_BROWSER_TESTS") == "1"
        if not importlib.util.find_spec("playwright"):
            if required:
                raise RuntimeError("Playwright is required (VAULT_REQUIRE_BROWSER_TESTS=1)")
            raise unittest.SkipTest("Playwright unavailable")
        from playwright.sync_api import sync_playwright

        class QuietHandler(http.server.SimpleHTTPRequestHandler):
            def log_message(self, *args) -> None:
                pass

        cls.pw = sync_playwright().start()
        executable = os.getenv("BROWSER_EXECUTABLE") or shutil.which("chromium") or cls.pw.chromium.executable_path
        if not Path(executable).exists():
            cls.pw.stop()
            message = f"No browser executable at {executable} (set BROWSER_EXECUTABLE)"
            if required:
                raise RuntimeError(message)
            raise unittest.SkipTest(message)

        # /site: 픽스처 금고가 있는 사이트. /empty: 코드만 있고 금고는 아직 만들지 않은 사이트.
        # 사이트가 서버의 루트가 아닌 폴더에 있어도 되는지도 같이 본다.
        cls.tmp = Path(tempfile.mkdtemp(prefix="vault-browser-"))
        shutil.copytree(FIXTURE_DIR / "site", cls.tmp / "site")
        (cls.tmp / "empty" / "vault").mkdir(parents=True)
        for name in CODE_FILES:
            shutil.copy(ROOT / "vault" / name, cls.tmp / "site" / "vault" / name)
            shutil.copy(ROOT / "vault" / name, cls.tmp / "empty" / "vault" / name)
        # 다른 자리로 옮겨 놓은 묶음. 내용은 그대로지만 열리면 안 된다.
        bundles = cls.tmp / "site" / "vault" / "b"
        shutil.copy(bundles / f"{PAGE_FAMILY['id']}.enc.json", bundles / "movedpage00001.enc.json")

        cls.browser = cls.pw.chromium.launch(executable_path=executable, headless=True)
        # 대기열이 기본값(5)이면 브라우저 테스트를 여럿 함께 돌릴 때 Windows가 연결을 거부해서 페이지 파일이 빠진다.
        http.server.ThreadingHTTPServer.request_queue_size = 128
        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(QuietHandler, directory=str(cls.tmp)))
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.port = cls.server.server_address[1]
        cls.base = f"http://127.0.0.1:{cls.port}"
        (cls.tmp / "site" / "frame.html").write_text(
            f'<!doctype html><meta charset="utf-8"><title>frame</title><iframe id="inner" src="{cls.base}/site/vault/"></iframe>',
            encoding="utf-8")

    @classmethod
    def tearDownClass(cls) -> None:
        cls.browser.close()
        cls.pw.stop()
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def _context(self, width: int = 1100, height: int = 900):
        context = self.browser.new_context(viewport={"width": width, "height": height}, service_workers="block",
                                           locale="ko-KR", color_scheme="light")
        context.set_default_timeout(15000)
        self.addCleanup(context.close)
        return context

    def _page(self, context, path: str | None = None):
        page = context.new_page()
        errors: list[str] = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        self.addCleanup(lambda: self.assertEqual(errors, [], "page errors"))
        if path is not None:
            page.goto(self.base + path)
        return page

    def _enter(self, page, code: str, remember: bool = False) -> None:
        page.locator(".vault-entry__input").fill(code)
        if remember:
            page.locator(".vault-entry__remember input").check()
        page.locator(".vault-entry__submit").click()

    def _wait_text(self, page, selector: str, text: str) -> None:
        page.wait_for_function("([selector, text]) => { const el = document.querySelector(selector); return el && el.textContent.trim() === text; }",
                               arg=[selector, text])

    def _wait_sealed(self, page, fixture_page: dict) -> None:
        self._wait_text(page, "#marker", fixture_page["marker"])

    def _wait_records(self, page, count: int) -> dict:
        page.wait_for_function(f"async (count) => (await ({DUMP_JS})()).records.length === count", arg=count)
        return page.evaluate(DUMP_JS)

    def test_wrong_code_is_refused_and_the_right_code_opens_the_page(self) -> None:
        page = self._page(self._context(), f"/site/vault/?p={PAGE_ME['id']}")
        page.locator(".vault-entry__input").wait_for()
        self.assertEqual(page.title(), "잠긴 페이지")
        self.assertTrue(page.locator("#vault-home").is_visible())
        self.assertFalse(page.locator("#vault-lock").is_visible())

        self._enter(page, "not-the-fixture-code")
        self._wait_text(page, ".vault-entry__message", "코드가 맞지 않습니다.")
        self.assertEqual(page.locator(".vault-entry__input").input_value(), "")
        self.assertEqual(page.locator("#marker").count(), 0)

        self._enter(page, OWNER)
        self._wait_sealed(page, PAGE_ME)
        # 묶음 안의 것이 그대로 돈다: 페이지 안의 스크립트, 파일에서 들어온 스크립트, defer였던 스크립트, 스타일, 그림.
        page.wait_for_function("document.documentElement.dataset.dcl === 'fired'")
        self.assertEqual(page.evaluate("({ ...document.documentElement.dataset })"), {"inline": "ran", "external": "ran", "dcl": "fired"})
        self.assertEqual(page.locator("#out").text_content(), "late-script-ran")
        self.assertEqual(page.evaluate("getComputedStyle(document.getElementById('heading')).color"), "rgb(1, 2, 3)")
        self.assertEqual(page.title(), PAGE_ME["title"])
        self.assertEqual(page.locator("#home").get_attribute("href"), "/index.html")
        page.wait_for_function("document.getElementById('dot').complete && document.getElementById('dot').naturalWidth > 0")
        # 열어 준 화면의 것은 남지 않는다. 주소는 그대로다.
        self.assertEqual(page.locator(".vault, .vault-entry, link[rel=stylesheet]").count(), 0)
        self.assertTrue(page.url.endswith(f"/site/vault/?p={PAGE_ME['id']}"))
        # 여는 화면이 정한 제한(<object> 금지)은 써 넣은 페이지에도 그대로 걸린다.
        blocked = page.evaluate("""() => new Promise((resolve) => {
          document.addEventListener('securitypolicyviolation', (event) => resolve(event.violatedDirective), { once: true });
          const el = document.createElement('object');
          el.data = 'data:text/html,x';
          document.body.append(el);
          setTimeout(() => resolve('not blocked'), 3000);
        })""")
        self.assertEqual(blocked, "object-src")

    def test_list_shows_only_what_the_code_opens(self) -> None:
        page = self._page(self._context(), "/site/vault/")
        page.locator(".vault-entry__input").wait_for()
        self.assertFalse(page.locator("#vault-home").is_visible())
        self._enter(page, FAMILY)
        page.locator(".vault-list__link").first.wait_for()
        self.assertEqual(page.locator(".vault-list__title").all_text_contents(), [PAGE_FAMILY["title"]])
        self.assertEqual(page.locator(".vault-list__scope").count(), 0)
        self.assertNotIn(PAGE_ME["title"], page.content())
        self.assertTrue(page.locator("#vault-lock").is_visible())
        self.assertEqual(page.locator(".vault-entry").count(), 0)

        owner = self._page(self._context(), "/site/vault/")
        owner.locator(".vault-entry__input").wait_for()
        self._enter(owner, OWNER)
        owner.locator(".vault-list__link").first.wait_for()
        self.assertEqual(sorted(owner.locator(".vault-list__title").all_text_contents()), sorted([PAGE_ME["title"], PAGE_FAMILY["title"]]))
        self.assertEqual(owner.locator(".vault-list__summary").all_text_contents(), [PAGE_ME["summary"]])
        # 범위는 이름표로 보인다: me → 개인, family → 가족, trip → 여행.
        self.assertEqual(sorted(owner.locator(".vault-list__scope").all_text_contents()), ["가족", "개인"])
        owner.locator(".vault-list__link", has_text=PAGE_ME["title"]).click()
        self._wait_sealed(owner, PAGE_ME)

    def test_share_link_opens_without_typing_and_leaves_no_code_behind(self) -> None:
        link = f"#k={quote(FAMILY, safe='')}"
        context = self._context()
        page = self._page(context, f"/site/vault/?p={PAGE_FAMILY['id']}{link}")
        self._wait_sealed(page, PAGE_FAMILY)
        # 코드는 주소에서 지워지고 보관소에도 화면에도 남지 않는다. 기기에 12시간 저장된다.
        self.assertEqual(page.evaluate("location.href"), f"{self.base}/site/vault/?p={PAGE_FAMILY['id']}")
        dump = self._wait_records(page, 1)
        self.assertEqual([(record["scope"], record["holder"]) for record in dump["records"]], [("family", "device")])
        self.assertTrue(dump["now"] < dump["records"][0]["expires"] <= dump["now"] + TAB_TTL_MS)
        self.assertEqual(dump["local"], {})
        self.assertEqual(dump["session"], {})
        self.assertNotIn(FAMILY, json.dumps(dump, ensure_ascii=False) + page.content() + page.url)
        # 새로 고쳐도 열려 있고, 코드 없는 새 탭에서도 바로 열린다.
        page.reload()
        self._wait_sealed(page, PAGE_FAMILY)
        other_tab = self._page(context, f"/site/vault/?p={PAGE_FAMILY['id']}")
        self._wait_sealed(other_tab, PAGE_FAMILY)

        # 목록 주소: 그 코드가 여는 범위만 보인다.
        listing = self._page(self._context(), f"/site/vault/{link}")
        listing.locator(".vault-list__link").first.wait_for()
        self.assertEqual(listing.locator(".vault-list__title").all_text_contents(), [PAGE_FAMILY["title"]])
        self.assertEqual(listing.evaluate("location.href"), f"{self.base}/site/vault/")
        self.assertEqual(listing.locator(".vault-entry").count(), 0)

    def test_share_link_works_on_public_data_page(self) -> None:
        context = self._context()
        page = self._page(context, f"/site/app/deep/host.html#k={quote(OWNER, safe='')}")
        page.wait_for_function("document.getElementById('out').textContent !== ''")
        self.assertEqual(json.loads(page.locator("#out").text_content()), FIXTURE["data"]["payload"])
        self.assertEqual(page.evaluate("location.hash"), "")
        self.assertEqual(page.locator("#gate .vault-entry").count(), 0)
        # 새 탭에서 코드 없이 들어와도 12시간 동안 바로 열린다.
        other = self._page(context, "/site/app/deep/host.html")
        other.wait_for_function("document.getElementById('out').textContent !== ''")
        self.assertEqual(json.loads(other.locator("#out").text_content()), FIXTURE["data"]["payload"])

    def test_rev_bump_expires_all_stored_keys_on_next_visit(self) -> None:
        context = self._context()
        page = self._page(context, f"/site/vault/?p={PAGE_FAMILY['id']}#k={quote(FAMILY, safe='')}")
        self._wait_sealed(page, PAGE_FAMILY)
        self.assertEqual(self._wait_records(page, 1)["records"][0]["rev"], 1)

        # 관리자가 키를 삭제해 keys.json의 rev가 2로 올라간 상황을 만든다.
        bumped = json.loads((self.tmp / "site" / "vault" / "keys.json").read_text(encoding="utf-8"))
        bumped["rev"] = 2
        bumped_body = json.dumps(bumped)
        context.route("**/vault/keys.json", lambda route: route.fulfill(status=200, content_type="application/json", body=bumped_body))

        # 다음 접속 시 저장된 키가 모두 지워지고 코드를 다시 묻는다.
        revisit = self._page(context, f"/site/vault/?p={PAGE_FAMILY['id']}")
        self._wait_text(revisit, ".vault-entry__message", "잠금이 바뀌었습니다. 코드를 다시 넣어 주세요.")
        self.assertEqual(revisit.locator("#marker").count(), 0)
        self.assertEqual(self._wait_records(revisit, 0)["records"], [])

    def test_expired_slot_is_refused_and_drops_stored_keys(self) -> None:
        # 만료일이 지난 슬롯을 만든다(테스트용 키로 과거 만료일 서명).
        page = self._page(self._context(), "/site/vault/")
        page.locator(".vault-entry__input").wait_for()
        expired_keys_json = page.evaluate("""async ([code, scopeKeyB64]) => {
          const slot = await VaultCore.createSlot(
            code, 'family',
            { family: { kid: 1, key: VaultCore.fromBase64(scopeKeyB64) } },
            { iterations: VaultCore.MIN_ITERATIONS, expires: '2020-01-01T00:00:00Z' }
          );
          return JSON.stringify({ v: 1, rev: 1, slots: [slot] });
        }""", [FAMILY, FIXTURE["scopes"]["family"]["key"]])

        # 만료된 공유 주소로 접속하면 만료 안내가 나온다.
        ctx1 = self._context()
        ctx1.route("**/vault/keys.json", lambda route: route.fulfill(status=200, content_type="application/json", body=expired_keys_json))
        p1 = self._page(ctx1, f"/site/vault/?p={PAGE_FAMILY['id']}#k={quote(FAMILY, safe='')}")
        self._wait_text(p1, ".vault-entry__message", "만료된 주소입니다. 코드를 넣어 주세요.")
        self.assertEqual(p1.locator("#marker").count(), 0)

        # 만료된 코드를 직접 넣으면 만료 안내가 나온다.
        self._enter(p1, FAMILY)
        self._wait_text(p1, ".vault-entry__message", "만료된 코드입니다.")
        self.assertEqual(p1.locator("#marker").count(), 0)

    def test_share_link_that_does_not_open_the_page_asks_for_a_code(self) -> None:
        # 맞지 않는 코드(예전 주소): 입력 칸과 안내가 나온다. 주소의 코드는 지워진다.
        page = self._page(self._context(), f"/site/vault/?p={PAGE_FAMILY['id']}#k=not-the-fixture-code")
        self._wait_text(page, ".vault-entry__message", "이 주소로는 열 수 없습니다. 코드를 넣어 주세요.")
        self.assertEqual(page.evaluate("location.hash"), "")
        self.assertEqual(page.locator("#marker").count(), 0)
        self._enter(page, FAMILY)
        self._wait_sealed(page, PAGE_FAMILY)

        # 그 코드가 열지 못하는 범위의 페이지는 열리지 않는다.
        other = self._page(self._context(), f"/site/vault/?p={PAGE_ME['id']}#k={quote(FAMILY, safe='')}")
        self._wait_text(other, ".vault-entry__message", "이 코드로는 이 페이지를 열 수 없습니다.")
        self.assertEqual(other.locator("#marker").count(), 0)

        # 이미 열어 둔 기기에서는 예전 주소로 들어와도 그대로 열린다.
        context = self._context()
        first = self._page(context, "/site/vault/")
        first.locator(".vault-entry__input").wait_for()
        self._enter(first, OWNER, remember=True)
        first.locator(".vault-list__link").first.wait_for()
        again = self._page(context, f"/site/vault/?p={PAGE_ME['id']}#k=not-the-fixture-code")
        self._wait_sealed(again, PAGE_ME)
        self.assertEqual(again.evaluate("location.hash"), "")

    def test_without_remember_the_key_stays_in_this_tab(self) -> None:
        context = self._context()
        page = self._page(context, f"/site/vault/?p={PAGE_FAMILY['id']}")
        page.locator(".vault-entry__input").wait_for()
        self._enter(page, FAMILY)
        self._wait_sealed(page, PAGE_FAMILY)
        page.reload()
        self._wait_sealed(page, PAGE_FAMILY)
        # 같은 탭에서 목록으로 가도 열려 있다.
        page.goto(self.base + "/site/vault/")
        page.locator(".vault-list__link").first.wait_for()

        dump = page.evaluate(DUMP_JS)
        self.assertEqual(len(dump["records"]), 1)
        record = dump["records"][0]
        self.assertTrue(record["holder"].startswith("tab:"))
        self.assertEqual(record["holder"], f"tab:{dump['session']['vault.tab']}")
        self.assertTrue(dump["now"] < record["expires"] <= dump["now"] + TAB_TTL_MS)

        # 같은 브라우저의 다른 탭과 새 브라우저에서는 코드를 다시 묻는다.
        other = self._page(context, f"/site/vault/?p={PAGE_FAMILY['id']}")
        other.locator(".vault-entry__input").wait_for()
        self.assertEqual(other.locator("#marker").count(), 0)
        fresh = self._page(self._context(), f"/site/vault/?p={PAGE_FAMILY['id']}")
        fresh.locator(".vault-entry__input").wait_for()

    def test_remember_keeps_the_key_for_other_tabs(self) -> None:
        context = self._context()
        page = self._page(context, "/site/vault/")
        page.locator(".vault-entry__input").wait_for()
        self._enter(page, OWNER, remember=True)
        page.locator(".vault-list__link").first.wait_for()

        other = self._page(context, f"/site/vault/?p={PAGE_ME['id']}")
        self._wait_sealed(other, PAGE_ME)
        dump = other.evaluate(DUMP_JS)
        self.assertEqual([(r["id"], r["holder"], r["expires"]) for r in dump["records"]],
                         [("device:family", "device", None), ("device:me", "device", None)])

    def test_storage_holds_no_code_and_no_exportable_key(self) -> None:
        for remember in (True, False):
            with self.subTest(remember=remember):
                page = self._page(self._context(), "/site/vault/")
                page.locator(".vault-entry__input").wait_for()
                self._enter(page, OWNER, remember=remember)
                page.locator(".vault-list__link").first.wait_for()
                dump = page.evaluate(DUMP_JS)
                self.assertEqual(len(dump["records"]), 2)
                for record in dump["records"]:
                    self.assertEqual(record["fields"], ["expires", "holder", "id", "key", "kid", "rev", "salt", "scope", "slot"])
                    self.assertEqual(record["type"], "[object CryptoKey]")
                    self.assertIs(record["extractable"], False)
                    self.assertEqual(record["usages"], ["decrypt"])
                    self.assertEqual(record["algorithm"], "AES-GCM")
                    self.assertEqual(record["exported"], "rejected")
                self.assertEqual(dump["local"], {})
                if remember:
                    self.assertEqual(dump["session"], {})
                else:
                    self.assertEqual(list(dump["session"]), ["vault.tab"])
                    self.assertRegex(dump["session"]["vault.tab"], r"^[0-9a-f]{24}$")
                # 코드도 범위 키도 보관소, 화면, 주소 어디에도 없다.
                everything = json.dumps(dump, ensure_ascii=False) + page.content() + page.url
                everything += page.evaluate("Array.from(document.querySelectorAll('input')).map((el) => el.value).join('|')")
                for secret in (OWNER, FIXTURE["scopes"]["me"]["key"], FIXTURE["scopes"]["family"]["key"]):
                    self.assertNotIn(secret, everything)

    def test_lock_clears_the_keys_in_every_tab(self) -> None:
        context = self._context()
        page = self._page(context, "/site/vault/")
        page.locator(".vault-entry__input").wait_for()
        self._enter(page, OWNER, remember=True)
        page.locator(".vault-list__link").first.wait_for()
        sealed = self._page(context, f"/site/vault/?p={PAGE_ME['id']}")
        self._wait_sealed(sealed, PAGE_ME)

        page.locator("#vault-lock").click()
        page.locator(".vault-entry__input").wait_for()
        self.assertEqual(page.locator(".vault-list__link").count(), 0)
        self.assertFalse(page.locator("#vault-lock").is_visible())
        # 다른 탭에 열려 있던 잠긴 페이지도 내려가고 코드를 다시 묻는다.
        sealed.locator(".vault-entry__input").wait_for()
        self.assertEqual(sealed.locator("#marker").count(), 0)
        dump = page.evaluate(DUMP_JS)
        self.assertEqual(dump["records"], [])
        self.assertEqual(dump["session"], {})

        # 잠긴 페이지 안에서도 잠글 수 있다(열어 준 화면의 Vault가 남아 있다).
        inner = self._page(context, f"/site/vault/?p={PAGE_FAMILY['id']}")
        inner.locator(".vault-entry__input").wait_for()
        self._enter(inner, FAMILY)
        self._wait_sealed(inner, PAGE_FAMILY)
        inner.locator("#lock").click()
        inner.locator(".vault-entry__input").wait_for()
        dump = inner.evaluate(DUMP_JS)
        self.assertEqual(dump["records"], [])
        self.assertEqual(dump["session"], {})

    def test_expired_replaced_and_foreign_keys_are_dropped(self) -> None:
        context = self._context()
        url = f"/site/vault/?p={PAGE_FAMILY['id']}"
        page = self._page(context, url)
        page.locator(".vault-entry__input").wait_for()
        self._enter(page, FAMILY)
        self._wait_sealed(page, PAGE_FAMILY)
        record = page.evaluate(DUMP_JS)["records"][0]

        # 기한이 지난 키는 다시 열 때 쓰지 않고 지운다.
        page.evaluate(PATCH_JS, [record["id"], {"expires": 1}])
        page.reload()
        page.locator(".vault-entry__input").wait_for()
        self.assertEqual(self._wait_records(page, 0)["records"], [])

        # 범위 키가 바뀐 뒤의 예전 키(번호가 다르다)는 버리고 코드를 다시 받는다.
        self._enter(page, FAMILY, remember=True)
        self._wait_sealed(page, PAGE_FAMILY)
        page.evaluate(PATCH_JS, ["device:family", {"kid": 99}])
        page.reload()
        self._wait_text(page, ".vault-entry__message", "잠금이 바뀌었습니다. 코드를 다시 넣어 주세요.")
        self.assertEqual(self._wait_records(page, 0)["records"], [])

        # 꺼낼 수 있는 키는 이 모듈이 넣은 것이 아니다. 쓰지 않고 지운다.
        page.evaluate(PLANT_JS, "family")
        page.reload()
        page.locator(".vault-entry__input").wait_for()
        self.assertEqual(self._wait_records(page, 0)["records"], [])
        self.assertEqual(page.locator("#marker").count(), 0)

    def test_code_for_another_scope_does_not_open_the_page(self) -> None:
        page = self._page(self._context(), f"/site/vault/?p={PAGE_ME['id']}")
        page.locator(".vault-entry__input").wait_for()
        self._enter(page, FAMILY)
        self._wait_text(page, ".vault-entry__message", "이 코드로는 이 페이지를 열 수 없습니다.")
        self.assertEqual(page.locator("#marker").count(), 0)
        self.assertTrue(page.locator("#vault-lock").is_visible())
        self._enter(page, OWNER)
        self._wait_sealed(page, PAGE_ME)

    def test_empty_vault_bad_address_missing_and_moved_bundle(self) -> None:
        context = self._context()
        page = self._page(context, "/empty/vault/")
        self._wait_text(page, "#vault-status", "아직 잠긴 페이지가 없습니다.")
        self.assertEqual(page.locator(".vault-entry").count(), 0)

        for bad in ("../keys", "UPPERCASE01", "short", "a" * 65, ""):
            with self.subTest(p=bad):
                page.goto(f"{self.base}/site/vault/?p={bad}")
                self._wait_text(page, "#vault-status", "주소가 올바르지 않습니다.")
                self.assertEqual(page.locator(".vault-entry").count(), 0)

        page.goto(f"{self.base}/site/vault/?p=nosuchpage0000")
        self._wait_text(page, "#vault-status", "페이지를 찾을 수 없습니다.")
        self.assertEqual(page.locator(".vault-entry").count(), 0)

        # 묶음 파일을 다른 이름으로 옮겨 놓으면 맞는 키로도 풀리지 않는다.
        page.goto(f"{self.base}/site/vault/?p=movedpage00001")
        page.locator(".vault-entry__input").wait_for()
        self._enter(page, FAMILY)
        self._wait_text(page, "#vault-status", "파일이 손상되어 열 수 없습니다.")
        self.assertEqual(page.locator("#marker").count(), 0)

    def test_network_failure_is_reported(self) -> None:
        page = self._page(self._context())
        page.route("**/vault/keys.json", lambda route: route.abort())
        page.goto(self.base + "/site/vault/")
        self._wait_text(page, "#vault-status", "불러오지 못했습니다. 연결을 확인하고 다시 시도해 주세요.")

        other = self._page(self._context(), f"/site/vault/?p={PAGE_ME['id']}")
        other.locator(".vault-entry__input").wait_for()
        other.route("**/vault/keys.json", lambda route: route.abort())
        self._enter(other, OWNER)
        self._wait_text(other, ".vault-entry__message", "불러오지 못했습니다. 연결을 확인하고 다시 시도해 주세요.")
        self.assertEqual(other.locator(".vault-entry__input").input_value(), "")

    def test_public_page_with_locked_data(self) -> None:
        page = self._page(self._context(), "/site/app/deep/host.html")
        page.locator("#gate .vault-entry__input").wait_for()
        self.assertEqual(page.evaluate("Vault.base"), f"{self.base}/site/vault/")
        self.assertEqual(page.locator("#out").text_content(), "")
        # 그 데이터의 범위를 열지 못하는 코드로는 계속 잠겨 있다.
        self._enter(page, FAMILY)
        page.wait_for_function("Vault.isUnlocked('family')")
        page.locator("#gate .vault-entry__input").wait_for()
        self.assertEqual(page.locator("#out").text_content(), "")
        self._enter(page, OWNER)
        page.wait_for_function("document.getElementById('out').textContent !== ''")
        self.assertEqual(json.loads(page.locator("#out").text_content()), FIXTURE["data"]["payload"])
        self.assertEqual(page.locator("#gate .vault-entry").count(), 0)
        # 다른 자리의 파일 이름으로는 풀리지 않는다(봉투가 사이트 경로에 묶여 있다).
        code = page.evaluate("""async () => {
          const envelope = await (await fetch('../../data/sample.enc.json')).json();
          return Vault.decryptEnvelope(envelope, 'data/other.enc.json').then(() => 'opened', (error) => error.code);
        }""")
        self.assertEqual(code, "damaged")

    def test_refuses_to_run_inside_another_site(self) -> None:
        page = self._page(self._context())
        page.goto(f"http://localhost:{self.port}/site/frame.html")
        frame = page.frame_locator("#inner")
        frame.locator("#vault-status", has_text="다른 사이트 안에서는 열 수 없습니다.").wait_for()
        self.assertEqual(frame.locator(".vault-entry").count(), 0)
        self.assertEqual(frame.locator(".vault-list__link").count(), 0)

    def test_entry_fits_a_phone_screen(self) -> None:
        page = self._page(self._context(width=360, height=740), f"/site/vault/?p={PAGE_ME['id']}")
        page.locator(".vault-entry__input").wait_for()
        sizes = page.evaluate("""() => {
          const box = (selector) => { const r = document.querySelector(selector).getBoundingClientRect(); return { width: r.width, height: r.height, right: r.right }; };
          return {
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            input: box('.vault-entry__input'), submit: box('.vault-entry__submit'), remember: box('.vault-entry__remember'),
            fontSize: parseFloat(getComputedStyle(document.querySelector('.vault-entry__input')).fontSize),
            focused: document.activeElement === document.querySelector('.vault-entry__input'),
          };
        }""")
        self.assertEqual(sizes["overflow"], 0)
        for name in ("input", "submit", "remember"):
            self.assertGreaterEqual(sizes[name]["height"], 44, name)
            self.assertLessEqual(sizes[name]["right"], 360, name)
        self.assertGreaterEqual(sizes["fontSize"], 16)
        self.assertTrue(sizes["focused"])
        # Enter로도 열린다.
        page.locator(".vault-entry__input").fill(OWNER)
        page.keyboard.press("Enter")
        self._wait_sealed(page, PAGE_ME)


if __name__ == "__main__":
    unittest.main()
