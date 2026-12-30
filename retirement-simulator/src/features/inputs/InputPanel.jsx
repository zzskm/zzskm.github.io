import React, { useContext } from "react";
import { ASSUMPTIONS } from "../../model/assumptions.js";
import { KR_DEFAULTS } from "../../model/defaults.js";
import { autoPensionStartAge, pensionClaimFactor, autoNpYears } from "../../model/pension.js";
import { homePlan, isAlreadyRetired, retirementStartAge, serviceYearsAtRetirement, severanceMode, severancePatch } from "../../model/effectiveInput.js";
import { STRESS_PRESETS } from "../../model/scenarios.js";
import { FieldContext } from "../../components/NumericField.jsx";
import { Section, Toggle } from "../../components/Section.jsx";
import { HomePlanFields, homePlanSummary } from "../../components/HomePlanFields.jsx";
import { LateLifeCutField, CareFields } from "../../components/LaterLifeFields.jsx";
import { about } from "../../utils/formatting.js";
import { lifespanPatch } from "../../state/inputUpdates.js";
import { Num, Note, Choice, FamilyFields, IncomeFields, PensionFields, SideWorkFields, SpendingFields, AssetFields, HousingFields } from "./CoreFields.jsx";

const medicalScaleText = ASSUMPTIONS.lifeCycle.medicalMonthlyByAge.filter(r => r.amount > 0).map(r => `${r.fromAge}세 ${r.amount}만원`).join(" · ");
const percent = v => `${v.toFixed(1)}%`;

