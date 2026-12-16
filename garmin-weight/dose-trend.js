/* 용량 구간별 측정 체중의 추세. 체중 페이지와 개인 대시보드가 같은 숫자를 쓰도록 계산은 여기에만 둔다.
   DOM을 쓰지 않고 다른 파일에도 기대지 않는다. 용량은 잠금을 푼 브라우저 안에서만 다룬다. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else (root.window || root).GWDoseTrend = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const NEAR_DAYS = 3;          // 투약일에 측정이 없을 때 앞뒤로 찾는 날 수. "지금"으로 볼 수 있는 날 수도 같다.
  const BEFORE_DAYS = 28;       // 투약 전 구간의 최대 길이
  const MIN_BEFORE_DAYS = 7;
  const MIN_RATE_DAYS = 14;     // 이보다 짧은 구간은 하루 출렁임이 커서 주당 변화를 내지 않는다.
  const MIN_SPAN_KG = 2;
  const LABEL_TOP = 22;         // 값 이름표 자리(px)
  const LABEL_BOTTOM = 26;
  const STEPS = [0.5, 1, 2, 5, 10];

  // ---------- 메모 읽기 ----------
  // 설정 줄(단계:, 펜:)은 투약 내용이 아니다. 한 메모에 투약과 설정이 같이 있어도 된다(예: "2.5mg/20클릭/왼").
  const SETTING_LINE = /^\s*(단계|펜)\s*[:：]/;
  function doseText(note) {
    const lines = `${note?.title || ''}\n${note?.content || ''}`.split(/\r?\n/);
    return lines.filter((line) => !SETTING_LINE.test(line)).join('\n');
  }

  // 제목이나 참고에서 용량(예: 2.5mg, 5 mg)을 꺼낸다. 없으면 null.
  function doseOf(note) {
    const match = doseText(note).match(/(\d+(?:[.,]\d+)?)\s*mg\b/i);
    return match ? Number(match[1].replace(',', '.')) : null;
  }

  // 메모에 적은 클릭 수(예: "20클릭"). 없으면 null.
  function noteClicksOf(note) {
    const match = doseText(note).match(/(\d+)\s*클릭/);
    return match ? Number(match[1]) : null;
  }

  const fmtDose = (mg) => `${Number(mg.toFixed(2))}mg`;

  // ---------- 날짜와 숫자 ----------
  const dayIso = (day) => new Date(day * 86400000).toISOString().slice(0, 10);
  // YYYY-MM-DD를 일 번호로. 형식이 다르거나 없는 날짜면 null.
  function dayOf(iso) {
    if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
    const [y, m, d] = iso.split('-').map(Number);
    const day = Date.UTC(y, m - 1, d) / 86400000;
    return dayIso(day) === iso ? day : null;
  }
  // 끝의 + 0은 -0을 0으로 바꾼다.
  const round1 = (value) => Math.round(value * 10) / 10 + 0;
  const weekAt = (from, day) => Math.floor((day - from) / 7) + 1;
  const spanWeeks = (days) => Math.max(1, Math.round(days / 7));

  // 투약 메모 [{ date, mg, clicks, note }]를 날짜, id 순으로. until 뒤의 메모는 뺀다. 같은 날 메모도 모두 돌려준다.
  function doseNotes(notes, until) {
    const doses = [];
    for (const note of notes || []) {
      const mg = doseOf(note);
      if (!(mg > 0) || dayOf(note.date) === null || (until && note.date > until)) continue;
      doses.push({ date: note.date, mg, clicks: noteClicksOf(note), note });
    }
    return doses.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.note.id || 0) - (b.note.id || 0)));
  }

  // ---------- 계산 ----------
  // 체중은 먼저 0.1 kg로 반올림한다. 그래야 화면의 두 값의 차가 변화와 같고, 구간 변화의 합이 전체 변화와 같다.
  function build({ notes, daily, today } = {}) {
    const days = (daily || []).map((p) => ({ day: dayOf(p?.date), kg: p?.valueKg })).filter((p) => p.day !== null);
    const byDay = new Map(days.filter((p) => Number.isFinite(p.kg)).map((p) => [p.day, round1(p.kg)]));
    const measured = [...byDay.keys()].sort((a, b) => a - b);
    if (!measured.length) return null;
    const asOf = days.reduce((max, p) => Math.max(max, p.day), dayOf(today) ?? -Infinity);

    // 같은 날 메모가 여럿이면 id가 가장 큰 것만 남는다(doseNotes가 id 순이다).
    const doseByDay = new Map(doseNotes(notes, dayIso(asOf)).map((dose) => [dayOf(dose.date), dose.mg]));
    if (!doseByDay.size) return null;

    // 그날 측정일. 없으면 앞뒤 3일 안의 가장 가까운 날(같은 거리면 앞쪽).
    const near = (day) => {
      for (let gap = 0; gap <= NEAR_DAYS; gap += 1) {
        if (byDay.has(day - gap)) return day - gap;
        if (byDay.has(day + gap)) return day + gap;
      }
      return null;
    };
    const kgOn = (day) => (day === null ? null : byDay.get(day));

    const runs = [];
    const line = [];
    for (const [day, mg] of doseByDay) {
      if (!runs.length || Math.abs(runs[runs.length - 1].mg - mg) >= 1e-9) runs.push({ mg, from: day });
      const run = runs[runs.length - 1];
      const at = near(day);
      if (at === null) continue;
      // 같은 측정에 투약이 두 번 걸리면 점은 하나만 두고 나중 투약의 것으로 본다.
      if (line.length && line[line.length - 1].day === at) line.pop();
      line.push({ day: at, dose: fmtDose(run.mg), week: weekAt(run.from, day) });
    }
    const firstDose = runs[0].from;
    const doseOn = (day) => {
      const run = runs.filter((r) => r.from <= day).pop();
      return run ? { dose: fmtDose(run.mg), week: weekAt(run.from, day) } : { dose: null, week: null };
    };
    const latest = measured[measured.length - 1];
    if (line.length ? latest > line[line.length - 1].day : latest >= firstDose) line.push({ day: latest, ...doseOn(latest) });
    if (!line.length) return null;

    // startDay와 endDay는 시작·끝 체중을 잰 날(없으면 null), rateTo는 주당 변화의 일수를 세는 끝 날이다.
    const period = ({ from, to, startDay, endDay, rateTo = to, ...rest }) => {
      const [fromKg, toKg] = [kgOn(startDay), kgOn(endDay)];
      const changeKg = fromKg === null || toKg === null || startDay === endDay ? null : round1(toKg - fromKg);
      const rateDays = rateTo - from;
      return {
        before: false, mg: null, dose: null, current: false, shade: false, stepPct: null, weeks: spanWeeks(to - from),
        fromDate: dayIso(from), toDate: dayIso(to), fromKg, toKg, changeKg,
        perWeekKg: changeKg === null || rateDays < MIN_RATE_DAYS ? null : changeKg / (rateDays / 7),
        ...rest,
      };
    };

    const periods = runs.map((run, i) => {
      const { mg, from } = run;
      const startDay = near(from);
      const common = {
        mg, dose: fmtDose(mg), from, startDay, shade: i % 2 === 0,
        stepPct: i ? ((mg - runs[i - 1].mg) / runs[i - 1].mg) * 100 : null,
      };
      if (i < runs.length - 1) return period({ ...common, to: runs[i + 1].from, endDay: near(runs[i + 1].from) });
      // 구간이 시작되기 한참 전의 측정은 이 용량의 체중이 아니다.
      const endDay = latest >= from || latest === startDay ? latest : null;
      return period({ ...common, to: asOf, endDay, rateTo: latest, current: true, weeks: weekAt(from, asOf) });
    });

    const beforeFrom = measured.find((day) => day >= firstDose - BEFORE_DAYS && day < firstDose);
    const before = beforeFrom === undefined || firstDose - beforeFrom < MIN_BEFORE_DAYS ? null
      : period({ before: true, from: beforeFrom, to: firstDose, startDay: beforeFrom, endDay: near(firstDose) });

    const axisFrom = Math.min(before ? beforeFrom : firstDose, line[0].day);
    const onLine = new Set(line.map((p) => p.day));
    const point = ({ day, dose, week }) => ({ date: dayIso(day), kg: kgOn(day), dose, week });
    const linePoints = line.map(point);
    const dots = measured.filter((day) => day >= axisFrom && !onLine.has(day)).map((day) => point({ day, ...doseOn(day) }));
    const kgs = [...linePoints, ...dots].map((p) => p.kg);

    const first = linePoints[0];
    const last = linePoints[linePoints.length - 1];
    const now = periods[periods.length - 1];
    const changeKg = linePoints.length > 1 ? round1(last.kg - first.kg) : null;
    return {
      asOf: dayIso(asOf), mg: now.mg, dose: now.dose, weeksOnDose: now.weeks, weeksTotal: weekAt(firstDose, asOf),
      first: { date: first.date, kg: first.kg },
      last: { date: last.date, kg: last.kg, isNow: asOf - latest <= NEAR_DAYS },
      changeKg, changePct: changeKg === null ? null : (changeKg / first.kg) * 100,
      before, periods, line: linePoints, dots,
      axis: { fromDate: dayIso(axisFrom), toDate: dayIso(asOf), minKg: Math.min(...kgs), maxKg: Math.max(...kgs) },
    };
  }

  // ---------- 글자 ----------
  // 부호를 뺀 크기를 십진수 기준으로 반올림한다. 0.475는 2진수로 조금 작아서 그냥 toFixed하면 0.47이 된다.
  function magnitude(value, digits) {
    const scale = 10 ** digits;
    return (Math.round(Number((Math.abs(value) * scale).toPrecision(12))) / scale).toFixed(digits);
  }

  // 반올림해 0이면 부호를 붙이지 않는다.
  function signed(value, digits) {
    const text = magnitude(value, digits);
    if (Number(text) === 0) return text;
    return `${value < 0 ? '−' : '+'}${text}`;
  }

  function longDate(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return `${y}년 ${m}월 ${d}일`;
  }

  function headline(trend) {
    const { first, last, changeKg, changePct } = trend;
    const now = `${trend.dose} ${trend.weeksOnDose}주째 · 투약 ${trend.weeksTotal}주째`;
    const spoken = `${trend.dose} ${trend.weeksOnDose}주째, 투약 ${trend.weeksTotal}주째.`;
    const lastKg = `${last.isNow ? '지금' : longDate(last.date)} ${last.kg.toFixed(1)} kg`;
    if (changeKg === null) return { now, total: `${last.kg.toFixed(1)} kg`, change: '', aria: `${spoken} ${lastKg}입니다.` };
    // 화면 낭독기가 빼기 기호를 건너뛰기도 해서 늘고 준 것은 말로 쓴다.
    const result = changeKg === 0 ? '으로 변화가 없습니다.'
      : `으로 ${magnitude(changeKg, 1)} kg(${magnitude(changePct, 1)}%) ${changeKg < 0 ? '줄었습니다' : '늘었습니다'}.`;
    return {
      now,
      total: `${first.kg.toFixed(1)} → ${last.kg.toFixed(1)} kg`,
      change: `${signed(changeKg, 1)} kg (${signed(changePct, 1)}%)`,
      aria: `${spoken} ${longDate(first.date)} ${first.kg.toFixed(1)} kg에서 ${lastKg}${result}`,
    };
  }

  function periodText(period) {
    const { fromKg, toKg, changeKg, perWeekKg } = period;
    const kg = (value) => (value === null ? '–' : value.toFixed(1));
    let weight = `${kg(fromKg)} → ${kg(toKg)} kg`;
    if (fromKg === null && toKg === null) weight = '측정 없음';
    // 둘 다 있는데 변화가 없으면(null) 시작과 끝이 같은 측정이다.
    else if (fromKg !== null && toKg !== null && changeKg === null) weight = `${kg(toKg)} kg`;
    return {
      name: period.before ? '투약 전' : period.dose,
      span: `${period.weeks}주 · ${weight}`,
      change: changeKg === null ? '' : `${signed(changeKg, 1)} kg`,
      perWeek: perWeekKg === null ? '' : `주당 ${signed(perWeekKg, 2)}`,
    };
  }

  // ---------- 그릴 때 쓰는 셈 ----------
  // 폭은 최소 2 kg. 변화가 작을 때 하루 출렁임이 크게 보이지 않게 한다.
  function yScale(minKg, maxKg, heightPx) {
    const mid = (minKg + maxKg) / 2;
    const half = Math.max(MIN_SPAN_KG, maxKg - minKg) / 2;
    const kgPerPx = (half * 2) / Math.max(1, heightPx - LABEL_TOP - LABEL_BOTTOM);
    const min = mid - half - LABEL_BOTTOM * kgPerPx;
    const max = mid + half + LABEL_TOP * kgPerPx;
    const step = STEPS.find((s) => (max - min) / s <= 7.5) || STEPS[STEPS.length - 1];
    const ticks = [];
    for (let n = Math.ceil(min / step - 1e-9); n * step <= max + 1e-9; n += 1) ticks.push(n * step);
    return { min, max, step, ticks };
  }

  // 현재 용량은 항상 쓰고, 나머지는 띠 안에 들어가고 현재 이름표와 겹치지 않을 때만 쓴다.
  function bandLabels(bands, widthOf, right) {
    if (!bands.length) return [];
    const currentIndex = bands.findIndex((band) => band.current);
    let currentX = null;
    let limit = Infinity;
    if (currentIndex >= 0) {
      const band = bands[currentIndex];
      const half = widthOf(band.text, true) / 2;
      currentX = Math.max(bands[0].x + half, Math.min(band.x + band.w / 2, right - half));
      limit = currentX - half - 6;
    }
    const labels = [];
    bands.forEach((band, index) => {
      if (index === currentIndex) {
        labels.push({ index, x: currentX });
        return;
      }
      const width = widthOf(band.text, false);
      const x = band.x + band.w / 2;
      if (band.w >= width + 8 && x + width / 2 <= limit) labels.push({ index, x });
    });
    return labels;
  }

  // 값 이름표를 선이 지나가지 않는 쪽에 둔다.
  function labelSides(line) {
    if (line.length < 2) return { first: 'above', last: 'above' };
    const n = line.length;
    return {
      first: line[0].kg >= line[1].kg ? 'above' : 'below',
      last: line[n - 1].kg > line[n - 2].kg ? 'above' : 'below',
    };
  }

  return {
    SETTING_LINE, doseText, doseOf, noteClicksOf, fmtDose,
    doseNotes,
    build,
    headline, periodText,
    yScale, bandLabels, labelSides,
  };
});
