import { CURRENT_YEAR } from '../model/assumptions.js';
import { KR_DEFAULTS, UI_RANGES } from '../model/defaults.js';

// Plans saved before asOfYear existed were all written in 2026.
const FIRST_YEAR = 2026;
export const AGES_UPDATED_NOTICE = '나이를 올해 기준으로 바꿨습니다. 잔액과 소득도 올해 값으로 고쳐 주세요.';

const BALANCES = ['savingsBalance', 'investmentBalance', 'mortgageBalance'];

// Ages in an open tab still belong to the year it was opened in, so after New Year it stays in that December.
export function currentMonth(now = new Date()) {
  return now.getFullYear() > CURRENT_YEAR ? 12 : now.getMonth() + 1;
}
// A changed balance is this month's balance. Other edits say nothing about when the balances were read.
export function withBalanceMonth(input, patch, month = currentMonth()) {
  return BALANCES.some(k => k in patch && patch[k] !== input[k]) ? { ...patch, balanceMonth: month } : patch;
}

// Every path that reads a stored plan must call this before normalizeInput, which stamps
// unstamped input with this year. Only current ages and years at the present job move: retirement, pension, lifespan and
// downsizing ages are absolute, and children are stored by birth year. In a new year the balances count as January's:
// the whole new year is still ahead, and the notice asks for new balances. The months left of the old year are not added,
// because the plan does not know what happened in them.
export function rollForwardAges(raw, year = CURRENT_YEAR) {
  const asOfYear = Number.isInteger(raw.asOfYear) && raw.asOfYear >= FIRST_YEAR ? raw.asOfYear : FIRST_YEAR;
  if (asOfYear > year) return { input: raw, years: 0 };
  const years = year - asOfYear;
  const age = key => {
    const value = raw[key] ?? KR_DEFAULTS[key];
    return typeof value === 'number' ? value + years : value;
  };
  const input = { ...raw, currentAge: age('currentAge'), spouseCurrentAge: age('spouseCurrentAge'), asOfYear: year };
  if (years > 0) input.balanceMonth = 1;
  if (typeof raw.serviceYears === 'number') input.serviceYears = Math.min(Math.max(UI_RANGES.serviceYears.max, raw.serviceYears), raw.serviceYears + years);
  return { input, years };
}
