"""garmin-weight 페이지 표시 회귀 테스트 (로컬 서버 + 결정적 요약 픽스처).

요약은 sync_garmin.build_summary로 합성 행에서 만든다. 실제 data/ 파일은 읽지 않는다.
Playwright가 없으면 건너뛴다. GARMIN_REQUIRE_BROWSER_TESTS=1이면 건너뛰지 않고 실패한다(CI).
"""
from __future__ import annotations

import functools
import http.server
import importlib.util
import json
import os
import shutil
import sys
import threading
import unittest
from datetime import date, datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal
from math import sin
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PAGE = "/garmin-weight/index.html"
TARGET_KG = 78.0

_spec = importlib.util.spec_from_file_location("sync_garmin_for_browser", ROOT / "garmin-weight" / "scripts" / "sync_garmin.py")
sync_garmin = importlib.util.module_from_spec(_spec)
assert _spec.loader is not None
sys.modules[_spec.name] = sync_garmin
_spec.loader.exec_module(sync_garmin)

_private_spec = importlib.util.spec_from_file_location("private_log_for_browser", ROOT / "garmin-weight" / "scripts" / "private_log.py")
private_log = importlib.util.module_from_spec(_private_spec)
assert _private_spec.loader is not None
_private_spec.loader.exec_module(private_log)
PRIVATE_KEY = "browser-test-passphrase"


def _row(day: date, weight: float | None) -> dict:
    return {
        "date": day.isoformat(), "weight_kg": weight, "weight_measure_count": 1 if weight is not None else 0,
        "exercise_minutes": 30, "exercise_calories": 250 + (day.day % 5) * 40, "activity_count": 1,
        "steps": 7000, "sleep_hours": None, "resting_hr": 60, "visceral_fat": 20, "metabolic_age": None,
        "body_fat_percent": 29.0,
    }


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
    return sync_garmin.build_summary(rows, {"targetWeightKg": TARGET_KG})


def long_summary() -> dict:
    """150일. 모든 백테스트 기간(84일 포함)에 표본이 20개 넘게 나온다."""
    start = date(2030, 1, 1)
    rows = [_row(start + timedelta(days=i), round(86.0 - 0.015 * i + 0.3 * sin(i * 1.7), 2) if i % 4 else None)
            for i in range(150)]
    return sync_garmin.build_summary(rows, {"targetWeightKg": TARGET_KG})


def warming_up_summary() -> dict:
    start = date(2030, 1, 1)
    return sync_garmin.build_summary([_row(start + timedelta(days=i), 84.0 - i * 0.05) for i in range(9)], {"targetWeightKg": TARGET_KG})


def years_summary() -> dict:
    """400일(2029-10-01 ~ 2030-11-04). 해가 바뀌고, 전체 보기에서 예측 12주(2031-01-27까지)가 모두 나온다."""
    start = date(2029, 10, 1)
    rows = [_row(start + timedelta(days=i), round(88.0 - 0.008 * i + 0.3 * sin(i * 1.7), 2) if i % 4 else None)
            for i in range(400)]
    return sync_garmin.build_summary(rows, {"targetWeightKg": TARGET_KG})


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


WEEK_STATES = {"fast": "빠름", "ok": "적정", "flat": "정체 수준", "gain": "증가", "unknown": "측정 부족"}


