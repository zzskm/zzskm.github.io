"""Optional headless browser smoke test; no live API or notification permission needed."""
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
T = dt.datetime(2026,10,19,18,tzinfo=dt.timezone(dt.timedelta(hours=9)))
MS = int(T.timestamp()*1000)


class SafetyBrowserTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        required = os.getenv('BUS_REQUIRE_BROWSER_TESTS') == '1'
        if not importlib.util.find_spec('playwright'):
            if required: raise RuntimeError('Required Playwright browser tests unavailable')
            raise unittest.SkipTest('optional Playwright unavailable')
        from playwright.sync_api import sync_playwright
        class QuietHandler(http.server.SimpleHTTPRequestHandler):
            def log_message(self, *args):
                pass
        # 대기열이 기본값(5)이면 브라우저 테스트를 여럿 함께 돌릴 때 Windows가 연결을 거부해서 페이지 파일이 빠진다.
        http.server.ThreadingHTTPServer.request_queue_size = 128
        try:
            cls.server=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(QuietHandler,directory=str(ROOT)))
        except PermissionError:
            if required: raise
            raise unittest.SkipTest('sandbox prohibits local sockets; browser test needs a network-enabled runner')
        cls.thread=threading.Thread(target=cls.server.serve_forever,daemon=True)
        cls.thread.start()
        cls.pw=sync_playwright().start()
        cls.browser=cls.pw.chromium.launch(executable_path=os.getenv('BROWSER_EXECUTABLE') or shutil.which('chromium') or cls.pw.chromium.executable_path,headless=True,args=['--no-sandbox'])

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()

    def open_page(self, status, summary=None, history=None, config=None, context=None, setup=None):
        page=context.new_page() if context else self.browser.new_page(viewport={'width':390,'height':844})
        errors=[]
        page.on('pageerror',lambda e: errors.append(str(e)))
        page.clock.install(time=T)
        cfg={'enabled':True,'leads':[5],'windows':[],'armedAtMs':MS-3600000,**(config or {})}
        page.add_init_script('localStorage.setItem("busAlarm.v1.cfg",'+json.dumps(json.dumps(cfg))+');')
        page.route('**/feeds/bus-arrival/status.json?*',lambda r:r.fulfill(json=status))
        page.route('**/feeds/bus-arrival/summary.json?*',lambda r:r.fulfill(json=summary or {'recent_predictions':[],'recent_arrivals':[],'today':{},'historical_alerts':{'date':'2026-10-19','slots':[]}}))
        page.route('**/feeds/bus-arrival/holidays.json?*',lambda r:r.fulfill(json={'years':[2026],'dates':{}}))
        page.route('**/feeds/bus-arrival/arrival_log.csv?*',lambda r:r.fulfill(body=history or 'ts_kst,vehId,est_arrival_ts\n'))
        if setup: setup(page)
        page.goto(f'http://127.0.0.1:{self.server.server_port}/bus-arrival/')
        page.wait_for_function('!document.body.classList.contains("loading")')
        return page, errors

    def test_v0_arrival_hierarchy_and_settings_drawer(self):
        from playwright.sync_api import expect
        page,errors=self.open_page(self.ready_status())
        try:
            expect(page.locator('#arrival-main-time')).to_have_text('18:20')
            expect(page.locator('#eta-num')).to_have_text('20')
            expect(page.locator('#verdict-heading')).to_have_text('여유 있어요')
            expect(page.locator('#departure-time-main')).to_have_text('출발 18:08')
            expect(page.locator('#verdict-text')).to_contain_text('출발까지 8분')
            expect(page.locator('#prediction-details')).not_to_have_attribute('open','')
            expect(page.locator('#alarm')).to_be_hidden()
            self.assertLess(page.locator('#arrival-main-time').bounding_box()['y'],
                            page.locator('#verdict').bounding_box()['y'])
            page.locator('#open-settings').click()
            expect(page.locator('#alarm')).to_be_visible()
            expect(page.locator('#settings-close')).to_be_focused()
            expect(page.locator('#alarm-settings')).to_have_attribute('open','')
            page.keyboard.press('Escape')
            expect(page.locator('#alarm')).to_be_hidden()
            expect(page.locator('#open-settings')).to_be_focused()
            page.locator('#prediction-details > summary').click()
            expect(page.locator('#journey-timeline')).to_contain_text('18:08')
            self.assertEqual(errors,[])
        finally: page.close()

    def test_v0_stale_and_overdue_have_different_decision_copy(self):
        from playwright.sync_api import expect
        stale={**self.ready_status(),'last_poll':(T-dt.timedelta(minutes=4)).isoformat()}
        page,errors=self.open_page(stale)
        try:
            expect(page.locator('#verdict-heading')).to_have_text('출발 판단을 보류해요')
            expect(page.locator('#arrival-main-time')).to_have_text('--:--')
            expect(page.locator('#departure-time-main')).to_have_text('')
            self.assertEqual(errors,[])
        finally: page.close()
        overdue={**self.ready_status()}
        overdue['safety']={**overdue['safety'],'safe_arrival_ts':(T+dt.timedelta(minutes=5)).isoformat()}
        page,errors=self.open_page(overdue)
        try:
            expect(page.locator('#verdict-heading')).to_have_text('출발 권장 시각이 지났어요')
            expect(page.locator('#verdict')).to_have_class(__import__('re').compile('is-overdue'))
            self.assertEqual(errors,[])
        finally: page.close()

    def test_mobile_decision_uses_safety_and_preserves_bus_settings(self):
        status={'last_poll':T.isoformat(),'current_veh_id':11,'predict_sec':1200,'location_no':4,
                'collect_window':'16:00-22:00','poll_interval_sec':60,'safety':{
                    'observation_ts':T.isoformat(),'api_arrival_ts':(T+dt.timedelta(minutes=20)).isoformat(),
                    'safe_arrival_ts':(T+dt.timedelta(minutes=14)).isoformat(),
                    'corrected_arrival_ts':(T+dt.timedelta(minutes=18)).isoformat(),
                    'method':'trip_lower_quantile','sample_trips':50}}
        page, errors=self.open_page(status)
        try:
            self.assertIn('8분',page.locator('#verdict-text').inner_text())
            page.locator('.hero-evidence summary').click()
            self.assertIn('18:14',page.locator('#safety-detail').inner_text())
            self.assertIn('실제 도착 미측정',page.locator('#safety-detail').inner_text())
            self.assertEqual(page.locator('#eta-num').inner_text(),'20')
            self.assertEqual(page.locator('#arrival-main-time').inner_text(),'18:20')
            from playwright.sync_api import expect
            expect(page.locator('#alarm-next')).to_contain_text('18:08')
            page.locator('#open-settings').click()
            page.locator('#walk').fill('10')
            page.locator('#walk').dispatch_event('change')
            expect(page.locator('#verdict-text')).to_contain_text('3분')
            page.locator('#safety-margin').fill('2')
            page.locator('#safety-margin').dispatch_event('change')
            expect(page.locator('#verdict-text')).to_contain_text('2분')
            self.assertEqual(page.evaluate('localStorage.getItem("busWalkMinutes")'),'10')
            self.assertEqual(page.locator('#clock-panel').count(),0)
            self.assertEqual(page.locator('#alarm-settings').count(),1)
            self.assertFalse(page.evaluate('document.documentElement.scrollWidth > window.innerWidth'))
            page.screenshot(path='/tmp/bus-ui-mobile.png',full_page=True)
            self.assertEqual(errors,[])
        finally:
            page.close()

    def test_arrival_first_separates_api_eta_from_safety_and_shows_next_bus(self):
        from playwright.sync_api import expect
        st={**self.ready_status(), 'next_veh_id':22, 'next_predict_sec':1800}
        page,errors=self.open_page(st)
        try:
            expect(page.locator('#arrival-main-time')).to_have_text('18:20')
            expect(page.locator('#eta-num')).to_have_text('20')
            expect(page.locator('#arrival-next')).to_contain_text('18:30')
            expect(page.locator('#arrival-clock')).to_contain_text('공공 API 예측')
            self.assertLess(
                page.locator('#arrival-main-time').evaluate('(e)=>e.getBoundingClientRect().top'),
                page.locator('#verdict').evaluate('(e)=>e.getBoundingClientRect().top'))
            self.assertLess(
                page.locator('#verdict').evaluate('(e)=>e.getBoundingClientRect().top'),
                page.locator('#hero-alarm-toggle').evaluate('(e)=>e.getBoundingClientRect().top'))
            expect(page.locator('#departure-time-main')).to_contain_text('18:08')
            page.locator('.hero-evidence summary').click()
            expect(page.locator('#safety-detail')).to_contain_text('보정 예상 18:18')
            page.clock.fast_forward(61000)
            expect(page.locator('#arrival-main-time')).to_have_text('18:20')
            expect(page.locator('#eta-num')).to_have_text('19')
            self.assertEqual(errors,[])
        finally: page.close()

    def test_arrival_label_names_the_source_of_the_displayed_value(self):
        from playwright.sync_api import expect
        for source, label, note in (('official', '공공 API', '공공 API 예측 ·'),
                                    ('kakao', '카카오맵', '카카오맵 예측 ·'),
                                    ('gbis_web', 'GBIS 웹', 'GBIS 웹 예측(분 단위) ·'),
                                    ('naver', '네이버 지도', '네이버 지도 예측 ·')):
            page,errors=self.open_page({**self.ready_status(), 'data_source':source})
            try:
                expect(page.locator('.arrival-label')).to_have_text('도착 예정 · ' + label)
                expect(page.locator('#arrival-clock')).to_contain_text(note)
                expect(page.locator('#arrival-main-time')).to_have_text('18:20')
                self.assertEqual(errors,[])
            finally: page.close()

    def test_stale_and_no_bus_never_show_a_current_arrival_clock(self):
        from playwright.sync_api import expect
        old={**self.ready_status(),'last_poll':(T-dt.timedelta(minutes=4)).isoformat()}
        for status in (old, {'last_poll':T.isoformat(), 'current_veh_id':0,
                            'error':'no_bus', 'collect_window':'16:00-22:00'}):
            page,errors=self.open_page(status)
            try:
                expect(page.locator('#arrival-main-time')).to_have_text('--:--')
                expect(page.locator('#eta-row')).to_be_hidden()
                expect(page.locator('#arrival-next')).to_be_hidden()
                expect(page.locator('#arrival-clock')).to_contain_text('확인할 수 없습니다')
                self.assertEqual(errors,[])
            finally: page.close()

    def test_missing_live_eta_falls_back_to_same_weekday_history(self):
        from playwright.sync_api import expect
        head='ts_kst,vehId,first_seen_ts,departure_reason,est_arrival_ts\n'
        rows=''.join(f'{d}T{hm}:30+09:00,{v},{d}T17:30:00+09:00,estimated_arrival,{d}T{hm}:00+09:00\n'
                     for d in ('2026-10-12','2026-10-05') for v,hm in ((11,'18:19' if d=='2026-10-12' else '18:21'),
                                                                      (12,'18:49' if d=='2026-10-12' else '18:52')))
        no_bus={'last_poll':T.isoformat(),'current_veh_id':0,'error':'no_bus','collect_window':'16:00-22:00'}
        page,errors=self.open_page(no_bus,history=head+rows)
        try:
            expect(page.locator('#arrival-main-time')).to_have_text('18:19')
            expect(page.locator('#eta-num')).to_have_text('19')
            expect(page.locator('#eta-unit')).to_contain_text('기록 기준')
            expect(page.locator('.arrival-label')).to_contain_text('같은 요일 기록')
            expect(page.locator('#arrival-clock')).to_contain_text('2일 중 2일 18:19~18:21')
            expect(page.locator('#verdict-heading')).to_have_text('현재 확인된 버스가 없어요')
            expect(page.locator('#departure-time-main')).to_have_text('')
            self.assertEqual(errors,[])
        finally: page.close()
        summary={'recent_predictions':[],'recent_arrivals':[],'today':{},'historical_alerts':{'date':'2026-10-19','slots':[
            {'id':'2026-10-19:1','earliest_arrival_ts':'2026-10-19T18:17:00+09:00','latest_arrival_ts':'2026-10-19T18:21:00+09:00',
             'sample_days':4,'margin_sec':120}]}}
        for status, prep in ((no_bus, '준비 18:11'), ({**no_bus, 'error':'api_error'}, '')):
            page,errors=self.open_page(status,summary=summary,history=head+rows)
            try:
                expect(page.locator('#departure-time-main')).to_have_text(prep)
                if prep: expect(page.locator('#departure-context')).to_contain_text('가장 이른 운행 18:17')
                self.assertEqual(errors,[])
            finally: page.close()
        page,errors=self.open_page(self.ready_status(),history=head+rows)
        try:
            expect(page.locator('#arrival-main-time')).to_have_text('18:20')
            expect(page.locator('#arrival-next')).to_be_visible()
            expect(page.locator('#arrival-next-label')).to_have_text('다음 운행(기록 기준)')
            expect(page.locator('#arrival-next-time')).to_have_text('18:49')
            self.assertEqual(errors,[])
        finally: page.close()

    def test_old_data_keeps_uncertainty_and_suppresses_live_alarm(self):
        page,errors=self.open_page({'last_poll':(T-dt.timedelta(minutes=4)).isoformat(),
                                   'current_veh_id':11,'predict_sec':900,'collect_window':'16:00-22:00'})
        try:
            self.assertIn('판단 보류',page.locator('#verdict-text').inner_text())
            self.assertIn('알림을 믿을 수 없습니다',page.locator('#alarm-next').inner_text())
            self.assertTrue(page.locator('#alarm-banner').is_hidden())
            self.assertIn('현재 위치 미확인',page.locator('#hero-detail').inner_text())
            self.assertIn('최신 좌석 정보 필요',page.locator('#card-seat-sub').text_content())
            self.assertEqual(errors,[])
        finally:
            page.close()

    def test_reserved_warning_remains_visible_after_expiry_and_reload(self):
        status={'last_poll':T.isoformat(),'current_veh_id':11,'predict_sec':1200,'location_no':3,
                'collect_window':'16:00-22:00','safety':{
                    'observation_ts':T.isoformat(),'safe_arrival_ts':(T+dt.timedelta(seconds=549)).isoformat(),
                    'method':'trip_lower_quantile','sample_trips':89}}
        page,errors=self.open_page(status)
        try:
            from playwright.sync_api import expect
            expect(page.locator('#alarm-next')).to_contain_text('18:03')
            page.clock.fast_forward(120000)
            page.reload()
            page.wait_for_function('!document.body.classList.contains("loading")')
            page.clock.fast_forward(69000)
            expect(page.locator('#alarm-banner')).to_be_visible()
            expect(page.locator('#alarm-banner-text')).to_contain_text('최신 정보 없음')
            self.assertEqual(errors,[])
        finally:
            page.close()

    def ready_status(self):
        return {'last_poll':T.isoformat(),'first_seen_ts':(T-dt.timedelta(minutes=5)).isoformat(),
                'current_veh_id':11,'current_plate':'테스트 3100','predict_sec':1200,'location_no':4,'remain_seat':12,
                'collect_window':'16:00-22:00','poll_interval_sec':60,'safety':{
                    'observation_ts':T.isoformat(),'safe_arrival_ts':(T+dt.timedelta(minutes=14)).isoformat(),
                    'corrected_arrival_ts':(T+dt.timedelta(minutes=18)).isoformat(),
                    'method':'trip_lower_quantile','sample_trips':50}}

    def test_reload_follows_publication_schedule(self):
        requests=[]
        def status_route(prepared_ago):
            def handle(route):
                requests.append(1)
                route.fulfill(json={**self.ready_status(),'publish_interval_sec':120,
                                    'publish_prepared_at':(T-dt.timedelta(seconds=prepared_ago)).isoformat()})
            return handle
        # 90초 전에 준비된 게시 + 120초 주기 + 배포 여유 25초 → 55초 뒤 확인 (기존 60초보다 먼저)
        # run_for 는 1초 tick 을 모두 실행한다 (fast_forward 는 타이머를 한 번만 깨운다)
        page,errors=self.open_page(self.ready_status(),setup=lambda p:p.route('**/status.json?*',status_route(90)))
        try:
            page.clock.run_for(50000)
            self.assertEqual(len(requests),1)
            page.clock.run_for(7000)
            self.assertEqual(len(requests),2)
            # 예정이 지났는데 같은 자료면 20초 뒤 한 번 더 본다
            page.clock.run_for(15000)
            self.assertEqual(len(requests),2)
            page.clock.run_for(7000)
            self.assertEqual(len(requests),3)
            self.assertEqual(errors,[])
        finally:
            page.close()
        # 오래된 자료(수집 중지)는 기존 60초 주기를 지킨다
        requests.clear()
        page,errors=self.open_page(self.ready_status(),setup=lambda p:p.route('**/status.json?*',status_route(3600)))
        try:
            page.clock.run_for(55000)
            self.assertEqual(len(requests),1)
            page.clock.run_for(7000)
            self.assertEqual(len(requests),2)
            self.assertEqual(errors,[])
        finally:
            page.close()

    def test_timeline_shows_engine_reservation_and_settings_preview(self):
        from playwright.sync_api import expect
        page,errors=self.open_page(self.ready_status())
        try:
            page.locator('#prediction-details > summary').click()
            page.locator('.timeline-details summary').click()
            expect(page.locator('#journey-details')).to_contain_text('17:55')
            expect(page.locator('#journey-timeline')).to_contain_text('18:08')
            expect(page.locator('#journey-timeline')).to_contain_text('계산된 예정')
            expect(page).to_have_title(__import__('re').compile('출발 8분'))
            self.assertFalse(page.locator('#alarm-settings').evaluate('(el)=>el.open'))
            page.locator('#open-settings').click()
            page.locator('#walk').fill('10')
            page.locator('#walk').dispatch_event('change')
            expect(page.locator('#alarm-next')).to_contain_text('18:03')
            expect(page.locator('#hero-next')).to_contain_text('18:03')
            expect(page.locator('#journey-timeline')).to_contain_text('18:03')
            expect(page).to_have_title(__import__('re').compile('출발 3분'))
            page.locator('#alarm-chips [data-lead="10"]').click()
            expect(page.locator('#alarm-next')).to_contain_text('18:03')
            page.reload()
            page.wait_for_function('!document.body.classList.contains("loading")')
            expect(page.locator('#verdict-text')).to_contain_text('3분')
            self.assertEqual(errors,[])
        finally: page.close()

    def test_skip_undo_keeps_other_vehicle_ledger(self):
        from playwright.sync_api import expect
        page,errors=self.open_page(self.ready_status())
        try:
            page.evaluate('localStorage.setItem("busAlarm.v1.fired", JSON.stringify({fired:{"22|5":{a:Date.now()+1200000,k:"ontime"}},skipped:{}}))')
            page.locator('#alarm-skip').click()
            expect(page.locator('#alarm-undo-skip')).to_be_visible()
            page.wait_for_function('JSON.parse(localStorage.getItem("busAlarm.v1.fired")).skipped["11"]')
            expect(page.locator('#alarm-next')).to_contain_text('버스를 기다리는 중')
            expect(page.locator('#verdict-text')).to_contain_text('이번 차량 제외됨')
            page.locator('#alarm-undo-skip').click()
            expect(page.locator('#alarm-next')).to_contain_text('18:08')
            ledger=page.evaluate('JSON.parse(localStorage.getItem("busAlarm.v1.fired"))')
            self.assertNotIn('11',ledger['skipped'])
            self.assertIn('22|5',ledger['fired'])
            self.assertEqual(errors,[])
        finally: page.close()

    def test_chart_modes_gaps_and_mobile_dark_layout(self):
        from playwright.sync_api import expect
        rows=[{'ts_kst':(T-dt.timedelta(minutes=n)).isoformat(),'vehId':11,'predict_sec':1200+n*30} for n in [5,4,0]]
        page,errors=self.open_page(self.ready_status(),summary={'recent_predictions':rows,'recent_arrivals':[],'today':{},'historical_alerts':{'date':'2026-10-19','slots':[]}})
        try:
            expect(page.locator('#chart-note')).to_contain_text('당시 API 도착 예정 시각')
            expect(page.locator('#chart-note')).to_contain_text('공백')
            self.assertEqual(page.locator('#chart .line').count(),2)
            self.assertEqual(page.locator('#chart .corrected').count(),1)
            page.locator('#prediction-details > summary').click()
            page.locator('#chart-remaining').click()
            expect(page.locator('#chart-note')).to_contain_text('당시 API 잔여시간')
            for width in [360,390,1280]:
                page.set_viewport_size({'width':width,'height':844})
                page.emulate_media(color_scheme='dark' if width==390 else 'light',reduced_motion='reduce')
                self.assertFalse(page.evaluate('document.documentElement.scrollWidth > window.innerWidth'))
                page.screenshot(path=f'/tmp/bus-ui-{width}.png',full_page=True)
            page.clock.fast_forward(181000)
            expect(page.locator('#chart .corrected')).to_have_count(0)
            self.assertEqual(errors,[])
        finally: page.close()

    def test_no_bus_and_off_hours_do_not_claim_no_service_or_live_departure(self):
        from playwright.sync_api import expect
        page,errors=self.open_page({**self.ready_status(),'current_veh_id':0,'error':'no_bus'})
        try:
            expect(page.locator('#verdict-text')).to_contain_text('실시간에서 확인된 차량 없음')
            expect(page.locator('#journey-timeline .planned')).to_have_count(0)
            page.route('**/status.json?*',lambda r:r.fulfill(json={**self.ready_status(),'collect_window':'16:00-17:00'}))
            page.locator('#refresh').click()
            expect(page.locator('#verdict-text')).to_contain_text('수집 시간 외')
            expect(page.locator('#journey-timeline .planned')).to_have_count(0)
            self.assertEqual(errors,[])
        finally: page.close()

    def test_legacy_general_alarm_data_no_longer_fires(self):
        from playwright.sync_api import expect
        def setup(page):
            page.add_init_script("""(() => {
                localStorage.setItem('busAlarm.v1.clocks', JSON.stringify([{
                    id:'old-clock',time:'18:00',date:'2026-10-19',
                    days:[],enabled:true,since:1,label:'기존 시각 알람'
                }]));
                localStorage.setItem('busAlarm.v1.timers', JSON.stringify([{
                    id:'old-timer',endsAtMs:Date.now()-1000,minutes:1,label:'기존 타이머'
                }]));
            })()""")
        page,errors=self.open_page(self.ready_status(),setup=setup)
        try:
            expect(page.locator('#clock-panel')).to_have_count(0)
            expect(page.locator('#alarm-banner')).to_be_hidden()
            page.clock.fast_forward(3000)
            expect(page.locator('#alarm-banner')).to_be_hidden()
            expect(page.locator('#verdict-text')).to_contain_text('8분')
            self.assertEqual(errors,[])
        finally: page.close()

    def test_skip_current_bus_updates_primary_departure_to_next_bus(self):
        from playwright.sync_api import expect
        status={**self.ready_status(),'next_veh_id':22,'next_plate_no':'후속 차량','next_predict_sec':1800}
        page,errors=self.open_page(status)
        try:
            expect(page.locator('#hero-detail')).to_contain_text('테스트 3100')
            page.locator('#alarm-skip').click()
            expect(page.locator('#verdict-text')).to_contain_text('다음 차량')
            expect(page.locator('#hero-detail')).to_contain_text('22')
            page.locator('#prediction-details > summary').click()
            page.locator('.timeline-details summary').click()
            expect(page.locator('#journey-details')).to_contain_text('후속 알림 대상 차량 확인')
            expect(page.locator('#card-seat')).to_have_text('미제공')
            page.locator('.hero-evidence summary').click()
            expect(page.locator('#model-note')).to_contain_text('고정 11분 여유')
            expect(page.locator('#safety-detail')).to_contain_text('고정 11분 여유')
            expect(page.locator('#safety-detail')).not_to_contain_text('하위 분위수')
            self.assertEqual(errors,[])
        finally: page.close()

    def test_api_error_shows_last_success_time_and_original_vehicle(self):
        from playwright.sync_api import expect
        page,errors=self.open_page(self.ready_status())
        try:
            page.clock.fast_forward(4*60*1000)
            page.route('**/status.json?*',lambda r:r.fulfill(json={
                'last_poll':(T+dt.timedelta(minutes=4)).isoformat(),'last_success':T.isoformat(),'error':'api_error',
                'consec_fail':1,'collect_window':'16:00-22:00','poll_interval_sec':60}))
            page.locator('#refresh').click()
            expect(page.locator('#verdict-text')).to_contain_text('최신 정보 없음')
            expect(page.locator('#freshness')).to_contain_text('4분 전')
            expect(page.locator('#hero-detail')).to_contain_text('마지막 정상 확인 기준 차량 11')
            page.locator('#prediction-details > summary').click()
            page.locator('.timeline-details summary').click()
            expect(page.locator('#journey-details')).to_contain_text('마지막 정상 정보에서 차량 확인')
            expect(page.locator('#journey-timeline')).not_to_contain_text('후속 알림 대상 차량 확인')
            self.assertEqual(errors,[])
        finally: page.close()

    def test_api_error_first_visit_uses_last_success_without_fabricated_observations(self):
        from playwright.sync_api import expect
        status={'last_poll':T.isoformat(),'last_success':(T-dt.timedelta(minutes=5)).isoformat(),
                'error':'api_error','collect_window':'16:00-22:00','poll_interval_sec':60}
        page,errors=self.open_page(status)
        try:
            expect(page.locator('#freshness')).to_contain_text('5분 전')
            expect(page.locator('#verdict-text')).to_contain_text('출발 판단 보류')
            expect(page.locator('#journey-timeline')).not_to_contain_text('차량 확인')
            self.assertEqual(errors,[])
        finally: page.close()

    def test_window_selected_next_alarm_is_separate_from_current_bus_timeline(self):
        from playwright.sync_api import expect
        status={**self.ready_status(),'next_veh_id':22,'next_predict_sec':1800}
        page,errors=self.open_page(status,config={'windows':[{'start':'18:25','end':'18:40','days':[1]}]})
        try:
            expect(page.locator('#alarm-next')).to_contain_text('알림 대상 차량 22')
            expect(page.locator('#hero-next')).to_contain_text('후속 차량 22 알림')
            expect(page.locator('#hero-detail')).to_contain_text('테스트 3100')
            expect(page.locator('#verdict-text')).to_contain_text('8분')
            expect(page.locator('#journey-timeline')).not_to_contain_text('다음 알림')
            self.assertEqual(errors,[])
        finally: page.close()

    def test_walk_and_margin_preferences_sync_between_tabs_and_reschedule(self):
        from playwright.sync_api import expect
        context=self.browser.new_context(viewport={'width':390,'height':844})
        try:
            page,errors=self.open_page(self.ready_status(),context=context)
            other=context.new_page()
            other.on('pageerror',lambda e: errors.append(str(e)))
            other.clock.install(time=T)
            other.add_init_script('localStorage.setItem("busAlarm.v1.cfg",'+json.dumps(json.dumps({'enabled':True,'leads':[5],'windows':[],'armedAtMs':MS-3600000}))+');')
            other.route('**/feeds/bus-arrival/status.json?*',lambda r:r.fulfill(json=self.ready_status()))
            other.route('**/feeds/bus-arrival/summary.json?*',lambda r:r.fulfill(json={'recent_predictions':[],'recent_arrivals':[],'today':{},'historical_alerts':{'date':'2026-10-19','slots':[]}}))
            other.route('**/feeds/bus-arrival/holidays.json?*',lambda r:r.fulfill(json={'years':[2026],'dates':{}}))
            other.route('**/feeds/bus-arrival/arrival_log.csv?*',lambda r:r.fulfill(body='ts_kst,vehId,est_arrival_ts\n'))
            other.goto(f'http://127.0.0.1:{self.server.server_port}/bus-arrival/')
            other.wait_for_function('!document.body.classList.contains("loading")')
            page.locator('#open-settings').click()
            other.locator('#open-settings').click()
            page.locator('#walk').fill('10')
            page.locator('#walk').dispatch_event('change')
            expect(other.locator('#walk')).to_have_value('10')
            expect(other.locator('#verdict-text')).to_contain_text('3분')
            page.locator('#safety-margin').fill('2')
            page.locator('#safety-margin').dispatch_event('change')
            expect(other.locator('#safety-margin')).to_have_value('2')
            expect(other.locator('#verdict-text')).to_contain_text('2분')
            expect(other.locator('#alarm-next')).to_contain_text('18:02')
            self.assertEqual(errors,[])
        finally:
            context.close()

    def test_same_weekday_plot_uses_trip_points_and_labels_estimates(self):
        from playwright.sync_api import expect
        history='ts_kst,vehId,first_seen_ts,est_arrival_ts,departure_reason\n2026-10-12T18:01:00+09:00,11,2026-10-12T17:45:00+09:00,2026-10-12T18:00:00+09:00,estimated_arrival\n'
        page,errors=self.open_page(self.ready_status(),history=history)
        try:
            page.locator('#prediction-details > summary').click()
            page.locator('.history-panel > summary').click()
            expect(page.locator('#history-chart-note')).to_contain_text('1일 · 1운행')
            self.assertEqual(page.locator('#history-chart .dot').count(),1)
            page.locator('.history-panel details summary').click()
            expect(page.locator('#history-table')).to_contain_text('2026-10-12')
            self.assertEqual(errors,[])
        finally: page.close()



    def test_departure_elapsed_is_warning_immediately_after_deadline(self):
        from playwright.sync_api import expect
        status=self.ready_status()
        status['safety']['safe_arrival_ts']=(T+dt.timedelta(minutes=6,seconds=2)).isoformat()
        page,errors=self.open_page(status)
        try:
            expect(page.locator('#verdict-text')).to_contain_text('1분 미만')
            page.clock.fast_forward(3000)
            expect(page.locator('#verdict-text')).to_contain_text('1분 미만 지남')
            expect(page.locator('#verdict')).to_have_class(__import__('re').compile(r'verdict warn.*is-overdue'))
            expect(page.locator('#journey-timeline')).to_contain_text('계산된 예정')
            self.assertEqual(errors,[])
        finally: page.close()

    def test_excluded_vehicle_never_keeps_departure_advice(self):
        from playwright.sync_api import expect
        page,errors=self.open_page(self.ready_status())
        try:
            page.locator('#alarm-skip').click()
            expect(page.locator('#verdict-text')).to_contain_text('이번 차량 제외됨')
            expect(page.locator('#hero-next')).to_contain_text('제외한 차량 알림 없음')
            expect(page.locator('#alarm-skip')).to_be_hidden()
            expect(page.locator('#alarm-undo-skip')).to_be_focused()
            expect(page.locator('#journey-timeline .planned')).to_have_count(0)
            expect(page.locator('#eta-row')).to_be_hidden()
            page.locator('#hero-alarm-toggle').click()
            expect(page.locator('#verdict-text')).to_contain_text('이번 차량 제외됨')
            page.locator('#alarm-undo-skip').click()
            expect(page.locator('#verdict-text')).to_contain_text('8분')
            self.assertEqual(errors,[])
        finally: page.close()

    def test_editing_preferences_keeps_last_applied_value_until_commit(self):
        from playwright.sync_api import expect
        page,errors=self.open_page(self.ready_status())
        try:
            page.locator('#open-settings').click()
            page.locator('#walk').fill('')
            page.clock.fast_forward(1000)
            expect(page.locator('#verdict-text')).to_contain_text('8분')
            self.assertEqual(page.evaluate('localStorage.getItem("busWalkMinutes")'),None)
            page.locator('#walk').press('Enter')
            expect(page.locator('#walk-error')).to_be_visible()
            expect(page.locator('#verdict-text')).to_contain_text('8분')
            page.locator('#walk').fill('10')
            page.locator('#walk').press('Enter')
            expect(page.locator('#verdict-text')).to_contain_text('3분')
            expect(page.locator('#walk')).to_be_focused()
            page.locator('#safety-margin').fill('')
            page.clock.fast_forward(1000)
            expect(page.locator('#verdict-text')).to_contain_text('3분')
            page.locator('#safety-margin').fill('2')
            page.locator('#safety-margin').press('Enter')
            expect(page.locator('#verdict-text')).to_contain_text('2분')
            self.assertEqual(page.evaluate('localStorage.getItem("busWalkMinutes")'),'10')
            self.assertEqual(page.evaluate('localStorage.getItem("busSafetyMarginMinutes")'),'2')
            self.assertEqual(errors,[])
        finally: page.close()

    def test_selected_next_graph_uses_one_next_observation(self):
        from playwright.sync_api import expect
        status={**self.ready_status(),'next_veh_id':22,'next_predict_sec':1800}
        rows=[{'ts_kst':(T-dt.timedelta(minutes=n)).isoformat(),'vehId':11,'predict_sec':1200+n*30} for n in [4,0]]
        page,errors=self.open_page(status,summary={'recent_predictions':rows,'recent_arrivals':[],'today':{},'historical_alerts':{'date':'2026-10-19','slots':[]}})
        try:
            expect(page.locator('#chart .dot')).to_have_count(2)
            page.locator('#alarm-skip').click()
            expect(page.locator('#verdict-text')).to_contain_text('다음 차량')
            expect(page.locator('#chart .dot')).to_have_count(1)
            expect(page.locator('#chart')).to_have_attribute('aria-label',__import__('re').compile('선택 차량 22'))
            expect(page.locator('#chart-note')).to_contain_text('이력 부족')
            self.assertEqual(errors,[])
        finally: page.close()

    def test_slow_auxiliary_records_do_not_delay_departure_and_old_generation_is_discarded(self):
        from playwright.sync_api import expect
        pending=[]
        def setup(page):
            page.route('**/summary.json?*',lambda r:pending.append(r))
        page,errors=self.open_page(self.ready_status(),setup=setup)
        try:
            expect(page.locator('#verdict-text')).to_contain_text('8분')
            expect(page.locator('#aux-status')).to_contain_text('확인 중')
            self.assertEqual(len(pending),1)
            # A new core refresh gets a new auxiliary generation.
            page.locator('#refresh').click()
            expect(page.locator('#refresh')).to_be_enabled()
            self.assertEqual(len(pending),2)
            current={'recent_predictions':[],'recent_arrivals':[],'today':{}}
            pending[1].fulfill(json=current)
            expect(page.locator('#aux-status')).to_contain_text('확인했습니다')
            old={'recent_predictions':[],'recent_arrivals':[{'vehId':999,'est_arrival_ts':T.isoformat()}]}
            with page.expect_response('**/summary.json?*') as response:
                pending[0].fulfill(json=old)
            response.value.finished()
            expect(page.locator('#arrivals')).not_to_contain_text('999')
            self.assertEqual(errors,[])
        finally: page.close()

    def test_refresh_joins_requests_times_out_at_ten_seconds_and_keeps_original_observation(self):
        from playwright.sync_api import expect
        pending=[]
        page,errors=self.open_page(self.ready_status())
        try:
            page.route('**/status.json?*',lambda r:pending.append(r))
            page.locator('#refresh').click()
            page.evaluate('window.dispatchEvent(new Event("online")); window.dispatchEvent(new Event("online"));')
            expect(page.locator('#refresh')).to_be_disabled()
            self.assertEqual(len(pending),1)
            page.clock.fast_forward(10001)
            expect(page.locator('#refresh')).to_be_enabled()
            expect(page.locator('#refresh-status')).to_contain_text('확인 실패')
            expect(page.locator('#freshness')).to_contain_text('18:00 확인')
            self.assertEqual(page.evaluate('JSON.parse(localStorage.getItem("busDashboard.v1.lastGoodStatus")).last_poll'),T.isoformat())
            self.assertEqual(errors,[])
        finally: page.close()

    def test_refresh_reports_same_new_and_rejects_older_observation(self):
        from playwright.sync_api import expect
        page,errors=self.open_page(self.ready_status())
        try:
            page.locator('#refresh').click()
            expect(page.locator('#refresh-status')).to_contain_text('이전과 같습니다')
            newer=self.ready_status(); newer['last_poll']=(T+dt.timedelta(seconds=10)).isoformat()
            page.route('**/status.json?*',lambda r:r.fulfill(json=newer))
            page.locator('#refresh').click()
            expect(page.locator('#refresh-status')).to_contain_text('새 차량 자료')
            page.route('**/status.json?*',lambda r:r.fulfill(json=self.ready_status()))
            page.locator('#refresh').click()
            expect(page.locator('#refresh-status')).to_contain_text('이전 시각의 응답')
            self.assertEqual(page.evaluate('JSON.parse(localStorage.getItem("busDashboard.v1.lastGoodStatus")).last_poll'),newer['last_poll'])
            self.assertEqual(errors,[])
        finally: page.close()

    def test_following_reservation_keeps_one_graph_point_after_freshness_expiry(self):
        from playwright.sync_api import expect
        status={**self.ready_status(),'next_veh_id':22,'next_predict_sec':1800}
        page,errors=self.open_page(status)
        try:
            page.locator('#alarm-skip').click()
            expect(page.locator('#verdict-text')).to_contain_text('다음 차량')
            page.wait_for_function('JSON.parse(localStorage.getItem("busAlarm.v2.pending"))?.vehId === 22')
            page.clock.fast_forward(181000)
            expect(page.locator('#verdict-text')).to_contain_text('예약 경고')
            expect(page.locator('#hero-detail')).to_contain_text('차량 22')
            expect(page.locator('#card-next')).to_contain_text('선택 차량 22')
            expect(page.locator('#chart .dot')).to_have_count(1)
            expect(page.locator('#chart .corrected')).to_have_count(0)
            expect(page.locator('#chart-note')).not_to_contain_text('정체 보정 중')
            self.assertEqual(errors,[])
        finally: page.close()

    def test_settings_keep_nodes_focus_drafts_and_adjacent_window_errors(self):
        from playwright.sync_api import expect
        page,errors=self.open_page(self.ready_status())
        try:
            page.locator('#open-settings').click()
            chip=page.locator('#alarm-chips [data-lead="7"]')
            chip.focus(); page.evaluate('window.savedChip=document.activeElement')
            chip.press('Space')
            expect(chip).to_have_attribute('aria-pressed','true')
            self.assertTrue(page.evaluate('savedChip===document.activeElement'))
            page.locator('#window-add').click()
            start=page.locator('#alarm-windows [data-f="start"]')
            end=page.locator('#alarm-windows [data-f="end"]')
            start.fill('20:00'); start.dispatch_event('change')
            expect(page.locator('#window-error')).to_contain_text('이전 적용값')
            expect(start).to_have_value('20:00')
            expect(start).to_have_attribute('aria-describedby','window-error')
            end.fill('21:00'); end.dispatch_event('change')
            expect(page.locator('#window-error')).to_be_hidden()
            self.assertEqual(page.evaluate('JSON.parse(localStorage.getItem("busAlarm.v1.cfg")).windows[0].start'),'20:00')
            end.focus();page.evaluate('window.savedTime=document.activeElement')
            page.clock.fast_forward(1000)
            self.assertTrue(page.evaluate('savedTime===document.activeElement'))
            page.locator('#alarm-windows [data-day="2"]').click()
            expect(page.locator('#alarm-windows [data-day="2"]')).to_be_focused()
            page.locator('#alarm-windows [data-del]').click()
            expect(page.locator('#window-add')).to_be_focused()
            self.assertEqual(errors,[])
        finally: page.close()

    def test_all_forms_reflow_at_two_hundred_percent_without_hiding_controls(self):
        from playwright.sync_api import expect
        history='ts_kst,vehId,first_seen_ts,est_arrival_ts,departure_reason\n2026-10-12T18:01:00+09:00,11,2026-10-12T17:45:00+09:00,2026-10-12T18:00:00+09:00,estimated_arrival\n'
        page,errors=self.open_page(self.ready_status(),history=history)
        try:
            page.locator('#open-settings').click();page.locator('#window-add').click()
            page.locator('#settings-close').click()
            page.locator('#prediction-details > summary').click()
            page.locator('.history-panel > summary').click();page.locator('.history-panel details summary').click()
            for width in [360,390,1280]:
                for scheme in ['light','dark']:
                    page.set_viewport_size({'width':width,'height':844})
                    page.emulate_media(color_scheme=scheme,reduced_motion='reduce')
                    page.evaluate('document.documentElement.style.zoom="2"; window.dispatchEvent(new Event("resize"))')
                    page.clock.fast_forward(200)
                    overflow=page.evaluate("""() => ({
                        scrollWidth:document.documentElement.scrollWidth,
                        innerWidth,
                        widthNodes:[...document.querySelectorAll('html,body,body *')].filter(e=>e.scrollWidth>e.clientWidth+3)
                            .slice(0,24).map(e=>({tag:e.tagName,id:e.id,cls:String(e.className?.baseVal||e.className||'').slice(0,35),
                                scrollWidth:e.scrollWidth,clientWidth:e.clientWidth,
                                x:Math.round(e.getBoundingClientRect().x),w:Math.round(e.getBoundingClientRect().width)})),
                        offenders:[...document.querySelectorAll('body *')].filter(e=>{
                            const r=e.getBoundingClientRect();
                            return r.width && (r.right>innerWidth+1 || r.left<-1);
                        }).slice(0,12).map(e=>({tag:e.tagName,id:e.id,cls:e.className?.baseVal||e.className,
                            bounds:[Math.round(e.getBoundingClientRect().left),Math.round(e.getBoundingClientRect().right)]}))
                    })""")
                    self.assertFalse(overflow['scrollWidth']>overflow['innerWidth'],(width,scheme,overflow))
                    self.assertTrue(page.evaluate("""() => [...document.querySelectorAll('button,input')].filter(e=>e.getClientRects().length).every(e=>{
                        const r=e.getBoundingClientRect();return r.left>=0 && r.right<=innerWidth+1;
                    })"""))
                    expect(page.locator('#chart-table')).to_have_role('table')
                    page.screenshot(path=f'/tmp/bus-ui-zoom200-{width}-{scheme}.png',full_page=True)
            self.assertEqual(errors,[])
        finally: page.close()

    def test_permission_and_audio_unsupported_denied_resume_failure_and_statechange(self):
        from playwright.sync_api import expect
        def setup(page):
            page.add_init_script("""
                delete window.AudioContext; delete window.webkitAudioContext;
                Object.defineProperty(Notification,'permission',{value:'denied',configurable:true});
            """)
        page,errors=self.open_page(self.ready_status(),setup=setup)
        try:
            expect(page.locator('#hero-alarm-perm')).to_contain_text('차단')
            expect(page.locator('#hero-alarm-sound')).to_have_text('소리 미지원')
            expect(page.locator('#alarm-sound')).to_have_text('소리 미지원')
            expect(page.locator('#alarm-sound')).to_be_disabled()
            page.locator('#hero-alarm-perm').click()
            expect(page.locator('#alarm-help summary')).to_be_focused()
            expect(page.locator('#alarm-help')).to_contain_text('사이트 설정')
            page.evaluate("""() => {
                window.AudioContext=class extends EventTarget {
                    constructor(){super();this.state='suspended';window.testAudio=this;}
                    resume(){return Promise.reject(new Error('blocked'));}
                };
                window.dispatchEvent(new Event('pointerdown'));
            }""")
            expect(page.locator('#alarm-warn')).to_contain_text('소리 활성화 실패')
            page.evaluate("testAudio.state='running'; testAudio.dispatchEvent(new Event('statechange'))")
            expect(page.locator('#hero-alarm-sound')).to_have_text('소리 활성화됨')
            expect(page.locator('#alarm-sound')).to_have_text('소리 활성화됨')
            self.assertEqual(errors,[])
        finally: page.close()


    def test_tick_preserves_chart_and_live_text_and_bus_setting_focus(self):
        from playwright.sync_api import expect
        page,errors=self.open_page(self.ready_status())
        try:
            expect(page.locator('#chart .dot')).to_have_count(1)
            page.locator('#open-settings').click()
            value=page.locator('#walk');value.focus()
            page.evaluate("""() => {
                window.chartNode=document.querySelector('#chart svg');
                window.liveText=document.querySelector('#sr-live').textContent;
            }""")
            page.clock.fast_forward(5000)
            self.assertTrue(page.evaluate("chartNode===document.querySelector('#chart svg')"))
            self.assertTrue(page.evaluate("liveText===document.querySelector('#sr-live').textContent"))
            expect(value).to_be_focused()
            self.assertEqual(errors,[])
        finally: page.close()

    def test_storage_failure_is_visible_without_discarding_applied_preference(self):
        from playwright.sync_api import expect
        page,errors=self.open_page(self.ready_status())
        try:
            page.evaluate("() => { Storage.prototype.setItem=function(){throw new Error('blocked')} }")
            page.locator('#open-settings').click()
            page.locator('#walk').fill('10');page.locator('#walk').press('Enter')
            expect(page.locator('#verdict-text')).to_contain_text('3분')
            expect(page.locator('#settings-feedback')).to_contain_text('저장 실패')
            page.locator('#alarm-chips [data-lead="7"]').click()
            expect(page.locator('#alarm-notice')).to_contain_text('현재 탭에서만')
            self.assertEqual(errors,[])
        finally: page.close()

    def test_last_lead_and_weekday_explain_why_they_cannot_be_removed(self):
        from playwright.sync_api import expect
        page,errors=self.open_page(self.ready_status(),config={'windows':[{'start':'17:00','end':'20:00','days':[1]}]})
        try:
            page.locator('#open-settings').click()
            lead=page.locator('#alarm-chips [data-lead="5"]');lead.click()
            expect(lead).to_have_attribute('aria-pressed','true')
            expect(lead).to_be_focused()
            expect(page.locator('#alarm-notice')).to_contain_text('알림 시점은 하나 이상')
            day=page.locator('#alarm-windows [data-day="1"]');day.click()
            expect(day).to_have_attribute('aria-pressed','true')
            expect(day).to_be_focused()
            expect(page.locator('#alarm-notice')).to_contain_text('요일은 하나 이상')
            self.assertEqual(errors,[])
        finally: page.close()


    def test_decision_and_readiness_text_contrast_in_both_color_schemes(self):
        page,errors=self.open_page(self.ready_status())
        try:
            for mode in ['light','dark']:
                page.emulate_media(color_scheme=mode)
                ratios=page.evaluate("""() => {
                    const rgb=s=>s.match(/[0-9.]+/g).slice(0,3).map(Number).map(x=>x/255);
                    const lum=s=>rgb(s).map(x=>x<=.04045 ? x/12.92 : ((x+.055)/1.055)**2.4)
                        .reduce((v,x,i)=>v+x*[.2126,.7152,.0722][i],0);
                    return ['#status-chip','#verdict','#hero-alarm-perm','#hero-alarm-sound','#refresh'].map(id=>{
                        const cs=getComputedStyle(document.querySelector(id));
                        const l=[lum(cs.color),lum(cs.backgroundColor)].sort((a,b)=>a-b);
                        return {id,ratio:(l[1]+.05)/(l[0]+.05)};
                    });
                }""")
                for row in ratios: self.assertGreaterEqual(row['ratio'],4.5,(mode,row))
            self.assertEqual(errors,[])
        finally: page.close()



if __name__=='__main__':
    unittest.main()