// 하나뿐인 입력 화면. 자주 고치는 값은 바로 보이고 나머지는 묶음마다 '세부 설정'에 접혀 있다.
export function InputPanel({ input, result, onChange, onPatch }) {
  const { errors = {} } = useContext(FieldContext);
  const f = { input, onChange };
  const own = input.housingMode === "own", retired = isAlreadyRetired(input), spouse = input.spouseEnabled;
  const lifespans = [85, 90, 95].filter(age => age > input.currentAge);
  // 없애기로 한 설정이다. 다른 값을 넣어 둔 예전 계획에서만 보이고 고칠 수 있다.
  const custom = key => input[key] !== KR_DEFAULTS[key];
  return <div className="break-keep">
    <Section title="나와 가족" more={`계획 수명 ${input.selfLifeExpectancy}세${input.children.length ? " · 자녀비" : ""}`}
      forceOpen={!!(errors.selfLifeExpectancy || errors.spouseLifeExpectancy)}
      details={<>
        <Num k="selfLifeExpectancy" label="계획 수명" {...f} hint="평균 수명은 82~87세지만 절반은 더 오래 삽니다. 90세 이상을 권합니다." />
        {lifespans.length > 0 && <div className="flex items-center gap-1.5 mb-3 flex-wrap" role="group" aria-label="계획 수명 빠른 선택">
          {lifespans.map(age => {
            const patch = lifespanPatch(input, age), on = Object.entries(patch).every(([k, v]) => input[k] === v);
            return <button key={age} type="button" aria-pressed={on} onClick={() => onPatch(patch)}
              className={`px-3 rounded-full border text-sm ${on ? "bg-slate-900 text-white border-slate-900" : "border-field text-slate-700 hover:bg-slate-50"}`}>{age}세</button>;
          })}
          {spouse && <span className="text-sm text-slate-600">부부 함께</span>}
        </div>}
        {spouse && <Num k="spouseLifeExpectancy" label="배우자 계획 수명" {...f} />}
        {input.children.length > 0 && <Num k="childCostMultiplier" label="자녀비 배율" {...f} hint="1.0이면 한 달에 0~6세 50만, 초중고 80만, 대학 150만원입니다." />}
      </>}>
      <FamilyFields {...f} />
    </Section>

    <Section title="버는 돈" more="연금 시작 나이, 퇴직 후 소득, 퇴직급여" forceOpen={!!errors.selfPensionStartAge} details={<>
      {spouse && <PensionFields person="spouse" {...f} />}
      <PensionTiming person="self" {...f} />
      {spouse && <PensionTiming person="spouse" {...f} />}
      <Toggle label="기초연금 반영" value={input.applyBasicPension !== false} onChange={onChange("applyBasicPension")} hint="65세부터, 소득과 재산이 기준보다 적을 때만 더합니다." />
      {!retired && <Num k="salaryGrowthRate" label="연봉 상승률" {...f} hint="물가 상승을 포함한 비율입니다." />}
      <SideWorkFields {...f} />
      {!retired && <>
        <Choice label="퇴직급여" value={severanceMode(input)} options={[["dc", "퇴직연금 (DC)"], ["lump", "퇴직금 한 번에"], ["none", "없음"]]} onChange={mode => onPatch(severancePatch(mode))} />
        <Note>{{
          dc: "일하는 동안 매년 세전 연봉의 1/12을 투자·퇴직연금에 더합니다.",
          lump: `퇴직할 때 ${serviceYearsAtRetirement(input)}년 치를 예금에 한 번 더합니다.`,
          none: "퇴직급여를 더하지 않습니다.",
        }[severanceMode(input)]}</Note>
        {severanceMode(input) === "lump" && <Num k="serviceYears" label="지금 직장 근속연수" {...f} hint="예전 직장에서 받은 퇴직금은 가진 돈에 넣어 주세요." />}
      </>}
    </>}>
      <IncomeFields {...f} />
    </Section>

    <Section title="쓰는 돈" more="75세부터 줄이기, 의료비, 간병비" details={<>
      <LateLifeCutField input={input} onChange={onChange("lateLifeSpendingCut")} />
      <Toggle label="노년기 의료비 반영" value={input.applyMedicalCost !== false} onChange={onChange("applyMedicalCost")} hint="50세부터 평균 본인부담을 생활비와 따로 더합니다." />
      {input.applyMedicalCost !== false && <Num k="medicalCostMultiplier" label="의료비 배율" {...f} hint={`1.0이면 1인 월 ${medicalScaleText}입니다. 큰 병에 대비하려면 높이세요.`} />}
      <CareFields {...f} />
      <Toggle label="건강보험료 반영" value={input.applyHealthInsurance} onChange={onChange("applyHealthInsurance")} hint="퇴직 후 지역가입자로 추정합니다. 배우자가 일하면 피부양자가 될 수 있습니다." />
      <Note>참고: 50세 이상이 답한 노후 생활비는 부부 최소 216.6만 · 적정 298.1만, 개인 최소 139.2만 · 적정 197.6만원입니다 (국민연금연구원). 부부 중 한 사람만 남으면 생활비를 70%로 계산합니다.</Note>
    </>}>
      <SpendingFields {...f} />
    </Section>

    <Section title="가진 돈" more={`수익률 투자 ${percent(input.investmentReturnRate)} · 예금 ${percent(input.savingsReturnRate)}`} details={<>
      <Num k="investmentReturnRate" label="투자 수익률" {...f} hint="해마다 평균 몇 % 늘지입니다. 물가 상승을 포함합니다." />
      <Num k="savingsReturnRate" label="예금 수익률" {...f} />
      <Num k="returnVolatility" label="투자 수익률이 흔들리는 폭" {...f} hint="성공확률에 씁니다. 주식 위주 15~20, 섞으면 10~12, 채권 위주 5~8." />
      {custom("monthlyAddSaving") && <Num k="monthlyAddSaving" label="남는 돈 중 투자로 보내는 금액" {...f} hint={`기본값은 월 ${KR_DEFAULTS.monthlyAddSaving}만원입니다. 나머지는 예금에 쌓입니다.`} />}
    </>}>
      <AssetFields {...f} />
    </Section>

    <Section title="집과 대출" more={own ? `관리비, 노후 집 활용: ${homePlanSummary(input)}` : "관리비"} details={<>
      <Num k="housingMaintenance" label="월 관리비" {...f} />
      {own && <>
        <h4 className="text-sm font-medium text-slate-800 mb-2">노후 집 활용</h4>
        <HomePlanFields input={input} result={result} onChange={onChange} onPatch={onPatch} />
      </>}
      {input.housingMode !== "monthly_rent" && <Num k="houseInflationRate" label="집값 상승률" {...f} hint={own ? undefined : "전세 보증금을 올릴 때 씁니다."} />}
      {own && input.hasMortgage && <>
        <Num k="mortgageRate" label="대출 금리" {...f} hint="끝까지 같은 금리로 계산합니다." />
        <Choice label="퇴직 후 대출 갚기" value={input.mortgagePriority ?? "surplus"} options={[["scheduled", "정해진 원리금만"], ["surplus", "남는 돈으로 더"], ["buffered", "예금으로도 더"]]} onChange={onChange("mortgagePriority")} />
        <Note>{{
          scheduled: "매달 원리금만 갚습니다.",
          surplus: "생활비와 원리금을 내고 남는 돈으로 원금을 더 갚습니다.",
          buffered: "2년 치 지출을 남기고 나머지 예금으로도 원금을 갚습니다. 투자 자산은 쓰지 않습니다.",
        }[input.mortgagePriority ?? "surplus"]} 중도상환수수료는 넣지 않았습니다.</Note>
      </>}
      {own && homePlan(input) !== "downsize" && <Toggle label="돈이 모자라면 월세로 옮기기" value={input.allowAutoHousingConversion === true} onChange={onChange("allowAutoHousingConversion")}
        hint="퇴직 후 금융자산이 600만원 아래로 내려가면 집을 팔고 보증금과 월세로 옮긴다고 봅니다. 주택연금을 받는 집은 팔지 않습니다." />}
    </>}>
      <HousingFields {...f} />
    </Section>

    <Section title="물가와 시장 충격" more={`물가 ${percent(input.inflationRate)}`} details={<>
      <Num k="inflationRate" label="물가 상승률" {...f} />
      <Choice label={retired ? "지금부터 시장 충격" : "퇴직 직후 시장 충격"} value={input.stressTest} options={Object.entries(STRESS_PRESETS).map(([key, p]) => [key, p.label])} onChange={onChange("stressTest")} />
      {input.stressTest !== "none" && <>
        <Note>{STRESS_PRESETS[input.stressTest]?.desc.replace("퇴직 직후", retired ? "지금부터" : "퇴직 직후")}</Note>
        <Toggle label="모든 결과에 충격 반영" value={input.projectionStress === true} onChange={onChange("projectionStress")} hint="끄면 자산 그래프에서 겹쳐 보기만 합니다." />
      </>}
      {custom("scenarioBandSpread") && <Num k="scenarioBandSpread" label="그래프 띠의 수익률 폭" {...f} hint={`기본값은 ±${KR_DEFAULTS.scenarioBandSpread}%p입니다.`} />}
    </>} />
  </div>;
}

