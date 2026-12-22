#!/usr/bin/env python3
"""Sync daily Garmin aggregates and rebuild the public summary."""

from __future__ import annotations

import argparse
import contextlib
import csv
import io
import json
import importlib.util
import logging
import math
import os
import re
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any

LOGGER = logging.getLogger("garmin_weight")

# 날짜는 모두 KST 기준이다(CSV의 하루, 워크플로의 end_date).
KST = timezone(timedelta(hours=9))
# 한 번에 다시 받을 수 있는 날 수. 60일이면 호출이 약 420건이고 작업 제한 10분 안에 끝난다.
MAX_BACKFILL_DAYS = 60
# 이 날 수 이상을 다시 받으면 보호 병합(--protect-existing과 같은 동작)을 쓴다.
PROTECT_FROM_DAYS = 4
# 수집이 며칠 멈췄다가 돌아오면 그 사이의 날까지 받는다. 스스로 넓히는 창의 상한이다(재검토 SY7).
AUTO_WIDEN_MAX_DAYS = 30

CSV_HEADERS = [
    "date",
    "weight_kg",
    "weight_measure_count",
    "exercise_minutes",
    "exercise_calories",
    "activity_count",
    "steps",
    "sleep_hours",
    "resting_hr",
    "visceral_fat",
    "metabolic_age",
    # V2 PR2: 컨텍스트 신호
    "body_fat_percent",
    "sleep_score",
    "training_load_acute",
    # P5(D3): 운동 시간·칼로리의 출처. activity(활동 기록) / intensity(일일 요약의 강도 운동 시간과 활동 칼로리)
    "exercise_source",
    # 체중계가 재는 근육량(kg). 감량 중에 근육이 얼마나 빠지는지 본다(2026-12-03).
    "muscle_mass_kg",
]

EXERCISE_SOURCE_ACTIVITY = "activity"
EXERCISE_SOURCE_INTENSITY = "intensity"
# 문자열 컬럼과 허용 값. 허용 값 밖의 내용은 읽을 때 버린다.
STR_CSV_COLUMNS = {"exercise_source": (EXERCISE_SOURCE_ACTIVITY, EXERCISE_SOURCE_INTENSITY)}

# 정수 컬럼 (load/format에서 round 처리)
INT_CSV_COLUMNS = {
    "weight_measure_count",
    "activity_count",
    "steps",
    "metabolic_age",
    "sleep_score",
    "training_load_acute",
}


@dataclass
class Paths:
    config: Path
    csv: Path
    summary: Path
    csv_enc: Path | None = None


def _load_sibling_module(module_name: str) -> Any:
    module_path = Path(__file__).resolve().parent / f"{module_name}.py"
    spec = importlib.util.spec_from_file_location(module_name, module_path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"{module_name} module not found")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


_modeling = _load_sibling_module("sync_modeling")
_private_log = _load_sibling_module("private_log")
_vault = _load_sibling_module("vault_envelope")
build_smart_scenarios = _modeling.build_smart_scenarios
build_pace_scenarios = _modeling.build_pace_scenarios
build_body_composition_series = _modeling.build_body_composition_series
compute_calibration = _modeling.compute_calibration
kcal_per_kg = _modeling.kcal_per_kg
compute_weekly_loss_rate = _modeling.compute_weekly_loss_rate
compute_recency_weekly_loss_rate = _modeling.compute_recency_weekly_loss_rate
build_exercise_trend = _modeling.build_exercise_trend
mean = _modeling.mean
rolling_average = _modeling.rolling_average
_projected_weight = _modeling._projected_weight
forecast_weight_ratio_damping = _modeling.forecast_weight_ratio_damping
forecast_weight = _modeling.forecast_weight
clamp_damping_gamma = _modeling.clamp_damping_gamma
parse_iso_date_str = _modeling.parse_iso_date_str
DEFAULT_DAMPING_GAMMA = _modeling.DEFAULT_DAMPING_GAMMA
MAX_HEALTHY_WEEKLY_LOSS_PCT = _modeling.MAX_HEALTHY_WEEKLY_LOSS_PCT
build_prediction_series = _modeling.build_prediction_series
measurement_weight = _modeling.measurement_weight
compute_ewma = _modeling.compute_ewma
ewma_with_limits = _modeling.ewma_with_limits
BACKTEST_HORIZONS = _modeling.BACKTEST_HORIZONS
CI_HORIZONS = _modeling.CI_HORIZONS
compute_prediction_ci = _modeling.compute_prediction_ci
run_backtest = _modeling.run_backtest
shadow_gate = _modeling.shadow_gate
long_range_assessment = _modeling.long_range_assessment
replay_ci_hit_rate = _modeling.replay_ci_hit_rate
regime_split = _modeling.regime_split
SHADOW_MODELS = _modeling.SHADOW_MODELS
classify_prediction_confidence = _modeling.classify_prediction_confidence
classify_loss_intensity = _modeling.classify_loss_intensity
detect_plateau = _modeling.detect_plateau
build_insight = _modeling.build_insight
classify_trend_state = _modeling.classify_trend_state
projected_eta = _modeling.projected_eta
build_scenario_series = _modeling.build_scenario_series
average_session_kcal = _modeling.average_session_kcal
body_fat_tier_value = _modeling.body_fat_tier_value
ETA_TOLERANCE_KG = _modeling.ETA_TOLERANCE_KG
data_quality_diagnostics = _modeling.data_quality_diagnostics
model_trend_exposure = _modeling.model_trend_exposure
warming_up_trend_exposure = _modeling.warming_up_trend_exposure


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", default="garmin-weight/config.json")
    parser.add_argument("--output-csv", default="garmin-weight/data/daily_metrics.csv")
    parser.add_argument("--output-csv-enc", default=None,
                        help="Encrypted daily metrics envelope written instead of --output-csv when VAULT_ME_KEY is set. Defaults to --output-csv with .enc.json suffix.")
    parser.add_argument("--output-summary", default="garmin-weight/data/summary.json")
    # 문자열 기본값은 argparse가 type으로 바꾼다. 환경 변수가 숫자가 아니면 트레이스백 대신 사용법 오류가 난다.
    parser.add_argument("--backfill-days", type=int, default=os.getenv("BACKFILL_DAYS") or "3",
                        help=f"Days to resync, ending on --date (1-{MAX_BACKFILL_DAYS}). "
                             f"{PROTECT_FROM_DAYS} or more turns --protect-existing on.")
    parser.add_argument("--date", default=None, help="Last day to resync (YYYY-MM-DD, KST). Default: today. Not in the future.")
    parser.add_argument("--skip-garmin", action="store_true",
                        help="Only rebuild summary from the stored history. Fails when there is none; never writes it.")
    parser.add_argument("--dry-run", action="store_true",
                        help="Fetch from Garmin but write neither CSV nor summary; print call statistics as JSON.")
    parser.add_argument("--stats-output", default=None, help="With --dry-run, write the JSON report here instead of stdout.")
    parser.add_argument("--probe-activities-since", default=None,
                        help="With --dry-run, count activities per month from this date (one range query, no values).")
    parser.add_argument("--private-log", default="garmin-weight/data/private.enc.json",
                        help="Encrypted log of the Garmin calendar notes. Written only when VAULT_ME_KEY "
                             "(or, for the legacy v1 format, PRIVATE_LOG_KEY) is set.")
    parser.add_argument("--probe-calendar", action="store_true",
                        help="With --dry-run, read this and last week's calendar and count its notes (structure only, no values).")
    parser.add_argument("--probe-dates", default=None,
                        help="With --dry-run, comma-separated dates (YYYY-MM-DD) to fetch instead of a range ending at --date.")
    parser.add_argument("--protect-existing", action="store_true",
                        help="Never turn an existing value into an empty cell or a zero, and never lower a count. "
                             f"Always on when --backfill-days is {PROTECT_FROM_DAYS} or more.")
    parser.add_argument("--previous-summary", default="garmin-weight/data/summary.json",
                        help="Summary whose sync block is carried over (--skip-garmin) or extended.")
    parser.add_argument("--token-dir", default=os.getenv("GARMIN_TOKEN_DIR") or None,
                        help="Directory holding garminconnect tokens; read first, rewritten after a password login.")
    parser.add_argument("--log-level", default=os.getenv("LOG_LEVEL", "INFO"))
    return parser.parse_args(argv)


def load_json(path: Path) -> dict[str, Any]:
    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


KNOWN_CONFIG_KEYS = frozenset({
    "displayName",
    "startWeightKg",
    "checkpointWeightKg",
    "targetWeightKg",
    "extendedTargetWeightKg",
    "heightCm",
    "dampingGamma",
    "doseChangeDate",
    "exerciseTrendWindow",
    "kcalToKgFactor",
    "excludedBodyComposition",
    "scenarioExercisePctDelta",
    "etaToleranceKg",
    "features",
})


CONFIG_NUMBER_KEYS = ("startWeightKg", "checkpointWeightKg", "targetWeightKg", "extendedTargetWeightKg", "heightCm",
                      "dampingGamma", "kcalToKgFactor", "etaToleranceKg")
CONFIG_OBJECT_KEYS = ("features", "scenarioExercisePctDelta", "excludedBodyComposition")


class ConfigFormatError(ValueError):
    """설정을 쓸 수 없다. 메시지는 공개 로그에 그대로 나가므로 코드에 있는 키 이름만 넣고 값은 넣지 않는다."""


def _is_config_number(value: Any) -> bool:
    return not isinstance(value, bool) and parse_float(value) is not None


def _check_config_values(config: dict[str, Any]) -> None:
    """값의 형식을 확인한다. 비어 있는 값(null, "")은 없는 것으로 보고, 모르는 키는 보지 않는다."""
    def given(source: dict[str, Any], name: str) -> bool:
        return source.get(name) not in ("", None)

    for name in CONFIG_NUMBER_KEYS:
        if given(config, name) and not _is_config_number(config[name]):
            raise ConfigFormatError(f"{name} must be a number")
    window = config.get("exerciseTrendWindow")
    if given(config, "exerciseTrendWindow"):
        try:
            # build_summary가 int()로 읽는다. 0은 기본값을 쓴다는 뜻으로 받아 왔다.
            valid = _is_config_number(window) and int(window) == float(window) and int(window) >= 0
        except ValueError:
            valid = False
        if not valid:
            raise ConfigFormatError("exerciseTrendWindow must be a whole number of days above 0")
    dose_change = config.get("doseChangeDate")
    if given(config, "doseChangeDate") and (not isinstance(dose_change, str) or parse_iso_date_str(dose_change) is None):
        raise ConfigFormatError("doseChangeDate must be a YYYY-MM-DD date")
    for name in CONFIG_OBJECT_KEYS:
        if given(config, name) and not isinstance(config[name], dict):
            raise ConfigFormatError(f"{name} must be an object")
    deltas = config.get("scenarioExercisePctDelta") or {}
    for name in ("optimistic", "conservative"):
        if given(deltas, name) and not _is_config_number(deltas[name]):
            raise ConfigFormatError(f"scenarioExercisePctDelta.{name} must be a number")
    features = config.get("features") or {}
    for name in FEATURE_DEFAULTS:
        # "false"라는 글자는 참으로 읽혀 뜻이 뒤집힌다. 숫자 0과 1은 받아 왔으므로 그대로 받는다.
        if given(features, name) and features[name] not in (True, False):
            raise ConfigFormatError(f"features.{name} must be true or false")


def validate_config(config: Any) -> dict[str, Any]:
    """설정 JSON의 형태를 확인한다. 잘못 봉인된 키 파일이나 전혀 다른 JSON을 빈 설정으로 넘기지 않는다."""
    if not isinstance(config, dict):
        raise ConfigFormatError("config root must be an object")
    if _vault.is_v2_envelope(config):
        raise ConfigFormatError("config payload is still an envelope")
    scopes = config.get("scopes")
    if isinstance(scopes, dict) and (
        "_note" in config
        or any(isinstance(entry, dict) and "kid" in entry and "key" in entry for entry in scopes.values())
    ):
        raise ConfigFormatError("config payload looks like a vault key file")
    if config and not (KNOWN_CONFIG_KEYS & config.keys()):
        raise ConfigFormatError("config has no recognized garmin-weight keys")
    _check_config_values(config)
    return config


def load_maybe_encrypted_json(path: Path, vault_key: tuple[bytes, int] | None, *, name: str) -> dict[str, Any]:
    raw = load_json(path)
    if _vault.is_v2_envelope(raw):
        if vault_key is None:
            raise _vault.VaultEnvelopeError(f"VAULT_ME_KEY is required to read encrypted {name}")
        return _vault.decrypt_envelope(vault_key[0], raw, name=name)
    return raw


def load_config(path: Path, vault_key: tuple[bytes, int] | None) -> dict[str, Any]:
    """설정을 읽고(봉인돼 있으면 풀고) 확인한다. 수집과 model_audit.py가 같이 쓴다."""
    return validate_config(load_maybe_encrypted_json(path, vault_key, name="garmin-weight/config.json"))


def save_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=False, indent=2)
        handle.write("\n")


def save_maybe_encrypted_json(path: Path, payload: dict[str, Any], vault_key: tuple[bytes, int] | None,
                              *, name: str, scope: str = "me") -> None:
    if vault_key is None:
        save_json(path, payload)
        return
    envelope = _vault.encrypt_envelope(vault_key[0], scope=scope, kid=vault_key[1], name=name, payload=payload)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(envelope, indent=1) + "\n", encoding="utf-8")


def parse_float(value: Any) -> float | None:
    if value in ("", None):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number):
        return None
    return number


# 사람 체중으로 볼 수 있는 범위(kg). 이 밖의 값은 단위 오류나 잘못된 입력이다(재검토 MD8).
MIN_WEIGHT_KG = 30.0
MAX_WEIGHT_KG = 250.0


def plausible_weight(value: Any) -> float | None:
    """체중으로 쓸 수 있는 값이면 그 값(kg), 아니면 None."""
    number = parse_float(value)
    return number if number is not None and MIN_WEIGHT_KG <= number <= MAX_WEIGHT_KG else None


def parse_int(value: Any) -> int | None:
    number = parse_float(value)
    if number is None:
        return None
    return int(round(number))


def round_or_none(value: float | None, digits: int = 2) -> float | None:
    return None if value is None else round(value, digits)


def format_cell(value: Any, field: str) -> str:
    if value is None:
        return ""
    if field in INT_CSV_COLUMNS:
        return str(int(round(float(value))))
    if field == "date" or field in STR_CSV_COLUMNS:
        return str(value)
    return f"{float(value):.2f}".rstrip("0").rstrip(".")


class CsvFormatError(RuntimeError):
    """CSV를 이력으로 읽을 수 없다. 메시지에는 줄 번호만 넣고 셀 내용은 넣지 않는다(공개 로그에 그대로 나간다)."""


def parse_rows_csv_text(text: str) -> dict[str, dict[str, Any]]:
    handle = io.StringIO(text.lstrip("\ufeff"), newline="")
    reader = csv.DictReader(handle)
    if reader.fieldnames is None:
        raise CsvFormatError("file has no header line")
    reader.fieldnames = [(name or "").strip().lower() for name in reader.fieldnames]
    if "date" not in reader.fieldnames:
        raise CsvFormatError("header has no date column")
    rows: dict[str, dict[str, Any]] = {}
    for row in reader:
        key = (row.get("date") or "").strip()
        try:
            canonical = date.fromisoformat(key).isoformat() == key
        except ValueError:
            canonical = False
        if not canonical:
            raise CsvFormatError(f"line {reader.line_num}: date is not YYYY-MM-DD")
        if key in rows:
            raise CsvFormatError(f"line {reader.line_num}: date appears twice")
        parsed = {"date": key}
        for field in CSV_HEADERS[1:]:
            if field in STR_CSV_COLUMNS:
                val = (row.get(field) or "").strip()
                parsed[field] = val if val in STR_CSV_COLUMNS[field] else None
            elif field in INT_CSV_COLUMNS:
                parsed[field] = parse_int(row.get(field))
            else:
                parsed[field] = parse_float(row.get(field))
        rows[key] = parsed
    return rows


