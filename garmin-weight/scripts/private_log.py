"""Garmin 캘린더 메모로 비공개 기록을 만든다. 저장소에는 암호문만 남는다.

저장소와 Pages는 공개라서 메모의 제목·날짜·내용은 평문으로 어디에도 쓰지 않는다(파일, 요약, 실행 주석, 로그).
지금 형식은 봉투 v2(vault_envelope.py, update_vault)이고, 화면(private-log.js)은 잠금 공용 모듈로 브라우저 안에서 푼다.

예전 형식(버전 1, 비밀번호): 화면은 더 읽지 않는다(2026-12-22). 여기 코드는 오래된 사본을 v2로 옮길 때 쓴다.
모양은 {"v", "kdf": "PBKDF2-SHA256", "iterations", "salt", "iv", "data"}. data는 AES-256-GCM 암호문에
인증 태그를 붙인 것(WebCrypto의 AES-GCM 출력과 같은 배치)이고 base64다. 평문은 {"v": 1, "notes": [...]} JSON을
공백으로 PAD_BLOCK의 배수까지 채운 것이다(파일 크기로 메모 개수가 드러나지 않게).

암호문은 git 기록에 영원히 남는다. 그러므로 보호는 코드(v1은 비밀번호)의 강도가 전부다.
"""

from __future__ import annotations

import base64
import importlib.util
import json
import os
from datetime import date, timedelta
from pathlib import Path
from typing import Any, Callable, NamedTuple

def _load_vault_envelope() -> Any:
    path = Path(__file__).resolve().parent / "vault_envelope.py"
    spec = importlib.util.spec_from_file_location("vault_envelope", path)
    if spec is None or spec.loader is None:
        raise RuntimeError("vault_envelope module not found")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

_vault = _load_vault_envelope()

FORMAT_VERSION = 1
KDF_NAME = "PBKDF2-SHA256"
# 브라우저에서 1초 안쪽으로 풀리고, 비밀번호 대입은 시도마다 그만큼 느리게 하는 값.
KDF_ITERATIONS = 600_000
MIN_ITERATIONS = 100_000
PAD_BLOCK = 512
# 보통 실행은 이번 달과 지난달을 다시 읽는다. 그보다 오래된 메모는 앞 파일의 것을 그대로 잇는다.
REFRESH_DAYS = 31

# 호출 하나: (이름, 인자 없는 함수) → (값, 상태 ok/empty/failed). sync_garmin의 safe_call을 감싼 것을 받는다.
Call = Callable[[str, Callable[[], Any]], tuple[Any, str]]


class PrivateLogError(ValueError):
    """비공개 기록을 읽거나 풀 수 없다. 메시지에 키나 내용을 넣지 않는다."""


def _b64(raw: bytes) -> str:
    return base64.b64encode(raw).decode("ascii")


def _unb64(text: Any) -> bytes:
    if not isinstance(text, str):
        raise PrivateLogError("field is not base64 text")
    try:
        return base64.b64decode(text, validate=True)
    except ValueError as exc:
        raise PrivateLogError("field is not base64 text") from exc


def derive_key(passphrase: str, salt: bytes, iterations: int = KDF_ITERATIONS) -> bytes:
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

    return PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=salt, iterations=iterations).derive(
        passphrase.encode("utf-8"))


def serialize_payload(payload: dict[str, Any]) -> bytes:
    text = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return text + b" " * (-len(text) % PAD_BLOCK)


def encrypt(payload: dict[str, Any], passphrase: str, *, iterations: int = KDF_ITERATIONS,
            salt: bytes | None = None, iv: bytes | None = None) -> dict[str, Any]:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    if not passphrase:
        raise PrivateLogError("empty key")
    salt = salt if salt is not None else os.urandom(16)
    iv = iv if iv is not None else os.urandom(12)
    data = AESGCM(derive_key(passphrase, salt, iterations)).encrypt(iv, serialize_payload(payload), None)
    return {"v": FORMAT_VERSION, "kdf": KDF_NAME, "iterations": iterations, "salt": _b64(salt), "iv": _b64(iv),
            "data": _b64(data)}


