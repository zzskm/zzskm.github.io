import { digits } from './formatting.js';
// Canonical model money is 만원. Text editing never snaps to slider increments.
export function parseNumericDraft(text, { value, min = -Infinity, max = Infinity, scale = 1, integer = false, unit } = {}) {
  const cleaned = text.trim().replaceAll(',', '');
  if (!cleaned || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(cleaned)) return { valid: false, value, error: '숫자를 넣어 주세요.' };
  const number = Number(cleaned) * scale;
  if (!Number.isFinite(number)) return { valid: false, value, error: '숫자가 너무 큽니다.' };
  if (integer && !Number.isInteger(number)) return { valid: false, value, error: '소수점 없이 넣어 주세요.' };
  if (number < min || number > max) return { valid: false, value, error: `${digits(min, unit)}~${digits(max, unit)} 사이로 넣어 주세요.` };
  return { valid: true, value: Math.round(number * 1e8) / 1e8, error: '' };
}
