# 은퇴 시뮬레이터

독립 Vite + React 정적 앱. 소스 HTML 진입점은 `app/index.html`이다. `npm ci`, `npm run dev`, `npm test`, `npm run build`.
결과물 `dist/`를 `/retirement-simulator/`에 배치한다. 자산 경로는 상대 경로다.
이전 `/retirement_simulator.html`은 동일 origin의 새 경로로 이동한다.

정책 가정 버전은 `kr-v7-2026-12`다. 금액 단위는 만원(현재가치), 수익률 단위는 명목 연 %다.
값마다 출처와 기준 시점은 `src/model/assumptions.js`에 적는다. 화면의 '가정' 창도 같은 값을 읽는다.

v7에서 바꾼 것:
- 생활비는 입력한 금액을 그대로 쓴다. 75세부터 줄이는 비율(`lateLifeSpendingCut`)만 화면에서 정한다. 한 사람만 남으면 70%다.
- 의료비는 평균 본인부담이고, 간병비는 1인별 마지막 `careYears`년 · 월 `careMonthlyCost`로 따로 더한다.
  결과 행의 `medicalMonthly`에는 간병비가 들어 있고 `careMonthly`로 따로 볼 수 있다.
- 관리비는 물가보다 조금 빨리, 월세는 물가만큼 오른다. 전세 보증금은 갱신 때 집값 상승률만큼 올린다.
- 국민연금 가입은 25세부터 60세 전까지의 약 70%(보통 사람의 평균 24.3년)로 보고, 받기 시작할 때까지 연금액이 물가보다 연 1% 더 오른다고 본다. 따로 묻지 않는다.
- 국민연금은 60세 전까지만 가입하는 것으로 보고, 2033년까지의 보험료 인상을 근로소득에서 뺀다.
- 퇴직금은 `serviceYears`(지금 직장 근속연수)에 퇴직까지 남은 햇수를 더해 계산한다.
- 집은 그대로 / 집 축소 / 주택연금 중 하나다(`homePlan`). 옛 화면과 맞추려고 `downsizeEnabled`를 남겼고, 둘 다 켜져 있으면 집 축소로 본다.
- 집을 줄이면 집값 차액에서 이사 비용(`downsizeCostRate`, 파는 집값의 %)을 빼고 남은 대출을 먼저 갚은 뒤 나머지를 예금에 넣는다.
  모자라면 대출이 새 집에 이어진다. 일시 상환액은 월 지출에 넣지 않고 `downsizeEvents`의 `cost`·`repaid`·`toSavings`·`loanLeft`에 담는다(오늘 가치).
- 노후 생활 수준(`insights/livingStandard.js`)은 성공확률과 따로 보여 준다. 퇴직 후 가장 빠듯한 해의 지출(월세·대출·자녀·간병 제외)을 국민노후보장패널의 최소·적정 생활비와 비교한다.
  최소보다 낮으면 결론을 초록으로 칠하지 않고, 그렇게 만드는 '생활비 줄이기'도 제안하지 않는다.
- 집을 줄인 뒤 금융자산이 600만원 아래로 내려가면 그 집을 팔고 보증금+월세로 옮긴다(`movesToRent`). 그대로 살기에서는 `allowAutoHousingConversion`을 켰을 때만 옮긴다.
  이사 비용과 남은 대출을 먼저 내고, 보증금과 월세는 전국 중위값(`fallbackDepositOnRent`, `fallbackMonthlyRent`)을 쓴다. 이벤트에는 `toRent`가 붙는다.
- 인출 전략과 주거비 시나리오 설정을 없앴다. 저장된 값은 지우지 않고 계산에서 무시한다.

이전 모델은 `src/model/archive/v6.js`에 얼려 두고 고치지 않는다. 예전 버전으로 저장한 계획이 있으면
`features/upgrade`의 안내가 별도 worker에서 두 모델을 계산해 한 번 비교해 준다.
본 것은 `retirement-sim-assumptions-version`에 현재 버전을 적어 표시한다.

세후 연 소득이 코어의 기준이며 세전/월 입력은 UI에서 변환한다.
`calculateScenario(input)`은 `yearlyAssetFlow`, `depletionAge`, `bridgeShortfall`,
`assetBucketsAtEnd`, `readinessRatio`, `assumptionVersion`을 반환한다.
`depletionAge`는 금융자산이 처음 마이너스가 되는 나이(퇴직 전 포함)이고, `shortfallPeriods`는 부족한 구간마다
시작·끝 나이, 가장 큰 부족액, 이후 회복 여부를 담는다. 자산이 0이어도 지출이 충당되면 부족이 아니다.
준비율(`readinessRatio`)은 부족이 있으면 퇴직 후 기간 중 부족하지 않은 해의 비율(최대 99%)이다. 화면에는 나오지 않고
조정안 순위와 `retirement-story`가 쓴다.

