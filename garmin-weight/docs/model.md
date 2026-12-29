# garmin-weight 수집과 모델

수집이 자료를 받고 합치는 규칙, CSV와 요약의 형식, 예측 모델을 적는다. 실행과 설정은 [`README.md`](../README.md), 화면은 [`page.md`](page.md)에 있다. `data/…`는 feeds `data` 브랜치의 `garmin-weight/data/`다.

## 토큰 캐시

1. `actions/cache/restore`로 `garmin-tokens-v1-` 접두사의 최신 캐시를 받는다(`main`에서만). 캐시 키는 실행마다 새로 만든다. 캐시는 바꿀 수 없기 때문이다.
2. `openssl enc -aes-256-cbc -pbkdf2 -iter 200000`으로 `$RUNNER_TEMP/garmin-tokens/garmin_tokens.json`에 푼다. 실패하면 파일 없이 진행한다.
3. `sync_garmin.py --token-dir`(환경 변수 `GARMIN_TOKEN_DIR`)은 다음 순서로 로그인한다.
   - 먼저 토큰으로 로그인한다. 이때 자격 증명 없는 클라이언트를 써서, 토큰이 안 되면 예외가 나게 한다.
   - **토큰이 거부됐을 때(401·403)만** 파일을 지우고 비밀번호로 로그인한다. garminconnect가 새 토큰을 같은 파일에 쓴다.
   - Garmin이 일시적으로 응답하지 못할 때(429·5xx·네트워크 오류)는 토큰을 그대로 두고 실패로 끝낸다(`garmin unavailable`). 다음 실행이 같은 토큰으로 다시 시도한다. 장애나 속도 제한 때마다 러너에서 비밀번호 로그인이 일어나지 않게 하려는 것이다.
   - 액세스 토큰은 금방 만료되므로 실행마다 갱신이 먼저 일어난다. 갱신이 실패하면 라이브러리는 이유를 버리고 API의 401만 보여 준다. 그래서 401·403이 나오면 갱신 함수(`_refresh_di_token`)를 한 번 직접 불러 토큰 엔드포인트의 답을 본다. 400·401·403이면 거부, 429·5xx·연결 오류면 일시 오류, 성공하면 새 토큰으로 다시 로그인한다. 이 함수는 라이브러리의 비공개 함수라서 `library` CI 잡이 있는지 확인한다.
   - 공개 로그에는 `garmin auth=token|password`, `token_cache=loaded|saved|unsaved`, 실패 때의 예외 클래스와 HTTP 상태만 남긴다.
4. 토큰이 바뀌었을 때만 다시 암호화해 저장한다(`main`에서만). 수집이 실패해도 한다. 평문 파일은 마지막에 지운다.
5. `main`이 아닌 브랜치에서 수동 실행하면 캐시를 받지도 저장하지도 않고 비밀번호로 로그인한다. `main`의 토큰을 다른 브랜치가 갱신해 버리면 캐시에 남은 리프레시 토큰이 무효가 되기 때문이다.
6. probe는 `garmin-tokens-probe-v1-` 접두사를 쓴다. `main`의 캐시를 쓰지 않는다. 캐시는 브랜치 범위라서 같은 probe 브랜치에 커밋을 더 푸시하면 앞 실행의 토큰을 받는다. 커밋 메시지에 `[probe-bad-key]`를 넣으면 일부러 틀린 키로 풀어 대체 경로를 시험한다.

## MFA

지원하지 않는다. 계정에 MFA를 켜면, 토큰이 살아 있는 동안은 수집이 되지만 토큰이 거부되는 순간 비밀번호 로그인이 막힌다. 그러면 수집이 실패로 끝나고 실패 알림이 온다. 켜야 한다면 그때 로그인 방식을 따로 설계해야 한다.

## 공개 로그 규칙

엔드포인트 이름, 예외 클래스, HTTP 상태만 남긴다. 예외 문자열에는 표시 이름이 든 URL이 섞일 수 있어 남기지 않는다. probe의 응답 구조는 키·타입·리스트 길이만 남기고, 숫자·ID 형태의 키는 `<id>`로 가린다.

