import { KR_DEFAULTS } from '../model/defaults.js';
import { isAlreadyRetired } from '../model/effectiveInput.js';
import { HOUSEHOLD_PRESETS, createHouseholdPresetInput } from '../features/comparison/householdPresets.js';

// 결과를 크게 바꾸는 값. 이름은 입력 화면의 묶음 이름과 같다. facts는 예시와 견줄 값이다(없으면 keys 모두).
// 퇴직 뒤의 생활비처럼 비교 계획마다 바꿔 보는 값은 견주지 않는다
const MONEY = {
  '버는 돈': { keys: ['selfCurrentSalary', 'spouseCurrentSalary'] },
  '쓰는 돈': { keys: ['workingLivingCost', 'bridgeLivingCost', 'retirementLivingCost'], facts: i => [isAlreadyRetired(i) ? 'retirementLivingCost' : 'workingLivingCost'] },
  '가진 돈': { keys: ['savingsBalance', 'investmentBalance'] },
  '집과 대출': { keys: ['housingMode', 'housePrice', 'mortgageBalance', 'deposit', 'monthlyRent'] },
};
const EXAMPLES = [KR_DEFAULTS, ...HOUSEHOLD_PRESETS.map(p => createHouseholdPresetInput(p.id))];
// 직접 넣었거나(user) 맞는 값이라고 한(checked) 값
const owned = (input, key) => ['user', 'checked'].includes(input._sources?.[key]);

// 예시 가구에서 시작한 계획. 예시 금액은 해마다 바뀌므로, 예전에 저장한 계획은 금액을 견주어서는 알 수 없다
const fromHousehold = input => Object.values(input._sources ?? {}).some(v => String(v).startsWith('preset:'));

// 아직 예시 값이 그대로인 묶음
export function exampleSections(input) {
  return Object.entries(MONEY).filter(([, { keys, facts }]) => !keys.some(k => owned(input, k))
    && (fromHousehold(input) || EXAMPLES.some(example => (facts?.(input) ?? keys).every(k => input[k] === example[k])))).map(([title]) => title);
}
// 돈도 나이도 넣지 않았으면 내 결과가 아니라 예시 가구의 결과다
export const isExampleHousehold = input => !owned(input, 'currentAge') && exampleSections(input).length === Object.keys(MONEY).length;
export const exampleKeys = titles => titles.flatMap(title => MONEY[title].keys);
export const householdText = i => `${i.currentAge}세${i.spouseEnabled ? ' 부부' : i.children.length ? '' : ' 1인 가구'}${i.children.length ? `, 자녀 ${i.children.length}명` : ''}`;
