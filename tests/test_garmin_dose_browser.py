"""투약 기록 입력 페이지(me/dose/)를 실제 브라우저로 확인한다.

기록과 메모는 지어낸 것이고, 잠금은 테스트 픽스처의 열쇠로 잠근다. GitHub로 가는 요청은 모두 가로채고 밖으로 나가는 다른 요청은 막는다.
보낸 메모는 일회용 키로 풀어서 실제로 무엇이 나갔는지 본다.

Playwright가 없으면 건너뛴다. GARMIN_REQUIRE_BROWSER_TESTS=1이면 건너뛰지 않고 실패한다(CI).
"""
from __future__ import annotations

import functools
import http.server
import importlib.util
import json
import os
import re
import shutil
import sys
import threading
import unittest
from datetime import date, timedelta
from math import sin
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "garmin-weight" / "scripts"
FIXTURE = json.loads((ROOT / "tests" / "fixtures" / "vault" / "fixture.json").read_text(encoding="utf-8"))
KEYS_JSON = (ROOT / "tests" / "fixtures" / "vault" / "site" / "vault" / "keys.json").read_text(encoding="utf-8")


def _load(name: str):
    spec = importlib.util.spec_from_file_location(f"{name}_for_dose_browser", SCRIPTS / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


sync_garmin, vault_env, add_note = _load("sync_garmin"), _load("vault_envelope"), _load("add_garmin_note")

TODAY = "2030-05-14"
TITLE = "시험 기록"
SETTINGS = {"id": 10, "date": "2030-04-20", "title": "시험 설정", "content": "단계: 5, 7.5, 10\n펜: 30mg"}
DOSES = [
    {"id": 11, "date": "2030-04-23", "title": TITLE, "content": "7.5mg/60클릭/복부 왼/새 펜"},
    {"id": 12, "date": "2030-04-30", "title": TITLE, "content": "7.5mg/60클릭/복부 오른"},
    {"id": 13, "date": "2030-05-07", "title": TITLE, "content": "7.5mg/60클릭/복부 왼\n손으로 적은 글"},
]
NOTES = [SETTINGS, *DOSES]
SENT_CONTENT = "7.5mg/60클릭/복부 오른"  # 위 기록으로 열면 자동으로 채워지는 내용
RUN_URL = "https://github.com/zzskm/feeds/actions/runs/777"
CORS = {"Access-Control-Allow-Origin": "*"}


def run_steps(note: str | None, report: str | None, job: str | None, note_done: str = "2030-05-14T03:01:00Z") -> dict:
    """GitHub 작업 목록 응답. 결과가 None이면 아직 끝나지 않은 것이다."""
    def step(name: str, conclusion: str | None) -> dict:
        return {"name": name, "status": "completed" if conclusion else "queued", "conclusion": conclusion,
                "completed_at": note_done if conclusion else None}

    return {"total_count": 1, "jobs": [{"id": 1, "name": "sync", "status": "completed" if job else "in_progress", "conclusion": job, "steps": [
        step("Set up job", "success"), step("Add calendar note", note), step("Sync Garmin aggregates", note and "success"),
        step("Report a failed note", report)]}]}


RUNNING = run_steps(None, None, None)
SAVED = run_steps("success", "skipped", "success")

# 화면에 남은 글자와 입력값 전체. 숨은 곳도 본다.
TEXTS_JS = """() => [...document.querySelectorAll('.app, .app *')].flatMap((el) => [
  ...[...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.data.trim()),
  'value' in el && typeof el.value === 'string' && el.type !== 'password' ? el.value : '',
]).filter(Boolean)"""

SHOW_TAB_JS = "() => document.dispatchEvent(new Event('visibilitychange'))"


class DosePageBrowserTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        required = os.getenv("GARMIN_REQUIRE_BROWSER_TESTS") == "1"
        for name in ("playwright", "cryptography"):
            if not importlib.util.find_spec(name):
                if required:
                    raise RuntimeError(f"{name} is required (GARMIN_REQUIRE_BROWSER_TESTS=1)")
                raise unittest.SkipTest(f"{name} unavailable")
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
        cls.browser = cls.pw.chromium.launch(executable_path=executable, headless=True)
        http.server.ThreadingHTTPServer.request_queue_size = 128
        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(QuietHandler, directory=str(ROOT)))
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.origin = f"http://127.0.0.1:{cls.server.server_port}"
        cls.private_pem, cls.public_doc = add_note.generate_keypair()
        start = date(2030, 3, 16)
        rows = [{"date": (start + timedelta(days=i)).isoformat(), "weight_kg": round(90 - 0.06 * i + 0.2 * sin(i * 1.3), 2),
                 "weight_measure_count": 1} for i in range(60)]
        cls.summary = {**sync_garmin.build_summary(rows, {"targetWeightKg": 78.0}), "generatedAt": "2030-05-14T00:00:00Z"}

    @classmethod
    def tearDownClass(cls) -> None:
        cls.browser.close()
        cls.pw.stop()
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()

    # --- 도구 -------------------------------------------------------------------

    def seal(self, name: str, payload: dict) -> dict:
        me = FIXTURE["scopes"]["me"]
        return vault_env.encrypt_envelope(vault_env._unb64(me["key"], 32), scope="me", kid=me["kid"], name=name, payload=payload)

    def open_page(self, notes: list | None = NOTES, *, width: int = 390, unlock: bool = True, remember: bool = False, touch: bool = False):
        """페이지를 연다. page.notes(기록), page.reply(저장 요청의 응답), page.jobs(실행 결과)를 바꿔 가며 쓴다.

        page.sent는 보낸 메모를 푼 것, page.looks는 실행 결과를 본 횟수다.
        """
        context = self.browser.new_context(viewport={"width": width, "height": 900}, service_workers="block", timezone_id="Asia/Seoul",
                                           color_scheme="light", reduced_motion="reduce", has_touch=touch)
        self.addCleanup(context.close)
        page = context.new_page()
        errors: list[str] = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.notes, page.sent, page.looks, page.blocked = notes, [], 0, []
        page.generated_at = self.summary["generatedAt"]
        page.reply = {"status": 200, "json": {"workflow_run_id": 777, "run_url": "https://api.github.com/x", "html_url": RUN_URL}}
        page.jobs = RUNNING

        def outside(route) -> None:
            page.blocked.append(route.request.url)
            route.abort()

        def dispatch(route) -> None:
            body = json.loads(route.request.post_data)
            self.assertEqual("main", body["ref"])
            envelope = add_note.parse_envelope_input(body["inputs"]["payload"])
            page.sent.append(add_note.decrypt_note_payload(self.private_pem, envelope))
            route.fulfill(headers=CORS, **page.reply)

        def jobs(route) -> None:
            page.looks += 1
            if page.jobs is None:
                route.fulfill(status=502, headers=CORS, body="bad gateway")
            else:
                route.fulfill(headers=CORS, json=page.jobs)

        page.route(lambda url: not url.startswith(self.origin), outside)
        page.route("https://api.github.com/repos/zzskm/feeds/actions/workflows/garmin_weight_sync.yml/dispatches", dispatch)
        page.route("https://api.github.com/repos/zzskm/feeds/actions/runs/777/jobs*", jobs)
        page.route("**/vault/keys.json", lambda r: r.fulfill(status=200, content_type="application/json", body=KEYS_JSON))
        page.route("**/me/dose/note-key.json", lambda r: r.fulfill(json=self.public_doc))
        page.route("**/me/dose/auth.enc.json", lambda r: r.fulfill(status=404, body="none"))
        page.route("**/garmin-weight/data/private.enc.json", lambda r: r.fulfill(
            json=self.seal("garmin-weight/data/private.enc.json", {"v": 1, "notes": page.notes})))
        page.route("**/garmin-weight/data/summary.json", lambda r: r.fulfill(
            json=self.seal("garmin-weight/data/summary.json", {**self.summary, "generatedAt": page.generated_at})))
        page.add_init_script("localStorage.setItem('me.dose.ghToken', 'fixture-token')")
        page.clock.install(time=f"{TODAY}T12:00:00+09:00")
        page.goto(f"{self.origin}/me/dose/index.html")
        page.wait_for_function("document.getElementById('setupBadge').textContent === '전송 준비됨'")
        page.first_texts = page.evaluate(TEXTS_JS)
        if unlock:
            self.unlock(page, remember=remember)
        self.addCleanup(lambda: self.assertEqual(([], []), (errors, page.blocked), "page errors, outside requests"))
        return page

    def unlock(self, page, remember: bool = False) -> None:
        page.locator("#vaultGateEntry .vault-entry__input").fill(FIXTURE["codes"]["owner"])
        box = page.locator("#vaultGateEntry input[type=checkbox]")
        if box.is_checked() != remember:
            box.set_checked(remember)
        page.locator("#vaultGateEntry .vault-entry__submit").click()
        self.wait_loaded(page)

    def wait_loaded(self, page) -> None:
        page.wait_for_function("/^기록 \\d+건/.test(document.getElementById('vaultLoadMsg').textContent)")

    def send(self, page) -> None:
        before = len(page.sent)
        page.locator("#sendBtn").click()
        self.wait_sent(page, before + 1)

    def wait_sent(self, page, count: int) -> None:
        page.wait_for_function("() => !document.getElementById('sendFeedback').hidden && document.getElementById('sendBtn').textContent !== '암호화 · 전송 중…'")
        self.assertEqual(count, len(page.sent))

    def look(self, page, ms: int = 15_000) -> None:
        """시계를 돌려 실행 결과를 보게 하고 응답이 처리될 때까지 기다린다."""
        before = page.looks
        page.clock.run_for(ms)
        page.wait_for_timeout(150)
        self.assertGreater(page.looks, before)

    def text(self, page, selector: str) -> str:
        return re.sub(r"\s+", " ", page.locator(selector).inner_text()).strip()

    def pen(self, page) -> str:
        return self.text(page, "#vaultStatusGrid .status-item:nth-child(3)")

    def next_day(self, page, days: int = 7) -> None:
        page.clock.fast_forward(days * 86_400_000)

    # --- 2.1 중복 저장 ------------------------------------------------------------

    def test_a_sent_note_cannot_be_sent_again_until_it_changes(self) -> None:
        page = self.open_page()
        self.assertIn("1회분 남음", self.pen(page))
        self.send(page)
        self.assertEqual((TODAY, TITLE, SENT_CONTENT), tuple(page.sent[0][k] for k in ("date", "title", "content")))
        self.assertNotIn("noteId", page.sent[0])
        self.assertTrue(page.locator("#sendBtn").is_disabled())
        self.assertEqual("보냈습니다", self.text(page, "#sendBtn"))
        # 누른 뒤라 마우스가 버튼 위에 있다. 흰 글자가 보이게 바탕색이 남아야 한다.
        page.wait_for_timeout(300)
        self.assertEqual("rgb(109, 40, 217)", page.evaluate("getComputedStyle(document.getElementById('sendBtn')).backgroundColor"))

        # 보낸 메모가 펜과 기록에 바로 들어간다. 한 번 더 빼서 "클릭 부족"이라고 하지는 않는다.
        self.assertIn("0클릭", self.pen(page))
        self.assertFalse(page.locator("#dosePenAfterInfo").is_visible())
        page.locator("#recentNotesWrap summary").click()
        first = page.locator("#recentNotesList li").first
        self.assertIn("반영 전", first.inner_text())
        self.assertEqual(0, first.locator("button").count(), "아직 번호가 없는 메모는 고를 수 없다")

        # 내용을 바꾸면 열리고 같은 날 기록이 있다고 알린다. 되돌리면 다시 잠긴다.
        page.locator("#doseMemo").fill("다른 글")
        self.assertTrue(page.locator("#sendBtn").is_enabled())
        self.assertIn("이미 투약 기록", self.text(page, "#doseScheduleInfo"))
        self.assertEqual(0, page.locator("#doseScheduleInfo button").count())
        page.locator("#doseMemo").fill("")
        self.assertTrue(page.locator("#sendBtn").is_disabled())

    def test_new_data_replaces_the_sent_note_without_doubling_it(self) -> None:
        page = self.open_page()
        self.send(page)
        page.jobs = SAVED
        page.notes = [*NOTES, {"id": 14, "date": TODAY, "title": TITLE, "content": SENT_CONTENT}]
        self.look(page)
        page.wait_for_function("document.getElementById('recentNotesList').textContent.includes('반영 전') === false")
        self.wait_loaded(page)
        self.assertIn("기록 5건", self.text(page, "#vaultLoadMsg"))
        self.assertIn("0클릭", self.pen(page))
        # 새 기록이 추천 부위를 바꿔도 보낸 내용은 그대로라 다시 보낼 수 없다.
        self.assertEqual(SENT_CONTENT, page.locator("#previewContent").input_value())
        self.assertTrue(page.locator("#sendBtn").is_disabled())

    def test_a_refused_request_is_not_counted_as_saved(self) -> None:
        page = self.open_page()
        for status, words in ((401, "만료"), (404, "권한"), (500, "HTTP 500")):
            with self.subTest(status=status):
                page.reply = {"status": status, "json": {}}
                self.send(page)
                self.assertIn(words, self.text(page, "#sendFeedback"))
                self.assertTrue(page.locator("#sendBtn").is_enabled())
                self.assertIn("1회분 남음", self.pen(page))

    # --- 2.2 열어 둔 탭 ------------------------------------------------------------

    def test_a_tab_left_open_moves_to_today(self) -> None:
        page = self.open_page(remember=True)
        page.reply = {"status": 204}
        page.locator("#doseMemo").fill("지난주 글")
        self.send(page)
        page.notes = [*NOTES, {"id": 14, "date": TODAY, "title": TITLE, "content": f"{SENT_CONTENT}\n지난주 글"}]
        self.next_day(page)
        page.evaluate(SHOW_TAB_JS)
        page.wait_for_function("document.querySelector('#recentNotesList')?.textContent.includes('반영 전') === false")
        self.wait_loaded(page)
        self.assertEqual("2030-05-21", page.locator("#noteDate").input_value())
        self.assertFalse(page.locator("#sendFeedback").is_visible())
        self.assertIn("정확히 일치", self.text(page, "#doseScheduleInfo"))
        self.assertEqual("7.5mg/60클릭/복부 왼", page.locator("#previewContent").input_value(), "지난 메모는 비우고 다음 부위로")
        self.send(page)
        self.assertEqual("2030-05-21", page.sent[-1]["date"])

    def test_a_picked_date_stays_and_is_pointed_out(self) -> None:
        page = self.open_page(remember=True)
        page.locator("#dateYesterdayBtn").click()
        self.next_day(page)
        page.evaluate(SHOW_TAB_JS)
        self.assertEqual("2030-05-13", page.locator("#noteDate").input_value())
        self.assertIn("오늘이 아닙니다", self.text(page, "#dateNotice"))
        page.locator("#dateTodayBtn").click()
        self.assertEqual("2030-05-21", page.locator("#noteDate").input_value())
        self.assertFalse(page.locator("#dateNotice").is_visible())

    def test_the_day_is_checked_again_when_sending(self) -> None:
        # 화면을 켜 둔 채 날이 바뀌면 탭이 다시 보이는 일이 없다.
        page = self.open_page(remember=True)
        self.next_day(page, 1)
        page.locator("#sendBtn").click()
        self.assertIn("날짜가 바뀌었습니다", self.text(page, "#sendFeedback"))
        self.assertEqual("2030-05-15", page.locator("#noteDate").input_value())
        self.assertEqual([], page.sent)

    # --- 2.3 수정 모드 -------------------------------------------------------------

    def test_editing_changes_only_the_text_and_leaves_no_trace(self) -> None:
        page = self.open_page()
        page.locator("#recentNotesWrap summary").click()
        page.locator("#recentNotesList li", has_text="새 펜").locator("button").click()
        self.assertEqual(DOSES[0]["content"], page.locator("#previewContent").input_value())
        self.assertFalse(page.locator("#doseMg").is_visible())
        self.assertEqual([True] * 3, page.evaluate("[...document.querySelectorAll('[data-tab]')].map((b) => b.disabled)"))
        self.assertIn("내용을 직접 고칩니다", self.text(page, "#editBanner"))
        self.assertFalse(page.locator("#resetPreviewBtn").is_visible())
        page.locator("#previewContent").fill("7.5mg/60클릭/복부 왼/새 펜\n고친 글")
        self.send(page)
        self.assertEqual((11, "2030-04-23", "7.5mg/60클릭/복부 왼/새 펜\n고친 글"), tuple(page.sent[0][k] for k in ("noteId", "date", "content")))
        # 끝나면 수정하던 메모의 날짜가 새 메모에 남지 않는다.
        self.assertFalse(page.locator("#editBanner").is_visible())
        self.assertTrue(page.locator("#doseMg").is_visible())
        self.assertEqual(TODAY, page.locator("#noteDate").input_value())
        self.assertEqual(SENT_CONTENT, page.locator("#previewContent").input_value())
        self.assertIn("고친 글", page.locator("#recentNotesList").text_content())

    def test_leaving_the_edit_brings_the_new_note_back(self) -> None:
        page = self.open_page()
        page.locator("#doseMemo").fill("쓰던 글")
        page.locator("#recentNotesWrap summary").click()
        page.locator("#recentNotesList li", has_text="손으로 적은 글").locator("button").click()
        page.locator("#cancelEditBtn").click()
        self.assertEqual((TODAY, f"{SENT_CONTENT}\n쓰던 글"),
                         (page.locator("#noteDate").input_value(), page.locator("#previewContent").input_value()))

    # --- 2.4 안내 띠의 버튼 -----------------------------------------------------------

    def test_strip_buttons_work_on_the_first_press_after_typing(self) -> None:
        cases = (
            ("기존 메모 수정", "2030-05-07", "#doseScheduleInfo", lambda page: page.locator("#editBanner").is_visible()),
            ("예정일로", "2030-05-16", "#doseScheduleInfo", lambda page: page.locator("#noteDate").input_value() == TODAY),
            ("새 펜 체크", TODAY, "#dosePenAfterInfo", lambda page: page.locator("#doseNewPen").is_checked()),
        )
        for touch in (False, True):
            for label, day, strip, done in cases:
                with self.subTest(button=label, touch=touch):
                    page = self.open_page(touch=touch)
                    page.locator("#noteDate").fill(day)
                    button = page.locator(f"{strip} button", has_text=label)
                    page.locator("#doseClicks").click()
                    page.keyboard.type("61")
                    button.scroll_into_view_if_needed()
                    box = button.bounding_box()
                    x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
                    if touch:
                        page.touchscreen.tap(x, y)
                    else:
                        page.mouse.click(x, y, delay=30)
                    self.assertTrue(done(page))

    # --- 2.5 저장 결과 --------------------------------------------------------------

    def test_the_page_tells_whether_the_note_was_saved(self) -> None:
        cases = {
            "saved": (SAVED, "Garmin에 저장됐습니다", False),
            # 메모 단계는 실패해도 성공으로 보일 수 있다. 마지막 단계가 알려 준다.
            "masked": (run_steps("success", "failure", "failure"), "저장하지 못했습니다", True),
            "failed": (run_steps("failure", None, None), "저장하지 못했습니다", True),
            "skipped": (run_steps("skipped", "skipped", "failure"), "저장하지 못했습니다", True),
            "collect": (run_steps("success", "skipped", "failure"), "수집은 실패", False),
            "cancelled": (run_steps("success", "skipped", "cancelled"), "아직 확인하지 못했습니다", True),
        }
        for name, (jobs, words, resend) in cases.items():
            with self.subTest(case=name):
                page = self.open_page()
                self.send(page)
                self.assertIn("결과를 확인하는 중", self.text(page, "#sendFeedback"))
                self.assertEqual(RUN_URL, page.locator("#sendFeedback a").get_attribute("href"))
                self.look(page)
                self.assertIn("결과를 확인하는 중", self.text(page, "#sendFeedback"))
                page.jobs = jobs
                self.look(page, 10_000)
                self.assertIn(words, self.text(page, "#sendFeedback"))
                self.assertEqual(int(resend), page.locator("#sendFeedback button").count())
                self.assertEqual(resend, page.locator("#sendBtn").is_enabled())
                self.assertIn("1회분 남음" if "못했습니다" in words and name != "cancelled" else "0클릭", self.pen(page))
                looks = page.looks
                page.clock.run_for(60_000)
                self.assertEqual(looks, page.looks, "결과가 나오면 더 보지 않는다")

    def test_a_failed_note_can_be_sent_again(self) -> None:
        page = self.open_page()
        self.send(page)
        page.jobs = run_steps("success", "failure", "failure")
        self.look(page)
        page.locator("#doseMemo").fill("다른 글")
        page.jobs = SAVED
        page.locator("#sendFeedback button", has_text="다시 보내기").click()
        page.wait_for_function("document.getElementById('sendFeedback').textContent.includes('확인하는 중')")
        self.assertEqual([SENT_CONTENT] * 2, [note["content"] for note in page.sent])
        self.look(page)
        self.assertIn("저장됐습니다", self.text(page, "#sendFeedback"))

    def test_looking_ends_and_says_it_does_not_know(self) -> None:
        for name, jobs in (("still running", RUNNING), ("unreachable", None)):
            with self.subTest(case=name):
                page = self.open_page()
                page.jobs = jobs
                self.send(page)
                for _ in range(40):
                    page.clock.run_for(10_000)
                    page.wait_for_timeout(30)
                    if "아직 확인하지 못했습니다" in self.text(page, "#sendFeedback"):
                        break
                self.assertIn("아직 확인하지 못했습니다", self.text(page, "#sendFeedback"))
                self.assertLessEqual(page.looks, 20)
                looks = page.looks
                page.clock.run_for(120_000)
                self.assertEqual(looks, page.looks)

    def test_no_run_details_still_works_as_before(self) -> None:
        for reply in ({"status": 204}, {"status": 200, "json": {}}, {"status": 200, "body": "not json"}):
            with self.subTest(reply=reply):
                page = self.open_page()
                page.reply = reply
                self.send(page)
                self.assertIn("요청을 보냈습니다", self.text(page, "#sendFeedback"))
                self.assertTrue(page.locator("#sendBtn").is_disabled())
                page.clock.run_for(60_000)
                self.assertEqual(0, page.looks)

    def test_locking_or_leaving_stops_looking(self) -> None:
        for name in ("lock", "leave"):
            with self.subTest(case=name):
                page = self.open_page()
                self.send(page)
                if name == "lock":
                    page.locator("#vaultLockBtn").click()
                else:
                    page.evaluate("window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))")
                    self.assertIn("아직 확인하지 못했습니다", self.text(page, "#sendFeedback"))
                page.clock.run_for(120_000)
                self.assertEqual(0, page.looks)

    # --- 2.6 잠금 -----------------------------------------------------------------

    def test_locking_clears_everything_the_records_filled_in(self) -> None:
        page = self.open_page()
        page.locator("#doseMemo").fill("비밀 글")
        self.send(page)
        page.locator("#vaultLockBtn").click()
        page.locator("#vaultGateEntry .vault-entry__input").wait_for()
        # 제목은 이 브라우저에 기억하는 값이라 남는다.
        left = [text for text in page.evaluate(TEXTS_JS) if text not in page.first_texts and TITLE not in text]
        self.assertEqual([], left)
        self.assertEqual("", page.locator("#doseMg").input_value())
        # 잠겨 있어도 입력과 복사는 쓸 수 있다.
        page.locator("#doseMg").fill("5")
        self.assertIn("5mg/", page.locator("#previewContent").input_value())

    def test_a_lock_elsewhere_keeps_what_was_typed_without_records(self) -> None:
        page = self.open_page(unlock=False)
        page.locator("#doseMg").fill("5")
        page.evaluate("window.dispatchEvent(new CustomEvent('vault:change', { detail: { type: 'lock', local: false } }))")
        self.assertEqual("5", page.locator("#doseMg").input_value())

    # --- 2.8, 2.9 ----------------------------------------------------------------

    def test_words_in_the_memo_do_not_move_the_site(self) -> None:
        page = self.open_page([*NOTES[:-1], {**DOSES[2], "content": "7.5mg/60클릭/복부 왼\n오른팔이 뻐근함"}])
        self.assertIn("직전: 복부 왼 (5월 7일", self.text(page, "#doseSiteRecommend"))

    def test_an_unlikely_dose_or_date_is_asked_once(self) -> None:
        page = self.open_page()
        for field, value, words in (("#doseMg", "75", "75mg"), ("#noteDate", "2031-05-14", "365일 뒤")):
            with self.subTest(value=value):
                before = len(page.sent)
                page.locator(field).fill(value)
                page.locator("#sendBtn").click()
                self.assertIn(words, self.text(page, "#sendFeedback"))
                self.assertEqual((before, "그래도 저장"), (len(page.sent), self.text(page, "#sendBtn")))
                # 고치면 물음이 사라지고, 그대로 한 번 더 누르면 나간다.
                page.locator("#doseMemo").fill(f"고침 {value}")
                self.assertFalse(page.locator("#sendFeedback").is_visible())
                page.locator("#sendBtn").click()
                self.send(page)
                page.locator("#doseMg").fill("7.5")

    def test_touch_targets_and_width(self) -> None:
        for width in (320, 390, 1280):
            page = self.open_page(width=width)
            page.locator("#recentNotesWrap summary").click()
            page.locator("#setupDetails summary").click()
            for tab in ("dose", "inbody", "settings"):
                with self.subTest(width=width, tab=tab):
                    page.locator(f"[data-tab={tab}]").click()
                    small = page.evaluate("""() => [...document.querySelectorAll('.app :is(button, a, summary, input, select, .check-row)')]
                      .filter((el) => el.checkVisibility() && el.type !== 'checkbox' && !el.closest('.vault-entry') && el.getBoundingClientRect().height < 43.5)
                      .map((el) => `${el.id || el.className} ${el.textContent.trim()} ${el.getBoundingClientRect().height}`)""")
                    self.assertEqual([], small)
                    self.assertLessEqual(page.evaluate("document.documentElement.scrollWidth - window.innerWidth"), 0)


if __name__ == "__main__":
    unittest.main()