def decrypt(envelope: Any, passphrase: str) -> dict[str, Any]:
    from cryptography.exceptions import InvalidTag
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    if not isinstance(envelope, dict) or envelope.get("v") != FORMAT_VERSION or envelope.get("kdf") != KDF_NAME:
        raise PrivateLogError("unknown format")
    iterations = envelope.get("iterations")
    if not isinstance(iterations, int) or isinstance(iterations, bool) or iterations < MIN_ITERATIONS:
        raise PrivateLogError("bad iterations")
    key = derive_key(passphrase, _unb64(envelope.get("salt")), iterations)
    try:
        plain = AESGCM(key).decrypt(_unb64(envelope.get("iv")), _unb64(envelope.get("data")), None)
    except InvalidTag as exc:
        raise PrivateLogError("wrong key or damaged file") from exc
    try:
        payload = json.loads(plain.decode("utf-8"))
    except ValueError as exc:
        raise PrivateLogError("damaged payload") from exc
    if not isinstance(payload, dict) or not isinstance(payload.get("notes"), list):
        raise PrivateLogError("damaged payload")
    return payload


def months_between(start: date, end: date) -> list[tuple[int, int]]:
    months = []
    year, month = start.year, start.month
    while (year, month) <= (end.year, end.month):
        months.append((year, month))
        year, month = (year + 1, 1) if month == 12 else (year, month + 1)
    return months


def refresh_months(window_start: date, today: date) -> list[tuple[int, int]]:
    """다시 읽을 달. 수집 창(backfill이면 더 길다)과 최근 REFRESH_DAYS를 모두 덮는다."""
    return months_between(min(window_start, today - timedelta(days=REFRESH_DAYS)), today)


def _note_from_item(item: dict[str, Any]) -> dict[str, Any] | None:
    note_id, day = item.get("id"), item.get("date")
    if str(item.get("itemType")).lower() != "note" or not isinstance(note_id, int) or isinstance(note_id, bool):
        return None
    if not isinstance(day, str):
        return None
    try:
        day = date.fromisoformat(day[:10]).isoformat()
    except ValueError:
        return None
    title = item.get("title") if isinstance(item.get("title"), str) else ""
    return {"id": note_id, "date": day, "title": title, "content": None}


class FetchResult(NamedTuple):
    notes: dict[int, dict[str, Any]]
    months_ok: set[tuple[int, int]]
    months_failed: int
    content_failed: int


def _note_month(note: Any) -> tuple[int, int] | None:
    try:
        return int(note["date"][:4]), int(note["date"][5:7])
    except (KeyError, TypeError, ValueError):
        return None


def fetch_notes(client: Any, months: list[tuple[int, int]], call: Call,
                previous: list[dict[str, Any]] | None = None) -> FetchResult:
    """달마다 캘린더를 읽어 메모를 모은다. 목록에는 내용이 없어 메모마다 한 번 더 받는다(probe 2026-12-03).

    previous(앞 파일의 메모)에 메모가 있던 달인데 목록이 통째로 비었거나 없으면 일시적인 빈 응답으로 보고 그 달을
    실패로 센다. 다른 항목은 왔는데 메모만 없으면 사용자가 지운 것이므로 읽은 달이다.
    """
    months_with_notes = {_note_month(note) for note in previous or []}
    notes: dict[int, dict[str, Any]] = {}
    months_ok: set[tuple[int, int]] = set()
    months_failed = content_failed = 0
    for year, month in months:
        path = f"/calendar-service/year/{year}/month/{month - 1}"  # 웹 캘린더처럼 월은 0부터
        value, status = call("calendar_month", lambda path=path: client.connectapi(path))
        if status == "failed":
            months_failed += 1
            continue
        items = value.get("calendarItems") if isinstance(value, dict) else None
        if not isinstance(items, list):
            items = []
        if not items and (year, month) in months_with_notes:
            months_failed += 1
            continue
        months_ok.add((year, month))
        for item in items:
            note = _note_from_item(item) if isinstance(item, dict) else None
            # 앞뒤 달의 날이 목록에 섞여 올 수 있다. 그 날은 그 달을 읽을 때 센다.
            if note is not None and _note_month(note) == (year, month):
                notes[note["id"]] = note
    for note in notes.values():
        path = f"/calendar-service/note/{note['id']}"
        value, status = call("calendar_note", lambda path=path: client.connectapi(path))
        if status == "failed" or not isinstance(value, dict):
            content_failed += 1
            continue
        if isinstance(value.get("noteName"), str):
            note["title"] = value["noteName"]
        note["content"] = value.get("content") if isinstance(value.get("content"), str) else ""
    return FetchResult(notes, months_ok, months_failed, content_failed)