결과 화면(`src/features/results`)의 순서는 결론 → 계획 비교(둘 이상일 때) → 조정해 보기 → 퇴직 후 일하기 → 자산 그래프 → 연령대별 월 수입·지출 → 자세히(접힘)다.
- 결론 제목과 상자 색은 `insights/conclusion.js`의 `buildConclusion`이 함께 정한다. 수익률이 일정해도 부족하면 처음 부족한 나이를,
  아니면 성공확률의 판정(90% 이상 / 75~89% / 75% 미만)을 말한다. 성공확률을 모르면 색을 칠하지 않는다. '매달 부족액'은 퇴직 후 월 생활비(연금 전·후 똑같이)를 줄여 부족한 해가
  없어지는 가장 작은 금액이고, 같은 고정 수익률 모델로 찾는다. 퇴직 전에 이미 부족하거나 0원으로 줄여도 부족하면 금액이 없다.
- 조정안은 `insights/adjustments.js`가 서로 다른 종류로 3개까지 고른다. 성공확률은 본 결과와 같은 횟수·시드로 계산해
  비교 계획을 만들었을 때의 값과 같다.
- '퇴직 후 일하기'(`Rework.jsx`, `insights/rework.js`)는 성공확률 70·80·90% 중 아직 넘지 못한 목표마다 필요한 월 소득을 10만원 단위로 찾는다.
  본 결과와 같은 횟수·시드를 쓰고, 분석 worker가 성공확률과 조정안을 보낸 뒤 마지막에 계산해 따로 보낸다.
- 월 수입·지출의 묶음, 연령 구간, 사건 목록은 `features/results/monthlyFlow.js`에 있다. 월 투자 적립은 지출로 세지 않는다.
- 계획 비교 카드(`features/comparison/PlanCards.jsx`)와 탭은 계획마다 성공확률과 노후 생활 수준을 따로 보여 준다. 지금 보는 계획이 아닌 것은
  `usePlanRates`가 별도 worker에서 성공확률만 하나씩 계산하고, 한 번 계산한 값은 창을 닫을 때까지 다시 쓴다.
- 비교 계획은 '조정해 보기', '퇴직 후 일하기'와 탭 옆의 `+ 비교`(`CompareMenu.jsx`)에서만 만든다.

입력 화면(`src/features/inputs`)은 하나뿐이다. 기본 항목(`CoreFields.jsx`)은 빠른 설정과 입력 화면이 함께 쓴다.
- `InputPanel.jsx`의 여섯 묶음은 자주 고치는 값만 보이고 나머지는 '세부 설정'에 접힌다. 항목을 옮기면 `state/sections.js`도 고친다.
- '기본값'과 슬라이더는 직접 고친 값(`_sources`가 `user`)에만 보인다.
- 월 투자 적립(`monthlyAddSaving`)과 그래프 띠 폭(`scenarioBandSpread`)은 기본값과 다른 계획에서만 보인다. 계산에는 그대로 쓴다.
- 빠른 설정은 세 단계이고, 가구 예시는 첫 단계에서만 고른다. 예전 5단계에서 쓰던 초안도 이어서 연다.
- JSON 백업은 머리글의 ⋯ 메뉴(`components/MoreMenu.jsx`)에 있다.

알림은 `components/Notice.jsx` 하나가 화면 아래에 띄운다. 계획 지우기, 처음 값으로 되돌리기, 묶음 비교, 빠른 설정 뒤에는 되돌리기(Ctrl+Z)가 붙는다.
되돌릴 값은 열어 둔 화면만 기억하고 저장 형식에는 넣지 않는다. 그 계획을 다시 고치면 되돌리기를 거둔다.

