/* 투약 · 인바디 · 설정 메모 입력 도구.
   - 순수 계산·포맷·일정 비교·부위 추천·암호화 함수는 Node 테스트에서도 불러 쓸 수 있도록 내보낸다.
   - 증량 판단·펜 잔여·다음 투약 계산은 garmin-weight의 GWPrivateLog.analyze / GWDoseTrend를 그대로 재사용한다.
   - 평문 메모와 GitHub 토큰은 이 브라우저와 api.github.com(암호화된 payload) 외 어디에도 보내지 않는다.
   - 공개 코드에는 특정 약품명이나 개인 메모 제목을 적지 않는다. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else (root.window || root).DoseEntry = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const FORMAT_VERSION = 1;
  const ALG = 'RSA-OAEP-256+A256GCM';
  const AAD_TEXT = 'zzskm-garmin-note/v1/RSA-OAEP-256+A256GCM';
  const PAD_BLOCK = 512;
  const PEN_TOTALS_MG = [10, 20, 30, 40];
  const DOSES_PER_PEN = 4;
  const CLICKS_PER_DOSE = 60;
  const PEN_TOTAL_CLICKS = DOSES_PER_PEN * CLICKS_PER_DOSE;
  const PEN_IN_USE_DAYS = 30;
  const DOSE_INTERVAL_DAYS = 7;

  const DEFAULT_STEPS = [2.5, 3.5, 5.0];
  // 오늘에서 이만큼 벗어난 날짜는 저장하기 전에 한 번 되묻는다. 수집은 이번 달과 지난달의 메모만 다시 읽는다.
  const ASK_DAYS_AHEAD = 7;
  const ASK_DAYS_BACK = 31;
  // 보낸 뒤 아직 자료에 없는 메모의 임시 번호. Garmin 번호보다 커서 같은 날 메모 가운데 맨 뒤에 놓인다.
  const PENDING_ID = Number.MAX_SAFE_INTEGER - 1000;

  // 보낸 뒤 실행 결과를 보는 때. 실행은 보통 1분 안에 끝나지만 앞의 수집이 돌고 있으면 기다린다. 약 3분 뒤에는 그만 본다.
  const WATCH_FIRST_MS = 15000;
  const WATCH_EVERY_MS = 10000;
  const WATCH_TRIES = 18;
  // feeds의 garmin_weight_sync.yml에 있는 단계 이름. 메모 단계는 실패해도 계속하게(continue-on-error) 되어 있어 결과가
  // 성공으로 보일 수 있다. 메모가 실패했을 때만 도는 마지막 단계를 함께 본다.
  const NOTE_STEP = 'Add calendar note';
  const NOTE_FAILED_STEP = 'Report a failed note';

  const DEFAULT_REPO = 'zzskm/feeds';
  const DEFAULT_WORKFLOW = 'garmin_weight_sync.yml';
  const DEFAULT_REF = 'main';
  const PRIVATE_DATA_URL = '../../feeds/garmin-weight/data/private.enc.json';
  const PRIVATE_SITE_NAME = 'garmin-weight/data/private.enc.json';
  const SUMMARY_DATA_URL = '../../feeds/garmin-weight/data/summary.json';
  const SUMMARY_SITE_NAME = 'garmin-weight/data/summary.json';
  const PUBLIC_KEY_URL = './note-key.json';
  // me 범위로 봉인한 전송용 GitHub 토큰. 잠금을 풀었을 때만 메모리에 두고 저장하지 않는다.
  const AUTH_URL = './auth.enc.json';
  const AUTH_SITE_NAME = 'me/dose/auth.enc.json';

  const AREA_SITES = ['복부 왼', '복부 오른', '허벅지 왼', '허벅지 오른'];
  const ALL_SITE_CHIPS = [...AREA_SITES, '없음'];
  const DEFAULT_SITE = AREA_SITES[0];
  // 부위 없이 좌우만 적은 예전 메모는 복부로 읽는다.
  const SIDE_ONLY_SITES = { 왼: AREA_SITES[0], 오른: AREA_SITES[1] };

  const STORAGE_KEYS = {
    repo: 'me.dose.repo',
    workflow: 'me.dose.workflow',
    ref: 'me.dose.ref',
    token: 'me.dose.ghToken',
    publicKey: 'me.dose.publicKey',
    doseTitle: 'me.dose.title.dose',
    inbodyTitle: 'me.dose.title.inbody',
    settingsTitle: 'me.dose.title.settings',
    penTotalMg: 'me.dose.penTotalMg',
  };

  // ---------- 날짜 ----------
  function todayKst(now = new Date()) {
    const kst = new Date(now.getTime() + 9 * 3600 * 1000);
    return kst.toISOString().slice(0, 10);
  }

  function shiftIsoDate(iso, deltaDays) {
    const [y, m, d] = iso.split('-').map(Number);
    const day = Date.UTC(y, m - 1, d) / 86400000 + deltaDays;
    return new Date(day * 86400000).toISOString().slice(0, 10);
  }

  function dayNumber(iso) {
    if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
    const [y, m, d] = iso.split('-').map(Number);
    const ms = Date.UTC(y, m - 1, d);
    const back = new Date(ms).toISOString().slice(0, 10);
    return back === iso ? ms / 86400000 : null;
  }

  function fmtKoreanDate(iso) {
    if (dayNumber(iso) === null) return iso || '';
    const [, m, d] = iso.split('-').map(Number);
    const wd = '일월화수목금토'[new Date(dayNumber(iso) * 86400000).getUTCDay()];
    return `${m}월 ${d}일 (${wd})`;
  }

  // ---------- 숫자·펜 계산 ----------
  const round1 = (v) => Math.round(v * 10) / 10;
  const fmtDoseNum = (mg) => `${Number(Number(mg).toFixed(2))}`;
  const fmtDose = (mg) => `${fmtDoseNum(mg)}mg`;

  function parseNumberInput(value) {
    if (value === null || value === undefined || String(value).trim() === '') return null;
    const num = Number(String(value).trim().replace(',', '.'));
    return Number.isFinite(num) ? num : null;
  }

  function penForTotal(totalMg) {
    const total = Number(totalMg);
    if (!PEN_TOTALS_MG.includes(total)) return null;
    const fixedMg = total / DOSES_PER_PEN;
    return { totalMg: total, fixedMg, mgPerClick: fixedMg / CLICKS_PER_DOSE };
  }

  function calcClicks(mg, penTotalMg) {
    const pen = penForTotal(penTotalMg);
    const dose = parseNumberInput(mg);
    if (!pen || !(dose > 0)) return null;
    const clicks = Math.round(dose / pen.mgPerClick);
    return {
      penTotalMg: pen.totalMg,
      fixedMg: pen.fixedMg,
      clicks,
      mgActual: clicks * pen.mgPerClick,
      overPen: dose > pen.fixedMg + 1e-9,
    };
  }

  // ---------- 메모 포맷 (dose-trend.js / private-log.js 파서와 100% 호환) ----------
  function formatDoseContent({ mg, penTotalMg, clicksOverride, site, newPen, memo } = {}) {
    const dose = parseNumberInput(mg);
    if (!(dose > 0)) return '';
    const auto = penTotalMg ? calcClicks(dose, penTotalMg) : null;
    const override = parseNumberInput(clicksOverride);
    const clicks = override !== null && override > 0 ? Math.round(override) : (auto && !auto.overPen ? auto.clicks : null);
    const parts = [fmtDose(dose)];
    if (clicks !== null) parts.push(`${clicks}클릭`);
    const cleanSite = String(site || '').trim();
    if (cleanSite) parts.push(cleanSite);
    if (newPen) parts.push('새 펜');
    const firstLine = parts.join('/');
    const extra = String(memo || '').replace(/\r\n/g, '\n').trim();
    return extra ? `${firstLine}\n${extra}` : firstLine;
  }

  function deriveInbody({ weightKg, skeletalMuscleKg, bodyFatKg, bodyFatPct, visceralFat, bmrKcal } = {}) {
    let w = parseNumberInput(weightKg);
    const smm = parseNumberInput(skeletalMuscleKg);
    let fatKg = parseNumberInput(bodyFatKg);
    let fatPct = parseNumberInput(bodyFatPct);
    const vf = parseNumberInput(visceralFat);
    const bmr = parseNumberInput(bmrKcal);
    let derivedField = null;
    if (fatKg === null && w !== null && fatPct !== null) {
      fatKg = round1((w * fatPct) / 100);
      derivedField = 'bodyFatKg';
    } else if (fatPct === null && w !== null && fatKg !== null && w > 0) {
      fatPct = round1((fatKg / w) * 100);
      derivedField = 'bodyFatPct';
    } else if (w === null && fatKg !== null && fatPct !== null && fatPct > 0) {
      w = round1(fatKg / (fatPct / 100));
      derivedField = 'weightKg';
    }
    return { weightKg: w, skeletalMuscleKg: smm, bodyFatKg: fatKg, bodyFatPct: fatPct, visceralFat: vf, bmrKcal: bmr, derivedField };
  }

  function formatInbodyContent(input = {}) {
    const rec = deriveInbody(input);
    const parts = [];
    if (rec.weightKg !== null) parts.push(`체중 ${rec.weightKg.toFixed(1)}kg`);
    if (rec.skeletalMuscleKg !== null) parts.push(`골격근 ${rec.skeletalMuscleKg.toFixed(1)}kg`);
    if (rec.bodyFatKg !== null) parts.push(`체지방 ${rec.bodyFatKg.toFixed(1)}kg`);
    if (rec.bodyFatPct !== null) parts.push(`체지방률 ${rec.bodyFatPct.toFixed(1)}%`);
    if (rec.visceralFat !== null) parts.push(`내장지방 ${Math.round(rec.visceralFat)}`);
    if (rec.bmrKcal !== null) parts.push(`기초대사량 ${Math.round(rec.bmrKcal)}kcal`);
    const extra = String(input.memo || '').replace(/\r\n/g, '\n').trim();
    const firstLine = parts.join(' / ');
    return firstLine && extra ? `${firstLine}\n${extra}` : (firstLine || extra);
  }

  function parseStepsList(text) {
    const matches = String(text || '').match(/\d+(?:[.,]\d+)?/g) || [];
    const values = matches.map((v) => Number(v.replace(',', '.'))).filter((v) => Number.isFinite(v) && v > 0);
    return [...new Set(values)].sort((a, b) => a - b);
  }

  function formatSettingsContent({ stepsText, penTotalMg, penFormat = 'perDose' } = {}) {
    const lines = [];
    const steps = parseStepsList(stepsText);
    if (steps.length) lines.push(`단계: ${steps.map(fmtDoseNum).join(', ')}`);
    const pen = penForTotal(penTotalMg);
    if (pen) {
      if (penFormat === 'total') lines.push(`펜: ${pen.totalMg}mg`);
      else lines.push(`펜: 1회분 = ${fmtDose(pen.fixedMg)} = ${CLICKS_PER_DOSE}클릭`);
    }
    return lines.join('\n');
  }

  // ---------- 투여 부위 파싱 & 순환 추천 ----------
  function siteOfNote(note, doseTrendApi) {
    const raw = doseTrendApi?.doseText
      ? doseTrendApi.doseText(note)
      : `${note?.title || ''}\n${note?.content || ''}`;
    // 부위는 용량을 적은 줄의 "/"로 나눈 칸에서만 읽는다. 추가 메모의 "왼팔이 뻐근함", "배가 아픔" 같은 글은 부위가 아니다.
    const line = raw.split(/\r?\n/).find((row) => /\d\s*mg\b/i.test(row) && row.includes('/'));
    if (!line) return null;
    const text = line.split('/').join(' ').trim();

    // 1) 부위+좌우 조합 먼저 확인 (예: "복부 왼", "왼 허벅지", "배 오른쪽")
    const areaMatch = [
      { key: '복부', re: /(복부|배)/ },
      { key: '허벅지', re: /허벅지/ },
      { key: '팔', re: /(상완|팔)/ },
    ].find(({ re }) => re.test(text));
    const hasLeft = /(왼쪽|좌측|좌(?![가-힣])|(?<![가-힣])왼|left)/i.test(text);
    const hasRight = /(오른쪽|우측|우(?![가-힣])|(?<![가-힣])오른|right)/i.test(text);

    if (areaMatch) {
      if (hasLeft && !hasRight) return `${areaMatch.key} 왼`;
      if (hasRight && !hasLeft) return `${areaMatch.key} 오른`;
      return areaMatch.key;
    }
    if (hasLeft && !hasRight) return '왼';
    if (hasRight && !hasLeft) return '오른';
    return null;
  }

  function analyzeSiteRotation(doses, doseTrendApi) {
    const history = [];
    const lastUsed = new Map();
    const counts = new Map();
    for (const dose of doses || []) {
      const found = siteOfNote(dose.note, doseTrendApi);
      if (!found) continue;
      const site = SIDE_ONLY_SITES[found] || found;
      history.push({ date: dose.date, site });
      lastUsed.set(site, dose.date);
      counts.set(site, (counts.get(site) || 0) + 1);
    }
    if (!history.length) {
      return { last: null, recommended: DEFAULT_SITE, pool: AREA_SITES.slice(0, 2), lastUsed: {}, counts: {}, history: [] };
    }
    const last = history[history.length - 1];
    // 실제 사용한 부위가 2개 이상이면 그 풀에서 가장 오래 안 쓴 곳, 1개면 표준 부위 풀에서 추천
    const usedSites = [...lastUsed.keys()].filter((s) => s.includes(' '));
    const pool = usedSites.length >= 2 ? usedSites : AREA_SITES;
    const recommended = pool
      .filter((s) => s !== last.site)
      .sort((a, b) => {
        const da = lastUsed.get(a) || '0000-00-00';
        const db = lastUsed.get(b) || '0000-00-00';
        return da < db ? -1 : da > db ? 1 : 0;
      })[0] || pool[0];
    return {
      last,
      recommended,
      pool,
      lastUsed: Object.fromEntries(lastUsed),
      counts: Object.fromEntries(counts),
      history,
    };
  }

  // ---------- 기존 일정 대비 분석 ----------
  function compareWithSchedule({ targetDate, doses, editingNoteId = null } = {}) {
    const targetDay = dayNumber(targetDate);
    const list = Array.isArray(doses) ? [...doses].filter((d) => dayNumber(d.date) !== null) : [];
    const sorted = list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : ((a.note?.id || 0) - (b.note?.id || 0))));
    if (targetDay === null || !sorted.length) {
      return {
        hasHistory: false,
        duplicate: null,
        previous: null,
        daysSincePrev: null,
        deltaFromPlanned: null,
        plannedDate: null,
        recentIntervals: [],
        avgInterval: null,
      };
    }

    const duplicate = sorted.find((d) => d.date === targetDate && (editingNoteId === null || d.note?.id !== editingNoteId)) || null;
    const earlier = sorted.filter((d) => dayNumber(d.date) < targetDay);
    const previous = earlier.length ? earlier[earlier.length - 1] : null;
    const daysSincePrev = previous ? targetDay - dayNumber(previous.date) : null;
    const plannedDate = previous ? shiftIsoDate(previous.date, DOSE_INTERVAL_DAYS) : null;
    const deltaFromPlanned = daysSincePrev !== null ? daysSincePrev - DOSE_INTERVAL_DAYS : null;

    // 최근 투약 간격(같은 날 중복 메모 제외, 최근 최대 4개 간격)
    const uniqueDates = [...new Set(sorted.map((d) => d.date))];
    const intervals = [];
    for (let i = 1; i < uniqueDates.length; i += 1) {
      intervals.push(dayNumber(uniqueDates[i]) - dayNumber(uniqueDates[i - 1]));
    }
    const recentIntervals = intervals.slice(-4);
    const avgInterval = recentIntervals.length
      ? round1(recentIntervals.reduce((a, b) => a + b, 0) / recentIntervals.length)
      : null;

    return {
      hasHistory: true,
      duplicate,
      previous,
      daysSincePrev,
      deltaFromPlanned,
      plannedDate,
      recentIntervals,
      avgInterval,
    };
  }

  // ---------- 이번 투약 후 펜 잔여량 시뮬레이션 ----------
  function simulatePenAfterDose({ penUsage, plannedClicks, newPen = false } = {}) {
    const clicks = Number.isFinite(plannedClicks) && plannedClicks > 0 ? Math.round(plannedClicks) : null;
    if (!clicks) return null;
    if (newPen) {
      const left = PEN_TOTAL_CLICKS - clicks;
      return {
        mode: 'new',
        neededClicks: clicks,
        beforeClicks: PEN_TOTAL_CLICKS,
        afterClicks: left,
        dosesLeftAfter: Math.max(0, Math.floor(left / clicks)),
        insufficient: left < 0,
        pastInUse: false,
      };
    }
    if (!penUsage) return null;
    const after = penUsage.remainingClicks - clicks;
    return {
      mode: 'current',
      neededClicks: clicks,
      beforeClicks: penUsage.remainingClicks,
      afterClicks: after,
      dosesLeftAfter: after >= 0 ? Math.floor(after / clicks) : 0,
      insufficient: after < 0,
      pastInUse: Boolean(penUsage.pastInUse),
      daysOpen: penUsage.daysOpen,
      discardDate: penUsage.discardDate,
    };
  }

  // ---------- 보낸 메모 ----------
  // 서버(add_garmin_note.py)가 같은 메모인지 볼 때와 같게 다듬는다.
  const cleanTitle = (text) => String(text || '').trim();
  const cleanContent = (text) => String(text || '').replace(/\r\n/g, '\n').trim();
  const sameNote = (a, b) => a.date === b.date && cleanTitle(a.title) === cleanTitle(b.title) && cleanContent(a.content) === cleanContent(b.content);

  function noteKey({ date, title, content, noteId } = {}) {
    return JSON.stringify([date, cleanTitle(title), cleanContent(content), noteId ?? null]);
  }

  // 보낸 메모 [{ draft, savedAt }]를 받은 기록에 얹는다. 새 자료에 같은 메모가 있거나, 저장한 뒤에 모은 자료(dataAt)면 얹지 않는다.
  // 새 메모는 아직 Garmin 번호가 없으므로 pending으로 표시한다. pending은 수정 대상이 될 수 없다.
  function mergeSentNotes(notes, sent, dataAt = null) {
    let merged = [...(notes || [])];
    (sent || []).forEach(({ draft, savedAt = null }, i) => {
      if (savedAt !== null && dataAt !== null && dataAt >= savedAt) return;
      const { date, title, content } = draft;
      if (draft.noteId !== null && draft.noteId !== undefined) {
        merged = merged.map((note) => (note.id === draft.noteId ? { ...note, date, title, content } : note));
      } else if (!merged.some((note) => sameNote(note, draft))) {
        merged.push({ id: PENDING_ID + i, date, title, content, pending: true });
      }
    });
    return merged;
  }

  // 잘못 넣었을 만한 값이면 물어볼 말, 아니면 null. original은 수정 중인 메모다. 고치지 않은 값은 묻지 않는다.
  // 단계표를 모르면(잠겨 있거나 설정 메모가 없음) 가장 큰 펜의 1회분보다 많은 용량만 묻는다.
  function draftQuestion({ draft, today, steps = null, original = null, doseTrendApi } = {}) {
    const asks = [];
    const away = dayNumber(draft.date) - dayNumber(today);
    if (original?.date !== draft.date && (away > ASK_DAYS_AHEAD || away < -ASK_DAYS_BACK)) {
      asks.push(`날짜가 오늘보다 ${Math.abs(away)}일 ${away > 0 ? '뒤' : '앞'}입니다.`);
    }
    const mg = doseTrendApi?.doseOf ? doseTrendApi.doseOf(draft) : null;
    if (mg !== null && !(original && doseTrendApi.doseOf(original) === mg)) {
      const maxMg = Math.max(...PEN_TOTALS_MG) / DOSES_PER_PEN;
      if (steps?.length) {
        if (!steps.some((step) => Math.abs(step - mg) < 1e-9)) asks.push(`${fmtDose(mg)}은 단계표에 없는 용량입니다.`);
      } else if (mg > maxMg) {
        asks.push(`${fmtDose(mg)}은 가장 큰 펜의 1회분(${fmtDose(maxMg)})보다 많습니다.`);
      }
    }
    return asks.length ? asks.join(' ') : null;
  }

  // 실행 요청의 응답에서 결과를 볼 실행 { id, url }. 없으면(204이거나 모르는 모양) null.
  function runOf(body) {
    const id = body?.workflow_run_id;
    if (!Number.isSafeInteger(id) || id < 1) return null;
    const url = typeof body.html_url === 'string' && body.html_url.startsWith('https://github.com/') ? body.html_url : null;
    return { id, url };
  }

  // 실행의 작업 목록에서 메모가 저장됐는지 본다. state: pending | saved | failed | unknown.
  // 수집만 실패한 것은 메모 실패가 아니다(collectFailed로 따로 알린다). savedAt은 메모 단계가 끝난 때(ms)다.
  function noteRunResult(jobs) {
    const list = Array.isArray(jobs) ? jobs : [];
    const stepOf = (job, name) => (job.steps || []).find((step) => step.name === name);
    const job = list.find((item) => stepOf(item, NOTE_STEP));
    if (!job) return { state: list.length && list.every((item) => item.status === 'completed') ? 'unknown' : 'pending' };
    const note = stepOf(job, NOTE_STEP);
    const report = stepOf(job, NOTE_FAILED_STEP);
    // skipped는 앞 단계가 실패해 메모 단계까지 가지 못한 것이다.
    if (['failure', 'skipped'].includes(note.conclusion) || report?.conclusion === 'failure') return { state: 'failed' };
    if (job.status !== 'completed') return { state: 'pending' };
    // 취소되거나 시간이 넘은 실행은 마지막 단계가 돌지 않아 메모의 결과를 알 수 없다.
    const settled = job.conclusion === 'success' || (job.conclusion === 'failure' && report?.conclusion === 'skipped');
    if (note.conclusion !== 'success' || !settled) return { state: 'unknown' };
    const savedAt = Date.parse(note.completed_at || '');
    return { state: 'saved', savedAt: Number.isFinite(savedAt) ? savedAt : null, collectFailed: job.conclusion === 'failure' };
  }

  // ---------- 기존 메모 요약 (잠금 해제 시) ----------
  function parseSettingsFromNote(note) {
    const text = `${note?.title || ''}\n${note?.content || ''}`;
    const stepsMatch = text.match(/^\s*단계\s*[:：]\s*(.+)$/m);
    const penMatch = text.match(/^\s*펜\s*[:：]\s*(.+)$/m);
    if (!stepsMatch && !penMatch) return null;
    const result = { date: note.date, steps: null, penTotalMg: null };
    if (stepsMatch) result.steps = parseStepsList(stepsMatch[1]);
    if (penMatch) {
      const line = penMatch[1];
      const mg = Number((line.match(/(\d+(?:[.,]\d+)?)\s*mg/i) || [])[1]?.replace(',', '.'));
      const total = /1\s*회/.test(line) ? mg * DOSES_PER_PEN : mg;
      if (PEN_TOTALS_MG.includes(total)) result.penTotalMg = total;
    }
    return result;
  }

  function summarizePrivateNotes(notes, todayIso, doseTrendApi) {
    const list = Array.isArray(notes) ? notes.filter((n) => n && dayNumber(n.date) !== null) : [];
    const ordered = [...list].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.id || 0) - (b.id || 0)));
    let latestSettings = null;
    let lastDoseTitle = '';
    let lastSettingsTitle = '';
    for (const note of ordered) {
      const s = parseSettingsFromNote(note);
      if (s) {
        latestSettings = s;
        if (note.title) lastSettingsTitle = note.title;
      }
      const mg = doseTrendApi?.doseOf ? doseTrendApi.doseOf(note) : null;
      if (mg !== null && note.title) lastDoseTitle = note.title;
    }
    const doses = doseTrendApi?.doseNotes ? doseTrendApi.doseNotes(ordered, todayIso) : [];
    const lastDose = doses.length ? doses[doses.length - 1] : null;
    const todayDay = dayNumber(todayIso);
    const nextDose = lastDose && todayDay !== null
      ? (() => {
        const nextDate = shiftIsoDate(lastDose.date, DOSE_INTERVAL_DAYS);
        return { date: nextDate, daysLeft: dayNumber(nextDate) - todayDay };
      })()
      : null;

    let penUsage = null;
    if (doses.length) {
      const penTotal = latestSettings?.penTotalMg || null;
      let current = null;
      let complete = true;
      for (const dose of doses) {
        const clicks = dose.clicks || (penTotal ? calcClicks(dose.mg, penTotal)?.clicks : null);
        if (!clicks) {
          complete = false;
          break;
        }
        const rawText = doseTrendApi?.doseText ? doseTrendApi.doseText(dose.note) : `${dose.note?.title || ''}\n${dose.note?.content || ''}`;
        const marked = /새\s*펜|펜\s*교체/.test(rawText);
        if (!current || marked || current.usedClicks + clicks > PEN_TOTAL_CLICKS) {
          current = { startDate: dose.date, usedClicks: 0, startAssumed: !marked && !current };
        }
        current.usedClicks += clicks;
      }
      if (complete && current && todayDay !== null) {
        const remainingClicks = PEN_TOTAL_CLICKS - current.usedClicks;
        const lastClicks = lastDose.clicks || (penTotal ? calcClicks(lastDose.mg, penTotal)?.clicks : null);
        const daysOpen = todayDay - dayNumber(current.startDate);
        const discardDate = shiftIsoDate(current.startDate, PEN_IN_USE_DAYS);
        penUsage = {
          startDate: current.startDate,
          startAssumed: current.startAssumed,
          remainingClicks,
          dosesLeft: lastClicks ? Math.floor(remainingClicks / lastClicks) : null,
          daysOpen,
          discardDate,
          pastInUse: daysOpen > PEN_IN_USE_DAYS,
        };
      }
    }
    const siteRotation = analyzeSiteRotation(doses, doseTrendApi);
    return {
      total: ordered.length,
      doses,
      latestSettings,
      lastDose,
      nextDose,
      penUsage,
      siteRotation,
      lastDoseTitle,
      lastSettingsTitle,
      recent: [...ordered].reverse().slice(0, 8),
    };
  }

  // ---------- 하이브리드 암호화 (RSA-OAEP-256 + AES-256-GCM) ----------
  function toBase64(bytes) {
    let text = '';
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(text);
  }

  function fromBase64(text) {
    const binary = atob(String(text || '').trim());
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  }

  function utf8Encode(text) {
    return new TextEncoder().encode(text);
  }

  function padJsonBytes(payload, block = PAD_BLOCK) {
    const raw = utf8Encode(JSON.stringify(payload));
    const target = Math.max(1, Math.ceil(raw.length / block)) * block;
    const out = new Uint8Array(target);
    out.fill(0x20);
    out.set(raw, 0);
    return out;
  }

  function parsePublicKeyDoc(raw) {
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!obj || obj.v !== FORMAT_VERSION || obj.alg !== ALG || typeof obj.spki !== 'string' || !obj.spki.trim()) {
      throw new Error('공개키 형식이 올바르지 않습니다.');
    }
    return { v: FORMAT_VERSION, alg: ALG, kid: typeof obj.kid === 'string' ? obj.kid : '', spki: obj.spki.trim() };
  }

  async function encryptNoteEnvelope(publicKeyDoc, payload, cryptoApi = root.crypto) {
    const subtle = cryptoApi && cryptoApi.subtle;
    if (!subtle) throw new Error('이 브라우저에서는 암호화할 수 없습니다 (HTTPS 필요).');
    const doc = parsePublicKeyDoc(publicKeyDoc);
    const spkiBytes = fromBase64(doc.spki);
    const rsaKey = await subtle.importKey(
      'spki',
      spkiBytes,
      { name: 'RSA-OAEP', hash: 'SHA-256' },
      false,
      ['encrypt'],
    );
    const aesRaw = cryptoApi.getRandomValues(new Uint8Array(32));
    const iv = cryptoApi.getRandomValues(new Uint8Array(12));
    const aesKey = await subtle.importKey('raw', aesRaw, { name: 'AES-GCM' }, false, ['encrypt']);
    const ctBuf = await subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: utf8Encode(AAD_TEXT) },
      aesKey,
      padJsonBytes(payload, PAD_BLOCK),
    );
    const ekBuf = await subtle.encrypt({ name: 'RSA-OAEP' }, rsaKey, aesRaw);
    const envelope = {
      v: FORMAT_VERSION,
      alg: ALG,
      ek: toBase64(new Uint8Array(ekBuf)),
      iv: toBase64(iv),
      ct: toBase64(new Uint8Array(ctBuf)),
    };
    if (doc.kid) envelope.kid = doc.kid;
    return envelope;
  }

  function encodeEnvelopeBase64(envelope) {
    return toBase64(utf8Encode(JSON.stringify(envelope)));
  }

  // ---------- 검증 ----------
  function validateDraft({ date, title, content, noteId } = {}) {
    if (dayNumber(date) === null) return '날짜를 YYYY-MM-DD 형식으로 입력해 주세요.';
    const t = String(title || '').trim();
    if (!t) return '메모 제목을 입력해 주세요.';
    if (t.length > 200) return '메모 제목은 200자 이하로 입력해 주세요.';
    const c = String(content || '').replace(/\r\n/g, '\n').trim();
    if (!c) return '저장할 메모 내용이 비어 있습니다.';
    if (c.length > 4000) return '메모 내용은 4000자 이하로 입력해 주세요.';
    if (noteId !== null && noteId !== undefined && (!Number.isInteger(noteId) || noteId < 1)) {
      return '수정할 메모 번호가 올바르지 않습니다.';
    }
    return null;
  }

  const exported = {
    FORMAT_VERSION,
    ALG,
    AAD_TEXT,
    PAD_BLOCK,
    PEN_TOTALS_MG,
    CLICKS_PER_DOSE,
    PEN_TOTAL_CLICKS,
    DOSE_INTERVAL_DAYS,
    todayKst,
    shiftIsoDate,
    dayNumber,
    fmtKoreanDate,
    penForTotal,
    calcClicks,
    formatDoseContent,
    deriveInbody,
    formatInbodyContent,
    parseStepsList,
    formatSettingsContent,
    siteOfNote,
    analyzeSiteRotation,
    compareWithSchedule,
    simulatePenAfterDose,
    parseSettingsFromNote,
    summarizePrivateNotes,
    noteKey,
    mergeSentNotes,
    draftQuestion,
    runOf,
    noteRunResult,
    parsePublicKeyDoc,
    encryptNoteEnvelope,
    encodeEnvelopeBase64,
    validateDraft,
  };

  if (typeof document === 'undefined') return exported;

  // ---------- 브라우저 UI ----------
  const $ = (id) => document.getElementById(id);

  function readStore(key, fallback = '') {
    try {
      const value = localStorage.getItem(key);
      return value === null ? fallback : value;
    } catch {
      return fallback;
    }
  }

  function writeStore(key, value) {
    try {
      if (value === '' || value === null || value === undefined) localStorage.removeItem(key);
      else localStorage.setItem(key, String(value));
    } catch {
      // 저장소를 쓸 수 없는 환경에서는 무시한다.
    }
  }

  const INBODY_INPUTS = ['inbodyWeight', 'inbodyMuscle', 'inbodyFatKg', 'inbodyFatPct', 'inbodyVisceral', 'inbodyBmr', 'inbodyMemo'];
  const storedPenTotal = () => Number(readStore(STORAGE_KEYS.penTotalMg, '30')) || 30;

  const state = {
    tab: 'dose',
    editingNoteId: null,
    editingNote: null,
    beforeEdit: null, // 수정을 시작할 때의 새 메모 입력. 수정을 끝내면 되돌린다.
    day: todayKst(), // 화면이 "오늘"로 알고 있는 날
    dayChanged: false, // 열어 둔 사이에 날이 바뀌었고 고른 날짜는 그대로다
    dateTouched: false, // 날짜를 직접 골랐는가
    // 이 화면에서 보낸 메모 [{ key, draft, status, run, savedAt, collectFailed, stop }].
    // status: sent(보냄) | saved(저장 확인) | failed(실패) | unknown(확인 못 함). 실패한 것은 기록에 얹지 않는다.
    sent: [],
    askedKey: '', // 되물은 메모. 같은 내용으로 한 번 더 누르면 보낸다.
    lockCount: 0, // 잠글 때마다 는다. 기다리던 일이 잠긴 뒤의 화면을 건드리지 않게 한다.
    loadTicket: 0,
    opened: false, // 잠금을 풀어 기록을 읽기 시작했는가
    manualContent: false,
    site: DEFAULT_SITE,
    penTotalMg: storedPenTotal(),
    steps: [...DEFAULT_STEPS],
    publicKeyDoc: null,
    publicKeySource: 'none', // 'file' | 'local' | 'none'
    privateNotes: null,
    weightSummary: null,
    summary: null,
    analysis: null,
    sealedToken: '',
    sending: false,
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // link: { label, href, blank }, action: { label, run }
  function setFeedback(text, tone = '', link = null, action = null) {
    const box = $('sendFeedback');
    if (!box) return;
    box.hidden = !text;
    box.dataset.tone = text ? tone : '';
    box.replaceChildren(text || '');
    if (!text) return;
    if (link) {
      box.append(' ', Object.assign(el('a', '', link.label), {
        href: link.href,
        target: link.blank ? '_blank' : '_self',
        rel: link.blank ? 'noopener noreferrer' : '',
      }));
    }
    if (action) {
      const btn = el('button', 'btn btn-sm', action.label);
      btn.type = 'button';
      btn.addEventListener('click', action.run);
      box.append(btn);
    }
  }

  function activeTitleKey() {
    if (state.tab === 'inbody') return STORAGE_KEYS.inbodyTitle;
    if (state.tab === 'settings') return STORAGE_KEYS.settingsTitle;
    return STORAGE_KEYS.doseTitle;
  }

  function currentDraft() {
    const date = $('noteDate').value.trim();
    const title = $('noteTitle').value.trim();
    const content = $('previewContent').value.replace(/\r\n/g, '\n').trim();
    return { date, title, content, noteId: state.editingNoteId };
  }

  function plannedClicksValue() {
    const override = parseNumberInput($('doseClicks').value);
    if (override !== null && override > 0) return Math.round(override);
    const auto = calcClicks($('doseMg').value, state.penTotalMg);
    return auto && !auto.overPen ? auto.clicks : null;
  }

  function buildGeneratedContent() {
    if (state.tab === 'dose') {
      return formatDoseContent({
        mg: $('doseMg').value,
        penTotalMg: state.penTotalMg,
        clicksOverride: $('doseClicks').value,
        site: $('doseSiteCustom').value.trim() || state.site,
        newPen: $('doseNewPen').checked,
        memo: $('doseMemo').value,
      });
    }
    if (state.tab === 'inbody') {
      return formatInbodyContent({
        weightKg: $('inbodyWeight').value,
        skeletalMuscleKg: $('inbodyMuscle').value,
        bodyFatKg: $('inbodyFatKg').value,
        bodyFatPct: $('inbodyFatPct').value,
        visceralFat: $('inbodyVisceral').value,
        bmrKcal: $('inbodyBmr').value,
        memo: $('inbodyMemo').value,
      });
    }
    return formatSettingsContent({
      stepsText: $('settingsSteps').value,
      penTotalMg: $('settingsPen').value,
      penFormat: $('settingsPenFormat').value,
    });
  }

  // 안내 띠. 내용이 그대로면 다시 만들지 않는다: 버튼을 누르는 도중에 입력 칸의 change가 띠를 새로 만들면 그 누름이 사라진다.
  // spec: { tone, title, sub, action: { label, run } }. null이면 비우고 숨긴다.
  const strips = new WeakMap();
  function renderStrip(box, spec) {
    if (!box) return;
    const key = spec ? JSON.stringify([spec.tone || '', spec.title, spec.sub || '', spec.action?.label || '']) : '';
    const shown = strips.get(box);
    strips.set(box, { key, run: spec?.action?.run });
    if (shown?.key === key) return;
    box.hidden = !spec;
    box.replaceChildren();
    if (!spec) return;
    box.className = spec.tone ? `insight-strip is-${spec.tone}` : 'insight-strip';
    const textWrap = el('div', 'insight-strip-text');
    textWrap.append(el('strong', '', spec.title));
    if (spec.sub) textWrap.append(el('span', 'insight-strip-sub', spec.sub));
    box.append(textWrap);
    if (spec.action) {
      const btn = el('button', 'btn btn-sm', spec.action.label);
      btn.type = 'button';
      btn.addEventListener('click', () => strips.get(box)?.run?.());
      box.append(btn);
    }
  }

  // 이 내용으로 보낸 기록. 보낸 뒤에도 입력은 그대로 두므로, 실패가 아니면 내용을 바꿀 때까지 다시 보내지 못하게 한다.
  function sentEntry(draft = currentDraft()) {
    const key = noteKey(draft);
    return state.sent.find((entry) => entry.key === key && entry.status !== 'failed') || null;
  }

  function updateDoseBanner() {
    const banner = $('doseCalcBanner');
    if (!banner) return;
    const calc = calcClicks($('doseMg').value, state.penTotalMg);
    if (!calc) {
      banner.hidden = true;
      banner.replaceChildren();
      return;
    }
    banner.hidden = false;
    banner.className = calc.overPen ? 'calc-banner is-warn' : 'calc-banner';
    banner.replaceChildren();
    if (calc.overPen) {
      banner.append(`선택한 펜(${calc.penTotalMg}mg, 1회 ${fmtDose(calc.fixedMg)})으로는 맞출 수 없습니다. `, el('strong', '', '펜 변경 필요'));
    } else {
      const override = parseNumberInput($('doseClicks').value);
      const overrideNote = override !== null && override > 0 && Math.round(override) !== calc.clicks
        ? ` · 직접 지정 ${Math.round(override)}클릭 사용 중`
        : '';
      banner.append(`${calc.penTotalMg}mg 펜 기준 `, el('strong', '', `${calc.clicks}클릭`), ` (실제 약 ${calc.mgActual.toFixed(3)}mg)${overrideNote}`);
    }
  }

  function updateScheduleInfo() {
    renderStrip($('doseScheduleInfo'), scheduleStrip());
  }

  function scheduleStrip() {
    // 방금 보낸 메모를 두고 "이미 기록이 있습니다"라고 하지 않는다.
    if (!state.summary?.doses?.length || sentEntry()) return null;
    const sched = compareWithSchedule({
      targetDate: $('noteDate').value.trim(),
      doses: state.summary.doses,
      editingNoteId: state.editingNoteId,
    });
    if (!sched.hasHistory) return null;

    if (sched.duplicate) {
      const { note } = sched.duplicate;
      return {
        tone: 'warn',
        title: `${fmtKoreanDate(sched.duplicate.date)}에 이미 투약 기록(${fmtDose(sched.duplicate.mg)})이 있습니다.`,
        sub: note.pending ? '방금 보낸 메모입니다. 고치는 것은 기록에 반영된 뒤에 할 수 있습니다.' : '중복 생성 대신 기존 메모를 수정할 수 있습니다.',
        action: note.pending ? null : { label: '기존 메모 수정', run: () => setEditing(note) },
      };
    }
    if (!sched.previous) return { title: '기존 첫 투약 기록보다 앞선 날짜입니다.' };

    const delta = sched.deltaFromPlanned;
    const planned = fmtKoreanDate(sched.plannedDate);
    const subParts = [`직전 ${fmtDose(sched.previous.mg)} (${fmtKoreanDate(sched.previous.date)})`];
    if (sched.recentIntervals.length) {
      subParts.push(`최근 간격 ${sched.recentIntervals.join('·')}일 (평균 ${sched.avgInterval}일)`);
    }
    const fit = delta === 0 ? `예정일(${planned})과 정확히 일치합니다`
      : delta > 0 ? `예정일(${planned})보다 ${delta}일 늦음` : `예정일(${planned})보다 ${-delta}일 빠름`;
    return {
      tone: delta === 0 ? 'good' : Math.abs(delta) >= 2 ? 'warn' : '',
      title: `${fit} · ${sched.daysSincePrev}일 간격`,
      sub: subParts.join(' · '),
      action: delta !== 0 && !state.editingNoteId ? { label: '예정일로', run: () => pickDate(sched.plannedDate) } : null,
    };
  }

  function updatePenAfterInfo() {
    renderStrip($('dosePenAfterInfo'), penAfterStrip());
  }

  function penAfterStrip() {
    // 방금 보낸 메모는 이미 펜 계산에 들어갔다. 한 번 더 빼서 "클릭 부족"이라고 하지 않는다.
    const sim = sentEntry() ? null : simulatePenAfterDose({
      penUsage: state.summary?.penUsage || null,
      plannedClicks: plannedClicksValue(),
      newPen: $('doseNewPen').checked,
    });
    if (!sim) return null;
    if (sim.mode === 'new') {
      const from = $('noteDate').value || todayKst();
      return {
        tone: sim.insufficient ? 'warn' : 'good',
        title: sim.insufficient
          ? `새 펜(240클릭)으로도 ${sim.neededClicks}클릭이 초과됩니다.`
          : `새 펜 기준 투약 후 ${sim.afterClicks}클릭 남음 (약 ${sim.dosesLeftAfter}회분)`,
        sub: `개봉일(${fmtKoreanDate(from)}) 기준 ${fmtKoreanDate(shiftIsoDate(from, 30))}까지 사용`,
      };
    }
    if (sim.insufficient) {
      return {
        tone: 'warn',
        title: `잔여 클릭 부족 (${sim.beforeClicks}클릭 남음 · ${sim.neededClicks}클릭 필요)`,
        sub: '‘새 펜 개봉’을 체크하면 새 펜(240클릭)으로 기록됩니다.',
        action: { label: '새 펜 체크', run: () => { $('doseNewPen').checked = true; syncPreview(); } },
      };
    }
    const expiryNote = sim.pastInUse ? ` · 사용 기한 지남(${sim.daysOpen}일째)` : ` · ${fmtKoreanDate(sim.discardDate)}까지`;
    return {
      tone: sim.pastInUse ? 'warn' : '',
      title: `투약 후 ${sim.afterClicks}클릭 남음 (${sim.beforeClicks} → ${sim.afterClicks} · 약 ${sim.dosesLeftAfter}회분)`,
      sub: `현재 펜 기준${expiryNote}`,
    };
  }

  function updateSiteRecommend() {
    const rot = state.summary?.siteRotation;
    const show = Boolean(rot?.last) && !sentEntry();
    const hint = $('doseSiteHint');
    if (hint) hint.textContent = show ? `추천: ${rot.recommended}` : '';
    renderStrip($('doseSiteRecommend'), show ? siteStrip(rot) : null);
  }

  function siteStrip(rot) {
    const currentSite = $('doseSiteCustom').value.trim() || state.site;
    const alreadyRecommended = currentSite === rot.recommended;
    return {
      tone: alreadyRecommended ? 'good' : '',
      title: `직전: ${rot.last.site} (${fmtKoreanDate(rot.last.date)}) → 추천: ${rot.recommended}`,
      sub: Object.entries(rot.counts).map(([k, v]) => `${k} ${v}회`).join(' · '),
      action: alreadyRecommended ? null : {
        label: `${rot.recommended} 적용`,
        run: () => {
          state.site = rot.recommended;
          $('doseSiteCustom').value = '';
          renderSiteChips();
          syncPreview();
        },
      },
    };
  }

  function updateInbodyHint() {
    const hint = $('inbodyDerivedHint');
    if (!hint) return;
    const rec = deriveInbody({
      weightKg: $('inbodyWeight').value,
      skeletalMuscleKg: $('inbodyMuscle').value,
      bodyFatKg: $('inbodyFatKg').value,
      bodyFatPct: $('inbodyFatPct').value,
    });
    const labels = {
      bodyFatKg: `체지방량 자동 계산: ${rec.bodyFatKg?.toFixed(1)}kg`,
      bodyFatPct: `체지방률 자동 계산: ${rec.bodyFatPct?.toFixed(1)}%`,
      weightKg: `체중 자동 계산: ${rec.weightKg?.toFixed(1)}kg`,
    };
    if (rec.derivedField && labels[rec.derivedField]) {
      hint.hidden = false;
      hint.textContent = labels[rec.derivedField];
    } else {
      hint.hidden = true;
      hint.textContent = '';
    }
  }

  function syncPreview() {
    if (!state.manualContent) $('previewContent').value = buildGeneratedContent();
    updateDoseBanner();
    updateScheduleInfo();
    updatePenAfterInfo();
    updateSiteRecommend();
    updateInbodyHint();
    updateDateNotice();
    $('previewDate').textContent = $('noteDate').value ? fmtKoreanDate($('noteDate').value) : '–';
    $('previewTitle').textContent = $('noteTitle').value.trim() || '(제목 미입력)';
    const editing = state.editingNoteId !== null;
    $('previewModeNote').textContent = editing ? '내용을 직접 고칩니다' : state.manualContent ? '직접 수정 중' : '입력값으로 자동 생성';
    $('resetPreviewBtn').hidden = editing || !state.manualContent;
    if (state.askedKey && state.askedKey !== noteKey(currentDraft())) {
      state.askedKey = '';
      setFeedback('');
    }
    renderSendButton();
  }

  function renderSendButton() {
    const btn = $('sendBtn');
    const sent = sentEntry();
    const locked = Boolean(sent) && sent.status !== 'unknown';
    btn.disabled = state.sending || locked;
    if (state.sending) btn.textContent = '암호화 · 전송 중…';
    else if (locked) btn.textContent = sent.status === 'saved' ? '저장됐습니다' : '보냈습니다';
    else if (state.sent.some((entry) => entry.key === noteKey(currentDraft()))) btn.textContent = '다시 보내기';
    else if (state.askedKey) btn.textContent = '그래도 저장';
    else btn.textContent = state.editingNoteId !== null ? 'Garmin 메모 수정' : 'Garmin에 저장';
  }

  // ---------- 날짜와 날이 바뀜 ----------
  function pickDate(iso) {
    $('noteDate').value = iso;
    state.dateTouched = iso !== todayKst();
    syncPreview();
  }

  function updateDateNotice() {
    if ($('noteDate').value === state.day) state.dayChanged = false;
    const notice = $('dateNotice');
    notice.hidden = !state.dayChanged;
    notice.textContent = state.dayChanged ? `오늘은 ${fmtKoreanDate(state.day)}입니다. 고른 날짜는 오늘이 아닙니다.` : '';
  }

  // 이미 보낸 메모의 값. 용량은 다음에도 같을 때가 많아 남긴다.
  function clearSentInputs() {
    for (const id of ['doseClicks', 'doseMemo', ...INBODY_INPUTS]) $(id).value = '';
    $('doseNewPen').checked = false;
    state.manualContent = false;
  }

  // 며칠 열어 둔 탭이 지난 날짜로 저장하지 않게 한다. 탭이 다시 보일 때와 저장하기 직전에 부른다. 날이 바뀌었으면 true.
  // 수정 중이거나 직접 고른 날짜는 그대로 두고 알리기만 한다. 보낸 메모의 날짜는 할 일을 다 했으므로 오늘로 옮긴다.
  function checkDay({ keepFeedback = false } = {}) {
    const today = todayKst();
    if (today === state.day) return false;
    // 결과를 보고 있으면 보낸 내용을 그대로 둔다. 다 보고 나서 옮긴다(실패면 같은 내용으로 다시 보내야 한다).
    if (state.sent.some((entry) => entry.stop)) return false;
    state.day = today;
    state.dayChanged = true;
    const failed = state.sent.some((entry) => entry.status === 'failed');
    if (!failed && !keepFeedback) setFeedback('');
    let moved = false;
    if (state.editingNoteId === null) {
      const sent = Boolean(sentEntry());
      // 실패한 메모는 그 날짜로 다시 보내야 하므로 옮기지 않는다.
      moved = sent || !(state.dateTouched || state.sent.some((entry) => entry.key === noteKey(currentDraft())));
      if (sent) clearSentInputs();
      if (moved) pickDate(today);
    }
    refreshSent();
    if (window.Vault?.isUnlocked('me')) loadPrivateContext({ newDay: moved });
    return true;
  }

  function renderStepChips() {
    const wrap = $('doseStepChips');
    if (!wrap) return;
    wrap.replaceChildren();
    const currentVal = parseNumberInput($('doseMg').value);
    for (const mg of state.steps) {
      const chip = el('button', 'chip', fmtDose(mg));
      chip.type = 'button';
      if (currentVal !== null && Math.abs(currentVal - mg) < 1e-9) chip.classList.add('is-active');
      chip.addEventListener('click', () => {
        $('doseMg').value = fmtDoseNum(mg);
        renderStepChips();
        syncPreview();
      });
      wrap.append(chip);
    }
  }

  function renderPenChips() {
    const wrap = $('dosePenChips');
    if (!wrap) return;
    wrap.replaceChildren();
    for (const total of PEN_TOTALS_MG) {
      const chip = el('button', 'chip', `${total}mg 펜`);
      chip.type = 'button';
      chip.title = `1회 ${fmtDose(total / DOSES_PER_PEN)}`;
      if (state.penTotalMg === total) chip.classList.add('is-active');
      chip.addEventListener('click', () => {
        state.penTotalMg = total;
        writeStore(STORAGE_KEYS.penTotalMg, total);
        renderPenChips();
        syncPreview();
      });
      wrap.append(chip);
    }
  }

  function renderSiteChips() {
    const wrap = $('doseSiteChips');
    if (!wrap) return;
    wrap.replaceChildren();
    const rec = state.summary?.siteRotation?.recommended || null;
    for (const s of ALL_SITE_CHIPS) {
      const value = s === '없음' ? '' : s;
      const chip = el('button', 'chip', rec === value && value ? `${s} · 추천` : s);
      chip.type = 'button';
      if (rec === value && value) chip.classList.add('is-recommended');
      if (!$('doseSiteCustom').value.trim() && state.site === value) chip.classList.add('is-active');
      chip.addEventListener('click', () => {
        state.site = value;
        $('doseSiteCustom').value = '';
        renderSiteChips();
        syncPreview();
      });
      wrap.append(chip);
    }
  }

  function applyTabDefaultTitle() {
    const stored = readStore(activeTitleKey(), '');
    if (stored) {
      $('noteTitle').value = stored;
      return;
    }
    if (state.tab === 'inbody') {
      $('noteTitle').value = '인바디';
    } else if (state.tab === 'dose' && state.summary?.lastDoseTitle) {
      $('noteTitle').value = state.summary.lastDoseTitle;
    } else if (state.tab === 'settings' && state.summary?.lastSettingsTitle) {
      $('noteTitle').value = state.summary.lastSettingsTitle;
    } else {
      $('noteTitle').value = '';
    }
  }

  function renderTabs() {
    const editing = state.editingNoteId !== null;
    document.querySelectorAll('[data-tab]').forEach((btn) => {
      const active = btn.dataset.tab === state.tab;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
      btn.disabled = editing;
    });
    // 수정 중에는 입력 칸을 접는다. 예전 메모의 "새 펜"이나 손으로 적은 글을 입력 칸이 덮어쓰지 않게 내용 칸만 고친다.
    document.querySelectorAll('[data-panel]').forEach((panel) => {
      panel.hidden = editing || panel.dataset.panel !== state.tab;
    });
  }

  function switchTab(tab) {
    if (state.editingNoteId !== null) return;
    state.tab = tab;
    state.manualContent = false;
    renderTabs();
    applyTabDefaultTitle();
    syncPreview();
  }

  function setEditing(note) {
    if (note?.pending) return; // 아직 Garmin 번호가 없다
    if (note) {
      if (!state.beforeEdit) {
        state.beforeEdit = {
          date: $('noteDate').value,
          dateTouched: state.dateTouched,
          title: $('noteTitle').value,
          content: $('previewContent').value,
          manualContent: state.manualContent,
        };
      }
      state.editingNoteId = note.id;
      state.editingNote = note;
      $('editBannerText').textContent = `${fmtKoreanDate(note.date)} 메모 수정 중 (#${note.id}) · 내용을 직접 고칩니다`;
      $('noteDate').value = note.date;
      $('noteTitle').value = note.title || '';
      $('previewContent').value = note.content || '';
      state.manualContent = true;
    } else {
      // 수정하던 메모의 날짜와 제목이 새 메모에 남지 않게 한다.
      const back = state.beforeEdit;
      state.beforeEdit = null;
      state.editingNoteId = null;
      state.editingNote = null;
      if (back) {
        $('noteDate').value = back.dateTouched ? back.date : todayKst();
        state.dateTouched = back.dateTouched;
        $('noteTitle').value = back.title;
        if (!back.title.trim()) applyTabDefaultTitle();
        $('previewContent').value = back.content;
        state.manualContent = back.manualContent;
      }
    }
    $('editBanner').hidden = !note;
    renderTabs();
    renderStepUpCard();
    syncPreview();
    if (note) $('previewCard').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  // ---------- 연동 상태 & 설정 ----------
  // 잠금으로 연 토큰이 먼저다. 봉인 파일이 없으면 이 브라우저에 저장한 토큰을 쓴다.
  function activeToken() {
    return state.sealedToken || readStore(STORAGE_KEYS.token, '').trim();
  }

  async function loadSealedToken() {
    const lockCount = state.lockCount;
    let token = '';
    try {
      const doc = await fetchDecrypted(AUTH_URL, AUTH_SITE_NAME);
      if (typeof doc?.githubToken === 'string') token = doc.githubToken.trim();
    } catch {
      // 파일이 없거나 풀 수 없으면 저장한 토큰이나 복사 모드로 쓴다.
    }
    // 받는 동안 잠겼으면 남기지 않는다.
    if (lockCount !== state.lockCount) return;
    state.sealedToken = window.Vault?.isUnlocked('me') ? token : '';
    renderSetupStatus();
  }

  function clearUnlockedState() {
    state.privateNotes = null;
    state.weightSummary = null;
    state.summary = null;
    state.analysis = null;
    state.sealedToken = '';
    state.lockCount += 1;
    // 이 탭에서 기록을 연 적이 없으면 화면에 있는 것은 사용자가 적은 것뿐이다. 다른 탭이 잠갔다고 지우지 않는다.
    if (state.opened) resetForm();
    state.opened = false;
    $('vaultLoadMsg').textContent = '';
    renderSetupStatus();
    renderVaultContext();
  }

  // 입력 칸을 페이지를 처음 열었을 때로 되돌린다. 용량, 날짜, 부위와 거기서 나온 안내가 잠긴 화면에 남지 않게 한다.
  function resetForm() {
    for (const entry of state.sent) entry.stop?.();
    state.sent = [];
    state.askedKey = '';
    state.beforeEdit = null;
    state.editingNoteId = null;
    state.editingNote = null;
    state.manualContent = false;
    state.day = todayKst();
    state.dateTouched = false;
    state.site = DEFAULT_SITE;
    state.steps = [...DEFAULT_STEPS];
    state.penTotalMg = storedPenTotal();
    $('editBanner').hidden = true;
    $('editBannerText').textContent = '';
    for (const id of ['doseMg', 'doseClicks', 'doseSiteCustom', 'doseMemo', ...INBODY_INPUTS]) $(id).value = '';
    $('doseNewPen').checked = false;
    fillStartValues();
    setFeedback('');
    renderTabs();
    renderStepChips();
    renderPenChips();
    renderSiteChips();
    applyTabDefaultTitle();
    syncPreview();
  }

  function fillStartValues() {
    $('noteDate').value = state.day;
    $('settingsSteps').value = state.steps.map(fmtDoseNum).join(', ');
    $('settingsPen').value = String(state.penTotalMg);
    $('settingsPenFormat').value = 'perDose';
  }

  function renderSetupStatus() {
    const hasToken = Boolean(activeToken());
    const hasKey = Boolean(state.publicKeyDoc);
    const badge = $('setupBadge');
    const hint = $('setupHint');
    if (hasToken && hasKey) {
      badge.className = 'inline-badge is-ready';
      badge.textContent = '전송 준비됨';
      hint.textContent = `키 ${state.publicKeyDoc.kid || '로드됨'}`;
    } else if (hasKey) {
      badge.className = 'inline-badge is-warn';
      badge.textContent = '토큰 필요';
      hint.textContent = `공개키 ${state.publicKeyDoc.kid || '로드됨'}`;
    } else if (hasToken) {
      badge.className = 'inline-badge is-warn';
      badge.textContent = '공개키 필요';
      hint.textContent = '토큰 저장됨';
    } else {
      badge.className = 'inline-badge';
      badge.textContent = '미설정';
      hint.textContent = '복사 모드로 바로 사용 가능';
    }
    $('keyStatus').textContent = hasKey
      ? `공개키 로드됨 (${state.publicKeySource === 'file' ? 'note-key.json' : '브라우저 저장'}${state.publicKeyDoc.kid ? ` · ${state.publicKeyDoc.kid}` : ''})`
      : '공개키 없음 (./note-key.json 배치 또는 아래에 붙여넣기)';
    $('tokenStatus').textContent = state.sealedToken ? '잠금에서 불러옴' : hasToken ? '이 브라우저에 저장됨' : '저장된 토큰 없음';
  }

  async function loadPublicKey() {
    try {
      const res = await fetch(PUBLIC_KEY_URL, { cache: 'no-cache' });
      if (res.ok) {
        state.publicKeyDoc = parsePublicKeyDoc(await res.json());
        state.publicKeySource = 'file';
        renderSetupStatus();
        return;
      }
    } catch {
      // 배포 전이거나 파일이 없을 수 있다.
    }
    const stored = readStore(STORAGE_KEYS.publicKey, '');
    if (stored) {
      try {
        state.publicKeyDoc = parsePublicKeyDoc(stored);
        state.publicKeySource = 'local';
      } catch {
        state.publicKeyDoc = null;
        state.publicKeySource = 'none';
      }
    }
    renderSetupStatus();
  }

  // ---------- 증량 판단 카드 (GWPrivateLog.analyze 재사용) ----------
  function renderStepUpCard() {
    const card = $('stepUpCard');
    if (!card) return;
    const a = state.analysis;
    if (!a || a.empty || !a.current) {
      card.hidden = true;
      card.replaceChildren();
      return;
    }
    card.hidden = false;
    card.replaceChildren();
    card.className = a.consider ? 'stepup-card is-consider' : a.tooFast ? 'stepup-card is-warn' : 'stepup-card';

    const head = el('div', 'stepup-head');
    const metCount = a.checks.filter((c) => c.ok).length;
    let titleText;
    if (a.consider) titleText = '증량 판단 · 용량 올리기를 고려할 때';
    else if (a.tooFast) titleText = `증량 판단 · 감량 속도 빠름 주의 (${a.losses[0].toFixed(2)}%/주)`;
    else titleText = `증량 판단 · 유지 권장 (${a.checks.length}개 중 ${metCount}개 충족)`;
    head.append(el('span', 'stepup-title', titleText));
    if (a.next && !a.next.atTop && a.next.mg) {
      const label = a.consider ? `다음 단계 ${fmtDose(a.next.mg)} 적용` : `${fmtDose(a.next.mg)} 미리 입력`;
      const btn = el('button', a.consider ? 'btn btn-primary btn-sm' : 'btn btn-sm', label);
      btn.type = 'button';
      btn.disabled = state.editingNoteId !== null;
      btn.addEventListener('click', () => {
        switchTab('dose');
        $('doseMg').value = fmtDoseNum(a.next.mg);
        renderStepChips();
        syncPreview();
      });
      head.append(btn);
    }
    card.append(head);

    const list = el('ul', 'stepup-checks');
    const fmtLossPct = (v) => (v === null ? '–' : `${v > 0 ? '−' : v < 0 ? '+' : ''}${Math.abs(v).toFixed(2)}%`);
    for (const check of a.checks) {
      const li = el('li', check.ok ? 'is-ok' : '');
      let detail = check.label;
      if (check.key === 'plateau') detail += ` (${a.losses.map(fmtLossPct).join(' · ')})`;
      if (check.key === 'weeks' && !check.ok && a.current?.startDate) {
        const ready = shiftIsoDate(a.current.startDate, 28);
        detail += ` (${fmtKoreanDate(ready)}부터)`;
      }
      if (check.key === 'measured') detail += ` (${a.weighIns.join('·')}회)`;
      li.append(el('span', 'mark', check.ok ? '✓' : '·'), el('span', '', detail));
      list.append(li);
    }
    card.append(list);

    const foot = el('div', 'stepup-foot');
    let nextText = '단계표 설정이 없습니다.';
    if (a.next?.atTop) nextText = '설정된 단계표의 마지막 용량입니다.';
    else if (a.next?.mg) {
      const clicksTxt = a.next.pen && !a.next.pen.overPen ? ` · ${a.next.pen.clicks}클릭` : '';
      nextText = `다음 단계: ${fmtDose(a.next.mg)}${clicksTxt}`;
    }
    foot.append(el('span', '', nextText), el('span', '', '최종 결정은 의료진과 상의'));
    card.append(foot);
  }

  // ---------- Vault 연동 (읽기 전용 컨텍스트) ----------
  function renderVaultContext() {
    const lockedBox = $('vaultLockedArea');
    const unlockedBox = $('vaultUnlockedArea');
    const lockBtn = $('vaultLockBtn');
    const unlocked = Boolean(state.summary);
    lockedBox.hidden = unlocked;
    unlockedBox.hidden = !unlocked;
    lockBtn.hidden = !window.Vault?.isUnlocked('me');
    const grid = $('vaultStatusGrid');
    grid.replaceChildren();
    $('recentNotesList').replaceChildren();
    if (!unlocked) {
      renderStepUpCard();
      return;
    }
    const { lastDose, nextDose, penUsage } = state.summary;
    const weekTxt = state.analysis?.weekNumber ? ` · ${state.analysis.weekNumber}주째` : '';

    const doseItem = el('div', 'status-item');
    doseItem.append(
      el('span', 'status-label', '현재 / 최근 투약'),
      el('span', 'status-value', lastDose ? `${fmtDose(lastDose.mg)}${weekTxt}` : '없음'),
      el('span', 'status-sub', lastDose ? fmtKoreanDate(lastDose.date) : '–'),
    );
    grid.append(doseItem);

    const nextItem = el('div', 'status-item');
    if (nextDose) {
      const when = nextDose.daysLeft > 1 ? `${nextDose.daysLeft}일 뒤` : nextDose.daysLeft === 1 ? '내일' : nextDose.daysLeft === 0 ? '오늘' : `${-nextDose.daysLeft}일 지남`;
      if (nextDose.daysLeft < 0) nextItem.classList.add('is-warn');
      nextItem.append(
        el('span', 'status-label', '다음 예정일'),
        el('span', 'status-value', fmtKoreanDate(nextDose.date)),
        el('span', 'status-sub', when),
      );
    } else {
      nextItem.append(el('span', 'status-label', '다음 예정일'), el('span', 'status-value', '–'));
    }
    grid.append(nextItem);

    const penItem = el('div', 'status-item');
    if (penUsage) {
      if (penUsage.pastInUse) penItem.classList.add('is-warn');
      penItem.append(
        el('span', 'status-label', '현재 펜'),
        el('span', 'status-value', penUsage.dosesLeft !== null ? `${penUsage.dosesLeft}회분 남음` : `${penUsage.remainingClicks}클릭`),
        el('span', 'status-sub', penUsage.pastInUse ? `기한 지남 (${penUsage.daysOpen}일째)` : `${penUsage.remainingClicks}클릭 · ${fmtKoreanDate(penUsage.discardDate)}까지`),
      );
    } else {
      penItem.append(el('span', 'status-label', '현재 펜'), el('span', 'status-value', '–'), el('span', 'status-sub', '설정 필요'));
    }
    grid.append(penItem);

    renderStepUpCard();

    const recentList = $('recentNotesList');
    for (const note of state.summary.recent) {
      const li = el('li', 'recent-item');
      const main = el('div', 'recent-main');
      main.append(el('div', 'recent-head', `${fmtKoreanDate(note.date)} · ${note.title || '(제목 없음)'}`));
      if (note.content) main.append(el('div', 'recent-body', note.content));
      li.append(main);
      if (note.pending) {
        li.append(el('span', 'recent-pending', '보냄 · 반영 전'));
      } else {
        const editBtn = el('button', 'btn btn-sm', '수정');
        editBtn.type = 'button';
        editBtn.addEventListener('click', () => setEditing(note));
        li.append(editBtn);
      }
      recentList.append(li);
    }
    $('recentNotesWrap').hidden = !state.summary.recent.length;
  }

  // 처음 풀었을 때만 입력 칸을 채운다. 다시 받을 때(refresh)는 사용자가 넣은 값과 방금 보낸 내용을 건드리지 않는다.
  // 날이 바뀌었으면(newDay) 다음 투약이므로 추천 부위로 옮긴다.
  function applyUnlockedDefaults(summary, { refresh = false, newDay = false } = {}) {
    if (summary.latestSettings?.steps?.length) {
      state.steps = summary.latestSettings.steps;
      if (!refresh) $('settingsSteps').value = state.steps.map(fmtDoseNum).join(', ');
    }
    if (!refresh && summary.latestSettings?.penTotalMg) {
      state.penTotalMg = summary.latestSettings.penTotalMg;
      $('settingsPen').value = String(state.penTotalMg);
    }
    if (!refresh && !$('doseMg').value && summary.lastDose) {
      $('doseMg').value = fmtDoseNum(summary.lastDose.mg);
    }
    if ((!refresh || newDay) && summary.siteRotation?.recommended && !$('doseSiteCustom').value.trim()) {
      state.site = summary.siteRotation.recommended;
    }
    if (!state.editingNoteId && !$('noteTitle').value.trim()) {
      applyTabDefaultTitle();
    }
    renderStepChips();
    renderPenChips();
    renderSiteChips();
    syncPreview();
  }

  // 받은 기록에 이 화면에서 보낸 메모를 얹어 상태, 펜, 중복 경고의 바탕을 만든다.
  function rebuildContext() {
    const today = todayKst();
    const collected = Date.parse(state.weightSummary?.generatedAt || '');
    const notes = mergeSentNotes(state.privateNotes, state.sent.filter((entry) => entry.status !== 'failed'), Number.isFinite(collected) ? collected : null);
    state.summary = summarizePrivateNotes(notes, today, root.GWDoseTrend);
    state.analysis = (state.weightSummary && root.GWPrivateLog?.analyze)
      ? root.GWPrivateLog.analyze(state.weightSummary, notes, today)
      : null;
  }

  // 보낸 메모의 목록이 바뀌었다.
  function refreshSent() {
    if (state.privateNotes) {
      rebuildContext();
      renderVaultContext();
      renderSiteChips();
    }
    syncPreview();
  }

  let vaultEntry = null;
  function mountVaultGate(error) {
    const gate = $('vaultGateEntry');
    if (!gate || !window.Vault) return;
    if (vaultEntry && gate.contains(vaultEntry.form)) return;
    const msg = error?.code === 'stale' ? window.Vault.message(error) : '';
    vaultEntry = window.Vault.mountEntry(gate, { message: msg, onUnlocked: () => loadPrivateContext() });
  }

  async function fetchDecrypted(url, name) {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const env = await res.json();
    return window.Vault.decryptEnvelope(env, name);
  }

  async function loadPrivateContext({ newDay = false } = {}) {
    if (!window.Vault?.isUnlocked('me')) {
      clearUnlockedState();
      mountVaultGate();
      return;
    }
    const { lockCount } = state;
    const ticket = state.loadTicket += 1;
    const current = () => lockCount === state.lockCount && ticket === state.loadTicket;
    const refresh = Boolean(state.summary);
    state.opened = true;
    loadSealedToken();
    $('vaultLoadMsg').textContent = '기록 불러오는 중…';
    try {
      const [privateResult, summaryResult] = await Promise.allSettled([
        fetchDecrypted(PRIVATE_DATA_URL, PRIVATE_SITE_NAME),
        fetchDecrypted(SUMMARY_DATA_URL, SUMMARY_SITE_NAME),
      ]);
      if (!current()) return; // 받는 동안 잠갔거나 다시 받기 시작했다
      if (privateResult.status !== 'fulfilled') throw privateResult.reason;
      state.privateNotes = Array.isArray(privateResult.value?.notes) ? privateResult.value.notes : [];
      state.weightSummary = summaryResult.status === 'fulfilled' ? summaryResult.value : null;
      rebuildContext();
      $('vaultLoadMsg').textContent = state.analysis
        ? `기록 ${state.summary.total}건 · 체중 요약 연동`
        : `기록 ${state.summary.total}건`;
      applyUnlockedDefaults(state.summary, { refresh, newDay });
      renderVaultContext();
    } catch (error) {
      if (!current()) return;
      $('vaultLoadMsg').textContent = window.Vault.message ? window.Vault.message(error) : '기록을 불러오지 못했습니다.';
      if (error?.name === 'VaultError' && ['locked', 'stale', 'expired'].includes(error.code)) {
        clearUnlockedState();
        mountVaultGate(error);
      }
    }
  }

  // ---------- 복사 & 암호화 전송 ----------
  async function copyText(text, label) {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setFeedback(`${label} 복사했습니다.`, 'ok');
    } catch {
      const tmp = document.createElement('textarea');
      tmp.value = text;
      tmp.style.position = 'fixed';
      tmp.style.opacity = '0';
      document.body.append(tmp);
      tmp.select();
      document.execCommand('copy');
      tmp.remove();
      setFeedback(`${label} 복사했습니다.`, 'ok');
    }
  }

  async function sendToGarmin() {
    if (state.sending) return;
    // 화면을 켜 둔 채 날이 바뀌면 탭이 다시 보이는 일이 없다. 보내기 직전에도 확인한다.
    if (checkDay()) {
      setFeedback('열어 둔 사이에 날짜가 바뀌었습니다. 날짜와 내용을 확인하고 다시 눌러 주세요.', 'error');
      return;
    }
    const draft = currentDraft();
    const sent = sentEntry(draft);
    if (sent && sent.status !== 'unknown') return;
    const invalid = validateDraft(draft);
    if (invalid) {
      setFeedback(invalid, 'error');
      return;
    }
    if (!state.publicKeyDoc || !activeToken()) {
      $('setupDetails').open = true;
      setFeedback(!state.publicKeyDoc
        ? '공개키가 설정되지 않았습니다. 아래 연동 설정에서 공개키를 등록해 주세요.'
        : 'GitHub 토큰이 필요합니다. 잠금을 해제하거나 아래 연동 설정에 입력해 주세요.', 'error');
      return;
    }
    const key = noteKey(draft);
    const question = state.askedKey === key ? null : draftQuestion({
      draft,
      today: state.day,
      steps: state.summary?.latestSettings?.steps || null,
      original: state.editingNote,
      doseTrendApi: root.GWDoseTrend,
    });
    if (question) {
      state.askedKey = key;
      setFeedback(`${question} 맞으면 한 번 더 눌러 주세요.`, 'error');
      renderSendButton();
      return;
    }
    await sendDraft(draft);
  }

  async function sendDraft(draft) {
    if (state.sending) return;
    const token = activeToken();
    const repo = readStore(STORAGE_KEYS.repo, DEFAULT_REPO).trim() || DEFAULT_REPO;
    const workflow = readStore(STORAGE_KEYS.workflow, DEFAULT_WORKFLOW).trim() || DEFAULT_WORKFLOW;
    const ref = readStore(STORAGE_KEYS.ref, DEFAULT_REF).trim() || DEFAULT_REF;
    const { lockCount } = state;

    state.sending = true;
    state.askedKey = '';
    setFeedback('');
    renderSendButton();
    try {
      const notePayload = {
        v: FORMAT_VERSION,
        date: draft.date,
        title: draft.title,
        content: draft.content,
        createdAt: new Date().toISOString(),
      };
      if (draft.noteId !== null) notePayload.noteId = draft.noteId;
      const envelope = await encryptNoteEnvelope(state.publicKeyDoc, notePayload);
      const b64Payload = encodeEnvelopeBase64(envelope);

      const url = `https://api.github.com/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`;
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
        // return_run_details를 주면 204 대신 200과 만든 실행의 번호가 온다. 오지 않으면 결과를 보지 않고 보낸 것까지만 알린다.
        body: JSON.stringify({ ref, inputs: { payload: b64Payload }, return_run_details: true }),
      });

      if (response.status === 204 || response.status === 200) {
        const run = response.status === 200 ? runOf(await response.json().catch(() => null)) : null;
        const actionsUrl = run?.url || `https://github.com/${repo}/actions/workflows/${encodeURIComponent(workflow)}`;
        if (lockCount !== state.lockCount) {
          setFeedback('요청을 보냈습니다. 그 사이에 잠겨서 결과는 확인하지 않습니다.', 'ok', { label: '실행 상태 보기 →', href: actionsUrl, blank: true });
          return;
        }
        if (draft.noteId === null && noteKey(currentDraft()) === noteKey(draft)) writeStore(activeTitleKey(), draft.title);
        const entry = accepted(draft, { id: run?.id ?? null, url: actionsUrl });
        if (run) watchRun(entry, `https://api.github.com/repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`, token);
        showResult(entry);
      } else if (response.status === 401) {
        setFeedback('토큰을 쓸 수 없습니다 (HTTP 401). 만료됐거나 잘못된 토큰입니다. 새 토큰으로 바꿔 주세요.', 'error');
      } else if (response.status === 403) {
        setFeedback('토큰 권한이 모자랍니다 (HTTP 403). Actions: Read and write 권한을 확인해 주세요.', 'error');
      } else if (response.status === 404) {
        setFeedback(`저장소나 워크플로를 찾을 수 없습니다 (HTTP 404). 토큰에 ${repo} 권한이 있는지, 워크플로 파일명이 ${workflow}인지 확인해 주세요.`, 'error');
      } else {
        setFeedback(`전송 실패 (HTTP ${response.status}). 잠시 후 다시 시도해 주세요.`, 'error');
      }
    } catch (error) {
      setFeedback(`전송하지 못했습니다 (${error?.message || '네트워크 오류'}).`, 'error');
    } finally {
      state.sending = false;
      renderSendButton();
    }
  }

  // GitHub이 요청을 받았다. 보낸 내용을 기억해 같은 메모를 또 보내지 못하게 하고, 화면의 기록에도 바로 더한다.
  function accepted(draft, run) {
    const entry = { key: noteKey(draft), draft, status: 'sent', run, savedAt: null, collectFailed: false, stop: null };
    state.sent = [...state.sent.filter((other) => other.key !== entry.key), entry];
    state.sending = false;
    if (draft.noteId !== null && draft.noteId === state.editingNoteId) setEditing(null);
    refreshSent();
    return entry;
  }

  // 보낸 메모가 어떻게 됐는지 알린다. 앞서 실패한 다른 메모가 있으면 잊히지 않게 덧붙인다.
  function showResult(entry) {
    const when = `${fmtKoreanDate(entry.draft.date)} 메모`;
    const isEdit = entry.draft.noteId !== null;
    const [tone, text] = {
      sent: ['ok', entry.stop
        ? `${when}의 ${isEdit ? '수정' : '저장'} 요청을 보냈습니다. 결과를 확인하는 중입니다.`
        : `${isEdit ? '수정' : '저장'} 요청을 보냈습니다. 약 1분 뒤 Garmin과 대시보드에 반영됩니다.`],
      saved: ['ok', `${when}가 Garmin에 저장됐습니다. ${entry.collectFailed
        ? '이번 기록 수집은 실패해서 대시보드에는 다음 수집 뒤에 나옵니다.' : '대시보드에는 조금 뒤에 나옵니다.'}`],
      failed: ['error', `${when}를 저장하지 못했습니다.`],
      unknown: ['', `${when}가 저장됐는지 아직 확인하지 못했습니다. 실행 상태를 보고, 실패했으면 다시 보내 주세요.`],
    }[entry.status];
    const failedBefore = state.sent.filter((other) => other !== entry && other.status === 'failed')
      .map((other) => ` ${fmtKoreanDate(other.draft.date)} 메모는 저장하지 못했습니다.`).join('');
    const canResend = entry.status === 'failed' || entry.status === 'unknown';
    setFeedback(
      text + failedBefore,
      failedBefore ? 'error' : tone,
      { label: '실행 상태 보기 →', href: entry.run.url, blank: true },
      // 같은 메모가 이미 있으면 서버가 새로 만들지 않으므로 다시 보내도 겹치지 않는다.
      canResend ? { label: '다시 보내기', run: () => sendDraft(entry.draft) } : null,
    );
  }

  // 실행의 메모 단계가 끝날 때까지 정해진 횟수만 본다. entry.stop()은 보기를 멈춘다(잠금, 페이지를 떠남).
  function watchRun(entry, url, token) {
    const abort = new AbortController();
    let timer = 0;
    let tries = 0;
    entry.stop = () => {
      entry.stop = null;
      clearTimeout(timer);
      abort.abort();
    };
    const finish = (result) => {
      entry.stop();
      entry.status = result.state;
      entry.savedAt = result.savedAt ?? null;
      entry.collectFailed = Boolean(result.collectFailed);
      refreshSent();
      showResult(entry);
      if (entry.status !== 'failed' && checkDay({ keepFeedback: true })) return; // 날이 바뀌었으면 기록도 새로 받는다
      if (entry.status === 'saved' && window.Vault?.isUnlocked('me')) loadPrivateContext();
    };
    const look = async () => {
      tries += 1;
      let result = { state: 'pending' };
      try {
        const response = await fetch(url, {
          cache: 'no-store', // 이 응답은 1분 동안 캐시된다
          signal: abort.signal,
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
        });
        if (response.ok) result = noteRunResult((await response.json()).jobs);
      } catch {
        // 잠깐 끊긴 것일 수 있다. 남은 횟수 안에서 다시 본다.
      }
      if (!entry.stop) return;
      if (result.state !== 'pending') finish(result);
      else if (tries >= WATCH_TRIES) finish({ state: 'unknown' });
      else timer = setTimeout(look, WATCH_EVERY_MS);
    };
    timer = setTimeout(look, WATCH_FIRST_MS);
  }

  // 페이지를 떠나면 보기를 멈춘다. 뒤로 가기로 되살아나면 확인하지 못한 것으로 보인다.
  function stopWatching() {
    for (const entry of state.sent.filter((item) => item.stop)) {
      entry.stop();
      entry.status = 'unknown';
      refreshSent();
      showResult(entry);
    }
  }

  function init() {
    if (!$('doseForm')) return;
    fillStartValues();

    $('setupRepo').value = readStore(STORAGE_KEYS.repo, DEFAULT_REPO);
    $('setupWorkflow').value = readStore(STORAGE_KEYS.workflow, DEFAULT_WORKFLOW);
    $('setupRef').value = readStore(STORAGE_KEYS.ref, DEFAULT_REF);
    $('setupToken').value = readStore(STORAGE_KEYS.token, '');
    $('setupPublicKey').value = readStore(STORAGE_KEYS.publicKey, '');

    renderStepChips();
    renderPenChips();
    renderSiteChips();
    applyTabDefaultTitle();
    syncPreview();
    loadPublicKey();

    document.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    $('dateTodayBtn').addEventListener('click', () => pickDate(todayKst()));
    $('dateYesterdayBtn').addEventListener('click', () => pickDate(shiftIsoDate(todayKst(), -1)));

    const watchIds = [
      'noteDate', 'noteTitle', 'doseMg', 'doseClicks', 'doseSiteCustom', 'doseNewPen', 'doseMemo',
      ...INBODY_INPUTS,
      'settingsSteps', 'settingsPen', 'settingsPenFormat',
    ];
    for (const id of watchIds) {
      const node = $(id);
      if (!node) continue;
      node.addEventListener('input', () => {
        if (id === 'noteDate') state.dateTouched = node.value !== todayKst();
        if (id === 'doseMg') renderStepChips();
        if (id === 'doseSiteCustom') renderSiteChips();
        if (id === 'noteTitle' && !state.editingNoteId) writeStore(activeTitleKey(), node.value.trim());
        syncPreview();
      });
      node.addEventListener('change', syncPreview);
    }

    $('previewContent').addEventListener('input', () => {
      state.manualContent = true;
      syncPreview();
    });
    $('resetPreviewBtn').addEventListener('click', () => {
      state.manualContent = false;
      syncPreview();
    });
    $('cancelEditBtn').addEventListener('click', () => setEditing(null));

    $('copyBtn').addEventListener('click', () => copyText($('previewContent').value.trim(), '메모 내용을'));
    $('copyTitleBtn').addEventListener('click', () => copyText($('noteTitle').value.trim(), '메모 제목을'));
    $('sendBtn').addEventListener('click', sendToGarmin);

    $('saveSetupBtn').addEventListener('click', () => {
      writeStore(STORAGE_KEYS.repo, $('setupRepo').value.trim() || DEFAULT_REPO);
      writeStore(STORAGE_KEYS.workflow, $('setupWorkflow').value.trim() || DEFAULT_WORKFLOW);
      writeStore(STORAGE_KEYS.ref, $('setupRef').value.trim() || DEFAULT_REF);
      writeStore(STORAGE_KEYS.token, $('setupToken').value.trim());
      const pkText = $('setupPublicKey').value.trim();
      if (pkText) {
        try {
          state.publicKeyDoc = parsePublicKeyDoc(pkText);
          state.publicKeySource = 'local';
          writeStore(STORAGE_KEYS.publicKey, JSON.stringify(state.publicKeyDoc));
        } catch (error) {
          setFeedback(error.message || '공개키 형식이 올바르지 않습니다.', 'error');
          return;
        }
      } else {
        writeStore(STORAGE_KEYS.publicKey, '');
        if (state.publicKeySource === 'local') {
          state.publicKeyDoc = null;
          state.publicKeySource = 'none';
        }
      }
      renderSetupStatus();
      setFeedback('연동 설정을 이 브라우저에 저장했습니다.', 'ok');
    });

    $('clearTokenBtn').addEventListener('click', () => {
      writeStore(STORAGE_KEYS.token, '');
      $('setupToken').value = '';
      renderSetupStatus();
      setFeedback('저장된 GitHub 토큰을 삭제했습니다.', 'ok');
    });

    $('vaultLockBtn').addEventListener('click', () => {
      window.Vault?.lock();
      clearUnlockedState();
      mountVaultGate();
    });

    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkDay(); });
    window.addEventListener('pagehide', stopWatching);
    window.addEventListener('pageshow', (event) => { if (event.persisted) checkDay(); });

    window.addEventListener('vault:change', (event) => {
      if (event.detail?.type === 'lock') {
        clearUnlockedState();
        mountVaultGate();
      } else if (window.Vault?.isUnlocked('me')) {
        loadPrivateContext();
      }
    });

    if (window.Vault) {
      window.Vault.ready().catch(() => {}).then(() => {
        if (window.Vault.isUnlocked('me')) loadPrivateContext();
        else mountVaultGate();
      });
    }
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  }

  return exported;
});
