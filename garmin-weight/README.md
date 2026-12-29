# garmin-weight

Garmin Connect에서 하루 집계(체중·체성분·걸음·심박·수면·활동)를 받아 `data/daily_metrics.enc.json`(Vault v2 암호화; 미설정 시 `data/daily_metrics.csv`)에 쌓는다. 그 데이터로 추세·예측·진단을 담은 `data/summary.json`을 만들고, 이 폴더의 정적 페이지(GitHub Pages)와 루트의 개인 대시보드가 그 요약을 읽는다.

**2026-12-09부터 수집은 [`zzskm/feeds`](https://github.com/zzskm/feeds)에서 돈다.** 코드(`scripts/`)·설정(`config.json`)·테스트는 이 저장소에 그대로 있고, feeds의 `garmin_weight_sync.yml`이 이 저장소 `main`을 받아 실행한다. 결과(`data/`의 세 파일)는 feeds `data` 브랜치의 `garmin-weight/data/`에 커밋되고 `/feeds/garmin-weight/data/`로 나간다. 이 문서의 `data/…`는 그 폴더다. 페이지는 같은 출처의 그 주소를 읽고, 복호화 이름(`garmin-weight/data/summary.json` 등)은 옮기기 전과 같다. 옮긴 까닭: 실행마다 새 IV로 다시 쓴 암호문이 이 저장소 `main`의 이력에 줄일 수 없이 쌓였다(feeds `data`는 주 1회 squash).

| 문서 | 내용 |
|---|---|
| 이 파일 | 소개, 실행, 배포, 설정 |
| [`docs/model.md`](docs/model.md) | 수집 규칙(로그인, 창, 병합), CSV와 요약의 형식, 예측 모델, 비공개 기록의 저장, 키 바꾸기 |
| [`docs/page.md`](docs/page.md) | 화면 구성, 차트와 로딩, 비공개 기록의 화면과 계산, 인바디, 서비스 워커 |
| [`docs/note-input.md`](docs/note-input.md) | `me/dose/` 투약·인바디·설정 메모 입력 페이지, 암호화 전송, `feeds` 워크플로 설정 |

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
| `garmin weight sync` (**zzskm/feeds**) | 외부 cron(cron-job.org, 매일 06:45·09:45 KST에 `workflow_dispatch`), 예약 00:41·06:41·09:41·12:11 KST, 수동 실행, 아래 resync | 이 저장소 `main`의 코드로 수집 → feeds `data` 브랜치에 커밋(feeds `main`의 실행에서만). 아침에 잰 체중이 그날 오전에 나오도록 06:41과 12:11을 더했다(2026-12-03). 그래도 GitHub 예약이 8~15시간 밀린 날이 있어 아침 수집은 외부 cron이 맡고, 예약은 대비로 남겼다. 외부 cron을 관리하는 방법은 feeds의 README에 있다. 수집 코드가 바뀌면 푸시로 한 번 돌아 요약을 새 코드로 다시 만든다. 수집이 실패하면 커밋하지 않고 실패로 끝난다(실패 알림). 실패는 받은 것이 하나도 없는 수집(모든 호출이 실패했거나 빈 응답), 중간에 멈춤(첫 429 또는 연속 실패 5건), Garmin이 응답하지 않아 토큰 로그인을 못 한 경우다. 커밋은 수집 스텝의 결과만 본다. 수집 뒤의 뒷정리가 실패해도 받은 데이터는 커밋한다. |
| `garmin weight resync` | `main`에 수집 코드(`scripts/**`)·`config.json`·`requirements.txt`·`security-constraints.txt`·이 워크플로가 푸시될 때, 수동 | 단위 테스트를 먼저 돌리고, 통과하면 feeds의 `garmin weight sync`를 `workflow_dispatch`로 한 번 깨운다. 시크릿 `FEEDS_DISPATCH_TOKEN`(feeds만 고른 fine-grained 토큰, Actions: Read and write)이 없으면 알림만 남기고, 다음 예약 실행이 반영한다. |
| `garmin weight probe` | `garmin-probe/**` 브랜치 푸시, 수동 실행 | `--dry-run`으로 받아 보기만 한다. 결과(건수·상태·키와 타입만, 값 없음)는 그 브랜치의 `probe-results/`에 커밋된다. |
| `garmin weight tests` | 코드·테스트·워크플로 변경 | 단위 테스트(probe·resync 워크플로의 셸 스텝을 떼어 bash로 돌리는 테스트 포함. 수집 워크플로의 스텝 테스트는 feeds의 `tests/test_garmin_sync_workflow.py`), 고정한 garminconnect의 메서드 검사, 브라우저 테스트, 서비스 워커 테스트. |

## 시크릿

수집용 네 개(`GARMIN_EMAIL`, `GARMIN_PASSWORD`, `GARMIN_TOKENS`, `VAULT_ME_KEY`, 필요하면 `VAULT_ME_KID`)는 **zzskm/feeds**에 둔다. 이 저장소에는 probe가 쓰는 `GARMIN_EMAIL`, `GARMIN_PASSWORD`, `GARMIN_TOKENS`와 resync의 `FEEDS_DISPATCH_TOKEN`만 둔다. `VAULT_ME_KEY`는 이 저장소의 워크플로가 쓰지 않는다.

| 이름 | 필수 | 내용 |
|---|---|---|
| `GARMIN_EMAIL`, `GARMIN_PASSWORD` | 예 | 비밀번호 로그인. 토큰 캐시가 없거나 거부될 때의 대체 경로라 항상 있어야 한다. |
| `GARMIN_TOKENS` | 권장 | **토큰 캐시 암호화 키다(Garmin 토큰이 아니다).** 이름은 예전 것을 그대로 쓴다. 워크플로 셸 스텝만 읽고 Python에는 넘기지 않는다. 비우면 매번 비밀번호로 로그인한다. 바꾸거나 지우면 기존 캐시를 풀지 못해 한 번 비밀번호로 로그인한 뒤 새 키로 다시 저장한다. 새 값은 `openssl rand -base64 32`로 만든다. |
| `VAULT_ME_KEY` | 예 | 잠금 공용 모듈(`vault/README.md`)의 `me` 범위 키(base64 32바이트). 로컬 범위 키 파일의 `me` 키와 같은 값이다. 수집은 이 키로 `config.json`을 풀고 `data/daily_metrics.enc.json`, `data/summary.json`, `data/private.enc.json`을 봉투 v2로 쓴다. 없으면 암호화된 `config.json`을 읽지 못해 수집이 실패한다. |
| `VAULT_ME_KID` | 아니오 | 위 키의 번호. 비우면 `1`이다. `me` 범위 키를 바꾸면 새 번호와 새 키를 함께 넣는다([`docs/model.md`](docs/model.md)의 "키 바꾸기"). |

`GARMIN_DOSE_KEY`(예전 비공개 기록 비밀번호, 봉투 v1)는 더 쓰지 않는다. 남은 v1 파일이 없어서 워크플로도 넘기지 않는다. 로컬에서 오래된 v1 사본을 v2로 옮겨야 할 때만 `VAULT_ME_KEY`와 함께 `PRIVATE_LOG_KEY` 환경 변수로 준다. 화면은 v1을 읽지 않는다(2026-12-22).

`GARMIN_IS_CN`(중국 계정이면 `true`)은 스크립트가 읽는 환경 변수다. 워크플로는 넘기지 않으므로 로컬 실행에서만 쓸 수 있다. 워크플로에서 쓰려면 수집 스텝의 `env`에 추가해야 한다.

토큰 캐시가 도는 방식과 MFA를 쓰지 않는 까닭은 [`docs/model.md`](docs/model.md)의 "토큰 캐시", "MFA"에 있다.

## 로컬 실행

`config.json`은 이 저장소에, 일별 자료는 feeds에 봉인돼 있다. 그래서 요약 다시 만들기와 모델 감사는 봉인된 이력을 먼저 받아 오고, `VAULT_ME_KEY`(me 범위 키, base64)를 환경 변수로 줘야 읽는다. 받아 보기(`--dry-run`)는 키 없이 기본 설정과 빈 이력으로 돈다(probe 워크플로도 키를 받지 않는다).

```sh
# 봉인된 이력과 요약을 저장소 밖에 받는다(암호문이다).
mkdir -p /tmp/gw
for f in daily_metrics.enc.json summary.json; do
  curl -fsS -o "/tmp/gw/$f" "https://zzskm.github.io/feeds/garmin-weight/data/$f"
done

# 요약만 다시 만들기(이력 파일은 읽기만 한다). 이력 파일이 없으면 오류로 끝나고 아무것도 쓰지 않는다.
# --previous-summary는 마지막 수집 기록(sync)을 이어받을 요약이다. 결과도 키로 봉인된다.
# 커밋하지 말 것: 데이터 파일은 봇만 커밋한다.
python garmin-weight/scripts/sync_garmin.py --skip-garmin --output-csv-enc /tmp/gw/daily_metrics.enc.json \
  --previous-summary /tmp/gw/summary.json --output-summary /tmp/gw/rebuilt.json

# 받아 보기만(파일을 쓰지 않음). GARMIN_EMAIL/GARMIN_PASSWORD 필요, 루트의 requirements.txt 설치 필요
# (garminconnect 0.3.20과 그 의존성 전체를 버전까지 고정해 둔 목록이다).
python garmin-weight/scripts/sync_garmin.py --dry-run --backfill-days 3 --stats-output /tmp/gw/probe.json
python garmin-weight/scripts/sync_garmin.py --dry-run --probe-dates 2026-11-19,2026-09-27 --stats-output /tmp/gw/probe.json

# 모델 감사(요약과 같은 숫자, 전체 통계). regimes에 감량 추세일 때와 그 밖으로 나눈 성적이 있다.
# 위에서 받은 봉인된 이력을 VAULT_ME_KEY로 푼다. 출력은 개인 자료의 통계이므로 저장소 밖에 둔다.
python garmin-weight/scripts/model_audit.py --csv-enc /tmp/gw/daily_metrics.enc.json --output /tmp/gw/audit.json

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

CI의 테스트 스텝은 `tests/garmin_weight_ci.sh`로 돈다. 실패하면 테스트의 이름, 실패한 줄, 오류의 첫 줄(비교한 값)이 실행 주석으로 남는다. 실행 로그는 로그인해야 볼 수 있지만 주석은 공개 API로 읽을 수 있다.

## `config.json`

저장소의 `config.json`은 `me` 범위로 봉인한 봉투 v2다(수집은 `VAULT_ME_KEY`로 푼다). 바꿀 때는 평문 JSON을 저장소 밖에 두고 `node scripts/vault_seal.mjs data --scope me --out garmin-weight/config.json <평문.json>`으로 다시 봉인해 커밋한다. 평문은 커밋하지 않는다.

값의 형식이 틀리면(숫자 자리에 글자, `true`/`false` 자리에 `"false"` 등) 수집과 `model_audit.py`가 틀린 키의 이름만 적은 오류로 끝나고 아무것도 쓰지 않는다. 빈 값(`null`, `""`)은 없는 것으로 보고, 모르는 키는 무시한다.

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

## backfill

zzskm/feeds에서 `garmin weight sync`를 수동 실행한다. 며칠 멈췄던 수집은 다음 실행이 스스로 메우므로([`docs/model.md`](docs/model.md)의 "수집 창"), backfill은 그보다 오래된 날이나 값을 바로잡을 날에 쓴다.

- 입력:
  - `backfill_days`는 1~60의 정수다. 앞에 0을 붙이지 않는다(`08`, `030`은 거절된다).
  - `end_date`는 `YYYY-MM-DD`(KST)이고 비우면 오늘이다. 실제로 없는 날짜와 미래 날짜는 거절된다. 그날부터 거꾸로 센다.
  - CSV 첫 날짜(2026-03-13)보다 앞으로 넘어가는 창은 첫 날짜에서 잘린다(`garmin window cut at the first CSV day`). 그 앞의 행은 생기지 않는다.
  - 형태는 워크플로가, 범위와 날짜의 뜻은 `sync_garmin.py`가 본다. 잘못된 입력은 로그인 전에 `::error::`로 끝난다.
- 4일 이상이면 보호 병합으로 돈다(`garmin protect=on`). [병합 규칙](docs/model.md)대로 값이 있던 칸을 비우거나 0으로 만들지 않는다.
- 실행마다 주석이 남는다. 긴 backfill 뒤에는 `zeroed=0 cleared=0`인지 본다.
  - `garmin merge new_days= filled= changed= zeroed= cleared= protected=`: 기존 CSV와 달라진 칸 수다. `zeroed`는 0이 아니던 값이 0이 된 칸, `cleared`는 빈 값이 된 칸이다.
  - `garmin changed|zeroed|cleared|protected fields=이름:건수,…`: 어느 컬럼에서 일어났는지다.
- 30일씩 나눠 한 번에 하나만 돌린다. 같은 워크플로가 대기 중이면 새 실행이 대기 실행을 취소한다.
- 3일이 지난 잘못된 값(예: Garmin에서 지운 측정)을 바로잡으려면 `end_date`를 그 날짜로, `backfill_days`를 1~3으로 준다. 3일 이하는 보호 없이 돌아서 Garmin에서 사라진 값이 CSV에서도 비워진다.

## 배포와 자산 버전

`main`에 푸시하면 GitHub Pages가 페이지를 낸다. 서비스 워커 때문에 배포 뒤 첫 방문은 예전 화면이고 그다음 방문부터 새 화면이다([`docs/page.md`](docs/page.md)의 "서비스 워커").

- `?v=` 값은 손으로 고치지 않는다. 화면 파일(아이콘과 `vault/`의 잠금 모듈 포함)을 바꾼 뒤 저장소 뿌리에서 아래를 돌리고, 바뀐 파일을 함께 커밋한다.

  ```bash
  node scripts/bump_assets.mjs          # 맞는 값을 써 넣는다
  node scripts/bump_assets.mjs --check  # 쓰지 않고 확인만 한다(CI의 repo checks)
  ```

- 값은 파일 내용에서 나온다. 줄바꿈(CRLF/LF)은 값에 영향이 없다. 두 번 돌려도 같다.
  - 체중 페이지: `sw.js`의 `ASSET_VERSION`과 `index.html`·`manifest.webmanifest`의 `?v=`. `SHELL_ASSETS`의 파일이나 `sw.js`가 바뀌면 달라진다. 셸에 자산을 더하면 목록에만 적으면 된다.
  - 메모 페이지: `me/dose/index.html`의 `?v=`. `me/dose/`의 `style.css`, `dose-entry.js`와 이 폴더의 `tokens.css`, `app.helpers.js`, `dose-trend.js`, `private-log.js`가 바뀌면 달라진다.
  - 잠금 모듈: `vault/index.html`, `dashboard.html`, `index.html`, `me/dose/index.html`의 `?v=`. `vault/`의 `vault-core.js`, `vault.js`, `page.js`, `vault.css`가 바뀌면 달라진다.
- 두 갈래에서 화면 파일을 따로 고쳐 버전 줄이 부딪치면, 아무 쪽이나 고르고 합친 뒤에 스크립트를 다시 돌린다.