- garminconnect 로거는 수준과 무관하게 끈다(`configure_logging`). 라이브러리는 재시도가 끝난 5xx와 네트워크 오류를 `logger.exception`으로 남기는데, 거기에 요청 경로가 들어가고 일일 요약·심박·수면 경로에는 표시 이름이 있다. ERROR로 묶는 것으로는 막히지 않았다. 실패는 `safe_call`이 한 줄로 남긴다.
- urllib3는 DEBUG에서 요청 경로를 찍는다. `--log-level DEBUG`로 돌려도 WARNING 아래는 내지 않는다.
- 주석(`::notice::` 등)과 오류 문구에는 입력 원문이나 셀 내용을 넣지 않는다.
- `library` CI 잡이 실제 라이브러리로 503·연결 오류·타임아웃을 만들어 표시 이름이 로그에 없는지 본다.

## 수집이 멈추는 조건

실패가 이어지는데 남은 호출을 끝까지 보내면 속도 제한을 키우고, 응답이 없는 장애에서는 작업 제한 시간(10분)을 넘긴다.

- 첫 429에서 멈춘다(`garmin stopped early reason=rate_limited`).
- 호출이 연속 5건 실패하면 멈춘다(`reason=consecutive_failures`). 사이에 성공한 호출이 있으면 다시 센다. 한 엔드포인트만 계속 실패하는 경우는 멈추지 않고 `partial`로 끝난다.
- 멈춘 수집은 그때까지 받은 것이 있어도 실패다. CSV를 쓰지 않고 종료 코드 1로 끝난다.
- 받은 것이 하나도 없는 수집도 실패다. 모든 호출이 빈 응답으로 온 경우(`garmin every call came back empty`)도 그렇다.

## 수집 창

- 평소에는 오늘까지 3일을 받는다. 어제와 그제의 값이 뒤늦게 바뀌는 것을 따라가기 위해서다.
- **CSV의 마지막 날이 그보다 오래됐으면 창을 그날까지 넓힌다**(`garmin window widened days=3->6 …`). 수집이 닷새 멈췄다가 돌아오면 그 닷새가 빈 날로 남지 않는다. 4일 이상이 되면 보호 병합으로 받는다. 풀지 못하는 비공개 기록은 이때 새로 만들지 않는다(아래 "비공개 기록의 수집과 저장").
- 스스로 넓히는 것은 30일까지다. 그보다 오래 멈췄으면 `garmin gap not covered days=N` 경고가 남는다. 그 앞의 날은 backfill([`README.md`](../README.md))로 받는다.
- 끝 날짜(`end_date`)를 준 실행은 과거 구간을 다시 받는 것이라 넓히지 않는다.

## CSV (`data/daily_metrics.csv`)

하루 한 행(KST 날짜)이다. 마지막 행은 아직 끝나지 않은 오늘이다.

`VAULT_ME_KEY`가 있으면(워크플로는 항상) 이 CSV를 평문으로 쓰지 않고 봉투 v2로 감싸 `data/daily_metrics.enc.json`에 둔다. 경로는 `--output-csv-enc`이고, 주지 않으면 `--output-csv` 옆의 `.enc.json`이다. 아래 내용은 풀었을 때의 CSV다.

| 컬럼 | 원천 | 비고 |
|---|---|---|
| `weight_kg`, `weight_measure_count`, `visceral_fat`, `body_fat_percent` | `get_body_composition` | |
| `muscle_mass_kg` | 같음 | 근육량(kg)이다. Garmin은 g으로 준다. 10~150kg 밖의 값은 버린다. 이 칸이 생기기(2026-12-03) 전의 날짜는 수집이 범위 조회(60일씩)로 한 번 채운다. 수집 창 밖에서 체지방은 있는데 근육량이 없는 날이 근육량이 있는 날보다 많을 때만 돌고, 조회가 하나라도 실패하면 아무것도 쓰지 않고 다음 실행이 다시 한다. 결과는 `garmin muscle backfill` 주석에 남고 수집 통계(`sync.calls`)에는 넣지 않는다. |
| `metabolic_age` | 같음 | Garmin은 나이를 ms 길이(나이 × 31,556,926,000ms, 1년 = 365.2422일)로 준다. 그 배수일 때만 나이로 바꾼다. 세 단위 값도 받는다. |
| `steps` | `get_stats` | |
| `resting_hr` | `get_heart_rates` → `get_sleep_data` → `get_stats` 중 처음 값 | |
| `sleep_hours`, `sleep_score` | `get_sleep_data`(`dailySleepDTO`) | 밤에 기기를 찬 날만 있다. |
| `activity_count`, `exercise_minutes`, `exercise_calories`, `exercise_source` | 활동(`get_activities_fordate`, 실패하면 `get_activities_by_date`) | 활동이 없는 날은 일일 요약의 강도 운동 시간(보통+격렬, 실제 분)과 하루 활동 칼로리를 쓰고 `exercise_source=intensity`로 적는다. |
| `training_load_acute` | `get_training_readiness` → `get_training_status` | 그날 항목만 쓴다. 이 계정에는 데이터가 없다(2026-11-25 확인). `config.json`의 `features.trainingEndpoints`를 `false`로 두면 이 두 호출을 하지 않고 칸의 기존 값을 그대로 둔다. |

