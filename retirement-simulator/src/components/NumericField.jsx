import React, { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import { basisAnnualToNet, netToBasisAnnual } from '../model/taxation.js';
import { parseNumericDraft } from '../utils/units.js';
import { birthYearLabel } from '../utils/age.js';
import { withUnit } from '../utils/formatting.js';
export const FieldContext = createContext({});

export function NumericField({ label, value, min = 0, max = 100000000, step = 1, onChange, format, hint, unit, typedMax, fieldKey, aside, integer = false }) {
  const id = useId();
  const context = useContext(FieldContext);
  const reportValidity = context.onValidityChange;
  const validityKey = fieldKey ?? label;
  useEffect(() => () => reportValidity?.(validityKey, false), [reportValidity, validityKey]);
  const [scale, setScale] = useState(1);
  const [draft, setDraft] = useState(String(value));
  const [focused, setFocused] = useState(false);
  const [error, setError] = useState('');
  // 잘못 넣은 채 떠난 칸은 결과 쪽에도 알린다. 결과는 그 전 값으로 계산한 것이다
  const { onLeftWrong } = context;
  useEffect(() => {
    if (!error || !onLeftWrong) return;
    onLeftWrong(validityKey, { label, used: withUnit(value, unit) });
    return () => onLeftWrong(validityKey, null);
  }, [error, value, onLeftWrong]);
  const cancelled = useRef(false), box = useRef(null);
  const hardMax = Math.max(max, typedMax ?? max);
  useEffect(() => { if (!focused && !error) setDraft(String((value ?? 0) / scale)); }, [value, scale, focused, error]);
  // 기본값으로 바꾸거나 되돌리면 잘못 넣고 남겨 둔 글도 지운다
  useEffect(() => { setError(''); setDraft(String((value ?? 0) / scale)); }, [context.revision]);
  const isInteger = integer || ['세', '년'].includes(unit);
  const parsed = parseNumericDraft(draft, { value, min, max: hardMax, scale, integer: isInteger, unit });
  const commit = () => {
    setFocused(false);
    if (cancelled.current) { cancelled.current = false; setError(''); return; }
    if (!parsed.valid) { setError(parsed.error); return; }
    setError('');
    reportValidity?.(validityKey, false);
    setDraft(String(parsed.value / scale));
    if (parsed.value !== value) onChange(parsed.value);
  };
  const externalError = fieldKey && context.errors?.[fieldKey];
  // 되돌리기와 슬라이더는 직접 고친 값에만 보인다
  const edited = !!context.onReset && context.input?._sources?.[fieldKey] === 'user';
  const conversion = focused && parsed.valid ? parsed.value : value;
  // 단추가 없어지므로 초점을 칸으로 옮긴다. 손으로 눌렀을 때는 두어, 휴대폰에서 글자판이 뜨지 않는다
  const reset = e => { context.onReset(fieldKey); if (e.detail === 0) box.current.focus(); };
  return <div className="mb-3 numeric-field min-w-0">
    <div className="flex justify-between gap-2 items-center mb-1">
      <label htmlFor={id} className="text-sm text-slate-700">{label}</label>
      {aside}
    </div>
    <div className="flex gap-2 items-center">
      <input ref={box} id={id} data-field-key={validityKey} type="text" inputMode={isInteger ? 'numeric' : 'decimal'} value={draft}
        aria-invalid={!!(error || externalError)} aria-describedby={`${id}-help`} autoComplete="off"
        onFocus={() => { setFocused(true); cancelled.current = false; }}
        onChange={e => { setDraft(e.target.value); setError(''); context.onValidityChange?.(fieldKey ?? label, !parseNumericDraft(e.target.value, {value,min,max:hardMax,scale,integer:isInteger}).valid); }} onBlur={commit}
        onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.preventDefault(); cancelled.current = true; context.onValidityChange?.(fieldKey ?? label, false); setDraft(String(value / scale)); e.currentTarget.blur(); } }}
        className="num w-full min-w-0 border border-field rounded-md px-3 py-2 text-right focus:ring-2 focus:ring-blue-500" />
      {unit === '만원' ? <select data-unit-key={fieldKey} aria-label={`${label} 금액 단위`} value={scale} onChange={e => { setScale(Number(e.target.value)); setFocused(false); setError(''); }} className="border border-field rounded-md px-1 py-2 bg-white"><option value="1">만원</option><option value="10000">억원</option></select> : <span className="text-sm text-slate-700 whitespace-nowrap">{unit}</span>}
    </div>
    <div id={`${id}-help`} className="text-sm leading-snug mt-1 text-slate-600">
      {(error || externalError) && <p role="alert" className="text-red-700">{error || externalError}</p>}
      {['currentAge', 'spouseCurrentAge'].includes(fieldKey) && <p data-birth-year-for={fieldKey}>{birthYearLabel(conversion)}</p>}
      {format && <p>{format(conversion)}</p>}
      {hint && <p>{hint}</p>}
    </div>
    {edited && <div className="relative -mt-2 text-sm text-slate-600">
      <details><summary className="w-fit min-h-[44px] flex items-center underline decoration-dotted">슬라이더</summary><input type="range" min={Math.min(min, value)} max={Math.max(max, value)} step={step} value={value} aria-label={`${label} 빠른 조정`} onChange={e => { setError(''); onChange(Number(e.target.value)); }} className="block w-full" /></details>
      <button type="button" aria-label={`${label} 기본값 복원`} onClick={reset} className="absolute right-0 top-0 px-2 -mr-2 underline decoration-dotted">↺ 기본값</button>
    </div>}
  </div>;
}

const SALARY_MODES = [['gross-annual', '세전 연봉'], ['net-monthly', '세후 월급'], ['net-annual', '세후 연봉'], ['gross-monthly', '세전 월급']];
// 저장값은 언제나 세후 연 소득이다. 세전·세후는 계획에 남고, 연봉·월급은 이 화면에서만 기억한다.
export function SalaryInput({ name, netAnnual, basis, onChangeNet, onChangeBasis }) {
  const [period, setPeriod] = useState(basis === 'net' ? 'monthly' : 'annual');
  const mode = `${basis}-${period}`, annual = netToBasisAnnual(netAnnual, basis), months = period === 'annual' ? 1 : 12;
  const choose = e => {
    const [nextBasis, nextPeriod] = e.target.value.split('-');
    setPeriod(nextPeriod);
    if (nextBasis !== basis) onChangeBasis(nextBasis);
  };
  return <NumericField key={mode} label={`${name} 소득`} value={Math.round(annual / months * 100) / 100}
    onChange={v => onChangeNet(basisAnnualToNet(v * months, basis))} max={months === 1 ? 1000000 : 100000} unit={months === 1 ? '만원' : '만원/월'}
    aside={<select aria-label={`${name} 소득 입력 방식`} value={mode} onChange={choose} className="border border-field rounded-md px-2 text-sm bg-white">
      {SALARY_MODES.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
    </select>}
    hint={mode === 'net-monthly' ? '통장에 들어오는 금액입니다.' : `세후 월 약 ${Math.round(netAnnual / 12).toLocaleString()}만원으로 계산합니다.`} />;
}
