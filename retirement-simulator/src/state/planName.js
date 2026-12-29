import { sideWorkEndAge } from '../model/effectiveInput.js';

// 자동으로 붙인 이름만 값을 따라 바뀐다. 사용자가 붙인 이름은 그대로 둔다
const RETIRE_NAME = /^퇴직 \d+세$/;
const REWORK_NAME = /^(\d+세 퇴직 · )?\d+세까지 월 \d+만원$/;

export const retireName = age => `퇴직 ${age}세`;
export const reworkName = ({ retireAge, end, income }) => `${retireAge == null ? '' : `${retireAge}세 퇴직 · `}${end}세까지 월 ${income}만원`;

export function followName(name, before, after) {
  const retireMoved = after.retireAge !== before.retireAge;
  if (RETIRE_NAME.test(name)) return retireMoved ? retireName(after.retireAge) : name;
  const rework = REWORK_NAME.exec(name);
  if (!rework) return name;
  const end = sideWorkEndAge(after), income = after.postRetireSideIncome;
  if (!retireMoved && end === sideWorkEndAge(before) && income === before.postRetireSideIncome) return name;
  // 퇴직 나이까지 바꾸면 원래 계획과 다른 점이므로 이름에도 넣는다
  return reworkName({ retireAge: rework[1] || retireMoved ? after.retireAge : null, end, income });
}

export const withInput = (plan, input) => ({ ...plan, name: followName(plan.name, plan.input, input), input });