활동 조회:
- `get_activities_fordate`는 게이트웨이 응답이다. `ActivitiesForDay`의 `successful`이 거짓이거나 `statusCode`가 400 이상이면 HTTP가 200이어도 실패로 센다.
- CSV에 활동이 있던 날인데 빈 목록이 오면 `get_activities_by_date`로 한 번 더 확인한다. 두 경로가 모두 빈 목록일 때만 0건으로 본다.

병합 규칙:
- 원천 호출이 실패한 필드는 기존 값을 유지한다. 급성 훈련 부하는 두 호출 중 하나라도 실패했고 값을 얻지 못했으면 실패로 본다.
- 호출이 성공했는데 값이 없으면 비운다.
- 핵심 필드가 한꺼번에 비면 일시적인 빈 응답으로 보고 기존 행을 유지한다. 그런 날은 `garmin kept days=N` 경고와 요약의 `sync.keptDays`에 남는다.
- 4일 이상을 다시 받을 때(보호 병합)는 값이 있던 칸을 비우거나 0으로 만들지 않고, 활동 수와 체중 측정 횟수를 낮추지 않는다. 활동 수를 지킨 날은 운동 시간·칼로리·출처도 함께 지킨다.
- 병합은 행을 지우지 않는다.

CSV를 손으로 고쳤다면:
- 모든 행에 `YYYY-MM-DD` 날짜가 하나씩 있어야 한다. 헤더에 `date`가 없거나, 날짜가 비었거나 겹치거나 형식이 다르면 수집이 `garmin csv unreadable` 오류로 끝나고 아무것도 쓰지 않는다.
- BOM(Excel의 "CSV UTF-8", 메모장)과 헤더의 대소문자 차이는 받아들인다. 다시 쓸 때는 BOM 없이 쓴다.
- 요약은 `--skip-garmin`으로 다시 만들 수 있지만 커밋은 봇의 다음 수집에 맡긴다.

## 요약 (`data/summary.json`)과 소비자

| 소비자 | 읽는 곳 |
|---|---|
| 이 페이지 | 대부분: `current`, `rolling`, `predictions`(시나리오 `series` 포함), `goal`, `insight`, `predictionCI`, `modelDiagnostics`, `coverage`, `sync`, `series` |
| 개인 대시보드(`/dashboard.js`, `/dashboard-model.js`) | `tests/test_garmin_weight.py`의 `DASHBOARD_FIELDS`. 바꿀 때 그 목록과 `tests/test_dashboard_browser.py`의 픽스처를 함께 본다. |

- 요약의 키는 자료가 있을 때, 처음 며칠, 자료가 하나도 없을 때 모두 같다(값만 빈다). 테스트가 세 요약의 키를 맞춰 본다.
- 화면 코드가 읽는 필드는 테스트가 `app.js`·`enhancements.js`·`app.helpers.js`에서 직접 뽑아 요약에 있는지 본다. 화면에서 새 필드를 읽기 시작하면 요약(빈 요약 포함)에도 있어야 테스트가 통과한다.
- 요약을 만들 때는 오늘 날짜를 넘긴다(`build_summary(..., today=)`). 오늘 행은 7일 집계와 측정률에서 빠진다. 오늘 행이 없는 CSV에서는 마지막 행이 완료된 날로 들어간다.

주요 블록:

