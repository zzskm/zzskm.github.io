import { normalizeInput } from './migration.js';
import { withBalanceMonth } from './planYear.js';
// 계획 수명을 부부 함께 바꾼다. 이미 그 나이가 된 사람의 값은 그대로 둔다. 바꾸면 계산할 수 없는 계획이 된다.
// extend면 더 오래 사는 경우를 보려는 것이라, 이미 더 긴 값은 줄이지 않는다
export function lifespanPatch(input, age, { extend = false } = {}) {
  const people = [['selfLifeExpectancy', input.currentAge], input.spouseEnabled && ['spouseLifeExpectancy', input.spouseCurrentAge]].filter(Boolean);
  return Object.fromEntries(people.filter(([, now]) => now < age).map(([key]) => [key, extend ? Math.max(age, input[key]) : age]));
}
// Metadata is handled separately from editable financial fields.
export function applyInputPatch(input, patch, { source = 'user', month } = {}) {
  const values = Object.fromEntries(Object.entries(patch).filter(([key]) => key !== '_sources'));
  const sources = { ...input._sources };
  delete sources._sources;
  for (const key of Object.keys(values)) {
    if (source === 'default') delete sources[key];
    else sources[key] = source;
  }
  return normalizeInput({ ...input, ...withBalanceMonth(input, values, month), _sources: sources });
}
