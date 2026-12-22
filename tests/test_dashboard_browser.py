"""Dashboard integration checks with a local server and deterministic bus data."""
import datetime as dt
import functools
import http.server
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import sys
import threading
import unittest
from math import sin

ROOT = Path(__file__).resolve().parents[1]
T = dt.datetime(2026, 10, 28, 18, tzinfo=dt.timezone(dt.timedelta(hours=9)))

# 용량별 보기 시험 자료. 체중·날짜·용량은 모두 지어낸 값이다.
# 투약 전 28일, 용량 구간 5개(감량과 되돌아온 용량 포함), 마지막 구간은 17일째.
DOSE_START = dt.date(2030, 1, 1)
DOSE_TODAY = dt.date(2030, 6, 6)
DOSE_PLAN = ((28, 4, 2.5), (56, 4, 5), (84, 4, 7.5), (112, 4, 5), (140, 3, 7.5))  # (시작일 번호, 투약 횟수, mg)
DOSE_ANCHORS = ((0, 95.2), (28, 95.0), (56, 91.8), (84, 88.2), (112, 85.0), (140, 84.2), (156, 82.4))  # 구간 경계의 측정값
DOSE_CFG = {'heightCm': 175, 'startWeightKg': 96.0, 'checkpointWeightKg': 86.0, 'targetWeightKg': 76.0}
DOSE_NOW = '7.5mg 3주째 · 투약 19주째'
DOSE_TOTAL = '95.0 → 82.4 kg'
DOSE_CHANGE = '−12.6 kg (−13.3%)'
# 최근 구간 3개(용량, 기간과 체중, 변화, 주당 변화). 줄을 나누는 방법은 화면마다 다를 수 있어 빈칸은 빼고 비교한다.
DOSE_ROWS = [('7.5mg', '4주·88.2→85.0kg', '−3.2kg', '주당−0.80'),
             ('5mg', '4주·85.0→84.2kg', '−0.8kg', '주당−0.20'),
             ('7.5mg', '3주·84.2→82.4kg', '−1.8kg', '주당−0.79')]
DOSE_PARTS = ('#weight-dose-summary', '#weight-dose-view', '[data-view="dose"]')
RANGE_PARTS = ('#weight-range-summary', '#weight-change', '#weight-range-view', '#weight-chart', '#weight-range-view .chart-legend',
               '#weight-prediction-toggle', '#weight-prediction-note')

# SVG의 viewBox 폭이 화면의 실제 폭과 같고, 가로세로 배율이 모두 1이어서 글자가 찌그러지지 않는다.
SVG_FITS = """sel => {
    const svg=document.querySelector(sel+' svg'), box=svg?.viewBox.baseVal, m=svg?.getScreenCTM();
    if(!box || !m) return false;
    const width=svg.getBoundingClientRect().width;
    return width>0 && Math.abs(box.width-width)<=1 && Math.abs(m.a-1)<=.02 && Math.abs(m.d-1)<=.02;
}"""
BAR_RATIO = """([bar,fill]) => document.querySelector(fill).getBoundingClientRect().width
    / document.querySelector(bar).getBoundingClientRect().width"""
# 화면에 보이는 글자의 자리. 줄이 나뉘면 줄마다 하나씩이다. 차트(SVG)의 글자는 뺀다.
TEXT_BOXES = """sel => {
    const boxes=[], walker=document.createTreeWalker(document.querySelector(sel),NodeFilter.SHOW_TEXT);
    while(walker.nextNode()) {
        const node=walker.currentNode, parent=node.parentElement, range=document.createRange();
        if(!node.data.trim() || parent.closest('svg') || getComputedStyle(parent).visibility==='hidden') continue;
        range.selectNodeContents(node);
        for(const {left,top,right,bottom} of range.getClientRects()) if(right>left) boxes.push({text:node.data.trim(),left,top,right,bottom});
    }
    return boxes;
}"""
# 이 이름의 봉투는 푼 뒤에 붙잡아 둔다. window.releaseDecrypt()를 부르면 돌려준다.
HOLD_DECRYPT = """name => {
    const decrypt=window.Vault.decryptEnvelope, gate=new Promise(resolve=>{ window.releaseDecrypt=resolve; });
    window.decryptHeld=false;
    window.Vault.decryptEnvelope=async (envelope,target)=>{
        const payload=await decrypt(envelope,target);
        if(target===name) { window.decryptHeld=true; await gate; }
        return payload;
    };
}"""
# 용량별 보기가 생기기 전의 HTML을 흉내 낸다. 새 요소와 스크립트를 빼고, 자리만 있던 요소에서는 새 id만 뺀다.
OLD_HTML = """async () => {
    const doc=new DOMParser().parseFromString(await (await fetch('dashboard.html')).text(),'text/html');
    doc.querySelectorAll('#weight-dose-summary,#weight-dose-view,[data-view="dose"],#weight-forecast-caveat,script[src*="dose-trend"]').forEach(e=>e.remove());
    doc.querySelectorAll('#weight-range-summary,#weight-range-view,#weight-stats,#weight-goal-cell').forEach(e=>e.removeAttribute('id'));
    doc.querySelector('#weight-panel').removeAttribute('data-dose');
    return '<!doctype html>'+doc.documentElement.outerHTML;
}"""