- **`sync`**: 마지막 수집의 상태다.
  - `status`(ok/partial/failed), `auth`, `lastAttemptAt`, `lastSuccessAt`, 호출 집계, `failedEndpoints`, `days`·`endDate`(받은 창), `keptDays`가 있다.
  - `lastSuccessAt`은 오늘까지의 자료를 마지막으로 받은 시각이다. 과거 구간만 다시 받은 실행(backfill)은 성공해도 이 값을 바꾸지 않는다. `lastAttemptAt`과 나머지 필드는 마지막 실행의 것이다.
  - `keptDays`는 핵심 필드가 모두 빈 응답이라 기존 행을 그대로 둔 날이다.
  - 화면의 동기화 표시는 `lastSuccessAt` 기준이고, 24시간이 지나면 경고 색이 된다.
- **`coverage`**: 최근 30일 측정률이다. 완료된 날만 세고 오늘 행은 넣지 않는다.
  - `windowStart`~`windowEnd`가 센 창이다. 화면의 측정 점은 이 날짜들을 그린다.
  - `modelDiagnostics.coverage`와 `modelDiagnostics.dataQuality`(`recentMeasuredDays`, `recentCoveragePct`)도 같은 창을 센다. 세 곳의 숫자가 같아야 한다.
  - `dataQuality.limitedDates`는 추세에서 0.8kg 넘게 벗어나 추세에 일부만 반영한 측정의 날짜다(아래 "모델에 대해 알아 둘 것"). 차트가 속이 빈 점으로 그린다. `outlierCandidates`는 그중 최근 `outlierWindowDays`(60)일 안의 건수다.
  - `dataQuality.implausibleWeights`는 CSV에 있지만 체중으로 볼 수 없어(30~250kg 밖) 모델에 넣지 않은 값의 수다. 평소에는 0이다.
- **`predictionCI`**: 80% 구간이다. `series`는 1~12주의 중심값과 위아래 값이고, 중심은 예측선과 같다.
  - 반폭은 주마다 운영 모델의 과거 오차(|실측 − 예측|)의 80분위다. 과거 예측의 80%가 그 폭 안에 들었다는 뜻이다. 12주를 모두 따로 평가한다.
  - 그 주의 과거 오차가 20개에 못 미치면, 오차가 충분한 가장 가까운 앞 주의 반폭을 √(주 비)로 늘린다. 그런 주가 하나도 없으면(이력이 짧다) 1.28 × 잔차 표준편차 × √주를 쓴다. 반폭은 주가 갈수록 줄지 않는다.
  - `hitRate`는 기준 시점마다 그때의 자료로 구간을 다시 만들어 잰 적중률이고 화면이 쓰는 네 기간(7·14·28·84일)만 있다. 12주 전체는 `modelDiagnostics.ciCalibration`에 있다.
- **`insight`**: 상태별 안내 문구다. 체중은 화면의 다른 곳처럼 소수 첫째 자리까지 쓴다. 첫 줄의 "오늘 Xkg"는 그 체중이 요약의 마지막 날에 잰 것일 때만 쓴다. 아니면 "최근 측정(월/일) Xkg"이다. 마지막 체중 측정 뒤 3일이 넘으면 `stale`이 참이고, 첫 줄이 측정이 끊겼다는 것을 말한다. 그때는 추세가 "변하지 않고 있다"는 문장을 쓰지 않는다(측정이 없는 날의 추세는 앞 값을 그대로 잇는다).
- **`plateau`**: 추세가 14일 동안 평평한지다. 14일 창 양 끝의 변화와 창 끝 7일의 기울기가 모두 주 0.05kg 미만이어야 한다. 양 끝만 보면 내려갔다 올라온 구간도 평평이 된다. 화면은 이 블록을 직접 읽지 않고 `insight`의 문구로 본다. 판정은 마지막 체중 측정일까지만 본다. 측정이 없는 날은 추세가 앞 값을 이어 평평해 보이므로, 그 날들을 세면 측정 공백이 정체로 나온다(2026-12-03에 고쳤다). 기간도 마지막 측정일에서 끝난다. 화면의 주간 감량률 패널이 쓰는 정체 기준([`page.md`](page.md))과는 다른 규칙이다.
- **`current.muscleMassKg`, `current.muscleMassDelta30d`, `series.muscleMass`**: 근육량의 최근 값, 30일 변화, 잰 날만 담은 시계열이다. 체중계가 보내지 않으면 `null`과 빈 목록이다.
- **`rolling.lossRateDetail`**: 감량률(kg/주, 양수 = 감량)이다.
  - `blended`는 화면의 주간 변화와 인사이트가 쓰는 감량률이다. 기본 방식(비율 감쇠)에서는 모든 기간의 예측과 목표 도달일도 이것을 쓰고, 이름과 달리 최근 21일 추세에 가중치를 준 감량률이다(`rateSource: recency_weighted_ratio`). 레거시 모드이거나 최근 가중 감량률을 낼 수 없으면 3/7/14/28일 기울기를 섞은 혼합 감량률이고, 레거시 모드에서는 4주까지의 예측이 쓴다.
  - `longRangeRate`는 28일과 56일 기울기(`longRangeSlopes`)의 평균인 느린 감량률이다. 레거시 모드의 12주 값과 목표 도달일만 쓴다. 기본 방식에서도 값은 요약에 들어가지만 예측에는 쓰지 않는다. 56일 창에 점이 28개에 못 미치면 28일 기울기만 쓴다.
  - `longRangeApplied`는 느린 감량률을 썼는지다. 기본 방식에서는 늘 거짓이다. 레거시 모드에서 거짓이면(기능을 껐거나 이력이 짧다) 모든 기간이 혼합 감량률이다.
