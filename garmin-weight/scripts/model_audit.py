#!/usr/bin/env python3
"""Audit the garmin-weight prediction models from the CSV, offline.

P6(M9): there is no second set of formulas here any more. The audit runs the
operational summary builder (sync_garmin.build_summary), so its numbers are the
ones the page shows: every model on the same cutoffs with the same actual
matching, the shadow gate, and the 80% interval hit rate replayed per cutoff.

    python garmin-weight/scripts/model_audit.py [--csv ...] [--config ...] [--output audit.json]

The committed CSV and config.json are sealed (vault v2, scope me). Set VAULT_ME_KEY (and VAULT_ME_KID) to the me
scope key to read them; without it the audit stops instead of auditing an empty history. The audit output holds
model statistics of personal data: keep it outside the repository.
"""

from __future__ import annotations

import argparse
import functools
import importlib.util
import json
import sys
from pathlib import Path
from typing import Any

SCRIPTS = Path(__file__).resolve().parent


@functools.cache  # build_audit와 main이 같은 모듈(같은 예외 클래스)을 쓰게 한 번만 불러온다
def _load_sync_garmin() -> Any:
    spec = importlib.util.spec_from_file_location("garmin_sync_for_audit", SCRIPTS / "sync_garmin.py")
    if spec is None or spec.loader is None:
        raise RuntimeError("sync_garmin.py not found")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module  # dataclass가 모듈을 찾을 수 있어야 한다
    spec.loader.exec_module(module)
    return module


def build_audit(csv_path: Path, config_path: Path, csv_enc_path: Path | None = None,
                vault_key: tuple[bytes, int] | None = None) -> dict[str, Any]:
    """csv_enc_path가 있으면 그 봉투를 vault_key로 풀어 읽는다(수집과 같은 규칙). 설정도 봉인돼 있으면 푼다."""
    sync_garmin = _load_sync_garmin()
    source = csv_enc_path if csv_enc_path is not None and csv_enc_path.exists() else csv_path
    rows = sync_garmin.normalize_rows(sync_garmin.load_existing_rows_encrypted(csv_enc_path, csv_path, vault_key))
    config = sync_garmin.load_config(config_path, vault_key)
    summary = sync_garmin.build_summary(rows, config, detail=True)
    diagnostics = summary.get("modelDiagnostics", {})
    return {
        "source": {"csv": str(source), "config": str(config_path), "rows": len(rows)},
        "sampleCounts": diagnostics.get("backtestSampleCounts", {}),
        "models": {"current": diagnostics.get("backtest", {}), **diagnostics.get("modelAudit", {})},
        "shadowGate": diagnostics.get("selectedModel"),
        "ciHitRate": diagnostics.get("ciCalibration", {}),
        # MD4: the operational model split by the trend at the cutoff. Compare maeKg with flatMaeKg in each group.
        "regimes": diagnostics.get("regimes", {}),
        "lossRate": {
            key: summary.get("rolling", {}).get("lossRateDetail", {}).get(key)
            for key in ("blended", "longRangeRate", "longRangeSlopes", "longRangeApplied")
        },
        "notes": [
            "Same code path as summary.json (sync_garmin.build_summary).",
            "Every model uses the same cutoffs and the same nearest actual within ±3 days.",
            "Weight change sign: predictions are weights; bias = predicted - actual.",
            "ciHitRate replays the 80% interval as it would have been built at each cutoff.",
            "regimes: 'losing' = the blended loss rate at the cutoff was above zero; 'other' = flat, gaining or unknown.",
        ],
    }


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--csv", default="garmin-weight/data/daily_metrics.csv")
    parser.add_argument("--csv-enc", default=None,
                        help="Sealed daily metrics read instead of --csv when it exists. Defaults to --csv with .enc.json suffix.")
    parser.add_argument("--config", default="garmin-weight/config.json")
    parser.add_argument("--output", default="")
    args = parser.parse_args(argv)

    sync_garmin = _load_sync_garmin()
    csv_path = Path(args.csv)
    csv_enc_path = Path(args.csv_enc) if args.csv_enc else csv_path.with_suffix(".enc.json")
    try:
        vault_key = sync_garmin._vault.load_me_key_from_env()
        if not csv_path.exists() and not csv_enc_path.exists():
            raise SystemExit(f"model_audit: no daily metrics at {csv_enc_path} or {csv_path}")
        payload = build_audit(csv_path, Path(args.config), csv_enc_path, vault_key)
    except sync_garmin.ConfigFormatError as exc:
        raise SystemExit(f"model_audit: cannot use the config ({exc})")
    except (sync_garmin._vault.VaultEnvelopeError, sync_garmin.CsvFormatError) as exc:
        raise SystemExit(f"model_audit: cannot read the sealed data ({exc}); set VAULT_ME_KEY to the me scope key")
    text = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        Path(args.output).parent.mkdir(parents=True, exist_ok=True)
        Path(args.output).write_text(text, encoding="utf-8")
    else:
        print(text, end="")


if __name__ == "__main__":
    main()
