import React from 'react';
import { currentMonth } from '../state/planYear.js';

// Says which month the balances belong to, and lets someone whose balances have not changed bring them up to date.
export function BalanceMonth({input,onChange}) {
 const month=input.balanceMonth??1,now=currentMonth();
 return <p data-balance-month={month} className="mb-3 text-[13px] leading-snug text-slate-600">
  예금·투자·대출 잔액은 올해 {month}월 금액으로 봅니다. {month===1?'올해 1년 치 수입과 지출을 모두 더합니다.':`올해는 남은 ${13-month}개월 치만 더합니다.`}
  {month!==now&&<> <button type="button" className="in-text underline" onClick={()=>onChange('balanceMonth')(now)}>{now}월 금액으로 바꾸기</button></>}
 </p>;
}
