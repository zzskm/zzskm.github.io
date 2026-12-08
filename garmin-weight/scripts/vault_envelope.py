"""잠금 공용 모듈(vault/vault-core.js) 봉투 v2의 Python 구현.

형식(버전 2): {"v": 2, "alg": "A256GCM", "scope", "kid", "iv", "data"}.
AAD는 "zzskm-vault/v2/A256GCM/<scope>/<kid>/<사이트 경로>"이고, 평문은 JSON 객체를 공백으로
PAD_BLOCK(512바이트) 배수까지 채운 것이다. 브라우저(vault-core.js)와 바이트 단위로 호환된다.
"""

from __future__ import annotations

import base64
import json
import os
import re
from typing import Any

ENVELOPE_VERSION = 2
ALG = "A256GCM"
KEY_BYTES = 32
IV_BYTES = 12
TAG_BYTES = 16
PAD_BLOCK = 512

SCOPE_RE = re.compile(r"^[a-z0-9-]{1,32}$")
NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$")

VAULT_ME_KEY_ENV = "VAULT_ME_KEY"
VAULT_ME_KID_ENV = "VAULT_ME_KID"


class VaultEnvelopeError(ValueError):
    """봉투 v2를 읽거나 쓸 수 없다. 메시지에 키나 내용을 넣지 않는다."""


def _b64(raw: bytes) -> str:
    return base64.b64encode(raw).decode("ascii")


def _unb64(text: Any, length: int | None = None) -> bytes:
    if not isinstance(text, str):
        raise VaultEnvelopeError("field is not base64 text")
    try:
        raw = base64.b64decode(text, validate=True)
    except ValueError as exc:
        raise VaultEnvelopeError("field is not base64 text") from exc
    if length is not None and len(raw) != length:
        raise VaultEnvelopeError("bad byte length")
    return raw


def check_name(name: str) -> str:
    if not isinstance(name, str) or not NAME_RE.match(name):
        raise VaultEnvelopeError("bad envelope name")
    if any(part in ("", ".", "..") for part in name.split("/")):
        raise VaultEnvelopeError("bad envelope name")
    return name


def check_scope(scope: str) -> str:
    if not isinstance(scope, str) or not SCOPE_RE.match(scope):
        raise VaultEnvelopeError("bad scope")
    return scope


def check_kid(kid: Any) -> int:
    if isinstance(kid, bool) or not isinstance(kid, int) or kid < 1:
        raise VaultEnvelopeError("bad kid")
    return kid


def envelope_aad(scope: str, kid: int, name: str) -> bytes:
    return f"zzskm-vault/v{ENVELOPE_VERSION}/{ALG}/{scope}/{kid}/{name}".encode("utf-8")


def is_v2_envelope(value: Any) -> bool:
    return isinstance(value, dict) and value.get("v") == ENVELOPE_VERSION and value.get("alg") == ALG


def pad_json(payload: dict[str, Any], block: int = PAD_BLOCK) -> bytes:
    if not isinstance(payload, dict):
        raise VaultEnvelopeError("payload must be a JSON object")
    if isinstance(block, bool) or not isinstance(block, int) or block < 1 or block > 1_048_576:
        raise VaultEnvelopeError("bad pad block")
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    target = max(1, (len(text) + block - 1) // block) * block
    return text + b" " * (target - len(text))


def encrypt_envelope(key_bytes: bytes, *, scope: str, kid: int, name: str, payload: dict[str, Any],
                     block: int = PAD_BLOCK, iv: bytes | None = None) -> dict[str, Any]:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    if not isinstance(key_bytes, (bytes, bytearray)) or len(key_bytes) != KEY_BYTES:
        raise VaultEnvelopeError("scope key must be 32 bytes")
    check_scope(scope)
    check_kid(kid)
    check_name(name)
    iv_bytes = iv if iv is not None else os.urandom(IV_BYTES)
    if len(iv_bytes) != IV_BYTES:
        raise VaultEnvelopeError("iv must be 12 bytes")
    ct = AESGCM(bytes(key_bytes)).encrypt(iv_bytes, pad_json(payload, block), envelope_aad(scope, kid, name))
    return {
        "v": ENVELOPE_VERSION,
        "alg": ALG,
        "scope": scope,
        "kid": kid,
        "iv": _b64(iv_bytes),
        "data": _b64(ct),
    }


def decrypt_envelope(key_bytes: bytes, envelope: Any, *, name: str) -> dict[str, Any]:
    from cryptography.exceptions import InvalidTag
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    if not isinstance(key_bytes, (bytes, bytearray)) or len(key_bytes) != KEY_BYTES:
        raise VaultEnvelopeError("scope key must be 32 bytes")
    if not isinstance(envelope, dict):
        raise VaultEnvelopeError("damaged envelope")
    if envelope.get("v") != ENVELOPE_VERSION or envelope.get("alg") != ALG:
        raise VaultEnvelopeError("unknown format")
    scope = check_scope(envelope.get("scope"))
    kid = check_kid(envelope.get("kid"))
    check_name(name)
    iv = _unb64(envelope.get("iv"), IV_BYTES)
    data = _unb64(envelope.get("data"))
    if len(data) <= TAG_BYTES:
        raise VaultEnvelopeError("damaged envelope")
    try:
        plain = AESGCM(bytes(key_bytes)).decrypt(iv, data, envelope_aad(scope, kid, name))
    except InvalidTag as exc:
        raise VaultEnvelopeError("wrong key or damaged file") from exc
    try:
        payload = json.loads(plain.decode("utf-8"))
    except ValueError as exc:
        raise VaultEnvelopeError("damaged payload") from exc
    if not isinstance(payload, dict):
        raise VaultEnvelopeError("damaged payload")
    return payload


def load_me_key_from_env() -> tuple[bytes, int] | None:
    """VAULT_ME_KEY(base64 32바이트)와 VAULT_ME_KID(기본 1)를 읽는다. 비어 있으면 None."""
    raw = os.environ.get(VAULT_ME_KEY_ENV, "").strip()
    if not raw:
        return None
    key_bytes = _unb64(raw, KEY_BYTES)
    kid_raw = os.environ.get(VAULT_ME_KID_ENV, "").strip() or "1"
    try:
        kid = int(kid_raw)
    except ValueError as exc:
        raise VaultEnvelopeError("VAULT_ME_KID must be a positive integer") from exc
    return key_bytes, check_kid(kid)