def load_existing_rows(path: Path) -> dict[str, dict[str, Any]]:
    """CSV 이력을 읽는다. 파일이 없으면 빈 이력이다.

    파일이 있는데 이력으로 읽을 수 없으면 CsvFormatError를 낸다. 못 읽은 행을 건너뛴 채 진행하면 새로 받은
    며칠만 든 CSV로 이력을 덮어쓰게 된다(재검토 SY4). 그래서 모든 행에 YYYY-MM-DD 날짜가 하나씩 있어야 한다.
    BOM(Excel의 "CSV UTF-8", 메모장)과 헤더의 대소문자·공백 차이는 받아들인다.
    """
    if not path.exists():
        return {}
    return parse_rows_csv_text(path.read_text(encoding="utf-8-sig"))


def load_existing_rows_encrypted(enc_path: Path | None, csv_path: Path,
                                 vault_key: tuple[bytes, int] | None,
                                 *, name: str = "garmin-weight/data/daily_metrics.enc.json") -> dict[str, dict[str, Any]]:
    if enc_path is not None and enc_path.exists():
        if vault_key is None:
            raise CsvFormatError("encrypted daily metrics require VAULT_ME_KEY")
        try:
            payload = _vault.decrypt_envelope(vault_key[0], load_json(enc_path), name=name)
        except (_vault.VaultEnvelopeError, OSError, ValueError) as exc:
            raise CsvFormatError(f"encrypted daily metrics unreadable ({type(exc).__name__})") from exc
        csv_text = payload.get("csv")
        if not isinstance(csv_text, str):
            raise CsvFormatError("encrypted daily metrics missing csv field")
        return parse_rows_csv_text(csv_text)
    return load_existing_rows(csv_path)


def format_rows_csv_text(rows: dict[str, dict[str, Any]]) -> str:
    buf = io.StringIO(newline="")
    writer = csv.DictWriter(buf, fieldnames=CSV_HEADERS, lineterminator="\n")
    writer.writeheader()
    for key in sorted(rows):
        writer.writerow({field: format_cell(rows[key].get(field), field) for field in CSV_HEADERS})
    return buf.getvalue()