- **`predictions.scenarios.<낙관|기본|신중>.series`**: 0~12주 13점과 80% 구간이다. 카드 값은 이 시계열의 마지막 점이다. `effectiveWeeklyLossKg`는 그 시나리오의 감량률이다. 기본 방식에서는 `blended`에 시나리오 배율을 곱한 값이고 `longRangeWeeklyLossKg`는 `null`이다. 레거시 모드에서는 두 감량률이 모두 있고, 시나리오의 가감분을 두 쪽에 똑같이 더한다.
- **`goal`**: `etaStatus`는 `reached`/`date`/`beyond`/`no_loss`/`unknown`이다. ETA는 예측 곡선이 `목표 + etaToleranceKg`에 처음 닿는 날이고, 최대 104주까지 계산한다. 곡선이 닿지 않을 때 예측에 쓴 감량률(레거시 모드에서는 느린 감량률)이 감량이면 `beyond`, 아니면 `no_loss`다. 느린 감량률을 쓴 요약(`longRangeApplied`)에서만, 도달일이 없거나 주간 변화와 어긋나면 화면이 "4~8주 추세 기준"이라고 적는다.
- **`modelDiagnostics`**:
  - `confidence`: 최근 측정과 2주 예측 오차로 매기는 등급이다(0~6점: 측정률 0~3, 일별 변동 0~1, 14일 MAE 0~2). 측정률 점수는 30일 중 20일·22일·24일에서 한 단계씩 오른다. 3개월 값의 품질은 보지 않는다.
  - `longRange`: 84일 예측이 "변화 없음"보다 나은지다. `status`는 `ok`/`worse_than_flat`/`unverified`(표본 부족)다. `ok`가 아니면 화면이 3개월 값(시나리오 안내 문구)과 목표 도달일의 세부(예상 체중 카드)에 "장기 참고용"을 붙이고, 개인 대시보드도 그렇게 적는다.
  - `trend.direction`: 추세 배지다. 7일 기울기로 정한다. 주간 변화·인사이트·예측·ETA는 최근 가중 감량률을 쓰므로 서로 다른 방향을 가리키는 날이 있다(아래 "모델에 대해 알아 둘 것").
  - `backtest`: 운영 모델의 7/14/28/84일 성적이다.
  - `backtestSampleCounts`: 모든 모델이 공유하는 표본 수다.
  - `modelAudit`: 섀도 후보의 성적이다. 화면용 필드만 담는다.
  - `selectedModel`: 섀도 게이트 결과(`shadow_leader`/`no_change`)다. 예측에는 쓰지 않는다. 후보별 판정과 기준은 `model_audit.py`의 출력에만 있다.
  - `trendWindows`: 화면의 7/14/28일 추세다. `rolling.lossRateDetail.windowSlopes`와 같은 값이다.
  - `ciCalibration`: 시점별로 재현한 80% 구간 적중률이다. 1~12주가 모두 있다(`7d`~`84d`).

## 모델에 대해 알아 둘 것