def weekly_expectation(summary: dict) -> dict:
    """주간 감량률 패널에 나와야 할 글자와 막대 위치를 페이지 코드와 따로 계산한다.

    기준은 사용자가 정한 값이다(2026-12-03): 추세 체중의 7일 변화가 체중의 1%를 넘으면 빠름, 0.25% 미만이 3주
    이어지면 정체, 측정이 3회에 못 미치는 주는 판정에 쓰지 않는다. 막대의 가로축은 감량률 −0.5%~1.5%다.
    """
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
            break  # 기록이 시작되기 전의 주는 줄이 없다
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
  const box = panel.getBoundingClientRect();
  return { hidden: panel.hidden, rows, verdict: [verdict.dataset.tone, verdict.textContent],
           note: document.getElementById('weeklyNote').textContent, bottom: box.bottom, height: box.height,
           gridTop: document.querySelector('.dashboard-grid').getBoundingClientRect().top,
           brief: document.getElementById('privateBrief').hidden };
}"""


def js_fixed(value: float, digits: int = 1) -> str:
    """JavaScript의 Number.prototype.toFixed와 같은 글자. 딱 중간인 값(84.25)은 큰 쪽(84.3)으로 간다.

    파이썬의 f"{84.25:.1f}"는 짝수 쪽(84.2)으로 가서 화면의 글자와 다르다.
    """
    return str(Decimal(value).quantize(Decimal(1).scaleb(-digits), rounding=ROUND_HALF_UP))


def patched(summary: dict, *, scenario_values: float | None = None, long_range: str | None = None,
            eta: tuple[int, str] | None = None, blended: float | None = None) -> dict:
    """요약의 사본에서 화면이 읽는 값 몇 개만 바꾼다(백엔드로는 만들기 번거로운 상태를 그리기 위한 것)."""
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
        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(QuietHandler, directory=str(ROOT)))
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        steady = steady_summary()
        cls.summaries = {
            "steady": with_sync(steady, 2),
            "late": with_sync(steady, 30),
            "partial": with_sync(steady, 2, ("get_body_composition",)),
            "stale": steady_summary(unmeasured_tail_days=5),  # sync 블록이 없는 예전 요약: generatedAt을 쓴다
            "warming": warming_up_summary(),
            "long": with_sync(long_summary(), 2),
            "years": with_sync(years_summary(), 2),
            "muscle": with_sync(steady_summary(muscle=True), 2),
            "losing": with_sync(losing_summary(), 2),
            "fast": with_sync(losing_summary(1.3), 2),
        }
        long = cls.summaries["long"]
        cls.summaries.update({
            "empty": sync_garmin.build_summary([], {"targetWeightKg": TARGET_KG}),
            "reached": with_sync(reached_summary(), 2),
            "stray": with_sync(stray_summary(), 2),
            "equal": patched(long, scenario_values=78.0, long_range="ok"),
            "longworse": patched(long, long_range="worse_than_flat", eta=(400, "2031-07-05")),
            "zero": patched(cls.summaries["steady"], blended=0.001),
            # 문구가 가장 길어지는 경우: 수집이 늦고, 일부 항목이 실패했고, 측정이 며칠 없고, 3개월 값이 장기 추정이다.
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
        """fixture 요약으로 페이지를 연다. summary_status가 200이 아니면 요약 요청이 그 상태로 실패한다.

        intercept는 (주소 패턴, 처리 함수) 목록이다. 처리 함수가 요청을 끝내지 않고 돌아가면 그 요청은 응답 없이
        기다린다(느린 CDN). 그런 요청이 있으면 load 이벤트가 오지 않으므로 wait_until="domcontentloaded"로 연다.
        expect_chart가 거짓이면 차트가 그려질 때까지 기다리지 않는다.

        돌려주는 page에는 server가 붙는다: server["status"]와 server["payload"]를 바꾸면 다음 요청부터 응답이 바뀌고,
        server["requests"]는 요약 요청 수다.
        """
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
        page.route("**/garmin-weight/config.json*", lambda r: r.fulfill(json={"targetWeightKg": TARGET_KG}))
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

    def test_prediction_guard_follows_confidence(self) -> None:
        self.assertNotEqual("low", self.summaries["steady"]["modelDiagnostics"]["confidence"]["level"])
        page = self.open_page("steady")
        self.assertFalse(page.locator("#predictionGuard").is_visible())

        page = self.open_page("warming")
        self.assertTrue(page.locator("#predictionGuard").is_visible())
        self.assertIn("추세 판단 중", page.locator("#predictionGuardText").text_content())
        self.assertEqual("추세 판단 중", page.locator("#statusBadge").text_content().strip())

    def test_chart_uses_page_legend_and_target_line(self) -> None:
        page = self.open_page("steady")
        facts = page.evaluate(f"""() => {{
          const norm = {NORMALIZE_COLOR_JS};
          const chart = Chart.getChart(document.getElementById('weightChart'));
          const ds = Object.fromEntries(chart.data.datasets.map(d => [d.label, norm(d.borderColor)]));
          const swatch = (cls) => norm(getComputedStyle(document.querySelector(cls)).borderTopColor);
          return {{
            legend: chart.options.plugins.legend.display,
            target: chart.options.plugins.targetLine.value,
            plugin: chart.config.plugins.some(p => p.id === 'targetLine'),
            ds,
            trendSwatch: swatch('.panel-head-legend-swatch--trend'),
            forecastSwatch: swatch('.panel-head-legend-swatch--forecast'),
            mobileTrendSwatch: swatch('.chart-legend-swatch--trend'),
            // 선 데이터셋의 견본은 선 모양(투명 배경 + 2px 위 테두리)이어야 한다. 기본 견본(짙은 10×10 네모)에 덮이면 안 된다.
            lineSwatches: [...document.querySelectorAll(
              '.panel-head-legend-swatch--trend, .panel-head-legend-swatch--forecast, .panel-head-legend-swatch--target,' +
              '.chart-legend-swatch--trend, .chart-legend-swatch--forecast, .chart-legend-swatch--target')]
              .map(n => {{ const cs = getComputedStyle(n); return cs.backgroundColor + ' ' + cs.borderTopWidth; }}),
            firstTick: chart.scales.x.ticks[0]?.label,
          }};
        }}""")
        self.assertIs(False, facts["legend"])
        self.assertEqual(TARGET_KG, facts["target"])
        self.assertTrue(facts["plugin"])
        self.assertEqual(facts["ds"]["추세"], facts["trendSwatch"])
        self.assertEqual(facts["ds"]["추세"], facts["mobileTrendSwatch"])
        self.assertEqual(facts["ds"]["예측"], facts["forecastSwatch"])
        self.assertEqual(["rgba(0, 0, 0, 0) 2px"] * 6, facts["lineSwatches"])
        self.assertRegex(facts["firstTick"], r"^\d{1,2}/\d{1,2}$")
        self.assertNotIn("14일 평균", facts["ds"], "14-day average is off by default, matching the HTML chip")

    def test_no_horizontal_overflow(self) -> None:
        # busy는 동기화 표시와 시나리오 안내 문구가 가장 길어지는 요약이다.
        for fixture in ("steady", "busy"):
            for width in (320, 344, 360, 390, 1440):
                with self.subTest(fixture=fixture, width=width):
                    page = self.open_page(fixture, width=width)
                    page.evaluate("document.querySelector('.details-panel').open = true")
                    overflow = page.evaluate("document.documentElement.scrollWidth - window.innerWidth")
                    self.assertLessEqual(overflow, 0)

    def test_insight_is_not_repeated(self) -> None:
        lines = self.summaries["steady"]["insight"]["lines"]
        self.assertGreaterEqual(len(lines), 2, "fixture should produce two insight sentences")
        page = self.open_page("steady")
        self.assertEqual(lines[0], page.locator("#insightHeadline").text_content())
        self.assertNotIn(lines[0], page.locator("#insightLines").text_content())

    def test_stale_measurement_is_marked(self) -> None:
        page = self.open_page("stale")
        dot = page.evaluate(f"""() => ({NORMALIZE_COLOR_JS})(getComputedStyle(document.querySelector('#lastSync .sync-dot')).backgroundColor)""")
        expected = page.evaluate(f"({NORMALIZE_COLOR_JS})('#A0522D')")
        self.assertEqual(expected, dot)
        self.assertIn("마지막 측정 5일 전", page.locator("#lastSync .sync-text").text_content())
        self.assertEqual("5일 전", page.locator("#lastEntry").text_content())

    def sync_pill(self, page) -> dict:
        return page.evaluate(f"""() => ({{
          text: document.querySelector('#lastSync .sync-text').textContent,
          dot: ({NORMALIZE_COLOR_JS})(getComputedStyle(document.querySelector('#lastSync .sync-dot')).backgroundColor),
          title: document.getElementById('lastSync').getAttribute('title'),
          stale: ({NORMALIZE_COLOR_JS})('#A0522D'),
          warn: ({NORMALIZE_COLOR_JS})('#8B6F5E'),
        }})""")

    def test_sync_time_follows_last_successful_collection(self) -> None:
        fresh = self.sync_pill(self.open_page("steady"))
        self.assertNotIn("수집 없음", fresh["text"])
        self.assertNotIn(fresh["dot"], (fresh["stale"], fresh["warn"]))
        self.assertIsNone(fresh["title"])

        # 요약은 방금 만들었어도(generatedAt) 마지막 수집 성공이 30시간 전이면 경고한다.
        late = self.sync_pill(self.open_page("late"))
        self.assertIn("30시간째 수집 없음", late["text"])
        self.assertEqual(late["stale"], late["dot"])
        self.assertIn("마지막 수집 성공 후 30시간", late["title"])

    def test_partial_collection_is_marked(self) -> None:
        pill = self.sync_pill(self.open_page("partial"))
        self.assertEqual(pill["warn"], pill["dot"])
        self.assertIn("get_body_composition", pill["title"])
        self.assertNotIn("수집 없음", pill["text"])
        # 재검토 FE4: 점 색만으로는 거의 보이지 않고 터치 기기에는 툴팁이 없다. 글자로도 적는다.
        self.assertIn("일부 수집 실패(체성분)", pill["text"])
        self.assertNotIn("get_body_composition", pill["text"])
        self.assertNotIn("수집 실패", self.sync_pill(self.open_page("steady"))["text"])

    def test_model_audit_is_one_table_with_shared_samples(self) -> None:
        """P6(M1): 운영·섀도·Kalman·변화 없음이 같은 n으로 한 표에 나오고, '우세' 같은 서로 다른 판정 줄이 없다."""
        summary = self.summaries["long"]
        diag = summary["modelDiagnostics"]
        for width in (1440, 360):
            with self.subTest(width=width):
                page = self.open_page("long", width=width)
                table = page.evaluate("""() => {
                  const t = document.querySelector('#modelAudit table');
                  return { head: [...t.tHead.rows[0].cells].map(c => c.textContent),
                           rows: [...t.tBodies[0].rows].map(r => [...r.cells].map(c => c.textContent)),
                           text: document.getElementById('modelAudit').textContent,
                           overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
                }""")
                self.assertEqual(["모델", *(f"{h}일n={diag['backtestSampleCounts'][f'{h}d']}" for h in (7, 14, 28, 84))], table["head"])
                labels = [row[0] for row in table["rows"]]
                self.assertEqual("운영 · EWMA 혼합", labels[0])
                self.assertTrue(labels[1].startswith("섀도 · "), labels)
                self.assertEqual(["Kalman", "변화 없음"], labels[2:])
                current = [f"{diag['backtest'][h]['maeKg']:.2f}" for h in ("7d", "14d", "28d", "84d")]
                self.assertEqual(current, table["rows"][0][1:])
                flat = [f"{diag['modelAudit']['ewma_flat'][h]['maeKg']:.2f}" for h in ("7d", "14d", "28d", "84d")]
                self.assertEqual(flat, table["rows"][3][1:])
                self.assertNotIn("우세", table["text"])
                self.assertIn("예측은 운영 모델로 계산합니다", table["text"])
                self.assertLessEqual(table["overflow"], 0)

    def test_short_history_shows_dashes_not_numbers(self) -> None:
        page = self.open_page("steady")
        cells = page.evaluate("() => [...document.querySelectorAll('#modelAudit tbody tr:first-child td')].map(c => c.textContent)")
        self.assertEqual("–", cells[-1])  # 60일 이력에는 84일 표본이 없다

    def test_shortcuts_ignore_modifier_keys(self) -> None:
        page = self.open_page("steady")
        active = "document.querySelector('.seg-btn.is-active').dataset.range"
        page.keyboard.press("Control+1")
        self.assertEqual("60", page.evaluate(active))
        page.keyboard.press("1")
        self.assertEqual("30", page.evaluate(active))

    def test_sparkline_colors_follow_selection(self) -> None:
        page = self.open_page("steady")
        stroke = "(k) => document.querySelector(`.scenario-sparkline[data-spark='${k}'] polyline`).getAttribute('stroke')"
        self.assertEqual("#ffffff", page.evaluate(stroke, "base"))
        page.click(".scenario[data-scenario='optimistic']")
        self.assertEqual("#ffffff", page.evaluate(stroke, "optimistic"))
        self.assertNotEqual("#ffffff", page.evaluate(stroke, "base"))

    def test_time_axis_is_proportional(self) -> None:
        """P7(F3): 60일 보기에서 과거와 미래의 하루당 픽셀 수가 같다(주 단위 예측 점이 일 단위 실측 점과 같은 간격이 아니다)."""
        page = self.open_page("long")
        facts = page.evaluate("""() => {
          const chart = Chart.getChart(document.getElementById('weightChart'));
          const x = chart.scales.x;
          const pred = chart.data.datasets.find(d => d.label === '예측').data;
          const daily = chart.data.datasets.find(d => d.label === '실제').data;
          const perDay = (a, b) => (x.getPixelForValue(b.x) - x.getPixelForValue(a.x)) / (b.x - a.x);
          return { type: x.type, past: perDay(daily[0], daily[daily.length - 1]), future: perDay(pred[0], pred[pred.length - 1]),
                   predStep: pred[1].x - pred[0].x, span: x.max - x.min };
        }""")
        self.assertEqual("linear", facts["type"])
        self.assertAlmostEqual(facts["past"], facts["future"], places=6)
        self.assertEqual(7, facts["predStep"])
        self.assertEqual(60 + 28, facts["span"])  # 과거 60일 + 예측 4주(재검토 FE1)

    def test_scenarios_draw_their_own_curves(self) -> None:
        """P7(M6, F6): 카드 값 = 차트 선의 끝 값, 시나리오를 바꾸면 선과 띠가 그 시나리오 시계열로 바뀐다.

        카드는 3개월 값이다. 예측 12주가 모두 보이는 전체 보기에서 선의 끝과 같다.
        """
        summary = self.summaries["years"]
        scenarios = summary["predictions"]["scenarios"]
        page = self.open_page("years")
        page.click(".seg-btn[data-range='all']")
        line_end = "() => { const d = Chart.getChart(document.getElementById('weightChart')).data.datasets.find(d => d.label === '예측').data; return d[d.length - 1].y; }"
        upper_end = "() => { const d = Chart.getChart(document.getElementById('weightChart')).data.datasets.find(d => d.label === 'ciUpper').data; return d[d.length - 1].y; }"
        for key, card_id in (("base", "scenarioBase"), ("optimistic", "scenarioOpt"), ("conservative", "scenarioCon")):
            with self.subTest(scenario=key):
                page.click(f".scenario[data-scenario='{key}']")
                card = scenarios[key]["threeMonthWeightKg"]
                self.assertAlmostEqual(card, page.evaluate(line_end), delta=0.01)
                self.assertEqual(js_fixed(card), page.text_content(f"#{card_id}").strip())
                self.assertAlmostEqual(scenarios[key]["series"][-1]["upper80"], page.evaluate(upper_end), delta=0.01)
        sparks = page.evaluate("() => ['optimistic','base','conservative'].map(k => document.querySelector(`.scenario-sparkline[data-spark='${k}'] polyline`).getAttribute('points'))")
        self.assertEqual(3, len(set(sparks)), "each card draws its own curve")
        self.assertEqual(13, len(sparks[0].split()))
        # 60일 보기에서는 선이 4주에서 끝난다. 그 값도 같은 시나리오 시계열의 것이다(마지막에 고른 시나리오는 보수적).
        page.click(".seg-btn[data-range='60']")
        self.assertAlmostEqual(scenarios["conservative"]["series"][4]["valueKg"], page.evaluate(line_end), delta=0.01)
        self.assertAlmostEqual(scenarios["conservative"]["series"][4]["upper80"], page.evaluate(upper_end), delta=0.01)

    def test_eta_statuses_are_labelled(self) -> None:
        """도달일의 상태마다 화면에 나오는 글자. 예전 테스트는 헬퍼의 결과를 DOM에 넣고 다시 읽어서 화면을 거치지 않았다."""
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
            page.wait_for_function("(count) => !document.querySelector('.app').dataset.busy", arg=before, timeout=10000)
            self.assertEqual(before + 1, page.server["requests"])
            return page.text_content("#etaValue"), page.text_content("#etaSub")

        self.assertEqual(("2년 이후", "–"), show(etaStatus="beyond"))
        self.assertEqual(("감량 추세 아님", "–"), show(etaStatus="no_loss"))
        self.assertEqual(("계산 불가", "–"), show(etaStatus="unknown"))
        self.assertEqual(("도달", "–"), show(etaStatus="reached", etaDays=0))
        self.assertEqual(("5주 2일", "4/7"), show(etaStatus="date", etaDays=37, etaDate="2030-04-07"))
        self.assertEqual(("5주", "4/5 · 약 4~7주 범위"),
                         show(etaStatus="date", etaDays=35, etaDate="2030-04-05", etaRangeDays={"min": 28, "max": 49, "maxBeyond": False}))
        self.assertEqual(("5주", "4/5 · 약 5주~2년 이후 범위"),
                         show(etaStatus="date", etaDays=35, etaDate="2030-04-05", etaRangeDays={"min": 35, "max": None, "maxBeyond": True}))

    def test_page_works_without_the_chart_cdn(self) -> None:
        """P8(W1): CDN이 막혀도 5초 안에 숫자를 보여 주고, 차트 자리에 안내를 띄우며, 새로고침 버튼이 살아 있다."""
        import time
        started = time.monotonic()
        page = self.open_page("steady", block_cdn=True)
        elapsed = time.monotonic() - started
        self.assertLess(elapsed, 12)
        page.wait_for_function("document.querySelector('.app').dataset.chart === 'unavailable'", timeout=10000)
        # 투명도 전환(0.5초)이 끝날 때까지 기다린다.
        page.wait_for_function("getComputedStyle(document.querySelector('.app')).opacity === '1'", timeout=3000)
        facts = page.evaluate("""() => ({
          opacity: getComputedStyle(document.querySelector('.app')).opacity,
          notice: document.getElementById('chartNotice').hidden ? null : document.getElementById('chartNotice').textContent,
          weight: document.getElementById('currentWeight').textContent,
          reloadDisabled: document.getElementById('reloadBtn').disabled,
        })""")
        self.assertEqual("1", facts["opacity"])
        self.assertIn("차트 라이브러리를 불러오지 못했습니다", facts["notice"])
        self.assertNotEqual("–", facts["weight"])
        self.assertIs(False, facts["reloadDisabled"])

    def test_reload_keeps_the_page_visible(self) -> None:
        """P8(W1): 새로고침 때는 화면을 투명하게 가리지 않는다."""
        page = self.open_page("steady")
        page.evaluate("""() => { window.__states = []; new MutationObserver(() => window.__states.push(
            getComputedStyle(document.querySelector('.app')).opacity + '/' + document.querySelector('.app').dataset.state))
          .observe(document.querySelector('.app'), { attributes: true }); }""")
        page.click("#reloadBtn")
        page.wait_for_function("!document.querySelector('.app').dataset.busy && window.__states.length > 0")
        states = page.evaluate("window.__states")
        self.assertTrue(all(not s.endswith("/loading") for s in states), states)

    # --- 재검토 Q3: 화면 일관성 -----------------------------------------------------------

    def scenario_hint(self, page) -> dict:
        return page.evaluate("""() => {
          const hint = document.getElementById('scenariosHint');
          return { text: hint.textContent, caution: hint.classList.contains('is-caution'),
                   muted: document.querySelector('.scenarios').classList.contains('is-muted') };
        }""")

    def test_scenario_hint_follows_the_summary(self) -> None:
        """재검토 FE3: 안내 문구는 패널 머리에 있다. 예전에는 .scenarios 안에서 찾아 문구가 한 번도 바뀌지 않았다."""
        self.assertEqual("ok", self.summaries["long"]["modelDiagnostics"]["longRange"]["status"])
        cases = {
            "long": ("선택한 강도가 차트 예측선과 신뢰 띠에 반영됩니다", False, False),
            "warming": ("예측 신뢰도가 낮아 시나리오는 참고용입니다", True, True),
            "equal": ("시나리오 간 3개월 차이가 0.2kg 미만입니다", True, True),
            "longworse": ("3개월 값은 장기 추정입니다 · 84일 검증 오차 1.49kg, 변화 없음 가정 1.19kg", True, False),
            "steady": ("3개월 값은 장기 추정입니다 · 84일 검증 표본이 아직 모자랍니다", True, False),
            "empty": ("체중 기록이 쌓이면 시나리오를 보여 줍니다", True, True),
        }
        for fixture, (text, caution, muted) in cases.items():
            with self.subTest(fixture=fixture):
                hint = self.scenario_hint(self.open_page(fixture))
                self.assertEqual((text, caution, muted), (hint["text"], hint["caution"], hint["muted"]))

    def test_long_range_marker_sits_next_to_the_eta(self) -> None:
        """재검토 MD5: 신뢰도 등급이 높아도 3개월 값이 "변화 없음"보다 나쁘면 목표 도달일 옆에 표시한다."""
        marked = self.open_page("longworse")
        self.assertEqual("2031/7/5 · 장기 추정", marked.text_content("#etaSub"))  # 요약의 마지막 날은 2030년이다
        self.assertIn("84일 예측 오차", marked.text_content("#detailMae"))
        plain = self.open_page("long")
        self.assertNotIn("장기 추정", plain.text_content("#etaSub"))

    def test_small_labels_and_filled_bars(self) -> None:
        """재검토 FE7: 이름표가 값보다 크게 나오던 것, 비어 있던 품질 막대, 열어도 +이던 표식."""
        page = self.open_page("long")
        facts = page.evaluate("""() => {
          const px = (sel) => parseFloat(getComputedStyle(document.querySelector(sel)).fontSize);
          const toggle = () => getComputedStyle(document.querySelector('.details-summary-toggle'), '::before').content;
          const closed = toggle();
          document.querySelector('.details-panel').open = true;
          const fill = document.querySelector('.quality-bar-fill--accent');
          const track = fill.parentElement;
          return {
            eyebrow: px('.eyebrow'), title: px('.panel-title'), stripLabel: px('.model-strip-cell .label'),
            stripValue: px('#modelConfidence'), closed, open: toggle(),
            fillWidth: fill.getBoundingClientRect().width, trackWidth: track.clientWidth,
            titles: [...document.querySelectorAll('.panel-head')].map((head) => [
              head.querySelector('.eyebrow')?.textContent.trim(), head.querySelector('h2, h3, h4')?.textContent.trim()]),
            stepsUnit: document.querySelector('#stepsAvg').parentElement.querySelector('.tile-unit').textContent,
            fatDelta: document.getElementById('bodyFatDelta').textContent,
          };
        }""")
        self.assertLessEqual(facts["eyebrow"], 11)
        self.assertLess(facts["eyebrow"], facts["title"])
        self.assertLess(facts["stripLabel"], facts["stripValue"])
        self.assertEqual(('"+"', '"−"'), (facts["closed"], facts["open"]))
        pct = self.summaries["long"]["modelDiagnostics"]["dataQuality"]["recentCoveragePct"]
        self.assertAlmostEqual(pct / 100, facts["fillWidth"] / facts["trackWidth"], delta=0.02)
        for eyebrow, title in facts["titles"]:
            self.assertNotEqual(eyebrow, title)
        self.assertEqual("천 보 · 7일", facts["stepsUnit"])
        self.assertNotIn("30d", facts["fatDelta"])

    def test_coverage_dots_match_the_count(self) -> None:
        """재검토 MD6: 측정률 숫자와 점, 모델 줄의 측정률이 같은 창(완료된 날 30일)을 센다."""
        summary = self.summaries["stale"]  # 마지막 닷새는 측정이 없다
        coverage = summary["coverage"]
        self.assertEqual(30, coverage["last30Total"])
        page = self.open_page("stale")
        facts = page.evaluate("""() => ({
          dots: document.querySelectorAll('#summaryDots .dot-cell').length,
          filled: document.querySelectorAll('#summaryDots .dot-cell.has, #summaryDots .dot-cell.has-today').length,
          text: document.getElementById('summaryCoverageText').textContent,
          strip: document.getElementById('modelValidate').textContent,
          first: document.querySelector('#summaryDots .dot-cell').title,
        })""")
        self.assertEqual((30, coverage["last30Measured"]), (facts["dots"], facts["filled"]))
        self.assertEqual(f"{coverage['last30Measured']}/30", facts["text"])
        self.assertIn(f"측정 {coverage['last30Pct']:.0f}%", facts["strip"])
        self.assertTrue(facts["first"].startswith(coverage["windowStart"]))

    def test_weekly_change_near_zero_has_no_sign(self) -> None:
        page = self.open_page("zero")
        self.assertEqual("±0.00 kg/주", page.text_content("#heroWeeklyChange"))
        self.assertEqual(["−0.11", "+0.03", "±0.00", "±0.00", "–"],
                         page.evaluate("() => [0.11, -0.03, 0.004, -0.004, null].map((v) => window.GWAppHelpers.fmtWeekly(v))"))

    def test_empty_summary_says_there_are_no_records(self) -> None:
        """재검토 FE8: 자료가 0건이면 배지 "유지"와 0~1.0 눈금의 빈 차트가 나왔다."""
        page = self.open_page("empty")
        facts = page.evaluate("""() => ({
          badge: document.getElementById('statusBadge').textContent,
          reason: document.getElementById('statusReason').textContent,
          guard: document.querySelector('.prediction-guard-title').textContent,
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
        self.assertEqual(("도달", "100%", "도달"),
                         (page.text_content("#toTarget"), page.text_content("#goalProgressBig"), page.text_content("#etaValue")))

    def test_first_load_failure_names_the_cause(self) -> None:
        """재검토 FE8: 첫 로드가 실패하면 "예측 보류"와 "최근 30일"(HTML 기본값)이 남고 푸터에 오류 원문이 나왔다."""
        page = self.open_page("steady", summary_status=503, expect_state="error")
        facts = page.evaluate("""() => ({
          badge: document.getElementById('statusBadge').textContent,
          reason: document.getElementById('statusReason').textContent,
          foot: document.getElementById('statusLine').textContent,
          pill: document.querySelector('#lastSync .sync-text').textContent,
        })""")
        self.assertEqual("불러오지 못함", facts["badge"])
        self.assertEqual("서버 응답 503 · 다시 불러오기를 눌러 주세요", facts["reason"])
        self.assertEqual("데이터를 불러오지 못했습니다(서버 응답 503).", facts["foot"])
        self.assertEqual("로드 실패", facts["pill"])

        # 네트워크가 돌아오면(online 이벤트) 스스로 다시 받는다.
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
        self.assertEqual("새로고침 실패(서버 응답 500) · 이전 자료 표시 중", page.text_content("#lastSync .sync-text"))
        self.assertEqual(("ready", weight), (page.evaluate("document.querySelector('.app').dataset.state"), page.text_content("#currentWeight")))

    def test_measurement_age_uses_the_real_date(self) -> None:
        """재검토 FE8: 수집이 멈추면 요약의 마지막 날이 오늘이 아니다. 며칠 전 측정이 "오늘 측정"으로 남으면 안 된다."""
        summary = self.summaries["steady"]
        self.assertEqual(("2030-02-28", 1), (summary["coverage"]["lastMeasurementAt"], summary["coverage"]["daysSinceLastMeasurement"]))
        on_time = self.open_page("steady", fixed_time="2030-03-01T09:00:00+09:00")
        self.assertEqual("1일 전", on_time.text_content("#lastEntry"))
        late = self.open_page("steady", fixed_time="2030-03-06T09:00:00+09:00")  # 요약은 3월 1일에 멈춰 있다
        self.assertEqual("6일 전", late.text_content("#lastEntry"))
        self.assertIn("마지막 측정 6일 전", late.text_content("#lastSync .sync-text"))

    def test_page_left_open_refreshes_when_it_is_shown_again(self) -> None:
        """재검토 FE8: 열어 둔 화면은 스스로 갱신되지 않았다. 10분이 지나 다시 보이면 요약을 다시 받는다."""
        page = self.open_page("steady", fixed_time="2030-03-01T09:00:00+09:00")
        self.assertEqual(1, page.server["requests"])
        page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        page.wait_for_timeout(300)
        self.assertEqual(1, page.server["requests"], "a fresh page does not reload")
        page.clock.set_fixed_time("2030-03-01T09:11:00+09:00")
        page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        page.wait_for_function("!document.querySelector('.app').dataset.busy", timeout=10000)
        self.assertEqual(2, page.server["requests"])

    # --- 재검토 Q4: 이상 측정과 신뢰 띠 ---------------------------------------------------

    def test_stray_measurement_is_marked_on_the_chart(self) -> None:
        """재검토 MD8: 추세에 일부만 반영한 측정은 속이 빈 점으로 그리고, 범례와 툴팁이 그 뜻을 말한다."""
        summary = self.summaries["stray"]
        stray_date = summary["series"]["daily"][STRAY_DAY]["date"]
        self.assertEqual([stray_date], summary["modelDiagnostics"]["dataQuality"]["limitedDates"])
        self.assertAlmostEqual(84.0, summary["current"]["weightEwmaKg"], delta=0.15)  # 70kg 한 건이 추세를 끌고 가지 않는다

        page = self.open_page("stray")
        facts = page.evaluate(f"""() => {{
          const norm = {NORMALIZE_COLOR_JS};
          const chart = Chart.getChart(document.getElementById('weightChart'));
          const index = chart.data.datasets.findIndex((d) => d.label === '실제');
          const points = chart.data.datasets[index].data;
          const elements = chart.getDatasetMeta(index).data;
          const marked = points.map((p, i) => (p.limited ? i : -1)).filter((i) => i >= 0);
          const style = (i) => {{ const o = elements[i].options; return [norm(o.backgroundColor), norm(o.borderColor), o.radius]; }};
          const label = chart.options.plugins.tooltip.callbacks.label;
          return {{
            marked: marked.map((i) => window.GWAppHelpers.dayIso(points[i].x)),
            markedStyle: style(marked[0]), plainStyle: style(0),
            white: norm('#fff'), accent: norm('#FF6F61'),
            legend: [...document.querySelectorAll('[data-legend="limited"]')].map((n) => n.hidden),
            markedLabel: label({{ dataset: {{ label: '실제' }}, formattedValue: '70', raw: points[marked[0]] }}),
            plainLabel: label({{ dataset: {{ label: '실제' }}, formattedValue: '84', raw: points[0] }}),
            help: document.querySelector('#detailQuality .quality-row-label').title,
            count: document.querySelector('#detailQuality .quality-val').textContent,
          }};
        }}""")
        self.assertEqual([stray_date], facts["marked"])
        self.assertEqual([facts["white"], facts["accent"], 4], facts["markedStyle"])
        self.assertNotEqual(facts["markedStyle"], facts["plainStyle"])
        self.assertEqual([False, False], facts["legend"])
        self.assertEqual("실제: 70 · 추세에 일부만 반영", facts["markedLabel"])
        self.assertEqual("실제: 84", facts["plainLabel"])
        self.assertIn("일부만 반영", facts["help"])
        self.assertEqual("낮음 1", facts["count"])

        clean = self.open_page("steady")
        self.assertEqual([True, True], clean.evaluate("[...document.querySelectorAll('[data-legend=limited]')].map((n) => n.hidden)"))

    def test_band_has_no_step_between_neighbouring_weeks(self) -> None:
        """재검토 MD3: 8주 → 9주에 폭이 1.8배로 뛰던 계단이 차트에 없다."""
        page = self.open_page("years")
        page.click(".seg-btn[data-range='all']")  # 예측 12주가 모두 보이는 보기
        half = page.evaluate("""() => {
          const chart = Chart.getChart(document.getElementById('weightChart'));
          const pick = (label) => chart.data.datasets.find((d) => d.label === label).data;
          const upper = pick('ciUpper'), line = pick('예측');
          return upper.map((p, i) => p.y - line[i].y);
        }""")
        self.assertEqual(13, len(half))
        self.assertAlmostEqual(0.0, half[0], places=6)
        for earlier, later in zip(half[1:], half[2:]):
            self.assertGreaterEqual(later + 1e-9, earlier)
            self.assertLessEqual(later, earlier * 1.5 + 0.01)

    # --- 재검토 Q5: 차트와 로딩 -----------------------------------------------------------

    CHART_FACTS_JS = """() => {
      const chart = Chart.getChart(document.getElementById('weightChart'));
      const x = chart.scales.x;
      const pick = (label) => (chart.data.datasets.find((d) => d.label === label)?.data || []).map((p) => p.x);
      const past = pick('추세');
      return {
        min: x.min, max: x.max, width: x.width,
        forecast: pick('예측'), band: pick('ciUpper'),
        firstPast: Math.min(...past), lastPast: Math.max(...past),
        ticks: x.ticks.map((t) => ({ day: window.GWAppHelpers.dayIso(t.value), label: t.label })),
        legend: [...document.querySelectorAll('[data-legend=forecast]')].map((n) => n.textContent),
      };
    }"""

    # 차트 위에서 포인터를 px(캔버스 왼쪽 기준)로 옮긴다. Chart.js는 포인터 이벤트를 다음 애니메이션 프레임에 처리한다.
    POINTER_JS = """
          const chart = Chart.getChart(document.getElementById('weightChart'));
          const x = chart.scales.x, area = chart.chartArea;
          const rect = chart.canvas.getBoundingClientRect();
          const middle = (area.top + area.bottom) / 2;
          const move = async (px) => {
            chart.canvas.dispatchEvent(new MouseEvent('mousemove', { clientX: rect.left + px, clientY: rect.top + middle, bubbles: true }));
            await new Promise((resolve) => requestAnimationFrame(() => resolve()));
          };"""

    def test_forecast_takes_at_most_a_third_of_the_chart(self) -> None:
        """재검토 FE1(결정): 예측 12주를 늘 그려서 30일 보기의 과거가 차트 폭의 26%였다. 보이는 과거의 절반까지만 그린다."""
        page = self.open_page("years")
        for view, weeks in (("30", 2), ("60", 4), ("all", 12)):
            with self.subTest(view=view):
                page.click(f".seg-btn[data-range='{view}']")
                facts = page.evaluate(self.CHART_FACTS_JS)
                self.assertEqual(weeks + 1, len(facts["forecast"]))  # 시작점 + 주마다 한 점
                self.assertEqual(weeks + 1, len(facts["band"]))
                self.assertEqual(facts["lastPast"] + 7 * weeks, facts["max"])
                share = (facts["max"] - facts["lastPast"]) / (facts["max"] - facts["min"])
                self.assertLessEqual(share, 1 / 3 + 1e-9)
                if view != "all":
                    self.assertGreater(share, 0.3)  # 줄일 수 있는 만큼만 줄인다
                self.assertEqual([f"예측 · {weeks}주"] * 2, facts["legend"])

    def test_axis_follows_the_visible_series(self) -> None:
        """재검토 FE1: 예측 칩을 꺼도 가로축이 예측 구간까지 남아 오른쪽 59%가 비어 있었다."""
        page = self.open_page("years")
        shown = page.evaluate(self.CHART_FACTS_JS)
        self.assertEqual(shown["lastPast"] + 28, shown["max"])
        page.evaluate("document.querySelector('.chip[data-series=prediction] input').click()")
        hidden = page.evaluate(self.CHART_FACTS_JS)
        self.assertEqual([], hidden["forecast"])
        self.assertEqual((shown["firstPast"], shown["lastPast"]), (hidden["min"], hidden["max"]))

    def test_tooltip_follows_the_pointer_in_the_forecast(self) -> None:
        """재검토 FE1: 예측 구간에서는 점 바로 위(폭의 4%)에서만 툴팁이 떴고, 80% 구간의 값은 화면 어디에도 없었다."""
        summary = self.summaries["years"]
        page = self.open_page("years")
        facts = page.evaluate(f"""async () => {{
          {self.POINTER_JS}
          const lastPast = Math.max(...chart.data.datasets.find((d) => d.label === '추세').data.map((p) => p.x));
          const sweep = async (from, to) => {{
            let shown = 0, total = 0;
            for (let px = Math.ceil(from); px <= Math.floor(to); px += 4) {{
              await move(px);
              total += 1;
              if (chart.tooltip.getActiveElements().length) shown += 1;
            }}
            return {{ shown, total }};
          }};
          const boundary = x.getPixelForValue(lastPast);
          const past = await sweep(area.left, boundary);
          const future = await sweep(boundary + 1, area.right);
          await move(x.getPixelForValue(lastPast + 14) + 3);  // 2주 뒤의 예측 점 근처
          const forecast = {{ title: chart.tooltip.title, lines: chart.tooltip.body.flatMap((b) => b.lines) }};
          return {{ past, future, forecast, mode: chart.options.interaction.mode }};
        }}""")
        self.assertEqual("nearest", facts["mode"])
        self.assertEqual(facts["past"]["total"], facts["past"]["shown"])
        self.assertEqual(facts["future"]["total"], facts["future"]["shown"])
        self.assertGreater(facts["future"]["total"], 50)
        point = summary["predictions"]["scenarios"]["base"]["series"][2]
        self.assertEqual([f"예측: {point['valueKg']:g} (80% 구간 {point['lower80']:.1f}~{point['upper80']:.1f})"], facts["forecast"]["lines"])
        day = date.fromisoformat(point["date"])
        self.assertEqual(2030, day.year)
        self.assertEqual([f"{day.month}월 {day.day}일"], facts["forecast"]["title"])
        # 60일 보기에는 지난해가 없다. 전체 보기에서 지난해의 날짜에는 연도가 붙는다(요약의 마지막 날은 2030년이다).
        page.click(".seg-btn[data-range='all']")
        hovered = page.evaluate(f"""async () => {{
          {self.POINTER_JS}
          await move(x.getPixelForValue(x.min + 30));
          return {{ title: chart.tooltip.title, day: window.GWAppHelpers.dayIso(x.min + 30) }};
        }}""")
        day = date.fromisoformat(hovered["day"])
        self.assertEqual(2029, day.year)
        self.assertEqual([f"2029년 {day.month}월 {day.day}일"], hovered["title"])

    def test_ticks_sit_on_calendar_boundaries_and_carry_the_year(self) -> None:
        """재검토 FE1: 눈금이 9/25, 10/24, 12/13처럼 달력과 맞지 않았고, 해가 바뀌어도 연도가 없었다."""
        for width in (1440, 390):
            page = self.open_page("years", width=width)
            for view in ("30", "60", "all"):
                with self.subTest(width=width, view=view):
                    page.click(f".seg-btn[data-range='{view}']")
                    facts = page.evaluate(self.CHART_FACTS_JS)
                    days = [date.fromisoformat(tick["day"]) for tick in facts["ticks"]]
                    labels = [tick["label"] for tick in facts["ticks"]]
                    self.assertGreaterEqual(len(days), 2)
                    self.assertLessEqual(len(days), facts["width"] // 56)
                    self.assertTrue(all(day.weekday() == 0 for day in days) or all(day.day == 1 for day in days), days)
                    if view == "all":
                        # 2029-10 ~ 2031-01: 첫 눈금과 해가 바뀌는 눈금에만 둘째 줄에 연도가 붙는다.
                        expected = [(days[0].isoformat(), str(days[0].year))]
                        expected += [(day.isoformat(), str(day.year)) for earlier, day in zip(days, days[1:]) if day.year != earlier.year]
                        self.assertEqual(expected, [(day.isoformat(), label[1]) for day, label in zip(days, labels) if isinstance(label, list)])
                        self.assertGreaterEqual(len(expected), 2)
                        self.assertEqual("2031", expected[-1][1])
                    else:
                        self.assertTrue(all(isinstance(label, str) for label in labels), labels)
                        self.assertTrue(all(label == f"{day.month}/{day.day}" for day, label in zip(days, labels)))

    def test_eta_date_carries_the_year_when_it_is_not_this_year(self) -> None:
        """재검토 FE1: 460일 뒤의 도달일이 "2/28"로만 나왔다. 요약의 마지막 날과 해가 다르면 연도를 붙인다."""
        steady = self.summaries["steady"]  # 마지막 날은 2030-03-01이다
        self.assertEqual("2030-03-01", steady["series"]["daily"][-1]["date"])
        this_year = self.open_page("steady")
        # 주간 변화도 감량인 요약으로 본다(주간 변화가 감량이 아니면 도달일 옆에 기준 문구가 붙는다, Q7).
        this_year.server["payload"] = patched(steady, eta=(120, "2030-06-29"), long_range="ok", blended=0.2)
        this_year.click("#reloadBtn")
        this_year.wait_for_function("document.getElementById('etaSub').textContent.includes('6/29')", timeout=10000)
        self.assertEqual("6/29", this_year.text_content("#etaSub"))
        this_year.server["payload"] = patched(steady, eta=(460, "2031-06-04"), long_range="ok", blended=0.2)
        this_year.click("#reloadBtn")
        this_year.wait_for_function("document.getElementById('etaSub').textContent.includes('6/4')", timeout=10000)
        self.assertEqual("2031/6/4", this_year.text_content("#etaSub"))

    def test_numbers_show_before_the_chart_library_arrives(self) -> None:
        """재검토 FE2: Chart.js가 늦으면 숫자도 그만큼 늦게 보였다(5초까지 기다린 뒤에야 화면을 보여 줬다)."""
        held: list = []
        page = self.open_page("steady", intercept=[("https://cdn.jsdelivr.net/npm/**", lambda route: held.append(route))],
                              wait_until="domcontentloaded", expect_chart=False)
        page.wait_for_function("getComputedStyle(document.querySelector('.app')).opacity === '1'", timeout=5000)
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
        """재검토 FE2: 글꼴 CSS가 8초 늦으면 첫 화면도 8초 늦었고, 그동안 스크립트도 돌지 않았다."""
        held: list = []

        def hold_stylesheets(route) -> None:
            # CSS만 붙잡는다. CSS를 놓아준 뒤에 오는 글꼴 파일 요청은 그대로 보낸다.
            if route.request.resource_type == "stylesheet":
                held.append(route)
            else:
                route.continue_()

        page = self.open_page("steady", wait_until="domcontentloaded",
                              intercept=[("https://cdn.jsdelivr.net/gh/**", hold_stylesheets),
                                         ("https://fonts.googleapis.com/**", hold_stylesheets)])
        # 여기까지 왔으면 숫자와 차트가 모두 그려졌다. 글꼴 CSS 두 개는 아직 오지 않았다.
        page.wait_for_function("getComputedStyle(document.querySelector('.app')).opacity === '1'", timeout=5000)
        self.assertEqual(2, len(held))
        self.assertNotEqual("–", page.text_content("#currentWeight"))
        media = "[...document.querySelectorAll('link[rel=stylesheet][href^=http]')].map((link) => link.media)"
        self.assertEqual(["print", "print"], page.evaluate(media))
        for route in held:
            route.continue_()
        page.wait_for_function(f"{media}.every((value) => value === 'all')", timeout=20000)

    def test_chart_library_is_fetched_again_after_a_failure(self) -> None:
        """재검토 FE6: "네트워크가 돌아오면 차트가 나타납니다"라고 적고는 다시 받지 않았다. 페이지를 새로 고쳐야 했다."""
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
        self.assertIn("차트 라이브러리를 불러오지 못했습니다", page.text_content("#chartNotice"))
        first = cdn["requests"]
        self.assertGreaterEqual(first, 1)

        # 아직 막혀 있다. 다시 불러오면 한 번 더 받아 보고 같은 안내로 돌아온다. 새로고침 버튼은 기다리지 않는다.
        with page.expect_request("**/chart.umd.js"):
            page.click("#reloadBtn")
        page.wait_for_function(unavailable, timeout=10000)
        self.assertEqual(first + 1, cdn["requests"])
        self.assertIs(False, page.evaluate("document.getElementById('reloadBtn').disabled"))

        # 네트워크가 돌아왔다는 이벤트만으로 다시 받는다. 요약은 다시 받지 않는다.
        cdn["blocked"] = False
        summary_requests = page.server["requests"]
        page.evaluate("window.dispatchEvent(new Event('online'))")
        page.wait_for_function("document.querySelector('.app').dataset.chart === 'drawn'", timeout=20000)
        self.assertTrue(page.evaluate("!!Chart.getChart(document.getElementById('weightChart')) && document.getElementById('chartNotice').hidden"))
        self.assertEqual(first + 2, cdn["requests"])
        self.assertEqual(summary_requests, page.server["requests"])
        self.assertEqual(1, page.evaluate("document.querySelectorAll('#chartLib').length"))

    # --- 재검토 Q8: 접근성(FE9) -----------------------------------------------------------

    def test_contrast_outside_the_light_backgrounds(self) -> None:
        """재검토 FE9: 포커스 링, 안내 띠의 "!" 아이콘, 선택된 시나리오 카드의 보조 문구가 대비 기준에 못 미쳤다."""
        page = self.open_page("warming")  # 안내 띠가 보이는 요약
        facts = page.evaluate(f"""() => {{
          const norm = {NORMALIZE_COLOR_JS};
          const root = getComputedStyle(document.documentElement);
          const token = (name) => norm(root.getPropertyValue(name).trim());
          return {{
            strong: token('--accent-strong'), light: token('--muted-2'), ink: token('--ink'),
            guardIcon: norm(getComputedStyle(document.querySelector('.prediction-guard-icon')).backgroundColor),
            activeCard: norm(getComputedStyle(document.querySelector('.scenario.is-active')).backgroundColor),
            activeSub: norm(getComputedStyle(document.querySelector('.scenario.is-active .scenario-sub')).color),
            otherSub: norm(getComputedStyle(document.querySelector('.scenario:not(.is-active) .scenario-sub')).color),
          }};
        }}""")
        self.assertEqual(facts["strong"], facts["guardIcon"])
        self.assertEqual((facts["ink"], facts["light"]), (facts["activeCard"], facts["activeSub"]))
        self.assertNotEqual(facts["light"], facts["otherSub"])
        page.keyboard.press("Tab")
        page.wait_for_timeout(400)  # 버튼의 transition(0.2초)이 끝난 뒤의 색을 읽는다
        ring = page.evaluate(f"""() => {{
          const norm = {NORMALIZE_COLOR_JS};
          const style = getComputedStyle(document.activeElement);
          return [document.activeElement.tagName, norm(style.outlineColor), style.outlineWidth, style.outlineStyle];
        }}""")
        self.assertEqual(["BUTTON", facts["strong"], "3px", "solid"], ring)

    def test_headings_shortcuts_and_reload_button(self) -> None:
        """재검토 FE9: 제목이 H1 → H2 → H4 → H3 순서였고, 칩에 포커스가 있으면 단축키가 듣지 않았고, 좁은 화면에서 새로고침 버튼이 눌렸다."""
        page = self.open_page("steady", width=390)
        headings = page.evaluate("[...document.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((h) => h.tagName)")
        self.assertEqual("H1", headings[0])
        self.assertEqual(["H2"] * (len(headings) - 1), headings[1:])
        self.assertGreaterEqual(len(headings), 5)
        box = page.evaluate("(() => { const r = document.getElementById('reloadBtn').getBoundingClientRect(); return [r.width, r.height]; })()")
        self.assertEqual([48, 48], box)
        # 칩(체크박스)에 포커스가 있어도 숫자 단축키로 보기 범위를 바꾼다. 칩의 상태는 그대로다.
        active = "document.querySelector('.seg-btn.is-active').dataset.range"
        page.evaluate("document.querySelector('.chip[data-series=ma14] input').focus()")
        self.assertEqual("INPUT", page.evaluate("document.activeElement.tagName"))
        page.keyboard.press("1")
        self.assertEqual("30", page.evaluate(active))
        self.assertIs(False, page.evaluate("document.querySelector('.chip[data-series=ma14] input').checked"))

    def test_chart_describes_itself_and_respects_reduced_motion(self) -> None:
        """재검토 FE9: 캔버스의 설명이 고정 문구였고, 차트는 "움직임 줄이기" 설정을 따르지 않았다."""
        page = self.open_page("steady")
        label = "document.getElementById('weightChart').getAttribute('aria-label')"
        self.assertRegex(page.evaluate(label), r"^체중 추세 차트, 최근 60일, 추세 \d+\.\dkg, 4주 뒤 예측 \d+\.\dkg, 목표 78\.0kg$")
        page.click(".seg-btn[data-range='all']")
        self.assertRegex(page.evaluate(label), r"^체중 추세 차트, 전체 기간, 추세 ")
        page.evaluate("document.querySelector('.chip[data-series=prediction] input').click()")
        self.assertNotIn("예측", page.evaluate(label))
        animation = "Chart.getChart(document.getElementById('weightChart')).options.animation"
        self.assertIsNot(False, page.evaluate(animation))
        still = self.open_page("steady", reduced_motion="reduce")
        self.assertIs(False, still.evaluate(animation))

    # --- 재검토 Q7: 장기 예측 -------------------------------------------------------------

    def test_eta_without_a_date_says_which_trend_it_follows(self) -> None:
        """재검토 MD2: 도달일은 느린 감량률(최근 4~8주)로 정한다. 배지가 "감량 중"이어도 도달일이 없을 수 있어 기준을 적는다."""
        applied = json.loads(json.dumps(self.summaries["steady"]))
        applied["goal"].update({"etaStatus": "no_loss", "etaDays": None, "etaDate": None, "etaRangeDays": None})
        applied["rolling"]["lossRateDetail"]["longRangeApplied"] = True
        page = self.open_page("steady")
        page.server["payload"] = applied
        page.click("#reloadBtn")
        page.wait_for_function("document.getElementById('etaSub').textContent.includes('추세 기준')", timeout=10000)
        self.assertEqual(("감량 추세 아님", "최근 4~8주 추세 기준"), (page.text_content("#etaValue"), page.text_content("#etaSub")))
        cell_title = "document.getElementById('etaValue').closest('.stat-cell').title"
        self.assertIn("28일·56일", page.evaluate(cell_title))

        # 주간 변화는 증량인데 긴 추세로는 도달일이 있는 날에도 기준을 적는다. 주간 변화도 감량이면 적지 않는다.
        for blended, expected in ((-0.12, "6/29 · 최근 4~8주 추세 기준"), (0.2, "6/29")):
            against = patched(applied, eta=(120, "2030-06-29"), long_range="ok", blended=blended)
            page.server["payload"] = against
            page.click("#reloadBtn")
            page.wait_for_function("document.getElementById('etaSub').textContent.startsWith('6/29')", timeout=10000)
            page.wait_for_function("!document.querySelector('.app').dataset.busy", timeout=10000)
            self.assertEqual(expected, page.text_content("#etaSub"))

        # 느린 감량률을 쓰지 않는 요약(기능을 껐거나 예전 요약)에서는 기준을 적지 않는다.
        single = json.loads(json.dumps(applied))
        single["rolling"]["lossRateDetail"]["longRangeApplied"] = False
        page.server["payload"] = single
        page.click("#reloadBtn")
        page.wait_for_function("document.getElementById('etaSub').textContent === '–'", timeout=10000)
        self.assertEqual("", page.evaluate(cell_title))

    def test_private_log_unlocks_lists_and_marks_the_chart(self) -> None:
        # steady는 2030-01-01부터 60일이다. 메모 하나는 차트 안, 하나는 용량이 없다.
        notes = [{"id": 1, "date": "2030-02-10", "title": "테스트 메모", "content": "2.5mg 왼쪽"},
                 {"id": 2, "date": "2030-02-17", "title": "테스트 메모", "content": "메모만"}]
        envelope = private_log.encrypt({"v": 1, "notes": notes}, PRIVATE_KEY, iterations=100_000)
        served = {"status": 200}

        def serve_private(route) -> None:
            if served["status"] == 200:
                route.fulfill(json=envelope)
            else:
                route.fulfill(status=served["status"], body="missing")

        page = self.open_page("steady", intercept=[("**/garmin-weight/data/private.enc.json*", serve_private)])
        self.assertFalse(page.locator("#privateLogForm").is_visible(), "closed until the panel is opened")
        page.locator("#privateLog summary").click()
        page.fill("#privateLogInput", "wrong")
        page.click("#privateLogForm button[type=submit]")
        page.wait_for_function("document.getElementById('privateLogMessage').dataset.tone === 'error'", timeout=20000)
        self.assertEqual("비밀번호가 맞지 않습니다.", page.text_content("#privateLogMessage"))

        page.fill("#privateLogInput", PRIVATE_KEY)
        page.click("#privateLogForm button[type=submit]")
        page.wait_for_selector("#privateLogView:not([hidden])", timeout=20000)
        items = page.locator(".private-log-item")
        self.assertEqual(2, items.count())
        self.assertIn("2030.02.17 (일)", items.nth(0).text_content(), "newest first")
        self.assertIn("2.5mg", items.nth(1).locator(".private-log-dose").text_content())
        self.assertEqual(0, items.nth(0).locator(".private-log-dose").count())
        self.assertTrue(page.evaluate("Boolean(Chart.registry.plugins.get('gwPrivateMarkers'))"))
        # 기억하지 않으면 이 탭에만 둔다. 새로고침하면 다시 열린다.
        self.assertEqual([None, PRIVATE_KEY], page.evaluate(
            "[localStorage.getItem('gw-private-log-key'), sessionStorage.getItem('gw-private-log-key')]"))
        page.reload()
        page.wait_for_selector("#privateLogView:not([hidden])", state="attached", timeout=20000)
        self.assertEqual(2, page.locator(".private-log-item").count())

        page.locator("#privateLog summary").click()  # 새로고침하면 패널은 다시 닫혀 있다
        page.click("#privateLogLock")
        self.assertTrue(page.locator("#privateLogForm").is_visible())
        self.assertEqual(0, page.locator(".private-log-item").count())
        self.assertEqual([None, None], page.evaluate(
            "[localStorage.getItem('gw-private-log-key'), sessionStorage.getItem('gw-private-log-key')]"))

        served["status"] = 404
        page.fill("#privateLogInput", PRIVATE_KEY)
        page.click("#privateLogForm button[type=submit]")
        page.wait_for_function("document.getElementById('privateLogMessage').dataset.tone === 'error'", timeout=20000)
        self.assertEqual("아직 저장된 기록이 없습니다.", page.text_content("#privateLogMessage"))

    def test_private_log_markers_follow_the_note_dates(self) -> None:
        notes = [{"id": 1, "date": "2030-02-10", "title": "테스트 메모", "content": "2.5mg"}]
        envelope = private_log.encrypt({"v": 1, "notes": notes}, PRIVATE_KEY, iterations=100_000)
        page = self.open_page("steady", intercept=[("**/garmin-weight/data/private.enc.json*", lambda r: r.fulfill(json=envelope))])
        page.locator("#privateLog summary").click()
        page.fill("#privateLogInput", PRIVATE_KEY)
        page.click("#privateLogForm button[type=submit]")
        page.wait_for_selector("#privateLogView:not([hidden])", timeout=20000)
        # 플러그인이 그 날의 가로 위치에 선을 긋는지, 캔버스에 실제로 그린 호출로 확인한다.
        drawn = page.evaluate("""async () => {
          const chart = Chart.getChart('weightChart');
          const calls = [];
          const ctx = chart.ctx;
          const moveTo = ctx.moveTo.bind(ctx);
          ctx.moveTo = (x, y) => { calls.push(Math.round(x)); return moveTo(x, y); };
          chart.update('none');
          // 애니메이션 중이면 다음 프레임에 그린다.
          for (let i = 0; i < 3; i += 1) await new Promise((done) => requestAnimationFrame(done));
          ctx.moveTo = moveTo;
          const expected = Math.round(chart.scales.x.getPixelForValue(GWAppHelpers.dayNumber('2030-02-10')));
          return { expected, hit: calls.includes(expected), calls: calls.slice(0, 40) };
        }""")
        self.assertTrue(drawn["hit"], drawn)

    def test_private_log_shows_the_dose_analysis(self) -> None:
        # steady(2030-01-01부터 60일)에 주 1회 2.5mg과 설정 메모. 판정 결과(정체 여부)는 다른 테스트(node)가 본다.
        notes = [{"id": 900, "date": "2030-01-01", "title": "설정", "content": "단계: 2.5, 3.0, 3.5\n펜: 20mg"}]
        notes += [{"id": i, "date": (date(2030, 1, 1) + timedelta(days=7 * i)).isoformat(), "title": "메모", "content": "2.5mg"}
                  for i in range(9)]
        envelope = private_log.encrypt({"v": 1, "notes": notes}, PRIVATE_KEY, iterations=100_000)
        page = self.open_page("steady", intercept=[("**/garmin-weight/data/private.enc.json*", lambda r: r.fulfill(json=envelope))])
        page.locator("#privateLog summary").click()
        page.fill("#privateLogInput", PRIVATE_KEY)
        page.click("#privateLogForm button[type=submit]")
        page.wait_for_selector("#privateLogAnalysis .private-log-now", timeout=20000)
        now = page.text_content("#privateLogAnalysis .private-log-now")
        self.assertIn("현재 2.5mg", now)
        self.assertIn("20mg 펜 30클릭", now)
        self.assertEqual(4, page.locator(".private-log-checks li").count())
        self.assertEqual(2, page.locator(".private-log-periods tr").count(), "header and one period")
        # 설정 메모는 목록에는 있지만 차트 표시와 투약 구간에는 들어가지 않는다.
        self.assertEqual(10, page.locator(".private-log-item").count())
        self.assertNotIn("단계:", page.text_content(".private-log-periods"))

    # ---------- 주간 감량률, 측정 공백, 근육량, 줄인 시나리오 (2026-12-03) ----------

    def test_weekly_rate_panel_lists_four_weeks_against_the_band(self) -> None:
        """추세 체중의 7일 변화(%)를 최근 4주에 대해 0.25~1% 띠에 대어 보여 준다. 상태는 색만이 아니라 글로도 적는다."""
        # 요약마다 판정이 다르다: 정체, 정체 아님, 빠름, 판단할 수 없음(마지막 5일을 재지 않음), 이력이 9일뿐.
        verdicts = {"steady": "정체 · 3주 연속 0.25% 미만", "losing": "정체 아님", "fast": "빠름",
                    "stale": "판단할 수 없음 · 최근 3주 중 1주가 측정 3회 미만",
                    "warming": "판단할 수 없음 · 최근 3주 중 2주가 측정 3회 미만"}
        for fixture, verdict in verdicts.items():
            with self.subTest(fixture=fixture):
                expected = weekly_expectation(self.summaries[fixture])
                self.assertIn(verdict, expected["verdict"][1], "the fixture should produce this verdict")
                seen = self.open_page(fixture).evaluate(WEEKLY_PANEL_JS)
                self.assertFalse(seen["hidden"])
                self.assertLessEqual(seen["bottom"], seen["gridTop"], "the panel sits above the chart")
                self.assertTrue(seen["brief"], "nothing private while locked")
                self.assertEqual(expected["verdict"], seen["verdict"])
                self.assertEqual([[row[key] for key in ("when", "value", "meta", "state", "key")] for row in expected["rows"]],
                                 [[row[key] for key in ("when", "value", "meta", "state", "key")] for row in seen["rows"]])
                for want, row in zip(expected["rows"], seen["rows"]):
                    self.assertGreater(row["trackWidth"], 300)
                    # 띠는 0.25~1%, 세로선은 변화 없음(0)이다.
                    self.assertAlmostEqual(37.5, row["band"][0], delta=0.5)
                    self.assertAlmostEqual(37.5, row["band"][1], delta=0.5)
                    self.assertAlmostEqual(25.0, row["zero"][0] + row["zero"][1] / 2, delta=0.5)
                    if want["bar"] is None:
                        self.assertIsNone(row["bar"])
                    else:
                        self.assertAlmostEqual(want["bar"][0], row["bar"][0], delta=0.6)
                        self.assertAlmostEqual(want["bar"][1], row["bar"][1], delta=0.6)
                    # 막대만 보는 사람과 화면 낭독기를 위한 글.
                    self.assertIn(want["when"], row["label"])
                    self.assertIn(want["state"], row["label"])
                    self.assertIn(want["meta"], row["label"])
        # 이력이 9일뿐이면 기록이 있는 두 주만 줄로 나온다. 해가 다른 날짜에는 해를 붙인다.
        self.assertEqual(["1/3~1/9", "2029/12/27~1/2"], [row["when"] for row in weekly_expectation(self.summaries["warming"])["rows"]])
        # 가장 최근 주가 맨 위다. steady의 마지막 날은 2030-03-01이다.
        self.assertEqual("2/23~3/1", weekly_expectation(self.summaries["steady"])["rows"][0]["when"])
        # 최근 7일의 측정이 모자라면 그 사실을 안내의 첫머리에 적는다.
        self.assertTrue(self.open_page("stale").text_content("#weeklyNote").startswith("최근 7일에 2회 쟀습니다(3회부터 판정)."))
        self.assertNotIn("최근 7일에", self.open_page("steady").text_content("#weeklyNote"))
        self.assertTrue(self.open_page("empty").evaluate("document.getElementById('weeklyPanel').hidden"))

    def test_weekly_rate_panel_fits_a_phone(self) -> None:
        for fixture in ("steady", "stale", "fast"):
            with self.subTest(fixture=fixture):
                page = self.open_page(fixture, width=360)
                facts = page.evaluate("""() => {
                  const panel = document.getElementById('weeklyPanel').getBoundingClientRect();
                  const inside = (el) => { const r = el.getBoundingClientRect(); return r.left >= panel.left - 0.5 && r.right <= panel.right + 0.5; };
                  const parts = [...document.querySelectorAll('#weeklyPanel .weekly-row > *, #weeklyVerdict, #weeklyNote')];
                  return { outside: parts.filter((el) => !inside(el)).map((el) => el.className),
                           overflow: document.documentElement.scrollWidth - window.innerWidth,
                           track: document.querySelector('.weekly-track').clientWidth };
                }""")
                self.assertEqual([], facts["outside"])
                self.assertLessEqual(facts["overflow"], 0)
                self.assertGreater(facts["track"], 200)

    def test_measurement_gap_is_marked_on_the_hero(self) -> None:
        """측정이 사흘 넘게 끊기면 큰 숫자가 오래된 값이라는 것을 그 위에 표시하고, 인사이트는 공백부터 말한다."""
        summary = self.summaries["stale"]
        self.assertTrue(summary["insight"]["stale"])
        self.assertFalse(summary["plateau"]["detected"] and "째" in summary["insight"]["lines"][0])
        page = self.open_page("stale")
        facts = page.evaluate(f"""() => {{
          const norm = {NORMALIZE_COLOR_JS};
          const root = getComputedStyle(document.documentElement);
          const last = document.querySelector('.hero-last');
          return {{
            stale: document.querySelector('.hero').dataset.stale,
            last: last.textContent.replace(/\\s+/g, ' ').trim(),
            tag: [norm(getComputedStyle(last).backgroundColor), norm(getComputedStyle(last.querySelector('b')).color)],
            number: norm(getComputedStyle(document.querySelector('.hero .title-num')).color),
            strong: norm(root.getPropertyValue('--accent-strong').trim()), muted: norm(root.getPropertyValue('--muted').trim()),
            white: norm('#fff'), headline: document.getElementById('insightHeadline').textContent,
          }};
        }}""")
        self.assertEqual("true", facts["stale"])
        self.assertEqual("마지막 측정 5일 전", facts["last"])
        self.assertEqual([facts["strong"], facts["white"]], facts["tag"])
        self.assertEqual(facts["muted"], facts["number"])
        self.assertEqual("마지막 체중 측정(2/24) 뒤 5일이 지났습니다. 새 측정이 들어올 때까지 추세는 그날 값에 머뭅니다.", facts["headline"])
        fresh = self.open_page("steady").evaluate(f"""() => {{
          const norm = {NORMALIZE_COLOR_JS};
          return [document.querySelector('.hero').dataset.stale, norm(getComputedStyle(document.querySelector('.hero .title-num')).color),
                  norm(getComputedStyle(document.documentElement).getPropertyValue('--muted').trim())];
        }}""")
        self.assertEqual("false", fresh[0])
        self.assertNotEqual(fresh[2], fresh[1])

    def test_muscle_mass_tile(self) -> None:
        current = self.summaries["muscle"]["current"]
        self.assertEqual((59.4, -0.3), (current["muscleMassKg"], current["muscleMassDelta30d"]))
        page = self.open_page("muscle")
        self.assertEqual(["59.4", "−0.3kg / 30일"], [page.text_content("#muscleMass"), page.text_content("#muscleMassDelta")])
        # 근육량을 보내지 않는 체중계: 값 자리는 줄표이고 변화는 비어 있다.
        bare = self.open_page("steady")
        self.assertEqual(["–", ""], [bare.text_content("#muscleMass"), bare.text_content("#muscleMassDelta")])
        # 활동일수는 운동시간 타일의 보조 줄에 있다.
        tile = bare.evaluate("document.getElementById('activeDays').closest('.tile').innerText.replace(/\\s+/g, ' ').trim()")
        self.assertRegex(tile, r"^운동시간 [\d,.]+ .*활동 7일$")
        self.assertEqual(6, bare.locator(".tiles-panel .tile").count())

    def test_scenarios_shrink_when_the_forecast_is_weak(self) -> None:
        """신뢰도가 낮거나 3개월 예측이 "변화 없음"보다 못하면 시나리오 카드를 작게 줄여 몸·활동 타일 아래로 내린다."""
        cases = {"long": False, "warming": True, "longworse": True, "empty": False}
        for fixture, compact in cases.items():
            for width in (1440, 390):
                with self.subTest(fixture=fixture, width=width):
                    facts = self.open_page(fixture, width=width).evaluate("""() => {
                      const panel = document.querySelector('.scenarios-panel');
                      const cards = [...panel.querySelectorAll('.scenario')];
                      const spark = panel.querySelector('.scenario-sparkline');
                      return { compact: panel.classList.contains('is-compact'), top: panel.getBoundingClientRect().top,
                               tilesTop: document.querySelector('.tiles-panel').getBoundingClientRect().top,
                               cardTops: cards.map((card) => Math.round(card.getBoundingClientRect().top)),
                               values: cards.map((card) => card.querySelector('.scenario-val').textContent),
                               spark: spark ? getComputedStyle(spark).display : null,
                               pressed: cards.filter((card) => card.getAttribute('aria-pressed') === 'true').length };
                    }""")
                    self.assertEqual(compact, facts["compact"])
                    self.assertEqual(compact, facts["top"] > facts["tilesTop"], "compact scenarios sit below the tiles")
                    self.assertEqual(3, len(facts["cardTops"]))
                    if compact:
                        self.assertEqual(1, len(set(facts["cardTops"])), "three small cards in one row")
                        self.assertIn(facts["spark"], (None, "none"))
                        # 줄여도 값과 선택은 그대로다.
                        self.assertTrue(all(value.strip() for value in facts["values"]), facts["values"])

    def test_private_brief_sits_under_the_weekly_panel_while_unlocked(self) -> None:
        """잠금이 풀린 동안에만 주간 감량률 아래에 지금 용량, 다음 투약일, 증량 조건, 펜 사용량을 적는다. 내용은 꾸민 것이다."""
        # steady(2030-01-01부터 60일, 마지막 날 3월 1일)에 주 1회 2.5mg 아홉 번(마지막 2월 26일)과 설정 메모.
        # 펜 20mg은 240클릭이라 2.5mg이 30클릭이다. 여덟 번에 다 쓰고 아홉 번째가 새 펜의 첫 투약이다.
        notes = [{"id": 900, "date": "2030-01-01", "title": "설정", "content": "단계: 2.5, 3.0, 3.5\n펜: 20mg"}]
        notes += [{"id": i, "date": (date(2030, 1, 1) + timedelta(days=7 * i)).isoformat(), "title": "메모", "content": "2.5mg"}
                  for i in range(9)]
        envelope = private_log.encrypt({"v": 1, "notes": notes}, PRIVATE_KEY, iterations=100_000)
        page = self.open_page("steady", fixed_time="2030-03-01T12:00:00+09:00",
                              intercept=[("**/garmin-weight/data/private.enc.json*", lambda r: r.fulfill(json=envelope))])
        self.assertTrue(page.locator("#privateBrief").is_hidden())
        self.assertEqual("", page.text_content("#privateBrief"))
        page.locator("#privateLog summary").click()
        page.fill("#privateLogInput", PRIVATE_KEY)
        page.click("#privateLogForm button[type=submit]")
        page.wait_for_selector("#privateBrief:not([hidden])", timeout=20000)
        self.assertEqual("비공개", page.text_content("#privateBrief .weekly-private-tag"))
        lines = page.locator("#privateBrief .weekly-private-text p").all_text_contents()
        self.assertEqual([
            "현재 2.5mg · 8.4주째 · 다음 투약 03.05 (화) · 4일 뒤",
            "증량을 고려할 때입니다 · 단계표의 다음 용량 3mg · 20mg 펜 36클릭 (실제 약 3.000mg)",
            "지금 펜: 02.26 (화) 개봉 · 3일째 · 남은 210클릭(지금 용량 7회분) · 03.28 (목)까지 사용",
        ], lines)
        inside = page.evaluate("""() => {
          const panel = document.getElementById('weeklyPanel').getBoundingClientRect();
          const brief = document.getElementById('privateBrief').getBoundingClientRect();
          return brief.top >= panel.top && brief.bottom <= panel.bottom + 0.5 && brief.height > 0;
        }""")
        self.assertTrue(inside)
        # "자세히"는 아래의 비공개 기록 패널을 연다.
        page.locator("#privateLog summary").click()
        self.assertFalse(page.evaluate("document.getElementById('privateLog').open"))
        page.click("#privateBrief .weekly-private-more")
        self.assertTrue(page.evaluate("document.getElementById('privateLog').open"))
        # 같은 내용이 자세한 분석에도 있다.
        analysis = page.text_content("#privateLogAnalysis")
        self.assertIn("다음 투약 03.05 (화) · 4일 뒤", analysis)
        self.assertIn("남은 210클릭(지금 용량 7회분)", analysis)
        self.assertIn("첫 투약 뒤 8.4주: 추세 체중", analysis)
        # 잠그면 사라진다.
        page.click("#privateLogLock")
        self.assertTrue(page.locator("#privateBrief").is_hidden())
        self.assertEqual("", page.text_content("#privateBrief"))

    def test_muscle_mass_series_on_chart(self) -> None:
        """골격근 시계열은 오른쪽 보조 축(yMuscle)에 그리고, 칩과 범례로 켜고 끌 수 있다."""
        page = self.open_page("muscle")
        read_chart = f"""() => {{
          const norm = {NORMALIZE_COLOR_JS};
          const chart = Chart.getChart(document.getElementById('weightChart'));
          const ds = chart.data.datasets.find((d) => d.label === '골격근') || null;
          const actual = chart.data.datasets.find((d) => d.label === '실제').data;
          const chip = document.querySelector('.chip[data-series="muscle"]');
          const desktopSwatch = getComputedStyle(document.querySelector('.panel-head-legend-swatch--muscle'));
          const mobileSwatch = getComputedStyle(document.querySelector('.chart-legend-swatch--muscle'));
          return {{
            chipHidden: chip.hidden,
            chipChecked: chip.querySelector('input').checked,
            legendsHidden: [...document.querySelectorAll('[data-legend="muscle"]')].map((n) => n.hidden),
            hasDataset: Boolean(ds),
            yAxisID: ds?.yAxisID || null,
            points: ds ? ds.data.length : 0,
            firstMuscleX: ds?.data?.[0]?.x ?? null,
            firstActualX: actual[0]?.x ?? null,
            borderColor: ds ? norm(ds.borderColor) : null,
            desktopSwatch: [norm(desktopSwatch.borderTopColor), desktopSwatch.backgroundColor, desktopSwatch.borderTopWidth],
            mobileSwatch: [norm(mobileSwatch.borderTopColor), mobileSwatch.backgroundColor, mobileSwatch.borderTopWidth],
            yMuscleDisplay: chart.options.scales.yMuscle.display,
            yMusclePos: chart.scales.yMuscle?.position || null,
            yTitleDisplay: chart.options.scales.y.title.display,
            ariaLabel: chart.canvas.getAttribute('aria-label'),
          }};
        }}"""
        shown = page.evaluate(read_chart)
        self.assertFalse(shown["chipHidden"])
        self.assertTrue(shown["chipChecked"])
        self.assertEqual([False, False], shown["legendsHidden"])
        self.assertTrue(shown["hasDataset"])
        self.assertEqual("yMuscle", shown["yAxisID"])
        self.assertGreater(shown["points"], 10)
        self.assertGreaterEqual(shown["firstMuscleX"], shown["firstActualX"])
        self.assertEqual([shown["borderColor"], "rgba(0, 0, 0, 0)", "2px"], shown["desktopSwatch"])
        self.assertEqual([shown["borderColor"], "rgba(0, 0, 0, 0)", "2px"], shown["mobileSwatch"])
        self.assertTrue(shown["yMuscleDisplay"])
        self.assertEqual("right", shown["yMusclePos"])
        self.assertTrue(shown["yTitleDisplay"])
        self.assertIn("골격근 59.4kg", shown["ariaLabel"])

        # 30일 보기로 줄이면 골격근 점도 최근 30일 안으로 잘리고 X축을 왼쪽으로 늘리지 않는다.
        page.click(".seg-btn[data-range='30']")
        thirty = page.evaluate(read_chart)
        self.assertLess(thirty["points"], shown["points"])
        self.assertGreaterEqual(thirty["firstMuscleX"], thirty["firstActualX"])

        # 골격근 점이 있는 날에 포인터를 올리면 툴팁에 골격근 값이 나온다.
        hovered = page.evaluate(f"""async () => {{
          {self.POINTER_JS}
          const muscle = chart.data.datasets.find((d) => d.label === '골격근').data;
          const target = muscle[muscle.length - 1];
          await move(x.getPixelForValue(target.x));
          return {{ expected: target.y, lines: chart.tooltip.body.flatMap((b) => b.lines) }};
        }}""")
        self.assertTrue(any(line == f"골격근: {hovered['expected']:g}" for line in hovered["lines"]), hovered)

        # 칩을 끄면 계열·오른쪽 축·범례·aria-label에서 모두 빠진다.
        page.evaluate("document.querySelector('.chip[data-series=muscle] input').click()")
        hidden = page.evaluate(read_chart)
        self.assertFalse(hidden["chipChecked"])
        self.assertFalse(hidden["hasDataset"])
        self.assertEqual([True, True], hidden["legendsHidden"])
        self.assertFalse(hidden["yMuscleDisplay"])
        self.assertFalse(hidden["yTitleDisplay"])
        self.assertNotIn("골격근", hidden["ariaLabel"])

        # 골격근 데이터가 없는 요약(steady)에서는 칩과 범례, 오른쪽 축이 모두 숨는다.
        bare = self.open_page("steady").evaluate(read_chart)
        self.assertTrue(bare["chipHidden"])
        self.assertEqual([True, True], bare["legendsHidden"])
        self.assertFalse(bare["hasDataset"])
        self.assertFalse(bare["yMuscleDisplay"])

        # 좁은 화면과 중간 화면에서도 가로 넘침이 없다.
        for width in (320, 390, 720, 1080, 1440):
            with self.subTest(width=width):
                sized = self.open_page("muscle", width=width)
                overflow = sized.evaluate("document.documentElement.scrollWidth - window.innerWidth")
                self.assertLessEqual(overflow, 0)

    def test_no_console_warnings(self) -> None:
        """P8(W5): 콘솔 경고가 없다(Playwright가 서비스 워커를 막는다는 안내는 테스트 환경 탓이라 뺀다)."""
        messages: list[str] = []
        self.open_page("steady", console=messages)
        problems = [m for m in messages if m.split(":")[0] in ("warning", "error") and "Service Worker registration blocked" not in m]
        self.assertEqual([], problems)

    def test_encrypted_summary_config_and_private_log_unlock_via_vault(self) -> None:
        """전체 암호화 모드(vault v2): summary·config·private.enc.json이 코드로 열리고 localStorage 평문이 지워진다."""
        vault_spec = importlib.util.spec_from_file_location("vault_env_gw_browser", ROOT / "garmin-weight" / "scripts" / "vault_envelope.py")
        vault_env = importlib.util.module_from_spec(vault_spec)
        assert vault_spec.loader is not None
        vault_spec.loader.exec_module(vault_env)
        fixture = json.loads((ROOT / "tests" / "fixtures" / "vault" / "fixture.json").read_text(encoding="utf-8"))
        keys_json = (ROOT / "tests" / "fixtures" / "vault" / "site" / "vault" / "keys.json").read_text(encoding="utf-8")
        me_key = vault_env._unb64(fixture["scopes"]["me"]["key"], 32)
        me_kid = fixture["scopes"]["me"]["kid"]

        enc_summary = vault_env.encrypt_envelope(me_key, scope="me", kid=me_kid, name="garmin-weight/data/summary.json",
                                                 payload=steady_summary())
        enc_config = vault_env.encrypt_envelope(me_key, scope="me", kid=me_kid, name="garmin-weight/config.json",
                                                payload={"targetWeightKg": TARGET_KG, "displayName": "암호화 테스트"})
        enc_private = vault_env.encrypt_envelope(me_key, scope="me", kid=me_kid, name="garmin-weight/data/private.enc.json",
                                                 payload={"v": 1, "notes": [{"id": 1, "date": "2030-02-01", "title": "기록", "content": "2.5mg"}]})

        context = self.browser.new_context(viewport={"width": 1280, "height": 900}, service_workers="block")
        self.addCleanup(context.close)
        page = context.new_page()
        errors: list[str] = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        # 예전 v1 비밀번호가 localStorage에 남아 있어도 v2로 열리면 지워져야 한다.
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
        self.assertFalse(page.locator(".hero").is_visible())

        page.locator("#vaultGate .vault-entry__input").fill(fixture["codes"]["owner"])
        page.locator("#vaultGate .vault-entry__submit").click()

        page.wait_for_function("document.querySelector('.app').dataset.state === 'ready'")
        self.assertFalse(page.locator("#vaultGate").is_visible())
        self.assertTrue(page.locator("#vaultLockBtn").is_visible())
        self.assertEqual("84.5", page.locator("#currentWeight").text_content().strip())
        # 비공개 기록도 같은 vault 키로 자동 해제되고, 예전 localStorage 평문은 지워진다.
        page.wait_for_function("document.querySelectorAll('#privateLogList .private-log-item').length === 1")
        self.assertIsNone(page.evaluate("localStorage.getItem('gw-private-log-key')"))
        self.assertIsNone(page.evaluate("sessionStorage.getItem('gw-private-log-key')"))

        # 잠그기를 누르면 다시 잠금 화면으로 돌아간다.
        page.locator("#vaultLockBtn").click()
        page.wait_for_function("document.querySelector('.app').dataset.state === 'locked'")
        self.assertTrue(page.locator("#vaultGate").is_visible())
        self.assertEqual(0, page.locator("#privateLogList .private-log-item").count())
        self.assertEqual([], errors)

    def test_inbody_checkpoint_panel_and_chart_markers(self) -> None:
        """인바디 메모가 있으면 잠금 해제 시 전용 패널과 체중 차트 마커가 나타나고, 잠그면 비워진다."""
        notes = [
            {"id": 1, "date": "2030-01-15", "title": "인바디", "content": "체중 84.5kg\n골격근 30.2kg\n체지방 30.3kg\n체지방률 35.9%\n내장지방 14"},
            {"id": 2, "date": "2030-02-15", "title": "인바디", "content": "체중 82.0kg / 골격근 30.4kg / 체지방 27.9kg / 체지방률 34.0% / 내장지방 12"},
        ]
        envelope = private_log.encrypt({"v": 1, "notes": notes}, PRIVATE_KEY, iterations=100_000)
        page = self.open_page("steady", intercept=[("**/garmin-weight/data/private.enc.json*", lambda r: r.fulfill(json=envelope))])
        self.assertTrue(page.locator("#inbodyPanel").is_hidden())

        page.locator("#privateLog summary").click()
        page.fill("#privateLogInput", PRIVATE_KEY)
        page.click("#privateLogForm button[type=submit]")
        page.wait_for_selector("#inbodyPanel:not([hidden])", timeout=20000)

        self.assertEqual("근육 유지 · 지방 감량", page.text_content("#inbodyVerdict"))
        self.assertEqual(4, page.locator(".inbody-card").count())
        self.assertEqual(2, page.locator(".inbody-table tbody tr").count())
        self.assertIn("체지방 −2.4kg", page.text_content(".inbody-summary"))
        self.assertIn("골격근 +0.2kg", page.text_content(".inbody-summary"))
        self.assertEqual(2, page.locator(".private-log-inbody").count())

        # 차트에도 인바디 측정일 위치에 세로 마커와 라벨이 그려진다.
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

        # 잠그면 인바디 패널도 숨고 내용이 지워진다.
        page.click("#privateLogLock")
        self.assertTrue(page.locator("#inbodyPanel").is_hidden())
        self.assertEqual("", page.text_content("#inbodyBody"))


    def test_inbody_file_merges_with_notes_after_vault_unlock(self) -> None:
        """옮겨 둔 인바디 기록(inbody.enc.json)은 vault로 연 뒤에 패널과 차트에 들어가고, 기준일 전 측정은 접혀 있다.

        인바디 메모가 하나도 없어도 파일만으로 패널과 마커가 나와야 한다. 같은 날 메모와 파일이 겹칠 때의 규칙은
        node 테스트(garmin_weight_private_log.test.mjs)가 본다.
        """
        vault_spec = importlib.util.spec_from_file_location("vault_env_gw_inbody", ROOT / "garmin-weight" / "scripts" / "vault_envelope.py")
        vault_env = importlib.util.module_from_spec(vault_spec)
        assert vault_spec.loader is not None
        vault_spec.loader.exec_module(vault_env)
        fixture = json.loads((ROOT / "tests" / "fixtures" / "vault" / "fixture.json").read_text(encoding="utf-8"))
        keys_json = (ROOT / "tests" / "fixtures" / "vault" / "site" / "vault" / "keys.json").read_text(encoding="utf-8")
        me_key = vault_env._unb64(fixture["scopes"]["me"]["key"], 32)
        me_kid = fixture["scopes"]["me"]["kid"]

        def seal(name: str, payload: dict) -> dict:
            return vault_env.encrypt_envelope(me_key, scope="me", kid=me_kid, name=name, payload=payload)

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
        page.route("**/garmin-weight/config.json*", lambda r: r.fulfill(json=seal("garmin-weight/config.json", {"targetWeightKg": TARGET_KG})))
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

        # 파일에만 있는 측정일에도 차트 마커가 그려진다.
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
        # 장비 차이에 대한 안내 문구는 화면에 넣지 않는다(사용자 결정).
        self.assertNotIn("장비", page.text_content("#inbodyPanel"))

        page.locator("#vaultLockBtn").click()
        page.wait_for_function("document.querySelector('.app').dataset.state === 'locked'")
        self.assertTrue(page.locator("#inbodyPanel").is_hidden())
        self.assertEqual([], errors)

if __name__ == "__main__":
    unittest.main()
