"""암호화된 Garmin 캘린더 메모 등록 스크립트(add_garmin_note.py) 테스트."""
from __future__ import annotations

import base64
import contextlib
import importlib.util
import io
import json
import logging
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

try:
    import cryptography  # noqa: F401
    HAS_CRYPTO = True
except ImportError:
    HAS_CRYPTO = False

ROOT = Path(__file__).resolve().parents[1]
SCRIPT_PATH = ROOT / "garmin-weight" / "scripts" / "add_garmin_note.py"

SPEC = importlib.util.spec_from_file_location("add_garmin_note_tests", SCRIPT_PATH)
add_note = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
sys.modules[SPEC.name] = add_note
SPEC.loader.exec_module(add_note)


class FakeGarminClient:
    """notes는 Garmin에 이미 있는 메모 [(id, 날짜, 제목, 내용)]. 목록에는 실제처럼 내용이 없고 id로 다시 받아야 한다."""

    def __init__(self, notes: tuple = ()) -> None:
        self.calls: list[tuple[str, str, dict]] = []
        self.reads: list[str] = []
        self.notes = list(notes)
        self.client = self

    def connectapi(self, path: str):
        self.reads.append(path)
        if path.startswith("/calendar-service/year/"):
            return {"calendarItems": [{"itemType": "activity", "id": 1, "date": "2030-05-14", "title": "x"},
                                      *({"itemType": "note", "id": i, "date": day, "title": title} for i, day, title, _ in self.notes)]}
        note = next(n for n in self.notes if path == f"/calendar-service/note/{n[0]}")
        return {"id": note[0], "noteName": note[2], "content": note[3], "date": note[1]}

    def post(self, _domain: str, path: str, json=None):
        self.calls.append((path, "POST", json))

    def put(self, _domain: str, path: str, json=None):
        self.calls.append((path, "PUT", json))


