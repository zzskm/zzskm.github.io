"""garmin-weight 페이지 표시 회귀 테스트 (로컬 서버 + 결정적 요약 픽스처).

요약은 sync_garmin.build_summary로 합성 행에서 만든다. 실제 data/ 파일은 읽지 않는다.
Playwright가 없으면 건너뛴다. GARMIN_REQUIRE_BROWSER_TESTS=1이면 건너뛰지 않고 실패한다(CI).
"""
from __future__ import annotations

import base64
import functools
import http.server
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import unittest
from datetime import date, datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal
from math import floor, sin
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PAGE = "/garmin-weight/index.html"
TARGET_KG = 78.0
HEIGHT_CM = 175.0

_spec = importlib.util.spec_from_file_location("sync_garmin_for_browser", ROOT / "garmin-weight" / "scripts" / "sync_garmin.py")
sync_garmin = importlib.util.module_from_spec(_spec)
assert _spec.loader is not None
sys.modules[_spec.name] = sync_garmin
_spec.loader.exec_module(sync_garmin)

_vault_spec = importlib.util.spec_from_file_location("vault_env_for_browser", ROOT / "garmin-weight" / "scripts" / "vault_envelope.py")
vault_env = importlib.util.module_from_spec(_vault_spec)
assert _vault_spec.loader is not None
_vault_spec.loader.exec_module(vault_env)

_NODE_CRYPTO_SCRIPT = """
const crypto = require('node:crypto');
const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', () => {
  const req = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const iv = crypto.randomBytes(12);
  const key = Buffer.from(req.keyB64, 'base64');
  const plain = Buffer.from(req.plainB64, 'base64');
  const aad = Buffer.from(req.aad, 'utf8');
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const ct = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  process.stdout.write(JSON.stringify({
    v: 2, alg: 'A256GCM', scope: req.scope, kid: req.kid,
    iv: iv.toString('base64'), data: ct.toString('base64'),
  }));
});
"""


def encrypt_vault_fixture(key_bytes: bytes, *, scope: str, kid: int, name: str, payload: dict) -> dict:
    try:
        return vault_env.encrypt_envelope(key_bytes, scope=scope, kid=kid, name=name, payload=payload)
    except ModuleNotFoundError:
        plain = vault_env.pad_json(payload)
        aad = vault_env.envelope_aad(scope, kid, name).decode("utf-8")
        proc = subprocess.run(
            ["node", "-e", _NODE_CRYPTO_SCRIPT],
            input=json.dumps({
                "keyB64": base64.b64encode(key_bytes).decode("ascii"),
                "scope": scope,
                "kid": kid,
                "aad": aad,
                "plainB64": base64.b64encode(plain).decode("ascii"),
            }),
            text=True, capture_output=True, check=True,
        )
        return json.loads(proc.stdout)


def _row(day: date, weight: float | None, **extra) -> dict:
    row = {
        "date": day.isoformat(), "weight_kg": weight, "weight_measure_count": 1 if weight is not None else 0,
        "exercise_minutes": 30, "exercise_calories": 250 + (day.day % 5) * 40, "activity_count": 1,
        "steps": 7000, "sleep_hours": None, "resting_hr": 60, "visceral_fat": 20, "metabolic_age": None,
        "body_fat_percent": 29.0,
    }
    row.update(extra)
    return row


def steady_summary(unmeasured_tail_days: int = 1, muscle: bool = False) -> dict:
    """60일, 84kg 근처 잔물결. 마지막 측정은 추세보다 0.4kg 높아 인사이트 문장이 두 개 나온다.

    muscle이 참이면 사흘마다 근육량을 잰 것으로 한다(60.0kg에서 하루 0.01kg씩 준다).
    """
    start = date(2030, 1, 1)
    rows = []
    for i in range(60):
        weight = round(84.0 + 0.25 * sin(i * 1.3), 2)
        rows.append(_row(start + timedelta(days=i), weight))
    last_measured = len(rows) - 1 - unmeasured_tail_days
    rows[last_measured]["weight_kg"] = 84.45
    for i in range(last_measured + 1, len(rows)):
        rows[i]["weight_kg"] = None
        rows[i]["weight_measure_count"] = 0
    if muscle:
        for i in range(0, last_measured + 1, 3):
            rows[i]["muscle_mass_kg"] = round(60.0 - 0.01 * i, 2)
    return sync_garmin.build_summary(rows, {"targetWeightKg": TARGET_KG, "heightCm": HEIGHT_CM})


def rich_summary() -> dict:
    """90일: 90.0kg -> 85.0kg(~5.5% 감량), 지방 위주 감량(>=80%) + 골격근 보존 + 3일마다 체성분 실측(보간 포함)."""
    start = date(2030, 1, 1)
    rows = []
    for i in range(90):
        w = round(90.0 - 0.056 * i + 0.12 * sin(i * 1.1), 2)
        measured_bc = (i % 3 == 0) or (i == 89)
        fat_kg = 27.0 - 0.048 * i
        fat_pct = round((fat_kg / w) * 100.0, 2)
        muscle_kg = round(35.0 - 0.002 * i, 2)
        rows.append(_row(
            start + timedelta(days=i), w,
            body_fat_percent=fat_pct if measured_bc else None,
            muscle_mass_kg=muscle_kg if measured_bc else None,
            steps=8400 + (i % 4) * 300,
            exercise_minutes=35 if i % 2 == 0 else 15,
            resting_hr=58,
            visceral_fat=12,
        ))
    return sync_garmin.build_summary(rows, {"targetWeightKg": TARGET_KG, "heightCm": HEIGHT_CM})


def muscle_loss_summary() -> dict:
    """60일: 88kg -> 84kg 감량 중 골격근이 연속 하락(근손실 비중 > 35%) -> muscleGuard=True."""
    start = date(2030, 1, 1)
    rows = []
    for i in range(60):
        w = round(88.0 - (4.0 * i / 59.0), 2)
        fat_kg = 26.0 - (2.0 * i / 59.0)
        fat_pct = round((fat_kg / w) * 100.0, 2)
        muscle_kg = round(36.0 - (1.6 * i / 59.0), 2)
        measured_bc = (i % 3 == 0) or (i == 59)
        rows.append(_row(
            start + timedelta(days=i), w,
            body_fat_percent=fat_pct if measured_bc else None,
            muscle_mass_kg=muscle_kg if measured_bc else None,
        ))
    return sync_garmin.build_summary(rows, {"targetWeightKg": TARGET_KG, "heightCm": HEIGHT_CM})


def slow_muscle_drop_summary() -> dict:
    """120일: 지방 위주로 줄면서 골격근이 하루 0.01 kg씩 준다. 근육 비중은 25%보다 작고 감소 경고에만 걸린다."""
    start = date(2030, 1, 1)
    rows = []
    for i in range(120):
        w = round(94.0 - 0.07 * i, 2)
        measured_bc = i % 3 == 0
        rows.append(_row(start + timedelta(days=i), w, body_fat_percent=round((30.0 - 0.055 * i) / w * 100, 2) if measured_bc else None,
                         muscle_mass_kg=round(54.0 - 0.01 * i, 2) if measured_bc else None))
    return sync_garmin.build_summary(rows, {"targetWeightKg": TARGET_KG, "heightCm": HEIGHT_CM})


def long_summary() -> dict:
    """150일. 모든 백테스트 기간(84일 포함)에 표본이 20개 넘게 나온다."""
    start = date(2030, 1, 1)
    rows = [_row(start + timedelta(days=i), round(86.0 - 0.015 * i + 0.3 * sin(i * 1.7), 2) if i % 4 else None)
            for i in range(150)]
    return sync_garmin.build_summary(rows, {"targetWeightKg": TARGET_KG, "heightCm": HEIGHT_CM})


def warming_up_summary() -> dict:
    start = date(2030, 1, 1)
    return sync_garmin.build_summary([_row(start + timedelta(days=i), 84.0 - i * 0.05) for i in range(9)], {"targetWeightKg": TARGET_KG})


def years_summary() -> dict:
    """400일(2029-10-01 ~ 2030-11-04). 해가 바뀌고, 전체 보기에서 예측 12주(2031-01-27까지)가 모두 나온다."""
    start = date(2029, 10, 1)
    rows = [_row(start + timedelta(days=i), round(88.0 - 0.008 * i + 0.3 * sin(i * 1.7), 2) if i % 4 else None)
            for i in range(400)]
    return sync_garmin.build_summary(rows, {"targetWeightKg": TARGET_KG, "heightCm": HEIGHT_CM})


def with_sync(summary: dict, hours_ago: float, failed: tuple[str, ...] = ()) -> dict:
    """마지막 수집 성공 시각을 hours_ago시간 전으로 둔다. generatedAt은 그대로(방금)다."""
    stamp = (datetime.now(timezone.utc) - timedelta(hours=hours_ago)).replace(microsecond=0, tzinfo=None).isoformat() + "Z"
    sync = {"status": "partial" if failed else "ok", "lastAttemptAt": stamp, "lastSuccessAt": stamp, "failedEndpoints": list(failed)}
    return {**summary, "sync": sync}


def reached_summary() -> dict:
    """목표(78kg) 아래에서 시작해 계속 그 아래에 있다. "목표까지"가 음수가 되는 경우다."""
    start = date(2030, 1, 1)
    rows = [_row(start + timedelta(days=i), round(77.6 - 0.005 * i + 0.1 * sin(i * 1.3), 2)) for i in range(70)]
    return sync_garmin.build_summary(rows, {"targetWeightKg": TARGET_KG})


STRAY_DAY = 40


def stray_summary() -> dict:
    """steady와 같은 60일인데 41번째 날에 다른 사람이 잰 70kg이 섞여 있다."""
    start = date(2030, 1, 1)
    rows = [_row(start + timedelta(days=i), round(84.0 + 0.25 * sin(i * 1.3), 2)) for i in range(60)]
    rows[STRAY_DAY]["weight_kg"] = 70.0
    return sync_garmin.build_summary(rows, {"targetWeightKg": TARGET_KG})


def losing_summary(weekly_pct: float = 0.5) -> dict:
    """60일, 매일 재고 주마다 체중의 weekly_pct%씩 줄어든다(잔물결 0.1kg)."""
    start = date(2030, 1, 1)
    rows = [_row(start + timedelta(days=i), round(90.0 * (1 - weekly_pct / 100) ** (i / 7) + 0.1 * sin(i * 1.3), 2))
            for i in range(60)]
    return sync_garmin.build_summary(rows, {"targetWeightKg": TARGET_KG})


def year_end_summary(every: int = 1) -> dict:
    """60일(2030-10-30 ~ 12-28)을 every일마다 잰다. 동기화 시각은 글자가 가장 긴 "12. 28. 오후 12:20"이다."""
    start = date(2030, 10, 30)
    rows = [_row(start + timedelta(days=i), round(84.0 + 0.25 * sin(i * 1.3), 2) if (59 - i) % every == 0 else None) for i in range(60)]
    stamp = "2030-12-28T03:20:00Z"
    return {**sync_garmin.build_summary(rows, {"targetWeightKg": TARGET_KG}), "generatedAt": stamp,
            "sync": {"status": "ok", "lastAttemptAt": stamp, "lastSuccessAt": stamp, "failedEndpoints": []}}


WEEK_STATES = {"fast": "빠름", "ok": "적정", "flat": "변화 적음", "gain": "증가", "unknown": "측정 부족"}


def weekly_expectation(summary: dict) -> dict:
    """주간 감량률 패널에 나와야 할 글자와 막대 위치를 페이지 코드와 따로 계산한다."""
    ewma = {date.fromisoformat(p["date"]): p["valueKg"] for p in summary["series"]["ewma"] if p["valueKg"] is not None}
    measured = [date.fromisoformat(p["date"]) for p in summary["series"]["daily"] if p["valueKg"] is not None]
    end = date.fromisoformat(summary["series"]["daily"][-1]["date"])

    def trend(day: date) -> float | None:
        return next((ewma[day - timedelta(days=back)] for back in range(4) if day - timedelta(days=back) in ewma), None)

    def short(day: date) -> str:
        return f"{day.month}/{day.day}" if day.year == end.year else f"{day.year}/{day.month}/{day.day}"

    first_day = date.fromisoformat(summary["series"]["daily"][0]["date"])
    rows = []
    for i in range(4):
        start, to = end - timedelta(days=7 * (i + 1)), end - timedelta(days=7 * i)
        if to < first_day:
            break
        before, after = trend(start), trend(to)
        loss = None if before is None or after is None else (before - after) / before * 100
        count = sum(1 for day in measured if start < day <= to)
        if loss is None or count < 3:
            key = "unknown"
        else:
            key = "fast" if loss > 1 else "ok" if loss >= 0.25 else "flat" if loss > -0.25 else "gain"
        if loss is None or count == 0:
            value, bar = "–", None
        else:
            size = js_fixed(abs(loss), 2)
            value = f"±{size}%" if float(size) == 0 else f"{'−' if loss > 0 else '+'}{size}%"
            at = (min(1.5, max(-0.5, loss)) + 0.5) / 2 * 100
            bar = [min(25.0, at), max(abs(at - 25.0), 0.8)]
        first = start + timedelta(days=1)
        rows.append({"when": f"{short(first)}~{short(to)}", "value": value, "meta": f"측정 {count}회",
                     "state": WEEK_STATES[key], "key": key, "loss": loss, "bar": bar})
    judged = rows[:3]
    unjudged = 3 - sum(1 for row in judged if row["key"] != "unknown")
    if rows[0]["key"] == "fast":
        verdict = ["warn", f"빠름 · 최근 7일 {rows[0]['value']} (기준 1%)"]
    elif unjudged:
        verdict = ["unknown", f"판단할 수 없음 · 최근 3주 중 {unjudged}주가 측정 3회 미만"]
    elif all(row["loss"] < 0.25 for row in judged):
        verdict = ["warn", "정체 · 3주 연속 0.25% 미만"]
    else:
        verdict = ["ok", f"정체 아님 · 최근 7일 {rows[0]['value']}"]
    return {"rows": rows, "verdict": verdict}


WEEKLY_PANEL_JS = """() => {
  document.getElementById('detailsPanel').open = true;
  const panel = document.getElementById('weeklyPanel');
  const rows = [...panel.querySelectorAll('.weekly-row')].map((row) => {
    const track = row.querySelector('.weekly-track');
    const left = track.getBoundingClientRect().left + track.clientLeft;
    const span = (selector) => {
      const el = row.querySelector(selector);
      if (!el) return null;
      const box = el.getBoundingClientRect();
      return [(box.left - left) / track.clientWidth * 100, box.width / track.clientWidth * 100];
    };
    const text = (selector) => row.querySelector(selector).textContent;
    return { when: text('.weekly-when'), value: text('.weekly-value'), meta: text('.weekly-meta'), state: text('.weekly-state'),
             key: row.dataset.state, bar: span('.weekly-bar'), band: span('.weekly-band'), zero: span('.weekly-zero'),
             label: track.getAttribute('aria-label'), trackWidth: track.clientWidth };
  });
  const verdict = document.getElementById('weeklyVerdict');
  return { hidden: panel.hidden, rows, verdict: [verdict.dataset.tone, verdict.textContent],
           note: document.getElementById('weeklyNote').textContent,
           brief: document.getElementById('privateBrief').hidden };
}"""


def js_fixed(value: float, digits: int = 1) -> str:
    """JavaScript의 Number.prototype.toFixed와 같은 글자."""
    return str(Decimal(value).quantize(Decimal(1).scaleb(-digits), rounding=ROUND_HALF_UP))


def patched(summary: dict, *, scenario_values: float | None = None, long_range: str | None = None,
            eta: tuple[int, str] | None = None, blended: float | None = None) -> dict:
    """요약의 사본에서 화면이 읽는 값 몇 개만 바꾼다."""
    copy = json.loads(json.dumps(summary))
    if scenario_values is not None:
        for scenario in copy["predictions"]["scenarios"].values():
            scenario["threeMonthWeightKg"] = scenario_values
    if long_range is not None:
        copy["modelDiagnostics"]["longRange"] = {"horizon": "84d", "status": long_range, "maeKg": 1.49, "flatMaeKg": 1.19,
                                                 "sampleCount": 149}
    if eta is not None:
        copy["goal"].update({"etaStatus": "date", "etaDays": eta[0], "etaDate": eta[1], "etaRangeDays": None})
    if blended is not None:
        copy["rolling"]["lossRateDetail"]["blended"] = blended
    return copy


# 용량 구간 8개: (용량 mg, 주 수, 주당 감량 kg). 감량(10 → 7.5)과 되돌아온 용량(7.5, 10)이 들어 있다. 지어낸 값이다.
LATE_PLAN = ((2.5, 4, 0.95), (3.5, 4, 0.8), (5.0, 8, 0.75), (6.0, 4, 0.45), (7.5, 9, 0.6), (10.0, 6, 0.5), (7.5, 4, 0.2), (10.0, 9, 0.35))
EARLY_PLAN = ((2.5, 3, 0.6),)
INBODY_FILE = {"v": 1, "records": [
    {"date": "2030-01-10", "weightKg": 86.0, "skeletalMuscleKg": 31.0, "bodyFatKg": 30.5, "bodyFatPct": 35.5},
    {"date": "2030-02-10", "weightKg": 85.0, "skeletalMuscleKg": 31.1, "bodyFatKg": 29.3, "bodyFatPct": 34.5}]}
DOSE_CONFIG = {"heightCm": HEIGHT_CM, "startWeightKg": 97.0, "checkpointWeightKg": 80.0, "targetWeightKg": 66.0, "displayName": "시험"}


def dose_case(plan: tuple, *, start: date, lead_days: int, cut_days: int, steps: str, pen: str, clicks: int | None = None,
              start_kg: float = 96.4, last_kg: float | None = None) -> dict:
    """투약 전 lead_days일과 plan대로의 투약을 합성한다. 마지막 cut_days일은 아직 오지 않은 날로 보고 뺀다. 측정이 빠진 날도 섞는다.

    last_kg를 주면 마지막 날은 그 값이고 그 앞 6일은 재지 않은 것으로 한다(마지막 주의 평균이 그 값이 된다).
    """
    weights: list[float | None] = []
    notes: list[dict] = []
    value = start_kg

    def measure(i: int) -> None:
        weights.append(None if i % 9 == 5 else round(value + 0.28 * sin(i * 1.7) + 0.16 * sin(i * 0.61 + 1.2), 2))

    for i in range(lead_days):
        measure(i)
    for mg, weeks, weekly in plan:
        for _ in range(weeks):
            text = f"{mg:g}mg/{clicks}클릭" if clicks else f"{mg:g}mg"
            if not notes:
                text += f"\n단계: {steps}\n펜: {pen}"
            notes.append({"id": len(notes) + 1, "date": (start + timedelta(days=len(weights))).isoformat(), "title": "투약", "content": text})
            for _ in range(7):
                measure(len(weights))
                value -= weekly / 7
    weights = weights[:len(weights) - cut_days]
    if last_kg is not None:
        weights[-7:] = [None] * 6 + [last_kg]
    today = start + timedelta(days=len(weights) - 1)
    rows = [_row(start + timedelta(days=i), w, muscle_mass_kg=round(35.2 - 0.004 * i, 2) if w is not None and i % 3 == 0 else None)
            for i, w in enumerate(weights)]
    stamp = f"{today.isoformat()}T01:00:00Z"
    summary = {**sync_garmin.build_summary(rows, DOSE_CONFIG), "generatedAt": stamp,
               "sync": {"status": "ok", "lastAttemptAt": stamp, "lastSuccessAt": stamp, "failedEndpoints": []}}
    return {"summary": summary, "notes": notes, "today": today.isoformat(),
            "doses": [(note["date"], mg) for note, mg in zip(notes, [mg for mg, weeks, _ in plan for _ in range(weeks)])]}


def signed(value: float, digits: int = 1) -> str:
    """음수는 −(U+2212), 양수는 +, 반올림해 0이면 부호 없이. 십진수로 본 크기를 반올림한다(−1.075는 −1.08)."""
    size = str(Decimal(f"{abs(value):.12g}").quantize(Decimal(1).scaleb(-digits), rounding=ROUND_HALF_UP))
    return size if float(size) == 0 else f"{'−' if value < 0 else '+'}{size}"


