import { homePlan, sideWorkEndAge } from '../model/effectiveInput.js';
import { STRESS_PRESETS } from '../model/scenarios.js';

// 자동으로 붙인 이름은 그 계획의 값을 말한다('퇴직 63세'). 그래서 값을 고치면 이름도 따라 바뀐다. 사용자가 붙인 이름은 그대로 둔다
const RETIRE_NAME = /^퇴직 \d+세$/;
const REWORK_NAME = /^(\d+세 퇴직 · )?\d+세까지 월 \d+만원$/;
const NUMBER = / \(\d{1,2}\)$/;   // 같은 이름을 가르는 번호. 연도는 아니다
const JOIN = ' + ';

export const retireName = age => `퇴직 ${age}세`;
export const reworkName = ({ retireAge, end, income }) => `${retireAge == null ? '' : `${retireAge}세 퇴직 · `}${end}세까지 월 ${income}만원`;
const cost = n => `생활비 월 ${Math.round(n).toLocaleString()}만원`;
const home = i => ({ none: '집 그대로', downsize: `${i.downsizeAge}세에 집값 ${Math.round(i.downsizeRatio * 100)}% 집으로`, pension: `${i.homePensionAge}세부터 주택연금` })[homePlan(i)];
const shock = i => `시장 충격 ${i.projectionStress ? STRESS_PRESETS[i.stressTest].label.split(' ')[0] : '없음'}`;

// 제안과 묶음 비교가 바꾸는 값 → 그 값으로 만든 이름
const NAMES = [
  [['retireAge'], i => retireName(i.retireAge)],
  [['postRetireSideIncome', 'postRetireWorkUntilAge'], i => reworkName({ end: sideWorkEndAge(i), income: i.postRetireSideIncome })],
  [['retirementLivingCost'], i => `노후 ${cost(i.retirementLivingCost)}`],
  [['bridgeLivingCost'], i => `연금 전 ${cost(i.bridgeLivingCost)}`],
  [['workingLivingCost'], i => `지금 ${cost(i.workingLivingCost)}`],
  [['spouseRetireAge'], i => `배우자 퇴직 ${i.spouseRetireAge}세`],
  [['downsizeEnabled', 'downsizeAge', 'downsizeRatio', 'homePensionEnabled', 'homePensionAge'], home],
  [['projectionStress', 'stressTest'], shock],
];

// 바꾼 값으로 계획 이름을 짓는다. '퇴직 5년 늦추기'가 아니라 '퇴직 65세'여야 다른 계획과 나란히 놓아도 뜻이 통한다
export function changedName(input, patch, other) {
  const after = { ...input, ...patch }, changed = Object.keys(patch).filter(k => patch[k] !== input[k]);
  // 퇴직 후 생활비는 두 시기를 함께 바꾸는 일이 많다. 그때는 연금 받는 동안의 금액 하나로 부른다
  const named = changed.includes('retirementLivingCost') ? changed.filter(k => k !== 'bridgeLivingCost') : changed;
  return NAMES.filter(([keys]) => keys.some(k => named.includes(k))).map(([, name]) => name(after)).join(JOIN) || other;
}

function followPart(name, before, after) {
  const retireMoved = after.retireAge !== before.retireAge;
  if (RETIRE_NAME.test(name)) return retireMoved ? retireName(after.retireAge) : name;
  const rework = REWORK_NAME.exec(name);
  if (!rework) return NAMES.find(([, make]) => make(before) === name)?.[1](after) ?? name;
  const end = sideWorkEndAge(after), income = after.postRetireSideIncome;
  if (!retireMoved && end === sideWorkEndAge(before) && income === before.postRetireSideIncome) return name;
  // 퇴직 나이까지 바꾸면 원래 계획과 다른 점이므로 이름에도 넣는다
  return reworkName({ retireAge: rework[1] || retireMoved ? after.retireAge : null, end, income });
}
export function followName(name, before, after) {
  const plain = name.replace(NUMBER, ''), next = plain.split(JOIN).map(part => followPart(part, before, after)).join(JOIN);
  return next === plain ? name : next;
}

// 이미 있는 이름이면 번호를 붙인다. 번호가 있던 이름이면 다음 번호로 바꾼다
export function uniqueName(name, plans) {
  const taken = new Set(plans.map(p => p.name)), plain = name.replace(NUMBER, '');
  let next = name;
  for (let n = 2; taken.has(next); n++) next = `${plain} (${n})`;
  return next;
}

// 알림에서 계획을 부르는 말. 이름이 '계획'으로 끝나도 겹치지 않고, 뒤에는 늘 '을'이 붙는다
export const planWord = name => /계획$/.test(name) ? `‘${name}’` : `‘${name}’ 계획`;

export function withInput(plan, input, plans = []) {
  const name = followName(plan.name, plan.input, input);
  return { ...plan, name: name === plan.name ? name : uniqueName(name, plans.filter(p => p.id !== plan.id)), input };
}