@unittest.skipUnless(HAS_CRYPTO, "cryptography not installed")
class AddGarminNoteTests(unittest.TestCase):
    def setUp(self) -> None:
        self.private_pem, self.public_doc = add_note.generate_keypair()

    def test_encrypt_decrypt_round_trip_and_padding(self) -> None:
        payload = {"v": 1, "date": "2026-12-24", "title": "비밀제목", "content": "2.5mg/20클릭/왼"}
        env = add_note.encrypt_note_payload(self.public_doc, payload)
        text = json.dumps(env, ensure_ascii=False)
        for secret in ("비밀제목", "2026-12-24", "2.5mg"):
            self.assertNotIn(secret, text)
        raw_ct = base64.b64decode(env["ct"])
        self.assertEqual((len(raw_ct) - add_note.TAG_BYTES) % add_note.PAD_BLOCK, 0)
        self.assertEqual(payload, add_note.decrypt_note_payload(self.private_pem, env))

        b64_env = base64.b64encode(text.encode("utf-8")).decode("ascii")
        parsed = add_note.parse_envelope_input(b64_env)
        self.assertEqual(payload, add_note.decrypt_note_payload(self.private_pem, parsed))

    def test_wrong_key_and_tampered_ciphertext_fail(self) -> None:
        other_pem, _ = add_note.generate_keypair()
        env = add_note.encrypt_note_payload(self.public_doc, {"date": "2026-12-24", "title": "t", "content": "c"})
        with self.assertRaises(add_note.NoteError):
            add_note.decrypt_note_payload(other_pem, env)
        tampered = {**env, "iv": base64.b64encode(b"\x00" * 12).decode("ascii")}
        with self.assertRaises(add_note.NoteError):
            add_note.decrypt_note_payload(self.private_pem, tampered)

    def test_validate_note_rules(self) -> None:
        ok = add_note.validate_note({"date": "2026-12-24", "title": "  제목  ", "content": "a\r\nb"})
        self.assertEqual(ok, {"date": "2026-12-24", "title": "제목", "content": "a\nb"})
        ok_update = add_note.validate_note({"date": "2026-12-24", "title": "제목", "content": "c", "noteId": 42})
        self.assertEqual(ok_update["noteId"], 42)
        for bad in (
            {"date": "2026-13-01", "title": "t", "content": "c"},
            {"date": "2026-12-24", "title": "   ", "content": "c"},
            {"date": "2026-12-24", "title": "t", "content": "x" * 4001},
            {"date": "2026-12-24", "title": "t", "content": "c", "noteId": 0},
            {"date": "2026-12-24", "title": "t", "content": "c", "noteId": True},
        ):
            with self.subTest(bad=str(bad)[:40]), self.assertRaises(add_note.NoteError):
                add_note.validate_note(bad)

    def test_post_calendar_note_create_and_update(self) -> None:
        client = FakeGarminClient()
        self.assertEqual("created", add_note.post_calendar_note(client, {
            "date": "2026-12-24", "title": "제목", "content": "내용",
        }))
        self.assertEqual(client.calls[0], (
            "/calendar-service/note", "POST", {"noteName": "제목", "content": "내용", "date": "2026-12-24"},
        ))
        self.assertEqual("updated", add_note.post_calendar_note(client, {
            "noteId": 99, "date": "2026-12-24", "title": "제목2", "content": "내용2",
        }))
        self.assertEqual(client.calls[1], (
            "/calendar-service/note/99", "PUT", {"id": 99, "noteName": "제목2", "content": "내용2", "date": "2026-12-24"},
        ))

    def run_main(self, client: FakeGarminClient, payload: dict) -> tuple[int, str]:
        """봉인한 메모로 main을 돌린다. (종료 코드, 출력과 로그)."""
        sync_mod = add_note._load_sync_garmin()
        out = io.StringIO()
        with tempfile.TemporaryDirectory() as tmp:
            key, sealed = Path(tmp) / "note.pem", Path(tmp) / "payload.txt"
            key.write_bytes(self.private_pem)
            sealed.write_text(json.dumps(add_note.encrypt_note_payload(self.public_doc, payload)), encoding="utf-8")
            handler = logging.StreamHandler(out)
            add_note.LOGGER.addHandler(handler)
            try:
                with mock.patch.object(add_note, "_load_sync_garmin", return_value=sync_mod), \
                     mock.patch.object(sync_mod, "build_client", return_value=(client, "token")), \
                     contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
                    code = add_note.main(["--private-key-file", str(key), "--payload-file", str(sealed)])
            finally:
                add_note.LOGGER.removeHandler(handler)
        return code, out.getvalue()

    NOTE = {"v": 1, "date": "2030-05-14", "title": "SECRET_TITLE", "content": "7.5mg/60클릭/복부 왼\nSECRET_MEMO"}

    def test_a_note_that_is_already_there_is_not_created_again(self) -> None:
        # Garmin이 줄바꿈이나 앞뒤 빈칸을 다르게 돌려줘도 같은 메모다.
        there = (7, "2030-05-14", " SECRET_TITLE ", "7.5mg/60클릭/복부 왼\r\nSECRET_MEMO\n")
        client = FakeGarminClient(((5, "2030-05-14", "SECRET_TITLE", "다른 내용"), there))
        code, out = self.run_main(client, self.NOTE)
        self.assertEqual((0, []), (code, client.calls), out)
        self.assertIn("status=duplicate", out)
        self.assertEqual("/calendar-service/year/2030/month/4", client.reads[0])
        for secret in ("SECRET", "2030-05-14", "7.5mg"):
            self.assertNotIn(secret, out)

    def test_a_note_that_differs_in_day_title_or_content_is_created(self) -> None:
        day, title, content = self.NOTE["date"], self.NOTE["title"], self.NOTE["content"]
        for other in ((7, "2030-05-07", title, content), (7, day, "다른 제목", content), (7, day, title, content + "!")):
            with self.subTest(other=other[1:3]):
                client = FakeGarminClient((other,))
                code, out = self.run_main(client, self.NOTE)
                self.assertEqual((0, ["POST"]), (code, [method for _, method, _ in client.calls]), out)
                self.assertIn("status=created", out)

    def test_an_edit_does_not_look_for_duplicates(self) -> None:
        client = FakeGarminClient(((7, "2030-05-14", self.NOTE["title"], self.NOTE["content"]),))
        code, out = self.run_main(client, {**self.NOTE, "noteId": 7})
        self.assertEqual((0, ["PUT"], []), (code, [method for _, method, _ in client.calls], client.reads), out)

    def test_nothing_is_created_when_the_day_cannot_be_read(self) -> None:
        existing = ((7, "2030-05-14", self.NOTE["title"], self.NOTE["content"]),)

        def broken(where: str, answer):
            client = FakeGarminClient(existing)
            real = client.connectapi

            def connectapi(path: str):
                if where not in path:
                    return real(path)
                if isinstance(answer, Exception):
                    raise answer
                return answer

            client.connectapi = connectapi
            return client

        for where, answer in (("/month/", RuntimeError("SECRET_URL")), ("/month/", None), ("/month/", {}),
                              ("/note/", RuntimeError("SECRET_URL")), ("/note/", None)):
            with self.subTest(where=where, answer=type(answer).__name__):
                client = broken(where, answer)
                code, out = self.run_main(client, self.NOTE)
                self.assertEqual((1, []), (code, client.calls), out)
                self.assertIn("status=failed", out)
                self.assertIn("NoteLookupError", out)
                for secret in ("SECRET", "2030-05-14", "7.5mg"):
                    self.assertNotIn(secret, out)

    def test_longest_note_fits_the_payload_limit(self) -> None:
        payload = {"v": 1, "date": "2026-12-24", "title": "가" * 200, "content": "가" * 4000, "noteId": 10**10}
        env = add_note.encrypt_note_payload(self.public_doc, payload)
        text = base64.b64encode(json.dumps(env).encode()).decode()
        self.assertEqual(payload, add_note.decrypt_note_payload(self.private_pem, add_note.parse_envelope_input(text)))

    def test_cli_dry_run_hides_plaintext_and_keygen_blocks_repo_path(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            priv_path = Path(tmp) / "note.pem"
            priv_path.write_bytes(self.private_pem)
            env = add_note.encrypt_note_payload(self.public_doc, {
                "date": "2026-12-24", "title": "절대비공개제목", "content": "2.5mg/20클릭/왼",
            })
            payload_path = Path(tmp) / "payload.txt"
            payload_path.write_text(base64.b64encode(json.dumps(env).encode()).decode(), encoding="utf-8")

            stdout = io.StringIO()
            with contextlib.redirect_stdout(stdout):
                code = add_note.main(["--dry-run", "--private-key-file", str(priv_path), "--payload-file", str(payload_path)])
            self.assertEqual(code, 0)
            out = stdout.getvalue()
            self.assertIn("status=dry_run", out)
            for secret in ("절대비공개제목", "2026-12-24", "2.5mg", "20클릭"):
                self.assertNotIn(secret, out)

            # 저장소 내부에 개인키 생성 시도는 거절한다.
            stdout2 = io.StringIO()
            with contextlib.redirect_stdout(stdout2):
                bad_code = add_note.main([
                    "--keygen",
                    "--private-out", str(ROOT / "tmp-secret-test.pem"),
                    "--public-out", str(Path(tmp) / "pub.json"),
                ])
            self.assertEqual(bad_code, 2)
            self.assertFalse((ROOT / "tmp-secret-test.pem").exists())

    def test_node_webcrypto_encrypts_and_python_decrypts(self) -> None:
        pub_json = json.dumps(self.public_doc)
        payload = {"v": 1, "date": "2026-12-24", "title": "교차검증제목", "content": "3.5mg/28클릭/오른/새 펜"}
        node_code = (
            "const { webcrypto } = require('node:crypto');"
            "const Entry = require('./me/dose/dose-entry.js');"
            "(async () => {"
            "  const env = await Entry.encryptNoteEnvelope(JSON.parse(process.argv[1]), JSON.parse(process.argv[2]), webcrypto);"
            "  process.stdout.write(Entry.encodeEnvelopeBase64(env));"
            "})().catch((e) => { console.error(e); process.exit(1); });"
        )
        proc = subprocess.run(
            ["node", "-e", node_code, pub_json, json.dumps(payload, ensure_ascii=False)],
            cwd=ROOT, capture_output=True, text=True, encoding="utf-8", check=True,
        )
        env = add_note.parse_envelope_input(proc.stdout)
        self.assertEqual(payload, add_note.decrypt_note_payload(self.private_pem, env))

    def test_post_failure_does_not_leak_note_or_exception_message(self) -> None:
        client = FakeGarminClient()
        with mock.patch.object(client, "post", side_effect=RuntimeError("SECRET_TITLE_IN_EXC")):
            with tempfile.TemporaryDirectory() as tmp:
                priv_path = Path(tmp) / "note.pem"
                priv_path.write_bytes(self.private_pem)
                env = add_note.encrypt_note_payload(self.public_doc, {
                    "date": "2026-12-24", "title": "SECRET_TITLE", "content": "SECRET_CONTENT",
                })
                payload_path = Path(tmp) / "payload.txt"
                payload_path.write_text(json.dumps(env), encoding="utf-8")
                sync_mod = add_note._load_sync_garmin()
                stdout = io.StringIO()
                with mock.patch.object(add_note, "_load_sync_garmin", return_value=sync_mod), \
                     mock.patch.object(sync_mod, "build_client", return_value=(client, "token")), \
                     contextlib.redirect_stdout(stdout):
                    code = add_note.main(["--private-key-file", str(priv_path), "--payload-file", str(payload_path)])
                self.assertEqual(code, 1)
                out = stdout.getvalue()
                self.assertIn("status=failed", out)
                self.assertIn("RuntimeError", out)
                for secret in ("SECRET_TITLE", "SECRET_CONTENT", "SECRET_TITLE_IN_EXC"):
                    self.assertNotIn(secret, out)


if __name__ == "__main__":
    unittest.main()
