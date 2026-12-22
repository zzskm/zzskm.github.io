"""비공개 기록(private_log.py): 암호화, 캘린더 메모 병합, 수집 단계의 공개 출력."""
from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import os
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "garmin-weight" / "scripts"


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


private_log = _load("private_log_for_tests", SCRIPTS / "private_log.py")
sync_garmin = _load("sync_garmin_for_private_log", SCRIPTS / "sync_garmin.py")
FIXTURE = json.loads((ROOT / "tests" / "fixtures" / "garmin_private_log.json").read_text(encoding="utf-8"))
KEY = "test-passphrase"
TITLE = "비밀제목"
CONTENT = "비밀내용 5mg"


class FakeCalendar:
    """월 목록과 메모 내용을 돌려주는 가짜 Garmin. fail에 있는 경로는 예외를 던진다."""

    def __init__(self, notes: list[dict], fail: tuple[str, ...] = (), answers: dict[str, object] | None = None) -> None:
        self.notes = notes
        self.fail = fail
        self.answers = answers or {}  # 이 경로로 끝나는 호출은 적힌 응답을 그대로 돌려준다
        self.paths: list[str] = []

    def connectapi(self, path: str):
        self.paths.append(path)
        if any(path.endswith(f) for f in self.fail):
            raise RuntimeError("down")
        for suffix, answer in self.answers.items():
            if path.endswith(suffix):
                return answer
        if "/note/" in path:
            note_id = int(path.rsplit("/", 1)[1])
            note = next(n for n in self.notes if n["id"] == note_id)
            return {"id": note_id, "noteName": note["title"], "content": note["content"], "date": note["date"]}
        _, year, _, month0 = path.rsplit("/", 3)
        prefix = f"{int(year):04d}-{int(month0) + 1:02d}"
        items = [{"itemType": "note", "id": n["id"], "title": n["title"], "date": n["date"]}
                 for n in self.notes if n["date"].startswith(prefix)]
        items.append({"itemType": "weight", "id": None, "title": None, "date": f"{prefix}-01", "weight": 84000.0})
        return {"calendarItems": items}


def _call(name, fn):
    try:
        return fn(), "ok"
    except RuntimeError:
        return None, "failed"


def _note(note_id: int, day: str, title: str = TITLE, content: str = CONTENT) -> dict:
    return {"id": note_id, "date": day, "title": title, "content": content}


class CryptoTests(unittest.TestCase):
    def test_round_trip_and_padding(self) -> None:
        payload = {"v": 1, "notes": [_note(1, "2030-01-08")]}
        envelope = private_log.encrypt(payload, KEY, iterations=100_000)
        self.assertEqual(payload, private_log.decrypt(envelope, KEY))
        text = json.dumps(envelope, ensure_ascii=False)
        for secret in (TITLE, CONTENT, "2030-01-08"):
            self.assertNotIn(secret, text)
        # 평문을 PAD_BLOCK의 배수로 채워 메모 한두 개의 차이가 크기로 드러나지 않는다(+16은 GCM 태그).
        raw = len(private_log._unb64(envelope["data"])) - 16
        self.assertEqual(0, raw % private_log.PAD_BLOCK)
        two = private_log.encrypt({"v": 1, "notes": [_note(1, "2030-01-08"), _note(2, "2030-01-15")]}, KEY, iterations=100_000)
        self.assertEqual(len(envelope["data"]), len(two["data"]))

    def test_wrong_key_and_bad_envelopes_are_refused(self) -> None:
        envelope = private_log.encrypt({"v": 1, "notes": []}, KEY, iterations=100_000)
        with self.assertRaises(private_log.PrivateLogError):
            private_log.decrypt(envelope, "other")
        for bad in ({**envelope, "v": 2}, {**envelope, "iterations": 1000}, {**envelope, "iterations": True},
                    {**envelope, "salt": "!!"}, [], None):
            with self.subTest(bad=str(bad)[:40]), self.assertRaises(private_log.PrivateLogError):
                private_log.decrypt(bad, KEY)
        with self.assertRaises(private_log.PrivateLogError):
            private_log.encrypt({"v": 1, "notes": []}, "")

    def test_fixture_shared_with_the_page_test_decrypts(self) -> None:
        # tests/garmin_weight_private_log.test.mjs가 같은 픽스처를 WebCrypto로 푼다.
        self.assertEqual(FIXTURE["payload"], private_log.decrypt(FIXTURE["envelope"], FIXTURE["passphrase"]))


