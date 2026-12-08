"""요약 재생성 smoke: 합성 자료를 일회용 키로 봉인해 수집 CLI(--skip-garmin)를 끝까지 돌린다.

저장소의 config.json과 일별 자료는 me 범위 키로 봉인되어 있어 테스트 잡에서는 풀 수 없다.
테스트 워크플로에 실제 키를 넘기지 않으려고, 같은 형식의 합성 자료(실제 값 아님)로 같은 경로를 확인한다.
긴 기간(150일)이라 감량률·예측·백테스트 경로까지 돈다.

    python tests/garmin_weight_smoke.py
"""

from __future__ import annotations

import base64
import json
import os
import random
import subprocess
import sys
import tempfile
from datetime import timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "garmin-weight" / "scripts"
sys.path.insert(0, str(SCRIPTS))

import sync_garmin  # noqa: E402
import vault_envelope  # noqa: E402

DAYS = 150
CONFIG_NAME = "garmin-weight/config.json"
SUMMARY_NAME = "garmin-weight/data/summary.json"


def synthetic_rows() -> dict[str, dict[str, object]]:
    rng = random.Random(7)
    today = sync_garmin.today_kst()
    rows: dict[str, dict[str, object]] = {}
    for index in range(DAYS):
        day = (today - timedelta(days=DAYS - 1 - index)).isoformat()
        row: dict[str, object] = {"date": day, "steps": rng.randint(4000, 12000), "resting_hr": rng.randint(55, 65)}
        if rng.random() < 0.8:  # 체중을 재지 않은 날도 섞는다.
            row["weight_kg"] = round(90 - index * 0.04 + rng.uniform(-0.4, 0.4), 1)
            row["weight_measure_count"] = 1
            row["body_fat_percent"] = round(28 - index * 0.02 + rng.uniform(-0.3, 0.3), 1)
        if rng.random() < 0.5:
            row["activity_count"] = 1
            row["exercise_minutes"] = rng.randint(20, 60)
            row["exercise_calories"] = rng.randint(150, 450)
        rows[day] = row
    return rows


def main() -> int:
    key = os.urandom(vault_envelope.KEY_BYTES)
    with tempfile.TemporaryDirectory() as tmp:
        base = Path(tmp)
        config = base / "config.json"
        csv_path = base / "daily_metrics.csv"
        csv_enc = base / "daily_metrics.enc.json"
        summary = base / "summary.json"
        config.write_text(json.dumps(vault_envelope.encrypt_envelope(
            key, scope="me", kid=1, name=CONFIG_NAME, payload={"targetWeightKg": 80, "heightCm": 175})), encoding="utf-8")
        sync_garmin.write_rows_encrypted(csv_enc, synthetic_rows(), (key, 1))

        env = {**os.environ, "PYTHONUTF8": "1", vault_envelope.VAULT_ME_KEY_ENV: base64.b64encode(key).decode("ascii"),
               vault_envelope.VAULT_ME_KID_ENV: "1"}
        done = subprocess.run(
            [sys.executable, str(SCRIPTS / "sync_garmin.py"), "--skip-garmin", "--config", str(config),
             "--output-csv", str(csv_path), "--output-summary", str(summary), "--previous-summary", str(summary)],
            cwd=ROOT, env=env, capture_output=True, text=True, encoding="utf-8")
        sys.stdout.write(done.stdout)
        sys.stderr.write(done.stderr)
        if done.returncode != 0:
            print(f"::error::garmin smoke: sync_garmin exited {done.returncode}")
            return 1

        problems = []
        if csv_path.exists():
            problems.append("plain CSV was written although VAULT_ME_KEY is set")
        raw = json.loads(summary.read_text(encoding="utf-8"))
        if not vault_envelope.is_v2_envelope(raw):
            problems.append("summary is not a v2 envelope")
        else:
            decoded = vault_envelope.decrypt_envelope(key, raw, name=SUMMARY_NAME)
            if not decoded.get("series", {}).get("daily"):
                problems.append("empty daily series")
            if not (decoded.get("current") or {}).get("weightKg"):
                problems.append("no current weight")
        for problem in problems:
            print(f"::error::garmin smoke: {problem}")
        if problems:
            return 1
        print(f"garmin smoke ok: {DAYS} synthetic days, encrypted config/CSV/summary")
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
