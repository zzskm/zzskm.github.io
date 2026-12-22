"""garmin-weight 수집 테스트 (P3: S2 실패 구분, S3 필드 병합, sync 블록, dry-run; P4: 토큰 로그인; P5: 입력 추출).

가짜 Garmin 클라이언트를 쓴다. garminconnect가 설치돼 있지 않아도 돈다.
"""
from __future__ import annotations

import base64
import contextlib
import csv
import importlib.util
import io
import json
import logging
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

MODULE_PATH = Path(__file__).resolve().parents[1] / "garmin-weight" / "scripts" / "sync_garmin.py"
SPEC = importlib.util.spec_from_file_location("sync_garmin_for_sync_tests", MODULE_PATH)
sync_garmin = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
sys.modules[SPEC.name] = sync_garmin
SPEC.loader.exec_module(sync_garmin)
# 실패 경로 경고가 테스트 출력에 섞이지 않게 한다. assertLogs는 자체 처리기를 붙이므로 영향이 없다.
sync_garmin.LOGGER.addHandler(logging.NullHandler())

# 예외 메시지와 응답 값에 섞여 들어간 식별자. 로그·주석·보고서 어디에도 나오면 안 된다.
SECRET = "SecretDisplayName"
DAY = "2026-11-24"


class FakeApiError(Exception):
    def __init__(self, status: int) -> None:
        super().__init__(f"API Error {status} for https://connect.garmin.com/modern/profile/{SECRET}")
        self.response = mock.Mock(status_code=status)


class FakeGarmin:
    """정상 응답을 돌려준다. fail에 든 메서드는 예외를, empty에 든 메서드는 {}를 돌려준다."""

    def __init__(self, fail: tuple[str, ...] | str = (), empty: tuple[str, ...] = (), status: int = 500,
                 fail_days: tuple[str, ...] = ()) -> None:
        self.fail = fail
        self.empty = set(empty)
        self.status = status
        self.fail_days = set(fail_days)  # 이 날짜의 호출은 모두 예외를 낸다
        self.calls: list[str] = []
        self.history: list[dict] = []  # 기간 조회(시작일 != 종료일)에 돌려줄 활동
        self.same_day: list[dict] = []  # 하루 조회(시작일 == 종료일)에 돌려줄 활동
        self.gateway: dict = {}  # ActivitiesForDay에 덧붙일 게이트웨이 필드(statusCode, successful)
        self.readiness: list | dict = []
        self.training_status: dict = {}
        self.activities: list[dict] = [{"duration": 1800.0, "calories": 250.0}]
        self.sleep: dict = {"dailySleepDTO": {"sleepTimeSeconds": 25200, "sleepScores": {"overall": {"value": 81}}}}
        self.weight_item: dict = {"samplePk": 1, "weight": 83900.0}

    def _respond(self, name: str, payload, day: str | None = None):
        self.calls.append(name)
        if self.fail == "*" or name in self.fail or day in self.fail_days:
            raise FakeApiError(self.status)
        if name in self.empty:
            return {}
        return payload

    def get_stats(self, day):
        return self._respond("get_stats", {
            "totalSteps": 8123, "restingHeartRate": 58, "moderateIntensityMinutes": 20, "vigorousIntensityMinutes": 5,
            "activeKilocalories": 310, "displayName": SECRET,
        }, day)

    def get_heart_rates(self, day):
        return self._respond("get_heart_rates", {"restingHeartRate": 57, "heartRateValues": [[1, 60], [2, None]]}, day)

    def get_sleep_data(self, day):
        return self._respond("get_sleep_data", self.sleep, day)

    def get_body_composition(self, day):
        return self._respond("get_body_composition", {
            "totalAverage": {"weight": 83900.0, "bodyFat": 28.8, "visceralFat": 19.0},
            "dateWeightList": [self.weight_item],
            "devices": {"3390012345": {"name": SECRET}},
        }, day)

    def get_activities_fordate(self, day):
        return self._respond("get_activities_fordate",
                             {"ActivitiesForDay": {"payload": list(self.activities), **self.gateway}}, day)

    def get_activities_by_date(self, start, end):
        return self._respond("get_activities_by_date", list(self.history) if start != end else list(self.same_day),
                             start if start == end else None)

    def get_training_readiness(self, day):
        return self._respond("get_training_readiness", self.readiness, day)

    def get_training_status(self, day):
        return self._respond("get_training_status", self.training_status, day)


EXISTING = {
    "date": DAY, "weight_kg": 84.1, "weight_measure_count": 1, "exercise_minutes": 45.0, "exercise_calories": 400.0,
    "activity_count": 1, "steps": 7000, "sleep_hours": 6.5, "resting_hr": 60.0, "visceral_fat": 20.0, "metabolic_age": None,
    "body_fat_percent": 29.3, "sleep_score": 75, "training_load_acute": None, "exercise_source": "activity",
    "muscle_mass_kg": None,
}


def _sync_one(client: FakeGarmin, existing: dict | None = EXISTING):
    log = sync_garmin.CallLog()
    existing_rows = {DAY: dict(existing)} if existing else {}
    result = sync_garmin.sync_days(client, [DAY], existing_rows, log)
    return result, log


class SafeCallTests(unittest.TestCase):
    def test_statuses(self) -> None:
        log = sync_garmin.CallLog()
        self.assertEqual(({"a": 1}, "ok"), sync_garmin.safe_call(mock.Mock(get_x=lambda d: {"a": 1}), "get_x", DAY, log=log))
        self.assertEqual(({}, "empty"), sync_garmin.safe_call(mock.Mock(get_y=lambda d: {}), "get_y", DAY, log=log))
        self.assertEqual((None, "empty"), sync_garmin.safe_call(mock.Mock(get_z=lambda d: None), "get_z", DAY, log=log))
        self.assertEqual((None, "failed"), sync_garmin.safe_call(object(), "get_missing", DAY, log=log))
        self.assertEqual({"ok": 1, "empty": 2, "failed": 1}, log.totals())
        self.assertEqual({"get_missing": {"MethodUnavailable": 1}}, log.errors)

    def test_failure_logs_class_and_status_only(self) -> None:
        log = sync_garmin.CallLog()
        with self.assertLogs(sync_garmin.LOGGER, "WARNING") as logs:
            value, status = sync_garmin.safe_call(FakeGarmin(fail="*", status=429), "get_stats", DAY, log=log)
        self.assertEqual((None, "failed"), (value, status))
        output = "\n".join(logs.output)
        self.assertIn("endpoint=get_stats", output)
        self.assertIn("FakeApiError status=429", output)
        self.assertNotIn(SECRET, output)
        self.assertNotIn("http", output)
        self.assertEqual({"get_stats": {"FakeApiError status=429": 1}}, log.errors)

    def test_status_found_on_cause_chain(self) -> None:
        try:
            try:
                raise FakeApiError(403)
            except FakeApiError as inner:
                raise RuntimeError("wrapped") from inner
        except RuntimeError as outer:
            self.assertEqual("RuntimeError status=403", sync_garmin.describe_error(outer))


class FieldMergeTests(unittest.TestCase):
    """리포트 S3의 두 재현과 '성공했지만 비어 있음' 경로."""

    def test_all_calls_failing_keeps_existing_row(self) -> None:
        # 연속 실패 한도를 넘지 않게 두고 필드 병합만 본다(한도는 StopEarlyTests가 본다).
        with mock.patch.object(sync_garmin, "MAX_CONSECUTIVE_FAILURES", 99):
            result, log = _sync_one(FakeGarmin(fail="*"))
        self.assertEqual(EXISTING, result.rows[DAY])
        self.assertEqual(sync_garmin.ROW_FIELDS, result.fetched[DAY].failed_fields)
        self.assertEqual("failed", log.status())

    def test_all_calls_failing_creates_no_new_row(self) -> None:
        result, _ = _sync_one(FakeGarmin(fail="*"), existing=None)
        self.assertNotIn(DAY, result.rows)

    def test_body_composition_failure_keeps_weight_and_updates_the_rest(self) -> None:
        result, log = _sync_one(FakeGarmin(fail=("get_body_composition",)))
        row = result.rows[DAY]
        self.assertEqual(84.1, row["weight_kg"])
        self.assertEqual(29.3, row["body_fat_percent"])
        self.assertEqual(20.0, row["visceral_fat"])
        self.assertEqual(1, row["weight_measure_count"])
        self.assertEqual(8123, row["steps"])
        self.assertEqual(7.0, row["sleep_hours"])
        self.assertEqual("partial", log.status())
        self.assertEqual(["get_body_composition"], log.failed_endpoints())

    def test_ok_but_empty_clears_field(self) -> None:
        result, _ = _sync_one(FakeGarmin(empty=("get_sleep_data",)))
        row = result.rows[DAY]
        self.assertIsNone(row["sleep_hours"])
        self.assertIsNone(row["sleep_score"])
        self.assertEqual(83.9, row["weight_kg"])

    def test_resting_hr_uses_any_successful_source(self) -> None:
        result, _ = _sync_one(FakeGarmin(fail=("get_heart_rates",)))
        self.assertEqual(58.0, result.rows[DAY]["resting_hr"])
        self.assertNotIn("resting_hr", result.fetched[DAY].failed_fields)

    def test_activity_failure_keeps_exercise_fields(self) -> None:
        result, _ = _sync_one(FakeGarmin(fail=("get_activities_fordate", "get_activities_by_date")))
        row = result.rows[DAY]
        self.assertEqual((1, 45.0, 400.0), (row["activity_count"], row["exercise_minutes"], row["exercise_calories"]))

    def test_activity_fordate_failure_falls_back_to_by_date(self) -> None:
        client = FakeGarmin(fail=("get_activities_fordate",))
        result, log = _sync_one(client)
        row = result.rows[DAY]
        # 대체 경로가 빈 목록을 돌려주면 활동 0건이고, 운동 값은 일일 요약으로 보강한다.
        # 강도 운동 시간은 보통 20분 + 격렬 5분의 실제 분이다(격렬 2배 가중 아님, D3).
        self.assertEqual(0, row["activity_count"])
        self.assertEqual(25.0, row["exercise_minutes"])
        self.assertEqual(310.0, row["exercise_calories"])
        self.assertEqual("intensity", row["exercise_source"])
        self.assertIn("get_activities_by_date", client.calls)
        self.assertEqual("partial", log.status())

    def test_stats_fallback_needs_stats(self) -> None:
        client = FakeGarmin(empty=("get_activities_fordate",), fail=("get_stats",))
        result, _ = _sync_one(client)
        row = result.rows[DAY]
        self.assertEqual(0, row["activity_count"])
        self.assertEqual((45.0, 400.0, "activity"), (row["exercise_minutes"], row["exercise_calories"], row["exercise_source"]))
        self.assertEqual(7000, row["steps"])

    def test_every_key_field_empty_keeps_existing_row(self) -> None:
        empty_all = ("get_stats", "get_heart_rates", "get_sleep_data", "get_body_composition", "get_activities_fordate",
                     "get_activities_by_date", "get_training_readiness", "get_training_status")
        result, log = _sync_one(FakeGarmin(empty=empty_all))
        self.assertEqual(EXISTING, result.rows[DAY])
        self.assertEqual([DAY], result.kept_rows)
        # 받은 것이 하나도 없는 수집은 성공이 아니다(재검토 SY10: 예전에는 ok=0 empty=8이 ok였다).
        self.assertEqual({"ok": 0, "empty": 8, "failed": 0}, log.totals())
        self.assertEqual("failed", log.status())


class StopEarlyTests(unittest.TestCase):
    """재검토 SY8: 속도 제한(429)이나 연속 실패가 나오면 남은 호출을 보내지 않고 실패로 끝낸다."""

    DAYS = ["2026-11-22", "2026-11-23", DAY]

    def sync(self, client: FakeGarmin):
        log = sync_garmin.CallLog()
        existing = {day: {**EXISTING, "date": day} for day in self.DAYS}
        return sync_garmin.sync_days(client, self.DAYS, existing, log), log, existing

    def test_first_rate_limit_stops_the_run(self) -> None:
        client = FakeGarmin(fail="*", status=429)
        result, log, existing = self.sync(client)
        self.assertEqual(["get_stats"], client.calls)  # 3일 24건이 아니라 1건
        self.assertEqual((sync_garmin.STOP_RATE_LIMITED, "failed"), (log.stop_reason, log.status()))
        self.assertEqual(existing, result.rows)
        self.assertEqual({}, result.fetched)

    def test_rate_limit_in_the_middle_keeps_the_csv_untouched_by_the_partial_day(self) -> None:
        client = FakeGarmin(fail_days=("2026-11-23",), status=429)
        result, log, existing = self.sync(client)
        # 첫날 7건(준비도와 훈련 상태는 빈 응답)은 정상, 둘째 날 첫 호출에서 멈춘다. 셋째 날은 부르지 않는다.
        self.assertEqual(8, len(client.calls))
        self.assertEqual(["2026-11-22"], list(result.fetched))
        self.assertEqual(existing["2026-11-23"], result.rows["2026-11-23"])
        self.assertEqual("failed", log.status())  # 받은 것이 있어도 멈춘 수집은 실패다
        self.assertEqual({"ok": 5, "empty": 2, "failed": 1}, log.totals())

    def test_consecutive_failures_stop_the_run(self) -> None:
        client = FakeGarmin(fail="*", status=503)
        result, log, existing = self.sync(client)
        self.assertEqual(sync_garmin.MAX_CONSECUTIVE_FAILURES, len(client.calls))
        self.assertEqual((sync_garmin.STOP_CONSECUTIVE_FAILURES, "failed"), (log.stop_reason, log.status()))
        self.assertEqual(existing, result.rows)

    def test_failures_broken_up_by_successes_do_not_stop(self) -> None:
        failing = ("get_stats", "get_heart_rates", "get_sleep_data", "get_body_composition")
        client = FakeGarmin(fail=failing, status=503)
        result, log, _ = self.sync(client)
        self.assertIsNone(log.stop_reason)
        self.assertEqual("partial", log.status())
        self.assertEqual(self.DAYS, list(result.fetched))
        self.assertEqual(12, log.totals()["failed"])

    def test_gateway_failures_count_towards_the_limit(self) -> None:
        log = sync_garmin.CallLog()
        client = FakeGarmin()
        client.gateway = {"successful": False}
        for _ in range(sync_garmin.MAX_CONSECUTIVE_FAILURES):
            sync_garmin.safe_call(client, "get_activities_fordate", DAY, log=log, check=sync_garmin._gateway_error)
        self.assertEqual(sync_garmin.STOP_CONSECUTIVE_FAILURES, log.stop_reason)
        calls_before = len(client.calls)
        self.assertEqual((None, "failed"), sync_garmin.safe_call(client, "get_stats", DAY, log=log))
        self.assertEqual(calls_before, len(client.calls))  # 멈춘 뒤에는 클라이언트를 부르지 않는다
        self.assertNotIn("get_stats", log.endpoints)


