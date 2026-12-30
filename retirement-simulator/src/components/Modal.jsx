import React, { useEffect, useRef } from "react";
import { ASSUMPTIONS } from "../model/assumptions.js";
import { KR_DEFAULTS } from "../model/defaults.js";
import { STRESS_PRESETS } from "../model/scenarios.js";
import { DefaultReference } from "./DefaultReference.jsx";
import { about } from "../utils/formatting.js";

function useModalBehavior(onClose) {
  const closeRef = useRef(null), dialogOf = () => closeRef.current?.closest('[role="dialog"]');
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; });
  useEffect(() => {
    const opener = document.activeElement;
    const previousOverflow=document.body.style.overflow; document.body.style.overflow="hidden";
    // 입력칸의 Esc(편집 취소)는 preventDefault 되어 있으므로 모달을 닫지 않는다
    const onKey = (e) => {
      if (e.key === "Escape" && !e.defaultPrevented) onCloseRef.current();
      if (e.key === "Tab") {
        const dialog=dialogOf();
        const elements=Array.from(dialog?.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), a[href], summary, [tabindex="0"]')??[]).filter(el=>el.getClientRects().length>0);
        const here=document.activeElement,side=e.shiftKey?Node.DOCUMENT_POSITION_PRECEDING:Node.DOCUMENT_POSITION_FOLLOWING;
        // 창 안에서 그쪽으로 더 갈 곳이 없으면 반대쪽 끝으로 간다
        if(!dialog?.contains(here)||!elements.some(el=>el!==here&&here.compareDocumentPosition(el)&side)){e.preventDefault();elements.at(e.shiftKey?-1:0)?.focus();}
      }
    };
    window.addEventListener("keydown", onKey);
    // 창 자체에 초점을 둔다. 닫기 단추부터 고른 것처럼 보이지 않고, 화면 읽기 프로그램은 창 제목부터 읽는다
    dialogOf()?.focus();
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow=previousOverflow;
      // 창을 연 단추가 그사이 없어졌거나(예시 값을 바꾼 뒤의 '내 값 넣기') 가려졌으면 결론으로 간다
      opener.focus();
      if (document.activeElement === document.body) document.querySelector("[data-headline]")?.focus();
    };
  }, []);
  return closeRef;
}

const Row = ({ label, value, note }) => (
  <div className="py-2.5 border-b border-slate-100">
    <dt className="flex flex-wrap justify-between gap-x-4 text-sm text-slate-900"><span>{label}</span><b className="font-semibold num">{value}</b></dt>
    <dd className="mt-0.5 text-sm leading-relaxed text-slate-600">{note}</dd>
  </div>
);
// 묶음 하나. id는 창의 목차가 찾아간다. 창 안에서 정의하면 뒤에서 결과가 나올 때마다 새로 만들어져 초점을 잃는다
const Group = ({ id, title, children }) => (
  <section aria-labelledby={`about-${id}`}>
    <h3 id={`about-${id}`} tabIndex={-1} className="text-sm font-semibold text-slate-900 pb-1 border-b border-slate-300 scroll-mt-4 outline-none">{title}</h3>
    {children}
  </section>
);