- **운영 모델(2026-12-12~): 비율 기반 감쇠 예측(`features.ratioDampingForecast = true`, 기본 켜짐).**
  - 최근 21일 EWMA 점에 지수 가중치(반감기 9일)를 준 가중 선형 회귀로 주간 감량 비율 $r$을 구하고, 매주 대사 적응 감쇠 계수 $\gamma$(기본 `0.97`, `[0.90, 0.999]` 클램프)를 곱해 $W_t = W_{t-1} \cdot (1 - r \cdot \gamma^{t-1})$로 예측한다.
  - `doseChangeDate`가 최근 14일 이내이고 변경 후 유효 EWMA 점이 4개 이상이면 변경 전 관측치 가중치에 `0.25` 배율을 적용해 증량 직후 페이스를 빠르게 반영한다.
  - 시나리오는 감량 페이스 기반 3종이다: **낙관**(1.2배, 주당 체중 1.0% 건강 상한 캡), **기본**(1.0배), **신중**(0.55배). 최근 감량률이 이미 주 1.0% 이상이면 낙관은 기본과 같다. 그래서 줄고 있을 때 낙관이 기본보다 느려지지 않는다.
  - 기존 목표-수렴 감쇠 모델(`legacy_target_decay`)은 섀도 후보로 동일 표본에서 함께 백테스트되며, `features.ratioDampingForecast: false`로 언제든 롤백할 수 있다.
- 이미 목표 이하인데 감량 중이면 지금 체중을 유지한다고 본다(직선으로 계속 내려가지 않는다). `targetWeightKg`는 하한 캡과 목표 도달일(ETA) 기준선으로 작동한다.
- 처음 약 13일은 감량률을 정할 수 없어 예측이 평평하고, 목표 도달일은 "계산 불가"(`etaStatus: unknown`)다.
- **체성분 시계열(`series.bodyComposition`)**: 체지방률·근육량 실측일은 그대로 기록하고, 최초 측정 이후 공백일은 직전 최대 5회 비율 이동평균 × 해당일 EWMA로 보간(`estimated: true`)한다. 화면의 "빠진 체중의 구성"과 체성분 2라인 차트가 이 시계열을 사용한다. (미사용 `series.ma14`는 2026-12-14에 요약에서 제거했다.)
- **레거시 모드(`features.ratioDampingForecast: false`)**: 4주까지는 혼합 감량률, 12주부터는 느린 감량률(28일·56일 기울기 평균, `features.slowLongRangeRate`)을 쓰는 목표-수렴 감쇠 곡선을 사용한다.
- 84일 예측은 "변화 없음"과 비교해 `modelDiagnostics.longRange`로 검증하며, `ok`가 아니면 3개월 값과 목표 도달일에 "장기 참고용"을 붙인다.
- 섀도 후보가 게이트를 통과해도 운영 모델은 자동으로 바뀌지 않는다. 게이트는 후보의 |bias|가 운영 모델보다 0.02kg 넘게 크면 막는다(`SHADOW_GATE`).
- **추세(EWMA)는 크게 벗어난 측정을 일부만 반영한다(화면의 "크게 벗어난 날").** 측정이 추세에서 0.8kg 넘게 벗어나 있으면 0.8kg만 벗어난 것으로 보고 반영한다(λ = 0.1이므로 추세는 측정 한 번에 0.08kg까지만 움직인다). 같은 방향으로 세 번 연속 벗어나면 실제 변화로 보고 세 번째 측정부터 그대로 반영한다.
- 체중으로 볼 수 없는 값(30~250kg 밖, NaN, 무한대)은 수집할 때 저장하지 않는다. CSV를 손으로 고치다 들어간 그런 값은 CSV에는 남기고 모델에는 넣지 않는다.
- **추세 배지와 주간 변화는 기준이 다르다.** 배지("감량 중"/"체중 증가 중"/"유지")는 최근 7일 기울기이고, 주간 변화·예측·ETA·인사이트는 최근 가중 감량률(또는 레거시 혼합 감량률)이다.

## 비공개 기록의 수집과 저장

Garmin 캘린더의 **메모**를 암호화해 `data/private.enc.json`에 둔다. 화면에서 하는 일은 [`page.md`](page.md)의 "비공개 기록"에 있다.

