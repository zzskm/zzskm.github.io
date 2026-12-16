# garmin-weight

Garmin Connect에서 하루 집계(체중·체성분·걸음·심박·수면·활동)를 받아 `data/daily_metrics.enc.json`(Vault v2 암호화; 미설정 시 `data/daily_metrics.csv`)에 쌓는다. 그 데이터로 추세·예측·진단을 담은 `data/summary.json`을 만들고, 이 폴더의 정적 페이지(GitHub Pages)와 루트의 개인 대시보드가 그 요약을 읽는다.

**2026-12-09부터 수집은 [`zzskm/feeds`](https://github.com/zzskm/feeds)에서 돈다.** 코드(`scripts/`)·설정(`config.json`)·테스트는 이 저장소에 그대로 있고, feeds의 `garmin_weight_sync.yml`이 이 저장소 `main`을 받아 실행한다. 결과(`data/`의 세 파일)는 feeds `data` 브랜치의 `garmin-weight/data/`에 커밋되고 `/feeds/garmin-weight/data/`로 나간다. 이 문서의 `data/…`는 그 폴더다. 페이지는 같은 출처의 그 주소를 읽고, 복호화 이름(`garmin-weight/data/summary.json` 등)은 옮기기 전과 같다. 옮긴 까닭: 실행마다 새 IV로 다시 쓴 암호문이 이 저장소 `main`의 이력에 줄일 수 없이 쌓였다(feeds `data`는 주 1회 squash).

## 흐름

| 단계 | 파일 | 하는 일 |
|---|---|---|
| 수집 | `scripts/sync_garmin.py` | garminconnect로 로그인해 최근 N일(평소 3일)을 받고 CSV와 필드 단위로 병합한다. 이어서 요약을 만든다. 수집이 며칠 멈췄다가 돌아오면 그 사이의 날까지 받는다. |
| 모델 | `scripts/sync_modeling.py` | EWMA 추세, 감량률, 감쇠 곡선 예측, 시나리오, 백테스트(모든 모델 같은 표본), 신뢰구간, 인사이트를 계산한다. |
| 보조 | `scripts/kalman_predictor.py`, `scripts/model_audit.py` | Kalman 섀도 후보, 오프라인 감사(요약과 같은 코드 경로). |
| 화면 | `index.html`, `app.js`, `app.helpers.js`, `enhancements.js`, `private-log.js`, `style.css`, `tokens.css`, `sw.js` | 요약을 읽어 그린다. `private-log.js`는 비공개 기록을 풀고, 서비스 워커는 오프라인을 맡는다. |
| 공용 계산 | `dose-trend.js` | 용량 구간별 체중 변화를 계산한다. 이 페이지와 개인 대시보드가 같은 파일을 쓴다. DOM을 쓰지 않고 다른 파일에도 기대지 않는다. |

## 워크플로

| 워크플로 | 언제 | 하는 일 |
|---|---|---|
| `garmin weight sync` (**zzskm/feeds**) | 매일 00:41, 06:41, 09:41, 12:11 KST, 수동 실행, 아래 resync | 이 저장소 `main`의 코드로 수집 → feeds `data` 브랜치에 커밋(feeds `main`의 실행에서만). 아침에 잰 체중이 그날 오전에 나오도록 06:41과 12:11을 더했다(2026-12-03). 수집 코드가 바뀌면 푸시로 한 번 돌아 요약을 새 코드로 다시 만든다. 수집이 실패하면 커밋하지 않고 실패로 끝난다(실패 알림). 실패는 받은 것이 하나도 없는 수집(모든 호출이 실패했거나 빈 응답), 중간에 멈춤(첫 429 또는 연속 실패 5건), Garmin이 응답하지 않아 토큰 로그인을 못 한 경우다. 커밋은 수집 스텝의 결과만 본다. 수집 뒤의 뒷정리가 실패해도 받은 데이터는 커밋한다. |
| `garmin weight resync` | `main`에 수집 코드(`scripts/**`)·`config.json`·`requirements.txt`·`security-constraints.txt`·이 워크플로가 푸시될 때, 수동 | feeds의 `garmin weight sync`를 `workflow_dispatch`로 한 번 깨운다. 시크릿 `FEEDS_DISPATCH_TOKEN`(feeds만 고른 fine-grained 토큰, Actions: Read and write)이 없으면 알림만 남기고, 다음 예약 실행이 반영한다. |
| `garmin weight probe` | `garmin-probe/**` 브랜치 푸시, 수동 실행 | `--dry-run`으로 받아 보기만 한다. 결과(건수·상태·키와 타입만, 값 없음)는 그 브랜치의 `probe-results/`에 커밋된다. |
| `garmin weight tests` | 코드·테스트·워크플로 변경 | 단위 테스트(probe·resync 워크플로의 셸 스텝을 떼어 bash로 돌리는 테스트 포함. 수집 워크플로의 스텝 테스트는 feeds의 `tests/test_garmin_sync_workflow.py`), 고정한 garminconnect의 메서드 검사, 브라우저 테스트, 서비스 워커 테스트. |

## 시크릿

수집용 네 개(`GARMIN_EMAIL`, `GARMIN_PASSWORD`, `GARMIN_TOKENS`, `VAULT_ME_KEY`, 필요하면 `VAULT_ME_KID`)는 **zzskm/feeds**에 둔다. 이 저장소에는 probe가 쓰는 `GARMIN_EMAIL`, `GARMIN_PASSWORD`, `GARMIN_TOKENS`와 resync의 `FEEDS_DISPATCH_TOKEN`만 둔다. `VAULT_ME_KEY`는 이 저장소의 워크플로가 쓰지 않는다.

| 이름 | 필수 | 내용 |
|---|---|---|
| `GARMIN_EMAIL`, `GARMIN_PASSWORD` | 예 | 비밀번호 로그인. 토큰 캐시가 없거나 거부될 때의 대체 경로라 항상 있어야 한다. |
| `GARMIN_TOKENS` | 권장 | **토큰 캐시 암호화 키다(Garmin 토큰이 아니다).** 이름은 예전 것을 그대로 쓴다. 워크플로 셸 스텝만 읽고 Python에는 넘기지 않는다. 비우면 매번 비밀번호로 로그인한다. 바꾸거나 지우면 기존 캐시를 풀지 못해 한 번 비밀번호로 로그인한 뒤 새 키로 다시 저장한다. 새 값은 `openssl rand -base64 32`로 만든다. |
| `VAULT_ME_KEY` | 예 | 잠금 공용 모듈(`vault/README.md`)의 `me` 범위 키(base64 32바이트). 로컬 범위 키 파일의 `me` 키와 같은 값이다. 수집은 이 키로 `config.json`을 풀고 `data/daily_metrics.enc.json`, `data/summary.json`, `data/private.enc.json`을 봉투 v2로 쓴다. 없으면 암호화된 `config.json`을 읽지 못해 수집이 실패한다. |
| `VAULT_ME_KID` | 아니오 | 위 키의 번호. 비우면 `1`이다. `vault_seal.mjs rotate`로 `me` 범위 키를 바꾸면 새 번호와 새 키를 함께 넣는다. |

`GARMIN_DOSE_KEY`(예전 비공개 기록 비밀번호, 봉투 v1)는 더 쓰지 않는다. 남은 v1 파일이 없어서 워크플로도 넘기지 않는다. 로컬에서 v1 파일을 옮겨야 할 때만 `PRIVATE_LOG_KEY` 환경 변수로 준다.

`GARMIN_IS_CN`(중국 계정이면 `true`)은 스크립트가 읽는 환경 변수다. 워크플로는 넘기지 않으므로 로컬 실행에서만 쓸 수 있다. 워크플로에서 쓰려면 수집 스텝의 `env`에 추가해야 한다.

### 토큰 캐시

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

### MFA

지원하지 않는다. 계정에 MFA를 켜면, 토큰이 살아 있는 동안은 수집이 되지만 토큰이 거부되는 순간 비밀번호 로그인이 막힌다. 그러면 수집이 실패로 끝나고 실패 알림이 온다. 켜야 한다면 그때 로그인 방식을 따로 설계해야 한다.

## 로컬 실행

저장소의 `config.json`과 일별 자료는 봉인돼 있다. 요약 다시 만들기와 모델 감사는 `VAULT_ME_KEY`(me 범위 키, base64)를 환경 변수로 줘야 읽는다. 받아 보기(`--dry-run`)는 키 없이 기본 설정과 빈 이력으로 돈다(probe 워크플로도 키를 받지 않는다).

```sh
# 요약만 다시 만들기(CSV는 그대로). 커밋하지 말 것: 데이터 파일은 봇만 커밋한다.
python garmin-weight/scripts/sync_garmin.py --skip-garmin --output-summary /tmp/summary.json

# 받아 보기만(파일을 쓰지 않음). GARMIN_EMAIL/GARMIN_PASSWORD 필요, 루트의 requirements.txt 설치 필요
# (garminconnect 0.3.20과 그 의존성 전체를 버전까지 고정해 둔 목록이다).
python garmin-weight/scripts/sync_garmin.py --dry-run --backfill-days 3 --stats-output /tmp/probe.json
python garmin-weight/scripts/sync_garmin.py --dry-run --probe-dates 2026-11-19,2026-09-27 --stats-output /tmp/probe.json

# 모델 감사(요약과 같은 숫자, 전체 통계). regimes에 감량 추세일 때와 그 밖으로 나눈 성적이 있다.
# 봉인된 이력(daily_metrics.enc.json)을 VAULT_ME_KEY로 푼다. 출력은 개인 자료의 통계이므로 저장소 밖에 둔다.
python garmin-weight/scripts/model_audit.py --output /tmp/audit.json

# 테스트
PYTHONUTF8=1 python -m unittest discover -s tests -p 'test_garmin*.py'
node --test tests/garmin_weight_sw.test.mjs tests/garmin_weight_helpers.test.mjs tests/garmin_weight_private_log.test.mjs tests/garmin_weight_dose_trend.test.mjs
# 브라우저 테스트(Playwright + 시스템 Chrome). 브라우저가 없으면 건너뛴다. 뒤의 것은 서비스 워커 수명 주기(약 40초)다.
BROWSER_EXECUTABLE="C:/Program Files/Google/Chrome/Application/chrome.exe" GARMIN_REQUIRE_BROWSER_TESTS=1 \
  python -m unittest tests.test_garmin_weight_browser tests.test_garmin_weight_sw_browser

# 실제 garminconnect로 도는 테스트. requirements.txt를 설치한 환경에서만 돈다(없으면 건너뛴다).
GARMIN_REQUIRE_LIBRARY_TESTS=1 python -m unittest tests.test_garmin_library
```

Garmin 호출을 바꿨으면 로컬 성공만 믿지 말고 probe 브랜치로 러너에서 확인한다. 결과는 `git fetch`로 읽고 브랜치를 지운다.

CI의 테스트 스텝은 `tests/garmin_weight_ci.sh`로 돈다. 실패하면 실패한 테스트의 이름이 실행 주석으로 남는다. 실행 로그는 로그인해야 볼 수 있지만 주석은 공개 API로 읽을 수 있다.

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
- **CSV의 마지막 날이 그보다 오래됐으면 창을 그날까지 넓힌다**(`garmin window widened days=3->6 …`). 수집이 닷새 멈췄다가 돌아오면 그 닷새가 빈 날로 남지 않는다. 4일 이상이 되면 보호 병합으로 받는다.
- 스스로 넓히는 것은 30일까지다. 그보다 오래 멈췄으면 `garmin gap not covered days=N` 경고가 남는다. 그 앞의 날은 backfill로 받는다.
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
- **`insight`**: 상태별 안내 문구다. 첫 줄의 "오늘 Xkg"는 그 체중이 요약의 마지막 날에 잰 것일 때만 쓴다. 아니면 "최근 측정(월/일) Xkg"이다. 마지막 체중 측정 뒤 3일이 넘으면 `stale`이 참이고, 첫 줄이 측정이 끊겼다는 것을 말한다. 그때는 추세가 "변하지 않고 있다"는 문장을 쓰지 않는다(측정이 없는 날의 추세는 앞 값을 그대로 잇는다).
- **`plateau`**: 추세가 14일 동안 평평한지다. 14일 창 양 끝의 변화와 창 끝 7일의 기울기가 모두 주 0.05kg 미만이어야 한다. 양 끝만 보면 내려갔다 올라온 구간도 평평이 된다. 화면은 이 블록을 직접 읽지 않고 `insight`의 문구로 본다. 판정은 마지막 체중 측정일까지만 본다. 측정이 없는 날은 추세가 앞 값을 이어 평평해 보이므로, 그 날들을 세면 측정 공백이 정체로 나온다(2026-12-03에 고쳤다). 기간도 마지막 측정일에서 끝난다. 화면의 주간 감량률 패널이 쓰는 정체 기준(아래)과는 다른 규칙이다.
- **`current.muscleMassKg`, `current.muscleMassDelta30d`, `series.muscleMass`**: 근육량의 최근 값, 30일 변화, 잰 날만 담은 시계열이다. 체중계가 보내지 않으면 `null`과 빈 목록이다.
- **`rolling.lossRateDetail`**: 감량률(kg/주, 양수 = 감량)이다.
  - `blended`는 3/7/14/28일 기울기를 섞은 혼합 감량률이다. 화면의 주간 변화, 인사이트, 4주까지의 예측이 쓴다.
  - `longRangeRate`는 28일과 56일 기울기(`longRangeSlopes`)의 평균인 느린 감량률이다. 12주 값과 목표 도달일이 쓴다. 56일 창에 점이 28개에 못 미치면 28일 기울기만 쓴다.
  - `longRangeApplied`가 거짓이면(기능을 껐거나 이력이 짧다) 모든 기간이 혼합 감량률이다.
- **`predictions.scenarios.<낙관|기준|보수>.series`**: 0~12주 13점과 80% 구간이다. 카드 값은 이 시계열의 마지막 점이다. `effectiveWeeklyLossKg`와 `longRangeWeeklyLossKg`는 그 시나리오의 두 감량률이다(시나리오의 가감분을 두 쪽에 똑같이 더한다).
- **`goal`**: `etaStatus`는 `reached`/`date`/`beyond`/`no_loss`/`unknown`이다. ETA는 예측 곡선이 `목표 + etaToleranceKg`에 처음 닿는 날이고, 최대 104주까지 계산한다. 곡선이 닿지 않을 때 느린 감량률이 감량이면 `beyond`, 아니면 `no_loss`다. 도달일이 없거나 도달일이 주간 변화와 어긋나면 화면이 "최근 4~8주 추세 기준"이라고 적는다.
- **`modelDiagnostics`**:
  - `confidence`: 최근 측정과 2주 예측 오차로 매기는 등급이다(0~6점: 측정률 0~3, 일별 변동 0~1, 14일 MAE 0~2). 측정률 점수는 30일 중 20일·22일·24일에서 한 단계씩 오른다. 3개월 값의 품질은 보지 않는다.
  - `longRange`: 84일 예측이 "변화 없음"보다 나은지다. `status`는 `ok`/`worse_than_flat`/`unverified`(표본 부족)다. `ok`가 아니면 화면이 3개월 값(시나리오 안내 문구)과 목표 도달일의 세부(예상 체중 카드)에 "장기 추정"을 붙이고, 개인 대시보드도 그렇게 적는다.
  - `trend.direction`: 추세 배지다. 7일 기울기로 정한다. 주간 변화와 인사이트는 혼합 감량률을, 3개월 값과 ETA는 느린 감량률을 쓰므로 서로 다른 방향을 가리키는 날이 있다(아래 "모델에 대해 알아 둘 것").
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
  - 시나리오는 감량 페이스 기반 3종이다: **낙관**(1.2배, 주당 체중 1.0% 건강 상한 캡), **기준**(1.0배), **보수**(0.55배).
  - 기존 목표-수렴 감쇠 모델(`legacy_target_decay`)은 섀도 후보로 동일 표본에서 함께 백테스트되며, `features.ratioDampingForecast: false`로 언제든 롤백할 수 있다.
- 이미 목표 이하인데 감량 중이면 지금 체중을 유지한다고 본다(직선으로 계속 내려가지 않는다). `targetWeightKg`는 하한 캡과 목표 도달일(ETA) 기준선으로 작동한다.
- 처음 약 13일은 감량률을 정할 수 없어 예측이 평평하고, 목표 도달일은 "계산 불가"(`etaStatus: unknown`)다.
- **체성분 시계열(`series.bodyComposition`)**: 체지방률·근육량 실측일은 그대로 기록하고, 최초 측정 이후 공백일은 직전 최대 5회 비율 이동평균 × 해당일 EWMA로 보간(`estimated: true`)한다. 화면의 "빠진 체중의 구성"과 체성분 2라인 차트가 이 시계열을 사용한다. (미사용 `series.ma14`는 2026-12-14에 요약에서 제거했다.)
- **레거시 모드(`features.ratioDampingForecast: false`)**: 4주까지는 혼합 감량률, 12주부터는 느린 감량률(28일·56일 기울기 평균, `features.slowLongRangeRate`)을 쓰는 목표-수렴 감쇠 곡선을 사용한다.
- 84일 예측은 "변화 없음"과 비교해 `modelDiagnostics.longRange`로 검증하며, `ok`가 아니면 3개월 값과 목표 도달일에 "장기 추정"을 붙인다.
- 섀도 후보가 게이트를 통과해도 운영 모델은 자동으로 바뀌지 않는다. 게이트는 후보의 |bias|가 운영 모델보다 0.02kg 넘게 크면 막는다(`SHADOW_GATE`).
- **추세(EWMA)는 크게 벗어난 측정을 일부만 반영한다.** 측정이 추세에서 0.8kg 넘게 벗어나 있으면 0.8kg만 벗어난 것으로 보고 반영한다(λ = 0.1이므로 추세는 측정 한 번에 0.08kg까지만 움직인다). 같은 방향으로 세 번 연속 벗어나면 실제 변화로 보고 세 번째 측정부터 그대로 반영한다.
- 체중으로 볼 수 없는 값(30~250kg 밖, NaN, 무한대)은 수집할 때 저장하지 않는다. CSV를 손으로 고치다 들어간 그런 값은 CSV에는 남기고 모델에는 넣지 않는다.
- **추세 배지와 주간 변화는 기준이 다르다.** 배지("감량 중"/"증량 중"/"유지")는 최근 7일 기울기이고, 주간 변화·예측·ETA·인사이트는 최근 가중 감량률(또는 레거시 혼합 감량률)이다.

## `config.json`

저장소의 `config.json`은 `me` 범위로 봉인한 봉투 v2다(수집은 `VAULT_ME_KEY`로 푼다). 바꿀 때는 평문 JSON을 저장소 밖에 두고 `node scripts/vault_seal.mjs data --scope me --out garmin-weight/config.json <평문.json>`으로 다시 봉인해 커밋한다. 평문은 커밋하지 않는다.

| 키 | 기본 | 뜻 |
|---|---|---|
| `startWeightKg` | 없음 | 감량 시작 기준 체중(kg). 프로그레스 바 시작점과 누적 감량 마일스톤 기준이 된다. 없으면 CSV 첫 유효 체중을 쓴다. |
| `checkpointWeightKg` | 없음 | 1차 체크포인트 체중(kg). 프로그레스 바 중간 핀, "목표까지" 보조 줄, 1차 목표 마일스톤, 차트 보조 기준선과 `goal.checkpointEtaDays`에 쓰인다. |
| `targetWeightKg` | | 메인 목표 체중(kg). 하한 캡, 프로그레스 바 끝점, 목표 도달일(ETA), 차트 목표선에 쓰인다. |
| `extendedTargetWeightKg` | 없음 | 2차 확장 목표 참고 체중(kg). 메인 목표 도달 후 골격근 유지 상태를 확인하고 추가 감량 여부를 판단하는 안내에 쓰인다. |
| `heightCm` | | BMI 계산(대한비만학회 기준, BMI 25 미만 비만 탈출 마일스톤 포함)과 체지방 결손 시 kcal/kg 티어에 쓰인다. |
| `dampingGamma` | 0.97 | 비율 감쇠 모델의 주간 감쇠 계수 $\gamma$ (`0.90`~`0.999`). |
| `doseChangeDate` | 없음 | 최근 용량 변경일(`YYYY-MM-DD`). 14일 이내이고 이후 4점 이상 쌓이면 변경 전 관측치 가중치를 0.25배로 낮춘다. |
| `exerciseTrendWindow` | 28 | 운동 추세, 운동 효율 보정, 백테스트의 학습 창(일). |
| `kcalToKgFactor` | 7700 | 체지방·BMI가 모두 없을 때의 kcal/kg. |
| `excludedBodyComposition` | 없음 | `{"YYYY-MM-DD": "이유"}`. 그 날의 체지방·내장지방·대사 나이를 요약과 모델(kcal/kg 티어 포함)에서 뺀다. 체중은 그대로 쓴다. |
| `scenarioExercisePctDelta` | ±0.3 | 레거시 모드에서 활동 기록이 없을 때 시나리오의 하루 활동량 변화율. |
| `etaToleranceKg` | 0.3 | ETA 판정 여유. 0보다 커야 한다. 0 이하면 기본값을 쓴다. |
| `displayName` | 없음 | 화면 맨 아래 줄에 적는 이름. 없으면 "체중 트래커"다. |
| `features.ratioDampingForecast` | true | 비율 기반 감쇠 예측 + 최근 가중 기울기 + 페이스 시나리오. `false`면 기존 목표-수렴 감쇠 모드로 돌아간다. |
| `features.sleepMeasurementWeighting`, `loadMeasurementWeighting`, `plateauLoadClassification` | false | 수면·부하 측정 가중치, 부하로 정체 유형 나누기. 백테스트로 나빠지지 않을 때만 켠다. |
| `features.slowLongRangeRate` | true | 레거시 모드에서 12주 값과 목표 도달일에 느린 감량률을 쓴다. |
| `features.trainingEndpoints` | true | 급성 훈련 부하를 받는다(하루에 호출 2건). 훈련 자료가 없는 계정은 `false`로 둬도 된다. |

## 화면 구성

- **카드 순서(휴대폰):** 요약, 체중 추이, 투약 상태, 마일스톤, 체성분 변화, 빠진 체중의 구성, 예상 체중, 최근 7일 활동, 인바디, 접힌 칸 3개(모델 진단, 상세 정보, 비공개 기록)다.
- **카드 순서(1024px 이상):** 왼쪽은 체중 추이와 예상 체중, 오른쪽은 나머지 카드다. 요약은 두 열 위에, 접힌 칸 3개는 두 열 아래에 있다.
- **요약:** 첫 줄은 현재 체중·상태·마지막 측정, 둘째 줄은 추세 체중·주간 변화·목표까지·BMI, 셋째 줄은 진행 막대와 도달 예상이다. 도달 예상의 날짜 범위와 1차 도달은 예상 체중 카드에 있다. 마지막 체중 측정이 3일 이상 지났으면 "마지막 측정 N일 전"을 강조하고 큰 숫자를 흐리게 한다.
- **체중 추이의 탭:** "용량별", "주간", "일별 · 예측"이다. 용량별은 비공개 기록을 열었고 투약 메모가 있을 때만 보이고, 그때는 이 탭이 기본이다. 아니면 주간이 기본이다. 탭을 고른 뒤에는 자료를 새로 받아도 바꾸지 않는다.
- **기간 버튼(1개월~전체):** 체중 추이(주간·일별), 체성분 변화, 빠진 체중의 구성이 함께 쓴다. 용량별 탭은 늘 전체 기간을 그리므로, 그때는 버튼이 체성분 변화 카드로 옮겨 간다.

## 주간 감량률 패널

상세 정보 칸의 "최근 4주 주간 감량률"은 추세 체중(EWMA)의 7일 변화를 체중 대비 %로, 최근 4주에 대해 보여 준다. 계산은 `app.helpers.js`의 `weeklyRate`가 요약의 `series.ewma`와 `series.daily`로 하고 `enhancements.js`가 그린다. 요약에는 넣지 않는다.

- **기준(`WEEKLY_RULES`, 2026-12-03 사용자 결정):** 주 1%를 넘으면 빠름, 0.25% 미만이 3주 이어지면 정체다. 측정이 3회에 못 미치는 주는 "측정 부족"이고, 최근 3주에 그런 주가 있으면 정체를 판단하지 않는다.
- **줄:** 날짜, 막대(가로축 −0.5%~1.5%, 색 띠가 0.25~1%, 세로선이 변화 없음), 변화(%), 측정 횟수, 상태(빠름/적정/정체 수준/증가/측정 부족)다. 상태는 글로 적는다(색만으로 나누지 않는다). 기록이 시작되기 전의 주는 줄이 없다.
- **비공개 기록과의 관계:** 용량 분석도 같은 함수와 기준을 쓴다. 그 결과는 투약 상태 카드와 비공개 기록에 나온다.
- **실제 이력에 재생한 결과(2026-04-16~12-03, 232일, 그날까지의 자료로 날마다 판정):** 정체 96일, 정체 아님 63일, 판단할 수 없음 73일, 빠름 0일이다. 정체 구간 14개 중 8개가 1~2일짜리였다(감량률이 기준선 근처에 있으면 판정이 오르내린다). 최근 주 감량률은 중앙값 −0.05%, 90분위 0.30%였고, 하루 사이의 움직임은 중앙값 0.04, 90분위 0.10 퍼센트포인트였다. 이 기간은 추세가 83.8 → 82.2 → 84.2kg으로 움직인 때라 대부분의 주가 0.25%에 못 미친다. 기준은 바꾸지 않았다.

## 비공개 기록

Garmin 캘린더의 **메모**를 암호화해 `data/private.enc.json`에 둔다. 페이지의 잠금을 코드로 풀면 브라우저 안에서 이 파일도 풀어 메모 목록, 체중 추이의 용량별 탭, 투약 상태 카드를 보여 준다. 일별 탭에는 용량 구간을 옅은 띠로 깐다. 용량은 글자가 들어갈 폭이 있는 구간에만 적고, 현재 용량은 항상 적는다. 잠그면 화면에서 용량과 거기서 나온 값을 모두 지운다. 12시간이 지나 만료되거나 키가 바뀌어 잠길 때도 같다. 요약 카드 등에 있는 체중 숫자는 지우지 않고 가리기만 한다.

- **키:** GitHub secret `VAULT_ME_KEY`(위 "시크릿"). 체중 자료와 같은 `me` 범위 키로 봉투 v2를 쓴다. 키가 없으면 이 단계를 건너뛴다. 화면에서는 `me` 범위를 여는 코드(잠금 공용 모듈의 열쇠 칸)를 넣는다. 키 자체를 넣지 않는다.
- **예전 형식(v1):** 비밀번호(`PRIVATE_LOG_KEY`) + PBKDF2로 암호화하던 형식이다. 수집은 v1 파일을 만나면 `PRIVATE_LOG_KEY`가 있을 때만 읽어 v2로 옮기고, 없으면 손대지 않는다(`unreadable`). 지금 파일은 v2라 이 경로를 쓰지 않는다. 화면의 비밀번호 칸도 v1 파일일 때만 나온다.
- **무엇을 읽나:** 캘린더의 메모 전체다(제목으로 고르지 않는다. 고를 제목을 공개 파일에 적지 않기 위해서다). 보통 실행은 이번 달과 지난달을 다시 읽고, backfill은 수집 창의 달까지 읽는다. 다시 읽은 달에서 지우거나 옮긴 메모는 파일에서도 빠지거나 옮겨진다. 더 오래된 메모는 앞 파일의 것을 잇는다. 목록에는 내용이 없어 메모마다 한 번 더 호출한다.
- **공개로 남는 것:** 암호문, 그 파일이 언제 바뀌었는지, 실행 주석의 상태 한 단어(`updated`, `unchanged`, `partial`, `failed`, `unreadable`, `skipped`)뿐이다. 요약의 `sync` 블록에는 캘린더 호출을 넣지 않는다. 평문은 PAD_BLOCK(512바이트) 단위로 채워 메모 한두 개의 차이가 크기로 드러나지 않는다. 내용이 같으면 파일을 다시 쓰지 않는다.
- **형식:** 봉투 v2(AES-256-GCM, 범위 `me`, 사이트 경로를 AAD로 묶음). `scripts/private_log.py`(`scripts/vault_envelope.py`)가 쓰고 `private-log.js`가 `window.Vault`로 푼다. 형식은 `vault/README.md`를 따른다. v1 형식은 `tests/fixtures/garmin_private_log.json`으로 두 쪽을 서로 확인한다.
- **한계:** 암호문은 git 기록에 영원히 남으므로 보호는 `me` 범위를 여는 코드의 강도가 전부다(`vault/README.md`의 "지키는 것과 지키지 못하는 것"). 사람마다 권한을 나눌 수 없다.
- **키 바꾸기:** `VAULT_ME_KEY`를 바꾸면 보통 실행은 앞 파일을 풀지 못해 손대지 않는다(`unreadable`). 4일 이상 backfill로 한 번 돌리면 그 창의 달로 새로 만든다. 창보다 오래된 메모는 그때 빠지므로, 기록 전체를 덮는 창으로 돌린다. 예전 커밋의 파일은 예전 키로 계속 풀린다.
- **메모 형식:** 투약 메모에는 그날 용량을 `2.5mg`처럼 적는다(`20클릭` 같은 클릭 수와 다른 내용을 함께 적어도 된다). 설정은 `단계: 2.5, 3.5, 5.0` 줄과 `펜: 1회분 = 7.5mg = 60클릭`(또는 펜 총량 `펜: 30mg`) 줄이다. 설정 줄은 투약 메모 안에 함께 있어도 되고, 가장 최근 메모의 설정을 쓴다. 설정 줄의 숫자는 투약 용량으로 읽지 않는다. 메모를 제목으로 고르지 않는다(페이지 코드가 공개라서). 같은 이유로 코드와 문서에는 무엇을 기록하는지 적지 않는다.
- **용량별 탭(잠금을 푼 화면에서만):** 용량 구간마다 실제로 잰 체중이 얼마나 변했는지 보여 준다. 위에는 현재 용량과 주 수, 첫 체중과 지금 체중, 전체 변화가 있고, 차트 아래에 구간 목록이 있다. 추세 체중(EWMA)은 실제 변화를 늦게 따라와 짧은 구간의 변화가 작게 나오므로 쓰지 않는다. 계산은 `dose-trend.js`가 `series.daily`와 푼 메모로 한다.
  - **투약:** 용량(mg)이 적힌 메모다. 오늘보다 뒤 날짜의 메모는 뺀다. 구간을 나눌 때 같은 날 메모가 여럿이면 id가 가장 큰 것을 쓴다.
  - **구간:** 용량이 바뀔 때마다 새 구간이다. 용량을 줄인 구간과 전에 쓰던 용량으로 돌아온 구간도 따로 센다.
  - **투약한 날의 체중:** 그날 잰 값이다. 없으면 앞뒤 3일 안에서 가장 가까운 측정을 쓰고(거리가 같으면 앞쪽), 그것도 없으면 "측정 없음"이다. 0.1 kg로 반올림한 값끼리 뺀다. 그래서 빠진 측정이 없으면 투약 구간 변화의 합이 전체 변화와 같다.
  - **구간의 시작과 끝:** 시작은 그 구간 첫 투약일의 체중, 끝은 다음 구간 첫 투약일의 체중이다. 현재 구간의 끝은 마지막 측정이다.
  - **주 수:** 제목의 현재 용량과 전체 투약은 시작한 주를 1로 센 "N주째"다. 목록은 "N주"이고, 끝난 구간은 일수를 7로 나눠 반올림한다.
  - **주당 변화:** 14일 이상인 구간에만 적는다. 현재 구간의 일수는 마지막 측정일까지 센다.
  - **투약 전:** 첫 투약 전 28일 안의 첫 측정부터 첫 투약일까지다. 7일이 안 되거나 측정이 없으면 보이지 않는다. 전체 변화에는 넣지 않는다.
  - **차트:** 선은 투약한 날의 체중을 잇고 마지막 측정에서 끝난다. 나머지 측정은 옅은 점이다.
- **투약 상태 카드(잠금을 푼 화면에서만):** 다음 투약(날짜, 용량, 클릭 수), 증량 조건(충족한 수와 남은 조건), 펜(남은 횟수, 사용 기한, 남은 클릭)을 세 줄로 보여 준다. 남은 조건이 "현재 용량 4주 이상"이면 채워지는 날짜(구간 시작 28일 뒤)를 붙인다. "기록 · 증량 점검" 버튼은 비공개 기록을 펼친다.
- **개인 대시보드:** 체중 카드도 같은 메모를 풀고 `dose-trend.js`로 계산한다. 그래서 두 화면의 구간과 숫자가 같다. 이 파일의 계산이나 문구를 바꾸면 대시보드도 함께 바뀐다.
- **자료의 흐름:** `private-log.js`가 메모를 풀고 계산해 `garmin-weight:dose-ready` 이벤트로 보내면 `app.js`가 용량별 탭을 그린다. `app.js`는 메모를 읽지 않는다. 용량과 거기서 나온 값은 요약이나 다른 공개 파일에 넣지 않는다.
- **용량 분석(잠금을 푼 화면에서만):** 공개 요약의 추세(EWMA)와 푼 메모로 브라우저 안에서 계산한다. 공개 요약에는 넣지 않는다. 기준은 2026-12-03 사용자 결정이다: 주간 감량이 체중의 1%를 넘으면 경고, 3주 연속 0.25% 미만이면 정체(측정이 주 3회에 못 미치는 주가 있으면 판단하지 않는다). 정체, 현재 용량 4주 이상, 최근 3주 모두 1% 이하, 측정 충분이 모두 맞으면 "증량을 고려할 때"를 띄우고, 단계표의 다음 칸과 지금 펜의 클릭 수를 보여 준다. 다음 용량을 체중으로 계산하지는 않는다(단계표는 처방 의료진과 정한 것). 구간 표에는 용량, 시작, 증량 폭(%, 줄였으면 음수), 메모가 있다. 기간과 체중 변화는 용량별 탭의 목록에 있다.
- **다음 투약일과 펜 사용량:** 다음 투약일은 마지막 투약 7일 뒤다. 펜은 240클릭(60클릭 × 4회분)으로 보고 투약마다 클릭 수(메모에 적은 값, 없으면 설정의 펜으로 계산한 값)를 뺀다. 펜은 기록의 첫 투약, 메모에 `새 펜`(또는 `펜 교체`)이라고 적은 투약, 남은 클릭으로 맞출 수 없는 투약에서 새로 센다. 펜을 연 날을 정확히 하려면 새 펜의 첫 투약 메모에 `새 펜`을 적는다(적지 않으면 "첫 기록"이라고 표시한다). 첫 사용 뒤 30일이 지나면 사용 기한이 지났다고 알린다(제조사 안내).
- **첫 투약 뒤의 변화:** 첫 투약일부터의 추세 체중 변화를 적는다. 근육량이 있으면 그 변화도 적고, 체중이 1kg 이상 줄었을 때는 줄어든 체중 가운데 근육의 몫(%)도 적는다.
- **인바디 체크포인트(근손실·지방량 추적):** Garmin 캘린더에 인바디 측정 메모를 남기면 잠금이 풀린 화면에 전용 패널("근손실 · 지방량")과 체중 차트 하단 `인바디` 세로 마커가 나타난다.
  - 제목이나 내용에 `인바디`(또는 `InBody`)와 체성분 수치 1개 이상이 있거나, 체성분 수치(`골격근`·`체지방량`·`체지방률`)가 2개 이상 적혀 있으면 자동으로 읽는다.
  - 형식 예: 제목 `인바디`, 내용 `체중 84.0kg / 골격근 30.2kg / 체지방 30.1kg / 체지방률 35.9% / 내장지방 14` (줄바꿈·쉼표·슬래시 모두 허용). `체중`·`체지방량`·`체지방률` 중 둘만 적어도 나머지를 자동 계산하며, `체중`이 빠지면 그날 `series.daily` 체중을 보충한다.
  - **옮겨 둔 기록:** 인바디 앱에서 내보낸 예전 측정은 `inbody.enc.json`(이 폴더, `me` 범위로 잠김)에 한 번 옮겨 두었다. 앞으로의 측정은 메모로 적는다. 화면은 메모를 vault로 연 뒤 이 파일을 받아 메모 기록과 합치고, 같은 날 둘 다 있으면 파일 값을 쓴다. 파일이 없거나 풀 수 없으면 메모 기록만 보여 준다.
    - 내용은 `{ "v": 1, "baseline": "YYYY-MM-DD", "records": [{ "date", "device", "weightKg", "skeletalMuscleKg", "bodyFatKg", "bodyFatPct", "visceralFat", "bmrKcal" }] }`이다. 없는 값은 `null`이다. `baseline`은 누적 변화를 세기 시작하는 날이다. 공개 파일에 날짜를 두지 않으려고 잠긴 파일 안에 둔다.
    - 기준일 뒤의 첫 측정이 1회차다. 그 전 측정은 이력 표 아래에 "이전 측정 n회"로 접어 둔다.
    - 장비(`device`)는 기록에만 남기고 화면과 판정에는 쓰지 않는다. 추세의 방향만 보는 용도라 장비 차이는 따로 다루지 않는다(사용자 결정, 2026-12-10).
    - 다시 옮길 때: CSV를 위 JSON으로 바꿔 저장소 밖에 두고 `node scripts/vault_seal.mjs data --scope me --out garmin-weight/inbody.enc.json <json>`로 봉인한다. 평문 JSON은 저장소에 넣지 않는다.
  - 1회차만 있을 때는 기준 측정 카드와 이력 표를 보여 주고, 2회차 이상이 쌓이면 1회차 대비 누적 변화(3회 이상이면 직전 대비 포함), 감량 중 체지방·골격근 몫(%), 상태 배지(근육 유지·지방 감량 / 양호한 감량 / 근손실 주의)를 계산한다.
- **클릭 수:** 사용자의 계산기와 같은 기준이다(다회용 펜, 2.4 mL 펜, 1회 0.6 mL = 60클릭, 4회분). 클릭당 mg = 1회 용량 ÷ 60, 반올림, 1회 용량을 넘으면 "펜 변경 필요". 메모에 적은 클릭 수가 계산과 다르면 알린다.
- **화면의 잠금:** 코드로 연 범위 키는 잠금 공용 모듈이 보관한다(`vault/README.md`의 "데이터만 잠그기"). 비밀번호 평문은 저장하지 않는다. "잠그기"는 이 브라우저에 보관된 키를 모두 지운다. v1 파일의 비밀번호 칸은 "이 브라우저에 기억"을 고르면 localStorage, 아니면 그 탭의 sessionStorage에 둔다.

## backfill

zzskm/feeds에서 `garmin weight sync`를 수동 실행한다. 며칠 멈췄던 수집은 다음 실행이 스스로 메우므로(위 "수집 창"), backfill은 그보다 오래된 날이나 값을 바로잡을 날에 쓴다.

- 입력:
  - `backfill_days`는 1~60의 정수다. 앞에 0을 붙이지 않는다(`08`, `030`은 거절된다).
  - `end_date`는 `YYYY-MM-DD`(KST)이고 비우면 오늘이다. 실제로 없는 날짜와 미래 날짜는 거절된다. 그날부터 거꾸로 센다.
  - CSV 첫 날짜(2026-03-13)보다 앞으로 넘어가는 창은 첫 날짜에서 잘린다(`garmin window cut at the first CSV day`). 그 앞의 행은 생기지 않는다.
  - 형태는 워크플로가, 범위와 날짜의 뜻은 `sync_garmin.py`가 본다. 잘못된 입력은 로그인 전에 `::error::`로 끝난다.
- 4일 이상이면 보호 병합으로 돈다(`garmin protect=on`). 위 병합 규칙대로 값이 있던 칸을 비우거나 0으로 만들지 않는다.
- 실행마다 주석이 남는다. 긴 backfill 뒤에는 `zeroed=0 cleared=0`인지 본다.
  - `garmin merge new_days= filled= changed= zeroed= cleared= protected=`: 기존 CSV와 달라진 칸 수다. `zeroed`는 0이 아니던 값이 0이 된 칸, `cleared`는 빈 값이 된 칸이다.
  - `garmin changed|zeroed|cleared|protected fields=이름:건수,…`: 어느 컬럼에서 일어났는지다.
- 30일씩 나눠 한 번에 하나만 돌린다. 같은 워크플로가 대기 중이면 새 실행이 대기 실행을 취소한다.
- 3일이 지난 잘못된 값(예: Garmin에서 지운 측정)을 바로잡으려면 `end_date`를 그 날짜로, `backfill_days`를 1~3으로 준다. 3일 이하는 보호 없이 돌아서 Garmin에서 사라진 값이 CSV에서도 비워진다.

## 화면의 차트와 로딩

- **예측은 보이는 과거의 절반까지만 그린다.** 예측 구간이 차트 폭의 1/3을 넘지 않는다. 이력이 충분하면 1개월 보기는 2주, 3개월 보기는 6주, 6개월과 전체 보기는 12주다. 범례의 "예측 · 6주"가 지금 그린 주 수다. 12주를 그릴 때 선의 끝은 예상 체중 카드의 3개월 값(기준)과 같다.
- 가로축은 날짜에 비례하고, 범위는 지금 켜 둔 계열로 정한다. 예측을 끄면 축이 마지막 날에서 끝난다.
- 눈금은 날·주(월요일)·달(1일)의 경계에 놓인다. 눈금 수는 차트 폭이 정한다(56px에 하나, 많아야 14개). 해가 바뀌는 눈금에는 둘째 줄에 연도가 붙는다.
- 툴팁은 포인터에 가장 가까운 날짜의 값을 보여 준다. 예측 점에는 80% 구간이 붙는다("예측: 84.4 (80% 구간 83.5~85.3)").
- 날짜에는 요약의 마지막 날과 해가 다를 때만 연도가 붙는다(도달일 "2028/2/28", 툴팁 "2025년 12월 30일").
- 잠금이 풀린 채로 열면 첫 체중 차트는 비공개 기록의 결과를 최대 2초 기다린다. 주간이 잠깐 보였다가 용량별로 바뀌지 않게 하려는 것이다. 2초가 지나면 주간을 먼저 보인다. 그 뒤 메모가 오면 용량별로 바꾸되, 그 사이 탭이나 기간 버튼을 눌렀으면 바꾸지 않는다.
- **숫자가 먼저 나오고 차트는 그 뒤에 그린다.** 글꼴 CSS 두 개와 Chart.js는 화면을 막지 않는다. `.app`의 `data-state`가 `ready`가 되면 숫자가 보이고, 차트의 상태는 `data-chart`에 있다.

  | `data-chart` | 뜻 | 차트 자리의 안내 |
  |---|---|---|
  | `drawn` | 그렸다 | 없음 |
  | `loading` | Chart.js를 기다린다 | "차트를 불러오는 중입니다." |
  | `unavailable` | Chart.js를 받지 못했다 | "차트 라이브러리를 불러오지 못했습니다. …" |
  | `empty` | 체중 기록이 없다 | "표시할 체중 기록이 아직 없습니다." |

- Chart.js를 받지 못했으면 다시 불러오기를 누를 때와 네트워크가 돌아왔을 때(`online`) 스크립트 태그를 새로 넣어 다시 받는다. `index.html`의 태그에 있는 `onerror`가 실패를 표시해 두고, `app.js`가 그 표시를 본다.
- 글꼴이 차트보다 늦게 오면 글꼴이 도착했을 때 차트의 글자를 한 번 다시 그린다.
- 접근성:
  - 포커스 링과 흰 글자를 올리는 강조 바탕은 `--accent-strong`이다(`--accent`는 밝은 바탕과 3:1에 못 미친다). 선택된 시나리오 카드의 보조 문구는 `--muted-2`다.
  - 차트는 "움직임 줄이기" 설정이면 애니메이션 없이 그리고, 캔버스의 `aria-label`에 지금 보기를 적는다. 용량별 탭은 요약 문장(현재 용량과 주 수, 체중 변화), 주간은 보기 범위와 최근 주 평균, 일별은 보기 범위다.
  - 제목은 H1 아래로 모두 H2다. 단축키(R, 1·2·3·4)는 글자를 넣는 곳에서만 꺼진다.

## 자산 버전과 서비스 워커

- 로컬 자산의 버전은 `sw.js`의 `ASSET_VERSION` 한 곳에서 정한다. `index.html`과 `manifest.webmanifest`의 `?v=` 값이 이것과 같아야 한다. 테스트가 이를 검사한다.
- 자산을 바꾸면 이 값을 올린다.
- 캐시는 셋이다.

  | 캐시 | 내용 | 버전을 올리면 |
  |---|---|---|
  | `gw-shell-<ASSET_VERSION>` | 화면과 로컬 자산 16개(`SHELL_ASSETS`) | 새로 만들고 예전 것은 지운다 |
  | `gw-data-v2` | `/feeds/garmin-weight/data/`의 JSON, `config.json`(쿼리를 뗀 주소가 키). v1은 옮기기 전 주소였다 | 그대로 둔다 |
  | `gw-runtime-v1` | CDN 자산(Chart.js, 글꼴 CSS와 글꼴 파일) | 그대로 둔다 |

- 설치할 때:
  - 셸은 HTTP 캐시를 거치지 않고 받는다(`cache: 'reload'`). Pages의 `max-age=600` 때문에, 거치면 배포 직후 10분 동안 예전 `index.html`이 새 캐시에 들어간다.
  - 요약, 설정, Chart.js, Pretendard CSS를 미리 받는다. 그래서 한 번만 방문해도 오프라인에서 차트까지 나온다. 미리 받기는 실패해도 설치를 막지 않는다.
- 요약과 설정은 네트워크가 먼저다. 네트워크가 안 되거나 응답이 404·5xx면 마지막으로 받은 사본을 준다. 그 응답에는 `X-GW-From-Cache: 1`이 붙고 화면의 동기화 표시에 "오프라인 사본"이 나온다.
- 셸은 캐시가 먼저고 뒤에서 새로 받아 둔다(재검증 요구, `cache: 'no-cache'`). 배포 뒤 첫 방문은 예전 화면이고 그다음 방문부터 새 화면이다.
- 화면 주소(폴더 주소와 `index.html`)는 쿼리가 붙어 와도 쿼리를 뗀 주소로 찾는다. 셸 목록에 없는 파일(CSV, 문서, 예전 버전의 자산)은 워커가 맡지 않는다.
- 활성화할 때는 `gw-`로 시작하는 예전 캐시만 지운다. 캐시 저장소는 출처(`zzskm.github.io`) 전체가 함께 쓰므로 다른 앱의 캐시를 건드리지 않는다.
- CDN 자산(Chart.js, Pretendard)은 `integrity`와 `crossorigin`을 붙여 서비스 워커가 저장한다. jsDelivr가 즉석에서 만드는 `.min` 파일에는 SRI를 걸 수 없으므로 원본 파일을 쓴다. `sw.js`의 `CDN_ASSETS`는 `index.html`이 쓰는 주소와 같아야 한다(테스트가 검사한다).
- 테스트는 두 층이다. `tests/garmin_weight_sw.test.mjs`는 Cache API를 흉내 내 설치·활성화·요청 처리를 본다. `tests/test_garmin_weight_sw_browser.py`는 실제 브라우저로 한 번 방문 뒤 오프라인, 배포 뒤 다음 방문, 요약 404를 본다.