def _status_payload(*devices: dict) -> dict:
    """get_training_status 응답 모양(라이브러리 문서와 같은 중첩). 기기 ID 키 아래 기기별 상태가 있다."""
    return {"userId": 1, "mostRecentTrainingStatus": {"latestTrainingStatusData": {
        str(3390000000 + index): device for index, device in enumerate(devices)}}}


def _device(day: str, acute: int | None, primary: bool = False) -> dict:
    return {"calendarDate": day, "primaryTrainingDevice": primary, "trainingStatus": 4,
            "acuteTrainingLoadDTO": {"acwrPercent": 50, "dailyTrainingLoadAcute": acute, "dailyTrainingLoadChronic": 300}}


class TrainingLoadExtractionTests(unittest.TestCase):
    """P5(D2): 준비도 리스트와 훈련 상태의 기기별 중첩에서 급성 부하를 꺼낸다. 다른 날 값은 쓰지 않는다."""

    def test_readiness_list_uses_latest_entry_of_the_day(self) -> None:
        readiness = [
            {"calendarDate": DAY, "timestamp": "2026-11-24T07:00:00.0", "acuteLoad": 300},
            {"calendarDate": DAY, "timestamp": "2026-11-24T19:00:00.0", "acuteLoad": 340},
            {"calendarDate": "2026-11-25", "timestamp": "2026-11-25T07:00:00.0", "acuteLoad": 999},
        ]
        self.assertEqual(340, sync_garmin.extract_readiness_load(readiness, DAY))
        self.assertIsNone(sync_garmin.extract_readiness_load([{"calendarDate": "2026-11-23", "acuteLoad": 1}], DAY))
        self.assertEqual(321, sync_garmin.extract_readiness_load([{"acuteLoad": 321}], DAY))  # 리포트 D2 재현
        self.assertEqual(321, sync_garmin.extract_readiness_load({"acuteLoad": 321}, DAY))
        self.assertIsNone(sync_garmin.extract_readiness_load([], DAY))

    def test_status_reads_nested_device_map_and_prefers_primary(self) -> None:
        payload = _status_payload(_device(DAY, 250), _device(DAY, 410, primary=True))
        self.assertEqual(410, sync_garmin.extract_status_load(payload, DAY))
        self.assertIsNone(sync_garmin.extract_status_load(_status_payload(_device("2026-11-01", 410)), DAY))
        self.assertIsNone(sync_garmin.extract_status_load({"userId": 1, "mostRecentTrainingStatus": None}, DAY))
        self.assertIsNone(sync_garmin.extract_status_load(_status_payload(_device(DAY, None)), DAY))

    def test_readiness_value_skips_status_call(self) -> None:
        client = FakeGarmin()
        client.readiness = [{"calendarDate": DAY, "acuteLoad": 280}]
        result, _ = _sync_one(client)
        self.assertEqual(280, result.rows[DAY]["training_load_acute"])
        self.assertNotIn("get_training_status", client.calls)

    def test_status_used_when_readiness_has_no_load(self) -> None:
        client = FakeGarmin()
        client.readiness = [{"calendarDate": DAY, "score": 60}]
        client.training_status = _status_payload(_device(DAY, 333))
        result, _ = _sync_one(client)
        self.assertEqual(333, result.rows[DAY]["training_load_acute"])
        self.assertIn("get_training_status", client.calls)

    def test_failed_training_calls_keep_existing_load(self) -> None:
        client = FakeGarmin(fail=("get_training_readiness", "get_training_status"))
        result, _ = _sync_one(client, {**EXISTING, "training_load_acute": 222})
        self.assertEqual(222, result.rows[DAY]["training_load_acute"])


# 저장소 이력에 남아 있던 metabolicAge 원시값(2026-04-24 커밋 5da79bcbf2가 비우기 전의 27칸은 이 네 값뿐이다).
# 모두 31,556,926,000ms(365.2422일)의 정확한 배수다.
METABOLIC_RAW = {1_325_390_892_000: 42, 1_356_947_818_000: 43, 1_388_504_744_000: 44, 1_420_061_670_000: 45}


class MetabolicAgeTests(unittest.TestCase):
    """재검토 SY2: 대사 나이는 나이의 ms 길이로 온다(생일의 epoch ms가 아니다). 측정일과 무관하다."""

    def test_real_history_values_become_42_to_45(self) -> None:
        for raw, age in METABOLIC_RAW.items():
            with self.subTest(raw=raw):
                self.assertEqual(age, sync_garmin._safe_metabolic_age(raw))
                self.assertEqual(age, sync_garmin._safe_metabolic_age(float(raw)))
                self.assertEqual(age, sync_garmin._safe_metabolic_age(str(raw)))

    def test_years_and_implausible_values(self) -> None:
        self.assertEqual(45, sync_garmin._safe_metabolic_age(45.4))
        self.assertIsNone(sync_garmin._safe_metabolic_age(5.0))
        self.assertIsNone(sync_garmin._safe_metabolic_age(None))
        self.assertIsNone(sync_garmin._safe_metabolic_age(9 * sync_garmin.YEAR_MS))  # 10세 미만
        self.assertIsNone(sync_garmin._safe_metabolic_age(121 * sync_garmin.YEAR_MS))
        # 1년의 배수가 아닌 큰 수는 모르는 형식이다. 예전 해석(생일의 epoch ms)이 쓰던 값도 그렇다.
        self.assertIsNone(sync_garmin._safe_metabolic_age(378_518_400_000.0))
        self.assertIsNone(sync_garmin._safe_metabolic_age(42.5 * sync_garmin.YEAR_MS))
        self.assertIsNone(sync_garmin._safe_metabolic_age(1.0e9))

    def test_row_gets_metabolic_age_from_total_average(self) -> None:
        client = FakeGarmin()
        original = client.get_body_composition

        def body(day):
            payload = original(day)
            payload["totalAverage"]["metabolicAge"] = 1_388_504_744_000.0
            return payload

        client.get_body_composition = body
        self.assertEqual(44, _sync_one(client, None)[0].rows[DAY]["metabolic_age"])


