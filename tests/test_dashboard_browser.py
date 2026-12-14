"""Dashboard integration checks with a local server and deterministic bus data."""
import datetime as dt
import functools
import http.server
import importlib.util
import json
import os
from pathlib import Path
import shutil
import threading
import unittest

ROOT = Path(__file__).resolve().parents[1]
T = dt.datetime(2026, 10, 28, 18, tzinfo=dt.timezone(dt.timedelta(hours=9)))


class DashboardBrowserTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not importlib.util.find_spec('playwright'):
            raise unittest.SkipTest('Playwright unavailable')
        from playwright.sync_api import sync_playwright
        class QuietHandler(http.server.SimpleHTTPRequestHandler):
            def log_message(self, *args): pass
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

    def open_page(self, width=1280, fail_weight=False, fail_bus=False, stale=False, storage=None):
        context = self.browser.new_context(viewport={'width':width,'height':1000},timezone_id='Asia/Seoul',color_scheme='light')
        self.addCleanup(context.close)
        page = context.new_page()
        errors=[]
        page.on('pageerror',lambda e: errors.append(str(e)))
        page.clock.install(time=T)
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

    def test_one_document_shared_settings_and_bus_controls(self):
        from playwright.sync_api import expect
        page,errors=self.open_page()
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
        expect(page.locator('#chart-caption')).to_have_text('과거 30일 · 향후 2주 예측')
        expect(page.locator('#weight-quarter')).to_have_text('85.1 kg')
        # The published three-month summary remains; only the visualized points are trimmed.
        self.assertIn('2026-11-11',page.locator('#weight-chart').get_attribute('aria-label'))
        self.assertNotIn('2026-11-26',page.locator('#weight-chart').get_attribute('aria-label'))
        self.assertNotIn('2027-01-21',page.locator('#weight-chart').get_attribute('aria-label'))
        expect(page.locator('.chart-band')).to_have_count(1)
        page.locator('[data-days="60"]').click()
        expect(page.locator('#chart-caption')).to_have_text('과거 60일 · 향후 2주 예측')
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
        page,errors=self.open_page(fail_weight=True,stale=True)
        expect(page.locator('#weight-status')).to_contain_text('불러오지 못했습니다')
        expect(page.locator('#verdict-text')).to_contain_text('판단 보류')
        expect(page.locator('#remain')).to_have_text('00:30')
        self.assertEqual(errors,[])

    def test_time_nudges_save_wrap_and_update_countdown(self):
        from playwright.sync_api import expect
        page,errors=self.open_page()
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
        expect(page.locator('#weight-status')).to_contain_text('마지막으로 받은 자료')
        expect(page.locator('.chart-prediction')).to_have_count(1)
        page.route('**/garmin-weight/data/summary.json',lambda r:r.fulfill(json={
            'current':{'weightKg':84},'series':{'daily':[{'date':'2026-10-28','valueKg':84}]},
            'predictions':{'oneMonthWeightKg':80},'modelDiagnostics':{'trend':{'predictionEnabled':False,'disabledReason':'측정일 부족'}}}))
        page.locator('#weight-refresh').click()
        expect(page.locator('#weight-prediction-note')).to_have_text('예측 보류 · 측정일 부족')
        expect(page.locator('#weight-month')).to_have_text('예측 보류')
        expect(page.locator('.chart-prediction')).to_have_count(0)
        expect(page.locator('.chart-dot')).to_have_count(1)
        self.assertEqual(errors,[])

    def test_three_month_value_is_marked_as_a_long_range_estimate(self):
        """체중 요약의 longRange가 ok가 아니면 신뢰도 등급이 높아도 3개월 값이 장기 추정이라고 적는다(garmin-weight 재검토 MD5)."""
        import re
        from playwright.sync_api import expect
        page,errors=self.open_page()
        note=page.locator('#weight-prediction-note')
        expect(note).to_contain_text('최근 측정과 2주 예측 신뢰도 낮음')
        expect(note).not_to_contain_text('장기 추정')  # longRange가 없는 예전 요약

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

        for status,phrase in (('worse_than_flat',"84일 검증에서 '변화 없음' 가정보다 오차가 큼"),('unverified','84일 검증 표본 부족')):
            with self.subTest(status=status):
                serve(status)
                expect(note).to_contain_text('신뢰도 높음')
                expect(note).to_contain_text(f'3개월 값은 장기 추정입니다({phrase})')
                expect(note).to_have_class(re.compile(r'\bis-caution\b'))
                expect(page.locator('#weight-quarter')).to_have_text('82.0 kg')
        serve('ok')
        expect(note).to_contain_text('신뢰도 높음')
        expect(note).not_to_contain_text('장기 추정')
        expect(note).not_to_have_class(re.compile(r'\bis-caution\b'))
        self.assertEqual(errors,[])

    def test_weight_card_edges(self):
        """garmin-weight 재검토 FE10: 내부 코드가 그대로 나오던 보류 사유, "−0.0 kg", 없던 수집 지연 표시, 검색 노출."""
        import re
        from playwright.sync_api import expect
        page,errors=self.open_page()
        expect(page.locator('meta[name="robots"]')).to_have_attribute('content','noindex')
        expect(page.locator('#weight-status')).to_contain_text('자료 생성')  # sync 블록이 없는 예전 요약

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

        # 보류 사유는 내부 코드가 아니라 문장으로 나온다.
        serve(modelDiagnostics={'trend':{'predictionEnabled':False,'disabledReason':'insufficient_data'}})
        expect(page.locator('#weight-prediction-note')).to_have_text('예측 보류 · 예측에 필요한 자료가 부족합니다.')
        serve(modelDiagnostics={'trend':{'predictionEnabled':False,'disabledReason':'some_new_code'}})
        expect(page.locator('#weight-prediction-note')).to_have_text('예측 보류 · 예측에 필요한 자료가 부족합니다.')

        # 마지막 수집 성공이 24시간을 넘으면 알린다. 요약을 만든 시각이 아니라 수집 시각을 본다.
        status=page.locator('#weight-status')
        serve(sync={'lastSuccessAt':(T-dt.timedelta(hours=2)).isoformat()})
        expect(status).to_contain_text('동기화')
        expect(status).not_to_contain_text('수집 없음')
        expect(status).not_to_have_class(re.compile(r'\bis-caution\b'))
        serve(sync={'lastSuccessAt':(T-dt.timedelta(hours=30)).isoformat()})
        expect(status).to_contain_text('30시간째 수집 없음')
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
        import sys
        vault_mod_path = ROOT / 'garmin-weight' / 'scripts' / 'vault_envelope.py'
        spec = importlib.util.spec_from_file_location('vault_env_dash', vault_mod_path)
        vault_env = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(vault_env)
        fixture = json.loads((ROOT / 'tests' / 'fixtures' / 'vault' / 'fixture.json').read_text(encoding='utf-8'))
        keys_json = (ROOT / 'tests' / 'fixtures' / 'vault' / 'site' / 'vault' / 'keys.json').read_text(encoding='utf-8')
        me_key = vault_env._unb64(fixture['scopes']['me']['key'], 32)
        me_kid = fixture['scopes']['me']['kid']
        summary_plain = {
            'generatedAt': T.isoformat(),
            'current': {'weightKg': 84.3, 'weightDate': '2026-10-28', 'bodyFatPercent': 29.2},
            'rolling': {'last7StepsAvg': 7359, 'last7ExerciseMinutes': 190, 'lossRateDetail': {'blended': -0.09}, 'exerciseTrend': {'deltaPct': 0.026}},
            'predictions': {'oneMonthWeightKg': 84.34, 'threeMonthWeightKg': 85.07},
            'modelDiagnostics': {'confidence': {'level': 'low', 'reasons': []}, 'trend': {'predictionEnabled': True}},
            'predictionCI': {'series': []},
            'series': {'daily': [{'date': '2026-10-01', 'valueKg': 84.8}, {'date': '2026-10-28', 'valueKg': 84.3}],
                       'ewma': [{'date': '2026-10-01', 'valueKg': 84.7}, {'date': '2026-10-28', 'valueKg': 83.98}],
                       'prediction': []},
        }
        enc_summary = vault_env.encrypt_envelope(me_key, scope='me', kid=me_kid, name='garmin-weight/data/summary.json', payload=summary_plain)
        enc_config = vault_env.encrypt_envelope(me_key, scope='me', kid=me_kid, name='garmin-weight/config.json', payload={'targetWeightKg': 78})

        context = self.browser.new_context(viewport={'width': 1280, 'height': 1000}, timezone_id='Asia/Seoul', color_scheme='light')
        self.addCleanup(context.close)
        page = context.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.route('**/vault/keys.json', lambda r: r.fulfill(status=200, content_type='application/json', body=keys_json))
        page.route('**/garmin-weight/data/summary.json', lambda r: r.fulfill(json=enc_summary))
        page.route('**/garmin-weight/config.json', lambda r: r.fulfill(json=enc_config))
        page.route('**/feeds/bus-arrival/status.json?*', lambda r: r.fulfill(json={'last_poll': T.isoformat(), 'predict_sec': 1200}))
        page.route('**/feeds/bus-arrival/summary.json?*', lambda r: r.fulfill(json={'recent_predictions': [], 'recent_arrivals': [], 'today': {}}))
        page.route('**/feeds/bus-arrival/holidays.json?*', lambda r: r.fulfill(json={'years': [2026], 'dates': {}}))
        page.route('**/feeds/bus-arrival/arrival_log.csv?*', lambda r: r.fulfill(body='ts_kst,vehId,est_arrival_ts\n'))
        page.goto(f'http://127.0.0.1:{self.server.server_port}/dashboard.html')

        expect(page.locator('#weight-panel')).to_have_attribute('data-locked', 'true')
        expect(page.locator('#weight-vault-gate')).to_be_visible()
        expect(page.locator('#weight-status')).to_have_text('잠금 해제 필요')
        page.locator('#weight-vault-gate .vault-entry__input').fill(fixture['codes']['owner'])
        page.locator('#weight-vault-gate .vault-entry__submit').click()

        expect(page.locator('#weight')).to_have_text('84.3')
        expect(page.locator('#weight-vault-gate')).to_be_hidden()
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

        expect(page.locator('#weight-sub')).to_contain_text('추세 80.0 kg · BMI 27.4 (비만 1단계)')
        expect(page.locator('#weight-goal-progress')).to_be_visible()
        expect(page.locator('#weight-goal-start')).to_have_text('시작 85.0 kg')
        expect(page.locator('#weight-goal-end')).to_have_text('목표 72.0 kg')
        expect(page.locator('#weight-goal-pin')).to_be_visible()
        expect(page.locator('#weight-goal-pin-label')).to_have_text('1차 78.0kg')
        expect(page.locator('#weight-goal-note')).to_contain_text('1차(78.0kg)까지 2.0 kg')
        expect(page.locator('#weight-goal')).to_have_text('72.0 kg')
        expect(page.locator('#weight-comp-sub')).to_have_text('골격근 30.2 kg')
        self.assertFalse(page.evaluate('document.documentElement.scrollWidth > innerWidth'))
        self.assertEqual(errors, [])


if __name__ == '__main__':
    unittest.main()