def load_script(name):
    path = ROOT / 'garmin-weight' / 'scripts' / f'{name}.py'
    spec = importlib.util.spec_from_file_location(f'{name}_for_dashboard', path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def dose_daily():
    """2030-01-01부터 DOSE_TODAY까지의 측정. 투약일과 마지막 날은 늘 재고, 다른 날은 가끔 거른다."""
    dose_days = {start + 7 * k for start, count, _ in DOSE_PLAN for k in range(count)}
    daily = []
    for (a, from_kg), (b, to_kg) in zip(DOSE_ANCHORS, DOSE_ANCHORS[1:]):
        for i in range(a, b):
            kg = from_kg + (to_kg - from_kg) * (i - a) / (b - a)
            if i not in dose_days:
                kg = None if i % 6 == 4 else kg + .15 * sin(i)
            daily.append({'date': (DOSE_START + dt.timedelta(days=i)).isoformat(), 'valueKg': None if kg is None else round(kg, 2)})
    daily.append({'date': DOSE_TODAY.isoformat(), 'valueKg': DOSE_ANCHORS[-1][1]})
    return daily


def dose_notes(plan=DOSE_PLAN):
    days = [(start + 7 * k, mg) for start, count, mg in plan for k in range(count)]
    return [{'id': n, 'date': (DOSE_START + dt.timedelta(days=day)).isoformat(), 'title': '투약', 'content': f'{mg:g}mg'}
            for n, (day, mg) in enumerate(days, 1)]


def dose_summary(last_kg=None):
    daily = dose_daily()
    if last_kg is not None:
        daily[-1]['valueKg'] = last_kg
    prediction = [{'date': (DOSE_TODAY + dt.timedelta(days=n)).isoformat(), 'valueKg': kg}
                  for n, kg in ((7, 82.0), (14, 81.6), (30, 80.9), (84, 78.8))]
    stamp = f'{DOSE_TODAY.isoformat()}T01:00:00Z'
    return {
        'generatedAt': stamp, 'sync': {'status': 'ok', 'lastAttemptAt': stamp, 'lastSuccessAt': stamp, 'failedEndpoints': []},
        'current': {'weightKg': daily[-1]['valueKg'], 'weightDate': DOSE_TODAY.isoformat(), 'weightEwmaKg': 83.0, 'bodyFatPercent': 29.2, 'muscleMassKg': 33.1},
        'rolling': {'last7StepsAvg': 7359, 'last7ExerciseMinutes': 190, 'lossRateDetail': {'blended': 0.42}, 'exerciseTrend': {'deltaPct': 0.026}},
        'predictions': {'oneMonthWeightKg': 80.9, 'threeMonthWeightKg': 78.8},
        'modelDiagnostics': {'confidence': {'level': 'high', 'reasons': []}, 'trend': {'predictionEnabled': True},
                             'longRange': {'horizon': '84d', 'status': 'unverified'}},
        'predictionCI': {'series': [{'date': p['date'], 'central': p['valueKg'], 'lower80': p['valueKg'] - 1, 'upper80': p['valueKg'] + 1} for p in prediction]},
        'series': {'daily': daily, 'ewma': [p for p in daily if p['valueKg'] is not None], 'prediction': prediction},
    }


def squash(text):
    return re.sub(r'\s+', '', text or '')


def row_parts(text):
    """구간 목록 한 줄에서 용량, "N주 · 시작 → 끝", 변화, 주당 변화를 꺼낸다. 놓인 순서와 나눈 요소는 보지 않는다."""
    rest, found = squash(text), {}
    for key, pattern in (('name', r'[\d.]+mg'), ('span', r'\d+주·[\d.–]+→[\d.–]+kg'), ('week', r'주당[−+]?\d+\.\d\d'), ('change', r'[−+]?\d+\.\dkg')):
        match = re.search(pattern, rest)
        found[key] = match.group() if match else ''
        if match:
            rest = f'{rest[:match.start()]}|{rest[match.end():]}'
    return found['name'], found['span'], found['change'], found['week']


class DashboardBrowserTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not importlib.util.find_spec('playwright'):
            raise unittest.SkipTest('Playwright unavailable')
        from playwright.sync_api import sync_playwright
        class QuietHandler(http.server.SimpleHTTPRequestHandler):
            def log_message(self, *args): pass
        # 대기열이 기본값(5)이면 브라우저 테스트를 여럿 함께 돌릴 때 Windows가 연결을 거부해서 페이지 파일이 빠진다.
        http.server.ThreadingHTTPServer.request_queue_size = 128
        cls.server = http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(QuietHandler,directory=str(ROOT)))
        cls.thread = threading.Thread(target=cls.server.serve_forever,daemon=True)
        cls.thread.start()
        cls.pw = sync_playwright().start()
        cls.browser = cls.pw.chromium.launch(executable_path=os.getenv('BROWSER_EXECUTABLE') or shutil.which('chromium') or cls.pw.chromium.executable_path,headless=True)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()

    def open_page(self, width=1280, fail_weight=False, fail_bus=False, stale=False, storage=None, frozen=False):
        """시계는 T에서 시작해 실제 시간처럼 간다. frozen이면 T에 멈춰 있고 타이머만 돈다.

        퇴근까지 남은 시간은 T에서 1초만 지나도 분이 바뀐다. 분까지 맞춰 보는 테스트는 frozen으로 열어야 PC가 바빠도 결과가 같다.
        """
        context = self.browser.new_context(viewport={'width':width,'height':1000},timezone_id='Asia/Seoul',color_scheme='light')
        self.addCleanup(context.close)
        page = context.new_page()
        errors=[]
        page.on('pageerror',lambda e: errors.append(str(e)))
        self.record_private_requests(page)
        if frozen: page.clock.set_fixed_time(T)
        else: page.clock.install(time=T)
        state={'start':{'h':8,'m':37},'end':{'h':18,'m':30},'baseH':8,'baseM':0,'breakH':1,'breakM':0,'notifyEnabled':False}
        cfg={'enabled':True,'leads':[5],'windows':[],'armedAtMs':int(T.timestamp()*1000)-3600000}
        page.add_init_script('localStorage.setItem("wht.state.v2",'+json.dumps(json.dumps(state))+');localStorage.setItem("busAlarm.v1.cfg",'+json.dumps(json.dumps(cfg))+');'
            +''.join(f'localStorage.setItem({json.dumps(k)},{json.dumps(json.dumps(v))});' for k,v in (storage or {}).items()))
        status={'last_poll':(T-dt.timedelta(minutes=4) if stale else T).isoformat(),'current_veh_id':11,'predict_sec':1200,'location_no':4,
                'remain_seat':16,'collect_window':'16:00-22:00','poll_interval_sec':60,'safety':{
                    'observation_ts':T.isoformat(),'api_arrival_ts':(T+dt.timedelta(minutes=20)).isoformat(),
                    'safe_arrival_ts':(T+dt.timedelta(minutes=14)).isoformat(),
                    'corrected_arrival_ts':(T+dt.timedelta(minutes=18)).isoformat(),
                    'method':'trip_lower_quantile','sample_trips':50}}
        page.route('**/feeds/bus-arrival/status.json?*',lambda r:r.fulfill(json=status))
        page.route('**/feeds/bus-arrival/summary.json?*',lambda r:r.fulfill(json={'recent_predictions':[],'recent_arrivals':[],'today':{}}))
        page.route('**/feeds/bus-arrival/holidays.json?*',lambda r:r.fulfill(json={'years':[2026],'dates':{}}))
        page.route('**/feeds/bus-arrival/arrival_log.csv?*',lambda r:r.fulfill(body='ts_kst,vehId,est_arrival_ts\n'))
        page.route('**/garmin-weight/data/summary.json',lambda r:r.fulfill(json={
            'generatedAt':T.isoformat(),
            'current':{'weightKg':84.3,'weightDate':'2026-10-28','bodyFatPercent':29.2},
            'rolling':{'last7StepsAvg':7359,'last7ExerciseMinutes':190,'lossRateDetail':{'blended':-0.09},'exerciseTrend':{'deltaPct':0.026}},
            'predictions':{'oneMonthWeightKg':84.34,'threeMonthWeightKg':85.07},
            'modelDiagnostics':{'confidence':{'level':'low','reasons':['최근 측정률이 낮음']},'trend':{'predictionEnabled':True}},
            'predictionCI':{'series':[{'date':'2026-11-04','central':84.05,'lower80':83.5,'upper80':84.6},
                {'date':'2026-11-11','central':84.3,'lower80':83.3,'upper80':85.3},
                {'date':'2026-11-26','central':84.34,'lower80':83.26,'upper80':85.42},
                {'date':'2027-01-21','central':85.07,'lower80':83.2,'upper80':86.9}]},
            'series':{'daily':[{'date':'2026-10-01','valueKg':84.8},{'date':'2026-10-14','valueKg':None},{'date':'2026-10-28','valueKg':84.3}],
                'ewma':[{'date':'2026-10-01','valueKg':84.7},{'date':'2026-10-28','valueKg':83.98}],
                'prediction':[{'date':'2026-10-29','valueKg':83.98},{'date':'2026-11-04','valueKg':84.05},
                    {'date':'2026-11-11','valueKg':84.3},{'date':'2026-11-26','valueKg':84.34},
                    {'date':'2027-01-21','valueKg':85.07}]}}))
        page.route('**/garmin-weight/config.json',lambda r:r.fulfill(json={'targetWeightKg':78}))
        if fail_weight: page.route('**/garmin-weight/data/summary.json',lambda r:r.fulfill(status=503,body='unavailable'))
        if fail_bus: page.route('**/bus-arrival/index.html',lambda r:r.fulfill(status=503,body='unavailable'))
        page.goto(f'http://127.0.0.1:{self.server.server_port}/dashboard.html')
        return page,errors

    @staticmethod
    def vault_fixture():
        return json.loads((ROOT / 'tests' / 'fixtures' / 'vault' / 'fixture.json').read_text(encoding='utf-8'))

    def seal(self, name, payload):
        """시험 키로 봉투를 만든다. name은 봉투에 묶인 사이트 이름이라 받는 쪽의 이름과 다르면 풀리지 않는다."""
        if not hasattr(type(self), 'vault_env'):
            type(self).vault_env = load_script('vault_envelope')
        me = self.vault_fixture()['scopes']['me']
        return self.vault_env.encrypt_envelope(self.vault_env._unb64(me['key'], 32), scope='me', kid=me['kid'], name=name, payload=payload)

    def seal_notes(self, notes):
        return self.seal('garmin-weight/data/private.enc.json', {'v': 1, 'notes': notes})

    def open_sealed(self, width=1280, private=None, summary=None, unlock=True):
        """잠긴 요약·설정·메모로 대시보드를 연다. 돌려주는 server를 고치면 다음 요청부터 그 자료가 나간다.
        값이 숫자면 그 상태 코드로 답하고, 목록이면 답하지 않고 요청을 그 목록에 모은다(나중에 fulfill로 답한다)."""
        from playwright.sync_api import expect
        keys_json = (ROOT / 'tests' / 'fixtures' / 'vault' / 'site' / 'vault' / 'keys.json').read_text(encoding='utf-8')
        summary = summary or dose_summary()
        server = {'summary': self.seal('garmin-weight/data/summary.json', summary),
                  'config': self.seal('garmin-weight/config.json', DOSE_CFG),
                  'private': self.seal_notes(dose_notes()) if private is None else private}

        def serve(key):
            def handler(route):
                body = server[key]
                if isinstance(body, list): body.append(route)
                elif isinstance(body, int): route.fulfill(status=body, body='unavailable')
                else: route.fulfill(json=body)
            return handler

        context = self.browser.new_context(viewport={'width': width, 'height': 1000}, timezone_id='Asia/Seoul', color_scheme='light', service_workers='block')
        self.addCleanup(context.close)
        page = context.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        self.record_private_requests(page)
        noon = dt.datetime.combine(DOSE_TODAY, dt.time(12), tzinfo=T.tzinfo)
        page.clock.set_fixed_time(noon)
        page.route('**/vault/keys.json', lambda r: r.fulfill(status=200, content_type='application/json', body=keys_json))
        page.route('**/garmin-weight/data/summary.json*', serve('summary'))
        page.route('**/garmin-weight/config.json*', serve('config'))
        page.route('**/garmin-weight/data/private.enc.json*', serve('private'))
        page.route('**/garmin-weight/inbody.enc.json*', lambda r: r.fulfill(status=404, body='none'))
        page.route('**/feeds/bus-arrival/status.json?*', lambda r: r.fulfill(json={'last_poll': noon.isoformat(), 'predict_sec': 1200}))
        page.route('**/feeds/bus-arrival/summary.json?*', lambda r: r.fulfill(json={'recent_predictions': [], 'recent_arrivals': [], 'today': {}}))
        page.route('**/feeds/bus-arrival/holidays.json?*', lambda r: r.fulfill(json={'years': [2030], 'dates': {}}))
        page.route('**/feeds/bus-arrival/arrival_log.csv?*', lambda r: r.fulfill(body='ts_kst,vehId,est_arrival_ts\n'))
        page.goto(f'http://127.0.0.1:{self.server.server_port}/dashboard.html')
        expect(page.locator('#weight-panel')).to_have_attribute('data-locked', 'true')
        if unlock:
            self.unlock(page)
            expect(page.locator('#weight')).to_have_text(f"{summary['current']['weightKg']:.1f}")
        return page, errors, server

    def unlock(self, page):
        page.locator('#weight-vault-gate .vault-entry__input').fill(self.vault_fixture()['codes']['owner'])
        page.locator('#weight-vault-gate .vault-entry__submit').click()

    @staticmethod
    def record_private_requests(page):
        page.private_requests = []
        page.on('request', lambda r: page.private_requests.append(r.url) if 'private.enc.json' in r.url else None)

    def assert_dose_view(self, page):
        from playwright.sync_api import expect
        expect(page.locator('#weight-panel')).to_have_attribute('data-dose', 'on')
        for selector in DOSE_PARTS:
            expect(page.locator(selector)).to_be_visible()
        for selector in RANGE_PARTS:
            expect(page.locator(selector)).to_be_hidden()
        expect(page.locator('[data-view="dose"]')).to_have_attribute('aria-pressed', 'true')
        for days in (30, 60):
            expect(page.locator(f'[data-days="{days}"]')).to_have_attribute('aria-pressed', 'false')
        expect(page.locator('#weight-dose-chart svg')).to_be_visible()

    def assert_range_view(self, page, days):
        from playwright.sync_api import expect
        for selector in RANGE_PARTS:
            expect(page.locator(selector)).to_be_visible()
        for selector in DOSE_PARTS[:2]:
            expect(page.locator(selector)).to_be_hidden()
        expect(page.locator('[data-view="dose"]')).to_have_attribute('aria-pressed', 'false')
        for each in (30, 60):
            expect(page.locator(f'[data-days="{each}"]')).to_have_attribute('aria-pressed', str(each == days).lower())
        expect(page.locator('#weight-chart svg')).to_be_visible()

    def refresh_sealed(self, page, server, last_kg):
        """새 체중으로 새로고침한다. 새 체중이 보이면 새 요약이 그려진 것이다."""
        from playwright.sync_api import expect
        server['summary'] = self.seal('garmin-weight/data/summary.json', dose_summary(last_kg))
        page.locator('#weight-refresh').click()
        expect(page.locator('#weight')).to_have_text(f'{last_kg:.1f}')

    def assert_weight_locked(self, page):
        """카드가 잠긴 채이고 용량이나 거기서 나온 글자가 없다."""
        from playwright.sync_api import expect
        expect(page.locator('#weight-panel')).to_have_attribute('data-locked', 'true')
        expect(page.locator('#weight-vault-gate')).to_be_visible()
        for selector in DOSE_PARTS + RANGE_PARTS + ('#weight',):
            expect(page.locator(selector)).to_be_hidden()
        self.assertNotRegex(page.locator('#weight-panel').evaluate('e=>e.outerHTML'), r'\d\s*mg')

    @staticmethod
    def text_outside_card(page):
        card = page.locator('#weight-panel').bounding_box()
        return [box['text'] for box in page.evaluate(TEXT_BOXES, '#weight-panel')
                if box['left'] < card['x'] - 1 or box['right'] > card['x'] + card['width'] + 1]

    def test_one_document_shared_settings_and_bus_controls(self):
        from playwright.sync_api import expect
        page,errors=self.open_page(frozen=True)
        expect(page.locator('#weight')).to_have_text('84.3')
        expect(page.locator('#verdict-text')).to_contain_text('8분')
        artifact=os.getenv('DASHBOARD_SCREENSHOT_DIR')
        if artifact:
            Path(artifact).mkdir(parents=True,exist_ok=True)
            page.screenshot(path=str(Path(artifact)/'dashboard-desktop.png'),full_page=True)
        self.assertEqual(len(page.frames),1)
        self.assertIsNone(page.evaluate('window.Chart'))
        self.assertEqual(page.locator('#work-start').input_value(),'08:37')
        self.assertEqual(page.locator('#remain').inner_text(),'00:30')
        page.locator('#work-end').fill('19:00')
        page.locator('#work-end').dispatch_event('change')
        self.assertEqual(page.evaluate('JSON.parse(localStorage.getItem("wht.state.v2")).end.h'),19)
        expect(page.locator('#remain')).to_have_text('01:00')
        page.locator('#open-settings').click()
        expect(page.locator('#alarm-settings')).to_have_attribute('open','')
        page.locator('#walk').fill('10')
        page.locator('#walk').dispatch_event('change')
        expect(page.locator('#verdict-text')).to_contain_text('3분')
        self.assertEqual(page.evaluate('localStorage.getItem("busWalkMinutes")'),'10')
        expect(page.locator('#clock-card')).to_be_visible()
        expect(page.locator('#clock-view')).to_be_visible()
        self.assertFalse(page.evaluate('document.documentElement.scrollWidth > innerWidth'))
        self.assertEqual(errors,[])

    def test_weight_chart_forecast_window_is_two_weeks(self):
        from playwright.sync_api import expect
        page,errors=self.open_page()
        expect(page.locator('#chart-caption')).to_have_text('과거 30일 · 앞으로 2주 예상')
        expect(page.locator('#weight-quarter')).to_have_text('85.1 kg')
        # The published three-month summary remains; only the visualized points are trimmed.
        self.assertIn('2026-11-11',page.locator('#weight-chart').get_attribute('aria-label'))
        self.assertNotIn('2026-11-26',page.locator('#weight-chart').get_attribute('aria-label'))
        self.assertNotIn('2027-01-21',page.locator('#weight-chart').get_attribute('aria-label'))
        expect(page.locator('.chart-band')).to_have_count(1)
        page.locator('[data-days="60"]').click()
        expect(page.locator('#chart-caption')).to_have_text('과거 60일 · 앞으로 2주 예상')
        self.assertEqual(errors,[])

    def test_entire_dashboard_stays_light_under_dark_os(self):
        from playwright.sync_api import expect
        page,errors=self.open_page(width=360)
        expect(page.locator('#weight-chart svg')).to_be_visible()
        expect(page.locator('#verdict-text')).to_contain_text('8분')
        self.assertFalse(page.evaluate('document.documentElement.scrollWidth > innerWidth'))
        artifact=os.getenv('DASHBOARD_SCREENSHOT_DIR')
        if artifact:
            Path(artifact).mkdir(parents=True,exist_ok=True)
            page.screenshot(path=str(Path(artifact)/'dashboard-mobile.png'),full_page=True)
        # All four panels and the embedded bus share the light desk palette.
        self.assertEqual(page.locator('#theme').count(),0)
        light_palette=page.evaluate("""() => ({
            scheme:getComputedStyle(document.documentElement).colorScheme,
            ink:getComputedStyle(document.documentElement).getPropertyValue('--ink').trim(),
            background:getComputedStyle(document.body).backgroundColor,
            panels:['#work-panel','#bus-panel','#clock-card','#weight-panel'].map(sel=>
                getComputedStyle(document.querySelector(sel)).backgroundColor)
        })""")
        page.emulate_media(color_scheme='dark')
        dark_os_palette=page.evaluate("""() => ({
            scheme:getComputedStyle(document.documentElement).colorScheme,
            ink:getComputedStyle(document.documentElement).getPropertyValue('--ink').trim(),
            background:getComputedStyle(document.body).backgroundColor,
            panels:['#work-panel','#bus-panel','#clock-card','#weight-panel'].map(sel=>
                getComputedStyle(document.querySelector(sel)).backgroundColor)
        })""")
        self.assertEqual(dark_os_palette,light_palette)
        self.assertEqual(light_palette['scheme'],'light')
        self.assertEqual(light_palette['ink'],'#24352e')
        self.assertEqual(light_palette['panels'][1],'rgb(255, 255, 255)')
        self.assertEqual(len(set(light_palette['panels'])),1)
        bus_ink=page.locator('#hero').evaluate('e=>getComputedStyle(e.getRootNode().host).getPropertyValue("--ink").trim()')
        self.assertEqual(bus_ink,light_palette['ink'])
        # The shadow widget must use the desk controls and typography, too.
        for prop in ('fontFamily','color'):
            self.assertEqual(page.locator('#hero').evaluate('(e,p)=>getComputedStyle(e)[p]',prop),
                             page.locator('#work-panel').evaluate('(e,p)=>getComputedStyle(e)[p]',prop))
        self.assertEqual(page.locator('#open-settings').evaluate('e=>getComputedStyle(e).borderRadius'),
                         page.locator('#work-notify').evaluate('e=>getComputedStyle(e).borderRadius'))
        headings=page.locator('.panel-heading').evaluate_all('els=>els.map(e=>{const s=getComputedStyle(e);return [s.paddingBottom,s.marginBottom,s.borderBottomColor].join("|")})')
        self.assertEqual(len(set(headings)),1)
        self.assertEqual(page.locator('#arrival-main-time').inner_text(),'18:20')
        self.assertEqual(page.locator('#departure-time-main').inner_text(),'출발 18:08')
        page.locator('[data-days="60"]').click()
        expect(page.locator('[data-days="60"]')).to_have_attribute('aria-pressed','true')
        self.assertEqual(errors,[])
        artifact=os.getenv('DASHBOARD_SCREENSHOT_DIR')
        if artifact:
            Path(artifact).mkdir(parents=True,exist_ok=True)
            page.evaluate("document.activeElement.blur(); window.scrollTo({top:0,behavior:'instant'})")
            page.screenshot(path=str(Path(artifact)/'dashboard-mobile-dark.png'),full_page=True)

    def test_partial_failures_keep_work_and_stale_bus_uncertainty(self):
        from playwright.sync_api import expect
        page,errors=self.open_page(fail_weight=True,stale=True,frozen=True)
        expect(page.locator('#weight-status')).to_contain_text('불러오지 못했습니다')
        expect(page.locator('#verdict-text')).to_contain_text('판단 보류')
        expect(page.locator('#remain')).to_have_text('00:30')
        self.assertEqual(errors,[])

    def test_time_nudges_save_wrap_and_update_countdown(self):
        from playwright.sync_api import expect
        page,errors=self.open_page(frozen=True)
        page.get_by_role('button',name='퇴근 5분 늦추기',exact=True).click()
        expect(page.locator('#work-end')).to_have_value('18:35')
        expect(page.locator('#remain')).to_have_text('00:35')
        page.get_by_role('button',name='출근 1분 앞당기기',exact=True).click()
        expect(page.locator('#work-start')).to_have_value('08:36')
        self.assertEqual(page.evaluate('JSON.parse(localStorage.getItem("wht.state.v2")).start.m'),36)
        page.locator('#work-end').fill('23:59')
        page.locator('#work-end').dispatch_event('change')
        page.get_by_role('button',name='퇴근 1분 늦추기',exact=True).click()
        expect(page.locator('#work-end')).to_have_value('00:00')
        expect(page.locator('#work-message')).to_contain_text('퇴근 00:00')
        page.get_by_role('button',name='퇴근 5분 앞당기기',exact=True).focus()
        page.keyboard.press('Enter')
        expect(page.locator('#work-end')).to_have_value('23:55')
        self.assertEqual(page.evaluate('JSON.parse(localStorage.getItem("wht.state.v2")).end'),{'h':23,'m':55})
        self.assertEqual(errors,[])

    def test_forecast_toggle_confidence_missing_data_and_refresh_failure(self):
        from playwright.sync_api import expect
        page,errors=self.open_page()
        expect(page.locator('#weight-month')).to_have_text('84.3 kg')
        expect(page.locator('#weight-quarter')).to_have_text('85.1 kg')
        expect(page.locator('#weight-trend')).to_have_text('+0.09 kg/주')
        expect(page.locator('#weight-prediction-note')).to_contain_text('신뢰도 낮음')
        expect(page.locator('#weight-prediction-note')).to_contain_text('최근 측정률이 낮음')
        expect(page.locator('.chart-band')).to_have_count(1)
        expect(page.locator('.chart-trend')).to_have_count(1)
        page.locator('#weight-prediction-toggle').click()
        expect(page.locator('.chart-prediction')).to_have_count(0)
        expect(page.locator('.chart-band')).to_have_count(0)
        expect(page.locator('#chart-end')).to_have_text('10.28')
        page.locator('[data-days="60"]').click()
        expect(page.locator('#weight-prediction-toggle')).to_have_attribute('aria-pressed','false')
        page.locator('#weight-prediction-toggle').click()
        expect(page.locator('.chart-prediction')).to_have_count(1)
        page.route('**/garmin-weight/data/summary.json',lambda r:r.fulfill(status=503))
        page.locator('#weight-refresh').click()
        expect(page.locator('#weight-status')).to_contain_text('이전 기록 표시 중')
        expect(page.locator('.chart-prediction')).to_have_count(1)
        page.route('**/garmin-weight/data/summary.json',lambda r:r.fulfill(json={
            'current':{'weightKg':84},'series':{'daily':[{'date':'2026-10-28','valueKg':84}]},
            'predictions':{'oneMonthWeightKg':80},'modelDiagnostics':{'trend':{'predictionEnabled':False,'disabledReason':'측정일 부족'}}}))
        page.locator('#weight-refresh').click()
        expect(page.locator('#weight-prediction-note')).to_have_text('예상 보류 · 측정일 부족')
        expect(page.locator('#weight-month')).to_have_text('예상 보류')
        expect(page.locator('.chart-prediction')).to_have_count(0)
        expect(page.locator('.chart-dot')).to_have_count(1)
        self.assertEqual(errors,[])

    def test_three_month_value_is_marked_as_a_long_range_estimate(self):
        """체중 요약의 longRange가 ok가 아니면 신뢰도 등급이 높아도 3개월 값이 장기 추정이라고 적는다(garmin-weight 재검토 MD5)."""
        from playwright.sync_api import expect
        page,errors=self.open_page()
        note=page.locator('#weight-prediction-note')
        expect(note).to_contain_text('2주 예상 신뢰도 낮음')
        expect(note).not_to_contain_text('3개월 뒤 예상')  # longRange가 없는 예전 요약

        def summary(status):
            return {'generatedAt':T.isoformat(),'current':{'weightKg':84,'weightDate':'2026-10-28'},
                    'series':{'daily':[{'date':'2026-10-27','valueKg':84.2},{'date':'2026-10-28','valueKg':84}]},
                    'predictions':{'oneMonthWeightKg':83.5,'threeMonthWeightKg':82.0},
                    'modelDiagnostics':{'confidence':{'level':'high','reasons':[]},'trend':{'predictionEnabled':True},
                                        'longRange':{'horizon':'84d','status':status}}}

        def serve(status):
            payload=summary(status)
            page.route('**/garmin-weight/data/summary.json',lambda r:r.fulfill(json=payload))
            page.locator('#weight-refresh').click()

        for status,phrase in (('worse_than_flat',"84일 비교에서 '변화 없음' 가정보다 오차가 큼"),('unverified','84일 비교 기록 부족')):
            with self.subTest(status=status):
                serve(status)
                expect(note).to_contain_text('신뢰도 높음')
                expect(note).to_contain_text(f'3개월 뒤 예상은 참고로만 보세요({phrase})')
                expect(note).to_have_class(re.compile(r'\bis-caution\b'))
                expect(page.locator('#weight-quarter')).to_have_text('82.0 kg')
        serve('ok')
        expect(note).to_contain_text('신뢰도 높음')
        expect(note).not_to_contain_text('3개월 뒤 예상')
        expect(note).not_to_have_class(re.compile(r'\bis-caution\b'))
        self.assertEqual(errors,[])

    def test_weight_card_edges(self):
        """garmin-weight 재검토 FE10: 내부 코드가 그대로 나오던 보류 사유, "−0.0 kg", 없던 수집 지연 표시, 검색 노출."""
        from playwright.sync_api import expect
        page,errors=self.open_page()
        expect(page.locator('meta[name="robots"]')).to_have_attribute('content','noindex')
        expect(page.locator('#weight-status')).to_contain_text('기록 정리')  # sync 블록이 없는 예전 요약

        def serve(**changes):
            payload={'generatedAt':T.isoformat(),'current':{'weightKg':84.26,'weightDate':'2026-10-28'},
                     'rolling':{'lossRateDetail':{'blended':-0.004},'exerciseTrend':{'deltaPct':-0.0004}},
                     'series':{'daily':[{'date':'2026-10-01','valueKg':84.3},{'date':'2026-10-28','valueKg':84.26}]},
                     'predictions':{'oneMonthWeightKg':84.2,'threeMonthWeightKg':84.1},
                     'modelDiagnostics':{'confidence':{'level':'high','reasons':[]},'trend':{'predictionEnabled':True}},**changes}
            page.route('**/garmin-weight/data/summary.json',lambda r:r.fulfill(json=payload))
            page.locator('#weight-refresh').click()

        # 반올림하면 0인 값에는 부호가 없다.
        serve()
        expect(page.locator('#weight-change')).to_have_text('0.0 kg')
        expect(page.locator('#weight-trend')).to_have_text('0.00 kg/주')
        expect(page.locator('#weight-activity-trend')).to_contain_text('운동 칼로리 0.0%')

        # 잠기지 않은 요약에서는 메모를 받지 않는다. 30일 보기가 기본이고 용량별 버튼이 없다.
        self.assert_range_view(page,30)
        expect(page.locator('[data-view="dose"]')).to_be_hidden()
        self.assertEqual(page.private_requests,[])

        # 목표는 한 번만 나온다. 진행 막대가 보이면 "목표 체중" 칸을 빼고, 시작 체중이 없어 막대가 숨으면 칸을 둔다.
        goal_label=page.locator('#weight-panel').get_by_text('목표 체중',exact=True)
        expect(page.locator('#weight-goal-progress')).to_be_visible()
        expect(page.locator('#weight-goal')).to_be_hidden()
        expect(goal_label).to_be_hidden()
        serve(series={'daily':[{'date':'2026-10-28','valueKg':None}]})
        expect(page.locator('#weight-goal-progress')).to_be_hidden()
        expect(page.locator('#weight-goal')).to_be_visible()
        expect(page.locator('#weight-goal')).to_have_text('78.0 kg')
        expect(goal_label).to_be_visible()

        # 측정한 날은 이름표 옆에 적고, 3일 이상 지났으면 주의색으로 며칠 지났는지 적는다.
        heading=page.locator('#weight-panel .weight-heading')
        expect(heading).to_contain_text('최근 측정 체중')
        expect(heading).to_contain_text('10월 28일')
        expect(page.locator('#weight-measured')).not_to_have_class(re.compile(r'\bis-caution\b'))
        serve(current={'weightKg':84.26,'weightDate':'2026-10-24'})
        expect(page.locator('#weight-measured')).to_contain_text('4일')
        expect(page.locator('#weight-measured')).to_have_class(re.compile(r'\bis-caution\b'))

        # 보류 사유는 내부 코드가 아니라 문장으로 나온다.
        serve(modelDiagnostics={'trend':{'predictionEnabled':False,'disabledReason':'insufficient_data'}})
        expect(page.locator('#weight-prediction-note')).to_have_text('예상 보류 · 예상에 필요한 기록이 부족합니다.')
        serve(modelDiagnostics={'trend':{'predictionEnabled':False,'disabledReason':'some_new_code'}})
        expect(page.locator('#weight-prediction-note')).to_have_text('예상 보류 · 예상에 필요한 기록이 부족합니다.')

        # 마지막 수집 성공이 24시간을 넘으면 알린다. 요약을 만든 시각이 아니라 수집 시각을 본다.
        status=page.locator('#weight-status')
        serve(sync={'lastSuccessAt':(T-dt.timedelta(hours=2)).isoformat()})
        expect(status).to_contain_text('동기화')
        expect(status).not_to_contain_text('동기화 안 됨')
        expect(status).not_to_have_class(re.compile(r'\bis-caution\b'))
        serve(sync={'lastSuccessAt':(T-dt.timedelta(hours=30)).isoformat()})
        expect(status).to_contain_text('30시간째 동기화 안 됨')
        expect(status).to_have_class(re.compile(r'\bis-caution\b'))
        self.assertEqual(errors,[])

    def test_responsive_controls_navigation_and_expanded_forms(self):
        from playwright.sync_api import expect
        page,errors=self.open_page(width=320)
        expect(page.locator('#weight-chart svg')).to_be_visible()
        page.emulate_media(reduced_motion='reduce')
        for width in (320,360,390,768,960,1024,1440):
            page.set_viewport_size({'width':width,'height':1000})
            self.assertFalse(page.evaluate('document.documentElement.scrollWidth > innerWidth'),width)
            self.assertTrue(page.locator('#weight-chart').evaluate('e=>e.querySelector("svg").getBoundingClientRect().bottom <= e.getBoundingClientRect().bottom + 1'),width)
            # Minute controls have generous vertical touch targets at all sizes.
            self.assertTrue(page.locator('[data-start-nudge]').evaluate_all('els=>els.every(e=>e.getBoundingClientRect().height >= 44)'))
        page.set_viewport_size({'width':320,'height':1000})
        page.locator('.section-nav a[href="#weight-panel"]').click()
        expect(page.locator('#weight-panel')).to_be_focused()
        expect(page.locator('.section-nav a')).to_have_count(4)
        self.assertFalse(page.evaluate('document.documentElement.scrollWidth > innerWidth'))
        self.assertEqual(errors,[])

    def test_failed_bus_can_retry_without_losing_other_panels(self):
        from playwright.sync_api import expect
        page,errors=self.open_page(fail_bus=True)
        expect(page.locator('#bus-error')).to_be_visible()
        expect(page.locator('#weight')).to_have_text('84.3')
        page.unroute('**/bus-arrival/index.html')
        page.locator('#bus-retry').click()
        expect(page.locator('#verdict-text')).to_contain_text('8분')
        expect(page.locator('#bus-error')).to_be_hidden()
        self.assertEqual(errors,[])

    def test_hidden_dashboard_skips_painting_then_refreshes_on_visibility(self):
        from playwright.sync_api import expect
        page,errors=self.open_page()
        expect(page.locator('#verdict-text')).to_contain_text('8분')
        remain=page.locator('#remain').inner_text()
        page.evaluate("Object.defineProperty(document,'hidden',{configurable:true,get:()=>window.fakeHidden});window.fakeHidden=true;")
        page.clock.fast_forward(60000)
        expect(page.locator('#alarm-banner')).to_be_hidden()
        expect(page.locator('#remain')).to_have_text(remain)
        page.evaluate("window.fakeHidden=false;document.dispatchEvent(new Event('visibilitychange'))")
        expect(page.locator('#remain')).not_to_have_text(remain)
        expect(page.locator('#verdict-text')).to_contain_text('7분')
        self.assertEqual(errors,[])

    def test_general_alarms_run_without_bus_widget_and_queue_simultaneous_rings(self):
        from playwright.sync_api import expect
        page,errors=self.open_page(fail_bus=True)
        expect(page.locator('#bus-error')).to_be_visible()
        # A quick timer starts with one click and creates exactly one entry.
        page.locator('#timer-presets [data-min="5"]').click()
        expect(page.locator('#timer-list li')).to_have_count(1)
        expect(page.locator('#timer-list')).to_contain_text('5:00')
        page.locator('#timer-create summary').click()
        for label in ('회의','환기'):
            page.locator('#timer-custom').fill('5'); page.locator('#timer-label').fill(label)
            page.locator('#timer-form button[type=submit]').click()
        expect(page.locator('#timer-list li')).to_have_count(3)
        self.assertEqual(page.locator('#timer-custom').input_value(),'')
        page.clock.fast_forward(5*60000)
        expect(page.locator('#alarm-banner')).to_be_visible()
        expect(page.locator('#alarm-banner-text')).to_contain_text('타이머 ·')
        expect(page.locator('#alarm-queue-count')).to_have_text('미확인 3개')
        page.keyboard.press('Escape')
        expect(page.locator('#alarm-banner-text')).to_contain_text('회의')
        expect(page.locator('#alarm-queue-count')).to_have_text('미확인 2개')
        page.locator('#alarm-ack-all').click()
        expect(page.locator('#alarm-banner')).to_be_hidden()
        expect(page.locator('#timer-list li')).to_have_count(0)
        self.assertEqual(errors,[])

    def test_stored_alarms_move_to_their_own_card_and_edits_do_not_refire(self):
        from playwright.sync_api import expect
        now=int(T.timestamp()*1000)
        clocks=[{'id':'cWeek','time':'17:30','label':'평일 정리','days':[1,2,3,4,5],'enabled':True,'since':now-3*86400000,'bus':True},
                {'id':'cOnce','time':'18:10','label':'한 번','days':[],'date':'2026-10-28','enabled':True,'since':now-60000,'bus':False}]
        page,errors=self.open_page(storage={'busAlarm.v1.clocks':clocks,'busAlarm.v1.clockFired':{'cWeek|2026-10-28':now-1800000}})
        expect(page.locator('#verdict-text')).to_contain_text('8분')
        # Sorted by the real next run, not by the time string.
        expect(page.locator('#clock-next')).to_have_text('18:10 · 한 번')
        expect(page.locator('#clock-next-detail')).to_contain_text('10분 후')
        self.assertEqual(page.locator('#clock-list li[data-id]').evaluate_all('l=>l.map(e=>e.dataset.id)'),['cOnce','cWeek'])
        # Bus panel no longer carries a second copy of the alarm form.
        self.assertEqual(page.locator('#bus-widget').evaluate("h=>!!h.shadowRoot.querySelector('#clock-panel, #alarm-banner')"),False)
        # New alarms default to one-shot without bus info and describe what will happen.
        page.locator('#clock-create summary').click()
        expect(page.locator('#clock-once')).to_have_attribute('aria-pressed','true')
        expect(page.locator('#clock-preview')).to_have_text('내일 18:00에 한 번')
        page.locator('#clock-weekdays').click()
        expect(page.locator('#clock-preview')).to_have_text('평일 18:00 반복')
        page.locator('#clock-create summary').click()
        # Editing an alarm to an already-passed time keeps its id and does not ring now.
        page.locator('#clock-list li[data-id="cWeek"] [data-edit]').click()
        expect(page.locator('#clock-time')).to_be_focused()
        page.locator('#clock-time').fill('17:00')
        page.locator('#clock-form button[type=submit]').click()
        expect(page.locator('#clock-list li[data-id="cWeek"] .clock-time')).to_have_text('17:00')
        page.clock.fast_forward(3000)
        expect(page.locator('#alarm-banner')).to_be_hidden()
        # Delete → undo restores the same alarm once.
        page.locator('#clock-list li[data-id="cWeek"] [data-del]').click()
        expect(page.locator('#clock-undo')).to_be_focused()
        page.locator('#clock-undo').click()
        expect(page.locator('#clock-list li[data-id]')).to_have_count(2)
        # The one-shot alarm rings as a clock alarm and then switches itself off.
        page.clock.fast_forward(10*60000)
        expect(page.locator('#alarm-banner-text')).to_contain_text('시각 알람 · 한 번')
        page.locator('#alarm-ack').click()
        expect(page.locator('#clock-list li[data-id="cOnce"] [data-toggle]')).to_have_attribute('aria-checked','false')
        self.assertEqual(errors,[])

    def test_encrypted_weight_card_locks_and_unlocks_via_vault(self):
        from playwright.sync_api import expect
        page, errors, _ = self.open_sealed(unlock=False)
        expect(page.locator('#weight-vault-gate')).to_be_visible()
        expect(page.locator('#weight-status')).to_have_text('잠금 해제 필요')
        for selector in DOSE_PARTS + RANGE_PARTS + ('#weight-forecast-caveat',):
            expect(page.locator(selector)).to_be_hidden()
        self.unlock(page)
        expect(page.locator('#weight')).to_have_text('82.4')
        expect(page.locator('#weight-vault-gate')).to_be_hidden()
        self.assert_dose_view(page)
        expect(page.locator('#weight-dose-now')).to_have_text(DOSE_NOW)
        self.assertTrue(page.private_requests)

        # 잠그면 용량과 거기서 나온 글자가 DOM에 남지 않는다(aria-label과 숨은 요소도 본다).
        page.evaluate('Vault.lock()')
        expect(page.locator('#weight-panel')).to_have_attribute('data-locked', 'true')
        expect(page.locator('#weight-vault-gate')).to_be_visible()
        for selector in ('#weight-dose-now', '#weight-dose-total', '#weight-dose-change', '#weight-dose-more'):
            expect(page.locator(selector)).to_have_text('')
        expect(page.locator('#weight-dose-list > *')).to_have_count(0)
        expect(page.locator('#weight-dose-chart > *')).to_have_count(0)
        markup = page.locator('#weight-panel').evaluate('e=>e.outerHTML')
        for pattern in (r'\d\s*mg', r'\d주째', r'\d주\s*·', r'95\.0\s*→', r'1월 29일'):
            self.assertNotRegex(markup, pattern)
        for selector in DOSE_PARTS + RANGE_PARTS + ('#weight-forecast-caveat',):
            expect(page.locator(selector)).to_be_hidden()

        # 다시 열면 용량별 보기가 돌아온다.
        self.unlock(page)
        self.assert_dose_view(page)
        expect(page.locator('#weight-dose-total')).to_have_text(DOSE_TOTAL)
        self.assertEqual(errors, [])

    def test_dose_view_is_the_default_and_lists_the_last_three_periods(self):
        from playwright.sync_api import expect
        page, errors, server = self.open_sealed()
        self.assert_dose_view(page)
        expect(page.locator('#weight-dose-now')).to_have_text(DOSE_NOW)
        expect(page.locator('#weight-dose-total')).to_have_text(DOSE_TOTAL)
        expect(page.locator('#weight-dose-change')).to_have_text(DOSE_CHANGE)
        expect(page.locator('#weight-dose-change')).to_be_visible()
        expect(page.locator('#weight-dose-list > li')).to_have_count(3)
        self.assertEqual([row_parts(t) for t in page.locator('#weight-dose-list > li').all_text_contents()], DOSE_ROWS)
        expect(page.locator('#weight-dose-more')).to_have_text('앞의 2개 구간은 전체 분석에서')
        expect(page.locator('#weight-dose-legend')).to_contain_text('투약한 날 측정')
        expect(page.locator('#weight-dose-legend')).to_contain_text('다른 날 측정')
        # 차트: 현재 용량과 값 이름표 둘, 가로축은 첫 투약일과 "지금".
        for text in ('1월 29일 첫 투약', '지금', '95.0', '82.4', '7.5mg'):
            expect(page.locator('#weight-dose-chart')).to_contain_text(text)
        self.assertTrue(page.locator('#weight-dose-chart').get_attribute('aria-label'))
        self.assertAlmostEqual(page.locator('#weight-dose-chart svg').evaluate('e=>e.getBoundingClientRect().height'), 200, delta=1)
        # 예상 체중은 보기와 상관없이 나온다. 용량별에서는 긴 설명 대신 짧은 주의 문구만 쓴다.
        expect(page.locator('#weight-month')).to_have_text('80.9 kg')
        expect(page.locator('#weight-quarter')).to_have_text('78.8 kg')
        expect(page.locator('#weight-forecast-caveat')).to_be_visible()
        expect(page.locator('#weight-forecast-caveat')).to_have_text('2주 예상 신뢰도 높음 · 3개월 뒤는 참고용')

        # 구간이 3개 이하면 "앞의 n개 구간" 줄이 없다. 투약 전은 구간 수에 넣지 않는다.
        server['private'] = self.seal_notes(dose_notes(DOSE_PLAN[:1]))
        page.locator('#weight-refresh').click()
        expect(page.locator('#weight-dose-now')).to_have_text('2.5mg 19주째 · 투약 19주째')
        expect(page.locator('#weight-dose-list > li')).to_have_count(1)
        expect(page.locator('#weight-dose-more')).to_be_hidden()
        self.assertEqual(errors, [])

    def test_range_views_swap_the_heading_legend_and_forecast_note(self):
        from playwright.sync_api import expect
        page, errors, _ = self.open_sealed()
        self.assert_dose_view(page)
        for days in (30, 60):
            with self.subTest(days=days):
                page.locator(f'[data-days="{days}"]').click()
                self.assert_range_view(page, days)
                expect(page.locator('#chart-caption')).to_have_text(f'과거 {days}일 · 앞으로 2주 예상')
                expect(page.locator('#weight-period')).to_be_visible()
                expect(page.locator('#weight-prediction-note')).to_contain_text('3개월 뒤 예상은 참고로만 보세요(84일 비교 기록 부족)')
        page.locator('[data-view="dose"]').click()
        self.assert_dose_view(page)
        expect(page.locator('#weight-dose-now')).to_have_text(DOSE_NOW)
        self.assertEqual(errors, [])

    def test_chosen_view_survives_a_refresh(self):
        from playwright.sync_api import expect
        page, errors, server = self.open_sealed()
        self.assert_dose_view(page)

        def refresh(last_kg):
            with page.expect_response('**/garmin-weight/data/private.enc.json*', timeout=5000):
                self.refresh_sealed(page, server, last_kg)

        page.locator('[data-days="60"]').click()
        refresh(82.2)
        self.assert_range_view(page, 60)
        page.locator('[data-view="dose"]').click()
        expect(page.locator('#weight-dose-total')).to_have_text('95.0 → 82.2 kg')
        refresh(82.0)
        expect(page.locator('#weight-dose-total')).to_have_text('95.0 → 82.0 kg')
        self.assert_dose_view(page)

        # 새로고침에서 메모만 받지 못하면 이미 연 메모를 계속 쓴다.
        server['private'] = 503
        refresh(81.8)
        expect(page.locator('#weight-dose-total')).to_have_text('95.0 → 81.8 kg')
        expect(page.locator('#weight-dose-now')).to_have_text(DOSE_NOW)
        self.assert_dose_view(page)
        self.assertEqual(errors, [])

    def test_card_falls_back_to_thirty_days_without_readable_notes(self):
        from playwright.sync_api import expect
        good = self.seal_notes(dose_notes())
        cases = {'missing': 404,
                 'sealed under another name': self.seal('garmin-weight/data/summary.json', {'v': 1, 'notes': dose_notes()}),
                 'damaged': {**good, 'data': ('B' if good['data'][0] == 'A' else 'A') + good['data'][1:]},
                 'no dose notes': self.seal_notes([{'id': 1, 'date': '2030-02-01', 'title': '메모', 'content': '산책'}])}
        for name, private in cases.items():
            with self.subTest(case=name):
                page, errors, _ = self.open_sealed(private=private)
                expect(page.locator('#weight-panel')).to_have_attribute('data-dose', 'off')
                self.assertTrue(page.private_requests)
                expect(page.locator('[data-view="dose"]')).to_be_hidden()
                self.assert_range_view(page, 30)
                expect(page.locator('#weight-panel')).not_to_have_attribute('data-locked', 'true')
                expect(page.locator('#weight-vault-gate')).to_be_hidden()
                expect(page.locator('#weight-sub')).to_contain_text('추세 83.0 kg')
                expect(page.locator('#weight-goal-progress')).to_be_visible()
                expect(page.locator('#weight-month')).to_have_text('80.9 kg')
                expect(page.locator('#weight-fat')).to_have_text('29.2 %')
                expect(page.locator('#weight-status')).to_contain_text('동기화')
                self.assertNotRegex(page.locator('#weight-panel').evaluate('e=>e.outerHTML'), r'\d\s*mg')
                self.assertEqual(errors, [])

    def test_notes_sealed_with_another_key_do_not_lock_the_card(self):
        """메모만 다른 키 번호로 봉인된 경우. 이것을 풀려다 요약의 키까지 버리면 다음 새로고침에서 카드가 잠긴다."""
        from playwright.sync_api import expect
        notes = self.seal_notes(dose_notes())
        page, errors, server = self.open_sealed(private={**notes, 'kid': notes['kid'] + 1})
        for last_kg in (None, 82.2, 82.0):
            with self.subTest(last_kg=last_kg):
                if last_kg is not None:
                    self.refresh_sealed(page, server, last_kg)
                expect(page.locator('#weight-panel')).to_have_attribute('data-dose', 'off')
                expect(page.locator('[data-view="dose"]')).to_be_hidden()
                self.assert_range_view(page, 30)
                expect(page.locator('#weight-panel')).not_to_have_attribute('data-locked', 'true')
        self.assertEqual(errors, [])

    def test_late_notes_survive_a_failed_refresh_but_not_a_lock(self):
        """첫 메모 응답이 늦는 동안 새로고침했고 두 번째 메모 요청은 실패했다."""
        from playwright.sync_api import expect
        for lock in (False, True):
            with self.subTest(lock=lock):
                held = []
                page, errors, server = self.open_sealed(private=held)
                server['private'] = 503
                # 메모도 다시 받을 때까지 기다린다.
                with page.expect_response('**/garmin-weight/data/private.enc.json*', timeout=5000):
                    self.refresh_sealed(page, server, 82.2)
                self.assertEqual(len(held), 1)
                if lock:
                    page.evaluate('Vault.lock()')
                    self.assert_weight_locked(page)
                with page.expect_event('requestfinished', lambda r: 'private.enc.json' in r.url, timeout=5000):
                    held[0].fulfill(json=self.seal_notes(dose_notes()))
                if lock:
                    page.wait_for_timeout(300)  # 아무 일도 없어야 해서 기다릴 신호가 없다
                    self.assert_weight_locked(page)
                else:
                    self.assert_dose_view(page)
                    expect(page.locator('#weight-dose-total')).to_have_text('95.0 → 82.2 kg')
                self.assertEqual(errors, [])

    def test_late_notes_switch_the_view_only_if_it_was_left_alone(self):
        from playwright.sync_api import expect
        for touched in (False, True):
            with self.subTest(touched=touched):
                held = []
                page, errors, _ = self.open_sealed(private=held)
                # 2초가 지나면 30일 보기가 먼저 나온다.
                expect(page.locator('#weight-panel')).to_have_attribute('data-dose', 'off')
                self.assert_range_view(page, 30)
                expect(page.locator('[data-view="dose"]')).to_be_hidden()
                if touched:
                    page.locator('#weight-prediction-toggle').click()
                    expect(page.locator('#weight-prediction-toggle')).to_have_text('예상 꺼짐')
                held[0].fulfill(json=self.seal_notes(dose_notes()))
                expect(page.locator('[data-view="dose"]')).to_be_visible()
                if touched:
                    self.assert_range_view(page, 30)
                    expect(page.locator('#weight-prediction-toggle')).to_have_text('예상 꺼짐')
                else:
                    self.assert_dose_view(page)
                self.assertEqual(errors, [])

    def test_view_controls_stay_hidden_until_the_summary_arrives(self):
        from playwright.sync_api import expect
        page, errors = self.open_page()
        held = []
        page.route('**/garmin-weight/data/summary.json', lambda r: held.append(r))
        with page.expect_request('**/garmin-weight/data/summary.json'):
            page.reload()
        expect(page.locator('#verdict-text')).to_contain_text('분')
        page.clock.run_for(3000)  # 메모를 기다리는 2초와 상관없이 요약이 올 때까지 숨긴다
        for selector in ('#weight-period', '#weight-change', '[data-days="30"]', '[data-days="60"]', '[data-view="dose"]'):
            expect(page.locator(selector)).to_be_hidden()
        held[0].fulfill(status=503, body='unavailable')
        expect(page.locator('#weight-status')).to_contain_text('불러오지 못했습니다')
        expect(page.locator('#weight-panel')).to_have_attribute('data-dose', 'off')
        self.assertEqual(errors, [])

    def test_lock_during_decryption_keeps_the_card_locked(self):
        from playwright.sync_api import expect
        page, errors, server = self.open_sealed()
        self.assert_dose_view(page)
        page.evaluate(HOLD_DECRYPT, 'garmin-weight/data/summary.json')
        page.locator('#weight-refresh').click()
        page.wait_for_function('window.decryptHeld', timeout=5000)
        page.evaluate('Vault.lock()')
        self.assert_weight_locked(page)
        page.evaluate('window.releaseDecrypt()')
        expect(page.locator('#weight-refresh')).to_be_enabled()
        self.assert_weight_locked(page)
        # 코드를 다시 넣으면 평소처럼 열린다.
        self.unlock(page)
        self.assert_dose_view(page)
        self.assertEqual(errors, [])

    def test_new_script_works_with_the_previous_html(self):
        """배포 직후에는 캐시에 남은 옛 HTML과 새 dashboard.js가 섞일 수 있다."""
        from playwright.sync_api import expect
        page, errors, _ = self.open_sealed()
        old_html = page.evaluate(OLD_HTML)
        page.route('**/dashboard.html', lambda r: r.fulfill(content_type='text/html; charset=utf-8', body=old_html))
        page.reload()
        expect(page.locator('#weight-dose-view')).to_have_count(0)
        expect(page.locator('#bus-widget #hero')).to_be_visible()
        expect(page.locator('#bus-error')).to_be_hidden()
        expect(page.locator('#weight')).to_have_text('82.4')
        expect(page.locator('#weight-chart svg')).to_be_visible()
        page.locator('[data-days="60"]').click()
        expect(page.locator('[data-days="60"]')).to_have_attribute('aria-pressed', 'true')
        page.wait_for_load_state('networkidle')
        page.evaluate('Vault.lock()')
        expect(page.locator('#weight-vault-gate')).to_be_visible()
        self.assertEqual(errors, [])

    def test_goal_bar_fill_has_a_real_width(self):
        """채움의 폭이 0이라 막대가 늘 비어 보이던 오류. 스타일 값이 아니라 화면에 그려진 폭을 잰다."""
        from playwright.sync_api import expect
        page, errors = self.open_page()
        server = {}
        page.route('**/garmin-weight/config.json', lambda r: r.fulfill(json={'startWeightKg': 96.0, 'checkpointWeightKg': 86.0, 'targetWeightKg': 78.0}))
        page.route('**/garmin-weight/data/summary.json', lambda r: r.fulfill(json=server['summary']))
        for ewma, ratio in ((91.4, 4.6 / 18), (84.0, 12 / 18), (77.0, 1)):
            with self.subTest(ewma=ewma):
                server['summary'] = {'generatedAt': T.isoformat(), 'current': {'weightKg': ewma, 'weightDate': '2026-10-28', 'weightEwmaKg': ewma},
                                     'series': {'daily': [{'date': '2026-10-01', 'valueKg': 96.0}, {'date': '2026-10-28', 'valueKg': ewma}]}}
                page.locator('#weight-refresh').click()
                expect(page.locator('#weight')).to_have_text(f'{ewma:.1f}')
                expect(page.locator('#weight-goal-bar')).to_have_attribute('aria-valuenow', str(round(ratio * 100)))
                expect(page.locator('#weight-goal-pct')).to_contain_text(f'{round(ratio * 100)}%')
                page.wait_for_function(f'bars => Math.abs(({BAR_RATIO})(bars) - {ratio}) < .01', arg=['#weight-goal-bar', '#weight-goal-fill'], timeout=5000)
                if ewma == 91.4:
                    expect(page.locator('#weight-goal-note')).to_have_text('중간 목표까지 5.4 kg · −5%(91.2 kg)까지 0.2 kg')
                elif ewma == 84.0:
                    expect(page.locator('#weight-goal-note')).to_contain_text('목표까지 6.0 kg')
        # 같은 .progress를 쓰는 근무 막대는 그대로다. 08:37–18:30 가운데 18:00.
        expect(page.locator('#work-progress')).to_have_attribute('aria-valuenow', '95')
        self.assertAlmostEqual(page.evaluate(BAR_RATIO, ['#work-progress', '#work-fill']), 563 / 593, delta=.01)
        self.assertEqual(errors, [])

    def test_charts_are_drawn_at_their_real_width(self):
        page, errors, _ = self.open_sealed()
        self.assert_dose_view(page)
        # 보기를 바꾼 직후(숨은 동안 폭이 바뀐 경우)와 창 크기를 바꾼 뒤에 모두 맞아야 한다.
        for button, chart, widths in (('[data-view="dose"]', '#weight-dose-chart', (1280, 390, 768)),
                                      ('[data-days="30"]', '#weight-chart', (768, 1280, 390)),
                                      ('[data-view="dose"]', '#weight-dose-chart', (390,))):
            page.locator(button).click()
            for width in widths:
                with self.subTest(chart=chart, width=width):
                    page.set_viewport_size({'width': width, 'height': 1000})
                    page.wait_for_function(SVG_FITS, arg=chart, timeout=5000)
        self.assertEqual(errors, [])

    def test_dose_card_has_no_horizontal_overflow(self):
        page, errors, _ = self.open_sealed(width=320)
        self.assert_dose_view(page)
        outside = """() => {
            const panel=document.querySelector('#weight-panel').getBoundingClientRect();
            return [...document.querySelectorAll('#weight-panel *')].filter(e=>{
                const r=e.getBoundingClientRect();
                if(!r.width || e.closest('svg')) return false;
                return r.right>panel.right+1 || r.left<panel.left-1 || (e.matches('#weight-dose-list > li') && e.scrollWidth>e.clientWidth+1);
            }).map(e=>e.id||e.className||e.tagName);
        }"""
        for button, chart in (('[data-view="dose"]', '#weight-dose-chart'), ('[data-days="60"]', '#weight-chart')):
            page.locator(button).click()
            for width in (320, 390, 768, 1280):
                with self.subTest(chart=chart, width=width):
                    page.set_viewport_size({'width': width, 'height': 1000})
                    page.wait_for_function(SVG_FITS, arg=chart, timeout=5000)
                    self.assertFalse(page.evaluate('document.documentElement.scrollWidth > innerWidth'))
                    self.assertEqual(page.evaluate(outside), [])
        self.assertEqual(errors, [])

    def test_long_weight_texts_fit_narrow_cards(self):
        from playwright.sync_api import expect
        page, errors = self.open_page(width=320)

        def serve(kg, **cfg):
            page.route('**/garmin-weight/config.json', lambda r: r.fulfill(json=cfg))
            page.route('**/garmin-weight/data/summary.json', lambda r: r.fulfill(json={
                'generatedAt': T.isoformat(), 'current': {'weightKg': kg, 'weightDate': '2026-10-28', 'weightEwmaKg': kg},
                'series': {'daily': [{'date': '2026-10-01', 'valueKg': cfg['startWeightKg']}, {'date': '2026-10-28', 'valueKg': kg}]}}))
            page.locator('#weight-refresh').click()
            expect(page.locator('#weight')).to_have_text(f'{kg:.1f}')

        serve(118.4, heightCm=175, startWeightKg=124.0, checkpointWeightKg=110.0, targetWeightKg=95.0)
        expect(page.locator('#weight-sub')).to_contain_text('BMI 38.7 (비만 2단계 이상)')
        card, sub = page.locator('#weight-panel').bounding_box(), page.locator('.weight-sub').bounding_box()
        self.assertGreaterEqual(sub['x'], card['x'])
        self.assertLessEqual(sub['x'] + sub['width'], card['x'] + card['width'])
        self.assertEqual(self.text_outside_card(page), [])

        page.set_viewport_size({'width': 360, 'height': 1000})
        serve(82.4, heightCm=175, startWeightKg=96.0, checkpointWeightKg=86.0, targetWeightKg=76.0)
        expect(page.locator('#weight-goal-pct')).to_have_text('누적 −13.6 kg · 68%')
        for part in ('#weight-goal-start', '#weight-goal-pct', '#weight-goal-end'):
            with self.subTest(part=part):
                tops = [box['top'] for box in page.evaluate(TEXT_BOXES, part)]
                self.assertLess(max(tops) - min(tops), 4)
        self.assertEqual(self.text_outside_card(page), [])
        self.assertEqual(errors, [])

    def test_doubled_text_does_not_collide_in_the_dose_card(self):
        page, errors, _ = self.open_sealed(width=390)
        self.assert_dose_view(page)
        page.evaluate("""() => [...document.querySelectorAll('*')].map(e=>[e,parseFloat(getComputedStyle(e).fontSize)*2])
            .forEach(([e,size])=>{ e.style.fontSize=size+'px'; })""")
        boxes = page.evaluate(TEXT_BOXES, '#weight-dose-list')
        self.assertTrue(boxes)

        def collide(a, b):
            # 글자 상자는 줄 높이보다 조금 클 수 있어, 낮은 쪽 높이의 4분의 1까지 겹치는 것은 이웃한 줄로 본다.
            across = min(a['right'], b['right']) - max(a['left'], b['left'])
            down = min(a['bottom'], b['bottom']) - max(a['top'], b['top'])
            return across > 1 and down > min(a['bottom'] - a['top'], b['bottom'] - b['top']) / 4

        self.assertEqual([(a['text'], b['text']) for i, a in enumerate(boxes) for b in boxes[i + 1:] if collide(a, b)], [])
        self.assertEqual(self.text_outside_card(page), [])
        self.assertEqual(errors, [])

    def test_weight_page_and_dashboard_show_the_same_dose_text(self):
        """두 화면이 같은 봉인 자료에서 같은 글자를 낸다. 체중 페이지가 요구하는 요약은 수집 코드로 만든다."""
        from playwright.sync_api import expect
        rows = [{'date': p['date'], 'weight_kg': p['valueKg'], 'weight_measure_count': int(p['valueKg'] is not None),
                 'exercise_minutes': 30, 'exercise_calories': 250, 'activity_count': 1, 'steps': 7000, 'sleep_hours': None,
                 'resting_hr': 60, 'visceral_fat': 12, 'metabolic_age': None, 'body_fat_percent': 29.0} for p in dose_daily()]
        stamp = f'{DOSE_TODAY.isoformat()}T01:00:00Z'
        summary = {**load_script('sync_garmin').build_summary(rows, DOSE_CFG), 'generatedAt': stamp,
                   'sync': {'status': 'ok', 'lastAttemptAt': stamp, 'lastSuccessAt': stamp, 'failedEndpoints': []}}
        page, errors, _ = self.open_sealed(summary=summary)

        def shown(now, total, change, items):
            return {'now': squash(page.locator(now).text_content()), 'total': squash(page.locator(total).text_content()),
                    'change': squash(page.locator(change).text_content()),
                    'rows': [row_parts(t) for t in page.locator(items).all_text_contents()][-3:]}

        # 같은 탭에서 옮겨 가므로 잠금이 풀린 채 열린다.
        page.goto(f'http://127.0.0.1:{self.server.server_port}/garmin-weight/index.html')
        page.wait_for_function("document.querySelector('.app')?.dataset.state === 'ready'", timeout=20000)
        expect(page.locator('#doseSummary')).to_be_visible(timeout=20000)
        expect(page.locator('#doseChange')).to_have_text(DOSE_CHANGE)
        weight_page = shown('#doseNow', '#doseTotal', '#doseChange', '#doseList > li')

        page.goto(f'http://127.0.0.1:{self.server.server_port}/dashboard.html')
        self.assert_dose_view(page)
        expect(page.locator('#weight-dose-change')).to_have_text(DOSE_CHANGE)
        dashboard = shown('#weight-dose-now', '#weight-dose-total', '#weight-dose-change', '#weight-dose-list > li')
        self.assertEqual(dashboard, weight_page)
        self.assertEqual(dashboard, {'now': squash(DOSE_NOW), 'total': squash(DOSE_TOTAL), 'change': squash(DOSE_CHANGE), 'rows': DOSE_ROWS})
        self.assertEqual(errors, [])

    def test_weight_card_reflects_goal_checkpoint_bmi_and_muscle(self):
        from playwright.sync_api import expect
        page, errors = self.open_page(width=360)
        cfg = {'heightCm': 171, 'startWeightKg': 85.0, 'checkpointWeightKg': 78.0, 'targetWeightKg': 72.0, 'extendedTargetWeightKg': 68.0}
        summary = {
            'generatedAt': T.isoformat(),
            'current': {'weightKg': 80.2, 'weightDate': '2026-10-28', 'weightEwmaKg': 80.0, 'bmi': 27.4, 'bodyFatPercent': 33.1, 'muscleMassKg': 30.2},
            'goal': {'startWeightKg': 85.0, 'checkpointWeightKg': 78.0, 'targetWeightKg': 72.0, 'extendedTargetWeightKg': 68.0, 'remainingKg': 8.0},
            'rolling': {'last7StepsAvg': 8100, 'last7ExerciseMinutes': 210, 'lossRateDetail': {'blended': 0.52}, 'exerciseTrend': {'deltaPct': 0.05}},
            'predictions': {'oneMonthWeightKg': 78.1, 'threeMonthWeightKg': 74.6},
            'modelDiagnostics': {'confidence': {'level': 'high', 'reasons': []}, 'trend': {'predictionEnabled': True}, 'longRange': {'status': 'ok'}},
            'predictionCI': {'series': []},
            'series': {'daily': [{'date': '2026-10-01', 'valueKg': 85.0}, {'date': '2026-10-28', 'valueKg': 80.2}],
                       'ewma': [{'date': '2026-10-01', 'valueKg': 85.0}, {'date': '2026-10-28', 'valueKg': 80.0}],
                       'prediction': []},
        }
        page.route('**/garmin-weight/config.json', lambda r: r.fulfill(json=cfg))
        page.route('**/garmin-weight/data/summary.json', lambda r: r.fulfill(json=summary))
        page.locator('#weight-refresh').click()

        expect(page.locator('#weight')).to_have_text('80.2')
        expect(page.locator('#weight-sub')).to_contain_text('추세 80.0 kg')
        expect(page.locator('#weight-sub')).to_contain_text('BMI 27.4 (비만 1단계)')
        expect(page.locator('#weight-goal-progress')).to_be_visible()
        expect(page.locator('#weight-goal-start')).to_have_text('시작 85.0 kg')
        expect(page.locator('#weight-goal-end')).to_have_text('목표 72.0 kg')
        expect(page.locator('#weight-goal-pin')).to_be_visible()
        expect(page.locator('#weight-goal-pin-label')).to_have_text(re.compile(r'^중간 목표 78\.0 ?kg$'))
        expect(page.locator('#weight-goal-note')).to_contain_text('중간 목표까지 2.0 kg')
        expect(page.locator('#weight-goal')).to_be_hidden()  # 목표는 진행 막대에 이미 있다
        self.assert_range_view(page, 30)
        expect(page.locator('[data-view="dose"]')).to_be_hidden()
        self.assertEqual(page.private_requests, [])
        # Garmin 체중계의 근육량은 인바디의 골격근과 다른 값이라 이름을 나눈다.
        expect(page.locator('#weight-comp-sub')).to_have_text('근육량(Garmin) 30.2 kg')
        for width in (320, 360, 390):
            page.set_viewport_size({'width': width, 'height': 900})
            self.assertFalse(page.evaluate('document.documentElement.scrollWidth > innerWidth'), width)
            self.assertEqual([], page.evaluate('''() => [...document.querySelectorAll('#weight-stats > div:not([hidden])')].filter((cell) =>
              [...cell.children].some((el) => el.scrollWidth > cell.clientWidth || el.getBoundingClientRect().right > cell.getBoundingClientRect().right + 0.5)).map((cell) => cell.textContent)'''), width)
        self.assertEqual(errors, [])


if __name__ == '__main__':
    unittest.main()