class ExerciseSourceTests(unittest.TestCase):
    """P5(D3): 운동 값의 출처를 남기고, 활동이 있는 날은 일일 요약과 섞지 않는다."""

    def test_activity_day(self) -> None:
        result, _ = _sync_one(FakeGarmin(), None)
        row = result.rows[DAY]
        self.assertEqual((1, 30.0, 250.0, "activity"),
                         (row["activity_count"], row["exercise_minutes"], row["exercise_calories"], row["exercise_source"]))

    def test_activity_without_calories_is_not_mixed_with_daily_kcal(self) -> None:
        client = FakeGarmin()
        client.activities = [{"duration": 1200.0}]
        row = _sync_one(client, None)[0].rows[DAY]
        self.assertEqual((20.0, 0.0, "activity"), (row["exercise_minutes"], row["exercise_calories"], row["exercise_source"]))

    def test_no_activity_and_no_intensity_has_no_source(self) -> None:
        client = FakeGarmin(empty=("get_activities_fordate", "get_stats"))
        row = _sync_one(client, None)[0].rows[DAY]
        self.assertEqual((0, 0.0, 0.0, None),
                         (row["activity_count"], row["exercise_minutes"], row["exercise_calories"], row["exercise_source"]))

    def test_source_round_trips_through_csv(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "rows.csv"
            sync_garmin.write_rows(path, {DAY: {**EXISTING, "exercise_source": "intensity"},
                                          "2026-11-23": {**EXISTING, "date": "2026-11-23", "exercise_source": None}})
            text = path.read_text(encoding="utf-8")
            self.assertEqual(sync_garmin.CSV_HEADERS, text.splitlines()[0].split(","))
            rows = sync_garmin.load_existing_rows(path)
            path.write_text(text.replace(",intensity", ",bogus"), encoding="utf-8")
            bogus = sync_garmin.load_existing_rows(path)
        self.assertEqual(("intensity", None), (rows[DAY]["exercise_source"], rows["2026-11-23"]["exercise_source"]))
        self.assertIsNone(bogus[DAY]["exercise_source"])

    def test_old_csv_without_the_column_loads(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "old.csv"
            path.write_text("date,weight_kg,steps\n2026-11-24,84.1,7000\n", encoding="utf-8")
            rows = sync_garmin.load_existing_rows(path)
        self.assertEqual((84.1, 7000, None), (rows[DAY]["weight_kg"], rows[DAY]["steps"], rows[DAY]["exercise_source"]))


class ActivityConfirmationTests(unittest.TestCase):
    """재검토 SY1: 활동이 있던 날의 빈 활동 목록은 기간 조회로 한 번 더 확인한다. 게이트웨이 실패는 실패로 센다."""

    def test_empty_primary_is_confirmed_through_the_range_query(self) -> None:
        client = FakeGarmin()
        client.activities = []
        client.same_day = [{"duration": 2700.0, "calories": 400.0}]
        result, log = _sync_one(client)
        row = result.rows[DAY]
        self.assertEqual((1, 45.0, 400.0, "activity"),
                         (row["activity_count"], row["exercise_minutes"], row["exercise_calories"], row["exercise_source"]))
        self.assertEqual(1, client.calls.count("get_activities_by_date"))
        self.assertEqual("ok", log.status())

    def test_both_paths_empty_means_no_activity(self) -> None:
        client = FakeGarmin()
        client.activities = []
        result, _ = _sync_one(client)
        row = result.rows[DAY]
        # 활동이 지워진 경우다. 평소 수집(보호 없음)은 따라 지우고 일일 요약 값으로 채운다.
        self.assertEqual((0, 25.0, 310.0, "intensity"),
                         (row["activity_count"], row["exercise_minutes"], row["exercise_calories"], row["exercise_source"]))
        self.assertIn("get_activities_by_date", client.calls)

    def test_unconfirmed_empty_primary_keeps_existing_activity(self) -> None:
        client = FakeGarmin(fail=("get_activities_by_date",))
        client.activities = []
        result, log = _sync_one(client)
        row = result.rows[DAY]
        self.assertEqual((1, 45.0, 400.0, "activity"),
                         (row["activity_count"], row["exercise_minutes"], row["exercise_calories"], row["exercise_source"]))
        self.assertLessEqual(sync_garmin.ACTIVITY_FIELDS, result.fetched[DAY].failed_fields)
        self.assertEqual("partial", log.status())

    def test_day_without_previous_activity_skips_the_extra_call(self) -> None:
        client = FakeGarmin()
        client.activities = []
        _sync_one(client, {**EXISTING, "activity_count": 0})
        self.assertNotIn("get_activities_by_date", client.calls)
        client = FakeGarmin()
        client.activities = []
        _sync_one(client, None)
        self.assertNotIn("get_activities_by_date", client.calls)

    def test_unsuccessful_gateway_counts_as_a_failed_call(self) -> None:
        for gateway, error in (({"successful": False, "statusCode": 500}, "GatewayUnsuccessful status=500"),
                               ({"successful": False}, "GatewayUnsuccessful"),
                               ({"statusCode": 404}, "GatewayUnsuccessful status=404")):
            with self.subTest(gateway=gateway):
                client = FakeGarmin(fail=("get_activities_by_date",))
                client.activities = []
                client.gateway = gateway
                result, log = _sync_one(client, {**EXISTING, "activity_count": 0, "exercise_minutes": 12.0})
                self.assertEqual({"get_activities_fordate": {error: 1}, "get_activities_by_date": {"FakeApiError status=500": 1}},
                                 log.errors)
                self.assertEqual({"ok": 0, "empty": 0, "failed": 1}, log.endpoints["get_activities_fordate"])
                self.assertEqual(12.0, result.rows[DAY]["exercise_minutes"])  # 실패한 필드는 기존 값 유지

    def test_unsuccessful_gateway_falls_back_to_the_range_query(self) -> None:
        client = FakeGarmin()
        client.activities = []
        client.gateway = {"successful": False, "statusCode": 503}
        client.same_day = [{"duration": 600.0, "calories": 80.0}]
        result, _ = _sync_one(client, None)
        self.assertEqual((1, 10.0, 80.0), (result.rows[DAY]["activity_count"], result.rows[DAY]["exercise_minutes"],
                                           result.rows[DAY]["exercise_calories"]))

    def test_successful_gateway_fields_are_accepted(self) -> None:
        client = FakeGarmin()
        client.gateway = {"successful": True, "statusCode": 200, "errorMessage": None}
        result, log = _sync_one(client, None)
        self.assertEqual(1, result.rows[DAY]["activity_count"])
        self.assertEqual({}, log.errors)


class ProtectExistingTests(unittest.TestCase):
    """긴 backfill용: 값이 있던 칸을 비우거나 0으로 만들지 않고, 횟수를 낮추지 않는다."""

    def _protected_sync(self, client: FakeGarmin, existing: dict):
        log = sync_garmin.CallLog()
        return sync_garmin.sync_days(client, [DAY], {DAY: dict(existing)}, log, protect=True)

    def test_activity_day_is_not_zeroed_when_both_paths_come_back_empty(self) -> None:
        # 재검토 SY1의 재현: 활동 목록이 "성공했지만 빈 목록"으로 오면 활동 수가 1 → 0이 되고 운동 값이 일일 요약으로 바뀌었다.
        client = FakeGarmin()
        client.activities = []
        existing = {**EXISTING, "exercise_source": None}
        result = self._protected_sync(client, existing)
        row = result.rows[DAY]
        self.assertEqual((1, 45.0, 400.0, None),
                         (row["activity_count"], row["exercise_minutes"], row["exercise_calories"], row["exercise_source"]))
        self.assertEqual({(DAY, name) for name in sync_garmin.ACTIVITY_FIELDS}, result.protected)
        _, merge = sync_garmin.merge_stats(result, {DAY: existing})
        self.assertEqual((1, 0, 0), tuple(merge["activity_count"][b] for b in ("protected", "zeroed", "changed")))
        self.assertEqual(1, merge["exercise_minutes"]["protected"])

    def test_activity_count_is_not_lowered(self) -> None:
        client = FakeGarmin()  # 활동 1건
        result = self._protected_sync(client, {**EXISTING, "activity_count": 2, "exercise_minutes": 90.0})
        row = result.rows[DAY]
        self.assertEqual((2, 90.0, 400.0, "activity"),
                         (row["activity_count"], row["exercise_minutes"], row["exercise_calories"], row["exercise_source"]))

    def test_more_activities_than_before_are_taken(self) -> None:
        client = FakeGarmin()
        client.activities = [{"duration": 1800.0, "calories": 250.0}, {"duration": 600.0, "calories": 50.0}]
        result = self._protected_sync(client, EXISTING)
        row = result.rows[DAY]
        self.assertEqual((2, 40.0, 300.0), (row["activity_count"], row["exercise_minutes"], row["exercise_calories"]))
        self.assertEqual(set(), result.protected)

    def test_empty_body_response_keeps_weight_and_measure_count_together(self) -> None:
        # 재검토 SY1: 체성분 응답이 비어 오면 weight_kg는 남고 weight_measure_count만 1 → 0이 됐다(행이 모순).
        result = self._protected_sync(FakeGarmin(empty=("get_body_composition",)), EXISTING)
        row = result.rows[DAY]
        self.assertEqual((84.1, 1, 20.0, 29.3),
                         (row["weight_kg"], row["weight_measure_count"], row["visceral_fat"], row["body_fat_percent"]))

    def test_positive_values_are_not_replaced_by_zero(self) -> None:
        client = FakeGarmin()
        client.activities = []
        original = client.get_stats
        client.get_stats = lambda day: {**original(day), "totalSteps": 0, "moderateIntensityMinutes": 0,
                                        "vigorousIntensityMinutes": 0, "activeKilocalories": 0}
        existing = {**EXISTING, "activity_count": 0, "exercise_minutes": 30.0, "exercise_calories": 280.0,
                    "exercise_source": "intensity"}
        result = self._protected_sync(client, existing)
        row = result.rows[DAY]
        self.assertEqual((7000, 30.0, 280.0, "intensity"),
                         (row["steps"], row["exercise_minutes"], row["exercise_calories"], row["exercise_source"]))

    def test_changed_nonzero_values_still_update(self) -> None:
        result = self._protected_sync(FakeGarmin(), {**EXISTING, "activity_count": 1})
        row = result.rows[DAY]
        # 값이 있는 새 응답은 그대로 받는다: 체중 84.1 → 83.9, 걸음 7000 → 8123, 운동 45분 → 30분.
        self.assertEqual((83.9, 8123, 30.0, 250.0), (row["weight_kg"], row["steps"], row["exercise_minutes"], row["exercise_calories"]))

    def test_existing_zero_is_kept_when_the_new_value_is_missing(self) -> None:
        client = FakeGarmin()
        original = client.get_stats
        client.get_stats = lambda day: {k: v for k, v in original(day).items() if k != "totalSteps"}
        result = self._protected_sync(client, {**EXISTING, "steps": 0})
        self.assertEqual(0, result.rows[DAY]["steps"])

    def test_protect_keeps_values_and_counts_them(self) -> None:
        client = FakeGarmin(empty=("get_sleep_data",))
        log = sync_garmin.CallLog()
        result = sync_garmin.sync_days(client, [DAY], {DAY: dict(EXISTING)}, log, protect=True)
        self.assertEqual((6.5, 75), (result.rows[DAY]["sleep_hours"], result.rows[DAY]["sleep_score"]))
        self.assertEqual({(DAY, "sleep_hours"), (DAY, "sleep_score")}, result.protected)
        _, merge = sync_garmin.merge_stats(result, {DAY: dict(EXISTING)})
        self.assertEqual(1, merge["sleep_hours"]["protected"])
        self.assertEqual(0, merge["sleep_hours"]["cleared"])

    def test_without_protect_empty_values_clear(self) -> None:
        result, _ = _sync_one(FakeGarmin(empty=("get_sleep_data",)))
        self.assertIsNone(result.rows[DAY]["sleep_hours"])
        _, merge = sync_garmin.merge_stats(result, {DAY: dict(EXISTING)})
        self.assertEqual(1, merge["sleep_hours"]["cleared"])


class ProbeKindsTests(unittest.TestCase):
    """P5 probe: 값 대신 값의 종류만 남긴다."""

    def test_metabolic_age_units(self) -> None:
        self.assertEqual(["null", "years", "year_span_ms", "large", "large", "other"],
                         [sync_garmin._number_kind(v) for v in (None, 45.0, 1_388_504_744_000.0, 1.0e12, 1.0e9, 5.0)])
        body = {"dateWeightList": [{"calendarDate": DAY, "metabolicAge": 1_388_504_744_000.0},
                                   {"calendarDate": DAY, "metabolicAge": 378_518_400_000.0}],
                "totalAverage": {"metabolicAge": 1_388_504_744_000.0}}
        kinds = sync_garmin.probe_value_kinds(body, None, [], None)
        self.assertEqual({"items": ["large", "year_span_ms"], "totalAverage": "year_span_ms"}, kinds["metabolicAge"])
        self.assertNotIn("1388504744000", json.dumps(kinds))

    def test_sleep_kinds_without_values(self) -> None:
        # 2026-11-24 02:30을 현지 벽시계로 담은 값(UTC처럼 해석).
        start = 1795919400000
        sleep = {"dailySleepDTO": {"sleepTimeSeconds": 14700, "deepSleepSeconds": 3000, "lightSleepSeconds": 9000,
                                   "remSleepSeconds": 2700, "napTimeSeconds": None, "sleepStartTimestampLocal": start,
                                   "sleepWindowConfirmationType": "ENHANCED_CONFIRMED_FINAL"}}
        kinds = sync_garmin.probe_value_kinds({}, sleep, [{"acuteLoad": 1}], _status_payload(_device(DAY, 1)))
        self.assertEqual({"present": ["sleepTimeSeconds", "deepSleepSeconds", "lightSleepSeconds", "remSleepSeconds",
                                      "sleepStartTimestampLocal"],
                          "startBucket": "night", "confirmation": "ENHANCED_CONFIRMED_FINAL", "stagesOverTotal": 1.0},
                         kinds["sleep"])
        self.assertEqual((1, 1), (kinds["readinessEntries"], kinds["trainingStatusDevices"]))
        self.assertNotIn("14700", json.dumps(kinds))


class DeclaredMethodsTests(unittest.TestCase):
    def test_every_called_method_is_declared_for_the_library_check(self) -> None:
        client = FakeGarmin(fail=("get_activities_fordate", "get_training_readiness"))
        _sync_one(client)
        self.assertIn("get_training_status", client.calls)
        self.assertIn("get_activities_by_date", client.calls)
        self.assertLessEqual(set(client.calls), set(sync_garmin.GARMIN_METHODS))


class StructureTests(unittest.TestCase):
    def test_structure_drops_values_and_masks_ids(self) -> None:
        shape = sync_garmin.describe_structure({
            "displayName": SECRET, "3390012345": {"x": 1}, "2026-11-24": 2.5, "values": [[1, 2.0], [3, None]], "nested": None,
        })
        text = json.dumps(shape)
        self.assertNotIn(SECRET, text)
        self.assertNotIn("3390012345", text)
        self.assertNotIn("2026-11-24", text)
        self.assertEqual("str", shape["displayName"])
        self.assertEqual({"<oneof>": [{"x": "int"}, "float"]}, shape["<id>"])
        self.assertEqual({"<list>": 2, "<item>": {"<list>": 2, "<item>": "float|int|null"}}, shape["values"])

    def test_nullable_object_is_marked(self) -> None:
        merged = sync_garmin._merge_shapes(sync_garmin.describe_structure({"a": 1}), "null")
        self.assertEqual({"a": "int", "<null>": True}, merged)


class CalendarProbeTests(unittest.TestCase):
    def test_probe_counts_notes_without_values(self) -> None:
        note = {"itemType": "note", "id": 9876543, "title": SECRET, "date": "2026-12-02"}
        workout = {"itemType": "workout", "id": 1, "title": "run", "date": "2026-12-01"}

        class Client:
            calls: list[str] = []

            def get_calendar_week(self, cdate):
                self.calls.append("week " + cdate)
                return {"calendarItems": [note, workout]} if cdate == DAY else {"calendarItems": []}

            def get_calendar_year(self, year):
                self.calls.append("year")
                return {"monthlyItems": []}

            def connectapi(self, path):
                self.calls.append(path)
                if path.endswith("/note/9876543"):
                    return {"id": 9876543, "noteName": SECRET, "content": SECRET + " extra", "date": "2026-12-02"}
                return {"calendarItems": [note]}

        client = Client()
        report = sync_garmin.probe_calendar(client, DAY)
        text = json.dumps(report, ensure_ascii=False)
        for value in (SECRET, "9876543", "2026-12-02", "run"):
            self.assertNotIn(value, text)
        self.assertEqual({"note": 2, "workout": 1}, report["itemTypes"])  # 주와 달에 같은 메모가 두 번 잡힌다
        self.assertEqual((2, 1), (report["notes"], report["noteIds"]))
        self.assertEqual({"status": "ok", "contentLength": len(SECRET) + 6}, {k: report["note"][k] for k in ("status", "contentLength")})
        self.assertIn("/calendar-service/year/2026/month/10", client.calls)  # 11월, 0부터 센다
        self.assertEqual({"week": "ok", "previous_week": "ok", "year": "ok", "month": "ok"}, report["statuses"])

    def test_probe_survives_failing_calls(self) -> None:
        class Client:
            def get_calendar_week(self, cdate):
                raise FakeApiError(404)

        report = sync_garmin.probe_calendar(Client(), DAY)
        self.assertEqual("failed", report["statuses"]["week"])
        self.assertEqual((0, None), (report["notes"], report["noteStructure"]))
        self.assertNotIn("note", report)


class MainTests(unittest.TestCase):
    """main()의 종료 코드, 주석, sync 블록, 파일 쓰기."""

    def setUp(self) -> None:
        self.tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.config = self.tmp / "config.json"
        self.config.write_text(json.dumps({"targetWeightKg": 78}), encoding="utf-8")
        self.csv = self.tmp / "daily.csv"
        self.summary = self.tmp / "summary.json"
        rows = {}
        for offset in range(20):
            day = (sync_garmin.date(2026, 11, 24) - sync_garmin.timedelta(days=19 - offset)).isoformat()
            rows[day] = {**EXISTING, "date": day, "weight_kg": round(84.5 - offset * 0.02, 2)}
        sync_garmin.write_rows(self.csv, rows)
        self.previous_sync = {"status": "ok", "lastAttemptAt": "2026-11-23T00:00:00Z", "lastSuccessAt": "2026-11-23T00:00:00Z"}
        self.summary.write_text(json.dumps({"generatedAt": "x", "sync": self.previous_sync}), encoding="utf-8")

    def run_main(self, client: FakeGarmin | None, *extra: str) -> tuple[int, str]:
        argv = ["--config", str(self.config), "--output-csv", str(self.csv), "--output-summary", str(self.summary),
                "--previous-summary", str(self.summary), "--date", DAY, "--backfill-days", "3", "--log-level", "ERROR", *extra]
        stdout = io.StringIO()
        # 오늘(KST)을 DAY로 고정한다. 창이 오늘까지 닿는 평소의 수집이다.
        with mock.patch.object(sync_garmin, "build_client", return_value=(client, "password")), \
                mock.patch.object(sync_garmin, "today_kst", return_value=sync_garmin.date.fromisoformat(DAY)), \
                contextlib.redirect_stdout(stdout):
            code = sync_garmin.main(argv)
        return code, stdout.getvalue()

    def run_args(self, *args: str, client: FakeGarmin | None = None, today: str = "2026-11-25") -> tuple[int, str, mock.Mock]:
        """--date를 고정하지 않고 main을 돌린다. 오늘(KST)은 today로 고정한다."""
        argv = ["--config", str(self.config), "--output-csv", str(self.csv), "--output-summary", str(self.summary),
                "--previous-summary", str(self.summary), "--log-level", "ERROR", *args]
        stdout = io.StringIO()
        with mock.patch.object(sync_garmin, "build_client", return_value=(client or FakeGarmin(), "password")) as build, \
                mock.patch.object(sync_garmin, "today_kst", return_value=sync_garmin.date.fromisoformat(today)), \
                contextlib.redirect_stdout(stdout):
            code = sync_garmin.main(argv)
        return code, stdout.getvalue(), build

    def csv_days(self) -> list[str]:
        with self.csv.open(encoding="utf-8", newline="") as handle:
            return [row["date"] for row in csv.DictReader(handle)]

    def test_all_failures_exit_nonzero_and_keep_last_success(self) -> None:
        csv_before = self.csv.read_bytes()
        code, out = self.run_main(FakeGarmin(fail="*"))
        self.assertEqual(1, code)
        self.assertIn("::error::garmin stopped early reason=consecutive_failures; data left unchanged\n", out)
        self.assertNotIn("garmin merge", out)
        self.assertNotIn(SECRET, out)
        self.assertEqual(csv_before, self.csv.read_bytes())
        sync = json.loads(self.summary.read_text(encoding="utf-8"))["sync"]
        self.assertEqual("failed", sync["status"])
        self.assertEqual("2026-11-23T00:00:00Z", sync["lastSuccessAt"])
        self.assertEqual({"ok": 0, "empty": 0, "failed": sync_garmin.MAX_CONSECUTIVE_FAILURES}, sync["calls"])

    def test_every_call_failing_below_the_limit_is_still_a_failed_run(self) -> None:
        csv_before = self.csv.read_bytes()
        with mock.patch.object(sync_garmin, "MAX_CONSECUTIVE_FAILURES", 99):
            code, out = self.run_main(FakeGarmin(fail="*"))
        self.assertEqual(1, code)
        self.assertIn("::error::garmin every call failed; data left unchanged\n", out)
        self.assertEqual(csv_before, self.csv.read_bytes())

    def test_rate_limit_after_a_good_day_writes_nothing(self) -> None:
        # 재검토 SY8: 첫날은 받았지만 둘째 날에 429가 왔다. 받다 만 결과를 쓰지 않고 실패로 끝낸다.
        csv_before = self.csv.read_bytes()
        client = FakeGarmin(fail_days=("2026-11-23",), status=429)
        code, out = self.run_main(client)
        self.assertEqual(1, code)
        self.assertIn("::notice::garmin auth=password status=failed ok=5 empty=2 failed=1\n", out)
        self.assertIn("::error::garmin stopped early reason=rate_limited; data left unchanged\n", out)
        self.assertEqual(csv_before, self.csv.read_bytes())
        self.assertEqual(8, len(client.calls))
        sync = json.loads(self.summary.read_text(encoding="utf-8"))["sync"]
        self.assertEqual(("failed", "2026-11-23T00:00:00Z"), (sync["status"], sync["lastSuccessAt"]))

    def test_dry_run_reports_the_stop_reason(self) -> None:
        report_path = self.tmp / "probe.json"
        code, _ = self.run_main(FakeGarmin(fail="*", status=429), "--dry-run", "--stats-output", str(report_path))
        report = json.loads(report_path.read_text(encoding="utf-8"))
        self.assertEqual((1, "failed", "rate_limited"), (code, report["status"], report["stopReason"]))
        self.assertEqual({"ok": 0, "empty": 0, "failed": 1}, report["calls"])

    def test_unavailable_garmin_exits_without_password_login_or_writes(self) -> None:
        csv_before = self.csv.read_bytes()
        summary_before = self.summary.read_bytes()
        stdout = io.StringIO()
        argv = ["--config", str(self.config), "--output-csv", str(self.csv), "--output-summary", str(self.summary),
                "--previous-summary", str(self.summary), "--date", DAY, "--log-level", "ERROR"]
        unavailable = sync_garmin.TokenLoginUnavailable("FakeApiError status=429")
        with mock.patch.object(sync_garmin, "build_client", side_effect=unavailable), contextlib.redirect_stdout(stdout):
            code = sync_garmin.main(argv)
        self.assertEqual(1, code)
        self.assertEqual("::error::garmin unavailable error=FakeApiError status=429; data left unchanged\n", stdout.getvalue())
        self.assertEqual((csv_before, summary_before), (self.csv.read_bytes(), self.summary.read_bytes()))

    def test_partial_failure_warns_and_records_sync_block(self) -> None:
        code, out = self.run_main(FakeGarmin(fail=("get_body_composition",)))
        self.assertEqual(0, code)
        self.assertIn("::warning::garmin endpoint=get_body_composition failed=3", out)
        self.assertIn("::notice::garmin auth=password status=partial", out)
        summary = json.loads(self.summary.read_text(encoding="utf-8"))
        sync = summary["sync"]
        self.assertEqual("partial", sync["status"])
        self.assertEqual(summary["generatedAt"], sync["lastSuccessAt"])
        self.assertEqual(summary["generatedAt"], sync["lastAttemptAt"])
        self.assertEqual(["get_body_composition"], sync["failedEndpoints"])
        self.assertEqual({"ok": 0, "empty": 0, "failed": 3}, sync["endpoints"]["get_body_composition"])
        self.assertEqual((3, DAY), (sync["days"], sync["endDate"]))
        with self.csv.open(encoding="utf-8", newline="") as handle:
            last = list(csv.DictReader(handle))[-1]
        self.assertEqual(("84.12", "8123"), (last["weight_kg"], last["steps"]))

    def test_login_failure_exits_without_writing(self) -> None:
        summary_before = self.summary.read_text(encoding="utf-8")
        stdout = io.StringIO()
        argv = ["--config", str(self.config), "--output-csv", str(self.csv), "--output-summary", str(self.summary),
                "--previous-summary", str(self.summary), "--log-level", "ERROR"]
        # 오늘을 고정한다: 실제 날짜가 CSV 끝(DAY)에서 멀어지면 창 넓힘 notice가 먼저 찍혔다(2026-12-03 실패).
        with mock.patch.object(sync_garmin, "build_client", side_effect=FakeApiError(429)), \
                mock.patch.object(sync_garmin, "today_kst", return_value=sync_garmin.date.fromisoformat(DAY)), \
                contextlib.redirect_stdout(stdout):
            code = sync_garmin.main(argv)
        self.assertEqual(1, code)
        self.assertEqual("::error::garmin login failed error=FakeApiError status=429\n", stdout.getvalue())
        self.assertEqual(summary_before, self.summary.read_text(encoding="utf-8"))

    def test_skip_garmin_carries_previous_sync(self) -> None:
        code, _ = self.run_main(None, "--skip-garmin")
        self.assertEqual(0, code)
        self.assertEqual(self.previous_sync, json.loads(self.summary.read_text(encoding="utf-8"))["sync"])

    def test_skip_garmin_without_history_fails_and_writes_nothing(self) -> None:
        self.csv.unlink()
        before = {path.name: path.read_bytes() for path in self.tmp.iterdir()}
        key = {"VAULT_ME_KEY": base64.b64encode(bytes(range(32))).decode("ascii")}
        for env in ({}, key):
            with self.subTest(sealed=bool(env)), mock.patch.dict(sync_garmin.os.environ, env):
                code, out = self.run_main(None, "--skip-garmin")
                self.assertEqual(1, code)
                self.assertEqual("::error::garmin history file not found; nothing written\n", out)
                self.assertEqual(before, {path.name: path.read_bytes() for path in self.tmp.iterdir()})

    def test_first_collection_without_history_still_creates_it(self) -> None:
        self.csv.unlink()
        code, _ = self.run_main(FakeGarmin())
        self.assertEqual(0, code)
        self.assertEqual(["2026-11-22", "2026-11-23", DAY], self.csv_days())

    def test_skip_garmin_does_not_reseal_the_history(self) -> None:
        self.seal_config_and_csv()
        sealed = self.csv.with_suffix(".enc.json")
        before = sealed.read_bytes()
        with mock.patch.dict(sync_garmin.os.environ, {"VAULT_ME_KEY": base64.b64encode(bytes(range(32))).decode("ascii")}):
            code, out = self.run_main(None, "--skip-garmin")
        self.assertEqual(0, code, out)
        self.assertEqual(before, sealed.read_bytes())
        self.assertTrue(sync_garmin._vault.is_v2_envelope(json.loads(self.summary.read_text(encoding="utf-8"))))

    def test_only_a_requested_long_run_rebuilds_an_unreadable_private_log(self) -> None:
        """공백 때문에 저절로 넓어진 창은 보호 병합만 켠다. 풀지 못하는 메모 파일은 backfill을 시켰을 때만 새로 만든다."""
        self.seal_config_and_csv()
        history = self.csv.with_suffix(".enc.json").read_bytes()
        path = self.tmp / "private.enc.json"
        new_key, vault = bytes(range(32)), sync_garmin._vault
        name = "garmin-weight/data/private.enc.json"
        old = json.dumps(vault.encrypt_envelope(bytes(range(1, 33)), scope="me", kid=1, name=name,
                                                payload={"v": 1, "notes": []}))

        class Calendar(FakeGarmin):
            def connectapi(self, path):
                if "/note/" in path:
                    return {"noteName": "title", "content": "text"}
                return {"calendarItems": [{"itemType": "note", "id": 5, "date": "2026-11-20", "title": "title"}]}

        # (인자, 오늘, 새로 만드는가). 이력은 2026-11-24에서 끝난다.
        cases = (
            ((), "2026-11-25", False),
            ((), "2026-11-30", False),  # 창이 7일로 넓어진다
            (("--protect-existing",), "2026-11-25", False),
            (("--backfill-days", "4"), "2026-11-25", True),
            (("--backfill-days", "30"), "2026-11-30", True),  # 키를 바꾼 뒤 메모를 다시 쌓는 길
            (("--backfill-days", "4"), "2026-11-30", True),  # 시킨 실행이 공백 때문에 더 넓어진 경우
        )
        env = {"VAULT_ME_KEY": base64.b64encode(new_key).decode("ascii")}
        for args, today, rebuilt in cases:
            with self.subTest(args=args, today=today), mock.patch.dict(sync_garmin.os.environ, env):
                self.csv.with_suffix(".enc.json").write_bytes(history)
                path.write_text(old, encoding="utf-8")
                code, out, _ = self.run_args(*args, "--private-log", str(path), client=Calendar(), today=today)
                self.assertEqual(0, code, out)
                if args or today == "2026-11-30":
                    self.assertIn("garmin protect=on", out)
                if rebuilt:
                    self.assertIn("::notice::garmin private log updated\n", out)
                    notes = vault.decrypt_envelope(new_key, json.loads(path.read_text(encoding="utf-8")), name=name)["notes"]
                    self.assertEqual([5], [note["id"] for note in notes])
                else:
                    self.assertIn("::warning::garmin private log unreadable\n", out)
                    self.assertEqual(old, path.read_text(encoding="utf-8"))

    def test_widened_window_still_creates_a_missing_private_log(self) -> None:
        class Calendar(FakeGarmin):
            def connectapi(self, path):
                return {"noteName": "t", "content": "c"} if "/note/" in path else \
                    {"calendarItems": [{"itemType": "note", "id": 5, "date": "2026-11-20", "title": "t"}]}

        self.seal_config_and_csv()
        path = self.tmp / "private.enc.json"
        with mock.patch.dict(sync_garmin.os.environ, {"VAULT_ME_KEY": base64.b64encode(bytes(range(32))).decode("ascii")}):
            code, out, _ = self.run_args("--private-log", str(path), client=Calendar(), today="2026-11-30")
        self.assertEqual(0, code, out)
        self.assertIn("::notice::garmin private log updated\n", out)
        self.assertTrue(path.is_file())

    def seal_config_and_csv(self) -> None:
        """설정과 이력을 일회용 키로 봉인하고 평문 CSV를 지운다(운영 저장소의 모양)."""
        vault = sync_garmin._vault
        key = bytes(range(32))
        self.config.write_text(json.dumps(vault.encrypt_envelope(
            key, scope="me", kid=1, name="garmin-weight/config.json", payload={"targetWeightKg": 78})), encoding="utf-8")
        sync_garmin.write_rows_encrypted(self.csv.with_suffix(".enc.json"),
                                         sync_garmin.load_existing_rows(self.csv), (key, 1))
        self.csv.unlink()

    def test_dry_run_without_the_vault_key_probes_with_defaults(self) -> None:
        """probe는 me 범위 키 없이 돈다: 봉인된 설정·이력은 풀지 않고 기본값과 빈 이력으로 받아 본다."""
        self.seal_config_and_csv()
        sealed = {path: path.read_bytes() for path in (self.config, self.csv.with_suffix(".enc.json"), self.summary)}
        report_path = self.tmp / "probe.json"
        env = {name: value for name, value in sync_garmin.os.environ.items() if not name.startswith("VAULT_ME_")}
        with mock.patch.dict(sync_garmin.os.environ, env, clear=True):
            code, out = self.run_main(FakeGarmin(), "--dry-run", "--stats-output", str(report_path))
        self.assertEqual(0, code, out)
        self.assertIn("::notice::garmin config sealed; dry-run uses default settings", out)
        self.assertIn("::notice::garmin daily metrics sealed; dry-run compares against an empty history", out)
        self.assertEqual({"value": 3, "none": 0, "failed": 0}, json.loads(report_path.read_text(encoding="utf-8"))["fields"]["weight_kg"])
        self.assertEqual(sealed, {path: path.read_bytes() for path in sealed})
        self.assertFalse(self.csv.exists())

    def test_sync_without_the_vault_key_still_refuses_sealed_config(self) -> None:
        """기본값으로 넘어가는 것은 dry-run뿐이다. 실제 수집은 키 없이 봉인된 설정을 만나면 아무것도 쓰지 않는다."""
        self.seal_config_and_csv()
        env = {name: value for name, value in sync_garmin.os.environ.items() if not name.startswith("VAULT_ME_")}
        with mock.patch.dict(sync_garmin.os.environ, env, clear=True):
            code, out = self.run_main(FakeGarmin())
        self.assertEqual(1, code)
        self.assertIn("garmin config unreadable (VaultEnvelopeError)", out)

    def test_refuses_keyfile_or_unrecognized_config_payload(self) -> None:
        """잘못 봉인된 범위 키 파일이나 관련 없는 JSON을 설정으로 읽으면 요약을 덮어쓰지 않고 실패한다."""
        summary_before = self.summary.read_text(encoding="utf-8")
        keyfile_payload = {
            "_note": "scope keys",
            "v": 1,
            "scopes": {"me": {"kid": 1, "key": SECRET}, "family": {"kid": 1, "key": "other"}},
        }
        cases = ((keyfile_payload, "config payload looks like a vault key file"),
                 ({"unrelated": True}, "config has no recognized garmin-weight keys"))
        for bad, message in cases:
            with self.subTest(keys=sorted(bad)):
                self.config.write_text(json.dumps(bad), encoding="utf-8")
                code, out = self.run_main(None, "--skip-garmin")
                self.assertEqual(1, code)
                self.assertEqual(f"::error::garmin config unreadable ({message}); nothing written\n", out)
                self.assertNotIn(SECRET, out)
                self.assertEqual(summary_before, self.summary.read_text(encoding="utf-8"))
        self.assertEqual({}, sync_garmin.validate_config({}))

    def test_malformed_config_values_name_the_key_but_not_the_value(self) -> None:
        summary_before = self.summary.read_text(encoding="utf-8")
        number, whole, day, table = "must be a number", "must be a whole number of days above 0", \
            "must be a YYYY-MM-DD date", "must be an object"
        cases = [({name: bad}, f"{name} {number}")
                 for name in ("startWeightKg", "checkpointWeightKg", "targetWeightKg", "extendedTargetWeightKg", "heightCm",
                              "dampingGamma", "kcalToKgFactor", "etaToleranceKg")
                 for bad in (SECRET, True, [1], {"a": 1})]
        cases += [({"exerciseTrendWindow": bad}, f"exerciseTrendWindow {whole}") for bad in (SECRET, "28.5", 28.5, -7, True, [28])]
        cases += [({"doseChangeDate": bad}, f"doseChangeDate {day}") for bad in (SECRET, 20311301, "2031-02-31", ["2031-02-01"])]
        cases += [({name: bad}, f"{name} {table}")
                  for name in ("features", "scenarioExercisePctDelta", "excludedBodyComposition") for bad in (SECRET, 0.3, ["x"])]
        cases += [
            ({"scenarioExercisePctDelta": {"optimistic": SECRET}}, f"scenarioExercisePctDelta.optimistic {number}"),
            ({"features": {"ratioDampingForecast": "false"}}, "features.ratioDampingForecast must be true or false"),
        ]
        for bad, message in cases:
            with self.subTest(message=message, bad=str(bad)[:60]):
                self.config.write_text(json.dumps({"targetWeightKg": 78, **bad}), encoding="utf-8")
                code, out = self.run_main(None, "--skip-garmin")
                self.assertEqual((1, f"::error::garmin config unreadable ({message}); nothing written\n"), (code, out))
                self.assertEqual(summary_before, self.summary.read_text(encoding="utf-8"))

    def test_config_forms_that_worked_before_are_still_accepted(self) -> None:
        """멀쩡히 돌던 설정을 새 검사가 막지 않는다: 빈 값, 숫자 문자열, 모르는 키, 틀린 제외 날짜."""
        for config in (
            {"targetWeightKg": 78, "checkpointWeightKg": None, "startWeightKg": "", "heightCm": "170.5"},
            {"targetWeightKg": 78, "exerciseTrendWindow": "28", "doseChangeDate": "", "etaToleranceKg": 0},
            {"targetWeightKg": 78, "exerciseTrendWindow": 0, "features": None, "scenarioExercisePctDelta": None},
            {"targetWeightKg": 78, "exerciseTrendWindow": 28.0, "doseChangeDate": " 2031-02-01 ", "displayName": 5},
            {"targetWeightKg": 78, "features": {"trainingEndpoints": False, "ratioDampingForecast": 1, "later": "x"},
             "scenarioExercisePctDelta": {"optimistic": 0.2, "conservative": None}, "unknown": [1],
             "excludedBodyComposition": {"2031-01-02": "다른 체중계", "not-a-date": None}},
        ):
            with self.subTest(config=config):
                self.assertIs(config, sync_garmin.validate_config(config))
                self.config.write_text(json.dumps(config), encoding="utf-8")
                self.assertEqual(0, self.run_main(None, "--skip-garmin")[0])

    def test_dry_run_writes_nothing_and_reports_counts_and_shapes(self) -> None:
        csv_before = self.csv.read_text(encoding="utf-8")
        summary_before = self.summary.read_text(encoding="utf-8")
        report_path = self.tmp / "probe.json"
        code, out = self.run_main(FakeGarmin(fail=("get_activities_fordate",)), "--dry-run", "--stats-output", str(report_path))
        self.assertEqual(0, code)
        self.assertEqual(csv_before, self.csv.read_text(encoding="utf-8"))
        self.assertEqual(summary_before, self.summary.read_text(encoding="utf-8"))
        text = report_path.read_text(encoding="utf-8")
        self.assertNotIn(SECRET, text + out)
        self.assertNotIn("83900", text)
        report = json.loads(text)
        self.assertEqual("partial", report["status"])
        self.assertEqual({"ok": 0, "empty": 0, "failed": 3}, report["endpoints"]["get_activities_fordate"])
        self.assertEqual({"ok": 0, "empty": 3, "failed": 0}, report["endpoints"]["get_activities_by_date"])
        self.assertEqual({"FakeApiError status=500": 3}, report["errors"]["get_activities_fordate"])
        self.assertEqual({"value": 3, "none": 0, "failed": 0}, report["fields"]["weight_kg"])
        self.assertEqual({"value": 0, "none": 3, "failed": 0}, report["fields"]["training_load_acute"])
        self.assertEqual(3, report["mergeVsCsv"]["fields"]["steps"]["changed"])
        self.assertIn("<id>", report["structures"]["get_body_composition"]["devices"])
        self.assertEqual("int", report["structures"]["get_stats"]["totalSteps"])
        self.assertNotIn("get_activities_fordate", report["structures"])
        self.assertNotIn("activityHistory", report)

    def test_dry_run_counts_activity_history_by_month_without_values(self) -> None:
        client = FakeGarmin()
        client.history = [
            {"activityId": 123456789, "activityName": SECRET, "startTimeLocal": "2026-05-03 07:10:00", "duration": 1800.0},
            {"activityId": 123456790, "activityName": SECRET, "startTimeLocal": "2026-05-14 07:10:00", "duration": 2400.0},
            {"activityId": 123456791, "activityName": SECRET, "startTimeLocal": "2026-11-20 18:00:00", "duration": 900.0},
            {"activityId": 123456792},
        ]
        report_path = self.tmp / "probe.json"
        code, out = self.run_main(client, "--dry-run", "--stats-output", str(report_path), "--probe-activities-since", "2026-03-01")
        self.assertEqual(0, code)
        text = report_path.read_text(encoding="utf-8")
        self.assertNotIn(SECRET, text + out)
        self.assertNotIn("123456789", text)
        history = json.loads(text)["activityHistory"]
        self.assertEqual(("2026-03-01", DAY, "ok", 4), (history["since"], history["until"], history["status"], history["total"]))
        self.assertEqual({"2026-05": 2, "2026-11": 1, "unknown": 1}, history["byMonth"])
        # 구조에는 키와 타입만 남는다(키가 없는 활동이 섞여도 있는 쪽의 타입).
        self.assertEqual({"activityId": "int", "activityName": "str", "startTimeLocal": "str", "duration": "float"},
                         history["structure"]["<item>"])

    def test_run_reports_merge_counts(self) -> None:
        code, out = self.run_main(FakeGarmin(empty=("get_sleep_data",)))
        self.assertEqual(0, code)
        self.assertIn("::notice::garmin merge new_days=0 ", out)
        self.assertIn("::notice::garmin cleared fields=sleep_hours:3,sleep_score:3\n", out)
        self.assertIn("::notice::garmin changed fields=weight_kg:3,", out)
        self.assertNotIn("protect=on", out)

    def test_run_reports_zeroed_fields_separately(self) -> None:
        # 활동이 있던 사흘의 활동 목록이 두 경로 모두 비어 온다. 값 → 0은 cleared가 아니라 zeroed로 드러나야 한다.
        client = FakeGarmin()
        client.activities = []
        code, out = self.run_main(client)
        self.assertEqual(0, code)
        self.assertIn(" zeroed=3 cleared=0 ", out)
        self.assertIn("::notice::garmin zeroed fields=activity_count:3\n", out)

    def test_protect_existing_flag_reaches_merge(self) -> None:
        code, out = self.run_main(FakeGarmin(empty=("get_sleep_data",)), "--protect-existing")
        self.assertEqual(0, code)
        self.assertIn("cleared=0 protected=", out)
        self.assertNotIn("garmin cleared fields=", out)
        self.assertIn("::notice::garmin protected fields=sleep_hours:3,sleep_score:3\n", out)
        self.assertIn(f"::notice::garmin protect=on days=3 start=2026-11-22 end={DAY}\n", out)

    def test_four_days_or_more_turn_protection_on(self) -> None:
        client = FakeGarmin(empty=("get_sleep_data",))
        client.activities = []
        code, out, _ = self.run_args("--date", DAY, "--backfill-days", "4", client=client)
        self.assertEqual(0, code)
        self.assertIn(" zeroed=0 cleared=0 protected=", out)
        self.assertIn(f"::notice::garmin protect=on days=4 start=2026-11-21 end={DAY}\n", out)
        with self.csv.open(encoding="utf-8", newline="") as handle:
            last = list(csv.DictReader(handle))[-1]
        self.assertEqual(("1", "45", "400", "6.5"),
                         (last["activity_count"], last["exercise_minutes"], last["exercise_calories"], last["sleep_hours"]))

    def test_end_date_defaults_to_today_in_kst(self) -> None:
        code, out, _ = self.run_args("--backfill-days", "3")
        self.assertEqual(0, code)
        self.assertIn("::notice::garmin merge new_days=1 ", out)
        self.assertEqual("2026-11-25", self.csv_days()[-1])
        self.assertEqual("2026-11-25", json.loads(self.summary.read_text(encoding="utf-8"))["sync"]["endDate"])

    def test_invalid_inputs_are_rejected_before_login(self) -> None:
        csv_before = self.csv.read_bytes()
        cases = [
            (("--date", "2026-11-26"), "::error::end_date is in the future (today is 2026-11-25 KST)\n"),
            (("--date", "2027-11-25"), "::error::end_date is in the future (today is 2026-11-25 KST)\n"),
            (("--date", "2026-02-31"), "::error::end_date must be a real date in YYYY-MM-DD form\n"),
            (("--date", "20261124"), "::error::end_date must be a real date in YYYY-MM-DD form\n"),
            (("--date", "2026-1-5"), "::error::end_date must be a real date in YYYY-MM-DD form\n"),
            (("--date", "tomorrow"), "::error::end_date must be a real date in YYYY-MM-DD form\n"),
            (("--date", DAY, "--backfill-days", "0"), "::error::backfill_days must be 1-60\n"),
            (("--date", DAY, "--backfill-days", "61"), "::error::backfill_days must be 1-60\n"),
            (("--date", DAY, "--backfill-days", "099"), "::error::backfill_days must be 1-60\n"),
            (("--date", "2026-11-01"), "::error::end_date is before the first CSV day (2026-11-05)\n"),
            (("--dry-run", "--probe-dates", "2026-11-19,2026-02-30"), "::error::--probe-dates must be a real date in YYYY-MM-DD form\n"),
            (("--dry-run", "--probe-dates", " , "), "::error::--probe-dates has no date\n"),
        ]
        for args, message in cases:
            with self.subTest(args=args):
                code, out, build = self.run_args(*args)
                self.assertEqual((2, message), (code, out))
                build.assert_not_called()
                self.assertEqual(csv_before, self.csv.read_bytes())

    def test_non_numeric_backfill_days_is_a_usage_error(self) -> None:
        with self.assertRaises(SystemExit) as raised, contextlib.redirect_stderr(io.StringIO()):
            self.run_args("--backfill-days", "3; echo pwned")
        self.assertEqual(2, raised.exception.code)

    def test_window_is_cut_at_the_first_csv_day(self) -> None:
        # 재검토 SY3: CSV 시작일보다 앞까지 받으면 그 앞의 행이 생겼다. CSV는 2026-11-05에 시작한다.
        code, out, _ = self.run_args("--date", "2026-11-06", "--backfill-days", "5")
        self.assertEqual(0, code)
        self.assertIn("::notice::garmin window cut at the first CSV day start=2026-11-05 days=2\n", out)
        self.assertIn("::notice::garmin merge new_days=0 ", out)
        self.assertIn("::notice::garmin protect=on days=2 start=2026-11-05 end=2026-11-06\n", out)
        days = self.csv_days()
        self.assertEqual(("2026-11-05", 20), (days[0], len(days)))

    def test_past_window_does_not_create_future_rows(self) -> None:
        code, _, _ = self.run_args("--date", "2026-11-10", "--backfill-days", "3")
        self.assertEqual(0, code)
        self.assertEqual((20, DAY), (len(self.csv_days()), self.csv_days()[-1]))

    def test_probe_dates_need_dry_run_and_select_days(self) -> None:
        code, out = self.run_main(FakeGarmin(), "--probe-dates", "2026-11-19,2026-09-27")
        self.assertEqual((2, "::error::--probe-dates needs --dry-run\n"), (code, out))
        report_path = self.tmp / "probe.json"
        code, _ = self.run_main(FakeGarmin(), "--dry-run", "--stats-output", str(report_path),
                                "--probe-dates", "2026-11-19, 2026-09-27")
        report = json.loads(report_path.read_text(encoding="utf-8"))
        self.assertEqual((0, 2, "2026-11-19"), (code, report["days"], report["endDate"]))
        self.assertEqual(["2026-09-27", "2026-11-19"], sorted(report["valueKinds"]))
        self.assertEqual(["sleepTimeSeconds"], report["valueKinds"]["2026-11-19"]["sleep"]["present"])

    def test_token_dir_reaches_build_client(self) -> None:
        argv = ["--config", str(self.config), "--output-csv", str(self.csv), "--output-summary", str(self.summary),
                "--previous-summary", str(self.summary), "--date", DAY, "--log-level", "ERROR"]
        with mock.patch.dict(sync_garmin.os.environ, {"GARMIN_TOKEN_DIR": str(self.tmp / "tokens")}), \
                mock.patch.object(sync_garmin, "build_client", return_value=(FakeGarmin(), "token")) as build, \
                contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(0, sync_garmin.main(argv))
        build.assert_called_once_with(str(self.tmp / "tokens"))
        self.assertIn("::notice::garmin auth=token", out.getvalue())
        self.assertEqual("token", json.loads(self.summary.read_text(encoding="utf-8"))["sync"]["auth"])


class CsvGuardTests(unittest.TestCase):
    """재검토 SY4: 이력으로 읽을 수 없는 CSV 위에 쓰지 않는다. 못 읽으면 3일치만 남기고 성공으로 끝났었다."""

    HEADER = "date,weight_kg,steps\n"
    BODY = "2026-11-22,84.3,7000\n2026-11-23,,6500\n2026-11-24,84.1,7100\n"

    def setUp(self) -> None:
        self.tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.csv = self.tmp / "daily.csv"

    def load(self, text: str, encoding: str = "utf-8") -> dict:
        self.csv.write_bytes(text.encode(encoding))
        return sync_garmin.load_existing_rows(self.csv)

    def test_bom_crlf_and_header_case_are_accepted(self) -> None:
        plain = self.load(self.HEADER + self.BODY)
        self.assertEqual(["2026-11-22", "2026-11-23", "2026-11-24"], sorted(plain))
        self.assertEqual(plain, self.load(self.HEADER + self.BODY, encoding="utf-8-sig"))
        self.assertEqual(plain, self.load((self.HEADER + self.BODY).replace("\n", "\r\n")))
        self.assertEqual(plain, self.load("Date, Weight_KG ,STEPS\n" + self.BODY))
        self.assertEqual(plain, self.load(self.HEADER + self.BODY + "\n\n"))

    def test_missing_file_is_an_empty_history(self) -> None:
        self.assertEqual({}, sync_garmin.load_existing_rows(self.tmp / "none.csv"))

    def test_unreadable_history_raises_without_cell_contents(self) -> None:
        cases = {
            "": "file has no header line",
            "day,weight_kg\n2026-11-24,84.1\n": "header has no date column",
            self.HEADER + "2026-11-23,84.2,1\n,84.1,2\n": "line 3: date is not YYYY-MM-DD",
            self.HEADER + "11/24/2026,84.1,2\n": "line 2: date is not YYYY-MM-DD",
            self.HEADER + "20261124,84.1,2\n": "line 2: date is not YYYY-MM-DD",
            self.HEADER + "2026-02-31,84.1,2\n": "line 2: date is not YYYY-MM-DD",
            self.HEADER + "2026-11-24,84.1,2\n2026-11-24,84.0,3\n": "line 3: date appears twice",
        }
        for text, message in cases.items():
            with self.subTest(message=message):
                with self.assertRaises(sync_garmin.CsvFormatError) as raised:
                    self.load(text)
                self.assertEqual(message, str(raised.exception))

    def run_main(self, *extra: str) -> tuple[int, str, mock.Mock]:
        config = self.tmp / "config.json"
        config.write_text(json.dumps({"targetWeightKg": 78}), encoding="utf-8")
        summary = self.tmp / "summary.json"
        summary.write_text(json.dumps({"generatedAt": "x", "sync": None}), encoding="utf-8")
        argv = ["--config", str(config), "--output-csv", str(self.csv), "--output-summary", str(summary),
                "--previous-summary", str(summary), "--date", DAY, "--log-level", "ERROR", *extra]
        stdout = io.StringIO()
        with mock.patch.object(sync_garmin, "build_client", return_value=(FakeGarmin(), "password")) as build, \
                contextlib.redirect_stdout(stdout):
            code = sync_garmin.main(argv)
        self.summary_text = summary.read_text(encoding="utf-8")
        return code, stdout.getvalue(), build

    def test_main_stops_before_login_and_writes_nothing(self) -> None:
        for extra in ((), ("--skip-garmin",)):
            with self.subTest(extra=extra):
                broken = ("day,weight_kg,steps\n" + self.BODY).encode("utf-8")
                self.csv.write_bytes(broken)
                code, out, build = self.run_main(*extra)
                self.assertEqual(1, code)
                self.assertEqual("::error::garmin csv unreadable (header has no date column); nothing written\n", out)
                build.assert_not_called()
                self.assertEqual(broken, self.csv.read_bytes())
                self.assertEqual({"generatedAt": "x", "sync": None}, json.loads(self.summary_text))

    def test_main_keeps_every_row_of_a_bom_file(self) -> None:
        self.csv.write_bytes((self.HEADER + self.BODY).encode("utf-8-sig"))
        code, out, _ = self.run_main()
        self.assertEqual(0, code)
        self.assertIn("::notice::garmin merge new_days=0 ", out)
        rows = sync_garmin.load_existing_rows(self.csv)
        self.assertEqual(["2026-11-22", "2026-11-23", "2026-11-24"], sorted(rows))
        self.assertFalse(self.csv.read_bytes().startswith(b"\xef\xbb\xbf"))  # 다시 쓸 때는 BOM 없이 쓴다


class LibraryLoggingTests(unittest.TestCase):
    """재검토 SY5: 라이브러리 로그는 수준과 무관하게 공개 로그에 나가지 않는다.

    실제 라이브러리가 경로를 남기는 것과 이 설정이 그것을 막는 것은 tests/test_garmin_library.py가 본다.
    """

    def setUp(self) -> None:
        root = logging.getLogger()
        names = ("garminconnect", "urllib3")
        saved = {name: (logging.getLogger(name).level, logging.getLogger(name).propagate, list(logging.getLogger(name).handlers))
                 for name in names}
        root_saved = (root.level, list(root.handlers))

        def restore() -> None:
            root.setLevel(root_saved[0])
            root.handlers[:] = root_saved[1]
            for name, (level, propagate, handlers) in saved.items():
                logger = logging.getLogger(name)
                logger.setLevel(level)
                logger.propagate = propagate
                logger.handlers[:] = handlers

        self.addCleanup(restore)
        self.stream = io.StringIO()
        root.handlers[:] = [logging.StreamHandler(self.stream)]
        root.setLevel(logging.DEBUG)

    def test_library_records_never_reach_the_root_handlers(self) -> None:
        sync_garmin.configure_logging("DEBUG")
        for name in ("garminconnect", "garminconnect.api._common", "garminconnect.client.session"):
            logger = logging.getLogger(name)
            logger.warning("retrying path=/usersummary-service/usersummary/daily/%s", SECRET)
            logger.critical("path=%s", SECRET)
            try:
                raise FakeApiError(503)
            except FakeApiError:
                logger.exception("API call failed for path '/usersummary-service/usersummary/daily/%s'", SECRET)
        self.assertEqual("", self.stream.getvalue())

    def test_transport_debug_lines_are_dropped_and_our_own_lines_stay(self) -> None:
        sync_garmin.configure_logging("DEBUG")
        transport = logging.getLogger("urllib3.connectionpool")
        transport.debug('https://connectapi.garmin.com:443 "GET /usersummary-service/usersummary/daily/%s HTTP/1.1" 200', SECRET)
        transport.warning("Connection pool is full, discarding connection: connectapi.garmin.com")
        sync_garmin.LOGGER.warning("garmin endpoint=%s day=%s failed error=%s", "get_stats", DAY, "FakeApiError status=503")
        lines = self.stream.getvalue().splitlines()
        self.assertEqual(2, len(lines), lines)
        self.assertNotIn(SECRET, "\n".join(lines))
        self.assertIn("garmin endpoint=get_stats", lines[1])


GOOD_TOKENS = {"di_token": "good", "di_refresh_token": "refresh", "di_client_id": "client"}


class FakeAuthError(Exception):
    """라이브러리가 프로필을 못 읽었을 때 내는 예외 흉내. 원인(HTTP 상태나 연결 오류)은 예외 사슬에 있다."""


class FakeInnerClient:
    """Garmin.client 흉내. build_client가 쓰는 갱신 함수(_refresh_di_token)와 토큰 저장(dump)만 있다."""

    def __init__(self) -> None:
        self.di_token: str | None = None
        self.refresh_calls = 0

    def _refresh_di_token(self) -> None:
        self.refresh_calls += 1
        outcome = FakeLoginGarmin.REFRESH.get(self.di_token)
        if isinstance(outcome, int):
            raise FakeAuthError(f"DI token refresh failed: {outcome}")
        if outcome == "offline":
            raise ConnectionError("no route to the token endpoint")
        if outcome is None:
            raise FakeAuthError("No DI refresh token available")
        self.di_token = outcome

    def dump(self, path: str) -> None:
        tokens = {"di_token": self.di_token, "di_refresh_token": "rotated", "di_client_id": "client"}
        (Path(path) / "garmin_tokens.json").write_text(json.dumps(tokens), encoding="utf-8")


class FakeLoginGarmin:
    """garminconnect 0.3.20 Garmin.login(tokenstore)의 갈래를 흉내 낸다.

    같은 갈래를 실제 라이브러리로 확인하는 테스트가 tests/test_garmin_library.py에 있다(CI의 library 잡).
    - 토큰 파일이 읽히면 그 토큰으로 프로필을 불러 본다. 실패하면 자격 증명이 있을 때만 새로 로그인한다.
    - 토큰이 없거나 못 읽으면 자격 증명으로 로그인하고, 토큰 디렉터리가 있으면 새 토큰을 쓴다.
    - 만료된 토큰의 갱신이 실패해도 라이브러리는 이유를 버린다. 호출자에게는 API의 401만 보인다.
    """

    # 토큰 값별 API 응답. None은 통과, 숫자는 그 HTTP 상태, "offline"은 연결 오류다. 목록에 없는 값은 401이다.
    API = {"good": None, "bad": 401, "limited": 429, "down": 503, "offline": "offline", "stale": 401,
           "stale-limited": 401, "stale-down": 401, "stale-offline": 401, "blocked": 403, "still-blocked": 403}
    # 토큰 값별 갱신 결과. 숫자는 토큰 엔드포인트의 HTTP 상태, "offline"은 연결 오류, 그 밖의 문자열은 새 토큰 값이다.
    REFRESH = {"bad": 400, "stale": "good", "stale-limited": 429, "stale-down": 503, "stale-offline": "offline",
               "blocked": "still-blocked"}

    instances: list["FakeLoginGarmin"] = []
    fresh_tokens: dict = {"di_token": "fresh", "di_refresh_token": "fresh-refresh", "di_client_id": "client"}

    def __init__(self, email=None, password=None, is_cn=False, **_):
        self.email, self.password, self.is_cn = email, password, is_cn
        self.client = FakeInnerClient()
        self.logins: list = []
        self.password_login = False
        FakeLoginGarmin.instances.append(self)

    def _load_profile(self, token: str) -> None:
        outcome = FakeLoginGarmin.API.get(token, 401)
        if outcome is None:
            return
        cause = ConnectionError("unreachable") if outcome == "offline" else FakeApiError(outcome)
        raise FakeAuthError("Failed to retrieve social profile") from cause

    def login(self, tokenstore=None):
        self.logins.append(tokenstore)
        path = Path(tokenstore) / "garmin_tokens.json" if tokenstore else None
        data = None
        if path is not None and path.exists():
            with contextlib.suppress(ValueError):
                data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, dict) and data.get("di_token"):
            self.client.di_token = data["di_token"]
            try:
                self._load_profile(data["di_token"])
                return None, None
            except FakeAuthError:
                if not self.email:
                    raise
        elif not self.email:
            raise FakeAuthError("Username and password are required")
        if self.password != "pw":
            raise FakeApiError(401)
        self.password_login = True
        if path is not None:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(FakeLoginGarmin.fresh_tokens), encoding="utf-8")
        return None, None


