#!/usr/bin/env python3
"""암호화된 Garmin 캘린더 메모를 복호화해 Garmin Connect에 등록한다.

브라우저(`me/dose/`)가 공개키(RSA-OAEP-256 + AES-256-GCM)로 봉인해 보낸 payload를
GitHub Actions 시크릿(`GARMIN_NOTE_PRIVATE_KEY`)으로 풀어 캘린더 메모로 저장한다.

공개 로그 규칙: 제목·내용·날짜·예외 메시지 원문은 어디에도 남기지 않는다.
오직 상태 단어, 인증 방식, 예외 클래스와 HTTP 상태만 출력한다.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import importlib.util
import json
import logging
import os
import sys
from datetime import date
from pathlib import Path
from typing import Any

LOGGER = logging.getLogger("garmin_weight")

FORMAT_VERSION = 1
ALG = "RSA-OAEP-256+A256GCM"
AAD = b"zzskm-garmin-note/v1/RSA-OAEP-256+A256GCM"
AES_KEY_BYTES = 32
IV_BYTES = 12
TAG_BYTES = 16
PAD_BLOCK = 512
# 내용 4000자가 전부 한글이면 base64 봉투가 약 23,000자다.
MAX_PAYLOAD_CHARS = 32_768
MAX_TITLE_CHARS = 200
MAX_CONTENT_CHARS = 4_000

PRIVATE_KEY_ENV = "GARMIN_NOTE_PRIVATE_KEY"
PAYLOAD_ENV = "GARMIN_NOTE_PAYLOAD"


class NoteError(ValueError):
    """암호문이나 메모 입력을 쓸 수 없다. 메시지에 키나 내용을 넣지 않는다."""


def _load_sync_garmin() -> Any:
    path = Path(__file__).resolve().parent / "sync_garmin.py"
    spec = importlib.util.spec_from_file_location("sync_garmin", path)
    if spec is None or spec.loader is None:
        raise RuntimeError("sync_garmin module not found")
    module = importlib.util.module_from_spec(spec)
    sys.modules.setdefault("sync_garmin", module)
    spec.loader.exec_module(module)
    return module


def _b64(raw: bytes) -> str:
    return base64.b64encode(raw).decode("ascii")


def _unb64(text: Any, length: int | None = None) -> bytes:
    if not isinstance(text, str) or not text:
        raise NoteError("field is not base64 text")
    try:
        raw = base64.b64decode(text, validate=True)
    except ValueError as exc:
        raise NoteError("field is not base64 text") from exc
    if length is not None and len(raw) != length:
        raise NoteError("bad byte length")
    return raw


def _pad_json(payload: dict[str, Any], block: int = PAD_BLOCK) -> bytes:
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    target = max(1, (len(text) + block - 1) // block) * block
    return text + b" " * (target - len(text))


def generate_keypair() -> tuple[bytes, dict[str, Any]]:
    """RSA-2048 키 쌍을 만든다. (PKCS8 PEM 개인키 바이트, 브라우저용 공개키 JSON)."""
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa

    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private_pem = private_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )
    spki = private_key.public_key().public_bytes(
        encoding=serialization.Encoding.DER,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    kid = hashlib.sha256(spki).hexdigest()[:8]
    public_doc = {
        "v": FORMAT_VERSION,
        "alg": ALG,
        "kid": kid,
        "spki": _b64(spki),
    }
    return private_pem, public_doc


def encrypt_note_payload(public_doc: dict[str, Any], payload: dict[str, Any], *,
                         aes_key: bytes | None = None, iv: bytes | None = None) -> dict[str, Any]:
    """공개키 JSON으로 메모 payload를 하이브리드 암호화한다(테스트·로컬 CLI용)."""
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    if not isinstance(public_doc, dict) or public_doc.get("v") != FORMAT_VERSION or public_doc.get("alg") != ALG:
        raise NoteError("unsupported public key format")
    spki = _unb64(public_doc.get("spki"))
    public_key = serialization.load_der_public_key(spki)
    key_bytes = aes_key if aes_key is not None else os.urandom(AES_KEY_BYTES)
    iv_bytes = iv if iv is not None else os.urandom(IV_BYTES)
    if len(key_bytes) != AES_KEY_BYTES or len(iv_bytes) != IV_BYTES:
        raise NoteError("bad key or iv length")
    ct = AESGCM(key_bytes).encrypt(iv_bytes, _pad_json(payload), AAD)
    ek = public_key.encrypt(
        key_bytes,
        padding.OAEP(mgf=padding.MGF1(algorithm=hashes.SHA256()), algorithm=hashes.SHA256(), label=None),
    )
    envelope: dict[str, Any] = {
        "v": FORMAT_VERSION,
        "alg": ALG,
        "ek": _b64(ek),
        "iv": _b64(iv_bytes),
        "ct": _b64(ct),
    }
    kid = public_doc.get("kid")
    if isinstance(kid, str) and kid:
        envelope["kid"] = kid
    return envelope


def parse_envelope_input(raw_text: str) -> dict[str, Any]:
    """raw JSON 문자열 또는 base64 인코딩된 JSON 문자열을 봉투 dict로 읽는다."""
    text = (raw_text or "").strip()
    if not text:
        raise NoteError("empty payload")
    if len(text) > MAX_PAYLOAD_CHARS:
        raise NoteError("payload too large")
    if not text.startswith("{"):
        try:
            text = base64.b64decode(text, validate=True).decode("utf-8")
        except (ValueError, UnicodeDecodeError) as exc:
            raise NoteError("payload is not valid json or base64") from exc
    try:
        envelope = json.loads(text)
    except ValueError as exc:
        raise NoteError("payload json is invalid") from exc
    if not isinstance(envelope, dict):
        raise NoteError("envelope must be an object")
    return envelope


def decrypt_note_payload(private_pem: bytes | str, envelope: Any) -> dict[str, Any]:
    """RSA-OAEP-256 + AES-256-GCM 봉투를 개인키 PEM으로 복호화한다."""
    from cryptography.exceptions import InvalidTag
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    if not isinstance(envelope, dict):
        raise NoteError("envelope must be an object")
    if envelope.get("v") != FORMAT_VERSION or envelope.get("alg") != ALG:
        raise NoteError("unsupported envelope format")
    ek = _unb64(envelope.get("ek"))
    iv = _unb64(envelope.get("iv"), IV_BYTES)
    ct = _unb64(envelope.get("ct"))
    if len(ct) <= TAG_BYTES:
        raise NoteError("damaged ciphertext")
    pem_bytes = private_pem.encode("utf-8") if isinstance(private_pem, str) else private_pem
    try:
        private_key = serialization.load_pem_private_key(pem_bytes, password=None)
    except (ValueError, TypeError) as exc:
        raise NoteError("private key unreadable") from exc
    try:
        aes_key = private_key.decrypt(
            ek,
            padding.OAEP(mgf=padding.MGF1(algorithm=hashes.SHA256()), algorithm=hashes.SHA256(), label=None),
        )
    except ValueError as exc:
        raise NoteError("failed to unwrap key") from exc
    if len(aes_key) != AES_KEY_BYTES:
        raise NoteError("bad unwrapped key length")
    try:
        plain = AESGCM(aes_key).decrypt(iv, ct, AAD)
    except InvalidTag as exc:
        raise NoteError("wrong key or tampered ciphertext") from exc
    try:
        payload = json.loads(plain.decode("utf-8"))
    except (ValueError, UnicodeDecodeError) as exc:
        raise NoteError("damaged payload json") from exc
    if not isinstance(payload, dict):
        raise NoteError("payload must be an object")
    return payload


def validate_note(payload: Any) -> dict[str, Any]:
    """복호화한 메모 필드를 엄격히 확인한다."""
    if not isinstance(payload, dict):
        raise NoteError("note must be an object")
    day_raw = payload.get("date")
    if not isinstance(day_raw, str):
        raise NoteError("date must be YYYY-MM-DD")
    try:
        canonical = date.fromisoformat(day_raw).isoformat() == day_raw
    except ValueError:
        canonical = False
    if not canonical:
        raise NoteError("date must be YYYY-MM-DD")

    title_raw = payload.get("title")
    if not isinstance(title_raw, str):
        raise NoteError("title must be text")
    title = title_raw.strip()
    if not title or len(title) > MAX_TITLE_CHARS:
        raise NoteError("title length out of range")

    content_raw = payload.get("content", "")
    if not isinstance(content_raw, str):
        raise NoteError("content must be text")
    content = content_raw.replace("\r\n", "\n").strip()
    if len(content) > MAX_CONTENT_CHARS:
        raise NoteError("content too long")

    note_id = payload.get("noteId")
    if note_id is not None:
        if isinstance(note_id, bool) or not isinstance(note_id, int) or note_id < 1:
            raise NoteError("noteId must be a positive integer")

    result: dict[str, Any] = {"date": day_raw, "title": title, "content": content}
    if note_id is not None:
        result["noteId"] = note_id
    return result


def post_calendar_note(client: Any, note: dict[str, Any]) -> str:
    """Garmin Connect 캘린더 메모를 생성(POST)하거나 수정(PUT)한다. 반환값: created | updated."""
    note_id = note.get("noteId")
    body: dict[str, Any] = {
        "noteName": note["title"],
        "content": note["content"],
        "date": note["date"],
    }
    if note_id is not None:
        body["id"] = note_id
        # connectapi는 GET 전용이다. 쓰기는 라이브러리처럼 안쪽 클라이언트의 post·put을 쓴다.
        client.client.put("connectapi", f"/calendar-service/note/{note_id}", json=body)
        return "updated"
    client.client.post("connectapi", "/calendar-service/note", json=body)
    return "created"


def _is_inside_repo(path: Path, repo_root: Path) -> bool:
    try:
        path.resolve().relative_to(repo_root.resolve())
        return True
    except ValueError:
        return False


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Decrypt and post a Garmin calendar note.")
    parser.add_argument("--keygen", action="store_true", help="Generate an RSA-2048 keypair for browser->Actions encryption.")
    parser.add_argument("--private-out", default=None, help="With --keygen, write PEM private key here (must be outside repo).")
    parser.add_argument("--public-out", default=None, help="With --keygen, write public key JSON here.")
    parser.add_argument("--payload-file", default=None, help="File holding the encrypted envelope JSON or base64.")
    parser.add_argument("--payload-env", default=PAYLOAD_ENV, help=f"Env var holding the encrypted envelope (default: {PAYLOAD_ENV}).")
    parser.add_argument("--private-key-file", default=None, help=f"PEM file instead of {PRIVATE_KEY_ENV} env var.")
    parser.add_argument("--token-dir", default=os.getenv("GARMIN_TOKEN_DIR") or None,
                        help="Directory holding garminconnect tokens.")
    parser.add_argument("--dry-run", action="store_true", help="Decrypt and validate only; do not contact Garmin.")
    parser.add_argument("--log-level", default=os.getenv("LOG_LEVEL", "INFO"))
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    sync_garmin = _load_sync_garmin()
    sync_garmin.configure_logging(args.log_level)

    if args.keygen:
        if not args.private_out or not args.public_out:
            sync_garmin.annotate("error", "--keygen requires --private-out and --public-out")
            return 2
        repo_root = Path(__file__).resolve().parents[2]
        private_path = Path(args.private_out)
        if _is_inside_repo(private_path, repo_root):
            sync_garmin.annotate("error", "private key must be written outside the repository")
            return 2
        private_pem, public_doc = generate_keypair()
        private_path.parent.mkdir(parents=True, exist_ok=True)
        private_path.write_bytes(private_pem)
        try:
            os.chmod(private_path, 0o600)
        except OSError:
            pass
        public_path = Path(args.public_out)
        public_path.parent.mkdir(parents=True, exist_ok=True)
        public_path.write_text(json.dumps(public_doc, indent=2) + "\n", encoding="utf-8")
        print(f"generated kid={public_doc['kid']}; private={private_path} public={public_path}")
        return 0

    if args.private_key_file:
        try:
            private_pem: str | bytes = Path(args.private_key_file).read_bytes()
        except OSError:
            sync_garmin.annotate("error", "garmin note private key unreadable")
            return 1
    else:
        env_pem = os.environ.get(PRIVATE_KEY_ENV, "").strip()
        if not env_pem:
            sync_garmin.annotate("error", f"garmin note missing {PRIVATE_KEY_ENV}")
            return 1
        private_pem = env_pem

    if args.payload_file:
        try:
            raw_payload = Path(args.payload_file).read_text(encoding="utf-8")
        except OSError:
            sync_garmin.annotate("error", "garmin note payload file unreadable")
            return 1
    else:
        raw_payload = os.environ.get(args.payload_env, "")

    try:
        envelope = parse_envelope_input(raw_payload)
        decrypted = decrypt_note_payload(private_pem, envelope)
        note = validate_note(decrypted)
    except NoteError as exc:
        sync_garmin.annotate("error", f"garmin note invalid ({exc})")
        return 2

    if args.dry_run:
        sync_garmin.annotate("notice", f"garmin note status=dry_run mode={'update' if 'noteId' in note else 'create'}")
        return 0

    try:
        client, auth = sync_garmin.build_client(args.token_dir)
    except sync_garmin.MissingCredentials as exc:
        sync_garmin.annotate("error", str(exc))
        return 1
    except sync_garmin.TokenLoginUnavailable as exc:
        sync_garmin.annotate("error", f"garmin note unavailable error={exc}")
        return 1
    except Exception as exc:
        sync_garmin.annotate("error", f"garmin note login failed error={sync_garmin.describe_error(exc)}")
        return 1

    try:
        status = post_calendar_note(client, note)
    except Exception as exc:
        sync_garmin.annotate("error", f"garmin note status=failed auth={auth} error={sync_garmin.describe_error(exc)}")
        return 1

    sync_garmin.annotate("notice", f"garmin note status={status} auth={auth}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