function AssumptionsModal({ onClose }) {
  const a = ASSUMPTIONS;
  const p = a.krPolicy;
  const lc = a.lifeCycle;
  const ar = a.assetRules;
  const hi = p.healthInsurance;
  const closeRef = useModalBehavior(onClose);

  const goTo = id => { const title = document.getElementById(`about-${id}`); title.scrollIntoView({ block: "start" }); title.focus({ preventScroll: true }); };

  return (
    <div className="wizard-overlay" onClick={onClose}>
      <div className="wizard-card max-w-lg outline-none" role="dialog" tabIndex={-1} aria-modal="true" aria-labelledby="assumptions-title" onClick={e => e.stopPropagation()}>
        <div className="flex items-start justify-between mb-4">
          <div>
            <h2 id="assumptions-title" className="text-base font-semibold">모델 가정 ({a.version})</h2>
            <p className="text-sm text-slate-600 mt-0.5">계산에 쓴 기준값과 방법입니다. 모두 단순하게 추정한 값이라 실제 제도와 다를 수 있습니다.</p>
          </div>
          <button ref={closeRef} onClick={onClose} aria-label="모델 가정 닫기" className="text-slate-600 hover:text-slate-900 text-xl leading-none ml-2 -mr-2 w-11 shrink-0 -mt-2.5">×</button>
        </div>

        <nav aria-label="가정 목차" className="mb-4 flex flex-wrap gap-x-4">
          {[["read", "결과를 읽는 방법"], ["pension", "국민연금·기초연금"], ["living", "생활비·의료비·간병비"], ["asset", "자산·세금·건강보험"], ["shock", "시장 충격"], ["missing", "넣지 않은 것"]].map(([id, title]) =>
            <button key={id} type="button" onClick={() => goTo(id)} className="text-sm text-slate-800 underline underline-offset-4">{title}</button>)}
        </nav>

        <div className="space-y-6">
          <DefaultReference />
          {/* 결과 읽는 법 */}
          <Group id="read" title="결과를 읽는 방법">
            <dl>
                <Row label="결론 제목" value="성공확률과 함께" note="수익률이 일정해도 모자라면 처음 모자라는 나이를 말합니다. 모자라지 않으면 성공확률에 따라 버틸 가능성이 높은지(90% 이상), 여유가 적은지(75~89%), 모자랄 위험이 큰지(75% 미만)를 말합니다. 상자 색도 같은 기준입니다." />
                <Row label="몇 세부터 부족" value="수익률 고정" note="입력한 수익률이 매년 같다고 볼 때 금융자산이 처음 마이너스가 되는 나이입니다. 집은 집 축소, 주택연금, 월세로 옮기기를 골랐을 때만 씁니다." />
                <Row label="매달 부족액" value="줄여야 할 생활비" note="퇴직 후 월 생활비를 이만큼 줄이면 부족한 해가 하나도 없어지는 가장 작은 금액입니다(1만원 단위). 연금 받기 전과 받는 동안의 생활비를 똑같이 줄여 다시 계산해 찾습니다. 이미 은퇴했으면 지금부터 줄이는 금액입니다. 퇴직 전에 이미 부족하거나 생활비를 0으로 해도 부족하면 금액을 표시하지 않습니다." />
                <Row label="성공확률" value={`${a.monteCarlo.runs.toLocaleString()}회 모의`} note="수익률이 해마다 오르내릴 때 끝까지 한 해도 부족하지 않은 비율입니다. 그래서 수익률이 일정하면 부족이 없는 계획도 100%가 아닐 수 있습니다. 수명, 물가, 소득, 간병은 넣은 값대로 고정하고, 집은 집 축소나 주택연금을 골랐을 때만 씁니다." />
                <Row label="노후 생활 수준" value={`부부 최소 ${Math.round(a.lifeCycle.livingStandard.couple.least)}만 · 적정 ${Math.round(a.lifeCycle.livingStandard.couple.comfortable)}만원`} note={`혼자면 최소 ${Math.round(a.lifeCycle.livingStandard.single.least)}만원, 적정 ${Math.round(a.lifeCycle.livingStandard.single.comfortable)}만원입니다. 50세 이상에게 물은 노후 생활비이고(국민연금연구원, 2024년 조사) 공식 빈곤선은 아닙니다. 퇴직 후 생활비, 관리비, 의료비, 건강보험료를 더해 가장 빠듯한 해와 비교합니다. 월세, 대출, 자녀, 간병에 쓰는 돈은 뺍니다.`} />
                <Row label="퇴직 후 일하기" value="필요한 월 소득" note="성공확률 70·80·90% 중 아직 넘지 못한 목표마다, 정한 나이가 되기 전까지 벌어야 하는 가장 적은 금액을 10만원 단위로 찾습니다. 월 500만원까지 찾습니다. 본 결과와 같은 방법으로 계산해서 그 금액으로 만든 계획의 성공확률과 같습니다." />
                <Row label="연령대별 월 수입·지출" value="구간 평균" note="퇴직, 국민연금 시작, 생활비를 줄이는 나이, 마지막 간병 기간에서 구간을 나눕니다. 월 투자 적립은 지출이 아니라 옮겨 담는 돈이라 뺐습니다. ‘연금 받기 전’은 퇴직한 뒤 국민연금이 나올 때까지입니다." />
                <Row label="계획의 끝" value="더 늦게 끝나는 사람" note="본인과 배우자 중 계획 수명에 더 늦게 닿는 사람에 맞춥니다. 배우자가 두 살 어리고 둘 다 90세까지면 본인 나이로 92세까지 계산합니다." />
                <Row label="오늘 돈" value="물가를 뺀 금액" note="모든 금액은 지금 물가로 바꾼 값입니다. 수익률, 연봉과 집값 상승률, 대출 금리는 해마다 몇 %인지 그대로 넣으면 계산할 때 물가를 뺍니다." />
            </dl>
          </Group>
          {/* 국민연금 */}
          <Group id="pension" title="국민연금·기초연금 (2026 기준)">
            <dl>
                <Row label="소득대체율 (40년 가입)" value={`${Math.round(p.pensionReplacementRate * 100)}%`} note="2026.1 연금개혁 반영. 가입연수에 비례해 단순 적용하며, 현재 가입자의 전체 가입기간에 적용된다고 가정합니다. 2025년까지의 가입기간은 실제로는 그때 비율을 쓰므로, 일찍 가입했다면 실제 연금이 더 많을 수 있습니다. 연금액 = 소득대체율 × (A값+B값)÷2 × 가입연수÷40." />
                <Row label="A값 (평균 월소득)" value={`${p.pensionAValueMonthly}만원/월`} note={`2026년 A값 3,193,511원. 연금을 받기 시작할 때까지 물가보다 연 ${p.npRealWageGrowth * 100}% 더 오른다고 봅니다. 받는 동안은 물가만큼만 오릅니다.`} />
                <Row label="기준소득월액 상·하한" value={`${p.npMaxBaseMonthly}만원 / ${p.npMinBaseMonthly}만원`} note="2026.7~2027.6 적용. 세전 월소득이 이 범위로 제한됩니다." />
                <Row label="조기/연기 수령" value="−6% · +7.2% /년" note="법정 개시연령 대비 조기 최대 −30%, 연기 최대 +36%. 시뮬레이션에 반영." />
                <Row label="최대 가입연수" value={`${p.maxNpYears}년`} note={`자동 계산은 ${p.contributionStartAge}세부터 퇴직까지의 ${about(p.npCoverageRatio)}로 봅니다. 60세까지 일하면 24년으로, 1985년생의 평균 가입기간(24.3년, 제5차 재정계산)에 맞췄습니다. ${p.npMandatoryUntilAge}세부터는 일해도 세지 않습니다. 사람마다 다르니 공단의 예상연금 금액을 직접 넣는 것이 좋습니다. 소득이 0이면 자동 추정 연금은 0.`} />
                <Row label="보험료 인상" value="9.5% → 2033년 13%" note="법에 정해진 일정입니다. 직장인은 절반을 냅니다. 인상분만큼 근로소득을 줄이고, 60세부터는 보험료를 빼지 않습니다." />
                <Row label="연금소득세" value={`${p.pensionTaxRate * 100}%`} note="노령연금 수령액에 적용(실효세율보다 높은 보수적 가정). 유족·기초연금은 비과세." />
                <Row label="유족연금" value={`사망자 NP × ${p.survivorPensionRatio * 100}%`} note="본인 노령연금과 중복 시 '본인+유족 30%' vs '유족 100%' 중 큰 쪽 선택. 개시 나이 무관." />
                <Row label="기초연금" value={`월 ${p.basicPension.monthlyFull}만원 (부부가 함께 받으면 각 −${p.basicPension.coupleReductionRate * 100}%)`} note={`65세+ 소득인정액 단독 ${p.basicPension.incomeThresholdSingle}만원/부부 ${p.basicPension.incomeThresholdCouple}만원 이하 시 지급. 재산 환산 = [(주택·보증금 − ${p.basicPension.assetBasicDeduction.toLocaleString()}만원) + (금융 − ${p.basicPension.financialDeduction.toLocaleString()}만원) − 대출] × 4% ÷ 12. 국민연금이 기준액의 1.5배를 넘으면 절반으로 감액.`} />
            </dl>
          </Group>
          {/* 생애주기 */}
          <Group id="living" title="생활비·의료비·간병비">
            <dl>
                <Row label="입력한 생활비" value="그대로 사용" note="나이에 따라 자동으로 줄이지 않습니다. 줄이는 것은 아래 두 가지뿐입니다." />
                <Row label={`${lc.lateLifeAge}세부터 줄이기`} value={`기본 −${lc.lateLifeSpendingCutDefault}%`} note="쓰는 돈의 세부 설정에서 바꿀 수 있습니다. 소득과 자산을 맞춰 비교하면 75세 이상은 65~74세보다 약 16% 적게 씁니다 (자본시장연구원, 2025.2)." />
                <Row label="한 사람만 남으면" value={`× ${lc.survivorSpendingRatio}`} note="1인 가구 지출은 2인 가구의 약 65%입니다 (가계동향조사, 2025.4분기~2026.3분기). 조금 넉넉하게 잡았습니다." />
                <Row label="의료비 (1인)" value={lc.medicalMonthlyByAge.filter(r => r.amount > 0).map(r => `${r.fromAge}세 ${r.amount}만원`).join(" → ") + "/월"} note="평균 본인부담(급여+비급여, 상한제 환급 후)입니다. 2025년 진료비와 2024년 본인부담률로 계산했습니다. 50세 전 의료비는 생활비에 넣어 주세요. 배율로 조정합니다." />
                <Row label="의료비 상승" value={`물가 +${lc.medicalInflationRealPremium}%p/년`} note="같은 나이의 본인부담은 2017~2025년에 물가보다 연 0.1~1.6%p 더 늘었습니다." />
                <Row label="간병비 (1인)" value={`마지막 ${lc.careYearsDefault}년 · 월 ${lc.careMonthlyCostDefault}만원`} note={`추정입니다. 요양병원 공동간병은 월 60~90만원, 간병인을 혼자 쓰면 월 370만원쯤입니다 (보건복지부, 2026.12). 물가보다 연 ${lc.careInflationRealPremium}%p 더 오른다고 봅니다. 끄거나 바꿀 수 있습니다.`} />
            </dl>
          </Group>
          {/* 자산 규칙 */}
          <Group id="asset" title="자산·세금·건강보험">
            <dl>
                <Row label="돈을 꺼내는 순서" value="예금 → 투자" note="부족한 돈은 예금·현금에서 먼저 꺼내고, 모자라면 투자·퇴직연금에서 꺼냅니다." />
                <Row label="세후 소득 환산" value="2026 근로소득세 + 4대보험" note={`근로소득공제 구간표·세액공제 반영, 근로자 4대보험 약 9.7%(국민연금 ${a.taxModel.socialInsurance.np * 100}%·건보 ${a.taxModel.socialInsurance.hi * 100}%·장기요양·고용 0.9%). 본인 1인 기준이며 부양가족·연말정산 공제는 제외한 보수적 추정.`} />
                <Row label="남는 돈" value={`투자로 월 ${KR_DEFAULTS.monthlyAddSaving}만원`} note="일하는 동안 남는 돈은 모두 모으고, 그중 이만큼을 투자로, 나머지를 예금으로 보냅니다. 가구 예시와 예전 계획은 금액이 다를 수 있으며, 그때는 가진 돈의 세부 설정에 나옵니다." />
                <Row label="DC 연간 적립" value="세전 연봉 ÷ 12" note="퇴직급여로 DC를 고른 경우(기본). 매년 세전 월급만큼 투자·퇴직연금에 더합니다. 회사가 더 넣어 주는 돈과 수수료는 넣지 않았습니다." />
                <Row label="퇴직금 세율" value="6.6%" note="퇴직급여로 퇴직금을 고른 경우. DC 적립과 함께 더하지 않음. 퇴직 시점 세전 월급 × (지금까지 근속연수 + 퇴직까지 남은 햇수) 기준. 세금은 이 비율로 단순하게 떼고 나머지를 예금에 넣습니다." />
                <Row label="관리비·월세" value={`물가 +${(a.housingInflation.maintenanceRealAnnual * 100).toFixed(1)}%p · 물가와 같게`} note="2005~2025년에 공동주택관리비는 물가보다 연 2.1%p, 전기·가스는 0.3%p 더 올랐고 월세는 덜 올랐습니다 (소비자물가지수)." />
                <Row label="전세 보증금" value="2년마다 집값만큼 인상" note="입력한 집값 상승률만큼 보증금을 올리고, 더 낸 돈을 지출로 잡습니다." />
                <Row label="주택연금" value={`대출 연 ${(a.homePension.loanGrowthRate * 100).toFixed(2)}%`} note="2026년 6월 월지급금 일람표(종신·정액형)를 씁니다. 받는 금액은 고정이라 물가만큼 가치가 줄어듭니다. 공시가격은 시세의 69%로 봅니다. 월지급금은 소득으로 보지 않습니다. 기초연금은 받은 돈을 빚으로 빼 주고, 건강보험료는 집을 재산에 그대로 넣습니다." />
                <Row label="주택대출" value="명목 금리·고정 원리금" note="입력 금리로 이자가 붙고 월 원리금은 그대로라, 물가가 오르면 실제 부담은 줄어듭니다. 퇴직 후에는 생활비와 원리금을 먼저 내고 남는 돈으로 원금을 미리 갚습니다. 적극 상환은 2년 치 지출을 남기고 나머지 예금도 씁니다. 중도상환수수료와 금리 변동은 넣지 않았습니다." />
                <Row label="올해" value="남은 달만" note="잔액을 넣은 달부터 12월까지만 올해 수입, 지출, 수익, 이자를 더합니다. 달을 저장하지 않은 예전 계획은 1년 치를 모두 더합니다. 해가 바뀌면 잔액을 1월 금액으로 보고 새해 1년 치를 모두 더하니, 잔액을 새로 넣어 주세요." />
                <Row label="집 축소" value={`이사 비용 ${ar.downsizeCostRateDefault}%`} note="집값 차액에서 이사 비용을 빼고, 남은 대출을 먼저 갚은 뒤 나머지를 예금에 넣습니다. 모자라면 남은 대출은 같은 조건으로 새 집에 이어집니다. 이사 비용은 파는 집값에 대한 비율이고 중개보수, 취득세, 이사·등기비를 합친 추정입니다. 바꿀 수 있습니다." />
                <Row label="돈이 바닥나면" value={`보증금 ${ar.fallbackDepositOnRent.toLocaleString()}만 · 월세 ${ar.fallbackMonthlyRent}만원`} note={`집 축소를 고르면(그대로 살기는 세부 설정에서 켰을 때만), 집을 줄인 뒤 금융자산이 ${ar.housingLiquidationThreshold}만원 아래로 내려갈 때 그 집을 팔고 월세로 옮깁니다. 이사 비용과 남은 대출을 먼저 내고 보증금을 뺀 나머지를 예금에 넣습니다. 금액은 2026년 11월 전국 주택의 중위 월세와 보증금(한국부동산원)이고, 월세는 물가만큼 오른다고 봅니다.`} />
                <Row label="건강보험료 추정" value="지역가입자 단순 근사" note={`퇴직 후 (소득+연금소득×${hi.pensionIncomeRatio * 100}%)×${(hi.rate * 100).toFixed(2)}% + 재산(시세×${hi.propertyAssessRatio} → 1억 공제 후 점수×${hi.pointValue}원), 장기요양 +${(hi.ltcRate * 100).toFixed(2)}%. 배우자가 근로 중이고 소득 ${hi.dependentIncomeLimit.toLocaleString()}만원·재산 ${(hi.dependentPropertyLimit / 10000).toFixed(1)}억 이하면 피부양자(0원). 재산 점수는 공식 표의 근사치입니다.`} />
            </dl>
          </Group>
          {/* 시장 충격 */}
          <Group id="shock" title="시장 충격 · 몬테카를로">
            <dl>
                <Row label="몬테카를로" value={`${a.monteCarlo.runs.toLocaleString()}회 · 로그정규`} note="입력 수익률을 연복리(중앙값)로 보고 매년 수익률을 무작위 추출(표준편차=변동성, 고정 시드, 투자·퇴직연금만). 그래서 수익률이 일정한 결과가 몬테카를로의 한가운데 경로와 같습니다. 성공확률 = 수명까지 한 해도 자금이 부족하지 않은 비율." />
                <Row label="경미" value="−5%p, 3년" note={STRESS_PRESETS.mild.desc} />
                <Row label="중간" value="−10%p, 5년" note={STRESS_PRESETS.severe.desc} />
                <Row label="2008" value="−30%p → +10%p 2년" note={STRESS_PRESETS["2008"].desc} />
            </dl>
          </Group>
          {/* 한계 */}
          <Group id="missing" title="넣지 않은 것">
            <ul className="mt-2 text-sm text-slate-700 leading-relaxed list-disc pl-4 space-y-0.5">
              <li>잉여 현금은 전액 저축된다고 가정합니다(낙관적). 차량 교체·여행·경조사·부모 부양 같은 비정기 지출은 생활비에 포함해 입력해 주세요.</li>
              <li>퇴직 직후 1~2년은 전년도 소득 기준으로 건보료가 부과되어 추정보다 높을 수 있습니다(임의계속가입 등으로 완화 가능).</li>
              <li>퇴직 후 다시 일할 때 국민연금에 더 가입하거나 직장 건강보험에 드는 것은 반영하지 않습니다. 월평균소득금액이 약 {p.npEarningsLimitMonthly}만원 이상이면 노령연금이 깎이지만 이것도 빼지 않습니다(2026년 기준).</li>
              <li>자녀 결혼·독립 자금, 상속·증여는 반영하지 않습니다.</li>
              <li>세금은 본인 1인 근로소득 기준 추정이며 금융소득종합과세·양도세·재산세는 반영하지 않습니다.</li>
            </ul>
          </Group>
        </div>

        <div className="mt-5 flex justify-between items-center">
          <a href="https://www.nps.or.kr" target="_blank" rel="noopener" className="inline-flex items-center min-h-[44px] text-[13px] text-slate-700 hover:text-slate-900 underline">국민연금공단 →</a>
          <button onClick={onClose} aria-label="모델 가정 닫기" className="px-4 py-2 text-sm bg-slate-900 text-white rounded-lg hover:bg-slate-700">닫기</button>
        </div>
      </div>
    </div>
  );
}


export { useModalBehavior, AssumptionsModal };