class BuildClientTests(unittest.TestCase):
    """P4: 토큰 디렉터리 먼저. 재검토 SY6: 토큰이 거부됐을 때만 비밀번호. 인증 방식과 캐시 상태를 값 없이 남긴다."""

    def setUp(self) -> None:
        self.tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.token_dir = self.tmp / "tokens"
        self.token_file = self.token_dir / "garmin_tokens.json"
        FakeLoginGarmin.instances = []
        FakeLoginGarmin.fresh_tokens = {"di_token": "fresh", "di_refresh_token": "fresh-refresh", "di_client_id": "client"}
        env = {"GARMIN_EMAIL": "me@example.com", "GARMIN_PASSWORD": "pw"}
        self.enterContext(mock.patch.dict(sync_garmin.os.environ, env))
        for name in ("GARMIN_TOKENS", "GARMIN_TOKENS_JSON", "GARMINTOKENS", "GARMIN_IS_CN"):
            sync_garmin.os.environ.pop(name, None)

    def write_tokens(self, payload) -> None:
        self.token_dir.mkdir(parents=True, exist_ok=True)
        text = payload if isinstance(payload, str) else json.dumps(payload)
        self.token_file.write_text(text, encoding="utf-8")

    def build(self, token_dir: Path | None) -> tuple[object, str, str]:
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            client, auth = sync_garmin.build_client(str(token_dir) if token_dir else None, garmin_cls=FakeLoginGarmin)
        return client, auth, out.getvalue()

    def stored(self) -> dict:
        return json.loads(self.token_file.read_text(encoding="utf-8"))

    def test_valid_tokens_log_in_without_credentials(self) -> None:
        self.write_tokens(GOOD_TOKENS)
        client, auth, out = self.build(self.token_dir)
        self.assertEqual("token", auth)
        self.assertEqual(1, len(FakeLoginGarmin.instances))
        self.assertIsNone(client.email)  # 자격 증명 없이 만들어야 몰래 비밀번호로 넘어가지 않는다.
        self.assertEqual([str(self.token_dir)], client.logins)
        self.assertEqual("::notice::garmin token_cache=loaded\n", out)

    def test_first_run_logs_in_with_password_and_saves_tokens(self) -> None:
        client, auth, out = self.build(self.token_dir)
        self.assertEqual("password", auth)
        self.assertTrue(client.password_login)
        self.assertEqual("fresh", self.stored()["di_token"])
        self.assertEqual("::notice::garmin token_cache=saved\n", out)

    def unavailable(self) -> tuple[str, str]:
        """build_client가 TokenLoginUnavailable을 내는 경우의 (예외 메시지, 주석 출력)."""
        out = io.StringIO()
        with self.assertRaises(sync_garmin.TokenLoginUnavailable) as raised, contextlib.redirect_stdout(out):
            sync_garmin.build_client(str(self.token_dir), garmin_cls=FakeLoginGarmin)
        return str(raised.exception), out.getvalue()

    def test_rejected_tokens_fall_back_and_report_class_only(self) -> None:
        self.write_tokens({**GOOD_TOKENS, "di_token": "bad"})
        client, auth, out = self.build(self.token_dir)
        self.assertEqual("password", auth)
        self.assertEqual(
            "::warning::garmin token login failed error=FakeAuthError status=401; using password\n"
            "::notice::garmin token_cache=saved\n", out)
        self.assertNotIn(SECRET, out)
        self.assertEqual("fresh", self.stored()["di_token"])
        # 리프레시 토큰이 거부된 것(400)을 갱신 함수로 확인한 뒤에 넘어간다.
        self.assertEqual(1, FakeLoginGarmin.instances[0].client.refresh_calls)

    def test_transient_failures_keep_the_token_and_skip_the_password(self) -> None:
        # 재검토 SY6: 토큰이 멀쩡한데 Garmin이 429·503·연결 오류를 주면 비밀번호로 넘어가지 않는다.
        for token, error in (("limited", "FakeAuthError status=429"), ("down", "FakeAuthError status=503"),
                             ("offline", "FakeAuthError")):
            with self.subTest(token=token):
                FakeLoginGarmin.instances = []
                self.write_tokens({**GOOD_TOKENS, "di_token": token})
                before = self.token_file.read_text(encoding="utf-8")
                message, out = self.unavailable()
                self.assertEqual(error, message)
                self.assertEqual(f"::warning::garmin token login failed error={error}; token kept, password not used\n", out)
                self.assertEqual(before, self.token_file.read_text(encoding="utf-8"))
                self.assertEqual(1, len(FakeLoginGarmin.instances))
                self.assertFalse(FakeLoginGarmin.instances[0].password_login)
                self.assertEqual(0, FakeLoginGarmin.instances[0].client.refresh_calls)

    def test_expired_token_is_refreshed_and_used(self) -> None:
        self.write_tokens({**GOOD_TOKENS, "di_token": "stale"})
        client, auth, out = self.build(self.token_dir)
        self.assertEqual("token", auth)
        self.assertEqual("::notice::garmin token refreshed after a rejected attempt\n"
                         "::notice::garmin token_cache=loaded\n", out)
        self.assertEqual({"di_token": "good", "di_refresh_token": "rotated", "di_client_id": "client"}, self.stored())
        self.assertEqual(1, len(FakeLoginGarmin.instances))
        self.assertEqual([str(self.token_dir)] * 2, client.logins)
        self.assertFalse(client.password_login)

    def test_failing_refresh_endpoint_is_not_a_rejection(self) -> None:
        # 만료된 토큰의 갱신이 일시적으로 실패하면 API는 401을 준다. 그 401을 거부로 읽으면 안 된다.
        for token in ("stale-limited", "stale-down", "stale-offline"):
            with self.subTest(token=token):
                FakeLoginGarmin.instances = []
                self.write_tokens({**GOOD_TOKENS, "di_token": token})
                before = self.token_file.read_text(encoding="utf-8")
                message, out = self.unavailable()
                self.assertEqual("FakeAuthError status=401 refresh=unavailable", message)
                self.assertEqual("::warning::garmin token refresh unavailable after error=FakeAuthError status=401; "
                                 "token kept, password not used\n", out)
                self.assertEqual(before, self.token_file.read_text(encoding="utf-8"))
                self.assertFalse(FakeLoginGarmin.instances[0].password_login)

    def test_token_still_rejected_after_a_refresh_falls_back(self) -> None:
        self.write_tokens({**GOOD_TOKENS, "di_token": "blocked"})
        client, auth, out = self.build(self.token_dir)
        self.assertEqual("password", auth)
        self.assertEqual("::notice::garmin token refreshed after a rejected attempt\n"
                         "::warning::garmin token login failed error=FakeAuthError status=403; using password\n"
                         "::notice::garmin token_cache=saved\n", out)
        self.assertEqual("fresh", self.stored()["di_token"])

    def test_unknown_refresh_answer_falls_back_as_before(self) -> None:
        # 갱신 함수가 없거나(라이브러리가 바뀜) 답을 해석할 수 없으면 예전처럼 비밀번호로 넘어간다.
        self.write_tokens({**GOOD_TOKENS, "di_token": "no-refresh-entry"})
        _, auth, _ = self.build(self.token_dir)
        self.assertEqual("password", auth)
        self.write_tokens({**GOOD_TOKENS, "di_token": "stale"})
        with mock.patch.object(FakeInnerClient, "_refresh_di_token", new=None):
            _, auth, out = self.build(self.token_dir)
        self.assertEqual("password", auth)
        self.assertIn("error=FakeAuthError status=401; using password", out)

    def test_failure_without_status_or_network_cause_falls_back(self) -> None:
        # 토큰 파일은 멀쩡해 보이는데 라이브러리가 못 읽은 경우다(상태도 네트워크 원인도 없다).
        self.write_tokens(GOOD_TOKENS)
        failure = FakeAuthError("Username and password are required")
        with mock.patch.object(FakeLoginGarmin, "_load_profile", side_effect=failure):
            _, auth, out = self.build(self.token_dir)
        self.assertEqual("password", auth)
        self.assertIn("::warning::garmin token login failed error=FakeAuthError; using password\n", out)

    def test_unusable_file_is_replaced(self) -> None:
        for payload in ("not json", {"di_token": None, "di_refresh_token": None}, {"oauth1": "x"}):
            with self.subTest(payload=payload):
                self.write_tokens(payload)
                _, auth, out = self.build(self.token_dir)
                self.assertEqual("password", auth)
                self.assertTrue(out.startswith("::warning::garmin token file unusable; using password\n"))
                self.assertEqual("fresh", self.stored()["di_token"])

    def test_password_login_without_usable_tokens_is_reported(self) -> None:
        # 웹 전략으로 로그인하면 라이브러리는 DI 토큰 없이 파일을 쓴다. 다음 실행도 비밀번호 로그인이 된다.
        FakeLoginGarmin.fresh_tokens = {"di_token": None, "di_refresh_token": None, "di_client_id": None}
        _, auth, out = self.build(self.token_dir)
        self.assertEqual(("password", "::notice::garmin token_cache=unsaved\n"), (auth, out))

    def test_without_token_dir_logs_in_with_password_only(self) -> None:
        client, auth, out = self.build(None)
        self.assertEqual("password", auth)
        self.assertEqual([None], client.logins)
        self.assertEqual("", out)

    def test_missing_credentials_after_token_failure(self) -> None:
        self.write_tokens({**GOOD_TOKENS, "di_token": "bad"})
        sync_garmin.os.environ.pop("GARMIN_PASSWORD")
        with self.assertRaises(sync_garmin.MissingCredentials), contextlib.redirect_stdout(io.StringIO()):
            sync_garmin.build_client(str(self.token_dir), garmin_cls=FakeLoginGarmin)

    def test_wrong_password_propagates(self) -> None:
        sync_garmin.os.environ["GARMIN_PASSWORD"] = "wrong"
        with self.assertRaises(FakeApiError), contextlib.redirect_stdout(io.StringIO()):
            sync_garmin.build_client(str(self.token_dir), garmin_cls=FakeLoginGarmin)

    def test_legacy_token_secrets_are_ignored(self) -> None:
        # GARMIN_TOKENS는 이제 캐시 암호화 키 시크릿 이름이다. 코드가 그 값을 토큰으로 쓰면 안 된다.
        sync_garmin.os.environ["GARMIN_TOKENS"] = json.dumps(GOOD_TOKENS)
        _, auth, _ = self.build(None)
        self.assertEqual("password", auth)
        self.assertNotIn("GARMIN_TOKENS", MODULE_PATH.read_text(encoding="utf-8"))