function PensionTiming({ person, input, onChange }) {
  const self = person === "self", who = self ? "" : "배우자 ", f = { input, onChange };
  const legal = autoPensionStartAge(self ? input.currentAge : input.spouseCurrentAge);
  const start = `${person}PensionStartAge`, auto = `${person}NpAutoMode`, retireAge = self ? input.retireAge : input.spouseRetireAge;
  return <>
    <Num k={start} label={`${who}국민연금 시작 나이`} {...f}
      hint={`법으로 정한 나이는 ${legal}세입니다. ${input[start] === legal ? "일찍 받으면 줄고 늦게 받으면 늡니다." : `이 나이에 받으면 ${pensionClaimFactor(input[start], legal).toFixed(2)}배입니다.`}`} />
    {input[`${person}NpInputMode`] !== "manual" && <>
      <Toggle label={`${who}가입기간 자동 계산`} value={input[auto]} onChange={onChange(auto)}
        hint={`보통 사람 기준으로 ${autoNpYears(retireAge)}년으로 봅니다. 25세부터 ${Math.min(retireAge, ASSUMPTIONS.krPolicy.npMandatoryUntilAge)}세 전까지의 ${about(ASSUMPTIONS.krPolicy.npCoverageRatio)}입니다.`} />
      {!input[auto] && <Num k={`${person}NpYears`} label={`${who}국민연금 가입기간`} {...f} />}
    </>}
  </>;
}