- **키:** GitHub secret `VAULT_ME_KEY`([`README.md`](../README.md)의 "시크릿"). 체중 자료와 같은 `me` 범위 키로 봉투 v2를 쓴다. 키가 없으면 이 단계를 건너뛴다. 화면에서는 `me` 범위를 여는 코드(잠금 공용 모듈의 열쇠 칸)를 넣는다. 키 자체를 넣지 않는다.
- **예전 형식(v1):** 비밀번호(`PRIVATE_LOG_KEY`) + PBKDF2로 암호화하던 형식이다. 수집은 v1 파일을 만나면 `PRIVATE_LOG_KEY`가 있을 때만 읽어 v2로 옮기고, 없으면 손대지 않는다(`unreadable`). 지금 파일은 v2라 이 경로를 쓰지 않는다. 화면에서는 비밀번호로 여는 길을 뺐다(2026-12-22). v1 파일은 화면에서 열리지 않는다. `VAULT_ME_KEY` 없이 `PRIVATE_LOG_KEY`만 주고 수집하면 지금도 v1로 쓰므로 그렇게 돌리지 않는다.
- **무엇을 읽나:** 캘린더의 메모 전체다(제목으로 고르지 않는다. 고를 제목을 공개 파일에 적지 않기 위해서다). 보통 실행은 이번 달과 지난달을 다시 읽고, backfill은 수집 창의 달까지 읽는다. 다시 읽은 달에서 지우거나 옮긴 메모는 파일에서도 빠지거나 옮겨진다. 못 읽은 달과 더 오래된 메모는 앞 파일의 것을 잇는다. 목록에는 내용이 없어 메모마다 한 번 더 호출한다.
- **빈 월 응답:** 앞 파일에 메모가 있던 달인데 목록이 통째로 비었거나 없으면 일시적인 빈 응답으로 보고, 앞의 메모를 지키고 그 달을 실패로 센다. 메모가 아닌 항목(체중, 활동 등)이 하나라도 오면 정상 응답이다. 한계: 메모 말고 다른 항목이 없던 달에서 메모를 모두 지우면 빈 응답과 구별할 수 없어 지운 메모가 남고, 그 달을 다시 읽는 동안 `partial`이 된다. 메모가 하나뿐이던 달도 그렇다.
- **공개로 남는 것:** 암호문, 그 파일이 언제 바뀌었는지, 실행 주석의 상태 한 단어(`updated`, `unchanged`, `partial`, `failed`, `unreadable`, `skipped`)뿐이다. 요약의 `sync` 블록에는 캘린더 호출을 넣지 않는다. 평문은 PAD_BLOCK(512바이트) 단위로 채워 메모 한두 개의 차이가 크기로 드러나지 않는다. 내용이 같으면 파일을 다시 쓰지 않는다. `partial`은 못 읽은 달이나 메모가 있다는 뜻이고, 그때 내용이 같아도 `unchanged`로 적지 않는다.
- **형식:** 봉투 v2(AES-256-GCM, 범위 `me`, 사이트 경로를 AAD로 묶음). `scripts/private_log.py`(`scripts/vault_envelope.py`)가 쓰고 `private-log.js`가 `window.Vault`로 푼다. 형식은 `vault/README.md`를 따른다. v1을 읽는 파이썬 코드는 `tests/fixtures/garmin_private_log.json`으로 확인한다.
- **한계:** 암호문은 git 기록에 영원히 남으므로 보호는 `me` 범위를 여는 코드의 강도가 전부다(`vault/README.md`의 "지키는 것과 지키지 못하는 것"). 사람마다 권한을 나눌 수 없다.
- **키가 바뀌었을 때:** 순서는 아래 "키 바꾸기"다. 거기서 이 파일을 다시 잠그지 않았으면 보통 실행은 앞 파일을 풀지 못해 손대지 않는다(`unreadable`). `backfill_days`를 4 이상으로 주고 한 번 돌리면 그 창의 달로 새로 만든다. 수집이 멈췄던 탓에 창이 저절로 넓어진 실행은 새로 만들지 않는다. 창보다 오래된 메모는 그때 빠지므로, 기록 전체를 덮는 창으로 돌린다. 예전 커밋의 파일은 예전 키로 계속 풀린다.

## 키 바꾸기