모델 필드는 `src/model/defaults.js`, 마이그레이션은 `src/state/migration.js`를 참고한다.
기본값의 통계 기준은 `src/model/defaultBenchmarks.js`와 화면의 '중위 수준 참고 기본값'에 기록한다.
2025년 가계금융복지조사의 전국 가구 세전 소득 중위값 5,800만원(2024년 소득),
순자산 중위값 23,860만원(2025-03-31)을 참고한다. 복지급여의 '기준 중위소득'과 구분한다.
본인/배우자 연봉 3,600/2,200만원, 금융 6,000만원(저축 4,000/투자 2,000),
주택 30,000만원/대출 12,000만원은 계산용 예시 배분이다. 순자산은 24,000만원으로 반올림했다.
가구 총소득에는 근로 외 소득도 포함되므로 이를 전부 두 사람의 근로소득으로 보는 것은 단순화 가정이다.
각 항목의 중위값이나 실제 한 가구를 뜻하지 않으며, 가구 구성·생활비·수익률도 계획용 가정이다.
신한은행 Mydata Unit '보통사람 금융생활 보고서 2024'(2023년 취업자 조사)는 평균 수치가 주로 제시되어
중위값의 직접 출처로 사용하지 않는다. 새 계획·초기화에만 적용하고 기존 저장값은 덮어쓰지 않는다.
과거 golden fixture는 유지한다. 과거 golden 테스트는 고정된 구 기본입력으로 실행한다.
현재 나이의 출생연도는 모델과 동일하게 `CURRENT_YEAR - age`로 표시하며 생일 미반영을 안내한다.
계획마다 나이를 입력한 연도 `asOfYear`를 저장한다. 불러올 때 `state/planYear.js`가 지난 햇수만큼 본인·배우자
현재 나이를 올리고 연도를 올해로 바꾼다. 연도가 없으면 2026년으로 본다. 저장된 계획을 읽는 새 경로는
`normalizeInput` 전에 `rollForwardAges`를 거쳐야 한다. 잔액과 다른 나이는 바꾸지 않는다.
잔액이 몇 월 금액인지 `balanceMonth`(1~12)에 저장하고, 첫해에는 그달부터 12월까지만 센다(`firstYearShare`, 7월이면 6/12).
`cashflow.js`의 연 단위 값과 화면의 월 금액은 줄이지 않고, 실제로 더하고 빼는 돈과 수익·물가·이자만 줄인다.
예금·투자·대출 잔액을 고치면 이번 달로 바꾼다(`withBalanceMonth`). 달이 없으면 1월로 보아 1년 치를 모두 센다.
기본값과 가구 예시는 1월이라 테스트가 날짜와 무관하고, 새 계획·초기화·빠른 설정의 가구 예시만 이번 달을 적는다.
해가 바뀌면 `rollForwardAges`가 1월로 바꾼다. 시장 충격은 첫해가 짧아도 크기를 줄이지 않는다.
주거 형태별 입력값은 모두 저장하고, 계산에는 `model/effectiveInput.js`의 `effectiveHousing`이 고른 값만 쓴다.
퇴직급여는 DC 적립 / 퇴직금 / 없음 중 하나다(`severanceMode`). `includeSeveranceLumpSum`이 true면 퇴직금,
아니면 `dcContributionEnabled`가 false일 때 없음, 그 밖에는 DC다.
퇴직 후 소득(`postRetireSideIncome`)은 퇴직부터 `postRetireWorkUntilAge`세가 되기 전까지 들어온다. null이면 국민연금 시작 나이를 따라가고
(`sideWorkEndAge`), 이 항목이 없던 계획이 여기에 해당한다. 생활비 구간은 이 나이와 관계없이 연금 시작 나이로 나눈다.
퇴직 나이가 현재 나이 이하면 이미 은퇴한 계획이다(`isAlreadyRetired`). 이때 `totalAssetsAtRetirement`는 현재
금융자산이고, 시장 충격·준비율은 지금부터(`retirementStartAge`) 계산한다. 퇴직금은 더하지 않는다.
현재 나이는 슬라이더로 85세, 직접 입력과 백업으로 100세까지 받는다.
주거·자산 인출은 하나의 연도별 상태 전이를 공유하므로 `cashflow.js` 안에 유지했다.

`tests/fixtures/legacy-model.cjs`는 변경하지 않는 기존 계산 기준이고, 얼려 둔 v6을 이것과 비교한다.
대표·경계 시나리오의 모든 연도별 결과, 수익률 밴드, 고정 시드 MC를 비교하며
의도해서 달라진 사례는 `regression.test.js`의 `CHANGED`에 이유와 기대값을 적는다.
기본 시나리오의 2026년 지표는 별도 JSON 기준값으로 보관한다.
기준값 변경은 정책 변경과 별도로 검토한다. 자동으로 재생성하지 않는다.
국민연금·세금 정책 상수 변경 시 출처, 기준일, 가정 버전을 함께 갱신한다.

GitHub Pages는 기존 main 브랜치 / 루트를 서비스한다. `retirement-simulator/index.html`과
`assets/`는 컴파일된 공개 파일이며 JSX 진입점을 직접 서비스하지 않는다.
`npm run build && npm run publish:static`으로 공개 파일을 갱신한다.
main의 앱 변경은 테스트 후 빌드 결과를 이 두 경로에만 커밋하고 Pages 빌드를 요청한다.
데이터 동기화 중 main이 이동해도 최신 파일을 보존하고 앱 소스가 바뀌면 오래된 빌드를 게시하지 않는다.
다른 앱의 파일·워크플로·Pages 설정은 유지한다. 저장 키 `retirement-sim-v5` 및
v4/v3/v2 마이그레이션을 유지한다. 경로 이동은 동일 origin이므로 localStorage를 공유한다.

위기 대응 비교로 만든 계획은 `projectionStress: true`를 저장한다. 기본 지표·수익률 밴드·
몬테카를로에 같은 충격 가정을 한 번 적용한다. 몬테카를로는 기존 표본 실질수익률에
충격 프리셋의 기준 수익률 대비 차이를 더한다(하한 -100%). 기존 입력의 계산은 유지한다.
JSON 백업은 개수 제한 없이 전체 시나리오를 보존하며 내보내기·가져오기 모두 UTF-8 2MB 제한을 적용한다.
직접 추가하는 비교 계획은 화면의 기존 비교 슬롯 제한을 유지한다.