class WindowWideningTests(unittest.TestCase):
    """재검토 SY7: 창이 3일로 고정이라, 사흘 넘게 멈췄다가 돌아오면 그 사이의 날이 CSV에 빈 채로 남았다."""

    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.csv, self.summary, self.config = self.tmp / "rows.csv", self.tmp / "summary.json", self.tmp / "config.json"
        self.config.write_text(json.dumps({"targetWeightKg": 78}), encoding="utf-8")

    def write_csv(self, last_day: str, days: int = 20) -> None:
        last = sync_garmin.date.fromisoformat(last_day)
        rows = {}
        for offset in range(days):
            day = (last - sync_garmin.timedelta(days=offset)).isoformat()
            rows[day] = {**EXISTING, "date": day, "weight_kg": round(84.5 - offset * 0.02, 2)}
        sync_garmin.write_rows(self.csv, rows)

    def run_today(self, today: str, *args: str, client: FakeGarmin | None = None) -> tuple[int, str, FakeGarmin]:
        client = client or FakeGarmin()
        argv = ["--config", str(self.config), "--output-csv", str(self.csv), "--output-summary", str(self.summary),
                "--previous-summary", str(self.summary), "--log-level", "ERROR", *args]
        stdout = io.StringIO()
        with mock.patch.object(sync_garmin, "build_client", return_value=(client, "password")), \
                mock.patch.object(sync_garmin, "today_kst", return_value=sync_garmin.date.fromisoformat(today)), \
                contextlib.redirect_stdout(stdout):
            code = sync_garmin.main(argv)
        return code, stdout.getvalue(), client

    def csv_days(self) -> list[str]:
        with self.csv.open(encoding="utf-8", newline="") as handle:
            return [row["date"] for row in csv.DictReader(handle)]

    def test_window_days(self) -> None:
        window = sync_garmin.gap_window_days
        today = sync_garmin.date(2026, 11, 25)
        self.assertEqual((3, 0), window(3, None, today))            # CSV가 비어 있다
        self.assertEqual((3, 0), window(3, "2026-11-25", today))    # 오늘 행까지 있다
        self.assertEqual((3, 0), window(3, "2026-11-23", today))    # 평소: 그제까지 있어도 3일이면 닿는다
        self.assertEqual((4, 0), window(3, "2026-11-22", today))    # 하루가 빈다. CSV의 마지막 날부터 다시 받는다
        self.assertEqual((6, 0), window(3, "2026-11-20", today))
        self.assertEqual((30, 0), window(3, "2026-10-27", today))   # 상한까지
        self.assertEqual((30, 5), window(3, "2026-10-22", today))   # 상한을 넘는 5일은 덮지 못한다
        self.assertEqual((45, 5), window(45, "2026-10-07", today))  # 요청이 상한보다 크면 요청대로
        self.assertEqual((10, 0), window(10, "2026-11-20", today))  # 요청이 이미 충분하다
        self.assertEqual((3, 0), window(3, "2026-11-28", today))    # CSV가 오늘보다 앞서 있어도 줄이지 않는다

    def test_outage_of_five_days_is_filled_on_the_next_run(self) -> None:
        self.write_csv("2026-11-20")
        code, out, client = self.run_today("2026-11-25")
        self.assertEqual(0, code)
        self.assertIn("::notice::garmin window widened days=3->6 start=2026-11-20; the CSV ended on 2026-11-20\n", out)
        self.assertIn("::notice::garmin protect=on days=6 start=2026-11-20 end=2026-11-25\n", out)
        self.assertIn("garmin merge new_days=5 ", out)
        self.assertEqual(["2026-11-21", "2026-11-22", "2026-11-23", "2026-11-24", "2026-11-25"], self.csv_days()[-5:])
        self.assertEqual(6 * 7, len(client.calls))
        sync = json.loads(self.summary.read_text(encoding="utf-8"))["sync"]
        self.assertEqual((6, "2026-11-25"), (sync["days"], sync["endDate"]))

    def test_usual_run_keeps_three_days(self) -> None:
        self.write_csv("2026-11-24")
        code, out, client = self.run_today("2026-11-25")
        self.assertEqual(0, code)
        self.assertNotIn("widened", out)
        self.assertNotIn("protect=on", out)
        self.assertEqual(3 * 7, len(client.calls))

    def test_long_outage_is_capped_and_says_what_is_left(self) -> None:
        self.write_csv("2026-10-10")
        code, out, client = self.run_today("2026-11-25")
        self.assertEqual(0, code)
        self.assertIn("::notice::garmin window widened days=3->30 start=2026-10-27; the CSV ended on 2026-10-10\n", out)
        self.assertIn("::warning::garmin gap not covered days=17; backfill the days before 2026-10-27\n", out)
        self.assertEqual(30 * 7, len(client.calls))
        days = self.csv_days()
        self.assertIn("2026-10-27", days)
        self.assertNotIn("2026-10-26", days)

    def test_a_past_range_is_fetched_as_asked(self) -> None:
        # 끝 날짜를 준 실행은 과거 구간을 다시 받는 것이다. 넓히지 않는다.
        self.write_csv("2026-11-10")
        code, out, client = self.run_today("2026-11-25", "--date", "2026-11-08", "--backfill-days", "2")
        self.assertEqual(0, code)
        self.assertNotIn("widened", out)
        self.assertEqual(2 * 7, len(client.calls))


