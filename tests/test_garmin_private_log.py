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

    def __init__(self, notes: list[dict], fail: tuple[str, ...] = ()) -> None:
        self.notes = notes
        self.fail = fail
        self.paths: list[str] = []

    def connectapi(self, path: str):
        self.paths.append(path)
        if any(path.endswith(f) for f in self.fail):
            raise RuntimeError("down")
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

    def test_unexpected_error_reports_only_the_class(self) -> None:
        with mock.patch.object(sync_garmin._private_log, "update", side_effect=KeyError(TITLE)):
            status, out = self.step(FakeCalendar([]))
        self.assertEqual("error=KeyError", status)
        self.assertNotIn(TITLE, out)


if __name__ == "__main__":
    unittest.main()
