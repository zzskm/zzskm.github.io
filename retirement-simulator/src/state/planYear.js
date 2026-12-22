import { CURRENT_YEAR } from '../model/assumptions.js';
import { KR_DEFAULTS, UI_RANGES } from '../model/defaults.js';

// Plans saved before asOfYear existed were all written in 2026.
const FIRST_YEAR = 2026;
export const AGES_UPDATED_NOTICE = '나이를 올해 기준으로 바꿨습니다. 잔액과 소득도 올해 값으로 고쳐 주세요.';

// Every path that reads a stored plan must call this before normalizeInput, which stamps
// unstamped input with this year. Only current ages and years at the present job move: retirement, pension, lifespan and
// downsizing ages are absolute, and children are stored by birth year.
export function rollForwardAges(raw, year = CURRENT_YEAR) {
  const asOfYear = Number.isInteger(raw.asOfYear) && raw.asOfYear >= FIRST_YEAR ? raw.asOfYear : FIRST_YEAR;
  if (asOfYear > year) return { input: raw, years: 0 };
  const years = year - asOfYear;
  const age = key => {
    const value = raw[key] ?? KR_DEFAULTS[key];
    return typeof value === 'number' ? value + years : value;
  };
  const input = { ...raw, currentAge: age('currentAge'), spouseCurrentAge: age('spouseCurrentAge'), asOfYear: year };
  if (typeof raw.serviceYears === 'number') input.serviceYears = Math.min(Math.max(UI_RANGES.serviceYears.max, raw.serviceYears), raw.serviceYears + years);
  return { input, years };
}