class SyncBlockTests(unittest.TestCase):
    """재검토 SY10: sync 블록이 화면에 주는 뜻."""

    def block(self, days: list[str], today: str | None, client: FakeGarmin | None = None, kept: list[str] | None = None) -> dict:
        log = sync_garmin.CallLog()
        sync_garmin.sync_days(client or FakeGarmin(), days, {}, log)
        previous = {"lastSuccessAt": "2026-11-20T00:00:00Z"}
        return sync_garmin.build_sync_block(log, "token", days, previous, "2026-11-25T01:00:00Z", kept_days=kept,
                                            today=sync_garmin.date.fromisoformat(today) if today else None)

    def test_a_past_range_does_not_refresh_the_last_success(self) -> None:
        # 오늘까지 받은 실행만 "마지막 성공"을 새로 쓴다. 과거 구간만 받고도 새로 쓰면 화면이 방금 동기화한 것으로 보인다.
        current = self.block(["2026-11-24", "2026-11-25"], "2026-11-25")
        self.assertEqual(("ok", "2026-11-25T01:00:00Z"), (current["status"], current["lastSuccessAt"]))
        past = self.block(["2026-10-01", "2026-10-02"], "2026-11-25")
        self.assertEqual(("ok", "2026-11-20T00:00:00Z", "2026-11-25T01:00:00Z", "2026-10-02"),
                         (past["status"], past["lastSuccessAt"], past["lastAttemptAt"], past["endDate"]))
        # today를 주지 않는 호출자는 예전처럼 성공이면 새로 쓴다.
        self.assertEqual("2026-11-25T01:00:00Z", self.block(["2026-10-01"], None)["lastSuccessAt"])
        failed = self.block(["2026-11-25"], "2026-11-25", client=FakeGarmin(fail="*"))
        self.assertEqual(("failed", "2026-11-20T00:00:00Z"), (failed["status"], failed["lastSuccessAt"]))

    def test_kept_days_are_recorded(self) -> None:
        self.assertEqual([], self.block(["2026-11-25"], "2026-11-25")["keptDays"])
        self.assertEqual(["2026-11-23", "2026-11-24"], self.block(["2026-11-25"], "2026-11-25", kept=["2026-11-24", "2026-11-23"])["keptDays"])

    def test_an_all_empty_day_is_kept_and_reported(self) -> None:
        # 사흘 가운데 하루만 모든 응답이 비어 왔다. 그 날의 기존 행은 그대로 두고 주석과 sync.keptDays에 남긴다.
        class EmptyOn(FakeGarmin):
            def _respond(self, name, payload, day=None):
                self.calls.append(name)
                return {} if day == "2026-11-23" else payload

        with tempfile.TemporaryDirectory() as tmp:
            csv_path, summary_path, config_path = Path(tmp) / "rows.csv", Path(tmp) / "summary.json", Path(tmp) / "config.json"
            config_path.write_text(json.dumps({"targetWeightKg": 78}), encoding="utf-8")
            rows = {day: {**EXISTING, "date": day} for day in ("2026-11-22", "2026-11-23", "2026-11-24")}
            sync_garmin.write_rows(csv_path, rows)
            argv = ["--config", str(config_path), "--output-csv", str(csv_path), "--output-summary", str(summary_path),
                    "--previous-summary", str(summary_path), "--date", "2026-11-24", "--log-level", "ERROR"]
            stdout = io.StringIO()
            with mock.patch.object(sync_garmin, "build_client", return_value=(EmptyOn(), "password")), \
                    mock.patch.object(sync_garmin, "today_kst", return_value=sync_garmin.date(2026, 11, 24)), \
                    contextlib.redirect_stdout(stdout):
                code = sync_garmin.main(argv)
            self.assertEqual(0, code)
            self.assertIn("::warning::garmin kept days=1; every key field came back empty\n", stdout.getvalue())
            summary = json.loads(summary_path.read_text(encoding="utf-8"))
            self.assertEqual(["2026-11-23"], summary["sync"]["keptDays"])
            self.assertEqual("ok", summary["sync"]["status"])
            with csv_path.open(encoding="utf-8", newline="") as handle:
                kept = {row["date"]: row for row in csv.DictReader(handle)}["2026-11-23"]
            self.assertEqual(("84.1", "7000"), (kept["weight_kg"], kept["steps"]))

    def test_a_run_that_received_nothing_is_failed(self) -> None:
        log = sync_garmin.CallLog()
        log.record("get_stats", "empty")
        log.record("get_sleep_data", "empty")
        self.assertEqual("failed", log.status())
        stdout = io.StringIO()
        with contextlib.redirect_stdout(stdout):
            sync_garmin.report_calls(log, "token")
        self.assertIn("::error::garmin every call came back empty; data left unchanged\n", stdout.getvalue())
        log.record("get_body_composition", "failed", error="FakeApiError status=500")
        stdout = io.StringIO()
        with contextlib.redirect_stdout(stdout):
            sync_garmin.report_calls(log, "token")
        self.assertIn("::error::garmin no call returned data; data left unchanged\n", stdout.getvalue())
        log.record("get_heart_rates", "ok")
        self.assertEqual("partial", log.status())