class MergeTests(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.path = Path(self.dir.name) / "private.enc.json"

    def stored(self) -> list[dict]:
        return private_log.decrypt(json.loads(self.path.read_text(encoding="utf-8")), KEY)["notes"]

    def run_update(self, client, months, rebuild=False) -> str:
        return private_log.update(self.path, KEY, client, months, _call, rebuild_on_bad_file=rebuild)

    def test_months_cover_the_window_and_the_last_month(self) -> None:
        self.assertEqual([(2026, 11), (2026, 12)], private_log.refresh_months(date(2026, 12, 1), date(2026, 12, 3)))
        self.assertEqual([(2026, 9), (2026, 10), (2026, 11), (2026, 12)],
                         private_log.refresh_months(date(2026, 9, 20), date(2026, 12, 3)))
        self.assertEqual([(2025, 12), (2026, 1)], private_log.refresh_months(date(2026, 1, 2), date(2026, 1, 3)))

    def test_first_run_reads_titles_and_content(self) -> None:
        client = FakeCalendar([_note(7, "2026-12-02")])
        self.assertEqual("updated", self.run_update(client, [(2026, 11), (2026, 12)]))
        self.assertEqual([_note(7, "2026-12-02")], self.stored())
        self.assertIn("/calendar-service/year/2026/month/11", client.paths)  # 12월, 0부터
        self.assertIn("/calendar-service/note/7", client.paths)

    def test_no_notes_creates_no_file(self) -> None:
        self.assertEqual("unchanged", self.run_update(FakeCalendar([]), [(2026, 12)]))
        self.assertFalse(self.path.exists())

    def test_unchanged_notes_leave_the_file_alone(self) -> None:
        client = FakeCalendar([_note(7, "2026-12-02")])
        self.run_update(client, [(2026, 12)])
        before = self.path.read_bytes()
        self.assertEqual("unchanged", self.run_update(client, [(2026, 12)]))
        self.assertEqual(before, self.path.read_bytes(), "a new salt each run would commit noise twice a day")

    def test_edit_move_and_delete_in_refreshed_months(self) -> None:
        self.run_update(FakeCalendar([_note(1, "2026-10-07"), _note(2, "2026-11-25"), _note(3, "2026-12-02")]),
                        [(2026, 10), (2026, 11), (2026, 12)])
        # 10월은 이번에 다시 읽지 않는다. 11월 메모는 지웠고, 12월 메모는 날짜를 옮기고 내용을 고쳤다.
        client = FakeCalendar([_note(3, "2026-12-01", content="고친 내용")])
        self.assertEqual("updated", self.run_update(client, [(2026, 11), (2026, 12)]))
        self.assertEqual([_note(1, "2026-10-07"), _note(3, "2026-12-01", content="고친 내용")], self.stored())

    def test_failed_month_and_failed_content_keep_what_was_there(self) -> None:
        self.run_update(FakeCalendar([_note(2, "2026-11-25"), _note(3, "2026-12-02")]), [(2026, 11), (2026, 12)])
        client = FakeCalendar([_note(3, "2026-12-02", title="새 제목")], fail=("/month/10", "/note/3"))
        self.assertEqual("partial", self.run_update(client, [(2026, 11), (2026, 12)]))
        # 11월은 읽지 못해 그대로, 12월 메모는 제목만 새로 받고 내용은 앞 파일의 것을 쓴다.
        self.assertEqual([_note(2, "2026-11-25"), _note(3, "2026-12-02", title="새 제목")], self.stored())

    # 통째로 빈 월 응답의 모양들. HTTP 204는 None으로 온다.
    BLANK_MONTHS = (None, {}, [], {"calendarItems": None}, {"calendarItems": []}, {"other": 1})

    def test_blank_month_that_had_notes_keeps_them_and_counts_as_failed(self) -> None:
        notes = [_note(1, "2031-04-09"), _note(2, "2031-05-07")]
        for blank in self.BLANK_MONTHS:
            with self.subTest(blank=blank):
                self.path.unlink(missing_ok=True)
                self.run_update(FakeCalendar(notes), [(2031, 4), (2031, 5)])
                # 4월은 빈 응답이고 5월은 메모가 하나 늘었다.
                client = FakeCalendar([*notes, _note(3, "2031-05-14")], answers={"/month/3": blank})
                self.assertEqual("partial", self.run_update(client, [(2031, 4), (2031, 5)]))
                self.assertEqual([*notes, _note(3, "2031-05-14")], self.stored())

    def test_every_month_blank_writes_nothing(self) -> None:
        self.run_update(FakeCalendar([_note(1, "2031-04-09"), _note(2, "2031-05-07")]), [(2031, 4), (2031, 5)])
        before = self.path.read_bytes()
        client = FakeCalendar([], answers={"/month/3": None, "/month/4": None})
        self.assertEqual("failed", self.run_update(client, [(2031, 4), (2031, 5)]))
        self.assertEqual(before, self.path.read_bytes())

    def test_blank_month_without_earlier_notes_is_a_normal_answer(self) -> None:
        self.run_update(FakeCalendar([_note(2, "2031-05-07")]), [(2031, 5)])
        before = self.path.read_bytes()
        for blank in self.BLANK_MONTHS:
            with self.subTest(blank=blank):
                client = FakeCalendar([_note(2, "2031-05-07")], answers={"/month/3": blank})
                self.assertEqual("unchanged", self.run_update(client, [(2031, 4), (2031, 5)]))
                self.assertEqual(before, self.path.read_bytes())

    def test_month_with_other_items_but_no_notes_drops_deleted_notes(self) -> None:
        # 다른 항목(체중)은 왔으므로 목록은 정상이고 메모는 사용자가 지운 것이다.
        self.run_update(FakeCalendar([_note(1, "2031-04-09"), _note(2, "2031-05-07")]), [(2031, 4), (2031, 5)])
        self.assertEqual("updated", self.run_update(FakeCalendar([_note(2, "2031-05-07")]), [(2031, 4), (2031, 5)]))
        self.assertEqual([_note(2, "2031-05-07")], self.stored())

    def test_note_moved_out_of_a_month_that_became_blank_is_not_doubled(self) -> None:
        self.run_update(FakeCalendar([_note(1, "2031-04-30")]), [(2031, 4), (2031, 5)])
        client = FakeCalendar([_note(1, "2031-05-01")], answers={"/month/3": {"calendarItems": []}})
        self.assertEqual("partial", self.run_update(client, [(2031, 4), (2031, 5)]))
        self.assertEqual([_note(1, "2031-05-01")], self.stored())

    def test_failed_read_with_the_same_content_is_partial_not_unchanged(self) -> None:
        notes = [_note(1, "2031-04-09"), _note(2, "2031-05-07")]
        self.run_update(FakeCalendar(notes), [(2031, 4), (2031, 5)])
        before = self.path.read_bytes()
        for fail in (("/month/3",), ("/note/2",)):
            with self.subTest(fail=fail):
                self.assertEqual("partial", self.run_update(FakeCalendar(notes, fail=fail), [(2031, 4), (2031, 5)]))
                self.assertEqual(before, self.path.read_bytes(), "the same content is not written again")

    def test_every_month_failing_writes_nothing(self) -> None:
        self.run_update(FakeCalendar([_note(3, "2026-12-02")]), [(2026, 12)])
        before = self.path.read_bytes()
        self.assertEqual("failed", self.run_update(FakeCalendar([], fail=("/month/11",)), [(2026, 12)]))
        self.assertEqual(before, self.path.read_bytes())

    def test_unreadable_file_is_kept_unless_rebuilding(self) -> None:
        self.path.write_text(json.dumps(private_log.encrypt({"v": 1, "notes": [_note(1, "2026-01-07")]}, "old key",
                                                            iterations=100_000)), encoding="utf-8")
        before = self.path.read_bytes()
        client = FakeCalendar([_note(3, "2026-12-02")])
        self.assertEqual("unreadable", self.run_update(client, [(2026, 12)]))
        self.assertEqual(before, self.path.read_bytes())
        self.assertEqual([], client.paths, "nothing is fetched for a file we will not write")
        self.assertEqual("updated", self.run_update(client, [(2026, 12)], rebuild=True))
        self.assertEqual([_note(3, "2026-12-02")], self.stored())

    def test_items_of_neighbouring_months_are_counted_once(self) -> None:
        class Spill(FakeCalendar):
            def connectapi(self, path):
                value = super().connectapi(path)
                if "/month/" in path:  # 웹 캘린더 달력처럼 앞뒤 달의 날이 섞여 온다
                    value["calendarItems"].append({"itemType": "note", "id": 9, "title": TITLE, "date": "2026-10-31"})
                return value

        client = Spill([_note(9, "2026-10-31"), _note(3, "2026-12-02")])
        self.run_update(client, [(2026, 12)])
        self.assertEqual([3], [n["id"] for n in self.stored()])


class VaultMergeTests(MergeTests):
    """같은 병합 규칙을 운영에서 쓰는 봉투 v2 경로(update_vault)로도 확인한다."""

    VAULT_KEY = bytes(range(32))
    NAME = "garmin-weight/data/private.enc.json"

    def stored(self) -> list[dict]:
        raw = json.loads(self.path.read_text(encoding="utf-8"))
        return private_log._vault.decrypt_envelope(self.VAULT_KEY, raw, name=self.NAME)["notes"]

    def run_update(self, client, months, rebuild=False) -> str:
        return private_log.update_vault(self.path, self.VAULT_KEY, 1, client, months, _call, rebuild_on_bad_file=rebuild)


class SyncStepTests(unittest.TestCase):
    """수집 단계가 공개로 남기는 것: 실행 주석에는 상태 한 단어, 요약의 sync 블록에는 아무것도."""

    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.path = Path(self.dir.name) / "private.enc.json"

    def step(self, client, key: str = KEY, log=None) -> tuple[str, str]:
        log = log or sync_garmin.CallLog()
        stdout = io.StringIO()
        with mock.patch.dict(os.environ, {"PRIVATE_LOG_KEY": key}), contextlib.redirect_stdout(stdout):
            status = sync_garmin.update_private_log(client, self.path, date(2026, 12, 1), date(2026, 12, 3), log)
        return status, stdout.getvalue()

    def test_annotation_says_only_the_status(self) -> None:
        log = sync_garmin.CallLog()
        status, out = self.step(FakeCalendar([_note(3, "2026-12-02")]), log=log)
        self.assertEqual("updated", status)
        self.assertEqual("::notice::garmin private log updated\n", out)
        self.assertEqual({}, log.endpoints, "calendar calls stay out of the public sync block")

    def test_missing_key_skips_without_calls(self) -> None:
        client = FakeCalendar([_note(3, "2026-12-02")])
        status, out = self.step(client, key="")
        self.assertEqual(("skipped", ""), (status, out))
        self.assertEqual([], client.paths)

    def test_stopped_collection_skips(self) -> None:
        log = sync_garmin.CallLog()
        log.stop_reason = sync_garmin.STOP_RATE_LIMITED
        client = FakeCalendar([_note(3, "2026-12-02")])
        status, out = self.step(client, log=log)
        self.assertEqual("skipped", status)
        self.assertEqual([], client.paths)
        self.assertIn("::warning::", out)

    def test_failures_are_warnings_without_values(self) -> None:
        status, out = self.step(FakeCalendar([_note(3, "2026-12-02")], fail=("/note/3",)))
        self.assertEqual("partial", status)
        self.assertEqual("::warning::garmin private log partial\n", out)

        class Broken:
            def connectapi(self, path):
                raise ValueError(TITLE)

        self.path.unlink()
        status, out = self.step(Broken())
        self.assertEqual("failed", status)
        self.assertNotIn(TITLE, out)

    def test_failed_month_with_the_same_notes_is_a_warning(self) -> None:
        notes = [_note(3, "2026-12-02")]
        self.step(FakeCalendar(notes))
        status, out = self.step(FakeCalendar(notes, fail=("/month/10",)))
        self.assertEqual(("partial", "::warning::garmin private log partial\n"), (status, out))

    def test_unexpected_error_reports_only_the_class(self) -> None:
        with mock.patch.object(sync_garmin._private_log, "update", side_effect=KeyError(TITLE)):
            status, out = self.step(FakeCalendar([]))
        self.assertEqual("error=KeyError", status)
        self.assertNotIn(TITLE, out)


class VaultEnvelopeMigrationTests(unittest.TestCase):
    """vault 봉투 v2(vault_envelope.py) 암호화·복호화·JS 호환 및 sync_garmin 전체 암호화 모드."""

    def setUp(self) -> None:
        self.vault = _load("vault_envelope_for_tests", SCRIPTS / "vault_envelope.py")
        self.fixture = json.loads((ROOT / "tests" / "fixtures" / "vault" / "fixture.json").read_text(encoding="utf-8"))
        self.me_key_b64 = self.fixture["scopes"]["me"]["key"]
        self.me_key = self.vault._unb64(self.me_key_b64, 32)
        self.me_kid = self.fixture["scopes"]["me"]["kid"]

    def test_v2_envelope_interoperates_with_vault_core_js(self) -> None:
        import subprocess
        # Python이 만든 봉투 v2를 Node의 vault/vault-core.js가 그대로 풀 수 있어야 한다.
        name = "garmin-weight/data/summary.json"
        payload = {"current": {"weightKg": 81.2}, "memo": "한글 확인"}
        envelope = self.vault.encrypt_envelope(self.me_key, scope="me", kid=self.me_kid, name=name, payload=payload)
        self.assertEqual(payload, self.vault.decrypt_envelope(self.me_key, envelope, name=name))
        # 다른 파일 경로(AAD 불일치)는 거절한다.
        with self.assertRaises(self.vault.VaultEnvelopeError):
            self.vault.decrypt_envelope(self.me_key, envelope, name="garmin-weight/data/other.json")

        script = (
            "const Core = require('./vault/vault-core.js');"
            "const [envJson, keyB64, name] = process.argv.slice(1);"
            "(async () => {"
            "  const key = await Core.importScopeKey(Core.fromBase64(keyB64));"
            "  const out = await Core.decryptEnvelope(key, JSON.parse(envJson), name);"
            "  process.stdout.write(JSON.stringify(out));"
            "})().catch((e) => { console.error(e); process.exit(1); });"
        )
        done = subprocess.run(["node", "-e", script, json.dumps(envelope), self.me_key_b64, name],
                              cwd=ROOT, capture_output=True, text=True, encoding="utf-8", timeout=30)
        self.assertEqual(0, done.returncode, done.stderr)
        self.assertEqual(payload, json.loads(done.stdout))

    def test_private_log_v1_migrates_losslessly_to_v2(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "private.enc.json"
            # 먼저 v1 형식으로 예전 메모를 써 둔다.
            old_note = _note(1, "2026-10-15", title="예전", content="2.5mg")
            path.write_text(json.dumps(private_log.encrypt({"v": 1, "notes": [old_note]}, KEY, iterations=100_000)), encoding="utf-8")

            client = FakeCalendar([_note(2, "2026-12-02", title="새것", content="5mg")])
            status = private_log.update_vault(path, self.me_key, self.me_kid, client, [(2026, 12)], _call,
                                              legacy_passphrase=KEY)
            self.assertEqual("updated", status)
            raw = json.loads(path.read_text(encoding="utf-8"))
            self.assertTrue(self.vault.is_v2_envelope(raw))
            decrypted = self.vault.decrypt_envelope(self.me_key, raw, name="garmin-weight/data/private.enc.json")
            self.assertEqual([1, 2], [n["id"] for n in decrypted["notes"]])

            # 같은 내용으로 다시 돌리면 unchanged다.
            status2 = private_log.update_vault(path, self.me_key, self.me_kid, client, [(2026, 12)], _call)
            self.assertEqual("unchanged", status2)

    def test_sync_garmin_encrypted_mode_round_trip(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            cfg_path = base / "config.json"
            csv_path = base / "daily_metrics.csv"
            csv_enc = base / "daily_metrics.enc.json"
            sum_path = base / "summary.json"
            cfg_path.write_text(json.dumps({"targetWeightKg": 75, "displayName": "테스트"}), encoding="utf-8")
            sync_garmin.write_rows(csv_path, {
                "2026-12-01": {"date": "2026-12-01", "weight_kg": 80.5, "weight_measure_count": 1,
                               "exercise_minutes": 30, "exercise_calories": 200, "activity_count": 1, "steps": 6000},
            })
            env = {self.vault.VAULT_ME_KEY_ENV: self.me_key_b64, self.vault.VAULT_ME_KID_ENV: str(self.me_kid)}
            with mock.patch.dict(os.environ, env, clear=False):
                code = sync_garmin.main([
                    "--skip-garmin",
                    "--config", str(cfg_path),
                    "--output-csv", str(csv_path),
                    "--output-csv-enc", str(csv_enc),
                    "--output-summary", str(sum_path),
                    "--previous-summary", str(sum_path),
                ])
            self.assertEqual(0, code)
            self.assertFalse(csv_enc.exists(), "--skip-garmin leaves the history alone")
            sum_raw = json.loads(sum_path.read_text(encoding="utf-8"))
            self.assertTrue(self.vault.is_v2_envelope(sum_raw))
            self.assertNotIn("80.5", sum_path.read_text(encoding="utf-8"))
            dec_sum = self.vault.decrypt_envelope(self.me_key, sum_raw, name="garmin-weight/data/summary.json")
            self.assertEqual(80.5, dec_sum["current"]["weightKg"])

            # 이력과 config.json을 모두 봉인하고 평문 CSV를 지운 뒤 다시 돌려도 복호화해서 요약이 만들어진다.
            sync_garmin.write_rows_encrypted(csv_enc, sync_garmin.load_existing_rows(csv_path), (self.me_key, self.me_kid))
            enc_before = csv_enc.read_bytes()
            csv_path.unlink()
            enc_cfg = self.vault.encrypt_envelope(self.me_key, scope="me", kid=self.me_kid,
                                                  name="garmin-weight/config.json",
                                                  payload={"targetWeightKg": 75, "displayName": "암호화설정"})
            cfg_path.write_text(json.dumps(enc_cfg), encoding="utf-8")
            with mock.patch.dict(os.environ, env, clear=False):
                code2 = sync_garmin.main([
                    "--skip-garmin",
                    "--config", str(cfg_path),
                    "--output-csv", str(csv_path),
                    "--output-csv-enc", str(csv_enc),
                    "--output-summary", str(sum_path),
                    "--previous-summary", str(sum_path),
                ])
            self.assertEqual(0, code2)
            self.assertFalse(csv_path.exists())
            self.assertEqual(enc_before, csv_enc.read_bytes())
            dec_sum2 = self.vault.decrypt_envelope(self.me_key, json.loads(sum_path.read_text(encoding="utf-8")),
                                                   name="garmin-weight/data/summary.json")
            self.assertEqual(80.5, dec_sum2["current"]["weightKg"])


if __name__ == "__main__":
    unittest.main()
