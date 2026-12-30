import React from "react";
import { UI_RANGES } from "../../model/defaults.js";
import { CURRENT_YEAR, ASSUMPTIONS } from "../../model/assumptions.js";
import { estimatedPensionMonthlyFor } from "../../model/pension.js";
import { isAlreadyRetired, retirementStartAge, sideWorkEndAge } from "../../model/effectiveInput.js";
import { NumericField, SalaryInput } from "../../components/NumericField.jsx";
import { Toggle } from "../../components/Section.jsx";
import { BalanceMonth } from "../../components/BalanceMonth.jsx";
import { resizeChildren, monthlyBudget } from "../../components/quickEntry.js";
import { fmt만원 } from "../../utils/formatting.js";

// 입력 화면과 빠른 설정이 함께 쓰는 기본 항목. onChange(키)(값) 하나로 바꾼다.
export const Num = ({ k, label, input, onChange, ...props }) =>
  <NumericField fieldKey={k} label={label} value={input[k]} {...UI_RANGES[k]} onChange={onChange(k)} {...props} />;
const eok = v => v >= 10000 ? fmt만원(v) : null;   // 1억이 넘을 때만 읽기 쉬운 단위로 한 번 더 보여준다
export const Note = ({ children }) => <p className="mb-3 text-sm leading-snug text-slate-600">{children}</p>;
// 나란한 두 칸은 이름, 입력칸, 도움말, 슬라이더의 줄을 맞춘다
export const Pair = ({ children }) => <div className="grid grid-cols-2 gap-x-3 items-start [&>.numeric-field]:grid [&>.numeric-field]:row-span-4 [&>.numeric-field]:grid-rows-subgrid">{children}</div>;
export function Choice({ label, value, options, onChange }) {
  return (
    <label className="mb-3 flex items-center justify-between gap-2 text-sm text-slate-700">
      <span className="min-w-0">{label}</span>
      <select aria-label={label} value={value} onChange={e => onChange(e.target.value)} className="border border-field rounded-md px-2 py-2 bg-white max-w-[65%]">
        {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </select>
    </label>
  );
}

// lifespans: 빠른 설정에서 나이가 계획 수명을 넘었을 때 그 자리에서 고칠 수 있게 함께 보일 칸
export function FamilyFields({ input, onChange, lifespans = [] }) {
  const f = { input, onChange };
  const lifespan = (k, label) => lifespans.includes(k) && <Num k={k} label={label} {...f} hint="몇 살까지의 돈을 볼지 정합니다." />;
  const setChildren = onChange("children");
  return <>
    <Pair>
      <Num k="currentAge" label="현재 나이" {...f} />
      <Num k="retireAge" label="퇴직 나이" {...f} />
    </Pair>
    {isAlreadyRetired(input)
      ? <p role="status" className="mb-3 rounded-md border border-blue-200 bg-blue-50 p-2.5 text-sm leading-snug text-slate-800">퇴직 나이({input.retireAge}세)가 지나 <b>이미 은퇴한 계획</b>으로 계산합니다. 받은 퇴직금은 가진 돈에 넣어 주세요.</p>
      : <Note>이미 은퇴했다면 실제로 퇴직한 나이를 넣으세요.</Note>}
    {lifespan("selfLifeExpectancy", "계획 수명")}
    <Toggle label="배우자 있음" value={input.spouseEnabled} onChange={onChange("spouseEnabled")} />
    {input.spouseEnabled && <Pair>
      <Num k="spouseCurrentAge" label="배우자 현재 나이" {...f} />
      <Num k="spouseRetireAge" label="배우자 퇴직 나이" {...f} />
    </Pair>}
    {input.spouseEnabled && lifespan("spouseLifeExpectancy", "배우자 계획 수명")}
    <Choice label="자녀 수" value={input.children.length} options={[0, 1, 2, 3, 4, 5].map(n => [n, `${n}명`])}
      onChange={n => setChildren(resizeChildren(input.children, n))} />
    {input.children.length > 0 && <Pair>
      {input.children.map((child, n) => <NumericField key={child.id} label={`자녀 ${n + 1} 출생연도`} value={child.birthYear} min={1900} max={CURRENT_YEAR} unit="년"
        onChange={birthYear => setChildren(input.children.map((c, j) => j === n ? { ...c, birthYear } : c))} />)}
    </Pair>}
    {input.children.some(c => c.birthYear === CURRENT_YEAR) && <Note>새로 넣은 자녀는 올해 태어난 것으로 시작합니다. 실제 출생연도로 고쳐 주세요.</Note>}
  </>;
}

const PERSON = { self: "본인", spouse: "배우자" };
export function PensionFields({ person, input, onChange }) {
  const mode = `${person}NpInputMode`, name = `${PERSON[person]} 국민연금`;
  return <>
    <Choice label={name} value={input[mode]} options={[["auto", "추정"], ["manual", "직접 입력"]]} onChange={onChange(mode)} />
    {input[mode] === "manual"
      ? <Num k={`${person}NpManualMonthly`} label={`${PERSON[person]} 예상 국민연금`} input={input} onChange={onChange} hint="오늘 가치 금액을 넣어 주세요." />
      : <Note>{(input[`${person}CurrentSalary`] ?? 0) > 0
          ? `월 약 ${Math.round(estimatedPensionMonthlyFor(input, person))}만원으로 추정했습니다. 공단의 예상연금 금액을 직접 넣으면 더 정확합니다.`
          : "소득이 0이면 0원으로 추정합니다. 가입한 적이 있으면 직접 넣어 주세요."}</Note>}
  </>;
}

export function IncomeFields({ input, onChange }) {
  const salary = person => <SalaryInput name={PERSON[person]} netAnnual={input[`${person}CurrentSalary`]} basis={input[`${person}SalaryBasis`] ?? "gross"}
    onChangeNet={onChange(`${person}CurrentSalary`)} onChangeBasis={onChange(`${person}SalaryBasis`)} />;
  return <>
    {salary("self")}
    {isAlreadyRetired(input) && <Note>은퇴한 뒤에는 본인 소득을 국민연금 추정에만 씁니다. 퇴직 전 금액을 넣어 주세요.</Note>}
    {input.spouseEnabled && salary("spouse")}
    <PensionFields person="self" input={input} onChange={onChange} />
  </>;
}

export function SideWorkFields({ input, onChange }) {
  const end = sideWorkEndAge(input), start = retirementStartAge(input), f = { input, onChange };
  return <>
    <Num k="postRetireSideIncome" label="퇴직 후 일해서 버는 월 소득" {...f} hint="재취업이나 부업으로 버는 세후 금액입니다. 오늘 돈으로 넣으세요." />
    <Num k="postRetireWorkUntilAge" label="몇 세까지 일할지" {...f} value={end}
      hint={end > start
        ? `${end}세가 되기 전까지 번다고 봅니다.${input.postRetireWorkUntilAge === null ? " 정하지 않으면 국민연금 시작 나이를 따라갑니다." : ""}`
        : `${start}세보다 늦어야 이 소득을 더합니다.`} />
    {input.postRetireSideIncome > 0 && <Note>다시 일하면서 국민연금을 더 내거나 직장 건강보험에 드는 것은 반영하지 않습니다.{end > Math.max(start, input.selfPensionStartAge) && ` 국민연금을 받는 동안 월평균소득금액이 약 ${ASSUMPTIONS.krPolicy.npEarningsLimitMonthly}만원 이상이면 연금이 깎일 수 있지만 이것도 빼지 않습니다(2026년 기준).`}</Note>}
  </>;
}

export function SpendingFields({ input, onChange }) {
  const f = { input, onChange }, retired = isAlreadyRetired(input);
  const gap = retirementStartAge(input) < input.selfPensionStartAge;
  return <>
    <Note>대출·월세·관리비·자녀비는 따로 더하니 빼고 넣으세요. 차량, 여행, 경조사처럼 가끔 쓰는 돈은 넣으세요.</Note>
    {!retired && <>
      <Num k="workingLivingCost" label="지금 월 생활비" {...f} hint="50세 전 의료비도 넣으세요." />
      <Budget input={input} />
    </>}
    {gap && <Num k="bridgeLivingCost" label="퇴직 후 연금 받기 전 월 생활비" {...f} />}
    <Num k="retirementLivingCost" label="연금 받는 동안 월 생활비" {...f}
      hint={input.lateLifeSpendingCut > 0 ? `${ASSUMPTIONS.lifeCycle.lateLifeAge}세부터는 ${input.lateLifeSpendingCut}% 줄인다고 봅니다. 세부 설정에서 바꿀 수 있습니다.` : undefined} />
  </>;
}

// 생활비를 잘못 넣었는지 스스로 알아볼 수 있게 한 달 수입과 맞춰 본다
function Budget({ input }) {
  const { living, children, housing, total, income, left } = monthlyBudget(input);
  const won = n => `${Math.round(n).toLocaleString()}만원`;
  return (
    <p data-monthly-budget className="mb-3 rounded-md bg-slate-50 border border-slate-200 p-2.5 text-sm leading-snug text-slate-700">
      지금 한 달에 약 <b>{won(total)}</b>을 씁니다 (생활비 {won(living)}{children > 0 ? ` + 자녀 ${won(children)}` : ""}{housing > 0 ? ` + 집·대출 ${won(housing)}` : ""}).{" "}
      {left >= 0
        ? <>세후 소득 {won(income)}에서 남는 약 <b>{won(left)}</b>은 모두 모은다고 봅니다.</>
        : <>세후 소득 {won(income)}보다 <b>{won(-left)}</b> 많아 모아 둔 돈을 꺼내 씁니다.</>}
    </p>
  );
}

export function AssetFields({ input, onChange }) {
  const f = { input, onChange, format: eok };
  return <>
    <Num k="savingsBalance" label="예금·현금" {...f} />
    <Num k="investmentBalance" label="투자·퇴직연금" {...f} hint="주식, ETF, DC, IRP, 연금저축을 한 번씩만 더하세요." />
    <BalanceMonth input={input} onChange={onChange} />
  </>;
}

export function HousingFields({ input, onChange }) {
  const f = { input, onChange };
  return <>
    <Choice label="주거 형태" value={input.housingMode} options={[["own", "자가"], ["jeonse", "전세"], ["monthly_rent", "월세"]]} onChange={onChange("housingMode")} />
    {input.housingMode === "own" ? <>
      <Num k="housePrice" label="집값 (시세)" {...f} format={eok} />
      <Toggle label="주택 대출 있음" value={input.hasMortgage} onChange={onChange("hasMortgage")} />
      {input.hasMortgage && <>
        <Num k="mortgageBalance" label="대출 잔액" {...f} format={eok} />
        <Num k="monthlyMortgagePayment" label="매달 갚는 돈 (원리금)" {...f} />
      </>}
    </> : <>
      <Num k="deposit" label="보증금" {...f} format={eok} hint={input.housingMode === "jeonse" ? "2년마다 오른 집값만큼 더 낸다고 봅니다." : undefined} />
      {input.housingMode === "monthly_rent" && <Num k="monthlyRent" label="월세" {...f} />}
    </>}
  </>;
}