class TrainingLoadMergeTests(unittest.TestCase):
    """재검토 SY12: 급성 훈련 부하의 병합과, 훈련 호출을 끄는 설정."""

    WITH_LOAD = {**EXISTING, "training_load_acute": 222}

    def test_failed_readiness_keeps_the_stored_load(self) -> None:
        # 준비도 호출이 실패하고 훈련 상태가 값 없이 성공했다. 값을 알 수 없으므로 기존 값을 지우지 않는다(예전에는 222 → 빈 칸).
        client = FakeGarmin(fail=("get_training_readiness",))
        client.training_status = {"userId": 1}
        result, _ = _sync_one(client, existing=self.WITH_LOAD)
        self.assertEqual(222, result.rows[DAY]["training_load_acute"])
        self.assertIn("training_load_acute", result.fetched[DAY].failed_fields)
        # 두 호출이 모두 성공했는데 값이 없으면 "없음"이다.
        clean = FakeGarmin()
        clean.training_status = {"userId": 1}
        result, _ = _sync_one(clean, existing=self.WITH_LOAD)
        self.assertIsNone(result.rows[DAY]["training_load_acute"])

    def test_training_calls_can_be_switched_off(self) -> None:
        self.assertTrue(sync_garmin.feature_flags({})["trainingEndpoints"])
        self.assertFalse(sync_garmin.feature_flags({"features": {"trainingEndpoints": False}})["trainingEndpoints"])
        client = FakeGarmin()
        log = sync_garmin.CallLog()
        result = sync_garmin.sync_days(client, [DAY], {DAY: dict(self.WITH_LOAD)}, log, training=False)
        self.assertEqual(5, len(client.calls))
        self.assertFalse([name for name in client.calls if "training" in name])
        # 받지 않은 칸은 기존 값 그대로다. 실패로 세지 않는다.
        self.assertEqual(222, result.rows[DAY]["training_load_acute"])
        self.assertEqual({"training_load_acute"}, result.fetched[DAY].skipped_fields)
        self.assertNotIn("training_load_acute", result.fetched[DAY].failed_fields)
        self.assertEqual("ok", log.status())
        _, merge = sync_garmin.merge_stats(result, {DAY: dict(self.WITH_LOAD)})
        self.assertEqual(1, merge["training_load_acute"]["kept"])
        report = sync_garmin.build_probe_report(result, {DAY: dict(self.WITH_LOAD)}, "token", [DAY])
        self.assertEqual({"value": 0, "none": 0, "failed": 0, "skipped": 1}, report["fields"]["training_load_acute"])
        self.assertEqual({"value": 1, "none": 0, "failed": 0}, report["fields"]["steps"])


