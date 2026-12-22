import { KR_DEFAULTS } from '../../model/defaults.js';
import { grossToNetAnnual } from '../../model/taxation.js';
import { ASSUMPTIONS } from '../../model/assumptions.js';
import { normalizeInput } from '../../state/migration.js';

// 2026 기준 중위소득 (원/월). https://www.mohw.go.kr/menu.es?mid=a10708010300
// 세금과 사회보험료를 빼기 전 가구소득(경상소득)을 바탕으로 정한 복지 기준선이다 (국민기초생활 보장법 제6조의2).
// 여기서는 전부 세전 근로소득으로 보고 세후로 바꾼다. 소득 분배, 집, 자산, 나이는 지어낸 예시다.
export const HOUSEHOLD_MEDIAN_2026 = Object.freeze({
  1: 2564238,
  2: 4199292,
  3: 5359036,
  4: 6494738,
  5: 7556719,
});

// 가구원 수별 월평균 소득·소비지출 (천원). 가계동향조사 표 1.8, 2025년 4분기~2026년 3분기의 단순 평균 (공식 연간값이 아니다)
// https://eiec.kdi.re.kr/policy/materialView.do?num=277383 (4분기), num=285882 (2분기), num=290203 (3분기)
const SURVEY = Object.freeze({
  1: { income: 3177, spending: 1799, health: 141, housing: 328 },
  2: { income: 5135, spending: 2763, health: 274, housing: 338 },
  3: { income: 7545, spending: 4012, health: 306, housing: 432 },
  4: { income: 8518, spending: 5088, health: 321, housing: 455 },
  5: { income: 9101, spending: 5412, health: 317, housing: 471 },
});
const PRESET_BASE_YEAR = 2026;
const childCostIn = birthYear => ASSUMPTIONS.lifeCycle.childMonthlyCosts
  .find(row => PRESET_BASE_YEAR - birthYear >= row.minAge && PRESET_BASE_YEAR - birthYear <= row.maxAge)?.amount ?? 0;

// 조사의 평균소득은 기준 중위소득보다 높으므로, 소득 대비 지출 비율을 중위소득에 적용한다.
// 모델이 따로 더하는 돈(주거비, 자녀비, 50세 이후 의료비)은 생활비에서 뺀다.
// 자녀가 독립한 뒤에는 2인 가구의 지출 비율을 그 가구 소득에 적용한다. 소득이 높은 가구는 은퇴 후 생활비도 높다.
function surveyCosts(size, children) {
  const scaled = (n, keys) => keys.reduce((sum, [key, sign]) => sum + sign * SURVEY[n][key], 0)
    / SURVEY[n].income * HOUSEHOLD_MEDIAN_2026[size] / 10000;   // 만원/월
  const later = Math.round(scaled(Math.min(size, 2), [['spending', 1], ['housing', -1], ['health', -1]]));
  return {
    living: Math.round(scaled(size, [['spending', 1], ['housing', -1]]) - children.reduce((sum, y) => sum + childCostIn(y), 0)),
    bridge: later, retirement: later,
    housing: Math.round(scaled(size, [['housing', 1]])),
  };
}

const examples = [
 { id:'solo', label:'솔로', size:1, children:[], selfShare:1,
   maintenance:12,   // 월세를 따로 내므로 조사의 주거비 대신 관리비·공과금만 (예시)
   housing:'monthly_rent', deposit:1000, rent:60, house:0, mortgage:0, payment:0,
   savings:1500, investments:1500, monthlySaving:15 },
 { id:'couple', label:'무자녀 부부', size:2, children:[], selfShare:0.6,
   housing:'jeonse', deposit:15000, rent:0, house:0, mortgage:0, payment:0,
   savings:2200, investments:3200, monthlySaving:25 },
 { id:'one-child', label:'1자녀', size:3, children:[2018], selfShare:0.65,
   housing:'own', deposit:0, rent:0, house:28000, mortgage:14000, payment:85,
   savings:2500, investments:4000, monthlySaving:30 },
 { id:'two-children', label:'2자녀', size:4, children:[2018,2023], selfShare:0.65,
   housing:'own', deposit:0, rent:0, house:32000, mortgage:17000, payment:100,
   savings:3500, investments:5500, monthlySaving:40 },
 { id:'three-children', label:'3자녀', size:5, children:[2016,2020,2024], selfShare:0.65,
   housing:'own', deposit:0, rent:0, house:35000, mortgage:19000, payment:115,
   savings:4000, investments:6500, monthlySaving:50 },
].map(({maintenance,...example}) => {
  const {housing:surveyHousing,...costs}=surveyCosts(example.size,example.children);
  return {...example,...costs,maintenance:maintenance??surveyHousing};
});

export const HOUSEHOLD_PRESETS = Object.freeze(examples.map(({children,...example})=>Object.freeze({
 ...example,
 children: Object.freeze(children.slice()),
 medianMonthlyWon: HOUSEHOLD_MEDIAN_2026[example.size],
 description: example.size===1?'1인 단독소득·월세 예시':
   example.size===2?'맞벌이·전세 예시':`맞벌이·자가·자녀 ${children.length}명 예시`,
})));

export function createHouseholdPresetInput(id) {
 const preset=HOUSEHOLD_PRESETS.find(p=>p.id===id);
 if(!preset) throw new RangeError('Unknown household preset');
 // The benchmark is before tax; the calculation engine expects NET annual income in 만원.
 const householdGross = Math.round(preset.medianMonthlyWon*12/10000);
 const selfGross = Math.round(householdGross*preset.selfShare);
 const selfAnnual = Math.round(grossToNetAnnual(selfGross));
 const spouseAnnual = preset.size>1?Math.round(grossToNetAnnual(householdGross-selfGross)):0;
 return normalizeInput({
  ...KR_DEFAULTS,
  currentAge:40,retireAge:60,selfLifeExpectancy:90,
  selfPensionStartAge:65,selfCurrentSalary:selfAnnual,selfSalaryBasis:'gross',
  spouseEnabled:preset.size>1,spouseCurrentAge:38,spouseRetireAge:60,
  spouseLifeExpectancy:90,spousePensionStartAge:65,
  spouseCurrentSalary:spouseAnnual,spouseSalaryBasis:'gross',
  selfNpInputMode:'auto',spouseNpInputMode:'auto',selfNpAutoMode:true,spouseNpAutoMode:true,
  selfNpYears:0,spouseNpYears:0,postRetireSideIncome:0,
  children:preset.children.map((birthYear,n)=>({id:`median-${preset.id}-child-${n+1}`,birthYear})),
  childCostMultiplier:1,
  housingMode:preset.housing,deposit:preset.deposit,monthlyRent:preset.rent,
  hasMortgage:preset.mortgage>0,housePrice:preset.house,
  mortgageBalance:preset.mortgage,monthlyMortgagePayment:preset.payment,
  mortgageRate:4,housingMaintenance:preset.maintenance,
  savingsBalance:preset.savings,investmentBalance:preset.investments,
  monthlyAddSaving:preset.monthlySaving,
  workingLivingCost:preset.living,bridgeLivingCost:preset.bridge,
  retirementLivingCost:preset.retirement,
  mortgagePriority:'surplus',allowAutoHousingConversion:false,
  downsizeEnabled:false,
  _sources:{
    selfCurrentSalary:'preset:2026-median-benchmark',
    spouseCurrentSalary:'preset:2026-median-benchmark',
  },
 });
}
