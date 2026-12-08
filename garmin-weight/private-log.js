'use strict';

// 비공개 기록: Garmin 캘린더 메모를 암호화한 data/private.enc.json을 비밀번호로 브라우저 안에서 푼다.
// 형식과 이유는 scripts/private_log.py의 머리말에 있다. 비밀번호와 푼 내용은 서버로 보내지 않는다.
// 비밀번호는 "이 브라우저에 기억"을 고른 때만 localStorage에, 아니면 이 탭(sessionStorage)에만 둔다.
(() => {
  const DATA_URL = './data/private.enc.json';
  const DATA_SITE_NAME = 'garmin-weight/data/private.enc.json';
  const STORE_KEY = 'gw-private-log-key';
  const CHART_ID = 'weightChart';
  const KDF_NAME = 'PBKDF2-SHA256';
  const MIN_ITERATIONS = 100000;
  const isVaultEnvelope = (value) => Boolean(value && typeof value === 'object' && value.v === 2 && value.alg === 'A256GCM');
  let unlockedViaVault = false;
  let vaultMode = false;

  const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

  // 파이썬 쪽(private_log.decrypt)과 같은 검사를 한다. 틀린 비밀번호는 AES-GCM 태그 검사에서 걸린다.
  async function decryptEnvelope(envelope, passphrase, subtle = globalThis.crypto?.subtle) {
    if (!subtle) throw new Error('unsupported');
    if (!envelope || envelope.v !== 1 || envelope.kdf !== KDF_NAME) throw new Error('format');
    const iterations = envelope.iterations;
    if (!Number.isInteger(iterations) || iterations < MIN_ITERATIONS) throw new Error('format');
    const base = await subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
    const key = await subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt: fromBase64(envelope.salt), iterations },
      base, { name: 'AES-GCM', length: 256 }, false, ['decrypt'],
    );
    let plain;
    try {
      plain = await subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(envelope.iv) }, key, fromBase64(envelope.data));
    } catch {
      throw new Error('key');
    }
    const payload = JSON.parse(new TextDecoder().decode(plain));
    if (!payload || !Array.isArray(payload.notes)) throw new Error('format');
    return payload;
  }

  // 제목이나 참고에서 용량(예: 2.5mg, 5 mg)을 꺼낸다. 없으면 null.
  // 설정 줄(단계:, 펜:)은 투약 내용이 아니다. 한 메모에 투약과 설정이 같이 있어도 된다(예: "2.5mg/20클릭/왼").
  const SETTING_LINE = /^\s*(단계|펜)\s*[:：]/;
  function doseText(note) {
    const lines = `${note?.title || ''}\n${note?.content || ''}`.split(/\r?\n/);
    return lines.filter((line) => !SETTING_LINE.test(line)).join('\n');
  }

  function doseOf(note) {
    const match = doseText(note).match(/(\d+(?:[.,]\d+)?)\s*mg\b/i);
    return match ? Number(match[1].replace(',', '.')) : null;
  }

  // 메모에 적은 클릭 수(예: "20클릭"). 계산한 값과 다르면 화면이 알린다.
  function noteClicksOf(note) {
    const match = doseText(note).match(/(\d+)\s*클릭/);
    return match ? Number(match[1]) : null;
  }

  const fmtDose = (mg) => `${Number(mg.toFixed(2))}mg`;

  // 날짜를 YYYY-MM-DD 그대로 보여 주면 요일을 알 수 없다. 투약은 요일이 중요하다.
  function fmtNoteDate(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    const weekday = '일월화수목금토'[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
    return `${y}.${String(m).padStart(2, '0')}.${String(d).padStart(2, '0')} (${weekday})`;
  }

  // ---------- 용량 분석 (사용자 기준, 2026-12-03) ----------
  // 주간 감량이 체중의 1%를 넘으면 너무 빠르다. 3주 연속 주간 감량이 0.25% 미만이면 정체다.
  // 증량을 고려할 조건: 정체, 현재 용량 4주 이상(허가 용법의 최소 간격), 최근 3주 모두 1% 이하, 측정 충분.
  // 다음 용량은 계산하지 않는다. 설정 메모의 단계표(처방 의료진과 정한 것)에서 다음 칸을 읽는다.
  // 주간 감량률의 계산과 기준은 공개 화면의 주간 감량률 패널과 같다(app.helpers.js).
  const { WEEKLY_RULES, trendOn, weeklyLosses, weighInsPerWeek, dayNumber, dayIso, todayKst } = window.GWAppHelpers;
  const RULES = { ...WEEKLY_RULES, minWeeksOnDose: 4 };
  // 펜과 클릭: 사용자의 계산기와 같은 기준(다회용 펜). 2.4 mL 펜, 1회 0.6 mL = 60클릭, 4회분.
  const PEN_TOTALS_MG = [10, 20, 30, 40];
  const CLICKS_PER_DOSE = 60;
  const DOSES_PER_PEN = 4;
  // 펜 하나에 든 클릭 수(60클릭 × 4회분)와 첫 사용 뒤 쓸 수 있는 날 수(제조사 안내: 첫 사용 30일 뒤 폐기).
  const PEN_TOTAL_CLICKS = CLICKS_PER_DOSE * DOSES_PER_PEN;
  const PEN_IN_USE_DAYS = 30;
  const DOSE_INTERVAL_DAYS = 7;
  const dayOf = dayNumber;

  // 설정 메모: "단계: 2.5, 3.0, 3.5" 줄과 "펜: 20mg"(펜 총량) 줄. 둘 중 하나만 있어도 설정이다.
  function parseSettings(note) {
    const text = `${note?.title || ''}\n${note?.content || ''}`;
    const steps = text.match(/^\s*단계\s*[:：]\s*(.+)$/m);
    const pen = text.match(/^\s*펜\s*[:：]\s*(.+)$/m);
    if (!steps && !pen) return null;
    const settings = { date: note.date, steps: null, penTotalMg: null, clicksPerDose: CLICKS_PER_DOSE, penProblem: null };
    if (steps) {
      const values = (steps[1].match(/\d+(?:[.,]\d+)?/g) || []).map((v) => Number(v.replace(',', '.'))).filter((v) => v > 0);
      settings.steps = [...new Set(values)].sort((a, b) => a - b);
    }
    if (pen) {
      // "펜: 20mg"(펜 총량) 또는 "펜: 1회분 = 7.5mg = 60클릭"(1회 고정 용량). "1회"가 있으면 1회 용량으로 읽는다.
      const line = pen[1];
      const mg = Number((line.match(/(\d+(?:[.,]\d+)?)\s*mg/i) || [])[1]?.replace(',', '.'));
      const perDose = /1\s*회/.test(line);
      const total = perDose ? mg * DOSES_PER_PEN : mg;
      const clicks = Number((line.match(/(\d+)\s*클릭/) || [])[1]);
      if (PEN_TOTALS_MG.includes(total)) settings.penTotalMg = total;
      else settings.penProblem = '펜은 총량(10, 20, 30, 40mg)이나 "1회분 = 2.5/5/7.5/10mg"으로 적어 주세요.';
      if (clicks && clicks !== CLICKS_PER_DOSE) {
        settings.penProblem = `1회분은 ${CLICKS_PER_DOSE}클릭으로 계산합니다(계산기와 같은 기준). 메모에는 ${clicks}클릭으로 적혀 있습니다.`;
      }
    }
    return settings;
  }

  // 메모를 설정(가장 최근 것)과 투약(용량이 적힌 나머지)으로 나눈다.
  function splitNotes(notes) {
    let settings = null;
    const doses = [];
    for (const note of [...notes].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))) {
      const parsed = parseSettings(note);
      if (parsed) settings = parsed;
      const mg = doseOf(note);
      if (mg !== null) doses.push({ date: note.date, mg, clicks: noteClicksOf(note), note });
    }
    return { settings, doses };
  }

  function penFor(settings) {
    if (!settings?.penTotalMg) return null;
    const fixedMg = settings.penTotalMg / DOSES_PER_PEN;
    return { totalMg: settings.penTotalMg, fixedMg, mgPerClick: fixedMg / CLICKS_PER_DOSE };
  }

  // 계산기와 같다: 클릭 수는 반올림, 1회 고정 용량(60클릭)을 넘으면 이 펜으로는 맞출 수 없다.
  function clicksFor(mg, pen) {
    if (!pen || !(mg > 0)) return null;
    const clicks = Math.round(mg / pen.mgPerClick);
    return { clicks, mgActual: clicks * pen.mgPerClick, overPen: mg > pen.fixedMg + 1e-9 };
  }

  // 메모에 새 펜을 썼다고 적은 표시. 예: "2.5mg/20클릭/왼/새 펜".
  const NEW_PEN = /새\s*펜|펜\s*교체/;

  // 지금 쓰는 펜의 사용량. 펜은 기록의 첫 투약, "새 펜"이라고 적은 투약, 남은 클릭으로 맞출 수 없는 투약에서 새로 시작한다.
  // 클릭 수는 메모에 적은 값을 쓰고, 없으면 설정의 펜으로 계산한다. 하나라도 알 수 없으면 null이다.
  // today는 일 번호다. startAssumed는 펜을 언제 열었는지 메모로 확인되지 않았다는 뜻이다(기록의 첫 투약에서 시작).
  function penUsage(doses, pen, today) {
    if (!doses.length) return null;
    let current = null;
    for (const dose of doses) {
      const clicks = dose.clicks || clicksFor(dose.mg, pen)?.clicks || null;
      if (!clicks) return null;
      const marked = NEW_PEN.test(doseText(dose.note));
      if (!current || marked || current.usedClicks + clicks > PEN_TOTAL_CLICKS) {
        current = { startDate: dose.date, usedClicks: 0, doses: 0, startAssumed: !marked && !current };
      }
      current.usedClicks += clicks;
      current.doses += 1;
    }
    const remainingClicks = PEN_TOTAL_CLICKS - current.usedClicks;
    const lastClicks = doses[doses.length - 1].clicks || clicksFor(doses[doses.length - 1].mg, pen)?.clicks;
    const daysOpen = today - dayOf(current.startDate);
    return {
      ...current,
      remainingClicks,
      dosesLeft: Math.floor(remainingClicks / lastClicks),
      daysOpen,
      discardDate: dayIso(dayOf(current.startDate) + PEN_IN_USE_DAYS),
      pastInUse: daysOpen > PEN_IN_USE_DAYS,
    };
  }

  // 마지막 투약 7일 뒤가 다음 투약일이다. daysLeft가 음수면 그만큼 지났다.
  function nextDoseOf(doses, today) {
    if (!doses.length) return null;
    const day = dayOf(doses[doses.length - 1].date) + DOSE_INTERVAL_DAYS;
    return { date: dayIso(day), daysLeft: day - today };
  }

  // 그 날이나 그 앞 14일 안에 잰 근육량. 없으면 null.
  function muscleOn(series, day) {
    let found = null;
    for (const point of series || []) {
      const d = dayOf(point.date);
      if (d <= day && day - d <= 14 && Number.isFinite(point.valueKg)) found = point.valueKg;
    }
    return found;
  }

  // 첫 투약 뒤의 변화: 추세 체중과, 잰 값이 있으면 근육량. 체중이 1kg 넘게 줄었을 때만 그중 근육의 몫을 낸다.
  function sinceStart(doses, summary, endDay) {
    if (!doses.length) return null;
    const startDay = dayOf(doses[0].date);
    const byDay = new Map((summary?.series?.ewma || []).filter((p) => Number.isFinite(p.valueKg)).map((p) => [dayOf(p.date), p.valueKg]));
    const from = trendOn(byDay, startDay);
    const to = trendOn(byDay, endDay);
    if (from === null || to === null || endDay <= startDay) return null;
    const muscleSeries = summary?.series?.muscleMass || [];
    const muscleFrom = muscleOn(muscleSeries, startDay);
    const muscleTo = muscleOn(muscleSeries, endDay);
    const lastMuscleDay = muscleSeries.length ? dayOf(muscleSeries[muscleSeries.length - 1].date) : null;
    const hasMuscle = muscleFrom !== null && muscleTo !== null && lastMuscleDay > startDay;
    const weightChangeKg = to - from;
    const muscleChangeKg = hasMuscle ? muscleTo - muscleFrom : null;
    return {
      startDate: doses[0].date,
      days: endDay - startDay,
      weightChangeKg,
      weightChangePct: (weightChangeKg / from) * 100,
      muscleChangeKg,
      muscleSharePct: muscleChangeKg !== null && weightChangeKg <= -1 && muscleChangeKg < 0 ? (muscleChangeKg / weightChangeKg) * 100 : null,
    };
  }

  // 같은 용량이 이어진 구간들. 구간마다 평균 주간 감량률과 그 구간 메모를 붙인다.
  function dosePeriods(doses, ewma, endDay) {
    const byDay = new Map((ewma || []).filter((p) => Number.isFinite(p.valueKg)).map((p) => [dayOf(p.date), p.valueKg]));
    const periods = [];
    for (const dose of doses) {
      const last = periods[periods.length - 1];
      if (last && Math.abs(last.mg - dose.mg) < 1e-9) last.doses.push(dose);
      else periods.push({ mg: dose.mg, startDate: dose.date, doses: [dose] });
    }
    periods.forEach((period, i) => {
      const from = dayOf(period.startDate);
      const to = i + 1 < periods.length ? dayOf(periods[i + 1].startDate) : endDay;
      const a = trendOn(byDay, from);
      const b = trendOn(byDay, to);
      period.days = to - from;
      period.weeklyLossPct = a !== null && b !== null && to - from >= 7 ? ((a - b) / a) * 100 * (7 / (to - from)) : null;
      period.stepPct = i > 0 ? ((period.mg - periods[i - 1].mg) / periods[i - 1].mg) * 100 : null;
    });
    return periods;
  }

  // 화면에 보일 분석 전체. summary는 공개 요약(series.daily, series.ewma)이다.
  // today(YYYY-MM-DD, KST)는 다음 투약일과 펜 사용일을 세는 기준이다. 주지 않으면 실제 오늘이다.
  function analyze(summary, notes, today = todayKst()) {
    const daily = summary?.series?.daily || [];
    const ewma = summary?.series?.ewma || [];
    const { settings, doses } = splitNotes(notes || []);
    const lastDaily = daily.length ? daily[daily.length - 1].date : null;
    if (!lastDaily) return { settings, doses, empty: true };
    const endDay = dayOf(lastDaily);
    const losses = weeklyLosses(ewma, endDay, RULES.plateauWeeks);
    const weighIns = weighInsPerWeek(daily, endDay, RULES.plateauWeeks);
    const measuredEnough = weighIns.every((n) => n >= RULES.minWeighInsPerWeek);
    const known = losses.every((v) => v !== null);
    const plateau = measuredEnough && known ? losses.every((v) => v < RULES.plateauPct) : null; // null = 판단할 수 없음
    const tooFast = losses[0] !== null && losses[0] > RULES.fastPct;
    const calmEnough = known && losses.every((v) => v <= RULES.fastPct);
    const periods = dosePeriods(doses, ewma, endDay);
    const current = periods[periods.length - 1] || null;
    const weeksOnDose = current ? (endDay - dayOf(current.startDate)) / 7 : null;
    const pen = penFor(settings);
    const checks = [
      { key: 'plateau', ok: plateau === true, label: `정체 ${RULES.plateauWeeks}주 (주간 감량 ${RULES.plateauPct}% 미만)` },
      { key: 'weeks', ok: weeksOnDose !== null && weeksOnDose >= RULES.minWeeksOnDose, label: `현재 용량 ${RULES.minWeeksOnDose}주 이상` },
      { key: 'calm', ok: calmEnough, label: `최근 ${RULES.plateauWeeks}주 모두 주간 감량 ${RULES.fastPct}% 이하` },
      { key: 'measured', ok: measuredEnough, label: `주 ${RULES.minWeighInsPerWeek}회 이상 측정 (${RULES.plateauWeeks}주)` },
    ];
    const consider = Boolean(current) && checks.every((c) => c.ok);
    let next = null;
    if (current && settings?.steps?.length) {
      const mg = settings.steps.find((step) => step > current.mg + 1e-9);
      next = mg === undefined ? { mg: null, atTop: true } : { mg, atTop: false, pen: clicksFor(mg, pen) };
    }
    const todayDay = dayOf(today);
    return {
      settings, doses, periods, current, weeksOnDose, losses, weighIns, measuredEnough, plateau, tooFast, checks, consider,
      next, pen, currentClicks: current ? clicksFor(current.mg, pen) : null,
      nextDose: nextDoseOf(doses, todayDay),
      penUsage: penUsage(doses, pen, todayDay),
      sinceStart: sinceStart(doses, summary, endDay),
    };
  }

  window.GWPrivateLog = {
    decryptEnvelope, doseOf, noteClicksOf, fmtDose, fmtNoteDate, parseSettings, splitNotes, clicksFor, penFor, weeklyLosses, dosePeriods,
    penUsage, nextDoseOf, sinceStart, analyze, RULES,
  };

  if (typeof document === 'undefined') return;

  const state = { notes: null, summary: null };
  const $ = (id) => document.getElementById(id);

  // 차트에 메모 날마다 세로 점선과 용량 표시를 그린다. 전역 플러그인이지만 체중 차트에만 그린다.
  const markerPlugin = {
    id: 'gwPrivateMarkers',
    afterDatasetsDraw(chart) {
      if (!state.notes?.length || chart.canvas?.id !== CHART_ID) return;
      const x = chart.scales.x;
      const { dayNumber } = window.GWAppHelpers || {};
      if (!x || !dayNumber) return;
      const { ctx, chartArea: area } = chart;
      const color = getComputedStyle(document.documentElement).getPropertyValue('--ink-soft').trim() || '#5A4D4D';
      ctx.save();
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.7;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 3]);
      ctx.font = '700 10px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      for (const { note } of splitNotes(state.notes).doses) {
        const px = x.getPixelForValue(dayNumber(note.date));
        if (!Number.isFinite(px) || px < area.left || px > area.right) continue;
        ctx.beginPath();
        ctx.moveTo(px, area.top);
        ctx.lineTo(px, area.bottom);
        ctx.stroke();
        const mg = doseOf(note);
        ctx.fillText(mg === null ? '●' : fmtDose(mg), px, area.top + 2);
      }
      ctx.restore();
    },
  };

  let registered = false;
  function redrawChart() {
    if (!window.Chart) return;
    if (!registered) {
      window.Chart.register(markerPlugin);
      registered = true;
    }
    window.Chart.getChart?.(CHART_ID)?.update('none');
  }

  function savedKey() {
    try {
      return localStorage.getItem(STORE_KEY) || sessionStorage.getItem(STORE_KEY) || '';
    } catch {
      return '';
    }
  }

  function storeKey(passphrase, remember) {
    try {
      localStorage.removeItem(STORE_KEY);
      sessionStorage.removeItem(STORE_KEY);
      if (passphrase) (remember ? localStorage : sessionStorage).setItem(STORE_KEY, passphrase);
    } catch {
      // 저장소를 못 쓰는 브라우저(사생활 모드 등)에서는 기억하지 않는다.
    }
  }

  function setMessage(text, tone = '') {
    const node = $('privateLogMessage');
    if (!node) return;
    node.textContent = text;
    node.dataset.tone = tone;
  }

  // 감량률(양수가 감량)을 체중 변화의 부호로 적는다: 감량 −0.80%, 증가 +0.30%.
  const pct = (v) => (v === null ? '–' : `${v > 0 ? '−' : v < 0 ? '+' : ''}${Math.abs(v).toFixed(2)}%`);

  function node(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function clickText(result, pen) {
    if (!result || !pen) return '';
    if (result.overPen) return `지금 펜(${pen.totalMg}mg, 1회 ${fmtDose(pen.fixedMg)})으로는 맞출 수 없습니다 · 펜 변경 필요`;
    return `${pen.totalMg}mg 펜 ${result.clicks}클릭 (실제 약 ${result.mgActual.toFixed(3)}mg)`;
  }

  const fmtShortDay = (iso) => fmtNoteDate(iso).slice(5);  // "12.10 (목)"
  const signedKg = (v) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v).toFixed(1)}kg`;

  function nextDoseText(next) {
    if (!next) return null;
    const when = next.daysLeft > 0 ? `${next.daysLeft}일 뒤` : next.daysLeft === 0 ? '오늘' : `${-next.daysLeft}일 지남`;
    return { text: `다음 투약 ${fmtShortDay(next.date)} · ${when}`, warn: next.daysLeft < 0 };
  }

  function penText(usage) {
    if (!usage) return null;
    const opened = `${fmtShortDay(usage.startDate)} ${usage.startAssumed ? '첫 기록' : '개봉'}`;
    const left = `남은 ${usage.remainingClicks}클릭(지금 용량 ${usage.dosesLeft}회분)`;
    if (usage.pastInUse) {
      return { text: `지금 펜: ${opened} · ${usage.daysOpen}일째 · ${left} · 사용 기한(첫 사용 뒤 ${PEN_IN_USE_DAYS}일) 지남`, warn: true };
    }
    return { text: `지금 펜: ${opened} · ${usage.daysOpen}일째 · ${left} · ${fmtShortDay(usage.discardDate)}까지 사용`, warn: false };
  }

  function sinceStartText(since) {
    if (!since) return null;
    const weeks = (since.days / 7).toFixed(1);
    let text = `첫 투약 뒤 ${weeks}주: 추세 체중 ${signedKg(since.weightChangeKg)} (${pct(-since.weightChangePct)})`;
    if (since.muscleChangeKg !== null) {
      text += ` · 근육량 ${signedKg(since.muscleChangeKg)}`;
      if (since.muscleSharePct !== null) text += ` (줄어든 체중의 ${since.muscleSharePct.toFixed(0)}%)`;
    }
    return { text, warn: false };
  }

  // 주간 감량률 패널 아래의 요약. 잠금이 풀린 동안에만 보인다. 자세한 내용은 아래의 비공개 기록 패널에 있다.
  function renderBrief() {
    const box = $('privateBrief');
    if (!box) return;
    box.replaceChildren();
    const a = state.notes && state.summary ? analyze(state.summary, state.notes) : null;
    box.hidden = !a || a.empty || !a.current;
    if (box.hidden) return;
    const lines = [];
    let head = `현재 ${fmtDose(a.current.mg)} · ${a.weeksOnDose.toFixed(1)}주째`;
    const next = nextDoseText(a.nextDose);
    if (next) head += ` · ${next.text}`;
    lines.push(node('p', 'weekly-private-head', head));
    if (a.consider) {
      let text = '증량을 고려할 때입니다';
      if (a.next && !a.next.atTop) {
        text += ` · 단계표의 다음 용량 ${fmtDose(a.next.mg)}`;
        const clicks = clickText(a.next.pen, a.pen);
        if (clicks) text += ` · ${clicks}`;
      }
      lines.push(node('p', 'weekly-private-consider', text));
    } else {
      const unmet = a.checks.filter((check) => !check.ok).map((check) => check.label);
      lines.push(node('p', 'weekly-private-line', `증량 조건 ${a.checks.length - unmet.length}/${a.checks.length} · 남은 조건: ${unmet.join(', ')}`));
    }
    const pen = penText(a.penUsage);
    if (pen) lines.push(node('p', pen.warn ? 'weekly-private-line is-warn' : 'weekly-private-line', pen.text));
    const more = node('button', 'weekly-private-more', '자세히');
    more.type = 'button';
    more.addEventListener('click', () => {
      const panel = $('privateLog');
      if (!panel) return;
      panel.open = true;
      panel.scrollIntoView({ block: 'start' });
    });
    box.append(node('span', 'weekly-private-tag', '비공개'), node('div', 'weekly-private-text', undefined), more);
    box.querySelector('.weekly-private-text').append(...lines);
  }

  // 용량 분석. 공개 요약의 체중 추세와 푼 메모로 이 브라우저 안에서만 계산한다.
  function renderAnalysis() {
    renderBrief();
    const box = $('privateLogAnalysis');
    if (!box) return;
    box.replaceChildren();
    if (!state.notes || !state.summary) return;
    const a = analyze(state.summary, state.notes);
    if (a.empty) return;
    if (!a.current) {
      box.append(node('p', 'private-log-note', '용량(mg)이 적힌 투약 메모가 없어 용량 분석을 하지 않습니다.'));
      return;
    }
    const head = node('p', 'private-log-now');
    head.textContent = `현재 ${fmtDose(a.current.mg)} · ${a.weeksOnDose.toFixed(1)}주째`;
    const clicks = clickText(a.currentClicks, a.pen);
    if (clicks) head.textContent += ` · ${clicks}`;
    box.append(head);
    if (a.settings?.penProblem) box.append(node('p', 'private-log-warn', a.settings.penProblem));
    const lastDose = a.doses[a.doses.length - 1];
    if (lastDose?.clicks && a.currentClicks && !a.currentClicks.overPen && lastDose.clicks !== a.currentClicks.clicks) {
      box.append(node('p', 'private-log-warn',
        `최근 투약 메모에는 ${lastDose.clicks}클릭으로 적혀 있습니다. 지금 펜 기준 ${fmtDose(a.current.mg)}은 ${a.currentClicks.clicks}클릭입니다.`));
    }

    for (const line of [nextDoseText(a.nextDose), penText(a.penUsage), sinceStartText(a.sinceStart)]) {
      if (line) box.append(node('p', line.warn ? 'private-log-warn' : 'private-log-note', line.text));
    }

    box.append(node('p', 'private-log-note', `주간 변화(추세 기준, 최근 주부터): ${a.losses.map(pct).join(' · ')} · 측정 ${a.weighIns.join(' · ')}회`));
    if (a.tooFast) box.append(node('p', 'private-log-warn', `최근 1주 감량이 ${a.losses[0].toFixed(2)}%로 ${RULES.fastPct}%를 넘었습니다.`));
    const plateauText = a.plateau === null ? '판단할 수 없음(측정이 모자랍니다)' : a.plateau ? '정체' : '정체 아님';
    box.append(node('p', 'private-log-note', `정체 판정(${RULES.plateauWeeks}주 연속 ${RULES.plateauPct}% 미만): ${plateauText}`));

    const list = node('ul', 'private-log-checks');
    for (const check of a.checks) {
      const item = node('li', check.ok ? 'is-ok' : 'is-no', `${check.ok ? '✓' : '✗'} ${check.label}`);
      list.append(item);
    }
    box.append(list);

    if (a.consider) {
      const card = node('div', 'private-log-consider');
      card.append(node('p', 'private-log-consider-title', '증량을 고려할 때입니다'));
      if (!a.next) card.append(node('p', '', '설정 메모에 단계표가 없어 다음 용량을 표시하지 않습니다.'));
      else if (a.next.atTop) card.append(node('p', '', '현재 용량이 단계표의 마지막 칸입니다.'));
      else {
        const line = `단계표의 다음 용량 ${fmtDose(a.next.mg)}`;
        const nextClicks = clickText(a.next.pen, a.pen);
        card.append(node('p', '', nextClicks ? `${line} · ${nextClicks}` : `${line} · 설정 메모에 펜 총량을 적으면 클릭 수가 나옵니다.`));
      }
      card.append(node('p', 'private-log-fine', '용량 결정은 처방 의료진과 상의하세요. 클릭으로 나눠 맞추는 것은 허가 외 사용이고, 이 펜은 고정 용량 투여용으로 설계되어 있습니다.'));
      box.append(card);
    }

    const table = node('table', 'private-log-periods');
    const header = node('tr');
    for (const title of ['용량', '시작', '기간', '증량 폭', '주간 변화', '메모']) header.append(node('th', '', title));
    table.append(header);
    for (const period of [...a.periods].reverse()) {
      const row = node('tr');
      const memo = period.doses.map((d) => doseText({ content: d.note.content }).trim()).filter(Boolean).join(' / ');
      row.append(
        node('td', '', fmtDose(period.mg)),
        node('td', '', fmtNoteDate(period.startDate)),
        node('td', '', `${(period.days / 7).toFixed(1)}주`),
        node('td', '', period.stepPct === null ? '–' : `+${period.stepPct.toFixed(0)}%`),
        node('td', '', period.weeklyLossPct === null ? '–' : pct(period.weeklyLossPct)),
        node('td', 'private-log-memo', memo),
      );
      table.append(row);
    }
    box.append(table);
  }

  function renderList() {
    const list = $('privateLogList');
    if (!list) return;
    list.replaceChildren();
    const notes = [...(state.notes || [])].reverse();
    for (const note of notes) {
      const item = document.createElement('li');
      item.className = 'private-log-item';
      const head = document.createElement('div');
      head.className = 'private-log-head';
      const when = document.createElement('span');
      when.className = 'private-log-date';
      when.textContent = fmtNoteDate(note.date);
      const title = document.createElement('span');
      title.className = 'private-log-title';
      title.textContent = note.title || '(제목 없음)';
      head.append(when, title);
      const mg = doseOf(note);
      if (mg !== null) {
        const chip = document.createElement('span');
        chip.className = 'private-log-dose';
        chip.textContent = fmtDose(mg);
        head.append(chip);
      }
      item.append(head);
      if (note.content) {
        const body = document.createElement('p');
        body.className = 'private-log-content';
        body.textContent = note.content;
        item.append(body);
      }
      list.append(item);
    }
    $('privateLogEmpty').hidden = notes.length > 0;
  }

  function showUnlocked(unlocked) {
    const gate = $('privateLogVaultGate');
    if (gate && unlocked) {
      gate.hidden = true;
      gate.replaceChildren();
    }
    $('privateLogForm').hidden = unlocked || vaultMode;
    $('privateLogView').hidden = !unlocked;
  }

  function showVaultGate(error) {
    vaultMode = true;
    const gate = $('privateLogVaultGate');
    $('privateLogForm').hidden = true;
    $('privateLogView').hidden = true;
    if (!gate || !window.Vault) return;
    gate.hidden = false;
    const code = error && error.code;
    const msg = code === 'stale' ? window.Vault.message(error)
      : code === 'expired' ? '만료되었습니다. 코드를 다시 넣어 주세요.' : '';
    window.Vault.mountEntry(gate, { message: msg, onUnlocked: () => openViaVault() });
  }

  function applyNotes(notes, viaVault) {
    state.notes = notes.filter((n) => n && typeof n.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(n.date));
    unlockedViaVault = viaVault;
    setMessage(`${state.notes.length}건`);
    renderList();
    renderAnalysis();
    showUnlocked(true);
    redrawChart();
  }

  async function openViaVault({ quiet = false } = {}) {
    if (!window.Vault) return false;
    if (!quiet) setMessage('여는 중…');
    let response;
    try {
      response = await fetch(`${DATA_URL}?ts=${Date.now()}`, { cache: 'no-store' });
    } catch {
      if (!quiet) setMessage('기록을 받지 못했습니다. 연결을 확인해 주세요.', 'error');
      return false;
    }
    if (response.status === 404) {
      if (!quiet) setMessage('아직 저장된 기록이 없습니다.', 'error');
      return false;
    }
    if (!response.ok) {
      if (!quiet) setMessage(`기록을 받지 못했습니다 (${response.status}).`, 'error');
      return false;
    }
    let raw;
    try {
      raw = await response.json();
    } catch {
      if (!quiet) setMessage('기록을 열 수 없습니다.', 'error');
      return false;
    }
    if (!isVaultEnvelope(raw)) return false;
    vaultMode = true;
    // v2(vault)에서는 localStorage·sessionStorage에 비밀번호 평문을 남기지 않는다.
    storeKey('', false);
    try {
      const payload = await window.Vault.decryptEnvelope(raw, DATA_SITE_NAME);
      if (!payload || !Array.isArray(payload.notes)) throw new Error('format');
      applyNotes(payload.notes, true);
      return true;
    } catch (error) {
      if (error && error.name === 'VaultError' && ['locked', 'stale', 'expired'].includes(error.code)) {
        setMessage('');
        showVaultGate(error);
        return false;
      }
      if (!quiet) setMessage('기록을 열 수 없습니다.', 'error');
      return false;
    }
  }

  async function unlock(passphrase, remember, { quiet = false } = {}) {
    setMessage('여는 중…');
    let response;
    try {
      response = await fetch(`${DATA_URL}?ts=${Date.now()}`, { cache: 'no-store' });
    } catch {
      setMessage('기록을 받지 못했습니다. 연결을 확인해 주세요.', 'error');
      return false;
    }
    if (response.status === 404) {
      setMessage('아직 저장된 기록이 없습니다.', 'error');
      return false;
    }
    if (!response.ok) {
      setMessage(`기록을 받지 못했습니다 (${response.status}).`, 'error');
      return false;
    }
    let raw;
    try {
      raw = await response.json();
    } catch {
      setMessage('기록을 열 수 없습니다.', 'error');
      return false;
    }
    if (isVaultEnvelope(raw) && window.Vault) {
      vaultMode = true;
      storeKey('', false);
      try {
        await window.Vault.unlockWithCode(passphrase, { remember });
        const payload = await window.Vault.decryptEnvelope(raw, DATA_SITE_NAME);
        if (!payload || !Array.isArray(payload.notes)) throw new Error('format');
        $('privateLogInput').value = '';
        applyNotes(payload.notes, true);
        return true;
      } catch (error) {
        if (!quiet || (error && error.code !== 'code')) {
          setMessage(window.Vault.message(error), 'error');
        } else {
          setMessage('');
        }
        showVaultGate(error);
        return false;
      }
    }
    try {
      const payload = await decryptEnvelope(raw, passphrase);
      storeKey(passphrase, remember);
      applyNotes(payload.notes, false);
      return true;
    } catch (error) {
      if (!quiet || error.message !== 'key') {
        setMessage(error.message === 'key' ? '비밀번호가 맞지 않습니다.' : '기록을 열 수 없습니다.', 'error');
      } else {
        setMessage('');
      }
      if (error.message === 'key') storeKey('', false);
      return false;
    }
  }

  function clearView() {
    state.notes = null;
    unlockedViaVault = false;
    storeKey('', false);
    $('privateLogList')?.replaceChildren();
    $('privateLogAnalysis')?.replaceChildren();
    renderBrief();
    if ($('privateLogInput')) $('privateLogInput').value = '';
    setMessage('');
    showUnlocked(false);
    if (vaultMode) showVaultGate({ code: 'locked' });
    redrawChart();
  }

  function lock() {
    const viaVault = unlockedViaVault;
    clearView();
    if (viaVault && window.Vault) window.Vault.lock();
  }

  function init() {
    const form = $('privateLogForm');
    if (!form) return;
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const passphrase = $('privateLogInput').value;
      if (!passphrase) return;
      unlock(passphrase, $('privateLogRemember').checked);
    });
    $('privateLogLock').addEventListener('click', lock);
    $('privateLog')?.addEventListener('toggle', () => {
      if ($('privateLog').open && state.notes === null && window.Vault) {
        window.Vault.ready().then(() => {
          if (window.Vault.isUnlocked('me') || vaultMode) openViaVault({ quiet: true });
        });
      }
    });
    window.addEventListener('vault:change', (event) => {
      const type = event.detail && event.detail.type;
      if (type === 'lock') {
        if (unlockedViaVault || vaultMode) clearView();
      } else if (window.Vault?.isUnlocked('me') && state.notes === null) {
        openViaVault({ quiet: true });
      }
    });
    // 차트는 Chart.js가 늦게 오면 나중에 생긴다. 요약을 다시 그릴 때마다 표시도 다시 얹는다.
    window.addEventListener('garmin-weight:summary-ready', (event) => {
      state.summary = event.detail?.summary || null;
      renderAnalysis();
      setTimeout(redrawChart, 0);
    });
    document.getElementById('chartLib')?.addEventListener('load', () => setTimeout(redrawChart, 0));
    if (window.Vault) {
      window.Vault.ready().then(() => {
        if (window.Vault.isUnlocked('me')) {
          storeKey('', false);
          openViaVault({ quiet: true });
        }
      });
    }
    const key = savedKey();
    if (key) {
      $('privateLogRemember').checked = (() => {
        try { return Boolean(localStorage.getItem(STORE_KEY)); } catch { return false; }
      })();
      unlock(key, $('privateLogRemember').checked, { quiet: true });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