class RangeGarmin:
    """체성분 기간 조회만 흉내 낸다. fail_on번째 호출부터 예외를 낸다."""

    def __init__(self, items: list[dict], fail_on: int | None = None) -> None:
        self.items = items
        self.fail_on = fail_on
        self.calls: list[tuple[str, str]] = []

    def get_body_composition(self, start, end=None):
        self.calls.append((start, end))
        if self.fail_on is not None and len(self.calls) >= self.fail_on:
            raise FakeApiError(500)
        return {"dateWeightList": [item for item in self.items if start <= item["calendarDate"] <= end]}


class MuscleMassTests(unittest.TestCase):
    """근육량(2026-12-03): 체성분 응답의 그램 값을 kg으로 받고, 칸이 생기기 전의 날은 기간 조회로 채운다."""

    WINDOW = ["2026-06-28", "2026-06-29", "2026-06-30"]

    @staticmethod
    def _rows(days: int = 150) -> dict[str, dict]:
        """2026-02-01부터 150일(06-30까지). 사흘에 하루는 재지 않았고, 처음 20일은 체성분 없이 체중만 있다."""
        first = sync_garmin.date(2026, 2, 1)
        rows = {}
        for i in range(days):
            day = (first + sync_garmin.timedelta(days=i)).isoformat()
            measured = i % 3 != 0
            rows[day] = {**EXISTING, "date": day, "weight_kg": 84.0 if measured else None,
                         "body_fat_percent": 29.0 if measured and i >= 20 else None}
        return rows

    @staticmethod
    def _items(rows: dict[str, dict]) -> list[dict]:
        items = []
        for day, row in rows.items():
            if row["body_fat_percent"] is not None:
                items.append({"calendarDate": day, "weight": 84000.0, "muscleMass": 61000})
        # 하루에 두 번 잰 날은 평균이다. 근육량이 없는 측정과 터무니없는 값은 버린다.
        items.append({"calendarDate": "2026-03-02", "weight": 84000.0, "muscleMass": 62000})
        items.append({"calendarDate": "2026-03-03", "weight": 84000.0, "muscleMass": None})
        items.append({"calendarDate": "2026-03-05", "weight": 84000.0, "muscleMass": 900000})
        return items

    def test_grams_and_kg_are_both_read(self) -> None:
        extract = sync_garmin.extract_body_metrics
        self.assertEqual(61.23, extract({"totalAverage": {"weight": 83900.0, "muscleMass": 61234}})["muscle_mass_kg"])
        self.assertEqual(61.2, extract({"totalAverage": {"weight": 83900.0, "muscleMass": 61.2}})["muscle_mass_kg"])
        for raw in (None, 0, 5, 400000, "x"):
            with self.subTest(raw=raw):
                self.assertIsNone(extract({"totalAverage": {"weight": 83900.0, "muscleMass": raw}})["muscle_mass_kg"])

    def test_daily_sync_stores_it_and_a_failed_call_keeps_the_old_value(self) -> None:
        client = FakeGarmin()
        client.get_body_composition = lambda day: {"totalAverage": {"weight": 83900.0, "muscleMass": 61234}, "dateWeightList": [{}]}
        result, _ = _sync_one(client)
        self.assertEqual(61.23, result.rows[DAY]["muscle_mass_kg"])
        kept, _ = _sync_one(FakeGarmin(fail=("get_body_composition",)), existing={**EXISTING, "muscle_mass_kg": 60.5})
        self.assertEqual(60.5, kept.rows[DAY]["muscle_mass_kg"])

    def test_history_is_filled_from_range_queries(self) -> None:
        rows = self._rows()
        client = RangeGarmin(self._items(rows))
        log = sync_garmin.CallLog()
        stats = sync_garmin.backfill_muscle_mass(client, rows, self.WINDOW, log)
        # 02-02부터 06-27까지를 60일씩 세 번에 받는다. 창(06-28~06-30)의 날은 하루치 수집이 맡는다.
        self.assertEqual([("2026-02-02", "2026-04-02"), ("2026-04-03", "2026-06-01"), ("2026-06-02", "2026-06-27")], client.calls)
        filled = {day for day, row in rows.items() if row["muscle_mass_kg"] is not None}
        expected = {day for day, row in rows.items() if row["body_fat_percent"] is not None and day not in self.WINDOW}
        self.assertEqual(expected, filled)
        self.assertEqual({"status": "ok", "filled": len(expected), "calls": 3}, {k: stats[k] for k in ("status", "filled", "calls")})
        self.assertEqual(61.5, rows["2026-03-02"]["muscle_mass_kg"], "two weigh-ins on a day are averaged")
        self.assertEqual(61.0, rows["2026-03-05"]["muscle_mass_kg"], "an implausible value is ignored")
        self.assertEqual({"ok": 0, "empty": 0, "failed": 0}, log.totals(), "range calls stay out of the sync statistics")
        # 한 번 채워지면 다시 부르지 않는다.
        again = RangeGarmin(self._items(rows))
        self.assertEqual("skipped", sync_garmin.backfill_muscle_mass(again, rows, self.WINDOW, log)["status"])
        self.assertEqual([], again.calls)

    def test_a_failed_range_fills_nothing(self) -> None:
        rows = self._rows()
        client = RangeGarmin(self._items(rows), fail_on=2)
        with self.assertLogs(sync_garmin.LOGGER, "WARNING"):
            stats = sync_garmin.backfill_muscle_mass(client, rows, self.WINDOW, sync_garmin.CallLog())
        self.assertEqual(("failed", 0), (stats["status"], stats["filled"]))
        self.assertTrue(all(row["muscle_mass_kg"] is None for row in rows.values()))

    def test_nothing_to_do_without_body_composition_days(self) -> None:
        rows = {day: {**row, "body_fat_percent": None} for day, row in self._rows().items()}
        client = RangeGarmin([])
        self.assertEqual("skipped", sync_garmin.backfill_muscle_mass(client, rows, self.WINDOW, sync_garmin.CallLog())["status"])
        self.assertEqual([], client.calls)


if __name__ == "__main__":
    unittest.main()