def write_rows(path: Path, rows: dict[str, dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=CSV_HEADERS)
        writer.writeheader()
        for key in sorted(rows):
            writer.writerow({field: format_cell(rows[key].get(field), field) for field in CSV_HEADERS})


def write_rows_encrypted(enc_path: Path, rows: dict[str, dict[str, Any]], vault_key: tuple[bytes, int],
                         *, name: str = "garmin-weight/data/daily_metrics.enc.json", scope: str = "me") -> None:
    save_maybe_encrypted_json(enc_path, {"v": 1, "csv": format_rows_csv_text(rows)}, vault_key, name=name, scope=scope)


def daterange(end_day: date, days: int) -> list[str]:
    start = end_day - timedelta(days=max(days - 1, 0))
    return [(start + timedelta(days=offset)).isoformat() for offset in range((end_day - start).days + 1)]


def first_number(data: Any, *keys: str) -> float | None:
    if not isinstance(data, dict):
        return None
    for key in keys:
        number = parse_float(data.get(key))
        if number is not None:
            return number
    return None


def first_list_length(data: Any, *keys: str) -> int:
    if not isinstance(data, dict):
        return 0
    for key in keys:
        value = data.get(key)
        if isinstance(value, list):
            return len(value)
    return 0


def get_nested(data: Any, *keys: str) -> Any:
    current = data
    for key in keys:
        if not isinstance(current, dict):
            return None
        current = current.get(key)
    return current


# Garmin 호출 결과. "empty"는 호출은 성공했는데 내용이 없는 경우(HTTP 204 포함)다.
CALL_OK, CALL_EMPTY, CALL_FAILED = "ok", "empty", "failed"
CALL_STATUSES = (CALL_OK, CALL_EMPTY, CALL_FAILED)
# 수집에 쓰는 garminconnect 메서드. CI가 고정한 버전에 모두 있는지 확인한다.
GARMIN_METHODS = (
    "get_stats", "get_heart_rates", "get_sleep_data", "get_body_composition", "get_activities_fordate",
    "get_activities_by_date", "get_training_readiness", "get_training_status", "login",
    # probe 전용(캘린더 메모, 투약 기록 연동 준비). connectapi는 라이브러리에 함수가 없는 월·메모 조회에 쓴다.
    "get_calendar_week", "get_calendar_year", "connectapi",
)


def _http_status(exc: BaseException) -> int | None:
    """예외(와 그 원인 사슬)에 붙은 HTTP 상태 코드. garminconnect는 `exc.response`에 응답을 단다."""
    seen: set[int] = set()
    current: BaseException | None = exc
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        for candidate in (getattr(current, "status_code", None),
                          getattr(getattr(current, "response", None), "status_code", None)):
            if isinstance(candidate, int):
                return candidate
        current = current.__cause__ or current.__context__
    return None


def describe_error(exc: BaseException) -> str:
    """공개 로그에 남길 수 있는 오류 설명. 예외 메시지에는 표시 이름이 든 URL이 섞일 수 있어 클래스와 상태만 쓴다."""
    status = _http_status(exc)
    return type(exc).__name__ + (f" status={status}" if status is not None else "")


def _is_empty_response(value: Any) -> bool:
    return value is None or (isinstance(value, (dict, list, tuple, str)) and len(value) == 0)


_SAFE_KEY = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_LONG_DIGITS = re.compile(r"\d{5,}")
STRUCTURE_MAX_DEPTH = 8


def _mask_key(key: Any) -> str:
    text = str(key)
    return text if _SAFE_KEY.match(text) and not _LONG_DIGITS.search(text) else "<id>"


def _merge_shapes(a: Any, b: Any) -> Any:
    if a is None:
        return b
    if b is None or a == b:
        return a
    if isinstance(a, str) and isinstance(b, str):
        return "|".join(sorted(set(a.split("|")) | set(b.split("|"))))
    if isinstance(a, dict) and isinstance(b, dict) and ("<list>" in a) == ("<list>" in b):
        merged = dict(a)
        for key, value in b.items():
            if key == "<list>":
                merged[key] = max(merged.get(key, 0), value)
            elif key == "<null>":
                merged[key] = True
            else:
                merged[key] = _merge_shapes(merged.get(key), value)
        return merged
    if isinstance(a, dict) and b == "null":
        return {**a, "<null>": True}
    if isinstance(b, dict) and a == "null":
        return {**b, "<null>": True}
    return {"<oneof>": [a, b]}


def describe_structure(value: Any, depth: int = 0) -> Any:
    """응답 구조만 남긴다. 값은 버리고 키·타입·리스트 길이만 둔다. 식별자처럼 보이는 키는 `<id>`로 가린다."""
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "bool"
    if isinstance(value, int):
        return "int"
    if isinstance(value, float):
        return "float"
    if isinstance(value, str):
        return "str"
    if depth >= STRUCTURE_MAX_DEPTH:
        return "..."
    if isinstance(value, (list, tuple)):
        item: Any = None
        for entry in value:
            item = _merge_shapes(item, describe_structure(entry, depth + 1))
        return {"<list>": len(value), "<item>": item} if value else {"<list>": 0}
    if isinstance(value, dict):
        shape: dict[str, Any] = {}
        for key, entry in value.items():
            masked = _mask_key(key)
            shape[masked] = _merge_shapes(shape.get(masked), describe_structure(entry, depth + 1))
        return shape
    return type(value).__name__


# 연속으로 이만큼 실패하면 남은 호출을 보내지 않는다(재검토 SY8). 응답이 오지 않는 장애에서는 호출 하나가
# 라이브러리의 재시도까지 약 65초를 쓴다. 5건이면 5분 남짓이라 작업 제한 10분 안에 스스로 실패를 보고할 수 있다.
MAX_CONSECUTIVE_FAILURES = 5
STOP_RATE_LIMITED = "rate_limited"
STOP_CONSECUTIVE_FAILURES = "consecutive_failures"


@dataclass
class CallLog:
    """엔드포인트별 호출 결과 집계. keep_structures면 응답 구조(값 없음)도 모은다.

    stop_reason이 정해지면 수집을 멈춘다. 첫 429(속도 제한)나 연속 실패가 그 조건이다. 실패가 이어지는데
    남은 호출을 끝까지 보내면 속도 제한을 키우고, 응답이 없는 장애에서는 작업 제한 시간을 넘긴다.
    """

    keep_structures: bool = False
    endpoints: dict[str, dict[str, int]] = field(default_factory=dict)
    errors: dict[str, dict[str, int]] = field(default_factory=dict)
    structures: dict[str, Any] = field(default_factory=dict)
    consecutive_failures: int = 0
    stop_reason: str | None = None

    def record(self, endpoint: str, status: str, value: Any = None, error: str | None = None,
               http_status: int | None = None) -> None:
        counts = self.endpoints.setdefault(endpoint, {s: 0 for s in CALL_STATUSES})
        counts[status] += 1
        if error:
            per_endpoint = self.errors.setdefault(endpoint, {})
            per_endpoint[error] = per_endpoint.get(error, 0) + 1
        if self.keep_structures and status == CALL_OK:
            self.structures[endpoint] = _merge_shapes(self.structures.get(endpoint), describe_structure(value))
        if status == CALL_FAILED:
            self.consecutive_failures += 1
            if self.stop_reason is None:
                if http_status == 429:
                    self.stop_reason = STOP_RATE_LIMITED
                elif self.consecutive_failures >= MAX_CONSECUTIVE_FAILURES:
                    self.stop_reason = STOP_CONSECUTIVE_FAILURES
        else:
            self.consecutive_failures = 0

    def totals(self) -> dict[str, int]:
        return {s: sum(c[s] for c in self.endpoints.values()) for s in CALL_STATUSES}

    def failed_endpoints(self) -> list[str]:
        return sorted(name for name, counts in self.endpoints.items() if counts[CALL_FAILED])

    def status(self) -> str:
        """ok / partial / failed. 중간에 멈춘 수집은 받은 것이 있어도 failed다(데이터를 쓰지 않는다)."""
        totals = self.totals()
        if self.stop_reason is not None:
            return "failed"
        if totals[CALL_OK] == 0:
            # 받은 것이 하나도 없다. 전부 빈 응답이어도 성공이 아니다(예전에는 ok=0 empty=N이 ok였다, 재검토 SY10).
            return "failed"
        return "ok" if totals[CALL_FAILED] == 0 else "partial"


def safe_call(client: Any, method_name: str, *args: Any, log: CallLog | None = None,
              check: Any = None, **kwargs: Any) -> tuple[Any, str]:
    """(값, 상태)를 돌려준다. 상태는 ok/empty/failed. 실패는 예외 클래스와 HTTP 상태만 기록한다.

    check는 응답을 받아 오류 이름(없으면 None)을 돌려주는 함수다. HTTP는 성공인데 본문이 실패를 알리는 응답을
    실패로 센다.
    """
    if log is not None and log.stop_reason is not None:
        # 수집을 멈췄다. 호출하지 않고 실패로 돌려주면 호출자는 기존 값을 유지한다. 집계에는 넣지 않는다.
        return None, CALL_FAILED
    method = getattr(client, method_name, None)
    if not callable(method):
        LOGGER.warning("garmin endpoint=%s unavailable on client", method_name)
        if log is not None:
            log.record(method_name, CALL_FAILED, error="MethodUnavailable")
        return None, CALL_FAILED
    http_status: int | None = None
    try:
        value = method(*args, **kwargs)
        error = check(value) if check is not None else None
    except Exception as exc:
        value, error, http_status = None, describe_error(exc), _http_status(exc)
    if error:
        LOGGER.warning("garmin endpoint=%s day=%s failed error=%s", method_name, args[0] if args else "", error)
        if log is not None:
            log.record(method_name, CALL_FAILED, error=error, http_status=http_status)
        return None, CALL_FAILED
    status = CALL_EMPTY if _is_empty_response(value) else CALL_OK
    if log is not None:
        log.record(method_name, status, value=value)
    return value, status


class MissingCredentials(RuntimeError):
    """자격 증명 시크릿이 없다. 메시지에 비밀 값이 없으므로 그대로 출력해도 된다."""


# 1년(365.2422일)의 ms 길이. Garmin 체성분 응답은 대사 나이를 "나이 × 이 길이"로 준다(재검토 SY2).
YEAR_MS = 31_556_926_000


def _years_from_span_ms(number: float) -> int | None:
    """나이를 ms 길이로 쓴 값이면 그 나이(세). 1년의 정확한 배수(오차 1초 미만)가 아니면 모르는 형식이므로 None이다.

    허용 오차를 넓히면 다른 형식의 값(예: 어떤 날짜의 epoch ms)이 우연히 배수 근처에 걸려 틀린 나이가 된다.
    """
    nearest = round(number / YEAR_MS)
    return nearest if abs(number - nearest * YEAR_MS) < 1000 else None


def _number_kind(value: Any) -> str:
    """대사 나이 값의 형식 추정. 값 자체는 내보내지 않는다.

    years: 세 단위(10~120). year_span_ms: 나이를 ms 길이로 쓴 값(1년의 배수, 10~120세). large: 그 밖의 큰 수.
    """
    number = parse_float(value)
    if number is None:
        return "null"
    if 10 <= number <= 120:
        return "years"
    if number >= 1e9:
        years = _years_from_span_ms(number)
        return "year_span_ms" if years is not None and 10 <= years <= 120 else "large"
    return "other"


def _wall_clock_hour(epoch_ms: Any) -> int | None:
    """*Local 타임스탬프(현지 벽시계를 UTC처럼 담은 epoch ms)의 시."""
    number = parse_float(epoch_ms)
    if number is None:
        return None
    try:
        return datetime.fromtimestamp(number / 1000, tz=timezone.utc).hour
    except (OverflowError, OSError, ValueError):
        return None


SLEEP_KIND_KEYS = (
    "sleepTimeSeconds", "napTimeSeconds", "deepSleepSeconds", "lightSleepSeconds", "remSleepSeconds",
    "awakeSleepSeconds", "unmeasurableSleepSeconds", "sleepStartTimestampLocal", "sleepEndTimestampLocal",
)


def probe_value_kinds(body: Any, sleep: Any, readiness: Any, status: Any) -> dict[str, Any]:
    """dry-run 보고서용. P5(D2) 판정에 필요한 값의 종류만 남긴다(단위 추정, 키 존재, 시간대 구분)."""
    kinds: dict[str, Any] = {}
    items = body.get("dateWeightList") if isinstance(body, dict) else None
    items = [item for item in items if isinstance(item, dict)] if isinstance(items, list) else []
    # year_span_ms가 아닌 큰 수(large)가 보이면 Garmin이 형식을 바꾼 것이다. 그때는 변환을 다시 확인한다.
    kinds["metabolicAge"] = {
        "items": sorted({_number_kind(item.get("metabolicAge")) for item in items}),
        "totalAverage": _number_kind(get_nested(body, "totalAverage", "metabolicAge")),
    }

    dto = get_nested(sleep, "dailySleepDTO")
    if isinstance(dto, dict):
        hour = _wall_clock_hour(dto.get("sleepStartTimestampLocal"))
        sleep_kind: dict[str, Any] = {
            "present": [key for key in SLEEP_KIND_KEYS if dto.get(key) is not None],
            "startBucket": None if hour is None else ("night" if hour >= 18 or hour < 6 else "day"),
        }
        confirmation = dto.get("sleepWindowConfirmationType")
        if isinstance(confirmation, str) and re.fullmatch(r"[A-Za-z_]{1,40}", confirmation):
            sleep_kind["confirmation"] = confirmation
        total = parse_float(dto.get("sleepTimeSeconds"))
        stages = [parse_float(dto.get(key)) for key in ("deepSleepSeconds", "lightSleepSeconds", "remSleepSeconds")]
        if total and all(value is not None for value in stages):
            sleep_kind["stagesOverTotal"] = round(sum(stages) / total, 2)
        kinds["sleep"] = sleep_kind

    kinds["readinessEntries"] = len(readiness) if isinstance(readiness, list) else int(bool(readiness))
    latest = get_nested(status, "mostRecentTrainingStatus", "latestTrainingStatusData")
    kinds["trainingStatusDevices"] = len(latest) if isinstance(latest, dict) else 0
    return kinds


# garminconnect 0.3.x는 토큰 디렉터리 안의 이 파일 하나에 DI 토큰(액세스·리프레시·client id)을 쓴다.
# login(디렉터리)는 이 파일을 읽고, 만료가 가까우면 갱신해 같은 파일에 다시 쓰며, 비밀번호 로그인 뒤에도 여기에 쓴다.
TOKEN_FILE_NAME = "garmin_tokens.json"


def token_file_state(token_dir: str | None) -> str:
    """토큰 파일 상태: missing / unusable / usable. 값은 읽기만 하고 어디에도 내보내지 않는다."""
    if not token_dir:
        return "missing"
    path = Path(token_dir) / TOKEN_FILE_NAME
    if not path.is_file():
        return "missing"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return "unusable"
    if isinstance(data, dict) and data.get("di_token") and data.get("di_refresh_token"):
        return "usable"
    return "unusable"


class TokenLoginUnavailable(RuntimeError):
    """저장된 토큰은 거부되지 않았는데 Garmin이 지금 응답하지 못한다(429·5xx·네트워크).

    비밀번호 로그인으로 넘어가지 않는다. 메시지는 예외 클래스와 HTTP 상태뿐이라 공개 로그에 그대로 써도 된다.
    """


# 토큰이 거부됐다는 뜻의 HTTP 상태. 이때만 비밀번호 로그인으로 넘어간다(재검토 SY6, 사용자 결정).
TOKEN_REJECTED_STATUSES = (401, 403)
# 토큰 엔드포인트가 리프레시 토큰을 거부할 때 주는 상태. 그 밖(429·5xx)은 일시 오류다.
REFRESH_REJECTED_STATUSES = (400, 401, 403)
# garminconnect 0.3.20의 _refresh_di_token은 실패를 "DI token refresh failed: <HTTP 상태>"로 알린다.
_REFRESH_FAILURE = re.compile(r"DI token refresh failed: (\d{3})\b")


# 전송 계층의 예외를 내는 패키지. garminconnect는 API 호출에 requests를, 로그인과 토큰 갱신에 curl_cffi를 쓴다.
_TRANSPORT_PACKAGES = ("requests", "urllib3", "curl_cffi", "ssl", "socket", "http")


def _has_network_cause(exc: BaseException) -> bool:
    """예외 사슬에 전송 계층의 오류(연결 실패·타임아웃·TLS)가 있는가.

    파일을 못 읽은 것 같은 다른 OSError는 세지 않는다. 그런 실패를 일시 오류로 보면 비밀번호로 넘어가지 못하고
    같은 실패를 반복한다.
    """
    seen: set[int] = set()
    current: BaseException | None = exc
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if isinstance(current, (ConnectionError, TimeoutError)):
            return True
        if type(current).__module__.partition(".")[0] in _TRANSPORT_PACKAGES:
            return True
        current = current.__cause__ or current.__context__
    return False


def _token_failure_is_transient(exc: BaseException) -> bool:
    """토큰 로그인 실패가 일시 오류인가. 상태가 있으면 401·403만 거부로 보고, 없으면 네트워크 오류일 때만 일시 오류다."""
    status = _http_status(exc)
    if status is not None:
        return status not in TOKEN_REJECTED_STATUSES
    return _has_network_cause(exc)


def _try_login(client: Any, token_dir: str) -> BaseException | None:
    try:
        client.login(token_dir)
    except Exception as exc:
        return exc
    return None


def _refresh_verdict(client: Any) -> str:
    """토큰 로그인이 401·403으로 끝났을 때 리프레시 토큰을 직접 써 본다. refreshed / rejected / transient.

    액세스 토큰은 금방 만료되므로 실행마다 갱신이 먼저 일어난다. 갱신이 실패하면 라이브러리는 이유를 버리고
    만료된 토큰으로 API를 불러 401을 받는다. 그래서 401만으로는 토큰이 거부된 것인지 갱신 요청이 일시적으로
    실패한 것인지 알 수 없다. 라이브러리의 갱신 함수를 한 번 직접 불러 토큰 엔드포인트의 답을 본다.
    함수가 없거나(라이브러리가 바뀜) 답을 해석할 수 없으면 rejected다. 그러면 예전처럼 비밀번호로 넘어간다.
    """
    refresh = getattr(getattr(client, "client", None), "_refresh_di_token", None)
    if not callable(refresh):
        return "rejected"
    try:
        refresh()
    except Exception as exc:
        match = _REFRESH_FAILURE.search(str(exc))
        if match:
            return "rejected" if int(match.group(1)) in REFRESH_REJECTED_STATUSES else "transient"
        return "transient" if _has_network_cause(exc) else "rejected"
    return "refreshed"


def build_client(token_dir: str | None = None, garmin_cls: Any = None) -> tuple[Any, str]:
    """로그인한 클라이언트와 인증 방식("token"/"password")을 돌려준다.

    token_dir가 있으면 그 안의 토큰으로 먼저 로그인한다. 토큰이 거부됐을 때(401·403)만 비밀번호로 로그인해
    새 토큰을 그 디렉터리에 쓴다. Garmin이 일시적으로 응답하지 못할 때(429·5xx·네트워크)는 토큰을 그대로 두고
    TokenLoginUnavailable을 낸다. 다음 실행이 같은 토큰으로 다시 시도한다.
    토큰 디렉터리는 워크플로가 암호화 캐시에서 풀어 준다. 시크릿 값 자체는 이 스크립트에 들어오지 않는다.
    """
    if garmin_cls is None:
        from garminconnect import Garmin as garmin_cls

    is_cn = os.getenv("GARMIN_IS_CN", "").lower() in ("1", "true", "yes")

    state = token_file_state(token_dir)
    if state == "usable":
        # 자격 증명 없이 만든다. 토큰이 거부되면 라이브러리가 몰래 비밀번호로 넘어가지 않고 예외를 내므로
        # 인증 방식을 정확히 알 수 있다.
        client = garmin_cls(is_cn=is_cn)
        error = _try_login(client, token_dir)
        if error is not None and _http_status(error) in TOKEN_REJECTED_STATUSES:
            verdict = _refresh_verdict(client)
            if verdict == "transient":
                annotate("warning", f"garmin token refresh unavailable after error={describe_error(error)}; token kept, password not used")
                raise TokenLoginUnavailable(describe_error(error) + " refresh=unavailable") from error
            if verdict == "refreshed":
                # 갱신은 됐다. 새 토큰을 파일에 쓰고 한 번만 다시 로그인해 본다.
                with contextlib.suppress(Exception):
                    client.client.dump(token_dir)
                annotate("notice", "garmin token refreshed after a rejected attempt")
                error = _try_login(client, token_dir)
        if error is None:
            annotate("notice", "garmin token_cache=loaded")
            return client, "token"
        if _token_failure_is_transient(error):
            annotate("warning", f"garmin token login failed error={describe_error(error)}; token kept, password not used")
            raise TokenLoginUnavailable(describe_error(error)) from error
        annotate("warning", f"garmin token login failed error={describe_error(error)}; using password")
    elif state == "unusable":
        annotate("warning", "garmin token file unusable; using password")

    email = os.getenv("GARMIN_EMAIL")
    password = os.getenv("GARMIN_PASSWORD")
    if not email or not password:
        raise MissingCredentials("No valid auth: set both GARMIN_EMAIL and GARMIN_PASSWORD")

    if token_dir:
        # 실패한 토큰 파일을 남기면 라이브러리가 그것을 다시 읽는다. 지우면 비밀번호 로그인 뒤 새 토큰을 쓴다.
        with contextlib.suppress(OSError):
            (Path(token_dir) / TOKEN_FILE_NAME).unlink()
    # MFA는 쓰지 않는다. 켜면 무인 실행이 불가능하다(README 참고).
    client = garmin_cls(email, password, is_cn=is_cn)
    if token_dir:
        client.login(token_dir)  # 실패하면 예외가 main까지 올라가 클래스와 상태만 기록된다.
        saved = token_file_state(token_dir) == "usable"
        annotate("notice", f"garmin token_cache={'saved' if saved else 'unsaved'}")
    else:
        client.login()
    return client, "password"


def _activity_list(result: Any) -> list[Any] | None:
    if isinstance(result, dict):
        payload = result.get("ActivitiesForDay")
        if isinstance(payload, dict):
            payload = payload.get("payload")
        if isinstance(payload, list):
            return payload
    if isinstance(result, list):
        return result
    return None


def _gateway_error(result: Any) -> str | None:
    """get_activities_fordate는 게이트웨이 응답이다. ActivitiesForDay가 안쪽 요청의 성공 여부와 상태 코드를 따로 가진다.

    안쪽 요청이 실패하면 HTTP는 200이고 payload만 빈 채로 온다. 그대로 읽으면 활동 0건이 되므로 실패로 센다(재검토 SY1).
    """
    inner = result.get("ActivitiesForDay") if isinstance(result, dict) else None
    if not isinstance(inner, dict):
        return None
    status = inner.get("statusCode")
    status = status if isinstance(status, int) and not isinstance(status, bool) else None
    if inner.get("successful") is False or (status is not None and status >= 400):
        return "GatewayUnsuccessful" + (f" status={status}" if status is not None else "")
    return None


def fetch_activities_for_date(client: Any, day: str, log: CallLog | None = None,
                              confirm_empty: bool = False) -> tuple[list[Any] | None, str]:
    """(활동 목록, 상태). 목록을 알 수 없으면 None과 failed를 돌려준다(호출자는 기존 값을 유지한다).

    confirm_empty는 기존 행에 활동이 있는 날에 준다. 1차 경로가 빈 목록이면 기간 조회로 한 번 더 확인하고,
    두 경로가 모두 빈 목록일 때만 활동 0건으로 본다. 오래된 날짜에서 1차 경로가 활동을 돌려주는지는
    확인된 적이 없어서다(재검토 SY1).
    """
    # python-garminconnect: get_activities_fordate (언더스코어 없음)
    result, status = safe_call(client, "get_activities_fordate", day, log=log, check=_gateway_error)
    activities = _activity_list(result)
    if activities is not None and (activities or not confirm_empty):
        return activities, CALL_OK if activities else CALL_EMPTY
    fallback, fallback_status = safe_call(client, "get_activities_by_date", day, day, log=log)
    if isinstance(fallback, list):
        return fallback, CALL_OK if fallback else CALL_EMPTY
    if CALL_FAILED in (status, fallback_status):
        return None, CALL_FAILED
    return [], CALL_EMPTY


def _safe_metabolic_age(value: Any) -> int | None:
    """대사 나이(세). Garmin 체성분 응답은 이 값을 나이의 ms 길이(나이 × 365.2422일)로 준다.

    저장소 이력으로 확인했다. 2026-04-24에 비워진 원시값 27칸이 모두 31,556,926,000ms의 정확한 배수였고
    42~45세에 해당했다(재검토 SY2). 생일의 epoch ms가 아니므로 측정일은 필요 없다. 세 단위 값도 받는다.
    1년의 배수가 아닌 큰 수는 모르는 형식이라 버린다.
    """
    number = parse_float(value)
    if number is None:
        return None
    age = _years_from_span_ms(number) if number >= 1e9 else parse_int(number)
    return age if age is not None and 10 <= age <= 120 else None


MIN_MUSCLE_KG = 10.0
MAX_MUSCLE_KG = 150.0


def _muscle_mass_kg(value: Any) -> float | None:
    """근육량(kg). Garmin 체성분 응답은 체중처럼 그램으로 준다(러너에서 확인한 형식은 정수다). kg 값도 받는다."""
    number = parse_float(value)
    if number is None:
        return None
    if number > MAX_MUSCLE_KG:
        number /= 1000
    return round(number, 2) if MIN_MUSCLE_KG <= number <= MAX_MUSCLE_KG else None


def extract_body_metrics(body: Any) -> dict[str, Any]:
    total_average = body.get("totalAverage") if isinstance(body, dict) else None
    payload = total_average if isinstance(total_average, dict) else (body if isinstance(body, dict) else {})

    # Garmin API는 종종 grams 단위로 내려줌. 명시적 grams 키 우선 확인.
    weight_grams = first_number(payload, "weightInGrams", "weightGrams")
    if weight_grams is not None:
        weight = weight_grams / 1000
    else:
        weight = first_number(
            payload,
            "weightKg",
            "weightKG",
            "weightInKg",
            "bodyWeightKg",
            "weight",
            "bodyWeight",
            "totalWeight",
        )
        # 값이 있는데 범위를 넘으면 grams으로 간주한다(응답이 kg 키에 그램 값을 싣는 경우).
        if weight is not None and weight > MAX_WEIGHT_KG:
            weight = weight / 1000

    weigh_count = first_list_length(body, "dateWeightList", "weightSummaries", "allWeightMetrics", "weightEntries")
    if weight is not None and plausible_weight(weight) is None:
        # 0kg이나 500kg 같은 값은 저장하지 않는다. 값은 로그에 남기지 않는다.
        LOGGER.warning("garmin weight outside %s-%s kg ignored", MIN_WEIGHT_KG, MAX_WEIGHT_KG)
        weight, weigh_count = None, 0
    if weight is not None and weigh_count == 0:
        weigh_count = 1

    body_fat = first_number(
        payload,
        "bodyFat",
        "bodyFatPercentage",
        "bodyFatPercent",
        "fatPercentage",
        "percentFat",
    )
    # Garmin은 0~1 범위(소수)로도 0~100(%)로도 반환할 수 있어 정규화
    if body_fat is not None and body_fat <= 1.0:
        body_fat *= 100.0

    return {
        "weight_kg": round_or_none(weight, 2),
        "weight_measure_count": weigh_count,
        "visceral_fat": round_or_none(
            first_number(payload, "visceralFat", "visceralFatRating", "visceralFatMass"),
            2,
        ),
        "metabolic_age": _safe_metabolic_age(first_number(payload, "metabolicAge", "bodyAge", "metabolicBodyAge")),
        "body_fat_percent": round_or_none(body_fat, 1),
        "muscle_mass_kg": _muscle_mass_kg(first_number(payload, "muscleMass", "muscleMassInGrams")),
    }


def extract_sleep_hours(sleep: Any) -> float | None:
    dto = get_nested(sleep, "dailySleepDTO")
    sleep_seconds = first_number(dto, "sleepTimeSeconds")
    return round_or_none(None if sleep_seconds is None else sleep_seconds / 3600, 2)


def extract_sleep_score(sleep: Any) -> int | None:
    """Garmin 'overallSleepScore' (0-100). 다양한 응답 형태를 모두 시도."""
    dto = get_nested(sleep, "dailySleepDTO")
    # 최신 응답: dailySleepDTO.sleepScores.overall.value
    overall = get_nested(dto, "sleepScores", "overall")
    if isinstance(overall, dict):
        v = first_number(overall, "value", "score")
        if v is not None:
            return parse_int(v)
    # 구버전: dailySleepDTO.overallSleepScore (직접 숫자/딕셔너리)
    direct = get_nested(dto, "overallSleepScore")
    if isinstance(direct, dict):
        v = first_number(direct, "value", "score")
        if v is not None:
            return parse_int(v)
    if direct is not None:
        return parse_int(direct)
    # 또 다른 변형
    score = first_number(dto, "sleepScore", "overallSleepScoreValue")
    if score is not None:
        return parse_int(score)
    return None


# 급성 훈련 부하 키. 준비도 항목은 acuteLoad, 훈련 상태는 기기별 acuteTrainingLoadDTO.dailyTrainingLoadAcute다.
TRAINING_LOAD_KEYS = ("dailyTrainingLoadAcute", "acuteTrainingLoad", "acuteLoad", "trainingLoadAcute")


def _find_number(data: Any, keys: tuple[str, ...], depth: int) -> float | None:
    """키 중 하나의 숫자를 너비 우선으로 찾는다. depth는 내려갈 수 있는 단계 수다."""
    queue: list[tuple[Any, int]] = [(data, 0)]
    while queue:
        node, level = queue.pop(0)
        children: list[Any] = []
        if isinstance(node, dict):
            number = first_number(node, *keys)
            if number is not None:
                return number
            children = list(node.values())
        elif isinstance(node, list):
            children = node
        if level < depth:
            queue.extend((child, level + 1) for child in children if isinstance(child, (dict, list)))
    return None


def _entries_for_day(entries: list[dict[str, Any]], day: str) -> list[dict[str, Any]]:
    """calendarDate가 그날인 항목. 날짜 키가 하나도 없으면 그날 조회 결과로 보고 전부 쓴다.

    다른 날 항목은 쓰지 않는다. 지난 날을 다시 받을 때 최신 값이 과거 날짜에 들어가면 안 된다.
    """
    dated = [entry for entry in entries if entry.get("calendarDate")]
    if not dated:
        return entries
    return [entry for entry in dated if str(entry["calendarDate"])[:10] == day]


def extract_readiness_load(readiness: Any, day: str) -> int | None:
    """get_training_readiness(리스트)의 급성 부하. 하루에 여러 번 계산되므로 가장 늦은 항목을 쓴다."""
    if isinstance(readiness, dict):
        readiness = [readiness]
    if not isinstance(readiness, list):
        return None
    entries = _entries_for_day([entry for entry in readiness if isinstance(entry, dict)], day)
    entries.sort(key=lambda entry: str(entry.get("timestamp") or entry.get("timestampLocal") or ""))
    for entry in reversed(entries):
        number = first_number(entry, "acuteLoad", "acuteTrainingLoad")
        if number is not None:
            return parse_int(number)
    return None


def extract_status_load(status: Any, day: str) -> int | None:
    """get_training_status의 급성 부하. 값은 mostRecentTrainingStatus.latestTrainingStatusData.<기기 ID> 아래에 있다."""
    latest = get_nested(status, "mostRecentTrainingStatus", "latestTrainingStatusData")
    if not isinstance(latest, dict):
        return None
    devices = _entries_for_day([entry for entry in latest.values() if isinstance(entry, dict)], day)
    devices.sort(key=lambda entry: not entry.get("primaryTrainingDevice"))  # 주 기기 먼저
    for entry in devices:
        number = _find_number(entry, TRAINING_LOAD_KEYS, depth=2)
        if number is not None:
            return parse_int(number)
    return None


def extract_resting_hr(stats: Any, heart_rates: Any, sleep: Any) -> float | None:
    for payload in (heart_rates, sleep, stats):
        number = first_number(payload, "restingHeartRate")
        if number is not None:
            return round_or_none(number, 0)
    return None


def extract_steps(stats: Any) -> int | None:
    if not isinstance(stats, dict):
        return None
    for key in ("totalSteps", "steps", "stepCount"):
        value = parse_int(stats.get(key))
        if value is not None:
            return value
    return None


def extract_activity_totals(activities: list[dict[str, Any]]) -> dict[str, Any]:
    total_minutes = 0.0
    total_calories = 0.0
    count = 0
    for activity in activities:
        if not isinstance(activity, dict):
            continue
        duration = first_number(activity, "duration", "movingDuration", "elapsedDuration", "durationInSeconds")
        calories = first_number(activity, "calories")
        if duration is not None and duration > 0:
            total_minutes += duration / 60
        if calories is not None and calories > 0:
            total_calories += calories
        count += 1
    return {
        "exercise_minutes": round_or_none(total_minutes, 1) if count else 0.0,
        "exercise_calories": round_or_none(total_calories, 0) if count else 0.0,
        "activity_count": count,
    }


BODY_FIELDS = frozenset({"weight_kg", "weight_measure_count", "visceral_fat", "metabolic_age", "body_fat_percent",
                         "muscle_mass_kg"})
SLEEP_FIELDS = frozenset({"sleep_hours", "sleep_score"})
ACTIVITY_FIELDS = frozenset({"activity_count", "exercise_minutes", "exercise_calories", "exercise_source"})
EXERCISE_FIELDS = frozenset({"exercise_minutes", "exercise_calories", "exercise_source"})
ROW_FIELDS = frozenset(CSV_HEADERS[1:])


@dataclass
class DayFetch:
    """하루치 수집 결과. failed_fields는 원천 호출이 실패해 값을 알 수 없는 필드다(행에는 None)."""

    row: dict[str, Any]
    failed_fields: set[str]
    sources: dict[str, str]
    # dry-run 전용: 값 대신 값의 종류(단위 추정, 키 존재 여부)만 담는다.
    kinds: dict[str, Any] = field(default_factory=dict)
    # 설정으로 받지 않은 필드. 실패한 필드처럼 기존 값을 그대로 둔다.
    skipped_fields: set[str] = field(default_factory=set)


def _combine_fallback(primary: str, fallback: str) -> str:
    if fallback == CALL_OK:
        return CALL_OK
    return CALL_FAILED if CALL_FAILED in (primary, fallback) else CALL_EMPTY


def fetch_day_row(client: Any, day: str, log: CallLog | None = None, existing: dict[str, Any] | None = None,
                  training: bool = True) -> DayFetch:
    """하루치를 받는다. existing은 CSV의 그날 행이다. 활동이 있던 날이면 빈 활동 목록을 한 번 더 확인한다.

    training이 거짓이면 훈련 준비도·훈련 상태를 부르지 않고 급성 부하 칸의 기존 값을 그대로 둔다.
    """
    stats, stats_status = safe_call(client, "get_stats", day, log=log)
    heart_rates, hr_status = safe_call(client, "get_heart_rates", day, log=log)
    sleep, sleep_status = safe_call(client, "get_sleep_data", day, log=log)
    body, body_status = safe_call(client, "get_body_composition", day, log=log)
    had_activities = bool(existing) and (existing.get("activity_count") or 0) > 0
    activities, activities_status = fetch_activities_for_date(client, day, log=log, confirm_empty=had_activities)
    # 급성 훈련 부하. 준비도에서 값을 얻으면 훈련 상태는 부르지 않는다.
    readiness: Any = None
    training_payload: Any = None
    training_load: int | None = None
    training_unknown = False
    skipped: set[str] = set()
    if training:
        readiness, training_status = safe_call(client, "get_training_readiness", day, log=log)
        training_load = extract_readiness_load(readiness, day)
        training_calls = [training_status]
        if training_load is None:
            training_payload, status_call = safe_call(client, "get_training_status", day, log=log)
            training_load = extract_status_load(training_payload, day)
            training_status = _combine_fallback(training_status, status_call)
            training_calls.append(status_call)
        # 값을 못 얻었는데 두 호출 중 하나라도 실패했으면 값을 알 수 없는 것이다. 예전에는 준비도가 실패하고
        # 훈련 상태가 값 없이 성공하면 "값 없음"으로 보고 기존 값을 지웠다(재검토 SY12).
        training_unknown = training_load is None and CALL_FAILED in training_calls
    else:
        training_status = "skipped"
        skipped.add("training_load_acute")

    stats = stats if isinstance(stats, dict) else {}
    failed: set[str] = set()
    if body_status == CALL_FAILED:
        failed |= BODY_FIELDS
    if stats_status == CALL_FAILED:
        failed.add("steps")
    if sleep_status == CALL_FAILED:
        failed |= SLEEP_FIELDS

    body_metrics = extract_body_metrics(body)

    resting_hr = extract_resting_hr(stats, heart_rates, sleep)
    if resting_hr is None and CALL_FAILED in (stats_status, hr_status, sleep_status):
        failed.add("resting_hr")

    if activities_status == CALL_FAILED:
        # 활동 값이 0보다 크면 일일 요약보다 우선하므로, 활동을 못 받은 날은 운동 값을 정할 수 없다.
        failed |= ACTIVITY_FIELDS
        activity_totals: dict[str, Any] = {name: None for name in ACTIVITY_FIELDS}
    else:
        activity_totals = extract_activity_totals(activities or [])
        activity_totals["exercise_source"] = None
        if activity_totals["activity_count"]:
            # 활동이 있는 날은 활동 값만 쓴다. 일일 요약과 섞지 않는다(D3).
            activity_totals["exercise_source"] = EXERCISE_SOURCE_ACTIVITY
        elif stats_status == CALL_FAILED:
            # 활동이 없는 날의 운동 값은 일일 요약에서 오므로, 요약을 못 받았으면 정할 수 없다.
            failed |= EXERCISE_FIELDS
        else:
            # 활동이 없으면 일일 요약의 강도 운동 시간(보통+격렬, 실제 분)과 활동 칼로리로 채운다.
            # Garmin의 강도 운동 시간 목표는 격렬을 2배로 세지만, 화면은 "운동시간"이라 실제 분을 쓴다(D3).
            minutes = (parse_int(stats.get("moderateIntensityMinutes")) or 0) + (parse_int(stats.get("vigorousIntensityMinutes")) or 0)
            calories = parse_int(stats.get("activeKilocalories")) or 0
            activity_totals["exercise_minutes"] = float(minutes)
            activity_totals["exercise_calories"] = float(calories)
            if minutes > 0 or calories > 0:
                activity_totals["exercise_source"] = EXERCISE_SOURCE_INTENSITY

    if training_unknown:
        failed.add("training_load_acute")

    row = {
        "date": day,
        "weight_kg": body_metrics["weight_kg"],
        "weight_measure_count": body_metrics["weight_measure_count"],
        "exercise_minutes": activity_totals["exercise_minutes"],
        "exercise_calories": activity_totals["exercise_calories"],
        "activity_count": activity_totals["activity_count"],
        "steps": extract_steps(stats),
        "sleep_hours": extract_sleep_hours(sleep),
        "resting_hr": resting_hr,
        "visceral_fat": body_metrics["visceral_fat"],
        "metabolic_age": body_metrics["metabolic_age"],
        "body_fat_percent": body_metrics["body_fat_percent"],
        "sleep_score": extract_sleep_score(sleep),
        "training_load_acute": training_load,
        "exercise_source": activity_totals["exercise_source"],
        "muscle_mass_kg": body_metrics["muscle_mass_kg"],
    }
    for name in failed:
        row[name] = None
    sources = {
        "stats": stats_status, "heart_rates": hr_status, "sleep": sleep_status, "body": body_status,
        "activities": activities_status, "training": training_status,
    }
    kinds = probe_value_kinds(body, sleep, readiness, training_payload) if log is not None and log.keep_structures else {}
    return DayFetch(row=row, failed_fields=failed, sources=sources, kinds=kinds, skipped_fields=skipped)


def normalize_rows(rows: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    normalized = []
    for key in sorted(rows):
        row = {"date": key}
        for field in CSV_HEADERS[1:]:
            row[field] = rows[key].get(field)
        normalized.append(row)
    return normalized


# P5: 수면·훈련 부하 입력에 걸린 기능. 값이 채워지면 곧바로 예측에 영향을 주므로 기본은 꺼 두고,
# 켤지는 P7에서 백테스트로 정한다. config.json의 "features"로 켠다.
FEATURE_DEFAULTS = {
    "sleepMeasurementWeighting": False,  # 수면 점수 60 미만인 날의 측정 가중치를 낮춘다
    "loadMeasurementWeighting": False,  # 급성 부하 400 이상인 날의 측정 가중치를 낮춘다
    "plateauLoadClassification": False,  # 정체기를 부하 변화로 글리코겐/대사로 나눈다
    # 12주 예측과 목표 도달일에 느린 감량률(28일·56일 기울기)을 쓴다(legacy 목표-감쇠 모드용).
    "slowLongRangeRate": True,
    # 비율 기반 감쇠 예측 + 최근 가중 기울기 + 페이스 시나리오(기본 켜짐, false로 롤백 가능).
    "ratioDampingForecast": True,
    # 급성 훈련 부하를 받는다(하루에 호출 2건). 훈련 자료가 없는 계정은 꺼도 된다. 끄면 그 칸의 기존 값을 그대로 둔다.
    "trainingEndpoints": True,
}


# 다른 체중계로 잰 날처럼 체성분만 믿을 수 없는 날. 체중은 그대로 쓰고 이 필드만 요약과 모델에서 뺀다.
BODY_COMPOSITION_FIELDS = ("body_fat_percent", "visceral_fat", "metabolic_age", "muscle_mass_kg")


def excluded_body_composition_dates(config: dict[str, Any]) -> set[str]:
    """config.json의 excludedBodyComposition({"YYYY-MM-DD": "이유"})에서 날짜만 꺼낸다. 형식이 틀린 키는 버린다."""
    configured = config.get("excludedBodyComposition")
    if not isinstance(configured, dict):
        return set()
    dates = set()
    for key in configured:
        try:
            dates.add(date.fromisoformat(str(key)).isoformat())
        except ValueError:
            continue
    return dates


def exclude_body_composition(rows: list[dict[str, Any]], config: dict[str, Any]) -> list[dict[str, Any]]:
    """지정한 날의 체성분을 비운 행 목록. CSV의 값은 건드리지 않는다(설정에서 날짜를 지우면 되돌아온다)."""
    dates = excluded_body_composition_dates(config)
    if not dates:
        return rows
    return [{**row, **{name: None for name in BODY_COMPOSITION_FIELDS}} if row.get("date") in dates else row
            for row in rows]


def feature_flags(config: dict[str, Any]) -> dict[str, bool]:
    configured = config.get("features") if isinstance(config.get("features"), dict) else {}
    return {name: bool(configured.get(name, default)) for name, default in FEATURE_DEFAULTS.items()}


# 화면의 모델 검증 표가 쓰는 필드. 진단 전체(RMSE, bias, 표본 수)는 model_audit.py가 detail=True로 받는다.
MODEL_AUDIT_SCREEN_FIELDS = ("maeKg", "status")


LEGACY_MODEL_NAME = "multi_window_ewma_blend + exp_decay + dynamic_kcal_per_kg + exercise_efficiency"
MODEL_NAME = "recency_weighted_ratio_damping + pace_scenarios + body_composition_ewma_interp"


def _eta_tolerance(config: dict[str, Any]) -> float:
    """목표 도달 판정의 여유(kg). 감쇠 곡선은 목표에 닿지 않으므로 0 이하는 쓸 수 없다."""
    tolerance = parse_float(config.get("etaToleranceKg"))
    if tolerance is None:
        return ETA_TOLERANCE_KG
    if tolerance <= 0:
        # 여유가 0 이하면 감량 중에도 도달일이 항상 "2년 이후"가 된다(재검토 MD9).
        LOGGER.warning("etaToleranceKg must be above 0; using %s", ETA_TOLERANCE_KG)
        return ETA_TOLERANCE_KG
    return tolerance


def _screen_gate(gate: dict[str, Any], detail: bool) -> dict[str, Any]:
    """섀도 게이트 결과. 화면은 결과만 쓴다. 후보별 판정과 기준은 model_audit.py가 detail=True로 받는다."""
    return gate if detail else {key: value for key, value in gate.items() if key not in ("candidates", "gate")}


def _empty_summary(config: dict[str, Any], detail: bool) -> dict[str, Any]:
    """행이 하나도 없을 때의 요약. 자료가 있을 때와 키가 같다(값만 비어 있다).

    예전에는 키 17개가 없었다(재검토 MD9). 테스트가 두 요약의 키를 맞춰 본다.
    """
    kcal_to_kg = parse_float(config.get("kcalToKgFactor")) or 7700.0
    trend_window = int(config.get("exerciseTrendWindow") or 28)
    features = feature_flags(config)
    damping_gamma = clamp_damping_gamma(parse_float(config.get("dampingGamma")))
    dose_change_date = parse_iso_date_str(config.get("doseChangeDate"))
    loss_rate_detail = compute_weekly_loss_rate([], "1970-01-01")
    loss_rate_detail.update({
        "rateSource": None,
        "longRangeApplied": False,
        "weeklyLossPct": None,
        "dampingGamma": round(damping_gamma, 4),
        "doseChangeDate": dose_change_date,
        "doseChangeApplied": False,
    })
    ci_calibration = replay_ci_hit_rate({"samples": {}, "horizons": ()}, [], [])
    data_quality = data_quality_diagnostics([])
    data_quality["implausibleWeights"] = 0
    trend = model_trend_exposure(None, None)
    trend["rateSource"] = None
    return {
        "generatedAt": datetime.now(timezone.utc).replace(microsecond=0, tzinfo=None).isoformat() + "Z",
        "current": {
            "weightKg": None, "weightDate": None, "weightMa7Kg": None, "weightMa14Kg": None, "weightEwmaKg": None,
            "bmi": None,
            "bodyFatPercent": None, "bodyFatDelta30d": None,
            "bodyFatKg": None, "bodyFatKgDelta30d": None,
            "visceralFat": None,
            "muscleMassKg": None, "muscleMassDelta30d": None,
        },
        "rolling": {
            "weeklyLossRateKg": None,
            "last7ExerciseMinutes": 0,
            "last7ExerciseCalories": 0,
            "last7StepsTotal": 0,
            "last7StepsAvg": None,
            "last7ActiveDays": 0,
            "last7WeightRangeKg": None,
            "last7SleepHoursAvg": None,
            "last7RestingHrAvg": None,
            "exerciseTrend": build_exercise_trend([]),
            "lossRateDetail": loss_rate_detail,
        },
        "predictions": {"oneMonthWeightKg": None, "threeMonthWeightKg": None, "scenarios": {}},
        "goal": {
            "startWeightKg": parse_float(config.get("startWeightKg")),
            "checkpointWeightKg": parse_float(config.get("checkpointWeightKg")),
            "checkpointRemainingKg": None,
            "checkpointReached": False,
            "checkpointEtaDays": None,
            "checkpointEtaDate": None,
            "checkpointEtaStatus": "unknown",
            "targetWeightKg": parse_float(config.get("targetWeightKg")),
            "extendedTargetWeightKg": parse_float(config.get("extendedTargetWeightKg")),
            "remainingKg": None,
            "etaDays": None,
            "etaDate": None,
            "etaRangeDays": None,
            "etaStatus": "unknown",
            "etaToleranceKg": _eta_tolerance(config),
        },
        "lossIntensity": None,
        "plateau": {"detected": False, "startDate": None, "durationDays": 0, "weeklyChangeDelta": None, "type": None},
        "bodyCompositionMeta": {"measuredDays": 0, "estimatedDays": 0, "hasEstimated": False},
        "predictionCI": {
            "stdResidual": None,
            "series": [],
            "hitRate": {},
            "calibration": {"status": ci_calibration["status"], "targetHitRate": ci_calibration["targetHitRate"],
                            "method": ci_calibration["method"], "notes": []},
        },
        "modelDiagnostics": {
            "model": MODEL_NAME if features["ratioDampingForecast"] else LEGACY_MODEL_NAME,
            "confidence": {"level": "low", "label": "낮음", "score": 0, "reasons": ["데이터 없음"]},
            "coverage": {"measuredDays": 0, "totalDays": 0, "pct": 0},
            "dataQuality": data_quality,
            "trend": trend,
            "selectedModel": _screen_gate(shadow_gate({}), detail),
            "longRange": long_range_assessment({}),
            "trendWindows": {},
            "residualStdKg": None,
            "backtest": {},
            "backtestSampleCounts": {},
            "modelAudit": {},
            "kcalPerKg": round(kcal_to_kg, 0),
            "kcalPerKgSource": "default",
            "calibration": compute_calibration([], None, kcal_to_kg, window=trend_window),
            "ciCalibration": ci_calibration,
            **({"regimes": regime_split({})} if detail else {}),
        },
        "insight": {"headline": None, "lines": [], "state": None, "stale": False},
        "coverage": {
            "last30Measured": 0,
            "last30Total": 0,
            "last30Pct": 0,
            "windowStart": None,
            "windowEnd": None,
            "lastMeasurementAt": None,
            "daysSinceLastMeasurement": None,
        },
        "series": {"daily": [], "ewma": [], "muscleMass": [], "bodyComposition": [], "prediction": []},
    }


def build_summary(rows: list[dict[str, Any]], config: dict[str, Any], detail: bool = False,
                  today: str | None = None) -> dict[str, Any]:
    """CSV 행으로 요약을 만든다. detail이면 진단 전체를 담는다(model_audit.py).

    today(YYYY-MM-DD, KST)는 아직 끝나지 않은 날이다. 그 날의 행은 7일 집계와 측정률에서 뺀다.
    주지 않으면 마지막 행을 오늘로 본다. 오늘 행이 없는 CSV(오늘 호출이 모두 실패한 실행 등)에서는 그 가정이
    완료된 어제를 집계에서 뺐다(재검토 MD9). 수집과 요약 다시 만들기는 오늘 날짜를 넘긴다.
    """
    if not rows:
        return _empty_summary(config, detail)

    # CSV를 손으로 고쳐 들어온 터무니없는 체중(예: 841)은 모델에 넣지 않는다. CSV의 값은 건드리지 않는다.
    implausible_weights = sum(1 for row in rows if row.get("weight_kg") is not None and plausible_weight(row.get("weight_kg")) is None)
    if implausible_weights:
        rows = [{**row, "weight_kg": plausible_weight(row.get("weight_kg"))} for row in rows]
    rows = exclude_body_composition(rows, config)

    all_dates = [row["date"] for row in rows]
    weights_by_date = {row["date"]: row.get("weight_kg") for row in rows}
    daily_series = []
    latest_weight_row = None

    for row in rows:
        day = row["date"]
        weight = row.get("weight_kg")
        daily_series.append({"date": day, "valueKg": weight})
        if weight is not None:
            latest_weight_row = row

    # EWMA 계산 — Phase 4: 컨텍스트(수면 점수·훈련 부하)가 있으면 측정 가중치 적용
    all_weights = [row.get("weight_kg") for row in rows]
    features = feature_flags(config)
    ewma_weights = [
        measurement_weight(row, use_sleep=features["sleepMeasurementWeighting"], use_load=features["loadMeasurementWeighting"])
        for row in rows
    ]
    # 추세에서 크게 벗어난 측정은 일부만 반영한다(재검토 MD8). 그런 측정의 날짜를 화면이 차트에 표시한다.
    ewma_values, ewma_limited = ewma_with_limits(all_weights, weights=ewma_weights)
    limited_dates = [all_dates[i] for i, was_limited in enumerate(ewma_limited) if was_limited]
    # D4: 마지막 행은 아직 끝나지 않은 오늘이다. 체중이 없으면 EWMA 계열에 넣지 않는다
    # (전날 값을 그대로 이은 점이 추세 기울기를 0 쪽으로 끌고 차트에도 측정 없는 점을 찍는다).
    ewma_days = len(rows) if rows[-1].get("weight_kg") is not None or len(rows) == 1 else len(rows) - 1
    ewma_series = [{"date": all_dates[i], "valueKg": ewma_values[i]} for i in range(ewma_days)]

    latest_date = rows[-1]["date"]
    last_index = len(rows) - 1
    current_weight = latest_weight_row.get("weight_kg") if latest_weight_row else None
    weight_date = latest_weight_row.get("date") if latest_weight_row else None
    current_ma7 = rolling_average(weights_by_date, all_dates, last_index, 7)
    current_ma14 = rolling_average(weights_by_date, all_dates, last_index, 14)
    current_ewma = ewma_values[-1] if ewma_values else None

    def _latest_with_delta(key: str, delta_days: int = 30, digits: int = 1):
        """최신 유효값과 delta_days 이전 값과의 차이. 값이 없으면 (None, None)."""
        latest = latest_day = None
        for r in reversed(rows):
            v = parse_float(r.get(key))
            if v is not None:
                latest, latest_day = v, r["date"]
                break
        if latest is None:
            return None, None
        cutoff = (date.fromisoformat(latest_day) - timedelta(days=delta_days)).isoformat()
        past = None
        for r in reversed(rows):
            if r["date"] <= cutoff:
                v = parse_float(r.get(key))
                if v is not None:
                    past = v
                    break
        return round(latest, digits), (round(latest - past, digits) if past is not None else None)

    body_fat_percent_val, body_fat_delta_30d = _latest_with_delta("body_fat_percent")
    visceral_fat_val, _ = _latest_with_delta("visceral_fat", digits=0)
    muscle_mass_val, muscle_mass_delta_30d = _latest_with_delta("muscle_mass_kg")

    def _row_body_fat_kg(row: dict[str, Any]) -> float | None:
        w = parse_float(row.get("weight_kg"))
        bf = parse_float(row.get("body_fat_percent"))
        if w is not None and w > 0 and bf is not None and bf > 0:
            return w * bf / 100.0
        return None

    body_fat_kg_val = None
    body_fat_kg_delta_30d = None
    latest_bf_day = None
    for r in reversed(rows):
        bf_kg = _row_body_fat_kg(r)
        if bf_kg is not None:
            body_fat_kg_val = round(bf_kg, 2)
            latest_bf_day = r["date"]
            break
    if body_fat_kg_val is not None and latest_bf_day is not None:
        cutoff = (date.fromisoformat(latest_bf_day) - timedelta(days=30)).isoformat()
        for r in reversed(rows):
            if r["date"] <= cutoff:
                past_bf_kg = _row_body_fat_kg(r)
                if past_bf_kg is not None:
                    body_fat_kg_delta_30d = round(body_fat_kg_val - round(past_bf_kg, 2), 2)
                    break

    body_comp_series, body_comp_meta = build_body_composition_series(rows, ewma_series)

    kcal_to_kg_default = parse_float(config.get("kcalToKgFactor")) or 7700.0
    height_cm = parse_float(config.get("heightCm"))
    current_bmi = (
        round(current_weight / ((height_cm / 100.0) ** 2), 1)
        if (current_weight is not None and height_cm is not None and height_cm > 0)
        else None
    )
    body_fat_pct: float | None = None
    for r in reversed(rows[-14:] if len(rows) > 14 else rows):
        v = parse_float(r.get("body_fat_percent"))
        if v is not None:
            body_fat_pct = v
            break
    kcal_to_kg, kcal_source = kcal_per_kg(body_fat_pct, current_weight, height_cm, default=kcal_to_kg_default)
    if kcal_source == "body_fat":
        # M9: 체지방 티어는 측정 이력 전체에 ±0.5%p 이력 현상을 두고 정한다(경계 근처에서 오락가락하지 않게).
        tiered = body_fat_tier_value([parse_float(r.get("body_fat_percent")) for r in rows])
        if tiered is not None:
            kcal_to_kg = tiered

    # 감량률은 EWMA 기울기만으로 정한다. exerciseTrendWindow는 운동 추세, 보정, 백테스트의 학습 창에만 쓴다.
    trend_window = int(config.get("exerciseTrendWindow") or 28)
    use_ratio_damping = features["ratioDampingForecast"]
    damping_gamma = clamp_damping_gamma(parse_float(config.get("dampingGamma")))
    dose_change_date = parse_iso_date_str(config.get("doseChangeDate"))

    loss_rate_detail = compute_weekly_loss_rate(ewma_series, ewma_series[-1]["date"])
    dose_change_applied = False
    if use_ratio_damping:
        if loss_rate_detail["blended"] is not None:
            recency = compute_recency_weekly_loss_rate(
                ewma_series, ewma_series[-1]["date"], dose_change_date=dose_change_date,
            )
            if recency["weeklyLossKg"] is not None:
                weekly_loss_rate = recency["weeklyLossKg"]
                loss_rate_detail["blended"] = weekly_loss_rate
                loss_rate_detail["model"] = "recency_weighted_ratio_damping"
                dose_change_applied = bool(recency["doseChangeApplied"])
            else:
                weekly_loss_rate = loss_rate_detail["blended"]
        else:
            weekly_loss_rate = None
    else:
        weekly_loss_rate = loss_rate_detail["blended"]

    # 첫 측정 후 28일 창의 EWMA 점이 모자라면(대략 처음 13일) 감량률을 판단할 수 없다.
    # 이때는 예측을 숨기지 않고 현재 EWMA 수준을 그대로 잇는다(감량률 0으로 계산되는 평평한 예측).
    warming_up: tuple[int, int] | None = None
    if weekly_loss_rate is None and current_ewma is not None:
        warming_up = (
            loss_rate_detail["windowPoints"].get("28d", 0),
            loss_rate_detail["longWindowMinPoints"],
        )
    if warming_up:
        loss_rate_detail["rateSource"] = "cold_start_flat"
    elif weekly_loss_rate is not None:
        loss_rate_detail["rateSource"] = "recency_weighted_ratio" if use_ratio_damping else "multi_window_blend"
    else:
        loss_rate_detail["rateSource"] = None

    weekly_loss_pct = (
        round((weekly_loss_rate / current_ewma) * 100.0, 2)
        if (weekly_loss_rate is not None and current_ewma and current_ewma > 0)
        else None
    )
    loss_rate_detail["weeklyLossPct"] = weekly_loss_pct
    loss_rate_detail["dampingGamma"] = round(damping_gamma, 4)
    loss_rate_detail["doseChangeDate"] = dose_change_date
    loss_rate_detail["doseChangeApplied"] = dose_change_applied

    # D4: 활동 집계는 완료된 날(오늘 행 제외)만 쓴다. 이력이 하루뿐이면 그 하루를 쓴다.
    as_of = today or rows[-1]["date"]
    complete_rows = [row for row in rows if row["date"] < as_of] or rows
    last7 = complete_rows[-7:]
    weight_values = [row.get("weight_kg") for row in last7 if row.get("weight_kg") is not None]
    steps_values = [row.get("steps") for row in last7 if row.get("steps") is not None]
    sleep_values = [parse_float(row.get("sleep_hours")) for row in last7]
    sleep_values = [v for v in sleep_values if v is not None]
    rhr_values = [parse_float(row.get("resting_hr")) for row in last7]
    rhr_values = [v for v in rhr_values if v is not None]
    active_days = sum(1 for row in last7 if (row.get("exercise_minutes") or 0) > 0)

    rolling = {
        "weeklyLossRateKg": weekly_loss_rate if weekly_loss_rate and weekly_loss_rate > 0 else None,
        "last7ExerciseMinutes": round(sum((row.get("exercise_minutes") or 0) for row in last7), 1),
        "last7ExerciseCalories": round(sum((row.get("exercise_calories") or 0) for row in last7), 0),
        "last7StepsTotal": sum(steps_values) if steps_values else 0,
        "last7StepsAvg": round_or_none(mean(steps_values), 0),
        "last7ActiveDays": active_days,
        "last7WeightRangeKg": round_or_none((max(weight_values) - min(weight_values)) if len(weight_values) >= 2 else None, 2),
        "last7SleepHoursAvg": round_or_none(mean(sleep_values), 2) if sleep_values else None,
        "last7RestingHrAvg": round_or_none(mean(rhr_values), 1) if rhr_values else None,
    }

    exercise_trend = build_exercise_trend(complete_rows, window=trend_window)
    pct_deltas = config.get("scenarioExercisePctDelta") or {}
    opt_pct = parse_float(pct_deltas.get("optimistic")) or 0.30
    con_pct = parse_float(pct_deltas.get("conservative")) or -0.30

    recent7_avg_kcal = exercise_trend["recent7Avg"] or 0.0
    base_trend_loss = weekly_loss_rate if weekly_loss_rate is not None else 0.0
    # 12주 값과 목표 도달일: 비율 감쇠 모드에서는 recency rate + γ 감쇠로 일관 계산하고,
    # legacy 모드에서는 느린 감량률(28일·56일 기울기의 평균)을 쓴다.
    long_range_rate = None if use_ratio_damping else (loss_rate_detail.get("longRangeRate") if features["slowLongRangeRate"] else None)
    loss_rate_detail["longRangeApplied"] = long_range_rate is not None

    # Phase 1A: 운동 효율 캘리브레이션 (kcal_to_kg는 위에서 정한 동적 값 사용)
    calibration = compute_calibration(complete_rows, weekly_loss_rate, kcal_to_kg, window=trend_window)
    efficiency = calibration.get("exerciseEfficiency") or 1.0

    start_weight_cfg = parse_float(config.get("startWeightKg"))
    checkpoint_weight = parse_float(config.get("checkpointWeightKg"))
    target_weight = parse_float(config.get("targetWeightKg"))
    extended_target_weight = parse_float(config.get("extendedTargetWeightKg"))
    scenarios: dict[str, Any] = {}
    prediction_start = current_ewma  # 체중이 하나라도 있으면 EWMA가 있다
    if prediction_start is not None:
        if use_ratio_damping:
            base_ratio = (base_trend_loss / prediction_start) if (prediction_start > 0 and not warming_up) else 0.0
            pace_scenarios = build_pace_scenarios(
                prediction_start, base_ratio, gamma=damping_gamma, warming_up=bool(warming_up),
            )
            for name, sdef in pace_scenarios.items():
                effective_loss = sdef["effective_weekly_loss_kg"]
                scenarios[name] = {
                    "threeMonthWeightKg": None,
                    "weeklyKcalDelta": 0.0,
                    "effectiveWeeklyLossKg": round_or_none(effective_loss, 4),
                    "longRangeWeeklyLossKg": None,
                    "weeklyLossPct": sdef["weekly_loss_pct"],
                    "paceMultiplier": sdef["pace_multiplier"],
                    "label": sdef["label"],
                    "description": sdef["description"],
                    "assumptionText": sdef["assumption_text"],
                }
        else:
            # legacy: 활동 로그 기반 시나리오
            smart_scenarios = build_smart_scenarios(
                exercise_trend, opt_pct, con_pct, recent7_avg_kcal,
                session_kcal=average_session_kcal(complete_rows, window=trend_window),
            )
            for name, sdef in smart_scenarios.items():
                extra_weekly_kcal = sdef["extra_weekly_kcal"]
                extra_weekly_loss_kg = (extra_weekly_kcal / kcal_to_kg) * efficiency
                effective_loss = base_trend_loss + extra_weekly_loss_kg
                long_loss = long_range_rate + extra_weekly_loss_kg if long_range_rate is not None else None
                scen_pct = round((effective_loss / prediction_start) * 100.0, 2) if prediction_start > 0 else 0.0
                scenarios[name] = {
                    "threeMonthWeightKg": None,
                    "weeklyKcalDelta": round_or_none(extra_weekly_kcal, 1),
                    "effectiveWeeklyLossKg": round_or_none(effective_loss, 4),
                    "longRangeWeeklyLossKg": round_or_none(long_loss, 4),
                    "weeklyLossPct": scen_pct,
                    "paceMultiplier": None,
                    "label": sdef["label"],
                    "description": sdef["description"],
                    "assumptionText": sdef["description"],
                }

    # base 시나리오의 effective_weekly_loss 를 예측/ETA/CI 에 사용
    base_effective_loss = scenarios.get("base", {}).get("effectiveWeeklyLossKg") or 0.0
    base_long_range_loss = scenarios.get("base", {}).get("longRangeWeeklyLossKg")

    # M5: ETA는 예측 곡선(감쇠)이 목표 + ε 이하로 처음 내려가는 날이다. 최대 104주까지 보고 닿지 않으면 beyond다.
    eta_tolerance = _eta_tolerance(config)

    remaining_kg = None
    eta_status, eta_days = "unknown", None
    eta_range_days = None
    if target_weight is not None and prediction_start is not None:
        remaining_kg = round_or_none(prediction_start - target_weight, 2)
        eta_status, eta_days = projected_eta(
            prediction_start, base_effective_loss, target_weight, eta_tolerance,
            long_weekly_loss=base_long_range_loss,
            ratio_damping=use_ratio_damping, gamma=damping_gamma,
        )
        if warming_up and eta_status == "no_loss":
            # 감량률을 아직 정할 수 없는 초기다. "감량 추세 아님"이 아니라 모르는 것이다(배지는 "추세 판단 중").
            eta_status = "unknown"
    eta_date = (date.fromisoformat(latest_date) + timedelta(days=eta_days)).isoformat() if eta_days is not None else None

    checkpoint_remaining_kg = None
    checkpoint_reached = False
    checkpoint_eta_status, checkpoint_eta_days = "unknown", None
    if checkpoint_weight is not None and prediction_start is not None:
        checkpoint_remaining_kg = round_or_none(prediction_start - checkpoint_weight, 2)
        checkpoint_reached = prediction_start <= checkpoint_weight
        checkpoint_eta_status, checkpoint_eta_days = projected_eta(
            prediction_start, base_effective_loss, checkpoint_weight, eta_tolerance,
            long_weekly_loss=base_long_range_loss,
            ratio_damping=use_ratio_damping, gamma=damping_gamma,
        )
        if warming_up and checkpoint_eta_status == "no_loss":
            checkpoint_eta_status = "unknown"
    checkpoint_eta_date = (
        (date.fromisoformat(latest_date) + timedelta(days=checkpoint_eta_days)).isoformat()
        if checkpoint_eta_days is not None else None
    )

    # P6: 모든 모델을 같은 기준 시점·같은 실측 매칭으로 한 번에 평가한다. CI·신뢰도·화면이 같은 결과를 쓴다.
    # 80% 구간은 1~12주를 모두 평가한 오차로 만든다(재검토 MD3). 비교 표·게이트·신뢰도는 그중 네 기간만 쓴다.
    backtest_run = run_backtest(
        rows[:ewma_days], ewma_series,
        target_weight=target_weight,
        train_window=trend_window,
        horizons=CI_HORIZONS,
        use_long_rate=features["slowLongRangeRate"],
        use_ratio_damping=use_ratio_damping,
        damping_gamma=damping_gamma,
        dose_change_date=dose_change_date,
    )
    display_horizons = [f"{horizon}d" for horizon in BACKTEST_HORIZONS]
    backtest = {horizon: backtest_run["models"]["current"][horizon] for horizon in display_horizons}
    prediction_ci = compute_prediction_ci(
        ewma_series,
        daily_series,
        base_effective_loss,
        target_weight=target_weight,
        backtest_samples=backtest_run["samples"],
        start_date=latest_date,  # 예측선과 같은 날짜에 점을 찍는다(EWMA 계열은 어제에서 끝날 수 있다)
        long_weekly_loss=base_long_range_loss,
        ratio_damping=use_ratio_damping,
        gamma=damping_gamma,
    )
    loss_intensity = classify_loss_intensity(
        base_effective_loss if base_effective_loss > 0 else None,
        current_ewma,
    )
    # 정체는 마지막 측정일까지의 추세로 판정한다. 그 뒤의 EWMA는 측정 없이 이어 붙인 값이다.
    plateau = detect_plateau(ewma_series, rows=rows if features["plateauLoadClassification"] else None,
                             measured_until=weight_date)
    trend_state = classify_trend_state(ewma_series, weekly_loss_rate, plateau)
    days_since = max((date.fromisoformat(as_of) - date.fromisoformat(weight_date)).days, 0) if weight_date else None
    insight = build_insight(current_weight, current_ewma, loss_intensity, plateau, trend_state, weekly_loss_rate, remaining_kg,
                            weight_date=weight_date, latest_date=as_of, days_since=days_since)

    # rolling에 exerciseTrend 추가
    rolling["exerciseTrend"] = exercise_trend
    rolling["lossRateDetail"] = loss_rate_detail

    # 측정 커버리지 (최근 30일, D4: 완료된 날만)
    last30 = complete_rows[-30:]
    measured_count = sum(1 for r in last30 if r.get("weight_kg") is not None)
    coverage_pct = round(measured_count / len(last30) * 100, 0) if last30 else 0

    # 마지막 측정일과 그 뒤로 지난 날 수(오늘 기준).
    last_measurement_date = weight_date

    # ETA 범위는 시나리오 곡선에서 구한다(낙관 = 가장 이른 날, 보수 = 가장 늦은 날).
    if eta_status == "date" and scenarios:
        def _scenario_eta(name: str) -> tuple[str, int | None]:
            scenario = scenarios.get(name, {})
            return projected_eta(
                prediction_start, scenario.get("effectiveWeeklyLossKg"), target_weight, eta_tolerance,
                long_weekly_loss=scenario.get("longRangeWeeklyLossKg"),
                ratio_damping=use_ratio_damping, gamma=damping_gamma,
            )

        fast_status, fast_days = _scenario_eta("optimistic")
        slow_status, slow_days = _scenario_eta("conservative")
        if fast_status == "date":
            eta_range_days = {"min": fast_days, "max": slow_days if slow_status == "date" else None, "maxBeyond": slow_status != "date"}

    # M6: 시나리오마다 자기 곡선과 구간을 내보낸다(13점). 카드 값은 이 시계열의 마지막 점이다.
    spreads_by_week = {
        index: round(abs(point["upper80"] - point["central"]), 2)
        for index, point in enumerate(prediction_ci.get("series") or [], start=1)
    }
    if prediction_start is not None:
        for name, scenario in scenarios.items():
            series = build_scenario_series(
                latest_date, prediction_start, scenario["effectiveWeeklyLossKg"] or 0.0,
                target_weight, spreads_by_week,
                long_weekly_loss=scenario.get("longRangeWeeklyLossKg"),
                ratio_damping=use_ratio_damping, gamma=damping_gamma,
            )
            scenario["series"] = series
            scenario["threeMonthWeightKg"] = series[-1]["valueKg"]
    base_series = scenarios.get("base", {}).get("series") or []
    one_month_weight = base_series[4]["valueKg"] if len(base_series) > 4 else None
    three_month_weight = base_series[-1]["valueKg"] if base_series else None

    # 화면의 7/14/28일 추세. 감량률을 구할 때 낸 기울기를 그대로 쓴다(예전에는 같은 값을 따로 한 번 더 계산했다).
    trend_windows = {
        key: {"weeklyLossKg": loss_rate_detail["windowSlopes"].get(key), "points": loss_rate_detail["windowPoints"].get(key, 0)}
        for key in ("7d", "14d", "28d")
    }

    confidence = classify_prediction_confidence(
        coverage_pct=coverage_pct,
        measured_days=measured_count,
        std_residual=prediction_ci.get("stdResidual"),
        backtests=backtest,
        warming_up=warming_up,
    )

    # 요약의 측정률(coverage)과 같은 창을 센다: 완료된 날만, 오늘 행 제외(재검토 MD6).
    data_quality = data_quality_diagnostics(complete_rows, limited_dates=limited_dates)
    data_quality["implausibleWeights"] = implausible_weights

    model_audit = {
        name: {
            horizon: backtest_run["models"][name][horizon] if detail else {
                key: backtest_run["models"][name][horizon].get(key) for key in MODEL_AUDIT_SCREEN_FIELDS
            }
            for horizon in display_horizons
        }
        for name in SHADOW_MODELS
    }
    selection_gate = _screen_gate(shadow_gate(backtest_run["models"]), detail)
    ci_calibration = replay_ci_hit_rate(backtest_run, rows[:ewma_days], ewma_series)
    # 화면은 네 기간의 적중률만 쓴다. 12주 전체는 ciCalibration에 있다.
    prediction_ci["hitRate"] = {horizon: ci_calibration["hitRate"].get(horizon) for horizon in display_horizons}
    prediction_ci["calibration"] = {
        "status": ci_calibration["status"],
        "targetHitRate": ci_calibration["targetHitRate"],
        "method": ci_calibration["method"],
        "notes": [],
    }

    if warming_up:
        trend_display = warming_up_trend_exposure(*warming_up)
    else:
        recent_window_change = loss_rate_detail.get("windowSlopes", {}).get("7d")
        trend_display = model_trend_exposure(recent_window_change, weekly_loss_rate)
        trend_display["rateSource"] = loss_rate_detail["rateSource"]

    model_diagnostics = {
        "model": MODEL_NAME if use_ratio_damping else LEGACY_MODEL_NAME,
        "confidence": confidence,
        "coverage": {
            "measuredDays": measured_count,
            "totalDays": len(last30),
            "pct": coverage_pct,
        },
        "dataQuality": data_quality,
        "trend": trend_display,
        # 섀도 비교 결과. 예측은 항상 운영 모델(current)로 계산한다(affectsPrediction=false).
        "selectedModel": selection_gate,
        # 3개월 값에 "장기 추정" 표시를 붙일지. 신뢰도 등급(confidence)과는 따로 본다.
        "longRange": long_range_assessment(backtest_run["models"]),
        "trendWindows": trend_windows,
        "residualStdKg": prediction_ci.get("stdResidual"),
        "backtest": backtest,
        "backtestSampleCounts": {horizon: backtest_run["sampleCounts"][horizon] for horizon in display_horizons},
        "modelAudit": model_audit,
        "kcalPerKg": round(kcal_to_kg, 0),
        "kcalPerKgSource": kcal_source,
        "calibration": calibration,
        "ciCalibration": ci_calibration,
        # 추세별 성적(재검토 MD4). 요약 파일에는 넣지 않고 model_audit.py(detail=True)만 받는다.
        **({"regimes": regime_split(backtest_run["samples"])} if detail else {}),
    }

    return {
        "generatedAt": datetime.now(timezone.utc).replace(microsecond=0, tzinfo=None).isoformat() + "Z",
        "current": {
            "weightKg": current_weight,
            "weightDate": weight_date,
            "weightMa7Kg": current_ma7,
            "weightMa14Kg": current_ma14,
            "weightEwmaKg": current_ewma,
            "bmi": current_bmi,
            "bodyFatPercent": body_fat_percent_val,
            "bodyFatDelta30d": body_fat_delta_30d,
            "bodyFatKg": body_fat_kg_val,
            "bodyFatKgDelta30d": body_fat_kg_delta_30d,
            "visceralFat": visceral_fat_val,
            "muscleMassKg": muscle_mass_val,
            "muscleMassDelta30d": muscle_mass_delta_30d,
        },
        "rolling": rolling,
        "predictions": {
            "oneMonthWeightKg": one_month_weight,
            "threeMonthWeightKg": three_month_weight,
            "scenarios": scenarios,
        },
        "goal": {
            "startWeightKg": start_weight_cfg,
            "checkpointWeightKg": checkpoint_weight,
            "checkpointRemainingKg": checkpoint_remaining_kg,
            "checkpointReached": checkpoint_reached,
            "checkpointEtaDays": checkpoint_eta_days,
            "checkpointEtaDate": checkpoint_eta_date,
            "checkpointEtaStatus": checkpoint_eta_status,
            "targetWeightKg": target_weight,
            "extendedTargetWeightKg": extended_target_weight,
            "remainingKg": remaining_kg,
            "etaDays": eta_days,
            "etaDate": eta_date,
            "etaRangeDays": eta_range_days,
            # reached / date / beyond(2년 안에 닿지 않음) / no_loss(감량 추세 아님) / unknown
            "etaStatus": eta_status,
            "etaToleranceKg": eta_tolerance,
        },
        "lossIntensity": loss_intensity,
        "plateau": plateau,
        "bodyCompositionMeta": body_comp_meta,
        "predictionCI": prediction_ci,
        "modelDiagnostics": model_diagnostics,
        "insight": insight,
        "coverage": {
            "last30Measured": measured_count,
            "last30Total": len(last30),
            "last30Pct": coverage_pct,
            # 위 숫자를 센 창의 첫날과 마지막 날. 화면의 측정 점이 같은 날짜를 그린다(재검토 MD6).
            "windowStart": last30[0]["date"] if last30 else None,
            "windowEnd": last30[-1]["date"] if last30 else None,
            "lastMeasurementAt": last_measurement_date,
            "daysSinceLastMeasurement": days_since,
        },
        "series": {
            "daily": daily_series,
            # P9: 두 소비자(이 페이지, 개인 대시보드)가 읽는 계열만 남긴다. ma14·7일 평균·걸음·운동 시계열과
            # predictionCI.series의 중복 사본은 아무도 읽지 않아 뺐다(README의 소비자 목록 참고).
            "ewma": ewma_series,
            # 근육량은 잰 날만 싣는다(체성분을 주는 체중계로 잰 날).
            "muscleMass": [{"date": row["date"], "valueKg": row["muscle_mass_kg"]} for row in rows
                           if row.get("muscle_mass_kg") is not None],
            "bodyComposition": body_comp_series,
            "prediction": [{"date": pt["date"], "valueKg": pt["valueKg"]} for pt in base_series],
        },
    }


def _row_is_empty(row: dict[str, Any]) -> bool:
    """핵심 필드가 전부 None/0 이면 API 실패로 간주."""
    key_fields = ("weight_kg", "steps", "sleep_hours", "resting_hr", "activity_count")
    return all(row.get(f) in (None, 0) for f in key_fields)


# "없음"이 None이 아니라 0으로 오는 횟수 필드. protect는 이 값이 줄어드는 것을 막는다.
COUNT_FIELDS = ("activity_count", "weight_measure_count")


def _is_zero(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and value == 0


def _loses_value(before: Any, after: Any) -> bool:
    """값이 있던 칸이 빈 값이 되거나, 0이 아니던 숫자가 0이 되는가.

    활동 수·운동 시간·운동 칼로리·측정 횟수는 "없음"이 None이 아니라 0으로 온다.
    """
    if before is None:
        return False
    return after is None or (_is_zero(after) and not _is_zero(before))


def merge_day_row(existing: dict[str, Any] | None, fetched: DayFetch, protect: bool = False) -> tuple[dict[str, Any], set[str]]:
    """필드 단위 병합. 원천 호출이 실패한 필드는 기존 값을 유지하고, 성공했는데 값이 없을 때만 비운다.

    protect면 긴 backfill에서 값을 잃지 않게 다음을 지킨다(재검토 SY1). 남긴 필드 이름도 돌려준다.
    - 값이 있던 칸을 빈 값이나 0으로 만들지 않는다.
    - 활동 수와 체중 측정 횟수를 낮추지 않는다.
    - 활동 수를 지킨 날은 운동 시간·칼로리·출처도 함께 지킨다(활동 값과 일일 요약 값이 섞이지 않게).
    """
    row = dict(fetched.row)
    protected: set[str] = set()
    if existing:
        for name in fetched.failed_fields | fetched.skipped_fields:
            row[name] = existing.get(name)
        if protect:
            held = {name for name in CSV_HEADERS[1:] if _loses_value(existing.get(name), row.get(name))}
            held |= {name for name in COUNT_FIELDS if (existing.get(name) or 0) > (row.get(name) or 0)}
            if "activity_count" in held:
                held |= ACTIVITY_FIELDS
            for name in held:
                if row.get(name) != existing.get(name):
                    row[name] = existing.get(name)
                    protected.add(name)
    return row, protected


@dataclass
class SyncResult:
    rows: dict[str, dict[str, Any]]
    fetched: dict[str, DayFetch]
    log: CallLog
    kept_rows: list[str]
    protected: set[tuple[str, str]] = field(default_factory=set)  # (날짜, 필드): protect로 남긴 값


def sync_days(client: Any, days: list[str], existing_rows: dict[str, dict[str, Any]], log: CallLog,
              protect: bool = False, training: bool = True) -> SyncResult:
    rows = dict(existing_rows)
    fetched_by_day: dict[str, DayFetch] = {}
    kept: list[str] = []
    protected_cells: set[tuple[str, str]] = set()
    for day in days:
        LOGGER.info("syncing %s", day)
        existing = existing_rows.get(day)
        fetched = fetch_day_row(client, day, log=log, existing=existing, training=training)
        if log.stop_reason is not None:
            # 속도 제한이나 연속 실패로 멈췄다. 받다 만 날은 병합하지 않고 남은 날도 받지 않는다.
            LOGGER.warning("garmin stopped at day=%s reason=%s", day, log.stop_reason)
            break
        fetched_by_day[day] = fetched
        if existing is None and (fetched.failed_fields | fetched.skipped_fields) >= ROW_FIELDS:
            LOGGER.warning("garmin day=%s every call failed, no row created", day)
            continue
        merged, protected = merge_day_row(existing, fetched, protect=protect)
        if existing is not None and _row_is_empty(merged) and not _row_is_empty(existing):
            # 모든 핵심 필드가 "성공했지만 비어 있음"인 날은 일시적인 빈 응답일 가능성이 커서 덮지 않는다.
            LOGGER.warning("garmin day=%s every key field came back empty, keeping existing row", day)
            kept.append(day)
            continue
        rows[day] = merged
        protected_cells |= {(day, name) for name in protected}
    return SyncResult(rows=rows, fetched=fetched_by_day, log=log, kept_rows=kept, protected=protected_cells)


MUSCLE_BACKFILL_CHUNK_DAYS = 60


def backfill_muscle_mass(client: Any, rows: dict[str, dict[str, Any]], window: list[str], log: CallLog) -> dict[str, Any]:
    """근육량 칸이 생기기 전의 날을 채운다. 날마다 다시 받지 않고 체성분을 기간으로 조회한다(60일씩).

    수집 창 밖에서, 체성분(체지방률)은 있는데 근육량이 없는 날이 근육량이 있는 날보다 많을 때만 한다. 한 번 채워지면
    그 조건이 풀려 다시 부르지 않는다. 구간 하나라도 실패하면 아무것도 채우지 않고 다음 실행이 다시 시도한다.
    rows를 그 자리에서 고친다. 값은 로그에 남기지 않고 건수만 돌려준다. 그날 여러 번 쟀으면 평균이다
    (하루치 수집이 쓰는 totalAverage와 같다). 호출은 수집 통계(log)에 넣지 않는다.
    """
    outside = {day: row for day, row in rows.items() if day not in window}
    candidates = sorted(day for day, row in outside.items() if row.get("weight_kg") is not None and row.get("muscle_mass_kg") is None)
    missing = sum(1 for day in candidates if outside[day].get("body_fat_percent") is not None)
    have = sum(1 for row in outside.values() if row.get("muscle_mass_kg") is not None)
    if missing <= have:
        return {"status": "skipped", "candidates": len(candidates), "filled": 0, "calls": 0}
    if log.stop_reason is not None:
        return {"status": "failed", "candidates": len(candidates), "filled": 0, "calls": 0}
    wanted = set(candidates)
    values: dict[str, list[float]] = {}
    calls = 0
    start = date.fromisoformat(candidates[0])
    last = date.fromisoformat(candidates[-1])
    while start <= last:
        end = min(start + timedelta(days=MUSCLE_BACKFILL_CHUNK_DAYS - 1), last)
        body, status = safe_call(client, "get_body_composition", start.isoformat(), end.isoformat())
        calls += 1
        if status == CALL_FAILED:
            return {"status": "failed", "candidates": len(candidates), "filled": 0, "calls": calls}
        items = body.get("dateWeightList") if isinstance(body, dict) else None
        for item in items if isinstance(items, list) else []:
            day = str(item.get("calendarDate") or "")[:10] if isinstance(item, dict) else ""
            mass = _muscle_mass_kg(item.get("muscleMass")) if day in wanted else None
            if mass is not None:
                values.setdefault(day, []).append(mass)
        start = end + timedelta(days=1)
    for day, masses in values.items():
        rows[day] = {**rows[day], "muscle_mass_kg": round(sum(masses) / len(masses), 2)}
    return {"status": "ok", "candidates": len(candidates), "filled": len(values), "calls": calls}


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0, tzinfo=None).isoformat() + "Z"


def annotate(level: str, message: str) -> None:
    """GitHub Actions 주석. 값이나 예외 메시지는 넣지 않는다."""
    print(f"::{level}::{message}", flush=True)


def report_calls(log: CallLog, auth: str) -> None:
    totals = log.totals()
    status = log.status()
    annotate("notice", f"garmin auth={auth} status={status} ok={totals[CALL_OK]} empty={totals[CALL_EMPTY]} failed={totals[CALL_FAILED]}")
    for endpoint in log.failed_endpoints():
        annotate("warning", f"garmin endpoint={endpoint} failed={log.endpoints[endpoint][CALL_FAILED]}")
    if log.stop_reason is not None:
        annotate("error", f"garmin stopped early reason={log.stop_reason}; data left unchanged")
    elif status == "failed" and totals[CALL_EMPTY] == 0:
        annotate("error", "garmin every call failed; data left unchanged")
    elif status == "failed" and totals[CALL_FAILED] == 0:
        annotate("error", "garmin every call came back empty; data left unchanged")
    elif status == "failed":
        annotate("error", "garmin no call returned data; data left unchanged")


def load_previous_sync(path: Path, vault_key: tuple[bytes, int] | None = None,
                       *, name: str = "garmin-weight/data/summary.json") -> dict[str, Any] | None:
    if not path.exists():
        return None
    try:
        previous = load_maybe_encrypted_json(path, vault_key, name=name).get("sync")
    except (OSError, ValueError, _vault.VaultEnvelopeError) as exc:
        LOGGER.warning("previous summary unreadable (%s)", describe_error(exc))
        return None
    return previous if isinstance(previous, dict) else None


def build_sync_block(log: CallLog, auth: str, days: list[str], previous: dict[str, Any] | None, now: str,
                     kept_days: list[str] | None = None, today: date | None = None) -> dict[str, Any]:
    """요약의 sync 블록. 화면의 동기화 표시가 읽는다.

    lastSuccessAt은 "오늘까지의 자료를 마지막으로 받은 시각"이다. 과거 구간만 다시 받은 실행(backfill)은 성공해도
    이 값을 바꾸지 않는다. 바꾸면 오늘 자료를 받지 않았는데도 화면이 방금 동기화한 것으로 보인다(재검토 SY10).
    today를 주지 않으면 창이 오늘까지인지 따지지 않는다.
    keptDays는 핵심 필드가 모두 빈 응답이라 기존 행을 그대로 둔 날이다.
    """
    status = log.status()
    reaches_today = today is None or (bool(days) and days[-1] >= today.isoformat())
    return {
        "status": status,
        "auth": auth,
        "lastAttemptAt": now,
        "lastSuccessAt": now if status != "failed" and reaches_today else (previous or {}).get("lastSuccessAt"),
        "days": len(days),
        "endDate": days[-1] if days else None,
        "calls": log.totals(),
        "failedEndpoints": log.failed_endpoints(),
        "endpoints": {name: dict(counts) for name, counts in sorted(log.endpoints.items())},
        "keptDays": sorted(kept_days or []),
    }


# zeroed는 0이 아니던 값이 0이 된 칸이다. 활동 수·운동 값·측정 횟수는 "없음"이 0이라 cleared에 잡히지 않는다.
MERGE_BUCKETS = ("same", "changed", "zeroed", "filled", "cleared", "kept", "protected")
# 주석에 필드별로 풀어 적는 결과. 긴 backfill 뒤에 zeroed와 cleared가 0인지 본다.
MERGE_REPORTED = ("filled", "changed", "zeroed", "cleared", "protected")


def merge_stats(result: SyncResult, existing_rows: dict[str, dict[str, Any]]) -> tuple[int, dict[str, dict[str, int]]]:
    """(새로 생긴 날 수, 필드별 병합 결과 건수). 기존 CSV 대비 값이 채워지거나 바뀌거나 비워진 셀을 센다."""
    merge: dict[str, dict[str, int]] = {name: {bucket: 0 for bucket in MERGE_BUCKETS} for name in CSV_HEADERS[1:]}
    new_days = 0
    for day, fetched in result.fetched.items():
        existing = existing_rows.get(day)
        if existing is None:
            new_days += 1
            continue
        merged = result.rows.get(day, existing)
        for name in CSV_HEADERS[1:]:
            before, after = existing.get(name), merged.get(name)
            if name in fetched.failed_fields or name in fetched.skipped_fields or day in result.kept_rows:
                bucket = "kept"
            elif (day, name) in result.protected:
                bucket = "protected"
            elif before == after:
                bucket = "same"
            elif before is None:
                bucket = "filled"
            elif after is None:
                bucket = "cleared"
            elif _is_zero(after):
                bucket = "zeroed"
            else:
                bucket = "changed"
            merge[name][bucket] += 1
    return new_days, merge


def report_merge(result: SyncResult, existing_rows: dict[str, dict[str, Any]]) -> None:
    """병합 결과를 주석으로 남긴다. 건수와 필드 이름만 적는다(값 없음)."""
    new_days, merge = merge_stats(result, existing_rows)
    totals = {bucket: sum(counts[bucket] for counts in merge.values()) for bucket in MERGE_REPORTED}
    annotate("notice", "garmin merge new_days={} {}".format(new_days, " ".join(f"{k}={v}" for k, v in totals.items())))
    for bucket in ("changed", "zeroed", "cleared", "protected"):
        names = [name for name in CSV_HEADERS[1:] if merge[name][bucket]]
        if names:
            annotate("notice", f"garmin {bucket} fields=" + ",".join(f"{name}:{merge[name][bucket]}" for name in names))


def build_probe_report(result: SyncResult, existing_rows: dict[str, dict[str, Any]], auth: str, days: list[str]) -> dict[str, Any]:
    """dry-run 보고서. 값은 넣지 않고 건수·상태·응답 구조만 넣는다."""
    try:
        from importlib.metadata import version
        library = version("garminconnect")
    except Exception:  # pragma: no cover - 로컬에는 garminconnect가 없을 수 있다
        library = None

    fields: dict[str, dict[str, int]] = {name: {"value": 0, "none": 0, "failed": 0} for name in CSV_HEADERS[1:]}
    for fetched in result.fetched.values():
        for name in CSV_HEADERS[1:]:
            if name in fetched.skipped_fields:
                bucket = "skipped"  # 설정으로 받지 않은 필드. 있을 때만 이 키가 생긴다.
            else:
                bucket = "failed" if name in fetched.failed_fields else ("none" if fetched.row.get(name) is None else "value")
            fields[name][bucket] = fields[name].get(bucket, 0) + 1
    new_days, merge = merge_stats(result, existing_rows)
    return {
        "generatedAt": utc_now_iso(),
        "library": {"garminconnect": library},
        "auth": auth,
        "status": result.log.status(),
        "stopReason": result.log.stop_reason,
        "days": len(days),
        "endDate": days[-1] if days else None,
        "calls": result.log.totals(),
        "endpoints": {name: dict(counts) for name, counts in sorted(result.log.endpoints.items())},
        "errors": result.log.errors,
        "fields": fields,
        "mergeVsCsv": {"newDays": new_days, "keptRows": len(result.kept_rows), "fields": merge},
        "valueKinds": {day: fetched.kinds for day, fetched in result.fetched.items()},
        "structures": result.log.structures,
    }


def probe_activity_history(client: Any, since: str, until: str) -> dict[str, Any]:
    """기간 조회 한 번으로 월별 활동 수만 센다(D1 판정용). 활동 내용은 남기지 않고 구조만 남긴다."""
    history_log = CallLog(keep_structures=True)
    activities, status = safe_call(client, "get_activities_by_date", since, until, log=history_log)
    by_month: dict[str, int] = {}
    for activity in activities if isinstance(activities, list) else []:
        start = activity.get("startTimeLocal") if isinstance(activity, dict) else None
        month = start[:7] if isinstance(start, str) and re.match(r"^\d{4}-\d{2}", start) else "unknown"
        by_month[month] = by_month.get(month, 0) + 1
    return {
        "since": since,
        "until": until,
        "status": status,
        "errors": history_log.errors,
        "total": sum(by_month.values()),
        "byMonth": dict(sorted(by_month.items())),
        "structure": history_log.structures.get("get_activities_by_date"),
    }


PRIVATE_LOG_KEY_ENV = "PRIVATE_LOG_KEY"


def update_private_log(client: Any, path: Path, window_start: date, today: date, log: CallLog,
                       rebuild: bool = False, vault_key: tuple[bytes, int] | None = None,
                       *, name: str = "garmin-weight/data/private.enc.json") -> str:
    """캘린더 메모를 암호화한 비공개 기록을 고친다(private_log.py). 키가 없으면 건너뛴다.

    호출 집계는 따로 둔다: 요약의 sync 블록은 공개라서 메모 수가 드러나면 안 된다. 실행 주석에도 상태만 남긴다.
    이 단계가 실패해도 체중 수집은 실패가 아니다.
    """
    passphrase = os.environ.get(PRIVATE_LOG_KEY_ENV, "")
    if vault_key is None and not passphrase:
        return "skipped"
    if log.stop_reason is not None:
        annotate("warning", "garmin private log skipped; collection stopped early")
        return "skipped"
    private_calls = CallLog()

    def call(name: str, fn: Any) -> tuple[Any, str]:
        return safe_call(SimpleNamespace(**{name: fn}), name, log=private_calls)

    try:
        months = _private_log.refresh_months(window_start, today)
        if vault_key is not None:
            status = _private_log.update_vault(path, vault_key[0], vault_key[1], client, months, call,
                                               name=name, legacy_passphrase=passphrase, rebuild_on_bad_file=rebuild)
        else:
            status = _private_log.update(path, passphrase, client, months, call, rebuild_on_bad_file=rebuild)
    except Exception as exc:  # 기록 하나 때문에 체중 수집을 잃지 않는다. 예외 이름만 남긴다.
        status = f"error={type(exc).__name__}"
    level = "notice" if status in ("updated", "unchanged", "skipped") else "warning"
    annotate(level, f"garmin private log {status}")
    return status


def _calendar_items(value: Any) -> list[dict[str, Any]]:
    """응답 어디에 있든 itemType을 가진 객체(캘린더 항목)를 모은다."""
    found: list[dict[str, Any]] = []
    if isinstance(value, dict):
        if "itemType" in value:
            found.append(value)
        for entry in value.values():
            found.extend(_calendar_items(entry))
    elif isinstance(value, list):
        for entry in value:
            found.extend(_calendar_items(entry))
    return found


def probe_calendar(client: Any, today: str) -> dict[str, Any]:
    """캘린더 메모를 읽는 길을 확인한다(투약 기록 연동 준비). 구조와 개수만 남긴다.

    제목, 날짜, 내용 같은 값은 남기지 않는다. 찾을 제목도 받지 않는다: probe 브랜치와 실행 주석은 공개라서
    제목을 넘기면 무엇을 기록하는지가 드러난다. 그래서 메모(itemType note) 전체의 개수와 구조만 본다.
    """
    log = CallLog(keep_structures=True)
    day = date.fromisoformat(today)
    calls: dict[str, tuple[str, tuple[Any, ...]]] = {
        "week": ("get_calendar_week", (today,)),
        "previous_week": ("get_calendar_week", ((day - timedelta(days=7)).isoformat(),)),
        "year": ("get_calendar_year", (day.year,)),
    }
    responses: dict[str, Any] = {}
    statuses: dict[str, str] = {}
    for name, (method, args) in calls.items():
        value, status = safe_call(client, method, *args, log=log)
        responses[name], statuses[name] = value, status
    # 웹 캘린더가 쓰는 월 단위 조회. 라이브러리에 함수가 없어 경로를 직접 부른다(월은 0부터).
    month_path = f"/calendar-service/year/{day.year}/month/{day.month - 1}"
    month = SimpleNamespace(calendar_month=lambda: client.connectapi(month_path))
    responses["month"], statuses["month"] = safe_call(month, "calendar_month", log=log)

    items = [item for name in ("week", "previous_week", "month") for item in _calendar_items(responses[name])]
    by_type: dict[str, int] = {}
    for item in items:
        kind = str(item.get("itemType"))
        by_type[kind] = by_type.get(kind, 0) + 1
    matches = [item for item in items if str(item.get("itemType")).lower() == "note"]
    report: dict[str, Any] = {
        "statuses": statuses,
        "errors": log.errors,
        "itemTypes": dict(sorted(by_type.items())),
        "notes": len(matches),
        "noteIds": len({item.get("id") for item in matches if item.get("id") is not None}),
        "noteStructure": describe_structure(matches[0]) if matches else None,
        "structures": log.structures,
    }
    note_id = next((item.get("id") for item in matches if isinstance(item.get("id"), int)), None)
    if note_id is not None:
        # 목록에 내용(참고)이 없으면 메모 하나를 따로 받아야 한다. 그 응답의 구조를 본다.
        note = SimpleNamespace(calendar_note=lambda: client.connectapi(f"/calendar-service/note/{note_id}"))
        value, status = safe_call(note, "calendar_note", log=log)
        report["note"] = {"status": status, "structure": describe_structure(value) if value is not None else None,
                          "contentLength": len(value.get("content") or "") if isinstance(value, dict) else None}
    return report


class InputError(ValueError):
    """실행 입력이 잘못됐다. 메시지는 공개 로그에 그대로 나가므로 입력 원문을 넣지 않는다."""


def today_kst() -> date:
    return datetime.now(KST).date()


def _parse_day(text: str, name: str) -> date:
    """YYYY-MM-DD이고 실제로 있는 날짜만 받는다(2026-02-31, 20261125 같은 값은 거절한다)."""
    value = text.strip()
    try:
        day = date.fromisoformat(value)
    except ValueError:
        day = None
    if day is None or day.isoformat() != value:
        raise InputError(f"{name} must be a real date in YYYY-MM-DD form")
    return day


def gap_window_days(backfill_days: int, last_csv_day: str | None, today: date) -> tuple[int, int]:
    """(받을 날 수, 그 창으로도 덮지 못한 날 수). 수집이 며칠 멈췄다가 돌아왔을 때 쓴다(재검토 SY7).

    창은 3일로 고정이었다. 닷새 동안 실패한 뒤 복구되면 마지막 사흘만 받고 앞의 날은 CSV에 빈 채로 남았다.
    CSV의 마지막 날부터 오늘까지가 요청한 날 수보다 길면 그만큼 넓힌다. 스스로 넓히는 것은 AUTO_WIDEN_MAX_DAYS까지다.
    """
    if not last_csv_day:
        return backfill_days, 0
    wanted = max(backfill_days, (today - date.fromisoformat(last_csv_day)).days + 1)
    days = max(backfill_days, min(wanted, AUTO_WIDEN_MAX_DAYS))
    return days, wanted - days


def plan_window(backfill_days: int, end_text: str | None, first_csv_day: str | None, today: date) -> tuple[list[str], bool]:
    """(받을 날짜 목록, CSV 시작일에 맞춰 줄였는지). 입력이 잘못되면 InputError를 낸다.

    미래 날짜는 받지 않는다. 빈 행이 생기고 요약이 그 행을 "오늘"로 읽는다(재검토 SY3).
    CSV 첫 날짜보다 앞은 받지 않는다. 그 앞으로 넘어간 창은 첫 날짜에서 자른다.
    """
    if not 1 <= backfill_days <= MAX_BACKFILL_DAYS:
        raise InputError(f"backfill_days must be 1-{MAX_BACKFILL_DAYS}")
    end_day = _parse_day(end_text, "end_date") if end_text else today
    if end_day > today:
        raise InputError(f"end_date is in the future (today is {today.isoformat()} KST)")
    days = daterange(end_day, backfill_days)
    if first_csv_day and days[0] < first_csv_day:
        if days[-1] < first_csv_day:
            raise InputError(f"end_date is before the first CSV day ({first_csv_day})")
        return [day for day in days if day >= first_csv_day], True
    return days, False


def configure_logging(level_name: str) -> None:
    """로그 설정. 라이브러리 로그는 공개 로그에 나가지 않게 끈다(재검토 SY5).

    garminconnect는 재시도가 끝난 5xx와 네트워크 오류를 logger.exception으로 남긴다. 거기에는 요청 경로가 들어가고,
    일일 요약·심박·수면 경로에는 표시 이름이 들어 있다. ERROR 수준으로 묶는 것으로는 막히지 않는다.
    그래서 수준과 무관하게 이 로거를 끊는다. 실패는 safe_call이 예외 클래스와 HTTP 상태로 남긴다.
    urllib3는 DEBUG에서 요청 경로를 찍으므로 --log-level DEBUG로 돌려도 WARNING 아래는 내지 않는다.
    """
    logging.basicConfig(level=getattr(logging, level_name.upper(), logging.INFO), format="%(asctime)s %(levelname)s %(message)s")
    library = logging.getLogger("garminconnect")
    library.setLevel(logging.CRITICAL + 1)
    library.propagate = False
    if not library.handlers:
        library.addHandler(logging.NullHandler())
    transport = logging.getLogger("urllib3")
    if transport.getEffectiveLevel() < logging.WARNING:
        transport.setLevel(logging.WARNING)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    configure_logging(args.log_level)
    csv_path = Path(args.output_csv)
    if args.output_csv_enc is None:
        csv_enc_path: Path | None = csv_path.with_suffix(".enc.json")
    elif args.output_csv_enc == "":
        csv_enc_path = None
    else:
        csv_enc_path = Path(args.output_csv_enc)
    paths = Paths(
        config=Path(args.config),
        csv=csv_path,
        summary=Path(args.output_summary),
        csv_enc=csv_enc_path,
    )
    try:
        vault_key = _vault.load_me_key_from_env()
    except _vault.VaultEnvelopeError as exc:
        annotate("error", f"invalid VAULT_ME_KEY ({exc}); nothing written")
        return 1
    # probe(--dry-run)는 받아 보기만 하므로 me 범위 키를 받지 않는다. 봉인된 설정과 이력은 풀지 않고
    # 기본 설정과 빈 이력으로 진행한다(probe 결과는 공개 브랜치에 커밋되므로 키를 넘기지 않는 편이 낫다).
    sealed_probe = args.dry_run and vault_key is None
    try:
        if sealed_probe and _vault.is_v2_envelope(load_json(paths.config)):
            annotate("notice", "garmin config sealed; dry-run uses default settings")
            config = {}
        else:
            config = load_config(paths.config, vault_key)
    except ConfigFormatError as exc:
        annotate("error", f"garmin config unreadable ({exc}); nothing written")
        return 1
    except (_vault.VaultEnvelopeError, OSError, ValueError) as exc:
        annotate("error", f"garmin config unreadable ({type(exc).__name__}); nothing written")
        return 1
    previous_sync = load_previous_sync(Path(args.previous_summary), vault_key)
    try:
        if sealed_probe and paths.csv_enc is not None and paths.csv_enc.exists():
            annotate("notice", "garmin daily metrics sealed; dry-run compares against an empty history")
            existing_rows = {}
        else:
            existing_rows = load_existing_rows_encrypted(paths.csv_enc, paths.csv, vault_key)
    except CsvFormatError as exc:
        # 못 읽은 이력 위에 쓰면 CSV가 새로 받은 며칠로 줄어든다. 아무것도 쓰지 않고 실패로 끝낸다.
        annotate("error", f"garmin csv unreadable ({exc}); nothing written")
        return 1

    if args.skip_garmin:
        if not paths.csv.exists() and not (paths.csv_enc is not None and paths.csv_enc.exists()):
            # 이력 없이 만들면 빈 요약이 성공으로 나온다. 이력이 없는 첫 실행은 수집에만 있다.
            annotate("error", "garmin history file not found; nothing written")
            return 1
        rows = normalize_rows(existing_rows)
        summary = build_summary(rows, config, today=today_kst().isoformat())
        summary["sync"] = previous_sync  # 수집하지 않았으므로 직전 수집 기록을 그대로 둔다.
        save_maybe_encrypted_json(paths.summary, summary, vault_key, name="garmin-weight/data/summary.json")
        LOGGER.info("rebuilt %s from %s rows", paths.summary, len(rows))
        return 0

    # 입력 검증은 로그인 전에 한다. 워크플로는 숫자 형태만 보고 나머지는 여기서 정한다.
    today = today_kst()
    window_days = args.backfill_days
    try:
        if args.probe_dates:
            if not args.dry_run:
                raise InputError("--probe-dates needs --dry-run")
            days = sorted({_parse_day(value, "--probe-dates").isoformat() for value in args.probe_dates.split(",") if value.strip()})
            if not days:
                raise InputError("--probe-dates has no date")
        else:
            uncovered = 0
            if not args.date:
                # 오늘까지 받는 실행만 넓힌다. 끝 날짜를 준 실행(과거 구간 backfill)은 요청한 그대로 받는다.
                window_days, uncovered = gap_window_days(args.backfill_days, max(existing_rows, default=None), today)
            days, clamped = plan_window(window_days, args.date, min(existing_rows, default=None), today)
            if window_days != args.backfill_days:
                annotate("notice", f"garmin window widened days={args.backfill_days}->{window_days} start={days[0]}; "
                                   f"the CSV ended on {max(existing_rows)}")
            if uncovered:
                annotate("warning", f"garmin gap not covered days={uncovered}; backfill the days before {days[0]}")
            if clamped:
                annotate("notice", f"garmin window cut at the first CSV day start={days[0]} days={len(days)}")
    except InputError as exc:
        annotate("error", str(exc))
        return 2
    # 스스로 넓힌 창도 4일 이상이면 보호 병합으로 받는다.
    protect = args.protect_existing or window_days >= PROTECT_FROM_DAYS
    # 풀지 못하는 메모 파일은 사람이 긴 수집을 시켰을 때만 새로 만든다. 공백 때문에 넓어진 창으로 덮어쓰면
    # 창보다 오래된 메모를 아무도 모르게 잃는다.
    rebuild_private_log = args.backfill_days >= PROTECT_FROM_DAYS

    try:
        client, auth = build_client(args.token_dir)
    except MissingCredentials as exc:
        annotate("error", str(exc))
        return 1
    except TokenLoginUnavailable as exc:
        # 토큰은 그대로 두고 실패로 끝낸다. 다음 실행이 같은 토큰으로 다시 시도한다.
        annotate("error", f"garmin unavailable error={exc}; data left unchanged")
        return 1
    except Exception as exc:
        annotate("error", f"garmin login failed error={describe_error(exc)}")
        return 1

    log = CallLog(keep_structures=args.dry_run)
    result = sync_days(client, days, existing_rows, log, protect=protect,
                       training=feature_flags(config)["trainingEndpoints"])
    report_calls(log, auth)
    failed = log.status() == "failed"

    if args.dry_run:
        probe = build_probe_report(result, existing_rows, auth, days)
        if args.probe_activities_since:
            probe["activityHistory"] = probe_activity_history(client, args.probe_activities_since, days[-1])
        if args.probe_calendar:
            probe["calendar"] = probe_calendar(client, days[-1])
        if not failed:
            # 근육량 기간 조회가 러너에서 되는지와 채워질 날 수만 남긴다. dry-run이라 CSV는 쓰지 않는다.
            probe["muscleBackfill"] = backfill_muscle_mass(client, dict(result.rows), days, log)
        report = json.dumps(probe, ensure_ascii=False, indent=2)
        if args.stats_output:
            Path(args.stats_output).parent.mkdir(parents=True, exist_ok=True)
            Path(args.stats_output).write_text(report + "\n", encoding="utf-8")
        else:
            print(report)
        return 1 if failed else 0

    if failed:
        # 전부 실패했거나 중간에 멈췄다. CSV는 건드리지 않고, 요약에는 실패한 시도만 기록한다.
        rows = normalize_rows(existing_rows)
    else:
        report_merge(result, existing_rows)
        if protect:
            annotate("notice", f"garmin protect=on days={len(days)} start={days[0]} end={days[-1]}")
        if result.kept_rows:
            # 핵심 필드가 모두 빈 응답이라 기존 행을 그대로 둔 날. 요약의 sync.keptDays에도 남긴다.
            annotate("warning", f"garmin kept days={len(result.kept_rows)}; every key field came back empty")
        lost_days = set(existing_rows) - set(result.rows)
        if lost_days:
            # 병합은 행을 지우지 않는다. 지워졌다면 코드가 잘못된 것이므로 CSV를 덮어쓰지 않는다.
            annotate("error", f"garmin merge would drop {len(lost_days)} existing rows; nothing written")
            return 1
        muscle = backfill_muscle_mass(client, result.rows, days, log)
        if muscle["status"] != "skipped":
            annotate("notice" if muscle["status"] == "ok" else "warning",
                     f"garmin muscle backfill status={muscle['status']} filled={muscle['filled']} of={muscle['candidates']} calls={muscle['calls']}")
        if vault_key is not None and paths.csv_enc is not None:
            write_rows_encrypted(paths.csv_enc, result.rows, vault_key)
        else:
            write_rows(paths.csv, result.rows)
        rows = normalize_rows(result.rows)
        update_private_log(client, Path(args.private_log), date.fromisoformat(days[0]), today, log,
                           rebuild=rebuild_private_log, vault_key=vault_key)
    summary = build_summary(rows, config, today=today.isoformat())
    summary["sync"] = build_sync_block(log, auth, days, previous_sync, summary["generatedAt"],
                                       kept_days=[] if failed else result.kept_rows, today=today)
    save_maybe_encrypted_json(paths.summary, summary, vault_key, name="garmin-weight/data/summary.json")
    LOGGER.info("%s %s rows and refreshed %s", "kept" if failed else "wrote", len(rows), paths.summary)
    # 실패하면 작업을 실패시킨다. 커밋 스텝이 건너뛰어지고 GitHub가 실패를 알린다.
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