def dose_expectation(case: dict) -> dict:
    """용량별 탭에 나와야 할 글자를 페이지 코드(dose-trend.js)와 따로 계산한다."""
    def tenth(kg: float) -> float:
        return floor(kg * 10 + 0.5) / 10

    kg_on = {date.fromisoformat(p["date"]): tenth(p["valueKg"]) for p in case["summary"]["series"]["daily"] if p["valueKg"] is not None}
    today, last = date.fromisoformat(case["today"]), max(kg_on)
    doses = [(date.fromisoformat(day), mg) for day, mg in case["doses"]]

    def near(day: date) -> float:
        return next(kg_on[day + timedelta(days=shift)] for shift in (0, -1, 1, -2, 2, -3, 3) if day + timedelta(days=shift) in kg_on)

    def row(name: str, weeks: int, begin: float, end: float, days: int) -> dict:
        change = tenth(end - begin)
        return {"name": name, "weeks": f"{weeks}주", "span": f"{begin:.1f} → {end:.1f} kg", "change": f"{signed(change)} kg",
                "perWeek": f"주당 {signed(change / (days / 7), 2)}" if days >= 14 else ""}

    starts = [(day, mg) for i, (day, mg) in enumerate(doses) if i == 0 or doses[i - 1][1] != mg]
    first_day = doses[0][0]
    before = min(day for day in kg_on if first_day - timedelta(days=28) <= day < first_day)
    rows = [row("투약 전", max(1, round((first_day - before).days / 7)), near(before), near(first_day), (first_day - before).days)]
    for i, (day, mg) in enumerate(starts):
        if i + 1 < len(starts):
            until = starts[i + 1][0]
            rows.append(row(f"{mg:g}mg", max(1, round((until - day).days / 7)), near(day), near(until), (until - day).days))
        else:
            rows.append(row(f"{mg:g}mg", (today - day).days // 7 + 1, near(day), kg_on[last], (last - day).days))
    begin, end = near(first_day), kg_on[last]
    change = tenth(end - begin)
    return {"rows": rows, "dose": rows[-1]["name"], "first": f"{begin:.1f}", "last": f"{end:.1f}", "changeKg": change,
            "now": f"{rows[-1]['name']} {(today - starts[-1][0]).days // 7 + 1}주째 · 투약 {(today - first_day).days // 7 + 1}주째",
            "total": f"{begin:.1f} → {end:.1f} kg", "change": f"{signed(change)} kg ({signed(change / begin * 100)}%)"}


# 체중 차트에 그려진 모드를 처음부터 적어 둔다(잠깐 보였다 바뀐 것도 남는다). 투약 이벤트도 모은다.
CHART_HISTORY_JS = """
  window.__chartModes = [];
  window.__doseEvents = [];
  new MutationObserver((records) => records.forEach((record) => {
    if (record.target.id === 'weightChart') window.__chartModes.push(record.target.dataset.chartMode);
  })).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-chart-mode'] });
  window.addEventListener('garmin-weight:dose-ready', (event) => window.__doseEvents.push(event.detail?.reason));
"""

# 한 번 그릴 때 캔버스에 쓰는 글자와 그 자리(CSS px). 같은 자리에 겹쳐 쓴 같은 글자는 하나로 친다.
CANVAS_TEXT_JS = """() => {
  const chart = Chart.getChart('weightChart');
  const ctx = chart.ctx;
  const found = new Map();
  ctx.fillText = function (text, x, y, ...rest) {
    const m = ctx.getTransform();
    const dpr = chart.currentDevicePixelRatio;
    const size = parseFloat(/([\\d.]+)px/.exec(ctx.font)[1]);
    const width = ctx.measureText(text).width;
    const px = (m.a * x + m.c * y + m.e) / dpr;
    const py = (m.b * x + m.d * y + m.f) / dpr;
    const left = px - ({ center: width / 2, right: width, end: width }[ctx.textAlign] || 0);
    const top = py - ({ middle: size / 2, bottom: size, ideographic: size, alphabetic: size * 0.8 }[ctx.textBaseline] || 0);
    if (String(text).trim()) {
      found.set(`${text}@${Math.round(left)},${Math.round(top)}`, { text: String(text), left, top, right: left + width, bottom: top + size });
    }
    return CanvasRenderingContext2D.prototype.fillText.call(ctx, text, x, y, ...rest);
  };
  try { chart.draw(); } finally { delete ctx.fillText; }
  const boxes = [...found.values()];
  const overlaps = [];
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => {
    const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    if (x > 1 && y > 2) overlaps.push([a.text, b.text]);
  }));
  return { texts: boxes.map((box) => box.text), overlaps,
           outside: boxes.filter((b) => b.left < -1 || b.right > chart.width + 1 || b.top < -1 || b.bottom > chart.height + 1).map((b) => b.text) };
}"""

# 일별 차트의 "인바디" 상자와 세로선이 목표·중간 목표 글자, 측정점, 추세선, 예상 선과 겹치는 곳. 다 그린 뒤의 자리로 잰다.
INBODY_BOX_JS = """() => {
  const chart = Chart.getChart('weightChart');
  const ctx = chart.ctx;
  const proto = CanvasRenderingContext2D.prototype;
  const goals = [], boxes = [], lines = [];
  let from = null;
  ctx.fillText = function (text, x, y, ...rest) {
    if (/^(목표|중간) /.test(text)) {
      const width = ctx.measureText(text).width;
      const top = ctx.textBaseline === 'top' ? y : y - 11;
      goals.push({ name: String(text), left: x - width, right: x, top, bottom: top + 11 });
    }
    return proto.fillText.call(ctx, text, x, y, ...rest);
  };
  ctx.strokeRect = function (x, y, w, h) { boxes.push({ left: x, right: x + w, top: y, bottom: y + h }); return proto.strokeRect.call(ctx, x, y, w, h); };
  ctx.moveTo = function (x, y) { from = [x, y]; return proto.moveTo.call(ctx, x, y); };
  ctx.lineTo = function (x, y) {
    if (from && from[0] === x && ctx.getLineDash().join() === '4,3') lines.push({ left: x, right: x, top: from[1], bottom: y });
    return proto.lineTo.call(ctx, x, y);
  };
  chart.stop();
  try { chart.draw(); } finally { for (const name of ['fillText', 'strokeRect', 'moveTo', 'lineTo']) delete ctx[name]; }
  const meets = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  const hits = [];
  for (const goal of goals) {
    if (boxes.some((box) => meets(box, goal))) hits.push(`상자 × ${goal.name}`);
    if (lines.some((line) => meets(line, goal))) hits.push(`세로선 × ${goal.name}`);
  }
  chart.data.datasets.forEach((dataset, i) => {
    if (dataset.borderWidth === 0) return;
    const points = chart.getDatasetMeta(i).data;
    points.forEach((p, k) => {
      const next = points[k + 1];
      const steps = dataset.showLine === false || !next ? 1 : 8;
      for (let s = 0; s < steps; s += 1) {
        const x = p.x + (next ? (next.x - p.x) * s / steps : 0);
        const y = p.y + (next ? (next.y - p.y) * s / steps : 0);
        if (boxes.some((box) => meets(box, { left: x - 1, right: x + 1, top: y - 1, bottom: y + 1 }))) hits.push(`상자 × ${dataset.label}`);
      }
    });
  });
  return { goals: goals.map((goal) => goal.name), hits: [...new Set(hits)],
           lifted: boxes.map((box) => Math.round(chart.chartArea.bottom - box.bottom - 2)) };
}"""

# 휴대폰에서 실제로 보이는 동기화 문구와 시각의 줄 수. 낭독기용으로 1px로 잘라 둔 앞말은 보이는 글자가 아니다.
SYNC_SEEN_JS = """() => {
  const host = document.querySelector('#lastSync .sync-text');
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  let text = '';
  const lines = new Set();
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const box = node.parentElement.getBoundingClientRect();
    if (!node.data.trim() || box.width <= 1 || box.height <= 1) continue;
    text += node.data;
    const range = document.createRange();
    range.selectNodeContents(node);
    if (node.parentElement.closest('.sync-main')) for (const r of range.getClientRects()) lines.add(Math.round(r.top));
  }
  const prefix = host.querySelector('.sync-prefix');
  return { text, lines: lines.size, overflow: document.documentElement.scrollWidth - window.innerWidth,
           prefixRead: Boolean(prefix && prefix.textContent.includes('동기화') && prefix.checkVisibility({ visibilityProperty: true })) };
}"""

# 보이는 글자끼리 겹치거나 카드 밖으로 나간 곳을 찾는다. 줄 상자는 위아래로 조금 겹치는 것이 정상이라 높이의 35%까지는 봐준다.
TEXT_LAYOUT_JS = """(selectors) => {
  const overlaps = [], outside = [];
  for (const selector of selectors || ['.topbar', '.hero', '#weightTrendCard', '#privateBrief']) {
    const root = document.querySelector(selector);
    const frame = root.getBoundingClientRect();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const boxes = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const holder = node.parentElement.getBoundingClientRect();
      if (!node.data.trim() || holder.width <= 1 || holder.height <= 1 || node.parentElement.closest('.sr-only, .visually-hidden')) continue;
      if (!node.parentElement.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) if (r.width > 1 && r.height > 1) boxes.push({ node, text: node.data.trim(), r });
    }
    boxes.forEach((a, i) => {
      if (a.r.left < frame.left - 1 || a.r.right > frame.right + 1) outside.push([selector, a.text]);
      boxes.slice(i + 1).forEach((b) => {
        if (a.node === b.node) return;
        const x = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
        const y = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
        if (x > 1 && y > 0.35 * Math.min(a.r.height, b.r.height)) overlaps.push([selector, a.text, b.text]);
      });
    });
  }
  return { overlaps, outside, overflow: document.documentElement.scrollWidth - window.innerWidth };
}"""

# 용량 글자(문서 전체)와 소수점이 있는 숫자(체중 추이 카드)가 글자나 속성에 남은 곳.
PRIVATE_TRACES_JS = """() => {
  const card = document.getElementById('weightTrendCard');
  const found = [];
  for (const el of document.body.querySelectorAll('*')) {
    if (['SCRIPT', 'STYLE'].includes(el.tagName)) continue;
    const texts = [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.data);
    for (const attr of el.attributes) if (/^(aria-|data-)|^(title|alt|value)$/.test(attr.name)) texts.push(attr.value);
    for (const text of texts) if (/\\d\\s*mg/i.test(text) || (card.contains(el) && /\\d\\.\\d/.test(text))) found.push(text);
  }
  return found;
}"""

# 차트가 바뀐 화면 폭에 맞춰 다시 그려졌는지.
CHART_SETTLED_JS = """() => {
  const chart = window.Chart && Chart.getChart('weightChart');
  if (!chart) return false;
  const wrap = chart.canvas.parentElement;
  const style = getComputedStyle(wrap);
  const inner = wrap.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  return Math.abs(chart.width - inner) < 2 && Math.abs(chart.canvas.getBoundingClientRect().width - inner) < 2;
}"""

# 모든 글자를 2배로 키운다. 먼저 다 읽고 나서 바꿔야 물려받은 크기가 두 번 커지지 않는다.
DOUBLE_TEXT_JS = """() => {
  const sizes = [...document.querySelectorAll('body, body *')].map((el) => [el, parseFloat(getComputedStyle(el).fontSize)]);
  for (const [el, size] of sizes) el.style.setProperty('font-size', `${size * 2}px`, 'important');
}"""

# config.json을 푸는 마지막 순간을 붙잡는다. 열쇠는 이미 받은 뒤다. 다 풀리면 __gate.done이 참이 된다.
HOLD_DECRYPT_JS = """() => {
  const original = SubtleCrypto.prototype.decrypt;
  const gate = { held: 0, done: false };
  gate.opened = new Promise((resolve) => { gate.open = resolve; });
  window.__gate = gate;
  SubtleCrypto.prototype.decrypt = async function (algorithm, ...rest) {
    const name = algorithm.additionalData ? new TextDecoder().decode(algorithm.additionalData) : '';
    if (!name.includes('garmin-weight/config.json')) return original.call(this, algorithm, ...rest);
    gate.held += 1;
    await gate.opened;
    try { return await original.call(this, algorithm, ...rest); } finally { gate.done = true; }
  };
}"""

# 차트를 다시 그린 기록. 자료 없이 만드는 첫 번째(생성자)는 세지 않는다. frame은 몇 번째 화면인지다.
CHART_UPDATES_JS = """
  window.__updates = [];
  let frame = 0;
  const tick = () => { frame += 1; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  let library;
  Object.defineProperty(window, 'Chart', { configurable: true, get: () => library, set(value) {
    if (library === value) return; // Chart.js는 window.Chart를 두 번 넣는다.
    library = value;
    const update = value.prototype.update;
    value.prototype.update = function (...args) {
      if (this.data.datasets.length) window.__updates.push({ id: this.canvas.id, frame });
      return update.apply(this, args);
    };
  } });
  window.__sent = {};
  for (const name of ['dose-ready', 'inbody-ready']) window.addEventListener(`garmin-weight:${name}`, (event) => { window.__sent[name] = event.detail; });
  window.__resend = () => {
    for (const [name, detail] of Object.entries(window.__sent)) window.dispatchEvent(new CustomEvent(`garmin-weight:${name}`, { detail }));
  };
"""

# 숨은 탭 흉내. 숨은 동안 requestAnimationFrame은 돌지 않고, 다시 보이면 밀린 것이 돈다.
HIDDEN_TAB_JS = """
  const realFrame = window.requestAnimationFrame.bind(window);
  let hiddenTab = false;
  const held = [];
  window.requestAnimationFrame = (callback) => (hiddenTab ? -held.push(callback) : realFrame(callback));
  Object.defineProperty(document, 'hidden', { get: () => hiddenTab });
  Object.defineProperty(document, 'visibilityState', { get: () => (hiddenTab ? 'hidden' : 'visible') });
  window.__setHidden = (value) => {
    hiddenTab = value;
    document.dispatchEvent(new Event('visibilitychange'));
    if (!value) held.splice(0).forEach((callback) => realFrame(callback));
  };
"""

# 화면 전체(잠금 입력 칸은 빼고)의 글자와 읽히는 속성. 숨은 곳도 본다.
PAGE_TEXTS_JS = """() => {
  const found = [];
  for (const el of document.querySelectorAll('title, .app, .app *')) {
    if (el.closest('#vaultGateWrap, #privateLogVaultGate, svg')) continue;
    const name = el.id || `${el.closest('[id]')?.id || ''} ${el.className}`;
    for (const node of el.childNodes) if (node.nodeType === Node.TEXT_NODE && node.data.trim()) found.push([name, node.data.trim()]);
    for (const attr of el.attributes) {
      if (/^(aria-|data-)|^(title|alt|value|style)$/.test(attr.name)) {
        // style은 적힌 순서가 달라도 같은 것이다.
        found.push([`${name}@${attr.name}`, attr.name === 'style' ? attr.value.split(';').map((part) => part.trim()).sort().join(';') : attr.value]);
      }
    }
    if ('value' in el && typeof el.value === 'string' && el.value) found.push([`${name}.value`, el.value]);
  }
  return found.sort((a, b) => (a.join() < b.join() ? -1 : 1));
}"""

TWO_FRAMES_JS = "() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))"

ACTIVE_TABS_JS = """() => [...document.querySelectorAll('.seg-btn[data-chart-mode]')]
  .filter((b) => b.classList.contains('is-active') || b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.chartMode)"""

RANGE_HOME_JS = """() => [document.getElementById('rangeGroup').parentElement.id, document.getElementById('bodyRangeSlot').hidden]"""


NORMALIZE_COLOR_JS = """(c) => { const d = document.createElement('div'); d.style.color = c; document.body.appendChild(d);
  const v = getComputedStyle(d).color; d.remove(); return v; }"""


class GarminWeightBrowserTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        if not importlib.util.find_spec("playwright"):
            if os.getenv("GARMIN_REQUIRE_BROWSER_TESTS") == "1":
                raise RuntimeError("Playwright is required (GARMIN_REQUIRE_BROWSER_TESTS=1)")
            raise unittest.SkipTest("Playwright unavailable")
        from playwright.sync_api import sync_playwright

        class QuietHandler(http.server.SimpleHTTPRequestHandler):
            def log_message(self, *args) -> None:
                pass

        cls.pw = sync_playwright().start()
        executable = os.getenv("BROWSER_EXECUTABLE") or shutil.which("chromium") or cls.pw.chromium.executable_path
        if not Path(executable).exists():
            cls.pw.stop()
            message = f"No browser executable at {executable} (set BROWSER_EXECUTABLE)"
            if os.getenv("GARMIN_REQUIRE_BROWSER_TESTS") == "1":
                raise RuntimeError(message)
            raise unittest.SkipTest(message)
        cls.browser = cls.pw.chromium.launch(executable_path=executable, headless=True)
        # 대기열이 기본값(5)이면 브라우저 테스트를 여럿 함께 돌릴 때 Windows가 연결을 거부해서 페이지 파일이 빠진다.
        http.server.ThreadingHTTPServer.request_queue_size = 128
        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(QuietHandler, directory=str(ROOT)))
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        steady = steady_summary()
        cls.summaries = {
            "steady": with_sync(steady, 2),
            "rich": with_sync(rich_summary(), 2),
            "muscle_loss": with_sync(muscle_loss_summary(), 2),
            "slow_muscle_drop": with_sync(slow_muscle_drop_summary(), 2),
            "late": with_sync(steady, 30),
            "partial": with_sync(steady, 2, ("get_body_composition",)),
            "stale": steady_summary(unmeasured_tail_days=5),
            "warming": warming_up_summary(),
            "long": with_sync(long_summary(), 2),
            "years": with_sync(years_summary(), 2),
            "muscle": with_sync(steady_summary(muscle=True), 2),
            "losing": with_sync(losing_summary(), 2),
            "fast": with_sync(losing_summary(1.3), 2),
            "yearend": year_end_summary(),
            "sparse": year_end_summary(every=2),
        }
        long = cls.summaries["long"]
        cls.summaries.update({
            "empty": sync_garmin.build_summary([], {"targetWeightKg": TARGET_KG}),
            "reached": with_sync(reached_summary(), 2),
            "stray": with_sync(stray_summary(), 2),
            "equal": patched(long, scenario_values=78.0, long_range="ok"),
            "longworse": patched(long, long_range="worse_than_flat", eta=(400, "2031-07-05")),
            "zero": patched(cls.summaries["steady"], blended=0.001),
            "busy": with_sync(patched(steady_summary(unmeasured_tail_days=5), long_range="worse_than_flat"), 30,
                              ("get_body_composition", "get_sleep_data", "get_stats", "get_activities_fordate")),
        })

    @classmethod
    def tearDownClass(cls) -> None:
        cls.browser.close()
        cls.pw.stop()
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()

    def open_page(self, fixture: str = "steady", width: int = 1440, block_cdn: bool = False, console: list | None = None,
                  fixed_time: str | None = None, summary_status: int = 200, expect_state: str = "ready",
                  intercept: list | None = None, wait_until: str = "load", expect_chart: bool = True,
                  reduced_motion: str | None = None):
        context = self.browser.new_context(viewport={"width": width, "height": 1000}, service_workers="block",
                                           timezone_id="Asia/Seoul", color_scheme="light", reduced_motion=reduced_motion)
        self.addCleanup(context.close)
        page = context.new_page()
        errors: list[str] = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        server = {"status": summary_status, "payload": self.summaries[fixture], "requests": 0}
        page.server = server

        def serve_summary(route) -> None:
            server["requests"] += 1
            if server["status"] == 200:
                route.fulfill(json=server["payload"])
            else:
                route.fulfill(status=server["status"], body="unavailable")

        page.route("**/garmin-weight/data/summary.json*", serve_summary)
        page.route("**/garmin-weight/config.json*", lambda r: r.fulfill(json={"targetWeightKg": TARGET_KG, "heightCm": HEIGHT_CM}))
        if block_cdn:
            page.route("https://cdn.jsdelivr.net/**", lambda r: r.abort())
        for pattern, handler in intercept or ():
            page.route(pattern, handler)
        if console is not None:
            page.on("console", lambda m: console.append(f"{m.type}: {m.text}"))
        if fixed_time is not None:
            page.clock.set_fixed_time(fixed_time)
        page.goto(f"http://127.0.0.1:{self.server.server_port}{PAGE}", wait_until=wait_until)
        page.wait_for_function("(state) => document.querySelector('.app')?.dataset.state === state", arg=expect_state, timeout=20000)
        has_weights = any(point.get("valueKg") is not None for point in server["payload"]["series"]["daily"])
        if expect_chart and not block_cdn and expect_state == "ready" and has_weights:
            page.wait_for_function("window.Chart && Chart.getChart(document.getElementById('weightChart'))", timeout=20000)
        self.addCleanup(lambda: self.assertEqual([], errors, "page errors"))
        return page

    # --- 잠긴 자료로 여는 페이지(용량별 보기) ------------------------------------------------

    @staticmethod
    @functools.lru_cache(maxsize=None)
    def vault_fixture() -> dict:
        return json.loads((ROOT / "tests" / "fixtures" / "vault" / "fixture.json").read_text(encoding="utf-8"))

    @staticmethod
    @functools.lru_cache(maxsize=None)
    def late_case() -> dict:
        return dose_case(LATE_PLAN, start=date(2029, 5, 1), lead_days=42, cut_days=0, steps="2.5, 3.5, 5, 6, 7.5, 10", pen="40mg")

    def seal(self, name: str, payload: dict) -> dict:
        me = self.vault_fixture()["scopes"]["me"]
        return encrypt_vault_fixture(vault_env._unb64(me["key"], 32), scope="me", kid=me["kid"], name=name, payload=payload)

    def open_notes_page(self, fixture: str, notes: list, **options):
        """요약과 설정은 평문이고 메모만 잠긴 페이지. 비공개 기록 칸을 펼치면 코드 입력 칸이 나온다. page.private로 응답 상태를 바꾼다."""
        keys_json = (ROOT / "tests" / "fixtures" / "vault" / "site" / "vault" / "keys.json").read_text(encoding="utf-8")
        envelope = self.seal("garmin-weight/data/private.enc.json", {"v": 1, "notes": notes})
        private = {"status": 200}

        def serve_private(route) -> None:
            if private["status"] == 200:
                route.fulfill(json=envelope)
            else:
                route.fulfill(status=private["status"], body="missing")

        page = self.open_page(fixture, intercept=[
            ("**/vault/keys.json", lambda r: r.fulfill(status=200, content_type="application/json", body=keys_json)),
            ("**/garmin-weight/data/private.enc.json*", serve_private),
            ("**/garmin-weight/inbody.enc.json*", lambda r: r.fulfill(status=404, body="none")),
        ], **options)
        page.private = private
        return page

    def unlock_notes(self, page, code: str | None = None) -> None:
        page.locator("#privateLogVaultGate .vault-entry__input").fill(code or self.vault_fixture()["codes"]["owner"])
        page.locator("#privateLogVaultGate .vault-entry__submit").click()

    def open_vault_page(self, case: dict, width: int = 390, height: int = 844, hold: bool = False, at: str = "12:00",
                        inbody: dict | None = None, hold_script: bool = False, init: str | None = None):
        """잠긴 요약·설정·메모로 열고 코드를 넣는다. page.private로 메모 응답을 바꾸고 요청 수를 센다.

        hold는 메모의 응답을, hold_script는 private-log.js의 응답을 release_* 를 부를 때까지 늦춘다. at은 여는 시각(KST)이다.
        """
        context = self.browser.new_context(viewport={"width": width, "height": height}, service_workers="block", timezone_id="Asia/Seoul",
                                           color_scheme="light", reduced_motion="reduce")
        self.addCleanup(context.close)
        page = context.new_page()
        errors: list[str] = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        private = {"status": 200, "requests": 0, "hold": hold, "held": [],
                   "body": self.seal("garmin-weight/data/private.enc.json", {"v": 1, "notes": case["notes"]})}
        page.private = private
        sealed_summary = self.seal("garmin-weight/data/summary.json", case["summary"])
        sealed_config = self.seal("garmin-weight/config.json", DOSE_CONFIG)
        keys_json = (ROOT / "tests" / "fixtures" / "vault" / "site" / "vault" / "keys.json").read_text(encoding="utf-8")

        def answer(route) -> None:
            if private["status"] == 200:
                route.fulfill(json=private["body"])
            else:
                route.fulfill(status=private["status"], body="unavailable")

        def serve_private(route) -> None:
            private["requests"] += 1
            if private["hold"]:
                private["held"].append(route)
            else:
                answer(route)

        def release() -> None:
            private["hold"] = False
            while private["held"]:
                answer(private["held"].pop(0))

        page.release_private = release
        page.add_init_script(CHART_HISTORY_JS)
        if init:
            page.add_init_script(init)
        page.clock.set_fixed_time(f"{case['today']}T{at}:00+09:00")
        page.route("**/vault/keys.json", lambda r: r.fulfill(status=200, content_type="application/json", body=keys_json))
        page.route("**/garmin-weight/data/summary.json*", lambda r: r.fulfill(json=sealed_summary))
        page.route("**/garmin-weight/config.json*", lambda r: r.fulfill(json=sealed_config))
        page.route("**/garmin-weight/data/private.enc.json*", serve_private)
        sealed_inbody = self.seal("garmin-weight/inbody.enc.json", inbody) if inbody else None
        page.route("**/garmin-weight/inbody.enc.json*",
                   lambda r: r.fulfill(json=sealed_inbody) if sealed_inbody else r.fulfill(status=404, body="none"))
        if hold_script:
            scripts: list = []
            page.route("**/garmin-weight/private-log.js*", lambda r: scripts.append(r))
            page.release_script = lambda: scripts.pop().continue_()
        page.goto(f"http://127.0.0.1:{self.server.server_port}{PAGE}", wait_until="commit" if hold_script else "load")
        page.wait_for_function("document.querySelector('.app')?.dataset.state === 'locked'", timeout=20000)
        page.locked_traces = page.evaluate(PRIVATE_TRACES_JS)
        page.locked_texts = page.evaluate(PAGE_TEXTS_JS)
        self.unlock(page)
        self.addCleanup(lambda: self.assertEqual([], errors, "page errors"))
        return page

    def unlock(self, page) -> None:
        page.locator("#vaultGate .vault-entry__input").fill(self.vault_fixture()["codes"]["owner"])
        page.locator("#vaultGate .vault-entry__submit").click()
        page.wait_for_function("document.querySelector('.app').dataset.state === 'ready'", timeout=20000)

    def lock(self, page) -> None:
        page.locator("#vaultLockBtn").click()
        page.wait_for_function("document.querySelector('.app').dataset.state === 'locked'", timeout=20000)

    def wait_for_chart(self, page, mode: str) -> None:
        page.wait_for_function("(mode) => window.Chart && Chart.getChart('weightChart')?.canvas.dataset.chartMode === mode", arg=mode, timeout=20000)

    def assert_dose_texts(self, page, expected: dict) -> None:
        """큰 글씨, 알약, 구간 목록. 목록은 줄을 나누는 방식이 달라도 되게 빈칸을 빼고 비교한다."""
        def tight(text: str) -> str:
            return re.sub(r"\s+", "", text)

        self.assertEqual((expected["now"], expected["total"], expected["change"]),
                         tuple(page.text_content(f"#{node}").strip() for node in ("doseNow", "doseTotal", "doseChange")))
        self.assertEqual([True, True, True], [page.locator(f"#{node}").is_visible() for node in ("doseSummary", "doseChange", "doseList")])
        rows = [tight(text) for text in page.locator("#doseList > li").all_text_contents()]
        self.assertEqual(len(expected["rows"]), len(rows), rows)
        changes = []
        for want, row in zip(expected["rows"], rows):
            self.assertTrue(row.startswith(tight(want["name"])), (want, row))
            for part in ("weeks", "span", "change", "perWeek"):
                self.assertIn(tight(want[part]), row)
            if not want["perWeek"]:
                self.assertNotIn("주당", row)
            rest = re.sub(r"주당[−+]?\d+\.\d+", "", row.replace(tight(want["span"]), ""))
            changes.append(float(re.search(r"([−+]?\d+\.\d)kg", rest).group(1).replace("−", "-")))
        self.assertAlmostEqual(expected["changeKg"], sum(changes[1:]), places=6, msg="목록 변화의 합 = 전체 변화(투약 전은 빼고)")

    def assert_chart_in_first_screen(self, page) -> None:
        page.wait_for_function(CHART_SETTLED_JS, timeout=10000)
        top, bottom, screen, height = page.evaluate("""() => {
          window.scrollTo(0, 0);
          const r = document.getElementById('weightChart').getBoundingClientRect();
          return [r.top, r.bottom, window.innerHeight, r.height];
        }""")
        self.assertGreaterEqual(top, 0)
        self.assertLessEqual(bottom, screen, "용량별 차트 전체가 첫 화면에 들어온다")
        self.assertGreater(height, 150)

    def assert_status_card(self, page, rows: list) -> None:
        """투약 상태 카드. 이름표 → 굵은 글자 → 작은 글자 순서만 보고 태그는 가리지 않는다."""
        card = page.evaluate("document.getElementById('privateBrief').innerText.replace(/\\s+/g, ' ')")
        self.assertIn("투약 상태", card)
        self.assertEqual("기록 · 용량 점검", page.locator("#privateBrief button").text_content().strip())
        at = card.index("투약 상태") + len("투약 상태")
        for label, strong, notes in rows:
            for part in (label, strong):
                self.assertIn(part, card[at:], f"{label}: {card}")
                at = card.index(part, at) + len(part)
            for note in notes:
                self.assertIn(note, card[at:], f"{label}: {card}")

    def status_tones(self, page) -> dict:
        """투약 상태 카드에서 줄마다 굵은 글자와 작은 글자가 경고색인지."""
        return page.evaluate(f"""() => {{
          const norm = {NORMALIZE_COLOR_JS};
          const warn = norm(getComputedStyle(document.documentElement).getPropertyValue('--guardrail-text').trim());
          return Object.fromEntries([...document.querySelectorAll('#privateBrief dt')].map((dt) => [dt.textContent,
            [...dt.nextElementSibling.children].map((el) => norm(getComputedStyle(el).color) === warn)]));
        }}""")

    # --- L1 / L2 / L3 Clean Light IA & 3 Charts -------------------------------------------

    def test_prediction_guard_follows_confidence_and_long_range(self) -> None:
        self.assertEqual("ok", self.summaries["long"]["modelDiagnostics"]["longRange"]["status"])
        self.assertNotEqual("low", self.summaries["long"]["modelDiagnostics"]["confidence"]["level"])
        page = self.open_page("long")
        self.assertFalse(page.locator("#predictionGuard").is_visible())

        page = self.open_page("warming")
        self.assertTrue(page.locator("#predictionGuard").is_visible())
        self.assertEqual("참고용 예상", page.locator("#predictionGuardTitle").text_content())
        self.assertIn("추세 파악 중", page.locator("#predictionGuardText").text_content())
        self.assertEqual("추세 파악 중", page.locator("#statusBadge").text_content().strip())

        page = self.open_page("longworse")
        self.assertTrue(page.locator("#predictionGuard").is_visible())
        self.assertEqual("장기 참고용", page.locator("#predictionGuardTitle").text_content())
        # 겉에는 짧은 안내만 두고, 두 오차와 까닭은 상세 정보에 있다.
        self.assertEqual("3개월 뒤 예상은 참고로만 보세요.", page.locator("#predictionGuardText").text_content())
        self.assertIn("변화 없음 가정 1.19 kg", page.locator("#detailMae").text_content())
        self.assertIn("변화 없음 가정)보다 오차가 컸습니다", page.locator("#detailMae").text_content())

    def test_weight_chart_weekly_default_and_daily_toggle(self) -> None:
        page = self.open_page("steady")
        weekly = page.evaluate("""() => {
          const chart = Chart.getChart(document.getElementById('weightChart'));
          return {
            mode: chart.canvas.dataset.chartMode,
            xType: chart.scales.x.type,
            yDisplay: chart.options.scales.y.display,
            xGrid: chart.options.scales.x.grid.display,
            legend: chart.options.plugins.legend.display,
            tooltip: chart.options.plugins.tooltip.enabled,
            directPlugin: chart.config.plugins.some((p) => p.id === 'directValueLabels'),
            crosshairPlugin: chart.config.plugins.some((p) => p.id === 'gwCrosshair'),
            dailyLegendHidden: document.getElementById('weightDailyLegend').hidden,
            readout: document.getElementById('weightChartReadout').textContent,
            datasetLabel: chart.data.datasets[0]?.label,
          };
        }""")
        self.assertEqual("weekly", weekly["mode"])
        self.assertEqual("category", weekly["xType"])
        self.assertIs(False, weekly["yDisplay"])
        self.assertIs(False, weekly["xGrid"])
        self.assertIs(False, weekly["legend"])
        self.assertIs(False, weekly["tooltip"])
        self.assertTrue(weekly["directPlugin"])
        self.assertTrue(weekly["crosshairPlugin"])
        self.assertTrue(weekly["dailyLegendHidden"])
        self.assertEqual("주간 평균", weekly["datasetLabel"])
        self.assertIn("kg", weekly["readout"])
        self.assertEqual(["용량별", "주간", "일별 · 예상"], page.locator(".seg-btn[data-chart-mode]").all_text_contents())
        self.assertFalse(page.locator("#doseTab").is_visible(), "the dose tab stays hidden until the notes are open")
        self.assertEqual(["weekly"], page.evaluate(ACTIVE_TABS_JS))
        self.assertEqual(["weightRangeSlot", True], page.evaluate(RANGE_HOME_JS))

        page.click(".seg-btn[data-chart-mode='daily']")
        daily = page.evaluate(f"""() => {{
          const norm = {NORMALIZE_COLOR_JS};
          const chart = Chart.getChart(document.getElementById('weightChart'));
          const ds = Object.fromEntries(chart.data.datasets.map((d) => [d.label, norm(d.borderColor)]));
          const swatch = (cls) => norm(getComputedStyle(document.querySelector(cls)).borderTopColor);
          return {{
            mode: chart.canvas.dataset.chartMode,
            xType: chart.scales.x.type,
            legend: chart.options.plugins.legend.display,
            tooltip: chart.options.plugins.tooltip.enabled,
            target: chart.options.plugins.targetLine.value,
            plugin: chart.config.plugins.some((p) => p.id === 'targetLine'),
            dailyLegendHidden: document.getElementById('weightDailyLegend').hidden,
            ds,
            trendSwatch: swatch('.legend-swatch--trend'),
            forecastSwatch: swatch('.legend-swatch--forecast'),
            lineSwatches: [...document.querySelectorAll('.legend-swatch--trend, .legend-swatch--forecast, .legend-swatch--target')]
              .map((n) => getComputedStyle(n).backgroundColor),
            firstTick: chart.scales.x.ticks[0]?.label,
          }};
        }}""")
        self.assertEqual("daily", daily["mode"])
        self.assertEqual("linear", daily["xType"])
        self.assertIs(False, daily["legend"])
        self.assertIs(False, daily["tooltip"])
        self.assertEqual(TARGET_KG, daily["target"])
        self.assertTrue(daily["plugin"])
        self.assertFalse(daily["dailyLegendHidden"])
        self.assertEqual(daily["ds"]["추세"], daily["trendSwatch"])
        self.assertEqual(daily["ds"]["예상"], daily["forecastSwatch"])
        self.assertEqual(["rgba(0, 0, 0, 0)"] * 3, daily["lineSwatches"])
        self.assertRegex(daily["firstTick"], r"^\d{1,2}/\d{1,2}$")

    def test_body_composition_chart_breakdown_and_activity_guard(self) -> None:
        page = self.open_page("rich")
        facts = page.evaluate("""() => {
          const chart = Chart.getChart(document.getElementById('bodyCompChart'));
          return {
            drawn: Boolean(chart),
            tooltip: chart.options.plugins.tooltip.enabled,
            xGrid: chart.options.scales.x.grid.display,
            datasets: chart.data.datasets.map((d) => [d.label, d.yAxisID, d.data.length]),
            yMusclePos: chart.scales.yMuscle?.position,
            yFatPos: chart.scales.yFat?.position,
            estHidden: document.getElementById('bodyCompEstimatedBadge').hidden,
            title: document.getElementById('lossBreakdownTitle').textContent,
            verdict: document.getElementById('lossBreakdownVerdict').textContent,
            tone: document.getElementById('lossBreakdownVerdict').dataset.tone,
            guardHidden: document.getElementById('activityGuardBadge').hidden,
            calcOpen: document.getElementById('calcBasisDetails').open,
            bmi: document.getElementById('bmiValue').textContent,
            readout: document.getElementById('bodyCompReadout').textContent,
          };
        }""")
        self.assertTrue(facts["drawn"])
        self.assertIs(False, facts["tooltip"])
        self.assertIs(False, facts["xGrid"])
        self.assertEqual(["골격근량", "yMuscle"], facts["datasets"][0][:2])
        self.assertEqual(["체지방량", "yFat"], facts["datasets"][1][:2])
        self.assertEqual(("left", "right"), (facts["yMusclePos"], facts["yFatPos"]))
        self.assertFalse(facts["estHidden"], "interpolated body comp days show estimated badge")
        self.assertRegex(facts["title"], r"^빠진 \d+\.\d kg의 구성$")
        self.assertEqual("지방 위주로 잘 빠지고 있습니다.", facts["verdict"])
        self.assertEqual("good", facts["tone"])
        self.assertTrue(facts["guardHidden"])
        self.assertFalse(facts["calcOpen"])
        self.assertRegex(facts["bmi"], r"^\d+\.\d$")
        self.assertIn("골격근", facts["readout"])
        self.assertIn("체지방", facts["readout"])

        page.locator("#calcBasisDetails summary").click()
        self.assertTrue(page.evaluate("document.getElementById('calcBasisDetails').open"))

        # 근손실 비중 높음/연속 하락 -> Garmin 활동 방어 카드에 근손실 주의 배지 노출
        warn_page = self.open_page("muscle_loss")
        self.assertFalse(warn_page.locator("#activityGuardBadge").is_hidden())
        self.assertEqual("warn", warn_page.evaluate("document.getElementById('lossBreakdownVerdict').dataset.tone"))

        # 감량폭 < 0.5kg -> 중립 안내
        neutral_page = self.open_page("steady")
        self.assertEqual("neutral", neutral_page.evaluate("document.getElementById('lossBreakdownVerdict').dataset.tone"))
        self.assertIn("0.5 kg 이상", neutral_page.text_content("#lossBreakdownVerdict"))

    def test_breakdown_stays_readable_when_fat_falls_faster_than_weight(self) -> None:
        start = date(2030, 1, 1)
        rows = []
        for i in range(60):
            w = round(88.0 - 0.03 * i, 2)
            rows.append(_row(start + timedelta(days=i), w, body_fat_percent=round((27.0 - 0.06 * i) / w * 100, 2),
                             muscle_mass_kg=round(35.0 + 0.004 * i, 2)))
        self.summaries["fat_faster"] = with_sync(sync_garmin.build_summary(rows, {"targetWeightKg": TARGET_KG, "heightCm": HEIGHT_CM}), 2)
        page = self.open_page("fat_faster", width=390)
        items = page.locator("#lossBreakdownLegend .breakdown-item").all_inner_texts()
        self.assertEqual(3, len(items))
        self.assertRegex(items[0], r"−\d\.\d kg")
        self.assertRegex(items[1], r"\+0\.\d kg")
        spoken = page.locator("#lossBreakdownBar").get_attribute("aria-label")
        self.assertNotIn("%", "".join(items) + spoken)
        self.assertNotIn("-", "".join(items) + spoken)
        self.assertEqual("지방이 체중보다 더 줄었습니다(다른 성분이 늘었습니다).", page.locator("#lossBreakdownNote").inner_text())
        self.assertFalse(self.open_page("rich").locator("#lossBreakdownNote").is_visible())

    def test_forecast_chart_and_header_scenario_toggle(self) -> None:
        summary = self.summaries["years"]
        scenarios = summary["predictions"]["scenarios"]
        page = self.open_page("years")
        fc_end = "() => { const d = Chart.getChart(document.getElementById('forecastChart')).data.datasets.find(d => d.label === '예상 체중').data; return d[d.length - 1].y; }"
        fc_upper = "() => { const d = Chart.getChart(document.getElementById('forecastChart')).data.datasets.find(d => d.label === 'ciUpper').data; return d[d.length - 1].y; }"

        self.assertIs(False, page.evaluate("Chart.getChart(document.getElementById('forecastChart')).options.plugins.tooltip.enabled"))
        for key, card_id in (("base", "scenarioBase"), ("optimistic", "scenarioOpt"), ("conservative", "scenarioCon")):
            with self.subTest(scenario=key):
                page.click(f".scenario[data-scenario='{key}']")
                card = scenarios[key]["threeMonthWeightKg"]
                self.assertAlmostEqual(card, page.evaluate(fc_end), delta=0.01)
                self.assertAlmostEqual(scenarios[key]["series"][-1]["upper80"], page.evaluate(fc_upper), delta=0.01)
                self.assertEqual(f"{js_fixed(card)} kg", page.text_content(f"#{card_id}").strip())
                self.assertEqual(f"{js_fixed(card)} kg", page.text_content("#forecastThreeMonth").strip())
                self.assertTrue(page.evaluate(f"document.querySelector('.scenario[data-scenario=\"{key}\"]').getAttribute('aria-pressed') === 'true'"))
                self.assertTrue(page.evaluate(f"document.querySelector('.scenario-compare-item[data-compare=\"{key}\"]').classList.contains('is-active')"))
                self.assertTrue(page.text_content("#scenarioAssumption").strip())

        # 일별·예측 모드에서도 선택한 시나리오가 체중 차트 예측선에 반영된다.
        page.click(".seg-btn[data-chart-mode='daily']")
        page.click(".pill-btn[data-range='all']")
        w_end = "() => { const d = Chart.getChart(document.getElementById('weightChart')).data.datasets.find(d => d.label === '예상').data; return d[d.length - 1].y; }"
        w_upper = "() => { const d = Chart.getChart(document.getElementById('weightChart')).data.datasets.find(d => d.label === 'ciUpper').data; return d[d.length - 1].y; }"
        self.assertAlmostEqual(scenarios["conservative"]["threeMonthWeightKg"], page.evaluate(w_end), delta=0.01)
        page.click(".pill-btn[data-range='90']")
        self.assertAlmostEqual(scenarios["conservative"]["series"][6]["valueKg"], page.evaluate(w_end), delta=0.01)
        self.assertAlmostEqual(scenarios["conservative"]["series"][6]["upper80"], page.evaluate(w_upper), delta=0.01)

    def test_fixed_readout_bars_update_on_scrub(self) -> None:
        page = self.open_page("rich")
        scrub_js = """async (canvasId, readoutId, frac) => {
          const canvas = document.getElementById(canvasId);
          const readout = document.getElementById(readoutId);
          const chart = Chart.getChart(canvas);
          const before = readout.textContent;
          const rect = canvas.getBoundingClientRect();
          const area = chart.chartArea;
          const px = area.left + (area.right - area.left) * frac;
          const py = (area.top + area.bottom) / 2;
          canvas.dispatchEvent(new PointerEvent('pointerdown', { clientX: rect.left + px, clientY: rect.top + py, pointerType: 'mouse', buttons: 1, bubbles: true }));
          canvas.dispatchEvent(new PointerEvent('pointermove', { clientX: rect.left + px, clientY: rect.top + py, pointerType: 'mouse', buttons: 1, bubbles: true }));
          await new Promise((r) => requestAnimationFrame(r));
          const during = readout.textContent;
          const hasCrosshair = Number.isFinite(chart.$crosshairX);
          canvas.dispatchEvent(new PointerEvent('pointerleave', { bubbles: true }));
          await new Promise((r) => requestAnimationFrame(r));
          const after = readout.textContent;
          return { before, during, after, hasCrosshair, tooltipEnabled: chart.options.plugins.tooltip.enabled };
        }"""
        for cid, rid in (("weightChart", "weightChartReadout"), ("bodyCompChart", "bodyCompReadout"), ("forecastChart", "forecastChartReadout")):
            with self.subTest(chart=cid):
                res = page.evaluate(f"({scrub_js})('{cid}', '{rid}', 0.15)")
                self.assertIs(False, res["tooltipEnabled"])
                self.assertTrue(res["hasCrosshair"])
                self.assertNotEqual(res["before"], res["during"])
                self.assertEqual(res["before"], res["after"])

        # 일별·예측 모드에서도 스크럽 Readout이 동작한다.
        page.click(".seg-btn[data-chart-mode='daily']")
        daily_res = page.evaluate(f"({scrub_js})('weightChart', 'weightChartReadout', 0.15)")
        self.assertTrue(daily_res["hasCrosshair"])
        self.assertNotEqual(daily_res["before"], daily_res["during"])
        self.assertEqual(daily_res["before"], daily_res["after"])

    def test_no_horizontal_overflow(self) -> None:
        for fixture in ("steady", "busy", "rich"):
            for width in (320, 344, 360, 375, 390, 1440):
                with self.subTest(fixture=fixture, width=width):
                    page = self.open_page(fixture, width=width)
                    page.evaluate("""() => {
                      document.getElementById('modelDiagnosticsPanel').open = true;
                      document.getElementById('detailsPanel').open = true;
                      document.getElementById('calcBasisDetails').open = true;
                    }""")
                    overflow = page.evaluate("document.documentElement.scrollWidth - window.innerWidth")
                    self.assertLessEqual(overflow, 0)

    def test_insight_card_shows_milestone_and_stale_priority(self) -> None:
        rich = self.open_page("rich")
        self.assertFalse(rich.locator("#insightCard").is_hidden())
        self.assertEqual("5% 달성", rich.text_content("#insightTag").strip())
        self.assertIn("5% 감량", rich.text_content("#insightHeadline"))
        self.assertTrue(rich.text_content("#insightLines").strip())

        # stale 상태에서는 측정 공백 안내가 마일스톤보다 우선하며 중복되지 않는다.
        lines = self.summaries["stale"]["insight"]["lines"]
        self.assertGreaterEqual(len(lines), 2)
        stale = self.open_page("stale")
        self.assertEqual("측정 공백", stale.text_content("#insightTag").strip())
        self.assertEqual(lines[0], stale.text_content("#insightHeadline"))
        self.assertNotIn(lines[0], stale.text_content("#insightLines"))

    def test_stale_measurement_is_marked(self) -> None:
        page = self.open_page("stale")
        dot = page.evaluate(f"""() => ({NORMALIZE_COLOR_JS})(getComputedStyle(document.querySelector('#lastSync .sync-dot')).backgroundColor)""")
        expected = page.evaluate(f"({NORMALIZE_COLOR_JS})('#D97706')")
        self.assertEqual(expected, dot)
        self.assertIn("마지막 측정 5일 전", page.locator("#lastSync .sync-text").text_content())
        self.assertEqual("5일 전", page.locator("#lastEntry").text_content())

    def sync_pill(self, page) -> dict:
        return page.evaluate(f"""() => ({{
          text: document.querySelector('#lastSync .sync-text').textContent,
          dot: ({NORMALIZE_COLOR_JS})(getComputedStyle(document.querySelector('#lastSync .sync-dot')).backgroundColor),
          title: document.getElementById('lastSync').getAttribute('title'),
          guardrail: ({NORMALIZE_COLOR_JS})('#D97706'),
        }})""")

    def test_sync_time_follows_last_successful_collection(self) -> None:
        fresh = self.sync_pill(self.open_page("steady"))
        self.assertNotIn("동기화 안 됨", fresh["text"])
        self.assertNotEqual(fresh["guardrail"], fresh["dot"])
        self.assertIsNone(fresh["title"])

        late = self.sync_pill(self.open_page("late"))
        self.assertIn("30시간째 동기화 안 됨", late["text"])
        self.assertEqual(late["guardrail"], late["dot"])
        self.assertIn("마지막 동기화 뒤 30시간", late["title"])

    def test_partial_collection_is_marked(self) -> None:
        pill = self.sync_pill(self.open_page("partial"))
        self.assertEqual(pill["guardrail"], pill["dot"])
        self.assertIn("get_body_composition", pill["title"])
        self.assertNotIn("동기화 안 됨", pill["text"])
        self.assertIn("일부 실패(체성분)", pill["text"])
        self.assertNotIn("get_body_composition", pill["text"])
        self.assertNotIn("일부 실패", self.sync_pill(self.open_page("steady"))["text"])

    def test_model_audit_is_one_table_with_shared_samples(self) -> None:
        summary = self.summaries["long"]
        diag = summary["modelDiagnostics"]
        for width in (1440, 375):
            with self.subTest(width=width):
                page = self.open_page("long", width=width)
                self.assertFalse(page.evaluate("document.getElementById('modelDiagnosticsPanel').open"))
                page.evaluate("document.getElementById('modelDiagnosticsPanel').open = true")
                table = page.evaluate("""() => {
                  const t = document.querySelector('#modelAudit table');
                  return { head: [...t.tHead.rows[0].cells].map(c => c.textContent),
                           rows: [...t.tBodies[0].rows].map(r => [...r.cells].map(c => c.textContent)),
                           text: document.getElementById('modelAudit').textContent,
                           overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
                }""")
                self.assertEqual(["계산법", *(f"{h}일{diag['backtestSampleCounts'][f'{h}d']}번" for h in (7, 14, 28, 84))], table["head"])
                labels = [row[0] for row in table["rows"]]
                self.assertEqual("적용 중", labels[0])
                self.assertEqual("이전 계산법", labels[1])
                self.assertEqual(["칼만 필터", "변화 없음 가정"], labels[-2:])
                current = [f"{diag['backtest'][h]['maeKg']:.2f}" for h in ("7d", "14d", "28d", "84d")]
                self.assertEqual(current, table["rows"][0][1:])
                flat = [f"{diag['modelAudit']['ewma_flat'][h]['maeKg']:.2f}" for h in ("7d", "14d", "28d", "84d")]
                self.assertEqual(flat, table["rows"][-1][1:])
                self.assertNotIn("우세", table["text"])
                self.assertIn("지금 계산법으로 예상합니다", table["text"])
                self.assertLessEqual(table["overflow"], 0)

    def test_short_history_shows_dashes_not_numbers(self) -> None:
        page = self.open_page("steady")
        page.evaluate("document.getElementById('modelDiagnosticsPanel').open = true")
        cells = page.evaluate("() => [...document.querySelectorAll('#modelAudit tbody tr:first-child td')].map(c => c.textContent)")
        self.assertEqual("–", cells[-1])

    def test_shortcuts_and_period_filter(self) -> None:
        page = self.open_page("steady")
        active = "document.querySelector('.pill-btn[data-range].is-active').dataset.range"
        self.assertEqual("90", page.evaluate(active))
        page.keyboard.press("Control+1")
        self.assertEqual("90", page.evaluate(active))
        for key, expected in (("1", "30"), ("2", "90"), ("3", "180"), ("4", "all")):
            page.keyboard.press(key)
            self.assertEqual(expected, page.evaluate(active))
        before = page.server["requests"]
        page.keyboard.press("r")
        page.wait_for_function("!document.querySelector('.app').dataset.busy", timeout=10000)
        self.assertEqual(before + 1, page.server["requests"])

    def test_time_axis_is_proportional(self) -> None:
        """일별·예측 모드에서 과거와 미래의 하루당 픽셀 수가 같다."""
        page = self.open_page("long")
        page.click(".seg-btn[data-chart-mode='daily']")
        facts = page.evaluate("""() => {
          const chart = Chart.getChart(document.getElementById('weightChart'));
          const x = chart.scales.x;
          const pred = chart.data.datasets.find(d => d.label === '예상').data;
          const daily = chart.data.datasets.find(d => d.label === '측정').data;
          const perDay = (a, b) => (x.getPixelForValue(b.x) - x.getPixelForValue(a.x)) / (b.x - a.x);
          return { type: x.type, past: perDay(daily[0], daily[daily.length - 1]), future: perDay(pred[0], pred[pred.length - 1]),
                   predStep: pred[1].x - pred[0].x, span: x.max - x.min };
        }""")
        self.assertEqual("linear", facts["type"])
        self.assertAlmostEqual(facts["past"], facts["future"], places=6)
        self.assertEqual(7, facts["predStep"])
        self.assertEqual(90 + 42, facts["span"])  # 기본 90일 보기 + 예측 6주(42일)

    def test_eta_statuses_are_labelled(self) -> None:
        page = self.open_page("steady")

        def show(**goal) -> tuple[str, str]:
            payload = json.loads(json.dumps(self.summaries["steady"]))
            payload["goal"].update({"etaDays": None, "etaDate": None, "etaRangeDays": None, **goal})
            payload["rolling"]["lossRateDetail"].update({"longRangeApplied": False, "blended": 0.2})
            payload["modelDiagnostics"]["longRange"] = {"horizon": "84d", "status": "ok"}
            payload["marker"] = json.dumps(goal, sort_keys=True)
            page.server["payload"] = payload
            before = page.server["requests"]
            page.click("#reloadBtn")
            page.wait_for_function("() => !document.querySelector('.app').dataset.busy", timeout=10000)
            self.assertEqual(before + 1, page.server["requests"])
            return page.text_content("#etaValue"), page.text_content("#etaSub")

        self.assertEqual(("2년 이후", ""), show(etaStatus="beyond"))
        self.assertEqual(("감량 추세 아님", ""), show(etaStatus="no_loss"))
        self.assertEqual(("계산 불가", ""), show(etaStatus="unknown"))
        self.assertEqual(("도달", ""), show(etaStatus="reached", etaDays=0))
        self.assertEqual(("5주 2일", "4/7"), show(etaStatus="date", etaDays=37, etaDate="2030-04-07"))
        self.assertEqual(("5주", "4/5 · 약 4~7주 범위"),
                         show(etaStatus="date", etaDays=35, etaDate="2030-04-05", etaRangeDays={"min": 28, "max": 49, "maxBeyond": False}))
        self.assertEqual(("5주", "4/5 · 약 5주~2년 이후 범위"),
                         show(etaStatus="date", etaDays=35, etaDate="2030-04-05", etaRangeDays={"min": 35, "max": None, "maxBeyond": True}))

    def test_page_works_without_the_chart_cdn(self) -> None:
        import time
        started = time.monotonic()
        page = self.open_page("steady", block_cdn=True)
        elapsed = time.monotonic() - started
        self.assertLess(elapsed, 12)
        page.wait_for_function("document.querySelector('.app').dataset.chart === 'unavailable'", timeout=10000)
        facts = page.evaluate("""() => ({
          opacity: getComputedStyle(document.querySelector('.app')).opacity,
          notice: document.getElementById('chartNotice').hidden ? null : document.getElementById('chartNotice').textContent,
          weight: document.getElementById('currentWeight').textContent,
          reloadDisabled: document.getElementById('reloadBtn').disabled,
        })""")
        self.assertEqual("1", facts["opacity"])
        self.assertIn("차트를 불러오지 못했습니다", facts["notice"])
        self.assertNotEqual("–", facts["weight"])
        self.assertIs(False, facts["reloadDisabled"])

    def test_reload_keeps_the_page_visible(self) -> None:
        page = self.open_page("steady")
        page.evaluate("""() => { window.__states = []; new MutationObserver(() => window.__states.push(
            getComputedStyle(document.querySelector('.app')).opacity + '/' + document.querySelector('.app').dataset.state))
          .observe(document.querySelector('.app'), { attributes: true }); }""")
        page.click("#reloadBtn")
        page.wait_for_function("!document.querySelector('.app').dataset.busy && window.__states.length > 0")
        states = page.evaluate("window.__states")
        self.assertTrue(all(not s.endswith("/loading") for s in states), states)

    def test_long_range_marker_sits_next_to_the_eta(self) -> None:
        marked = self.open_page("longworse")
        self.assertEqual("2031/7/5 · 장기 참고용", marked.text_content("#etaSub"))
        marked.evaluate("document.getElementById('detailsPanel').open = true")
        self.assertIn("84일 예상 오차", marked.text_content("#detailMae"))
        plain = self.open_page("long")
        self.assertNotIn("장기 참고용", plain.text_content("#etaSub"))

    def test_l3_details_and_filled_bars(self) -> None:
        page = self.open_page("long")
        facts = page.evaluate("""() => {
          const closed = ['modelDiagnosticsPanel', 'detailsPanel', 'privateLog'].map((id) => document.getElementById(id).open);
          document.getElementById('detailsPanel').open = true;
          const fill = document.querySelector('.quality-bar-fill--accent');
          const track = fill.parentElement;
          return {
            closed,
            fillWidth: fill.getBoundingClientRect().width,
            trackWidth: track.clientWidth,
            fatDelta: document.getElementById('bodyFatDelta').textContent,
            stepsUnit: document.querySelector('#stepsAvg').parentElement.querySelector('.metric-unit').textContent,
          };
        }""")
        self.assertEqual([False, False, False], facts["closed"])
        pct = self.summaries["long"]["modelDiagnostics"]["dataQuality"]["recentCoveragePct"]
        self.assertAlmostEqual(pct / 100, facts["fillWidth"] / facts["trackWidth"], delta=0.02)
        self.assertEqual("천 보", facts["stepsUnit"])
        self.assertNotIn("30d", facts["fatDelta"])

    def test_coverage_dots_match_the_count(self) -> None:
        summary = self.summaries["stale"]
        coverage = summary["coverage"]
        self.assertEqual(30, coverage["last30Total"])
        page = self.open_page("stale")
        page.evaluate("document.getElementById('modelDiagnosticsPanel').open = true")
        facts = page.evaluate("""() => ({
          dots: document.querySelectorAll('#summaryDots .dot-cell').length,
          filled: document.querySelectorAll('#summaryDots .dot-cell.has, #summaryDots .dot-cell.has-today').length,
          text: document.getElementById('summaryCoverageText').textContent,
          strip: document.getElementById('modelValidate').textContent,
          first: document.querySelector('#summaryDots .dot-cell').title,
        })""")
        self.assertEqual((30, coverage["last30Measured"]), (facts["dots"], facts["filled"]))
        self.assertEqual(f"{coverage['last30Measured']}/30일", facts["text"])
        self.assertIn(f"측정 {coverage['last30Pct']:.0f}%", facts["strip"])
        self.assertTrue(facts["first"].startswith(coverage["windowStart"]))

    def test_weekly_change_near_zero_has_no_sign(self) -> None:
        page = self.open_page("zero")
        self.assertEqual("±0.00 kg", page.text_content("#heroWeeklyChange"))
        self.assertEqual(["−0.11", "+0.03", "±0.00", "±0.00", "–"],
                         page.evaluate("() => [0.11, -0.03, 0.004, -0.004, null].map((v) => window.GWAppHelpers.fmtWeekly(v))"))

    def test_empty_summary_says_there_are_no_records(self) -> None:
        page = self.open_page("empty")
        facts = page.evaluate("""() => ({
          badge: document.getElementById('statusBadge').textContent,
          reason: document.getElementById('statusReason').textContent,
          guard: document.getElementById('predictionGuardTitle').textContent,
          guardVisible: !document.getElementById('predictionGuard').hidden,
          notice: document.getElementById('chartNotice').hidden ? null : document.getElementById('chartNotice').textContent,
          chart: !!(window.Chart && Chart.getChart(document.getElementById('weightChart'))),
        })""")
        self.assertEqual(("기록 없음", "체중 기록이 아직 없습니다", "기록 없음", True),
                         (facts["badge"], facts["reason"], facts["guard"], facts["guardVisible"]))
        self.assertEqual("표시할 체중 기록이 아직 없습니다.", facts["notice"])
        self.assertFalse(facts["chart"])

    def test_goal_already_reached(self) -> None:
        summary = self.summaries["reached"]
        self.assertLess(summary["goal"]["remainingKg"], 0)
        page = self.open_page("reached")
        self.assertEqual(("도달", "100% 달성", "도달"),
                         (page.text_content("#toTarget"), page.text_content("#goalProgressBig"), page.text_content("#etaValue")))
        self.assertIsNotNone(summary["goal"]["etaDate"], "the summary still carries a date")
        self.assertTrue(page.locator("#etaSubRow").is_hidden(), "no expected date once the goal is reached")

    def test_first_load_failure_names_the_cause(self) -> None:
        page = self.open_page("steady", summary_status=503, expect_state="error")
        facts = page.evaluate("""() => ({
          badge: document.getElementById('statusBadge').textContent,
          reason: document.getElementById('statusReason').textContent,
          foot: document.getElementById('statusLine').textContent,
          pill: document.querySelector('#lastSync .sync-text').textContent,
        })""")
        self.assertEqual("불러오지 못함", facts["badge"])
        self.assertEqual("서버 응답 503 · 다시 불러오기를 눌러 주세요", facts["reason"])
        self.assertEqual("기록을 불러오지 못했습니다(서버 응답 503).", facts["foot"])
        self.assertEqual("불러오기 실패", facts["pill"])

        page.server["status"] = 200
        page.evaluate("window.dispatchEvent(new Event('online'))")
        page.wait_for_function("document.querySelector('.app').dataset.state === 'ready'", timeout=20000)
        self.assertEqual("유지", page.text_content("#statusBadge").strip())

    def test_failed_reload_keeps_the_content(self) -> None:
        page = self.open_page("steady")
        weight = page.text_content("#currentWeight")
        page.server["status"] = 500
        page.click("#reloadBtn")
        page.wait_for_function("document.querySelector('#lastSync .sync-text').textContent.includes('새로고침 실패')", timeout=10000)
        self.assertEqual("새로고침 실패(서버 응답 500) · 이전 기록 표시 중", page.text_content("#lastSync .sync-text"))
        self.assertEqual(("ready", weight), (page.evaluate("document.querySelector('.app').dataset.state"), page.text_content("#currentWeight")))

    def test_measurement_age_uses_the_real_date(self) -> None:
        summary = self.summaries["steady"]
        self.assertEqual(("2030-02-28", 1), (summary["coverage"]["lastMeasurementAt"], summary["coverage"]["daysSinceLastMeasurement"]))
        on_time = self.open_page("steady", fixed_time="2030-03-01T09:00:00+09:00")
        self.assertEqual("1일 전", on_time.text_content("#lastEntry"))
        late = self.open_page("steady", fixed_time="2030-03-06T09:00:00+09:00")
        self.assertEqual("6일 전", late.text_content("#lastEntry"))
        self.assertIn("마지막 측정 6일 전", late.text_content("#lastSync .sync-text"))

    def test_page_left_open_refreshes_when_it_is_shown_again(self) -> None:
        page = self.open_page("steady", fixed_time="2030-03-01T09:00:00+09:00")
        self.assertEqual(1, page.server["requests"])
        page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        page.wait_for_timeout(300)
        self.assertEqual(1, page.server["requests"], "a fresh page does not reload")
        page.clock.set_fixed_time("2030-03-01T09:11:00+09:00")
        page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        page.wait_for_function("!document.querySelector('.app').dataset.busy", timeout=10000)
        self.assertEqual(2, page.server["requests"])

    # --- 이상 측정, 신뢰 띠, 축 눈금 -------------------------------------------------------

    def test_stray_measurement_is_marked_on_the_chart(self) -> None:
        summary = self.summaries["stray"]
        stray_date = summary["series"]["daily"][STRAY_DAY]["date"]
        self.assertEqual([stray_date], summary["modelDiagnostics"]["dataQuality"]["limitedDates"])
        self.assertAlmostEqual(84.0, summary["current"]["weightEwmaKg"], delta=0.15)

        page = self.open_page("stray")
        page.click(".seg-btn[data-chart-mode='daily']")
        page.evaluate("document.getElementById('detailsPanel').open = true")
        facts = page.evaluate(f"""async () => {{
          const norm = {NORMALIZE_COLOR_JS};
          const chart = Chart.getChart(document.getElementById('weightChart'));
          const index = chart.data.datasets.findIndex((d) => d.label === '측정');
          const points = chart.data.datasets[index].data;
          const elements = chart.getDatasetMeta(index).data;
          const marked = points.map((p, i) => (p.limited ? i : -1)).filter((i) => i >= 0);
          const style = (i) => {{ const o = elements[i].options; return [norm(o.backgroundColor), norm(o.borderColor), o.radius]; }};
          // 이상치 날짜로 포인터 이동 -> 상단 Readout에 '크게 벗어난 날' 표기 확인
          const rect = chart.canvas.getBoundingClientRect();
          const px = chart.scales.x.getPixelForValue(points[marked[0]].x);
          const py = (chart.chartArea.top + chart.chartArea.bottom) / 2;
          chart.canvas.dispatchEvent(new PointerEvent('pointerdown', {{ clientX: rect.left + px, clientY: rect.top + py, pointerType: 'mouse', buttons: 1, bubbles: true }}));
          await new Promise((r) => requestAnimationFrame(r));
          const readout = document.getElementById('weightChartReadout').textContent;
          return {{
            marked: marked.map((i) => window.GWAppHelpers.dayIso(points[i].x)),
            markedStyle: style(marked[0]), plainStyle: style(0),
            white: norm('#FFFFFF'), guardrail: norm('#D97706'),
            legend: [...document.querySelectorAll('[data-legend="limited"]')].map((n) => n.hidden),
            readout,
            help: document.querySelector('#detailQuality .detail-note').textContent,
            count: document.querySelector('#detailQuality .quality-val').textContent,
          }};
        }}""")
        self.assertEqual([stray_date], facts["marked"])
        self.assertEqual([facts["white"], facts["guardrail"], 3.5], facts["markedStyle"])
        self.assertNotEqual(facts["markedStyle"], facts["plainStyle"])
        self.assertEqual([False], facts["legend"])
        self.assertIn("크게 벗어난 날", facts["readout"])
        self.assertIn("0.8 kg 넘게 차이 난 날", facts["help"])
        self.assertEqual("적음 1", facts["count"])

        clean = self.open_page("steady")
        clean.click(".seg-btn[data-chart-mode='daily']")
        self.assertEqual([True], clean.evaluate("[...document.querySelectorAll('[data-legend=limited]')].map((n) => n.hidden)"))

    def test_stray_measurement_help_opens_by_keyboard_and_follows_the_legend(self) -> None:
        seen = """() => { const help = document.getElementById('limitedHelp');
          return [document.querySelector('[data-legend="limited"]').checkVisibility(), help.checkVisibility(), help.open]; }"""
        page = self.open_page("stray", width=390)
        self.assertEqual([False, False, False], page.evaluate(seen), "주간 탭에는 범례도 설명도 없다")
        page.click(".seg-btn[data-chart-mode='daily']")
        self.assertEqual([True, True, False], page.evaluate(seen))
        summary = page.locator("#limitedHelp summary")
        summary.focus()
        page.keyboard.press("Enter")
        self.assertEqual([True, True, True], page.evaluate(seen))
        text = page.locator("#limitedHelp .calc-basis-body").inner_text()
        for part in ("0.8 kg 넘게 차이 난 날", "0.8 kg 차이까지만 계산", "세 번 이상 이어지면", "표시하지 않고"):
            self.assertIn(part, text)
        page.keyboard.press("Space")
        self.assertEqual([True, True, False], page.evaluate(seen))
        page.keyboard.press("Enter")
        page.click(".seg-btn[data-chart-mode='weekly']")
        self.assertEqual([False, False], page.evaluate(seen)[:2])

        # 표시된 날이 없는 자료에는 범례도 설명도 없다.
        clean = self.open_page("steady")
        clean.click(".seg-btn[data-chart-mode='daily']")
        self.assertEqual([False, False, False], clean.evaluate(seen))

    def test_locking_closes_the_stray_measurement_help(self) -> None:
        case = {"summary": with_sync(stray_summary(), 2), "today": "2030-03-01",
                "notes": [{"id": 1, "date": "2030-02-01", "title": "기록", "content": "산책"}]}
        page = self.open_vault_page(case)
        self.wait_for_chart(page, "weekly")
        page.click(".seg-btn[data-chart-mode='daily']")
        page.click("#limitedHelp summary")
        self.assertTrue(page.evaluate("document.getElementById('limitedHelp').open"))
        self.lock(page)
        self.assertEqual([True, False], page.evaluate("(() => { const h = document.getElementById('limitedHelp'); return [h.hidden, h.open]; })()"))

    def test_new_words_fit_a_phone_and_old_summary_texts_still_show(self) -> None:
        """속도 값은 한 줄이다. 다음 수집 전에는 요약의 문장이 예전 것이지만 그대로 보인다."""
        page = self.open_page("rich", width=390)
        for width in (320, 390):
            page.set_viewport_size({"width": width, "height": 844})
            pace = page.evaluate("""() => { const el = document.getElementById('forecastPace'); const range = document.createRange();
              range.selectNodeContents(el); return [el.textContent, new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size]; }""")
            self.assertRegex(pace[0], r"^−\d\.\d\d%$")
            self.assertEqual(1, pace[1])
            # 목표까지 칸의 작은 글씨도 한 줄이고, 어떤 글도 카드 밖으로 나가지 않는다.
            self.assertEqual([1, 1, 1], page.evaluate("""() => ['중간까지 11.5', '중간 목표 달성', '다음 목표 검토'].map((text) => {
              const el = document.getElementById('toTargetSub'); const range = document.createRange(); el.textContent = text; range.selectNodeContents(el);
              return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size; })"""))
            self.assertLessEqual(page.evaluate("""() => { const card = document.querySelector('.forecast-card').getBoundingClientRect();
              const range = document.createRange(); range.selectNodeContents(document.querySelector('.forecast-metrics'));
              return range.getBoundingClientRect().right - card.right; }"""), 0)
            self.assertEqual(0, page.evaluate("""() => { document.getElementById('modelDiagnosticsPanel').open = true;
              const body = document.querySelector('#modelDiagnosticsPanel .accordion-body'); return body.scrollWidth - body.clientWidth; }"""))
        old = "최근 가중 감량률 유지 (주 0.44% · 감쇠 γ=0.97)"
        summary = json.loads(json.dumps(self.summaries["rich"]))
        for scenario in summary["predictions"]["scenarios"].values():
            scenario.update({"assumptionText": old, "description": old})
        self.summaries["oldtexts"] = summary
        self.assertEqual(old, self.open_page("oldtexts").text_content("#scenarioAssumption"))

    def test_band_has_no_step_between_neighbouring_weeks(self) -> None:
        page = self.open_page("years")
        page.click(".seg-btn[data-chart-mode='daily']")
        page.click(".pill-btn[data-range='all']")
        half = page.evaluate("""() => {
          const chart = Chart.getChart(document.getElementById('weightChart'));
          const pick = (label) => chart.data.datasets.find((d) => d.label === label).data;
          const upper = pick('ciUpper'), line = pick('예상');
          return upper.map((p, i) => p.y - line[i].y);
        }""")
        self.assertEqual(13, len(half))
        self.assertAlmostEqual(0.0, half[0], places=6)
        for earlier, later in zip(half[1:], half[2:]):
            self.assertGreaterEqual(later + 1e-9, earlier)
            self.assertLessEqual(later, earlier * 1.5 + 0.01)

    CHART_FACTS_JS = """() => {
      const chart = Chart.getChart(document.getElementById('weightChart'));
      const x = chart.scales.x;
      const pick = (label) => (chart.data.datasets.find((d) => d.label === label)?.data || []).map((p) => p.x);
      const past = pick('추세');
      return {
        min: x.min, max: x.max, width: x.width,
        forecast: pick('예상'), band: pick('ciUpper'),
        firstPast: Math.min(...past), lastPast: Math.max(...past),
        ticks: x.ticks.map((t) => ({ day: window.GWAppHelpers.dayIso(t.value), label: t.label })),
        legend: [...document.querySelectorAll('[data-legend=forecast]')].map((n) => n.textContent),
      };
    }"""

    def test_forecast_takes_at_most_a_third_of_the_chart(self) -> None:
        page = self.open_page("years")
        page.click(".seg-btn[data-chart-mode='daily']")
        for view, weeks in (("30", 2), ("90", 6), ("180", 12), ("all", 12)):
            with self.subTest(view=view):
                page.click(f".pill-btn[data-range='{view}']")
                facts = page.evaluate(self.CHART_FACTS_JS)
                self.assertEqual(weeks + 1, len(facts["forecast"]))
                self.assertEqual(weeks + 1, len(facts["band"]))
                self.assertEqual(facts["lastPast"] + 7 * weeks, facts["max"])
                share = (facts["max"] - facts["lastPast"]) / (facts["max"] - facts["min"])
                self.assertLessEqual(share, 1 / 3 + 1e-9)
                self.assertEqual([f"예상 · {weeks}주"], facts["legend"])

    def test_ticks_sit_on_calendar_boundaries_and_carry_the_year(self) -> None:
        for width in (1440, 390):
            page = self.open_page("years", width=width)
            page.click(".seg-btn[data-chart-mode='daily']")
            for view in ("30", "90", "all"):
                with self.subTest(width=width, view=view):
                    page.click(f".pill-btn[data-range='{view}']")
                    facts = page.evaluate(self.CHART_FACTS_JS)
                    days = [date.fromisoformat(tick["day"]) for tick in facts["ticks"]]
                    labels = [tick["label"] for tick in facts["ticks"]]
                    self.assertGreaterEqual(len(days), 2)
                    self.assertLessEqual(len(days), max(2, facts["width"] // 56))
                    self.assertTrue(all(day.weekday() == 0 for day in days) or all(day.day == 1 for day in days), days)
                    if view == "all":
                        expected = [(days[0].isoformat(), str(days[0].year))]
                        expected += [(day.isoformat(), str(day.year)) for earlier, day in zip(days, days[1:]) if day.year != earlier.year]
                        self.assertEqual(expected, [(day.isoformat(), label[1]) for day, label in zip(days, labels) if isinstance(label, list)])
                        self.assertGreaterEqual(len(expected), 2)
                        self.assertEqual("2031", expected[-1][1])
                    else:
                        self.assertTrue(all(isinstance(label, str) for label in labels), labels)
                        self.assertTrue(all(label == f"{day.month}/{day.day}" for day, label in zip(days, labels)))

    def test_eta_date_carries_the_year_when_it_is_not_this_year(self) -> None:
        steady = self.summaries["steady"]
        self.assertEqual("2030-03-01", steady["series"]["daily"][-1]["date"])
        this_year = self.open_page("steady")
        this_year.server["payload"] = patched(steady, eta=(120, "2030-06-29"), long_range="ok", blended=0.2)
        this_year.click("#reloadBtn")
        this_year.wait_for_function("document.getElementById('etaSub').textContent.includes('6/29')", timeout=10000)
        self.assertEqual("6/29", this_year.text_content("#etaSub"))
        this_year.server["payload"] = patched(steady, eta=(460, "2031-06-04"), long_range="ok", blended=0.2)
        this_year.click("#reloadBtn")
        this_year.wait_for_function("document.getElementById('etaSub').textContent.includes('6/4')", timeout=10000)
        self.assertEqual("2031/6/4", this_year.text_content("#etaSub"))

    def test_numbers_show_before_the_chart_library_arrives(self) -> None:
        held: list = []
        page = self.open_page("steady", intercept=[("https://cdn.jsdelivr.net/npm/**", lambda route: held.append(route))],
                              wait_until="domcontentloaded", expect_chart=False)
        waiting = page.evaluate("""() => ({
          state: document.querySelector('.app').dataset.state,
          chart: document.querySelector('.app').dataset.chart,
          busy: document.querySelector('.app').dataset.busy || null,
          notice: document.getElementById('chartNotice').hidden ? null : document.getElementById('chartNotice').textContent,
          weight: document.getElementById('currentWeight').textContent,
          reloadDisabled: document.getElementById('reloadBtn').disabled,
          library: typeof window.Chart,
        })""")
        self.assertEqual(1, len(held), "the chart library request is still pending")
        self.assertEqual(("ready", "loading", None, "차트를 불러오는 중입니다.", False, "undefined"),
                         (waiting["state"], waiting["chart"], waiting["busy"], waiting["notice"], waiting["reloadDisabled"], waiting["library"]))
        self.assertNotEqual("–", waiting["weight"])

        held[0].continue_()
        page.wait_for_function("document.querySelector('.app').dataset.chart === 'drawn'", timeout=20000)
        self.assertTrue(page.evaluate("!!Chart.getChart(document.getElementById('weightChart')) && document.getElementById('chartNotice').hidden"))

    def test_slow_font_css_does_not_hold_the_page(self) -> None:
        held: list = []

        def hold_stylesheets(route) -> None:
            if route.request.resource_type == "stylesheet":
                held.append(route)
            else:
                route.continue_()

        page = self.open_page("steady", wait_until="domcontentloaded",
                              intercept=[("https://cdn.jsdelivr.net/gh/**", hold_stylesheets)])
        self.assertEqual(1, len(held))
        self.assertNotEqual("–", page.text_content("#currentWeight"))
        media = "[...document.querySelectorAll('link[rel=stylesheet][href^=http]')].map((link) => link.media)"
        self.assertEqual(["print"], page.evaluate(media))
        for route in held:
            route.continue_()
        page.wait_for_function(f"{media}.every((value) => value === 'all')", timeout=20000)

    def test_chart_library_is_fetched_again_after_a_failure(self) -> None:
        cdn = {"blocked": True, "requests": 0}

        def chart_library(route) -> None:
            cdn["requests"] += 1
            if cdn["blocked"]:
                route.abort()
            else:
                route.continue_()

        unavailable = "document.querySelector('.app').dataset.chart === 'unavailable'"
        page = self.open_page("steady", intercept=[("https://cdn.jsdelivr.net/npm/**", chart_library)], expect_chart=False)
        page.wait_for_function(unavailable, timeout=10000)
        self.assertIn("차트를 불러오지 못했습니다", page.text_content("#chartNotice"))
        first = cdn["requests"]
        self.assertGreaterEqual(first, 1)

        with page.expect_request("**/chart.umd.js"):
            page.click("#reloadBtn")
        page.wait_for_function(unavailable, timeout=10000)
        self.assertEqual(first + 1, cdn["requests"])
        self.assertIs(False, page.evaluate("document.getElementById('reloadBtn').disabled"))

        cdn["blocked"] = False
        summary_requests = page.server["requests"]
        page.evaluate("window.dispatchEvent(new Event('online'))")
        page.wait_for_function("document.querySelector('.app').dataset.chart === 'drawn'", timeout=20000)
        self.assertTrue(page.evaluate("!!Chart.getChart(document.getElementById('weightChart')) && document.getElementById('chartNotice').hidden"))
        self.assertEqual(first + 2, cdn["requests"])
        self.assertEqual(summary_requests, page.server["requests"])
        self.assertEqual(1, page.evaluate("document.querySelectorAll('#chartLib').length"))

    # --- 접근성 & 모션 --------------------------------------------------------------------

    def test_contrast_and_focus_ring_in_browser(self) -> None:
        page = self.open_page("warming")
        facts = page.evaluate(f"""() => {{
          const norm = {NORMALIZE_COLOR_JS};
          const root = getComputedStyle(document.documentElement);
          const token = (name) => norm(root.getPropertyValue(name).trim());
          return {{
            primary: token('--primary'),
            guardBg: token('--guardrail-tint'),
            guardText: token('--guardrail-text'),
            white: norm('#FFFFFF'),
            pillBg: norm(getComputedStyle(document.querySelector('.pill-btn[data-range].is-active')).backgroundColor),
            pillText: norm(getComputedStyle(document.querySelector('.pill-btn[data-range].is-active')).color),
            guardTitleBg: norm(getComputedStyle(document.getElementById('predictionGuardTitle')).backgroundColor),
            guardTitleText: norm(getComputedStyle(document.getElementById('predictionGuardTitle')).color),
          }};
        }}""")
        self.assertEqual((facts["primary"], facts["white"]), (facts["pillBg"], facts["pillText"]))
        self.assertEqual((facts["guardBg"], facts["guardText"]), (facts["guardTitleBg"], facts["guardTitleText"]))

        page.keyboard.press("Tab")
        page.wait_for_timeout(200)
        ring = page.evaluate(f"""() => {{
          const norm = {NORMALIZE_COLOR_JS};
          const style = getComputedStyle(document.activeElement);
          return [document.activeElement.tagName, norm(style.outlineColor), style.outlineWidth, style.outlineStyle];
        }}""")
        self.assertEqual(["BUTTON", facts["primary"], "2px", "solid"], ring)

    def test_headings_and_reload_button_touch_target(self) -> None:
        page = self.open_page("steady", width=375)
        headings = page.evaluate("""() => [...document.querySelectorAll('.dashboard-shell h1, .dashboard-shell h2')]
          .filter((h) => !h.closest('[hidden]'))
          .map((h) => h.tagName)""")
        self.assertEqual("H1", headings[0])
        self.assertEqual(["H2"] * (len(headings) - 1), headings[1:])
        self.assertGreaterEqual(len(headings), 5)
        box = page.evaluate("(() => { const r = document.getElementById('reloadBtn').getBoundingClientRect(); return [r.width, r.height]; })()")
        self.assertGreaterEqual(box[0], 44)
        self.assertGreaterEqual(box[1], 44)

    def test_chart_describes_itself_and_respects_reduced_motion(self) -> None:
        page = self.open_page("rich")
        label = "document.getElementById('weightChart').getAttribute('aria-label')"
        self.assertRegex(page.evaluate(label), r"^주간 평균 체중 추이, 최근 3개월, 최근 주 평균 \d+\.\d kg$")
        page.click(".pill-btn[data-range='all']")
        self.assertIn("전체 기간", page.evaluate(label))
        page.click(".seg-btn[data-chart-mode='daily']")
        self.assertIn("일별 체중 추이와 예상 차트", page.evaluate(label))

        still = self.open_page("rich", reduced_motion="reduce")
        anims = still.evaluate("""() => ['weightChart', 'bodyCompChart', 'forecastChart']
          .map((id) => Chart.getChart(document.getElementById(id)).options.animation)""")
        self.assertEqual([False, False, False], anims)

    def test_eta_without_a_date_says_which_trend_it_follows(self) -> None:
        applied = json.loads(json.dumps(self.summaries["steady"]))
        applied["goal"].update({"etaStatus": "no_loss", "etaDays": None, "etaDate": None, "etaRangeDays": None})
        applied["rolling"]["lossRateDetail"]["longRangeApplied"] = True
        page = self.open_page("steady")
        page.server["payload"] = applied
        page.click("#reloadBtn")
        page.wait_for_function("document.getElementById('etaSub').textContent.includes('추세 기준')", timeout=10000)
        self.assertEqual(("감량 추세 아님", "4~8주 추세 기준"), (page.text_content("#etaValue"), page.text_content("#etaSub")))

        for blended, expected in ((-0.12, "6/29 · 4~8주 추세 기준"), (0.2, "6/29")):
            against = patched(applied, eta=(120, "2030-06-29"), long_range="ok", blended=blended)
            page.server["payload"] = against
            page.click("#reloadBtn")
            page.wait_for_function("document.getElementById('etaSub').textContent.startsWith('6/29')", timeout=10000)
            page.wait_for_function("!document.querySelector('.app').dataset.busy", timeout=10000)
            self.assertEqual(expected, page.text_content("#etaSub"))

        single = json.loads(json.dumps(applied))
        single["rolling"]["lossRateDetail"]["longRangeApplied"] = False
        page.server["payload"] = single
        page.click("#reloadBtn")
        page.wait_for_function("document.getElementById('etaSub').textContent === ''", timeout=10000)

    # --- 비공개 기록, 인바디, 주간 감량률, 잠금 게이트 --------------------------------------

    def test_private_log_unlocks_lists_and_marks_the_chart(self) -> None:
        notes = [{"id": 1, "date": "2030-02-10", "title": "테스트 메모", "content": "2.5mg 왼쪽"},
                 {"id": 2, "date": "2030-02-17", "title": "테스트 메모", "content": "메모만"}]
        page = self.open_notes_page("steady", notes)
        old_password = "[localStorage.getItem('gw-private-log-key'), sessionStorage.getItem('gw-private-log-key')]"
        self.assertFalse(page.locator("#privateLogVaultGate").is_visible(), "closed until the panel is opened")
        page.locator("#privateLog summary").click()
        self.unlock_notes(page, "wrong")
        page.wait_for_function("document.querySelector('#privateLogVaultGate .vault-entry__message').textContent === '코드가 맞지 않습니다.'", timeout=20000)
        self.assertEqual(0, page.locator(".private-log-item").count())

        self.unlock_notes(page)
        page.wait_for_selector("#privateLogView:not([hidden])", timeout=20000)
        self.assertFalse(page.locator("#privateLogVaultGate").is_visible())
        items = page.locator(".private-log-item")
        self.assertEqual(2, items.count())
        self.assertIn("2030.02.17 (일)", items.nth(0).text_content(), "newest first")
        self.assertIn("2.5mg", items.nth(1).locator(".private-log-dose").text_content())
        self.assertEqual(0, items.nth(0).locator(".private-log-dose").count())
        self.assertTrue(page.evaluate("Boolean(Chart.registry.plugins.get('gwPrivateMarkers'))"))
        self.assertEqual([None, None], page.evaluate(old_password))
        page.reload()
        page.wait_for_selector("#privateLogView:not([hidden])", state="attached", timeout=20000)
        self.assertEqual(2, page.locator(".private-log-item").count())

        page.locator("#privateLog summary").click()
        page.click("#privateLogLock")
        self.assertTrue(page.locator("#privateLogVaultGate .vault-entry__input").is_visible())
        self.assertEqual(0, page.locator(".private-log-item").count())
        self.assertEqual([None, None], page.evaluate(old_password))

        page.private["status"] = 404
        self.unlock_notes(page)
        page.wait_for_function("document.getElementById('privateLogMessage').dataset.tone === 'error'", timeout=20000)
        self.assertEqual("아직 저장된 기록이 없습니다.", page.text_content("#privateLogMessage"))

    def test_private_log_markers_draw_only_in_daily_mode(self) -> None:
        doses = [("2030-01-21", "2.5mg"), ("2030-01-28", "2.5mg"), ("2030-02-04", "2.5mg"),
                 ("2030-02-11", "3mg"), ("2030-02-18", "3mg"), ("2030-02-25", "3mg")]
        notes = [{"id": i, "date": day, "title": "테스트 메모", "content": content} for i, (day, content) in enumerate(doses, 1)]
        notes.append({"id": 90, "date": "2030-02-15", "title": "인바디", "content": "골격근 30.2kg\n체지방률 35.9%"})
        page = self.open_notes_page("steady", notes)
        page.locator("#privateLog summary").click()
        self.unlock_notes(page)
        page.wait_for_selector("#privateLogView:not([hidden])", timeout=20000)

        # 사용자가 탭을 고르지 않았으니 메모를 열면 용량별로 바뀐다. 인바디 세로선은 일별 탭에만 그린다.
        self.wait_for_chart(page, "dose")
        self.assertNotIn("인바디", page.evaluate(CANVAS_TEXT_JS)["texts"])

        # 주간 탭에는 용량도 인바디도 그리지 않는다.
        page.click(".seg-btn[data-chart-mode='weekly']")
        self.wait_for_chart(page, "weekly")
        weekly_texts = page.evaluate(CANVAS_TEXT_JS)["texts"]
        self.assertEqual([], [text for text in weekly_texts if "mg" in text or "인바디" in text])

        # 일별·예측 탭에는 투약마다가 아니라 구간마다 용량 글자 하나와 옅은 회색/흰색 띠를 그린다.
        page.click(".seg-btn[data-chart-mode='daily']")
        self.wait_for_chart(page, "daily")
        daily_texts = page.evaluate(CANVAS_TEXT_JS)["texts"]
        self.assertEqual(["2.5mg", "3mg"], sorted(text for text in daily_texts if "mg" in text))
        self.assertIn("인바디", daily_texts)
        bands = page.evaluate("""() => {
          const chart = Chart.getChart('weightChart');
          chart.draw();
          const dpr = chart.currentDevicePixelRatio;
          const { top, bottom } = chart.chartArea;
          // 그날 세로줄에서 가장 많은 색(흰 바탕에 얹은 값)이 띠의 색이다.
          return ['2030-01-10', '2030-01-30', '2030-02-20'].map((day) => {
            const x = Math.round(chart.scales.x.getPixelForValue(GWAppHelpers.dayNumber(day) + 0.5) * dpr);
            const { data } = chart.ctx.getImageData(x, Math.round(top * dpr), 1, Math.round((bottom - top) * dpr));
            const counts = new Map();
            for (let i = 0; i < data.length; i += 4) {
              const a = data[i + 3] / 255;
              const key = [0, 1, 2].map((c) => Math.round(data[i + c] * a + 255 * (1 - a))).join(',');
              counts.set(key, (counts.get(key) || 0) + 1);
            }
            return [...counts].sort((p, q) => q[1] - p[1])[0][0].split(',').map(Number);
          });
        }""")
        self.assertEqual([255, 255, 255], bands[0], "before the first dose")
        self.assertNotEqual([255, 255, 255], bands[1], "the first period is shaded")
        self.assertLessEqual(max(bands[1]) - min(bands[1]), 8, "the shade is gray, not the purple of the forecast band")
        self.assertEqual([255, 255, 255], bands[2], "the second period is white")

    def test_private_log_shows_the_dose_analysis(self) -> None:
        notes = [{"id": 900, "date": "2030-01-01", "title": "설정", "content": "단계: 2.5, 3.0, 3.5\n펜: 20mg"}]
        notes += [{"id": i, "date": (date(2030, 1, 1) + timedelta(days=7 * i)).isoformat(), "title": "메모", "content": "2.5mg"}
                  for i in range(9)]
        page = self.open_notes_page("steady", notes)
        page.locator("#privateLog summary").click()
        self.unlock_notes(page)
        page.wait_for_selector("#privateLogAnalysis .private-log-now", timeout=20000)
        now = page.text_content("#privateLogAnalysis .private-log-now")
        self.assertIn("현재 2.5mg · 9주째", now)
        self.assertIn("20mg 펜 30클릭", now)
        self.assertEqual(4, page.locator(".private-log-checks li").count())
        self.assertEqual(2, page.locator(".private-log-periods tr").count(), "header and one period")
        self.assertEqual(["용량", "시작", "용량 변화", "메모"], page.locator(".private-log-periods th").all_text_contents())
        self.assertEqual(10, page.locator(".private-log-item").count())
        self.assertNotIn("단계:", page.text_content(".private-log-periods"))

    def test_weekly_rate_panel_lists_four_weeks_against_the_band(self) -> None:
        verdicts = {"steady": "정체 · 3주 연속 0.25% 미만", "losing": "정체 아님", "fast": "빠름",
                    "stale": "판단할 수 없음 · 최근 3주 중 1주가 측정 3회 미만",
                    "warming": "판단할 수 없음 · 최근 3주 중 2주가 측정 3회 미만"}
        for fixture, verdict in verdicts.items():
            with self.subTest(fixture=fixture):
                expected = weekly_expectation(self.summaries[fixture])
                self.assertIn(verdict, expected["verdict"][1], "the fixture should produce this verdict")
                seen = self.open_page(fixture).evaluate(WEEKLY_PANEL_JS)
                self.assertFalse(seen["hidden"])
                self.assertTrue(seen["brief"], "nothing private while locked")
                self.assertEqual(expected["verdict"], seen["verdict"])
                self.assertEqual([[row[key] for key in ("when", "value", "meta", "state", "key")] for row in expected["rows"]],
                                 [[row[key] for key in ("when", "value", "meta", "state", "key")] for row in seen["rows"]])
                for want, row in zip(expected["rows"], seen["rows"]):
                    self.assertGreater(row["trackWidth"], 200)
                    self.assertAlmostEqual(37.5, row["band"][0], delta=0.5)
                    self.assertAlmostEqual(37.5, row["band"][1], delta=0.5)
                    self.assertAlmostEqual(25.0, row["zero"][0] + row["zero"][1] / 2, delta=0.5)
                    if want["bar"] is None:
                        self.assertIsNone(row["bar"])
                    else:
                        self.assertAlmostEqual(want["bar"][0], row["bar"][0], delta=0.6)
                        self.assertAlmostEqual(want["bar"][1], row["bar"][1], delta=0.6)
                    self.assertIn(want["when"], row["label"])
                    self.assertIn(want["state"], row["label"])
                    self.assertIn(want["meta"], row["label"])
        self.assertEqual(["1/3~1/9", "2029/12/27~1/2"], [row["when"] for row in weekly_expectation(self.summaries["warming"])["rows"]])
        self.assertEqual("2/23~3/1", weekly_expectation(self.summaries["steady"])["rows"][0]["when"])
        stale_page = self.open_page("stale")
        stale_page.evaluate("document.getElementById('detailsPanel').open = true")
        self.assertTrue(stale_page.text_content("#weeklyNote").startswith("최근 7일에 2회 쟀습니다(3회부터 판정)."))
        steady_page = self.open_page("steady")
        steady_page.evaluate("document.getElementById('detailsPanel').open = true")
        self.assertNotIn("최근 7일에", steady_page.text_content("#weeklyNote"))
        self.assertTrue(self.open_page("empty").evaluate("document.getElementById('weeklyPanel').hidden"))

    def test_weekly_rate_panel_fits_a_phone(self) -> None:
        for fixture in ("steady", "stale", "fast"):
            with self.subTest(fixture=fixture):
                page = self.open_page(fixture, width=375)
                facts = page.evaluate("""() => {
                  document.getElementById('detailsPanel').open = true;
                  const panel = document.getElementById('weeklyPanel').getBoundingClientRect();
                  const inside = (el) => { const r = el.getBoundingClientRect(); return r.left >= panel.left - 1 && r.right <= panel.right + 1; };
                  const parts = [...document.querySelectorAll('#weeklyPanel .weekly-row > *, #weeklyVerdict, #weeklyNote')];
                  return { outside: parts.filter((el) => !inside(el)).map((el) => el.className),
                           overflow: document.documentElement.scrollWidth - window.innerWidth,
                           track: document.querySelector('.weekly-track').clientWidth };
                }""")
                self.assertEqual([], facts["outside"])
                self.assertLessEqual(facts["overflow"], 0)
                self.assertGreater(facts["track"], 200)

    def test_measurement_gap_is_marked_on_the_hero(self) -> None:
        summary = self.summaries["stale"]
        self.assertTrue(summary["insight"]["stale"])
        page = self.open_page("stale")
        facts = page.evaluate(f"""() => {{
          const norm = {NORMALIZE_COLOR_JS};
          const root = getComputedStyle(document.documentElement);
          const last = document.querySelector('.hero-last');
          return {{
            stale: document.querySelector('.hero').dataset.stale,
            last: last.textContent.replace(/\\s+/g, ' ').trim(),
            tag: [norm(getComputedStyle(last).backgroundColor), norm(getComputedStyle(last.querySelector('strong')).color)],
            number: norm(getComputedStyle(document.querySelector('.hero-weight-num')).color),
            guardBg: norm(root.getPropertyValue('--guardrail-tint').trim()),
            guardText: norm(root.getPropertyValue('--guardrail-text').trim()),
            secondary: norm(root.getPropertyValue('--text-secondary').trim()),
            headline: document.getElementById('insightHeadline').textContent,
          }};
        }}""")
        self.assertEqual("true", facts["stale"])
        self.assertEqual("마지막 측정 5일 전", facts["last"])
        self.assertEqual([facts["guardBg"], facts["guardText"]], facts["tag"])
        self.assertEqual(facts["secondary"], facts["number"])
        self.assertEqual("마지막 측정(2/24) 뒤 5일이 지났습니다. 새로 재기 전까지 추세는 그날 값에 머뭅니다.", facts["headline"])
        fresh = self.open_page("steady").evaluate(f"""() => {{
          const norm = {NORMALIZE_COLOR_JS};
          return [document.querySelector('.hero').dataset.stale, norm(getComputedStyle(document.querySelector('.hero-weight-num')).color),
                  norm(getComputedStyle(document.documentElement).getPropertyValue('--text-secondary').trim())];
        }}""")
        self.assertEqual("false", fresh[0])
        self.assertNotEqual(fresh[2], fresh[1])

    def test_muscle_mass_and_activity_metrics(self) -> None:
        current = self.summaries["muscle"]["current"]
        self.assertEqual((59.4, -0.3), (current["muscleMassKg"], current["muscleMassDelta30d"]))
        page = self.open_page("muscle")
        self.assertEqual(["59.4", "−0.3 kg · 30일 대비"], [page.text_content("#muscleMass"), page.text_content("#muscleMassDelta")])
        bare = self.open_page("steady")
        self.assertEqual(["–", ""], [bare.text_content("#muscleMass"), bare.text_content("#muscleMassDelta")])
        activity = bare.evaluate("document.querySelector('.activity-card').innerText.replace(/\\s+/g, ' ').trim()")
        self.assertIn("활동 7일", activity)
        self.assertIn("bpm", activity)

    def test_private_brief_shows_at_l1_l2_boundary_while_unlocked(self) -> None:
        notes = [{"id": 900, "date": "2030-01-01", "title": "설정", "content": "단계: 2.5, 3.0, 3.5\n펜: 20mg"}]
        notes += [{"id": i, "date": (date(2030, 1, 1) + timedelta(days=7 * i)).isoformat(), "title": "메모", "content": "2.5mg"}
                  for i in range(9)]
        page = self.open_notes_page("steady", notes, fixed_time="2030-03-01T12:00:00+09:00")
        self.assertTrue(page.locator("#privateBrief").is_hidden())
        self.assertNotRegex(page.text_content("#privateBrief"), r"\d")
        page.locator("#privateLog summary").click()
        self.unlock_notes(page)
        page.wait_for_selector("#privateBrief:not([hidden])", timeout=20000)
        self.assert_status_card(page, [
            ("다음 투약", "3월 5일(화) · 4일 뒤", ["2.5mg · 30클릭"]),
            ("용량 올릴 조건", "용량 올리기를 고려할 때입니다", ["3mg", "36클릭"]),
            ("펜", "7회분 남음", ["3월 28일(목)까지 사용 · 210클릭 남음"]),
        ])
        # PC에서는 체중 추이 카드의 오른쪽에 있다.
        beside = page.evaluate("""() => {
          const brief = document.getElementById('privateBrief').getBoundingClientRect();
          const trend = document.getElementById('weightTrendCard').getBoundingClientRect();
          return brief.height > 0 && brief.left >= trend.right && Math.abs(brief.top - trend.top) < 2;
        }""")
        self.assertTrue(beside)
        page.locator("#privateLog summary").click()
        self.assertFalse(page.evaluate("document.getElementById('privateLog').open"))
        page.locator("#privateBrief button").click()
        self.assertTrue(page.evaluate("document.getElementById('privateLog').open"))
        analysis = page.text_content("#privateLogAnalysis")
        self.assertIn("다음 투약 03.05 (화) · 4일 뒤", analysis)
        self.assertIn("남은 210클릭(지금 용량 7회분)", analysis)
        self.assertIn("첫 투약 뒤 8.4주: 추세 체중", analysis)
        page.click("#privateLogLock")
        self.assertTrue(page.locator("#privateBrief").is_hidden())
        self.assertNotRegex(page.text_content("#privateBrief"), r"\d")

    def test_no_console_warnings(self) -> None:
        messages: list[str] = []
        self.open_page("rich", console=messages)
        problems = [m for m in messages if m.split(":")[0] in ("warning", "error") and "Service Worker registration blocked" not in m]
        self.assertEqual([], problems)

    def test_encrypted_summary_config_and_private_log_unlock_via_vault(self) -> None:
        fixture = json.loads((ROOT / "tests" / "fixtures" / "vault" / "fixture.json").read_text(encoding="utf-8"))
        keys_json = (ROOT / "tests" / "fixtures" / "vault" / "site" / "vault" / "keys.json").read_text(encoding="utf-8")
        me_key = vault_env._unb64(fixture["scopes"]["me"]["key"], 32)
        me_kid = fixture["scopes"]["me"]["kid"]

        enc_summary = encrypt_vault_fixture(me_key, scope="me", kid=me_kid, name="garmin-weight/data/summary.json",
                                            payload=steady_summary())
        enc_config = encrypt_vault_fixture(me_key, scope="me", kid=me_kid, name="garmin-weight/config.json",
                                           payload={"targetWeightKg": TARGET_KG, "heightCm": HEIGHT_CM, "displayName": "암호화 테스트"})
        enc_private = encrypt_vault_fixture(me_key, scope="me", kid=me_kid, name="garmin-weight/data/private.enc.json",
                                            payload={"v": 1, "notes": [{"id": 1, "date": "2030-02-01", "title": "기록", "content": "2.5mg"}]})

        context = self.browser.new_context(viewport={"width": 1280, "height": 900}, service_workers="block")
        self.addCleanup(context.close)
        page = context.new_page()
        errors: list[str] = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.add_init_script("localStorage.setItem('gw-private-log-key', 'legacy-plaintext-password');")
        page.route("**/vault/keys.json", lambda r: r.fulfill(status=200, content_type="application/json", body=keys_json))
        page.route("**/garmin-weight/data/summary.json*", lambda r: r.fulfill(json=enc_summary))
        page.route("**/garmin-weight/config.json*", lambda r: r.fulfill(json=enc_config))
        page.route("**/garmin-weight/data/private.enc.json*", lambda r: r.fulfill(json=enc_private))
        page.route("**://cdn.jsdelivr.net/**", lambda r: r.abort())
        page.route("**://fonts.googleapis.com/**", lambda r: r.abort())
        page.goto(f"http://127.0.0.1:{self.server.server_port}{PAGE}")

        page.wait_for_function("document.querySelector('.app').dataset.state === 'locked'")
        self.assertTrue(page.locator("#vaultGate").is_visible())
        self.assertFalse(page.locator(".topbar").is_visible())
        self.assertFalse(page.locator(".dashboard-shell").is_visible())
        self.assertFalse(page.locator(".foot").is_visible())

        page.locator("#vaultGate .vault-entry__input").fill(fixture["codes"]["owner"])
        page.locator("#vaultGate .vault-entry__submit").click()

        page.wait_for_function("document.querySelector('.app').dataset.state === 'ready'")
        self.assertFalse(page.locator("#vaultGate").is_visible())
        self.assertTrue(page.locator(".topbar").is_visible())
        self.assertTrue(page.locator(".dashboard-shell").is_visible())
        self.assertTrue(page.locator("#vaultLockBtn").is_visible())
        self.assertEqual("84.5", page.locator("#currentWeight").text_content().strip())
        page.wait_for_function("document.querySelectorAll('#privateLogList .private-log-item').length === 1")
        self.assertIsNone(page.evaluate("localStorage.getItem('gw-private-log-key')"))
        self.assertIsNone(page.evaluate("sessionStorage.getItem('gw-private-log-key')"))
        # 이 시험은 차트 라이브러리를 막아 둔다. 그래도 용량별이 기본이고 숫자는 나온다.
        page.wait_for_function("document.getElementById('weightTrendCard').dataset.dose === 'on'", timeout=10000)
        self.assertTrue(page.locator("#doseTab").is_visible())
        self.assertEqual(["dose"], page.evaluate(ACTIVE_TABS_JS))
        self.assertEqual("2.5mg 5주째 · 투약 5주째", page.text_content("#doseNow").strip())

        page.locator("#vaultLockBtn").click()
        page.wait_for_function("document.querySelector('.app').dataset.state === 'locked'")
        self.assertTrue(page.locator("#vaultGate").is_visible())
        self.assertFalse(page.locator(".topbar").is_visible())
        self.assertFalse(page.locator(".dashboard-shell").is_visible())
        self.assertEqual(0, page.locator("#privateLogList .private-log-item").count())
        self.assertTrue(page.evaluate("document.getElementById('doseTab').hidden"))
        self.assertEqual(["", "", ""], [page.text_content(f"#{node}").strip() for node in ("doseNow", "doseTotal", "doseList")])
        self.assertEqual([], errors)

    # --- 용량별 보기 -----------------------------------------------------------------------

    def test_dose_view_is_the_default_after_unlock_and_leaves_nothing_when_locked(self) -> None:
        case = self.late_case()
        expected = dose_expectation(case)
        self.assertEqual(9, len(expected["rows"]), "before the first dose and eight periods")
        page = self.open_vault_page(case, hold=True)

        # 메모가 오기 전에는 기다린다. 주간을 먼저 그리지 않는다.
        page.wait_for_function("document.getElementById('weightTrendCard').dataset.dose === 'wait'", timeout=10000)
        self.assertEqual([], page.evaluate("window.__chartModes"))
        page.release_private()
        self.wait_for_chart(page, "dose")
        self.assertEqual({"dose"}, set(page.evaluate("window.__chartModes")))
        self.assertEqual("on", page.get_attribute("#weightTrendCard", "data-dose"))
        self.assertEqual(1, page.private["requests"], "the notes are fetched once")
        self.assertEqual("ready", page.evaluate("window.__doseEvents.at(-1)"))
        self.assertTrue(page.locator("#doseTab").is_visible())
        self.assertEqual(["dose"], page.evaluate(ACTIVE_TABS_JS))
        self.assertFalse(page.locator("#weightDailyLegend").is_visible())

        self.assert_dose_texts(page, expected)
        self.assertEqual(expected["last"], page.text_content("#currentWeight").strip(), "the hero and the dose view agree")
        legend = re.sub(r"\s+", " ", page.text_content("#doseLegend"))
        self.assertIn("투약한 날 측정", legend)
        self.assertIn("다른 날 측정", legend)
        label = page.get_attribute("#weightChart", "aria-label")
        for part in (expected["dose"], expected["first"], expected["last"]):
            self.assertIn(part, label)

        # 캔버스: 현재 용량, 처음과 마지막 값, 가로축 글자.
        canvas = page.evaluate(CANVAS_TEXT_JS)
        for part in (expected["dose"], expected["first"], expected["last"], "지금"):
            self.assertIn(part, canvas["texts"])
        self.assertTrue(any("첫 투약" in text for text in canvas["texts"]), canvas["texts"])
        self.assertEqual("linear", page.evaluate("Chart.getChart('weightChart').scales.x.type"))

        # 차트를 가리키면 "날짜 · 용량 N주차 · 체중"이 나오고, 떼면 되돌아간다.
        readout = page.evaluate("""async () => {
          const chart = Chart.getChart('weightChart');
          const node = document.getElementById('weightChartReadout');
          const rect = chart.canvas.getBoundingClientRect();
          const area = chart.chartArea;
          const at = { clientX: rect.left + area.left + (area.right - area.left) * 0.97, clientY: rect.top + (area.top + area.bottom) / 2,
                       pointerType: 'mouse', buttons: 1, bubbles: true };
          const frame = () => new Promise((done) => requestAnimationFrame(done));
          const before = node.textContent;
          chart.canvas.dispatchEvent(new PointerEvent('pointerdown', at));
          chart.canvas.dispatchEvent(new PointerEvent('pointermove', at));
          await frame();
          const during = node.textContent;
          const visible = node.getBoundingClientRect().height > 0;
          chart.canvas.dispatchEvent(new PointerEvent('pointerleave', { bubbles: true }));
          await frame();
          return { before, during, visible, after: node.textContent };
        }""")
        self.assertTrue(readout["visible"])
        self.assertRegex(readout["during"], r"10mg\s*\d+주차")
        self.assertRegex(readout["during"], r"\d+\.\d")
        self.assertNotEqual(readout["before"], readout["during"])
        self.assertEqual(readout["before"], readout["after"])

        # 비공개 기록의 표: 감량은 "−25%", 주 수는 "N주째".
        page.locator("#privateLog > summary").click()
        table = page.text_content(".private-log-periods")
        self.assertIn("−25%", table)
        self.assertNotIn("+-", table)
        self.assertIn("10mg · 9주째", page.text_content("#privateLogAnalysis .private-log-now"))

        # 잠그면 용량은 문서 어디에도, 체중은 이 카드 어디에도(aria-label 포함) 남지 않는다.
        self.assertNotEqual(page.locked_traces, page.evaluate(PRIVATE_TRACES_JS))
        self.lock(page)
        self.assertEqual(page.locked_traces, page.evaluate(PRIVATE_TRACES_JS))
        self.assertFalse(any("mg" in text for text in page.locked_traces), page.locked_traces)
        self.assertTrue(page.evaluate("['doseTab', 'doseSummary', 'doseList'].every((id) => document.getElementById(id).hidden)"))
        self.assertEqual("locked", page.evaluate("window.__doseEvents.at(-1)"))

    def test_chosen_tab_survives_reloads_and_range_buttons_follow_the_tab(self) -> None:
        expected = dose_expectation(self.late_case())
        page = self.open_vault_page(self.late_case(), width=1280, height=900)
        self.wait_for_chart(page, "dose")
        body_points = "Chart.getChart('bodyCompChart').data.datasets[0].data.length"
        active_range = "document.querySelector('.pill-btn[data-range].is-active').dataset.range"

        # 용량별 탭에서 기간 버튼은 체성분 변화 카드에 있고 거기서 동작한다. 숫자 키도 그대로다.
        self.assertEqual(["bodyRangeSlot", False], page.evaluate(RANGE_HOME_JS))
        self.assertTrue(page.evaluate("!!document.getElementById('bodyRangeSlot').closest('.bodycomp-card')"))
        self.assertTrue(page.locator("#rangeGroup").is_visible())
        page.click(".pill-btn[data-range='30']")
        short = page.evaluate(body_points)
        dose_texts = page.evaluate(CANVAS_TEXT_JS)["texts"]
        for key, value in (("2", "90"), ("3", "180"), ("1", "30"), ("4", "all")):
            page.keyboard.press(key)
            self.assertEqual(value, page.evaluate(active_range))
        self.assertGreater(page.evaluate(body_points), short)
        self.assertEqual(dose_texts, page.evaluate(CANVAS_TEXT_JS)["texts"], "the range does not change the dose chart")
        self.assertEqual("dose", page.get_attribute("#weightChart", "data-chart-mode"))

        # 일별과 용량별은 둘 다 선형 축이지만 보기가 바뀌면 차트를 새로 만든다. 버튼은 제자리로 돌아온다.
        page.evaluate("() => { window.__chart = Chart.getChart('weightChart'); }")
        for mode, home in (("daily", ["weightRangeSlot", True]), ("dose", ["bodyRangeSlot", False]), ("weekly", ["weightRangeSlot", True]),
                           ("dose", ["bodyRangeSlot", False]), ("daily", ["weightRangeSlot", True])):
            with self.subTest(mode=mode):
                page.click(f".seg-btn[data-chart-mode='{mode}']")
                self.wait_for_chart(page, mode)
                self.assertTrue(page.evaluate("""() => {
                  const now = Chart.getChart('weightChart');
                  const fresh = now !== window.__chart;
                  window.__chart = now;
                  return fresh;
                }"""), "the chart is created again")
                self.assertEqual([mode], page.evaluate(ACTIVE_TABS_JS))
                self.assertEqual(home, page.evaluate(RANGE_HOME_JS))
                self.assertEqual("all", page.evaluate(active_range))
                self.assertEqual([mode == "dose"] * 2, [page.locator(f"#{node}").is_visible() for node in ("doseSummary", "doseList")])

        # 고른 탭은 다시 불러와도 그대로다. 메모도 다시 받고, 못 받으면 지금 메모를 유지한다.
        for status in (200, 500):
            with self.subTest(reload=status):
                page.private["status"] = status
                before = page.private["requests"]
                with page.expect_response("**/garmin-weight/data/private.enc.json*"):
                    page.click("#reloadBtn")
                page.wait_for_function("!document.querySelector('.app').dataset.busy", timeout=10000)
                page.evaluate(TWO_FRAMES_JS)
                self.assertEqual(before + 1, page.private["requests"])
                self.assertEqual("daily", page.get_attribute("#weightChart", "data-chart-mode"))
                self.assertEqual(["daily"], page.evaluate(ACTIVE_TABS_JS))
                self.assertTrue(page.locator("#doseTab").is_visible())
        page.click("#doseTab")
        self.wait_for_chart(page, "dose")
        self.assert_dose_texts(page, expected)

        # 잠그면 고른 탭도 잊는다. 다시 열면 용량별이 기본이다.
        page.private["status"] = 200
        page.click(".seg-btn[data-chart-mode='weekly']")
        self.lock(page)
        self.unlock(page)
        self.wait_for_chart(page, "dose")

    def test_weekly_is_the_default_when_there_is_no_dose_note(self) -> None:
        page = self.open_vault_page({**self.late_case(), "notes": [{"id": 1, "date": "2030-01-10", "title": "메모", "content": "용량 없는 메모"}]})

        def assert_weekly_only() -> None:
            self.wait_for_chart(page, "weekly")
            self.assertEqual({"weekly"}, set(page.evaluate("window.__chartModes")))
            self.assertEqual(["weekly"], page.evaluate(ACTIVE_TABS_JS))
            self.assertEqual("off", page.get_attribute("#weightTrendCard", "data-dose"))
            self.assertEqual([False] * 3, [page.locator(f"#{node}").is_visible() for node in ("doseTab", "doseSummary", "doseList")])
            self.assertEqual(["weightRangeSlot", True], page.evaluate(RANGE_HOME_JS))
            self.assertTrue(page.locator("#privateBrief").is_hidden())

        assert_weekly_only()
        self.assertIn("none", page.evaluate("window.__doseEvents"))

        # 이 탭은 잠금이 풀려 있으므로 새로 열어도 코드를 묻지 않는다. 메모 파일이 없는 경우다.
        page.private["status"] = 404
        page.reload()
        assert_weekly_only()
        self.assertIn("failed", page.evaluate("window.__doseEvents"))

        # 메모가 2초 넘게 늦으면 주간부터 그린다. 그 사이 사용자가 고른 탭은 메모가 와도 바꾸지 않는다.
        page.private.update(status=200, hold=True, body=self.seal("garmin-weight/data/private.enc.json", {"v": 1, "notes": self.late_case()["notes"]}))
        page.reload()
        self.wait_for_chart(page, "weekly")
        page.click(".seg-btn[data-chart-mode='daily']")
        self.wait_for_chart(page, "daily")
        page.release_private()
        page.wait_for_selector("#doseTab:not([hidden])", timeout=10000)
        self.assertEqual("daily", page.get_attribute("#weightChart", "data-chart-mode"))
        self.assertEqual(["daily"], page.evaluate(ACTIVE_TABS_JS))

        # 잠금이 풀린 채로 열고 메모가 제때 오면 용량별만 그린다.
        page.reload()
        self.wait_for_chart(page, "dose")
        self.assertEqual({"dose"}, set(page.evaluate("window.__chartModes")))

    def test_late_notes_keep_the_focus_and_respect_a_pressed_range(self) -> None:
        page = self.open_vault_page(self.late_case(), hold=True)
        focused = "document.activeElement?.dataset.range"

        # 기간 버튼에 초점만 있었으면 용량별로 바뀌고, 초점은 자리를 옮긴 그 버튼에 남는다.
        self.wait_for_chart(page, "weekly")
        page.focus(".pill-btn[data-range='180']")
        page.release_private()
        self.wait_for_chart(page, "dose")
        self.assertEqual(["bodyRangeSlot", False], page.evaluate(RANGE_HOME_JS))
        self.assertEqual("180", page.evaluate(focused), "the focus follows the moved button")

        # 기간 버튼을 눌렀으면 주간을 보고 있는 것이다. 늦게 온 메모는 탭만 더한다.
        page.private["hold"] = True
        page.reload()
        self.wait_for_chart(page, "weekly")
        page.click(".pill-btn[data-range='30']")
        page.release_private()
        page.wait_for_selector("#doseTab:not([hidden])", timeout=10000)
        page.evaluate(TWO_FRAMES_JS)
        self.assertEqual({"weekly"}, set(page.evaluate("window.__chartModes")))
        self.assertEqual(["weekly"], page.evaluate(ACTIVE_TABS_JS))
        self.assertEqual(["weightRangeSlot", True], page.evaluate(RANGE_HOME_JS))
        self.assertEqual("30", page.evaluate(focused))

    def test_reload_asks_for_the_notes_again_when_the_first_request_hangs(self) -> None:
        page = self.open_vault_page(self.late_case(), hold=True)
        self.assertEqual(1, page.private["requests"])
        with page.expect_request("**/garmin-weight/data/private.enc.json*", timeout=10000):
            page.click("#reloadBtn")
        # 앞의 요청은 끝까지 답하지 않는다. 새 요청의 답만으로 열린다.
        page.private["held"] = page.private["held"][-1:]
        page.release_private()
        page.wait_for_selector("#doseTab:not([hidden])", timeout=10000)
        self.assertEqual(2, page.private["requests"])

    def test_late_private_log_script_still_opens_the_dose_view(self) -> None:
        page = self.open_vault_page(self.late_case(), hold_script=True)
        self.assertEqual(0, page.private["requests"])
        page.release_script()
        page.wait_for_selector("#doseTab:not([hidden])", timeout=10000)
        self.wait_for_chart(page, "dose")
        self.assert_dose_texts(page, dose_expectation(self.late_case()))
        self.assertTrue(page.locator("#privateBrief").is_visible())
        page.wait_for_load_state("networkidle")
        self.assertEqual(1, page.private["requests"], "the notes are fetched once")

    def test_expired_unlock_leaves_no_dose_text(self) -> None:
        page = self.open_vault_page(self.late_case(), inbody=INBODY_FILE)
        self.wait_for_chart(page, "dose")
        page.wait_for_selector("#inbodyPanel:not([hidden])", timeout=10000)
        nodes = ["privateBrief", "privateLogAnalysis", "privateLogList", "inbodyEyebrow"]
        for node in nodes:
            self.assertRegex(page.text_content(f"#{node}"), r"\d")
        tomorrow = date.fromisoformat(self.late_case()["today"]) + timedelta(days=1)
        page.clock.set_fixed_time(f"{tomorrow.isoformat()}T01:30:00+09:00")
        page.click("#reloadBtn")
        page.wait_for_function("document.querySelector('.app').dataset.state === 'locked'", timeout=20000)
        self.assertIn("만료", page.text_content("#vaultGate"))
        self.assertEqual([""] * len(nodes), [page.text_content(f"#{node}").strip() for node in nodes])
        self.assertEqual(page.locked_traces, page.evaluate(PRIVATE_TRACES_JS))
        self.assertTrue(page.evaluate("document.getElementById('inbodyPanel').hidden && document.getElementById('doseTab').hidden"))

    def test_background_refresh_follows_the_korean_date(self) -> None:
        # 요약은 그대로이고 한국 날짜만 바뀐다(UTC로는 같은 날이다). 다음 날은 10주째가 시작되는 투약일이다.
        case = self.late_case()
        page = self.open_vault_page(case, at="23:00")
        self.wait_for_chart(page, "dose")
        self.assertEqual("10mg 9주째 · 투약 48주째", page.text_content("#doseNow").strip())
        self.assertIn("내일", page.text_content("#privateBrief"))
        tomorrow = date.fromisoformat(case["today"]) + timedelta(days=1)
        page.clock.set_fixed_time(f"{tomorrow.isoformat()}T01:00:00+09:00")
        with page.expect_response("**/garmin-weight/data/summary.json*"):
            page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        page.wait_for_function("document.getElementById('doseNow').textContent.includes('10주째')", timeout=5000)
        self.assertEqual("10mg 10주째 · 투약 49주째", page.text_content("#doseNow").strip())
        self.assertIn("오늘", page.text_content("#privateBrief"))
        self.assertNotIn("내일", page.text_content("#privateBrief"))
        self.assertIn("10mg · 10주째", page.text_content("#privateLogAnalysis .private-log-now"))

    def test_last_weight_reads_the_same_everywhere(self) -> None:
        # 84.35.toFixed(1)은 84.3이다. 화면마다 반올림이 다르면 여기서 어긋난다.
        case = dose_case(EARLY_PLAN, start=date(2030, 1, 1), lead_days=53, cut_days=4, steps="2.5, 3.5, 5", pen="20mg", start_kg=85.8, last_kg=84.35)
        self.assertEqual(84.35, case["summary"]["current"]["weightKg"])
        page = self.open_vault_page(case)
        self.wait_for_chart(page, "dose")
        self.assertEqual("84.4", page.text_content("#currentWeight").strip())
        self.assertTrue(page.text_content("#doseTotal").strip().endswith("→ 84.4 kg"))
        for mode, label in (("daily", "측정"), ("weekly", "이번 주 평균")):
            with self.subTest(mode=mode):
                page.click(f".seg-btn[data-chart-mode='{mode}']")
                self.wait_for_chart(page, mode)
                self.assertRegex(page.text_content("#weightChartReadout"), rf"{label}\s*84\.4 kg")
                if mode == "weekly":
                    self.assertIn("84.4", page.evaluate(CANVAS_TEXT_JS)["texts"])
                    self.assertIn("84.4 kg", page.get_attribute("#weightChart", "aria-label"))

    def test_locking_while_decrypting_stays_locked(self) -> None:
        page = self.open_vault_page(self.late_case())
        self.wait_for_chart(page, "dose")
        page.evaluate(HOLD_DECRYPT_JS)
        page.click("#reloadBtn")
        page.wait_for_function("window.__gate.held > 0", timeout=10000)
        self.lock(page)
        page.evaluate("window.__gate.open()")
        page.wait_for_function("window.__gate.done", timeout=10000)
        page.evaluate(TWO_FRAMES_JS)
        self.assertEqual("locked", page.evaluate("document.querySelector('.app').dataset.state"))
        self.assertEqual([True, False, False], [page.locator(node).is_visible() for node in ("#vaultGate", ".topbar", ".dashboard-shell")])
        self.assertEqual(page.locked_traces, page.evaluate(PRIVATE_TRACES_JS))

    def test_early_dose_case_shows_status_rows_and_fits_the_first_screen(self) -> None:
        case = dose_case(EARLY_PLAN, start=date(2030, 1, 1), lead_days=53, cut_days=4, steps="2.5, 3.5, 5", pen="1회분 = 7.5mg = 60클릭", clicks=20)
        self.assertEqual("2030-03-11", case["today"])
        expected = dose_expectation(case)
        self.assertEqual("2.5mg 3주째 · 투약 3주째", expected["now"])
        page = self.open_vault_page(case)
        self.wait_for_chart(page, "dose")
        self.assert_dose_texts(page, expected)
        self.assert_status_card(page, [
            ("다음 투약", "3월 16일(토) · 5일 뒤", ["2.5mg · 20클릭"]),
            ("용량 올릴 조건", "4개 중 2개 충족", ["남은 조건: 정체 3주, 현재 용량 4주 이상(3월 23일부터)"]),
            ("펜", "9회분 남음", ["3월 25일(월)까지 사용 · 180클릭 남음"]),
        ])
        for width, height in ((390, 844), (1280, 900)):
            with self.subTest(width=width):
                page.set_viewport_size({"width": width, "height": height})
                self.assert_chart_in_first_screen(page)
                canvas = page.evaluate(CANVAS_TEXT_JS)
                self.assertEqual(([], []), (canvas["overlaps"], canvas["outside"]))
        self.assertEqual({"다음 투약": [False, False], "용량 올릴 조건": [False, False], "펜": [False, False]}, self.status_tones(page))

        # 투약일과 펜 기한이 지나면 그 두 줄만 경고색이다.
        self.lock(page)
        page.clock.set_fixed_time("2030-04-01T12:00:00+09:00")
        self.unlock(page)
        page.wait_for_selector("#privateBrief:not([hidden])", timeout=10000)
        self.assert_status_card(page, [
            ("다음 투약", "3월 16일(토) · 16일 지남", ["2.5mg · 20클릭"]),
            ("용량 올릴 조건", "4개 중", []),
            ("펜", "사용 기한 지남", ["기한 3월 25일(월) · 9회분(180클릭) 남음"]),
        ])
        self.assertEqual({"다음 투약": [True, True], "용량 올릴 조건": [False, False], "펜": [True, True]}, self.status_tones(page))

    def test_eight_dose_periods_fit_every_width(self) -> None:
        expected = dose_expectation(self.late_case())
        page = self.open_vault_page(self.late_case(), inbody=INBODY_FILE)
        self.wait_for_chart(page, "dose")
        page.wait_for_selector("#privateBrief:not([hidden])", timeout=10000)
        page.wait_for_selector("#inbodyPanel:not([hidden])", timeout=10000)
        order = ["#weightTrendCard", "#privateBrief", "#insightCard", ".bodycomp-card", ".loss-breakdown-card", ".forecast-card", ".activity-card",
                 "#inbodyPanel", "#modelDiagnosticsPanel", "#detailsPanel", "#privateLog"]
        for width, height in ((390, 844), (320, 700), (768, 1024), (1024, 768), (1280, 900), (1440, 900)):
            with self.subTest(width=width):
                page.set_viewport_size({"width": width, "height": height})
                page.wait_for_function(CHART_SETTLED_JS, timeout=10000)
                layout = page.evaluate(TEXT_LAYOUT_JS)
                self.assertEqual([], layout["overlaps"])
                self.assertEqual([], layout["outside"])
                self.assertLessEqual(layout["overflow"], 0)
                canvas = page.evaluate(CANVAS_TEXT_JS)
                self.assertEqual([], canvas["overlaps"])
                self.assertEqual([], canvas["outside"])
                self.assertIn(expected["dose"], canvas["texts"], "the current dose is always written")
                boxes = page.evaluate("""(list) => list.map((selector) => {
                  const r = document.querySelector(selector).getBoundingClientRect();
                  return [Math.round(r.left), r.top, r.height];
                })""", order)
                self.assertTrue(all(box[2] > 0 for box in boxes), boxes)
                if width < 1024:
                    self.assertEqual(sorted(box[1] for box in boxes), [box[1] for box in boxes], "one column in the planned order")
                else:
                    left, right = boxes[0][0], boxes[1][0]
                    self.assertGreater(right, left)
                    self.assertEqual([left, right, right, right, right, left, right, right], [box[0] for box in boxes[:8]])
                if (width, height) in ((390, 844), (1280, 900)):
                    self.assert_chart_in_first_screen(page)
        # 도달 예상의 세부는 예상 체중 카드에 있다.
        self.assertTrue(page.evaluate("!!document.getElementById('etaSub').closest('.forecast-card')"))

    def test_double_size_text_fits_a_phone(self) -> None:
        page = self.open_vault_page(self.late_case())
        self.wait_for_chart(page, "dose")
        page.wait_for_selector("#privateBrief:not([hidden])", timeout=10000)
        page.evaluate(DOUBLE_TEXT_JS)
        layout = page.evaluate(TEXT_LAYOUT_JS, ["#doseList"])
        self.assertEqual([], layout["overlaps"])
        self.assertEqual([], layout["outside"])
        self.assertLessEqual(layout["overflow"], 0)

    def test_phone_sync_line_hides_only_the_extras(self) -> None:
        page = self.open_page("late", width=390)
        phone = page.evaluate(SYNC_SEEN_JS)
        self.assertNotIn("동기화", phone["text"].replace("동기화 안 됨", ""))
        self.assertNotRegex(phone["text"], r"측정 \d+/\d+일")
        self.assertIn("30시간째 동기화 안 됨", phone["text"])
        self.assertLessEqual(phone["overflow"], 0)
        page.set_viewport_size({"width": 1280, "height": 900})
        desktop = page.evaluate("document.querySelector('#lastSync .sync-text').innerText")
        self.assertIn("동기화", desktop)
        self.assertRegex(desktop, r"측정 \d+/\d+일")
        self.assertIn("30시간째 동기화 안 됨", desktop)

    def test_phone_sync_line_keeps_the_time_on_one_line_and_names_low_coverage(self) -> None:
        for fixture, low in (("yearend", None), ("sparse", "측정 15/30일")):
            coverage = self.summaries[fixture]["coverage"]
            self.assertEqual(low is not None, coverage["last30Pct"] < 70)
            page = self.open_page(fixture, width=320, fixed_time="2030-12-28T12:40:00+09:00")
            # 잠긴 자료로 열었을 때처럼 잠금 버튼이 자리를 차지하게 한다.
            page.evaluate("document.getElementById('vaultLockBtn').hidden = false")
            for width in (320, 390):
                with self.subTest(fixture=fixture, width=width):
                    page.set_viewport_size({"width": width, "height": 844})
                    seen = page.evaluate(SYNC_SEEN_JS)
                    self.assertIn("12:20", seen["text"])
                    self.assertEqual(1, seen["lines"], "the sync time stays on one line")
                    self.assertLessEqual(seen["overflow"], 0)
                    if low:
                        self.assertIn(low, seen["text"], "the only reason for the warning is named")
                    else:
                        self.assertNotIn("측정", seen["text"])
                    self.assertNotIn("동기화", seen["text"])
                    self.assertTrue(seen["prefixRead"], "a screen reader still hears what the time is")

    def test_inbody_checkpoint_panel_and_chart_markers(self) -> None:
        notes = [
            {"id": 1, "date": "2030-01-15", "title": "인바디", "content": "체중 84.5kg\n골격근 30.2kg\n체지방 30.3kg\n체지방률 35.9%\n내장지방 14"},
            {"id": 2, "date": "2030-02-15", "title": "인바디", "content": "체중 82.0kg / 골격근 30.4kg / 체지방 27.9kg / 체지방률 34.0% / 내장지방 12"},
        ]
        page = self.open_notes_page("steady", notes)
        self.assertTrue(page.locator("#inbodyPanel").is_hidden())

        page.locator("#privateLog summary").click()
        self.unlock_notes(page)
        page.wait_for_selector("#inbodyPanel:not([hidden])", timeout=20000)

        self.assertEqual("근육 유지 · 지방 감량", page.text_content("#inbodyVerdict"))
        self.assertEqual(4, page.locator(".inbody-metric").count())
        self.assertEqual(2, page.locator(".inbody-table tbody tr").count())
        self.assertIn("체지방 −2.4kg", page.text_content(".inbody-summary"))
        self.assertIn("골격근 +0.2kg", page.text_content(".inbody-summary"))
        self.assertEqual(2, page.locator(".private-log-inbody").count())

        # 일별·예측 모드에서 인바디 측정일 위치에 세로 마커와 라벨이 그려진다.
        page.click(".seg-btn[data-chart-mode='daily']")
        drawn = page.evaluate("""async () => {
          const chart = Chart.getChart('weightChart');
          const lines = [];
          const texts = [];
          const ctx = chart.ctx;
          const moveTo = ctx.moveTo.bind(ctx);
          const fillText = ctx.fillText.bind(ctx);
          ctx.moveTo = (x, y) => { lines.push(Math.round(x)); return moveTo(x, y); };
          ctx.fillText = (text, x, y) => { texts.push(String(text)); return fillText(text, x, y); };
          chart.update('none');
          for (let i = 0; i < 3; i += 1) await new Promise((done) => requestAnimationFrame(done));
          ctx.moveTo = moveTo;
          ctx.fillText = fillText;
          const expected = Math.round(chart.scales.x.getPixelForValue(GWAppHelpers.dayNumber('2030-02-15')));
          return { expected, hit: lines.includes(expected), hasLabel: texts.includes('인바디') };
        }""")
        self.assertTrue(drawn["hit"], drawn)
        self.assertTrue(drawn["hasLabel"], drawn)

        page.click("#privateLogLock")
        self.assertTrue(page.locator("#inbodyPanel").is_hidden())
        self.assertEqual("", page.text_content("#inbodyBody"))

    def test_inbody_marker_keeps_clear_of_the_goal_labels_on_a_narrow_phone(self) -> None:
        summary = json.loads(json.dumps(self.summaries["rich"]))
        summary["goal"]["checkpointWeightKg"] = 81.0  # 전체 기간에서 "중간" 글자가 "목표" 글자 바로 위에 온다
        self.summaries["checkpoint_near_goal"] = summary
        last = date.fromisoformat(summary["series"]["daily"][-1]["date"])
        # recent: 마지막 인바디가 기록 끝에서 며칠 전인지. 390px에서는 겹치지 않는 날을 써서 상자가 그대로 있는지 본다.
        for width, fixture, recent in ((320, "rich", 3), (320, "checkpoint_near_goal", 3), (390, "rich", 14), (1280, "rich", 3)):
            notes = [{"id": i, "date": (last - timedelta(days=ago)).isoformat(), "title": "인바디", "content": "골격근 30.2kg\n체지방률 35.9%"}
                     for i, ago in enumerate((45, recent), 1)]
            page = self.open_notes_page(fixture, notes, width=width, reduced_motion="reduce")
            page.locator("#privateLog summary").click()
            self.unlock_notes(page)
            page.wait_for_selector("#privateLogView:not([hidden])", timeout=20000)
            seen = []
            for days in ("30", "90", "all"):
                # 탭을 바꿨다가 돌아와도 같아야 한다.
                page.click(".seg-btn[data-chart-mode='weekly']")
                self.wait_for_chart(page, "weekly")
                page.click(".seg-btn[data-chart-mode='daily']")
                self.wait_for_chart(page, "daily")
                page.click(f".pill-btn[data-range='{days}']")
                page.evaluate("() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))")
                drawn = page.evaluate(INBODY_BOX_JS)
                seen.append(drawn)
                with self.subTest(width=width, fixture=fixture, days=days):
                    self.assertTrue(any(name.startswith("목표") for name in drawn["goals"]), drawn)
                    self.assertTrue(drawn["lifted"], drawn)
                    self.assertEqual([], drawn["hits"], drawn)
                    if width > 320:
                        self.assertEqual({0}, set(drawn["lifted"]), "the marker stays at the bottom where nothing overlaps")
            with self.subTest(width=width, fixture=fixture):
                if width == 320:
                    self.assertTrue(any(max(drawn["lifted"]) > 0 for drawn in seen), "the case must need the lift")
                if fixture == "checkpoint_near_goal":
                    self.assertTrue(any(name.startswith("중간") for drawn in seen for name in drawn["goals"]), seen)

    def test_inbody_file_merges_with_notes_after_vault_unlock(self) -> None:
        fixture = json.loads((ROOT / "tests" / "fixtures" / "vault" / "fixture.json").read_text(encoding="utf-8"))
        keys_json = (ROOT / "tests" / "fixtures" / "vault" / "site" / "vault" / "keys.json").read_text(encoding="utf-8")
        me_key = vault_env._unb64(fixture["scopes"]["me"]["key"], 32)
        me_kid = fixture["scopes"]["me"]["kid"]

        def seal(name: str, payload: dict) -> dict:
            return encrypt_vault_fixture(me_key, scope="me", kid=me_kid, name=name, payload=payload)

        notes = [{"id": 1, "date": "2030-02-01", "title": "기록", "content": "2.5mg"}]
        inbody = {"v": 1, "baseline": "2030-01-05", "records": [
            {"date": "2028-06-01", "device": "770", "weightKg": 80.0, "skeletalMuscleKg": 30.0, "bodyFatKg": 26.0, "bodyFatPct": 32.5},
            {"date": "2029-01-10", "device": "H20N", "weightKg": 81.0, "skeletalMuscleKg": 30.4, "bodyFatKg": 26.5, "bodyFatPct": 32.7},
            {"date": "2030-01-10", "device": "270S", "weightKg": 86.0, "skeletalMuscleKg": 31.0, "bodyFatKg": 30.5, "bodyFatPct": 35.5},
            {"date": "2030-02-10", "device": "270S", "weightKg": 85.0, "skeletalMuscleKg": 31.0, "bodyFatKg": 29.6, "bodyFatPct": 34.8},
            {"date": "2030-02-20", "device": "770", "weightKg": 84.0, "skeletalMuscleKg": 31.1, "bodyFatKg": 28.6, "bodyFatPct": 34.0},
        ]}
        requested: list[str] = []

        def serve_inbody(route) -> None:
            requested.append(route.request.url)
            route.fulfill(json=seal("garmin-weight/inbody.enc.json", inbody))

        context = self.browser.new_context(viewport={"width": 1280, "height": 900}, service_workers="block")
        self.addCleanup(context.close)
        page = context.new_page()
        errors: list[str] = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.route("**/vault/keys.json", lambda r: r.fulfill(status=200, content_type="application/json", body=keys_json))
        page.route("**/garmin-weight/data/summary.json*", lambda r: r.fulfill(json=seal("garmin-weight/data/summary.json", steady_summary())))
        page.route("**/garmin-weight/config.json*", lambda r: r.fulfill(json=seal("garmin-weight/config.json", {"targetWeightKg": TARGET_KG, "heightCm": HEIGHT_CM})))
        page.route("**/garmin-weight/data/private.enc.json*",
                   lambda r: r.fulfill(json=seal("garmin-weight/data/private.enc.json", {"v": 1, "notes": notes})))
        page.route("**/garmin-weight/inbody.enc.json*", serve_inbody)
        page.route("**://fonts.googleapis.com/**", lambda r: r.abort())
        page.goto(f"http://127.0.0.1:{self.server.server_port}{PAGE}")

        page.wait_for_function("document.querySelector('.app').dataset.state === 'locked'")
        page.locator("#vaultGate .vault-entry__input").fill(fixture["codes"]["owner"])
        page.locator("#vaultGate .vault-entry__submit").click()
        page.wait_for_function("document.querySelectorAll('#inbodyBody > .inbody-table-wrap tbody tr').length === 3", timeout=20000)

        self.assertTrue(requested)
        self.assertEqual("근육 유지 · 지방 감량", page.text_content("#inbodyVerdict"))
        self.assertIn("3회 측정", page.text_content("#inbodyEyebrow"))
        rows = page.locator("#inbodyBody > .inbody-table-wrap tbody tr")
        self.assertIn("2030.02.20", rows.nth(0).text_content())
        self.assertIn("31.0kg", rows.nth(1).text_content())
        self.assertIn("체지방 −1.9kg", page.text_content(".inbody-summary"))
        self.assertEqual(0, page.locator(".private-log-inbody").count())

        # 일별·예측 모드에서 파일에만 있는 측정일에도 차트 마커가 그려진다.
        page.wait_for_function("window.Chart && Chart.getChart(document.getElementById('weightChart'))", timeout=20000)
        page.click(".seg-btn[data-chart-mode='daily']")
        drawn = page.evaluate("""async () => {
          const chart = Chart.getChart('weightChart');
          const lines = [];
          const ctx = chart.ctx;
          const moveTo = ctx.moveTo.bind(ctx);
          ctx.moveTo = (x, y) => { lines.push(Math.round(x)); return moveTo(x, y); };
          chart.update('none');
          for (let i = 0; i < 3; i += 1) await new Promise((done) => requestAnimationFrame(done));
          ctx.moveTo = moveTo;
          const expected = Math.round(chart.scales.x.getPixelForValue(GWAppHelpers.dayNumber('2030-01-10')));
          return { expected, hit: lines.includes(expected) };
        }""")
        self.assertTrue(drawn["hit"], drawn)

        earlier = page.locator(".inbody-earlier")
        self.assertEqual("이전 측정 2회 · 2028–2029", earlier.locator("summary").text_content())
        self.assertFalse(earlier.locator(".inbody-table").is_visible())
        earlier.locator("summary").click()
        self.assertEqual(2, earlier.locator("tbody tr").count())
        self.assertNotIn("장비", page.text_content("#inbodyPanel"))

        page.locator("#vaultLockBtn").click()
        page.wait_for_function("document.querySelector('.app').dataset.state === 'locked'")
        self.assertTrue(page.locator("#inbodyPanel").is_hidden())
        self.assertEqual([], errors)

    def test_checkpoint_pin_milestone_ladder_and_gaining_warning(self) -> None:
        start = date(2030, 1, 1)
        cfg = {
            "heightCm": 171,
            "startWeightKg": 85.0,
            "checkpointWeightKg": 78.0,
            "targetWeightKg": 72.0,
            "extendedTargetWeightKg": 68.0,
        }
        # 85.0 -> 78.5kg 감량 중 (EWMA ~79.6kg: 5% 마일스톤 80.8kg 통과, 1차 목표 78.0kg 미달성)
        rows = [_row(start + timedelta(days=i), round(85.0 - 0.12 * i, 2)) for i in range(55)]
        summary = sync_garmin.build_summary(rows, cfg)
        page = self.open_page(
            "steady",
            intercept=[
                ("**/garmin-weight/data/summary.json*", lambda r: r.fulfill(json=summary)),
                ("**/garmin-weight/config.json*", lambda r: r.fulfill(json=cfg)),
            ],
        )
        self.assertFalse(page.locator("#heroCheckpointPin").is_hidden())
        self.assertEqual("중간 목표 78.0kg", page.text_content("#heroCheckpointLabel").strip())
        self.assertEqual("false", page.locator("#heroCheckpointPin").get_attribute("data-reached"))
        self.assertIn("중간까지", page.text_content("#toTargetSub"))
        self.assertEqual("5% 달성", page.text_content("#insightTag").strip())
        steps = page.locator("#milestoneSteps .milestone-step")
        self.assertEqual(5, steps.count())
        self.assertEqual(
            ["achieved", "next", "upcoming", "upcoming", "upcoming"],
            [steps.nth(i).get_attribute("data-state") for i in range(5)],
        )

        # 증량 구간에서는 백엔드 경고가 마일스톤 문구에 덮이지 않고 Guardrail 배지로 표시된다.
        gaining_rows = [_row(start + timedelta(days=i), round(82.0 + 0.08 * i, 2)) for i in range(41)]
        gaining_summary = sync_garmin.build_summary(gaining_rows, cfg)
        page2 = self.open_page(
            "steady",
            intercept=[
                ("**/garmin-weight/data/summary.json*", lambda r: r.fulfill(json=gaining_summary)),
                ("**/garmin-weight/config.json*", lambda r: r.fulfill(json=cfg)),
            ],
        )
        self.assertEqual("체중 증가 주의", page2.text_content("#insightTag").strip())
        self.assertIn("늘고 있어", page2.text_content("#insightHeadline") + " " + page2.text_content("#insightLines"))
        self.assertFalse(page2.locator("#milestoneSteps").is_hidden())

    def test_hero_falls_back_to_config_goal_before_summary_resync(self) -> None:
        """요약에 목표·BMI가 아직 비어 있어도 config.json에 값이 있으면 hero의 목표까지·BMI·진행률을 계산해 표시한다."""
        start = date(2030, 1, 1)
        rows = [_row(start + timedelta(days=i), round(85.0 - 0.1 * i, 2)) for i in range(40)]
        stale_summary = sync_garmin.build_summary(rows, {})
        self.assertIsNone(stale_summary["goal"]["remainingKg"])
        self.assertIsNone(stale_summary["current"]["bmi"])
        cfg = {
            "heightCm": 171,
            "startWeightKg": 85.0,
            "checkpointWeightKg": 78.0,
            "targetWeightKg": 72.0,
            "extendedTargetWeightKg": 68.0,
        }
        page = self.open_page(
            "steady",
            intercept=[
                ("**/garmin-weight/data/summary.json*", lambda r: r.fulfill(json=stale_summary)),
                ("**/garmin-weight/config.json*", lambda r: r.fulfill(json=cfg)),
            ],
        )
        expected_rem = stale_summary["current"]["weightEwmaKg"] - 72.0
        self.assertEqual(f"{expected_rem:.1f} kg", page.text_content("#toTarget").strip())
        self.assertIn("중간까지", page.text_content("#toTargetSub"))
        self.assertNotEqual("–", page.text_content("#bmiValue").strip())
        self.assertNotEqual("", page.text_content("#bmiLabel").strip())
        self.assertEqual("목표 72.0 kg", page.text_content("#heroProgressTarget").strip())
        self.assertNotEqual("–", page.text_content("#goalProgressBig").strip())
        self.assertFalse(page.locator("#heroCheckpointPin").is_hidden())

    def test_inbody_calibration_and_raw_toggle(self) -> None:
        """인바디 기록이 열리면 체성분 차트·요약·감량 구성이 인바디 보정 기준으로 전환되고 Garmin 원본 토글로 비교할 수 있다."""
        notes = [
            {"id": 1, "date": "2030-01-20", "title": "인바디", "content": "체중 89.0kg / 골격근 31.0kg / 체지방 29.0kg / 체지방률 32.6% / 내장지방 11"},
            {"id": 2, "date": "2030-03-10", "title": "인바디", "content": "체중 86.0kg / 골격근 31.2kg / 체지방 26.0kg / 체지방률 30.2% / 내장지방 9"},
        ]
        page = self.open_notes_page("rich", notes)

        # 잠금 해제 전에는 토글이 숨겨져 있고 Garmin 원본 수치가 표시된다.
        self.assertTrue(page.locator("#bodyCompModeToggle").is_hidden())
        self.assertTrue(page.locator("#bodyCompAnchorLegend").is_hidden())
        raw_muscle = page.text_content("#muscleMass").strip()
        raw_visceral = page.text_content("#visceralFat").strip()
        self.assertEqual("12", raw_visceral)

        # 비공개 기록 잠금 해제 -> 인바디 보정 모드로 자동 전환
        page.locator("#privateLog summary").click()
        self.unlock_notes(page)
        page.wait_for_selector("#bodyCompModeToggle:not([hidden])", timeout=20000)

        cal_facts = page.evaluate("""() => {
          const chart = Chart.getChart(document.getElementById('bodyCompChart'));
          const muscleData = chart.data.datasets[0]?.data || [];
          return {
            badgeText: document.getElementById('bodyCompCalibratedBadge').textContent.trim(),
            badgeHidden: document.getElementById('bodyCompCalibratedBadge').hidden,
            estimatedHidden: document.getElementById('bodyCompEstimatedBadge').hidden,
            anchorLegendHidden: document.getElementById('bodyCompAnchorLegend').hidden,
            muscle: document.getElementById('muscleMass').textContent.trim(),
            visceral: document.getElementById('visceralFat').textContent.trim(),
            calNoteHidden: document.getElementById('calcBasisCalibrationNote').hidden,
            anchorCount: muscleData.filter((p) => p.inbodyAnchor).length,
            readout: document.getElementById('bodyCompReadout').textContent,
          };
        }""")
        self.assertFalse(cal_facts["badgeHidden"])
        self.assertEqual("인바디 2회 보정", cal_facts["badgeText"])
        self.assertFalse(cal_facts["estimatedHidden"], "추정한 날이 섞이면 보정 모드에서도 알린다")
        self.assertFalse(cal_facts["anchorLegendHidden"])
        self.assertFalse(cal_facts["calNoteHidden"])
        self.assertEqual(2, cal_facts["anchorCount"])
        self.assertEqual("9", cal_facts["visceral"])
        self.assertNotEqual(raw_muscle, cal_facts["muscle"])
        self.assertAlmostEqual(31.2, float(cal_facts["muscle"]), delta=0.4)
        self.assertIn("인바디", cal_facts["readout"])

        # Garmin 원본 토글 클릭 -> 원본 수치와 배지로 복귀
        page.click(".seg-btn[data-bodycomp-mode='raw']")
        self.assertEqual(raw_muscle, page.text_content("#muscleMass").strip())
        self.assertEqual(raw_visceral, page.text_content("#visceralFat").strip())
        self.assertTrue(page.locator("#bodyCompAnchorLegend").is_hidden())
        self.assertTrue(page.evaluate("document.getElementById('calcBasisCalibrationNote').hidden"))
        self.assertEqual("체지방 일부 추정", page.text_content("#bodyCompEstimatedBadge").strip())
        self.assertTrue(page.locator("#bodyCompCalibratedBadge").is_hidden())

        # 다시 인바디 보정으로 복귀 후 잠그기 -> 토글 숨김 및 원본 복귀
        page.click(".seg-btn[data-bodycomp-mode='calibrated']")
        self.assertEqual("인바디 2회 보정", page.text_content("#bodyCompCalibratedBadge").strip())
        page.click("#privateLogLock")
        self.assertTrue(page.locator("#bodyCompModeToggle").is_hidden())
        self.assertEqual(raw_muscle, page.text_content("#muscleMass").strip())
        self.assertEqual(raw_visceral, page.text_content("#visceralFat").strip())


    # --- 인바디 보정 바로잡기(2026-12-22). 자료는 지어낸 90일(2030-01-01 ~ 03-31)이다 ---

    @staticmethod
    def inbody_record(day: str, weight: float, muscle: float, fat: float, visceral: int | None = 11) -> dict:
        return {"date": day, "device": None, "weightKg": weight, "skeletalMuscleKg": muscle, "bodyFatKg": fat,
                "bodyFatPct": round(fat / weight * 100, 1), "visceralFat": visceral, "bmrKcal": None}

    def open_with_inbody(self, records: list, width: int = 390, baseline: str = "2029-12-29"):
        case = {"summary": rich_summary(), "today": "2030-03-31",
                "notes": [{"id": 1, "date": "2030-02-01", "title": "기록", "content": "산책"}]}
        page = self.open_vault_page(case, width=width, inbody={"v": 1, "baseline": baseline, "records": records})
        self.wait_for_inbody(page)
        return page

    def wait_for_inbody(self, page) -> None:
        page.wait_for_selector("#inbodyPanel:not([hidden])", state="attached", timeout=20000)
        page.wait_for_function("window.Chart && Chart.getChart('bodyCompChart')", timeout=20000)
        # 차트와 그 위의 값은 인바디가 온 다음 화면에서 그린다. 카드가 보인 바로 그때 읽으면 보정 전 값이다.
        page.evaluate("() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))")

    BODY_FACTS_JS = """() => {
      const text = (id) => document.getElementById(id).textContent.replace(/\\s+/g, ' ').trim();
      const shown = (id) => !document.getElementById(id).hidden;
      const chart = Chart.getChart('bodyCompChart');
      return {
        calibrated: shown('bodyCompCalibratedBadge') ? text('bodyCompCalibratedBadge') : null,
        estimated: shown('bodyCompEstimatedBadge') ? text('bodyCompEstimatedBadge') : null,
        toggle: shown('bodyCompModeToggle'), title: text('lossBreakdownTitle'), verdict: text('lossBreakdownVerdict'),
        guard: shown('activityGuardBadge'), visceral: text('visceralFat'), muscle: text('muscleMass'), fat: text('bodyFatKg'),
        from: GWAppHelpers.dayIso(chart.scales.x.min), to: GWAppHelpers.dayIso(chart.scales.x.max),
        anchors: chart.data.datasets[0].data.filter((p) => p.inbodyAnchor).length, readout: text('bodyCompReadout'),
      };
    }"""

    def test_old_inbody_records_stay_out_of_the_chart_and_the_breakdown(self) -> None:
        old = [self.inbody_record("2026-03-01", 82.0, 33.5, 18.0, visceral=7), self.inbody_record("2028-05-01", 88.0, 33.0, 24.0, visceral=8)]
        recent = [self.inbody_record(day, w, m, f, visceral=None) for day, w, m, f in
                  (("2029-12-29", 90.6, 31.2, 28.0), ("2030-02-10", 87.8, 31.1, 25.6), ("2030-03-20", 85.6, 31.0, 23.8))]
        page = self.open_with_inbody([*old, *recent])
        page.click(".pill-btn[data-range='all']")
        facts = page.evaluate(self.BODY_FACTS_JS)
        self.assertEqual(("2029-12-29", "2030-03-31"), (facts["from"], facts["to"]), "기준 기록은 남고 옛 기록은 빠진다")
        self.assertEqual("인바디 3회 보정", facts["calibrated"])
        self.assertEqual(3, facts["anchors"])
        self.assertEqual("12", facts["visceral"], "옛 기록의 내장지방을 지금 값으로 쓰지 않는다")
        self.assertRegex(facts["title"], r"^빠진 \d+\.\d kg의 구성$")
        self.assertEqual("지방 위주로 잘 빠지고 있습니다.", facts["verdict"])
        self.assertFalse(facts["guard"])

        # 원본과 총감량이 같다(둘 다 추세 체중). 인바디 카드의 이전 측정 표는 그대로다.
        page.click(".seg-btn[data-bodycomp-mode='raw']")
        self.assertEqual(facts["title"], page.evaluate(self.BODY_FACTS_JS)["title"])
        self.assertEqual("이전 측정 2회 · 2026–2028", page.text_content(".inbody-earlier summary"))
        self.assertIn("3회 측정", page.text_content("#inbodyEyebrow"))

    def test_only_old_inbody_records_show_the_garmin_numbers(self) -> None:
        page = self.open_with_inbody([self.inbody_record("2028-05-01", 88.0, 33.0, 24.0)], baseline="2028-01-01")
        facts = page.evaluate(self.BODY_FACTS_JS)
        self.assertIsNone(facts["calibrated"])
        self.assertFalse(facts["toggle"])
        self.assertEqual("체지방 일부 추정", facts["estimated"])
        self.assertEqual((js_fixed(34.82), 0), (facts["muscle"], facts["anchors"]))
        self.assertTrue(page.evaluate("document.getElementById('calcBasisCalibrationNote').hidden"))

    def test_estimated_days_are_named_in_the_calibrated_readout(self) -> None:
        page = self.open_with_inbody([self.inbody_record("2030-02-10", 87.8, 31.1, 25.6)])
        facts = page.evaluate(self.BODY_FACTS_JS)
        self.assertEqual("체지방 일부 추정", facts["estimated"])
        # 마지막 날(03-31)은 실측이고 그 앞날은 추정이다.
        self.assertIn("인바디 보정", facts["readout"])
        self.assertNotIn("추정", facts["readout"])
        seen = page.evaluate("""async () => {
          const chart = Chart.getChart('bodyCompChart');
          const box = chart.canvas.getBoundingClientRect();
          const x = box.left + chart.scales.x.getPixelForValue(GWAppHelpers.dayNumber('2030-03-01'));
          chart.canvas.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: box.top + box.height / 2, pointerType: 'mouse', bubbles: true }));
          for (let i = 0; i < 3; i += 1) await new Promise((done) => requestAnimationFrame(done));
          return document.getElementById('bodyCompReadout').textContent;
        }""")
        self.assertIn("인바디 보정", seen)
        self.assertIn("추정", seen)

    def test_muscle_drop_warning_does_not_depend_on_the_range(self) -> None:
        page = self.open_page("slow_muscle_drop")
        for days in ("30", "90", "all"):
            with self.subTest(range=days):
                page.click(f".pill-btn[data-range='{days}']")
                self.assertEqual("최근 8주 동안 골격근이 계속 줄었습니다. 활동량과 단백질 섭취를 점검해 보세요.", page.text_content("#lossBreakdownVerdict"))
                self.assertEqual("warn", page.get_attribute("#lossBreakdownVerdict", "data-tone"))
                self.assertTrue(page.locator("#activityGuardBadge").is_visible())
        basis = page.text_content("#calcBasisDetails")
        self.assertIn("28일 간격으로 두 번 이어서 0.2 kg 넘게", basis)
        self.assertNotIn("0.1 kg 이상", basis)

    def test_locking_clears_the_body_composition_numbers(self) -> None:
        page = self.open_with_inbody([self.inbody_record("2030-01-20", 88.9, 31.2, 26.9), self.inbody_record("2030-03-20", 85.6, 31.0, 23.8)])
        before = page.evaluate(self.BODY_FACTS_JS)
        self.assertEqual("인바디 2회 보정", before["calibrated"])
        self.lock(page)
        left = page.evaluate("""() => {
          const read = (id) => { const el = document.getElementById(id); return `${el.textContent} ${el.getAttribute('aria-label') || ''}`; };
          const ids = ['muscleMass', 'muscleMassDelta', 'bodyFatKg', 'bodyFatKgDelta', 'bodyFat', 'bodyFatDelta', 'visceralFat', 'bodyCompReadout',
            'bodyCompChart', 'bodyCompCalibratedBadge', 'lossBreakdownTitle', 'lossBreakdownBar', 'lossBreakdownLegend', 'lossBreakdownVerdict', 'inbodyPanel'];
          return Object.fromEntries(ids.map((id) => [id, read(id)]).filter(([, text]) => /\\d/.test(text)));
        }""")
        self.assertEqual({}, left)
        self.assertEqual("", page.text_content("#lossBreakdownVerdict"))
        self.assertTrue(page.evaluate("document.getElementById('activityGuardBadge').hidden && document.getElementById('bodyCompModeToggle').hidden"))

        self.unlock(page)
        self.wait_for_inbody(page)
        page.wait_for_function("!document.getElementById('bodyCompCalibratedBadge').hidden", timeout=20000)
        self.assertEqual(before, page.evaluate(self.BODY_FACTS_JS))

    # --- 받는 양과 다시 그리기(2026-12-22) ---

    def test_data_is_asked_for_at_one_address_with_revalidation(self) -> None:
        page = self.open_vault_page(self.late_case(), inbody=INBODY_FILE, init="""
          window.__fetched = [];
          const realFetch = window.fetch;
          window.fetch = (url, options) => {
            if (/garmin-weight|config\\.json|inbody/.test(url)) window.__fetched.push([String(url).split('/').pop(), options?.cache]);
            return realFetch(url, options);
          };""")
        page.wait_for_selector("#inbodyPanel:not([hidden])", state="attached", timeout=20000)
        page.click("#reloadBtn")
        page.wait_for_function("!document.querySelector('.app').dataset.busy", timeout=10000)
        page.wait_for_load_state("networkidle")
        self.assertEqual({(name, "no-cache") for name in ("summary.json", "config.json", "private.enc.json", "inbody.enc.json")},
                         {tuple(asked) for asked in page.evaluate("window.__fetched")})

    def test_charts_are_redrawn_once_per_frame(self) -> None:
        page = self.open_vault_page(self.late_case(), inbody=INBODY_FILE, init=CHART_UPDATES_JS)
        self.wait_for_chart(page, "dose")
        self.wait_for_inbody(page)
        page.wait_for_load_state("networkidle")
        page.evaluate(TWO_FRAMES_JS)
        repeated = page.evaluate("""() => {
          const seen = {};
          for (const { id, frame } of window.__updates) seen[`${id}@${frame}`] = (seen[`${id}@${frame}`] || 0) + 1;
          return Object.entries(seen).filter(([, count]) => count > 1);
        }""")
        self.assertEqual([], repeated, "opening the page")

        # 한꺼번에 온 소식은 차트마다 한 번으로 모은다.
        counts = page.evaluate("""async (frames) => {
          window.__updates.length = 0;
          for (let i = 0; i < 3; i += 1) { window.__resend(); document.fonts.dispatchEvent(new Event('loadingdone')); }
          await eval(frames)();
          return window.__updates.map((u) => u.id).sort();
        }""", TWO_FRAMES_JS)
        self.assertEqual(["bodyCompChart", "forecastChart", "weightChart"], counts)

        # 사용자가 누른 것은 다음 화면을 기다리지 않는다.
        now = page.evaluate("""() => {
          const out = [];
          for (const target of ["[data-chart-mode='daily']", "[data-range='30']", "[data-scenario='optimistic']"]) {
            window.__updates.length = 0;
            document.querySelector(target).click();
            out.push([...new Set(window.__updates.map((u) => u.id))].sort());
          }
          return [document.getElementById('weightChart').dataset.chartMode, out];
        }""")
        self.assertEqual(["daily", [["weightChart"], ["bodyCompChart", "weightChart"], ["forecastChart", "weightChart"]]], now)

    def test_locking_drops_a_waiting_redraw(self) -> None:
        page = self.open_vault_page(self.late_case(), inbody=INBODY_FILE, init=CHART_UPDATES_JS)
        self.wait_for_chart(page, "dose")
        self.wait_for_inbody(page)
        left = page.evaluate("""async (frames) => {
          window.__resend();
          document.fonts.dispatchEvent(new Event('loadingdone'));
          window.__updates.length = 0;
          window.dispatchEvent(new CustomEvent('vault:change', { detail: { type: 'lock' } }));
          document.fonts.dispatchEvent(new Event('loadingdone'));
          await eval(frames)();
          const charts = ['weightChart', 'bodyCompChart', 'forecastChart'].filter((id) => Chart.getChart(id));
          return [document.querySelector('.app').dataset.state, document.querySelector('.app').dataset.chart || null, charts, window.__updates];
        }""", TWO_FRAMES_JS)
        self.assertEqual(["locked", None, [], []], left)
        self.assertEqual(page.locked_traces, page.evaluate(PRIVATE_TRACES_JS))

    def test_data_that_arrives_in_a_hidden_tab_is_on_the_chart_when_it_is_shown(self) -> None:
        page = self.open_vault_page(self.late_case(), hold=True, init=HIDDEN_TAB_JS + CHART_UPDATES_JS)
        self.wait_for_chart(page, "weekly")
        page.evaluate("window.__setHidden(true)")
        page.release_private()
        page.wait_for_selector("#doseTab:not([hidden])", state="attached", timeout=10000)
        shown = page.evaluate("""async (frames) => {
          window.__setHidden(false);
          await eval(frames)();
          return [document.getElementById('weightChart').dataset.chartMode, Boolean(Chart.getChart('weightChart').$gwDose)];
        }""", TWO_FRAMES_JS)
        self.assertEqual(["dose", True], shown)

        # 그리기를 기다리는 사이에 탭을 숨겨도 마찬가지다.
        drawn = page.evaluate("""() => {
          window.__updates.length = 0;
          window.__resend();
          const before = window.__updates.length;
          window.__setHidden(true);
          return [before, window.__updates.map((u) => u.id).sort()];
        }""")
        self.assertEqual([0, ["bodyCompChart", "weightChart"]], drawn)

    def test_locking_leaves_no_number_on_the_whole_page(self) -> None:
        number = re.compile(r"\d+(?:[.,]\d+)*")

        def numbers(texts: list) -> set:
            return {found for _, text in texts for found in number.findall(text)}

        rich = {"summary": with_sync(rich_summary(), 2), "today": "2030-03-31",
                "notes": [{"id": 1, "date": "2030-02-01", "title": "기록", "content": "산책"}]}
        inbody = {"v": 1, "baseline": "2029-12-29", "records": [
            self.inbody_record("2030-01-20", 88.9, 31.2, 26.9), self.inbody_record("2030-03-20", 85.6, 31.0, 23.8)]}
        for name, case, records in (("dose", self.late_case(), INBODY_FILE), ("rich", rich, inbody)):
            with self.subTest(case=name):
                page = self.open_vault_page(case, inbody=records)
                never_opened = numbers(page.locked_texts)
                self.wait_for_inbody(page)
                page.wait_for_function("document.querySelector('.app').dataset.chart === 'drawn'", timeout=20000)
                page.wait_for_load_state("networkidle")
                page.click(".scenario[data-scenario='optimistic']")
                page.click(".pill-btn[data-range='180']")
                page.evaluate(TWO_FRAMES_JS)
                opened = page.evaluate(PAGE_TEXTS_JS)
                private = numbers(opened) - never_opened
                self.assertGreater(len(private), 60)
                self.lock(page)
                page.evaluate(TWO_FRAMES_JS)
                left = [[where, text] for where, text in page.evaluate(PAGE_TEXTS_JS) if set(number.findall(text)) - never_opened]
                self.assertEqual([], left)

                # 다시 열면 고른 기간과 시나리오까지 잠그기 전과 같다.
                self.unlock(page)
                self.wait_for_inbody(page)
                page.wait_for_function("document.querySelector('.app').dataset.chart === 'drawn'", timeout=20000)
                page.wait_for_load_state("networkidle")
                page.evaluate(TWO_FRAMES_JS)
                self.assertEqual(opened, page.evaluate(PAGE_TEXTS_JS))

    def test_body_composition_card_fits_every_width_when_calibrated(self) -> None:
        page = self.open_with_inbody([self.inbody_record("2030-01-20", 88.9, 31.2, 26.9), self.inbody_record("2030-03-20", 85.6, 31.0, 23.8)])
        for width in (320, 390, 768, 1280):
            with self.subTest(width=width):
                page.set_viewport_size({"width": width, "height": 900})
                self.assertLessEqual(page.evaluate("document.documentElement.scrollWidth - window.innerWidth"), 0)
                self.assertEqual([], page.evaluate("""() => {
                  const card = document.querySelector('.bodycomp-card').getBoundingClientRect();
                  return [...document.querySelectorAll('.bodycomp-card .card-head *')].filter((el) => el.offsetWidth && el.getBoundingClientRect().right > card.right).map((el) => el.id || el.className);
                }"""))


def shard_of(names: list[str], shard: str) -> list[str]:
    """"2/2"처럼 적은 묶음에 들어가는 테스트 이름. 이름순으로 번갈아 나누므로 새 테스트도 어느 한쪽에 들어간다."""
    match = re.fullmatch(r"(\d+)/(\d+)", shard)
    index, total = (int(match[1]), int(match[2])) if match else (0, 0)
    if not 1 <= index <= total:
        raise ValueError(f"GARMIN_BROWSER_SHARD must look like 1/2, not {shard!r}")
    return sorted(names)[index - 1::total]


def load_tests(loader: unittest.TestLoader, tests: unittest.TestSuite, pattern: str | None) -> unittest.TestSuite:
    """GARMIN_BROWSER_SHARD가 있으면 그 묶음만 돌린다(CI가 둘로 나눠 나란히 돌린다). 없으면 전부다."""
    shard = os.getenv("GARMIN_BROWSER_SHARD")
    if not shard:
        return tests
    names = shard_of(loader.getTestCaseNames(GarminWeightBrowserTests), shard)
    return unittest.TestSuite(GarminWeightBrowserTests(name) for name in names)


if __name__ == "__main__":
    unittest.main()