`me` 범위 키가 새어 나갔을 때 한다. 코드만 바꾸는 것은 `vault/README.md`의 "코드를 바꿀 때"다. `rotate`는 `vault/`의 묶음과 목록만 다시 잠근다. **이 앱의 자료(`config.json`, `inbody.enc.json`, feeds의 `daily_metrics.enc.json`과 `private.enc.json`)는 예전 키에 그대로 남으므로 직접 다시 잠근다.** 빠뜨리면 수집이 `garmin config unreadable`이나 `garmin csv unreadable`로 처음에 멈추고 아무것도 쓰지 않는다.

1. feeds에서 `garmin weight sync`를 잠시 끈다(Actions에서 Disable workflow). 끝날 때까지 새 암호문이 예전 키로 쌓이지 않게 한다.
2. **바꾸기 전에** 예전 키로 네 파일을 저장소 밖에 푼다. `rotate`가 범위 키 파일의 예전 키를 덮어쓰므로 순서를 바꾸면 안 된다. 범위 키 파일도 따로 복사해 둔다. feeds의 두 파일은 `data` 브랜치에서 `/tmp/gw/`에 받아 둔다. `VAULT_ME_KEY`는 예전 키다.

   ```sh
   python - /tmp/gw <<'PY'
   import json, pathlib, sys
   sys.path.insert(0, "garmin-weight/scripts")
   import vault_envelope as vault
   key, _ = vault.load_me_key_from_env()
   work = pathlib.Path(sys.argv[1])
   out = work / "plain"
   out.mkdir(parents=True, exist_ok=True)
   for path, name in (("garmin-weight/config.json", "garmin-weight/config.json"),
                      ("garmin-weight/inbody.enc.json", "garmin-weight/inbody.enc.json"),
                      (work / "daily_metrics.enc.json", "garmin-weight/data/daily_metrics.enc.json"),
                      (work / "private.enc.json", "garmin-weight/data/private.enc.json")):
       envelope = json.loads(pathlib.Path(path).read_text(encoding="utf-8"))
       plain = vault.decrypt_envelope(key, envelope, name=name)
       (out / pathlib.Path(name).name).write_text(json.dumps(plain, ensure_ascii=False), encoding="utf-8")
   PY
   ```

3. 키를 바꾸고, 도구가 알려 주는 `slot add`로 칸을 다시 만든다.

   ```sh
   node scripts/vault_seal.mjs rotate --scope me
   ```

4. 네 파일을 새 키로 다시 잠그고 확인한다. `me/dose/auth.enc.json`이 있으면 함께 다시 봉인한다([`note-input.md`](note-input.md)). 뒤의 두 파일은 이 저장소의 `garmin-weight/data/`에 생기므로 feeds로 옮기고 여기에는 커밋하지 않는다.

   ```sh
   node scripts/vault_seal.mjs data --scope me --out garmin-weight/config.json /tmp/gw/plain/config.json
   node scripts/vault_seal.mjs data --scope me --out garmin-weight/inbody.enc.json /tmp/gw/plain/inbody.enc.json
   mkdir -p garmin-weight/data
   node scripts/vault_seal.mjs data --scope me --out garmin-weight/data/daily_metrics.enc.json /tmp/gw/plain/daily_metrics.enc.json
   node scripts/vault_seal.mjs data --scope me --out garmin-weight/data/private.enc.json /tmp/gw/plain/private.enc.json
   node scripts/vault_seal.mjs verify garmin-weight/config.json garmin-weight/inbody.enc.json \
     garmin-weight/data/daily_metrics.enc.json garmin-weight/data/private.enc.json
   ```

5. feeds의 `data` 브랜치에 두 파일을 커밋하고, feeds의 시크릿 `VAULT_ME_KEY`(범위 키 파일의 새 `me` 키)와 `VAULT_ME_KID`(새 번호)를 함께 바꾼 뒤 수집을 다시 켠다.
6. 이 저장소의 `vault/`, `config.json`, `inbody.enc.json`을 커밋해 푸시한다. `config.json`이 바뀌었으므로 resync가 수집을 깨우고, 요약이 새 키로 다시 나온다. 그때까지 페이지는 잠금이 바뀌었다고 안내한다. 이전 요약은 새 키로 풀 수 없어 `sync`의 앞 기록(`lastSuccessAt`)만 이어지지 않는다.
7. `/tmp/gw/plain`과 복사해 둔 예전 키 파일을 지운다. 이미 올라간 예전 암호문은 예전 키로 계속 풀린다.