def merge_notes(previous: list[dict[str, Any]], fetched: FetchResult) -> list[dict[str, Any]]:
    """다시 읽은 달은 받은 것으로 바꾸고(지운 메모는 빠진다), 못 읽은 달과 오래된 달은 앞 파일의 것을 남긴다."""
    previous_by_id = {n.get("id"): n for n in previous if isinstance(n, dict)}
    merged: dict[int, dict[str, Any]] = {}
    for note in previous_by_id.values():
        month = _note_month(note)
        if month is not None and month not in fetched.months_ok:
            merged[note["id"]] = note
    for note_id, note in fetched.notes.items():
        if note["content"] is None:
            # 내용을 못 받았다. 앞 파일에 같은 메모가 있으면 그 내용을 쓴다.
            note = {**note, "content": (previous_by_id.get(note_id) or {}).get("content")}
        merged[note_id] = note
    return sorted(merged.values(), key=lambda n: (n["date"], n["id"]))


def _read_status(fetched: FetchResult, complete: str) -> str:
    """빠짐없이 읽었으면 complete, 못 읽은 달이나 내용이 있으면 partial."""
    return complete if fetched.months_failed == 0 and fetched.content_failed == 0 else "partial"


def update(path: Path, passphrase: str, client: Any, months: list[tuple[int, int]], call: Call,
           rebuild_on_bad_file: bool = False) -> str:
    """파일을 고친다. 돌려주는 상태: updated, unchanged, partial, failed, unreadable. 상태에는 개수나 날짜를 넣지 않는다."""
    previous: dict[str, Any] | None = None
    if path.exists():
        try:
            previous = decrypt(json.loads(path.read_text(encoding="utf-8")), passphrase)
        except (PrivateLogError, ValueError):
            # 키가 바뀌었거나 파일이 상했다. 보통 실행은 지난 기록을 잃지 않게 손대지 않는다.
            # 사람이 시킨 backfill(긴 창)이면 받은 달로 새로 만든다: 키를 바꾼 뒤 기록을 다시 쌓는 길이다.
            if not rebuild_on_bad_file:
                return "unreadable"
    previous_notes = previous["notes"] if previous else []
    fetched = fetch_notes(client, months, call, previous_notes)
    if not fetched.months_ok:
        return "failed"
    notes = merge_notes(previous_notes, fetched)
    payload = {"v": FORMAT_VERSION, "notes": notes}
    if previous is not None and serialize_payload(previous) == serialize_payload(payload):
        return _read_status(fetched, "unchanged")
    if previous is None and not notes and not path.exists():
        return _read_status(fetched, "unchanged")  # 메모가 없으면 빈 파일을 만들지 않는다
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(encrypt(payload, passphrase), indent=1) + "\n", encoding="utf-8")
    return _read_status(fetched, "updated")


def update_vault(path: Path, key_bytes: bytes, kid: int, client: Any, months: list[tuple[int, int]], call: Call,
                 *, name: str = "garmin-weight/data/private.enc.json", scope: str = "me",
                 legacy_passphrase: str = "", rebuild_on_bad_file: bool = False) -> str:
    """봉투 v2(vault) 형식으로 비공개 기록을 갱신한다. 기존 파일이 v1이면 legacy_passphrase로 읽어 v2로 옮긴다."""
    previous: dict[str, Any] | None = None
    was_v1 = False
    if path.exists():
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            if _vault.is_v2_envelope(raw):
                previous = _vault.decrypt_envelope(key_bytes, raw, name=name)
                if not isinstance(previous.get("notes"), list):
                    raise PrivateLogError("damaged payload")
            elif legacy_passphrase:
                previous = decrypt(raw, legacy_passphrase)
                was_v1 = True
            else:
                raise PrivateLogError("legacy v1 file without legacy passphrase")
        except (PrivateLogError, _vault.VaultEnvelopeError, ValueError):
            if not rebuild_on_bad_file:
                return "unreadable"
    previous_notes = previous["notes"] if previous else []
    fetched = fetch_notes(client, months, call, previous_notes)
    if not fetched.months_ok:
        return "failed"
    notes = merge_notes(previous_notes, fetched)
    payload = {"v": FORMAT_VERSION, "notes": notes}
    if not was_v1 and previous is not None and serialize_payload(previous) == serialize_payload(payload):
        return _read_status(fetched, "unchanged")
    if previous is None and not notes and not path.exists():
        return _read_status(fetched, "unchanged")
    path.parent.mkdir(parents=True, exist_ok=True)
    envelope = _vault.encrypt_envelope(key_bytes, scope=scope, kid=kid, name=name, payload=payload)
    path.write_text(json.dumps(envelope, indent=1) + "\n", encoding="utf-8")
    return _read_status(fetched, "updated")
