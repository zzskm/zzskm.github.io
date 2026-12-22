'use strict';

(() => {
  const M = window.PersonalDashboard;
  const $ = id => document.getElementById(id);
  const pad = n => String(n).padStart(2, '0');
  const time = t => `${pad(t.h)}:${pad(t.m)}`;
  const duration = mins => `${mins < 0 ? '−' : ''}${Math.floor(Math.abs(mins) / 60)}시간 ${pad(Math.abs(mins) % 60)}분`;
  const set = (id, text) => { if ($(id).textContent !== String(text)) $(id).textContent = text; };
  function read(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } }
  function save(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
  }
  let state = M.normalize(read('wht.state.v2'));
  let summary = null, config = null, range = 30, showPrediction = true, weightLoading = null, weightTicket = 0, lastWeightAttempt = 0;
  let weightEncrypted = false, weightGateMounted = false;
  let previousWork = null;
  // Dashboard and embedded bus widget use the same light-only color scheme.

  // Bus notification state is initialized independently from the bus widget.
  const R = window.AlertRuntime;
  R.init(document);
  window.ClockView.mount($('clock-view'));
  function readinessIssues() {
    const r = R.readiness(), issues = [];
    if (R.state.permissionError) issues.push('OS 알림 권한 요청 실패');
    else if (r.permission === 'default') issues.push('OS 알림 허용 필요');
    else if (r.permission === 'denied') issues.push('OS 알림 차단 · 화면 알림만');
    else if (r.permission === 'unsupported') issues.push('OS 알림 미지원 · 화면 알림만');
    if (R.state.audioError) issues.push('소리 활성화 실패');
    else if (r.sound === 'locked') issues.push('소리 켜기 필요');
    else if (r.sound === 'unsupported') issues.push('소리 미지원');
    return {r, issues};
  }
  function renderReadiness() {
    const {issues} = readinessIssues();
    set('alert-ready', issues.length ? issues.join(' · ') : '알림 준비됨');
    $('alert-ready').classList.toggle('is-ready', !issues.length);
  }
  $('alert-ready').addEventListener('click', () => {
    const {r} = readinessIssues();
    if (r.sound === 'locked' || R.state.audioError) R.ensureAudio();
    if (r.permission === 'default') R.requestPermission();
    const note = r.permission === 'denied' ? '알림이 차단되어 있습니다. 브라우저 주소창의 사이트 설정에서 알림을 허용해 주세요.'
      : r.permission === 'unsupported' ? '이 브라우저는 OS 알림을 지원하지 않아 화면 배너와 소리로만 알립니다.' : '';
    set('alert-ready-note', note); $('alert-ready-note').hidden = !note;
    setTimeout(renderReadiness, 200);
  });
  R.subscribe(renderReadiness); renderReadiness();

  function syncInputs() {
    $('work-start').value = time(state.start);
    $('work-end').value = time(state.end);
    $('work-base').value = state.baseH * 60 + state.baseM;
    $('work-rest').value = state.breakH * 60 + state.breakM;
    const enabled = state.notifyEnabled;
    set('work-notify', `퇴근 알림 ${enabled ? '켜짐' : '꺼짐'}`);
    $('work-notify').setAttribute('aria-pressed', String(enabled));
  }
  function commit(message = '설정을 저장했습니다.') {
    const saved = save('wht.state.v2', state);
    set('work-message', saved ? message : '브라우저 저장소를 사용할 수 없어 이 탭에서만 적용됩니다.');
    previousWork = null;
    syncInputs(); tick();
  }
  for (const [id, key] of [['work-start','start'],['work-end','end']]) {
    $(id).addEventListener('change', () => {
      if (!$(id).reportValidity()) return;
      const [h,m] = $(id).value.split(':').map(Number);
      state[key] = {h,m}; commit();
    });
  }
  for (const key of ['start','end']) {
    document.querySelectorAll(`[data-${key}-nudge]`).forEach(button => button.addEventListener('click', () => {
      const delta = Number(button.getAttribute(`data-${key}-nudge`));
      state[key] = M.nudgeTime(state[key], delta);
      commit(`${key === 'start' ? '출근' : '퇴근'} ${time(state[key])} · ${Math.abs(delta)}분 ${delta < 0 ? '앞당겼습니다' : '늦췄습니다'}.`);
    }));
  }
  for (const [id, prefix] of [['work-base','base'],['work-rest','break']]) {
    $(id).addEventListener('change', () => {
      if (!$(id).reportValidity()) return;
      const n = Number($(id).value);
      state[`${prefix}H`] = Math.floor(n / 60);
      state[`${prefix}M`] = n % 60;
      commit();
    });
  }
  $('start-now').addEventListener('click', () => {
    const now = new Date();
    state.start = {h:now.getHours(),m:now.getMinutes()}; commit();
  });
  $('work-notify').addEventListener('click', async () => {
    if (state.notifyEnabled) { state.notifyEnabled = false; commit(); return; }
    if (!('Notification' in window)) { set('work-message', '이 브라우저에서는 OS 알림을 지원하지 않습니다.'); return; }
    try {
      const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
      if (permission !== 'granted') { set('work-message', '브라우저의 사이트 설정에서 알림을 허용해 주세요.'); return; }
      state.notifyEnabled = true; commit();
    } catch { set('work-message', '알림 권한을 확인할 수 없습니다.'); }
  });
  function notifyWork(view) {
    const prev = previousWork;
    previousWork = view;
    if (!prev || prev.end.getTime() !== view.end.getTime() || !state.notifyEnabled) return;
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const threshold = [0,60,300].find(n => prev.remain > n && view.remain <= n);
    if (threshold === undefined) return;
    const title = threshold === 0 ? '퇴근 시각입니다' : `${threshold / 60}분 뒤 퇴근`;
    try { new Notification(title, {body:'오늘 하루 수고하셨습니다.',tag:'wht'}); } catch { /* OS notification unavailable */ }
  }
  function tick() {
    const now = new Date(), view = M.work(state, now);
    notifyWork(view);
    if (document.hidden) return;
    set('clock', `${pad(now.getHours())}:${pad(now.getMinutes())}`);
    $('clock').dateTime = now.toISOString();
    set('today', new Intl.DateTimeFormat('ko-KR', {year:'numeric',month:'long',day:'numeric',weekday:'long'}).format(now));
    set('work-state', {waiting:'출근 전',working:'근무 중',done:'오늘 근무 완료'}[view.phase]);
    $('work-panel').dataset.phase = view.phase;
    set('remain-label', view.phase === 'waiting' ? '오늘 예정된 근무 시간 · 휴게 포함' : view.phase === 'done' ? '오늘도 수고하셨습니다' : '퇴근까지 남은 시간');
    set('remain', `${pad(Math.floor(view.remain / 3600))}:${pad(Math.floor(view.remain % 3600 / 60))}`);
    set('remain-seconds', pad(view.remain % 60));
    set('work-elapsed', `${duration(Math.floor(view.elapsed / 60))} 경과`);
    set('work-percent', `${view.percent.toFixed(1)}%`);
    $('work-fill').style.width = `${view.percent}%`;
    $('work-progress').setAttribute('aria-valuenow', String(Math.round(view.percent)));
    set('work-total', duration(view.workM));
    set('work-extra', `${view.extraM >= 0 ? '+' : ''}${duration(view.extraM)}`);
    set('work-break', duration(view.breakM));
    if (view.workM < 0) set('work-message', '휴게시간이 전체 근무시간보다 깁니다. 설정을 확인해 주세요.');
    document.title = view.phase === 'working' ? `${$('remain').textContent} · 오늘의 대시보드` : '오늘의 대시보드';
  }
  syncInputs(); tick();
  setInterval(tick, 1000);

  const fmt = (value, digits = 1) => Number.isFinite(value) ? value.toLocaleString('ko-KR', {minimumFractionDigits:digits,maximumFractionDigits:digits}) : '—';
  // 부호를 붙인 값. 반올림하면 0이 되는 값에는 부호를 붙이지 않는다("−0.0 kg"이 나왔다).
  const signed = (value, digits = 1, plus = '+', minus = '−') => {
    const text = fmt(Math.abs(value), digits);
    return `${Number(text) === 0 ? '' : value > 0 ? plus : minus}${text}`;
  };
  // 요약이 주는 예측 보류 사유는 내부 코드(insufficient_data)다. 화면에는 문장으로 적는다.
  const DISABLED_REASONS = {insufficient_data:'예상에 필요한 기록이 부족합니다.'};
  const disabledReason = code => (typeof code === 'string' && code && !/^[a-z0-9_]+$/.test(code)) ? code : (DISABLED_REASONS[code] || '예상에 필요한 기록이 부족합니다.');
  const SYNC_LATE_HOURS = 24; // 체중 페이지와 같은 기준이다
  // 30·60일 보기의 제목. 고른 기간의 첫 측정과 마지막 측정을 비교한다.
  function renderRangeSummary() {
    const p = M.points(summary, range);
    set('weight-change', p.length > 1 ? `${signed(p.at(-1).valueKg - p[0].valueKg)} kg` : '—');
    set('weight-period', p.length > 1 ? `${p[0].date.slice(5).replace('-','.')} → ${p.at(-1).date.slice(5).replace('-','.')}` : `최근 ${range}일 변화`);
  }
  function renderChart() {
    renderRangeSummary();
    const {actual:points,trend,prediction,band} = M.weightChart(summary, range, showPrediction), host = $('weight-chart');
    document.querySelectorAll('[data-days]').forEach(b => b.setAttribute('aria-pressed', String(weightView === 'range' && Number(b.dataset.days) === range)));
    $('weight-prediction-toggle').setAttribute('aria-pressed', String(showPrediction));
    set('weight-prediction-toggle', `예상 ${showPrediction ? '켜짐' : '꺼짐'}`);
    document.querySelector('.legend-trend').hidden = !trend.length;
    document.querySelector('.legend-prediction').hidden = !prediction.length;
    document.querySelector('.legend-band').hidden = !band.length;
    // 글자가 찌그러지지 않게 실제 크기로 그린다. 숨어 있으면 폭이 0이라 그리지 않고, 다시 보일 때 ResizeObserver가 그린다.
    const width = host.clientWidth, height = host.clientHeight;
    if (!width || !height) return;
    if (!points.length) {
      host.textContent = '이 기간에 측정 기록이 없습니다.';
      host.setAttribute('aria-label', '선택 기간에 체중 측정 기록 없음');
      set('chart-start','—'); set('chart-end','—'); set('chart-caption','측정 기록 없음'); return;
    }
    const all = [...points,...trend,...prediction];
    const values = [...all.map(p => p.valueKg),...band.flatMap(p => [p.lower,p.upper])];
    const low = Math.min(...values) - .3, high = Math.max(...values) + .3;
    const dates = all.map(p => p.date).sort();
    const first = Date.parse(dates[0]), last = Date.parse(dates.at(-1));
    const x = p => 8 + (Date.parse(p.date) - first) / (last - first || 1) * (width - 54);
    const y = value => height - 20 - (value - low) / (high - low) * (height - 40);
    const xy = list => list.map(p => `${x(p).toFixed(2)},${y(p.valueKg).toFixed(2)}`).join(' ');
    const chartDate = value => value.slice(5).replace('-', '.');
    const label = `${points[0].date}부터 ${points.at(-1).date}까지 측정 ${points.length}건.${trend.length ? ' 추세선 포함.' : ''}${prediction.length ? ` ${prediction.at(-1).date} 예상 ${fmt(prediction.at(-1).valueKg)}kg.${band.length ? ' 예상 범위(80%) 포함.' : ''}` : ''}`;
    const line = (list, cls) => list.length ? `<polyline class="${cls}" points="${xy(list)}"/>${list.length === 1 ? `<circle class="${cls}" cx="${x(list[0])}" cy="${y(list[0].valueKg)}" r="3"/>` : ''}` : '';
    const bandPoints = [...band.map(p => `${x(p)},${y(p.upper)}`),...band.slice().reverse().map(p => `${x(p)},${y(p.lower)}`)].join(' ');
    const ticks = [high,(high + low) / 2,low];
    // Every interpolated value is a finite number or an ISO date from validated points.
    host.innerHTML = `<svg viewBox="0 0 ${width} ${height}" aria-hidden="true">
      ${ticks.map(v => `<path class="chart-grid" d="M0 ${y(v)}H${width - 38}"/><text class="chart-axis" x="${width}" y="${y(v)+4}" text-anchor="end">${v.toFixed(1)}</text>`).join('')}
      ${band.length > 1 ? `<polygon class="chart-band" points="${bandPoints}"/>` : ''}
      <polygon class="chart-area" points="${x(points[0])},${height - 12} ${xy(points)} ${x(points.at(-1))},${height - 12}"/>
      ${line(points,'chart-line')}${line(trend,'chart-trend')}${line(prediction,'chart-prediction')}
      ${points.map(p => `<circle class="chart-dot" cx="${x(p)}" cy="${y(p.valueKg)}" r="2.5"/>`).join('')}
      ${prediction.length ? `<path class="chart-boundary" d="M${x(prediction[0])} 12V${height - 12}"/>` : ''}
      </svg>`;
    host.setAttribute('aria-label', label);
    set('chart-start', chartDate(dates[0])); set('chart-end', chartDate(dates.at(-1)));
    set('chart-caption', prediction.length ? `과거 ${range}일 · 앞으로 2주 예상` : `최근 ${range}일 기록`);
  }
  function renderPrediction() {
    const diag = summary.modelDiagnostics || {}, forecast = summary.predictions || {};
    const enabled = diag.trend?.predictionEnabled !== false;
    const loss = summary.rolling?.lossRateDetail?.blended;
    set('weight-trend', Number.isFinite(loss) ? `${signed(loss, 2, '−', '+')} kg/주` : '기록 부족');
    set('weight-month', enabled && Number.isFinite(forecast.oneMonthWeightKg) ? `${fmt(forecast.oneMonthWeightKg)} kg` : '예상 보류');
    set('weight-quarter', enabled && Number.isFinite(forecast.threeMonthWeightKg) ? `${fmt(forecast.threeMonthWeightKg)} kg` : '예상 보류');
    const available = enabled && (M.weightChart(summary).prediction.length > 0 || Number.isFinite(forecast.oneMonthWeightKg) || Number.isFinite(forecast.threeMonthWeightKg));
    const confidence = diag.confidence || {};
    const confidenceLabel = {low:'낮음',medium:'보통',high:'높음'}[confidence.level] || '미확인';
    const reasons = Array.isArray(confidence.reasons) ? confidence.reasons.filter(r => typeof r === 'string').join(' · ') : '';
    // 신뢰도 등급은 최근 측정과 2주 예측 오차로 매긴다. 3개월 값이 "변화 없음" 가정보다 나은지는 요약의 longRange가 따로 알려 준다.
    // 등급이 높아도 3개월 값이 장기 추정이면 그렇게 적고 주의 색을 유지한다(garmin-weight 재검토 MD5).
    const longRange = {worse_than_flat:"3개월 뒤 예상은 참고로만 보세요(84일 비교에서 '변화 없음' 가정보다 오차가 큼).", unverified:'3개월 뒤 예상은 참고로만 보세요(84일 비교 기록 부족).'}[diag.longRange?.status] || '';
    set('weight-prediction-note', available ? `최근 속도가 이어질 때의 참고용 예상입니다. 2주 예상 신뢰도 ${confidenceLabel}${reasons ? `(${reasons})` : ''}.${longRange ? ` ${longRange}` : ''} 마지막으로 정리한 기록으로 계산했습니다.` : `예상 보류 · ${disabledReason(diag.trend?.disabledReason)}`);
    const caution = !available || confidence.level !== 'high' || Boolean(longRange);
    $('weight-prediction-note').classList.toggle('is-caution', caution);
    // 긴 설명은 30·60일 보기에만 있다. 예상 체중을 어디까지 믿을지는 보기와 상관없이 짧게 적는다.
    const caveat = $('weight-forecast-caveat');
    if (caveat) {
      caveat.textContent = available ? `2주 예상 신뢰도 ${confidenceLabel}${longRange ? ' · 3개월 뒤는 참고용' : ''}` : `예상 보류 · ${disabledReason(diag.trend?.disabledReason)}`;
      caveat.classList.toggle('is-caution', caution);
      caveat.hidden = false;
    }
    const activity = summary.rolling?.exerciseTrend;
    set('weight-activity-trend', Number.isFinite(activity?.deltaPct) ? `운동 칼로리 ${signed(activity.deltaPct * 100)}% · 최근 7일 평균 / 이전 21일 평균` : '운동량을 비교할 기록이 아직 없습니다.');
  }
  function renderWeight() {
    const c = summary.current || {}, r = summary.rolling || {};
    const goal = M.weightGoal(summary, config);
    set('weight', fmt(c.weightKg));
    const subParts = [];
    if (Number.isFinite(c.weightEwmaKg)) subParts.push(`추세 ${fmt(c.weightEwmaKg)} kg`);
    if (Number.isFinite(goal.bmi)) subParts.push(`BMI ${fmt(goal.bmi)}${goal.bmiLabel ? ` (${goal.bmiLabel})` : ''}`);
    const subEl = $('weight-sub');
    if (subEl) {
      // 화면에는 두 줄로 보인다. 구분점은 숨기지만 글자로는 남는다.
      subEl.replaceChildren(...subParts.flatMap((text, i) => {
        const part = document.createElement('span');
        part.textContent = text;
        if (!i) return [part];
        const separator = document.createElement('span');
        separator.className = 'weight-sub-separator';
        separator.textContent = ' · ';
        return [separator, part];
      }));
      subEl.hidden = !subParts.length;
    }
    const age = c.weightDate ? Math.floor((Date.parse(new Date().toLocaleDateString('sv-SE', {timeZone:'Asia/Seoul'})) - Date.parse(c.weightDate)) / 86400000) : null;
    set('weight-measured', c.weightDate ? `${Number(c.weightDate.slice(5,7))}월 ${Number(c.weightDate.slice(8,10))}일${age > 1 ? ` · ${age}일 전` : ''}` : '측정 기록 없음');
    $('weight-measured').classList.toggle('is-caution', Number.isFinite(age) && age >= 3);

    const progBox = $('weight-goal-progress');
    if (progBox) {
      const showProg = Number.isFinite(goal.startKg) && Number.isFinite(goal.targetKg) && Number.isFinite(goal.pct);
      progBox.hidden = !showProg;
      // 진행 막대에 목표가 나오므로 아래 칸은 막대가 없을 때만 보인다.
      const goalCell = $('weight-goal-cell'), stats = $('weight-stats');
      if (goalCell) goalCell.hidden = showProg;
      if (stats) stats.dataset.columns = showProg ? '3' : '4';
      if (showProg) {
        set('weight-goal-start', `시작 ${fmt(goal.startKg)} kg`);
        set('weight-goal-end', `목표 ${fmt(goal.targetKg)} kg`);
        const doneText = Number.isFinite(goal.doneKg) ? `누적 ${goal.doneKg >= 0 ? '−' : '+'}${fmt(Math.abs(goal.doneKg))} kg · ` : '';
        set('weight-goal-pct', `${doneText}${Math.round(goal.pct)}%`);
        $('weight-goal-fill').style.transform = `scaleX(${(goal.pct / 100).toFixed(4)})`;
        $('weight-goal-bar').setAttribute('aria-valuenow', String(Math.round(goal.pct)));
        const pin = $('weight-goal-pin'), wrap = $('weight-goal-wrap');
        pin.hidden = !goal.hasCheckpoint;
        wrap.dataset.hasPin = goal.hasCheckpoint ? 'true' : 'false';
        if (goal.hasCheckpoint) {
          pin.style.left = `${goal.checkpointPinPct.toFixed(2)}%`;
          pin.dataset.reached = goal.checkpointReached ? 'true' : 'false';
          set('weight-goal-pin-label', `중간 목표 ${fmt(goal.checkpointKg)} kg`);
        }
        const notes = [];
        if (goal.hasCheckpoint && !goal.checkpointReached && Number.isFinite(goal.checkpointRemainingKg)) {
          notes.push(`중간 목표까지 ${fmt(goal.checkpointRemainingKg)} kg`);
        } else if (goal.hasCheckpoint && goal.checkpointReached && Number.isFinite(goal.remainingKg) && goal.remainingKg > 0) {
          notes.push(`중간 목표 달성 · 목표까지 ${fmt(goal.remainingKg)} kg`);
        } else if (Number.isFinite(goal.remainingKg) && goal.remainingKg <= 0) {
          notes.push(Number.isFinite(goal.extendedTargetKg) ? `목표 달성 · 다음 목표 ${fmt(goal.extendedTargetKg)} kg 검토` : '목표 달성');
        }
        const next = goal.nextMilestone;
        if (next?.kind === 'goal') {
          if (!notes.length || (goal.hasCheckpoint && !goal.checkpointReached)) notes.push(`목표까지 ${fmt(next.remainKg)} kg`);
        } else if (next && next.kind !== 'checkpoint') {
          notes.push(`${next.label}(${fmt(next.weightKg)} kg)까지 ${fmt(next.remainKg)} kg`);
        }
        set('weight-goal-note', notes.join(' · '));
      }
    }

    set('weight-goal', Number.isFinite(goal.targetKg) ? `${fmt(goal.targetKg)} kg` : '—');
    const goalSub = goal.hasCheckpoint && !goal.checkpointReached && Number.isFinite(goal.checkpointRemainingKg)
      ? `중간 목표 ${fmt(goal.checkpointKg)} · −${fmt(goal.checkpointRemainingKg)}kg`
      : (Number.isFinite(goal.remainingKg) ? (goal.remainingKg <= 0 ? '목표 도달' : `남은 ${fmt(goal.remainingKg)} kg`) : '');
    set('weight-goal-sub', goalSub);
    set('weight-fat', `${fmt(c.bodyFatPercent)} %`);
    set('weight-comp-sub', Number.isFinite(c.muscleMassKg) ? `근육량(Garmin) ${fmt(c.muscleMassKg)} kg` : '');
    set('weight-steps', `${fmt(r.last7StepsAvg,0)} 보`);
    set('weight-exercise', `${fmt(r.last7ExerciseMinutes,0)} 분`);
    // 수집 시각은 Garmin에서 마지막으로 받아 온 시각(sync.lastSuccessAt)이다. 요약을 만든 시각(generatedAt)은
    // sync 블록이 없는 요약에서만 쓴다.
    const syncStamp = Date.parse(summary.sync?.lastSuccessAt);
    const stamp = Number.isFinite(syncStamp) ? syncStamp : Date.parse(summary.generatedAt);
    const lateHours = Number.isFinite(stamp) ? Math.floor((Date.now() - stamp) / 3600000) : 0;
    const generated = Number.isFinite(stamp) ? new Intl.DateTimeFormat('ko-KR', {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',timeZone:'Asia/Seoul'}).format(stamp) : '시각 미확인';
    const late = lateHours > SYNC_LATE_HOURS;
    set('weight-status', `${Number.isFinite(syncStamp) ? '동기화' : '기록 정리'} ${generated}${late ? ` · ${lateHours}시간째 동기화 안 됨` : ''}${config ? '' : ' · 목표 설정을 불러오지 못함'}`);
    $('weight-status').classList.toggle('is-caution', late);
    renderPrediction(); renderChart();
  }
  // ===== 용량별 보기 시작 =====
  // 'dose'면 용량별 보기, 'range'면 30·60일 보기. 보기를 바꾸는 일은 showWeightView만 한다.
  // 용량은 푼 메모에서만 나온다. 계산은 체중 페이지와 같은 garmin-weight/dose-trend.js가 하고, 여기서는 받고 그리기만 한다.
  const DOSE_URL = 'feeds/garmin-weight/data/private.enc.json', DOSE_NAME = 'garmin-weight/data/private.enc.json';
  const DOSE_WAIT_MS = 2000, DOSE_ROWS = 3, DOSE_HEIGHT = 200;
  let weightView = 'range', chosenView = null;
  let doseNotes = null, doseTrend = null, doseTicket = 0, doseCleared = 0, doseWaited = false, doseTimer = null, doseDrawnWidth = 0;
  // 배포 직후에는 캐시에 남은 옛 HTML과 섞일 수 있다. 그때는 이 버튼이 없고, 용량별 보기 없이 30·60일 보기만 쓴다.
  const doseButton = document.querySelector('[data-view="dose"]');
  // 보기를 바꾸고 요소의 숨김과 버튼의 aria-pressed를 맞춘다. byUser면 그 뒤로 저절로 바꾸지 않는다.
  function showWeightView(view, {byUser = false} = {}) {
    if (byUser) chosenView = view;
    if (!doseButton) return;
    const changed = weightView !== view, dose = view === 'dose';
    weightView = view;
    $('weight-dose-summary').hidden = $('weight-dose-view').hidden = !dose;
    $('weight-range-summary').hidden = $('weight-range-view').hidden = dose;
    doseButton.setAttribute('aria-pressed', String(dose));
    document.querySelectorAll('[data-days]').forEach(b => b.setAttribute('aria-pressed', String(!dose && Number(b.dataset.days) === range)));
    if (dose) drawDoseChart();
    else if (changed && summary) renderChart();
  }
  // 'wait'(자리만 두고 기다림), 'on'(용량별 버튼 있음), 'off'(없음)
  function setDoseState(name) {
    clearTimeout(doseTimer);
    $('weight-panel').dataset.dose = name;
  }
  // 요약을 그린 뒤 부른다. sealed는 이번 요약의 봉투다(잠긴 형식이 아니면 null). 메모를 받아 풀고 용량별 보기를 준비한다.
  async function loadDose(sealed) {
    if (!sealed || !doseButton) { clearDose(); return; }
    const ticket = ++doseTicket;
    if (doseNotes) renderDose(); // 메모를 새로 받는 동안에도 새 요약과 숫자를 맞춘다
    else if (!doseWaited) {
      doseWaited = true;
      setDoseState('wait');
      doseTimer = setTimeout(() => setDoseState('off'), DOSE_WAIT_MS);
    }
    let notes = null, keyGone = false;
    try {
      const raw = await get(DOSE_URL);
      // 요약과 다른 키로 잠긴 메모는 풀어 보지 않는다. 풀려고 하면 금고가 가진 키를 버려 카드 전체가 잠긴다.
      if (!isVaultEnvelope(raw) || raw.kid !== sealed.kid || raw.scope !== sealed.scope) throw new Error('format');
      const payload = await window.Vault.decryptEnvelope(raw, DOSE_NAME);
      if (!payload || !Array.isArray(payload.notes)) throw new Error('format');
      notes = payload.notes.filter(n => n && typeof n.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(n.date));
    } catch (error) {
      keyGone = error?.name === 'VaultError' && ['locked','stale','expired'].includes(error.code);
    }
    if (ticket < doseCleared) return; // 받는 사이에 잠갔다
    if (ticket !== doseTicket && (!notes || doseNotes)) return; // 새 요청에 밀렸다. 아직 메모가 없을 때만 쓴다
    // 키가 없어졌으면 열어 둔 메모도 버린다. 그 밖의 실패에서는 지금 메모를 유지한다.
    if (notes || keyGone) doseNotes = notes;
    renderDose();
  }
  function renderDose() {
    try {
      const today = new Date().toLocaleDateString('sv-SE', {timeZone:'Asia/Seoul'});
      doseTrend = doseNotes && window.GWDoseTrend.build({notes:doseNotes,daily:summary.series?.daily || [],today}) || null;
      if (doseTrend) {
        fillDose();
        showWeightView(chosenView === 'range' ? 'range' : 'dose');
      }
    } catch { doseTrend = null; }
    if (!doseTrend) { wipeDose(); showWeightView('range'); }
    doseButton.hidden = !doseTrend;
    setDoseState(doseTrend ? 'on' : 'off');
  }
  // 잠갔을 때 부른다. 용량과 거기서 나온 글자를 DOM과 변수에서 모두 지운다.
  function clearDose() {
    doseCleared = ++doseTicket;
    doseNotes = doseTrend = chosenView = null;
    doseWaited = false;
    setDoseState('off');
    if (!doseButton) return;
    wipeDose();
    doseButton.hidden = true;
    showWeightView('range');
  }
  function wipeDose() {
    for (const id of ['weight-dose-now','weight-dose-total','weight-dose-change','weight-dose-more']) set(id, '');
    $('weight-dose-change').hidden = $('weight-dose-more').hidden = true;
    $('weight-dose-list').replaceChildren();
    $('weight-dose-chart').replaceChildren();
    $('weight-dose-chart').removeAttribute('aria-label');
    doseDrawnWidth = 0;
  }
  // 메모에서 온 글자는 textContent로만 넣는다.
  function element(tag, className, text = '') {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
  }
  function fillDose() {
    const head = window.GWDoseTrend.headline(doseTrend);
    set('weight-dose-now', head.now); set('weight-dose-total', head.total); set('weight-dose-change', head.change);
    $('weight-dose-change').hidden = !head.change;
    $('weight-dose-chart').setAttribute('aria-label', head.aria);
    const shown = doseTrend.periods.slice(-DOSE_ROWS), rest = doseTrend.periods.length - shown.length;
    $('weight-dose-list').replaceChildren(...shown.map(period => {
      const text = window.GWDoseTrend.periodText(period);
      const row = element('li', `dose-row${period.current ? ' is-current' : ''}`);
      const swatch = element('span', `dose-swatch${period.current ? ' is-current' : period.shade ? ' is-shade' : ''}`);
      swatch.setAttribute('aria-hidden', 'true');
      const change = element('span', 'dose-change');
      if (text.perWeek) change.append(element('small', 'dose-week', text.perWeek), ' ');
      if (text.change) change.append(element('strong', 'dose-diff', text.change));
      row.append(swatch, element('strong', 'dose-mg', text.name), ' ', element('span', 'dose-span', text.span), ' ', change);
      return row;
    }));
    set('weight-dose-more', rest > 0 ? `앞의 ${rest}개 구간은 전체 분석에서` : '');
    $('weight-dose-more').hidden = rest <= 0;
  }
  function svgNode(tag, attrs, text) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, typeof value === 'number' ? Number(value.toFixed(2)) : value);
    if (text !== undefined) node.textContent = text;
    return node;
  }
  // 실제 폭 그대로 그린다(viewBox = 폭). 자리가 숨어 폭이 없으면 보일 때 다시 그린다.
  function drawDoseChart() {
    const host = $('weight-dose-chart'), width = host.clientWidth;
    if (!doseTrend || !width) return;
    const D = window.GWDoseTrend, {axis,line,dots,last} = doseTrend;
    const family = getComputedStyle(host).fontFamily, context = document.createElement('canvas').getContext('2d');
    const measure = (text, weight, size) => { context.font = `${weight} ${size}px ${family}`; return context.measureText(text).width; };
    const clamp = (value, low, high) => Math.max(low, Math.min(value, high));
    const day = iso => Date.parse(iso) / 86400000;
    // 올해가 아니면 연도를 붙인다.
    const shortDay = iso => { const [,m,d] = iso.split('-').map(Number); return `${iso.slice(0,4) === axis.toDate.slice(0,4) ? '' : `${iso.slice(0,4)}년 `}${m}월 ${d}일`; };

    // 위 26px은 용량 글자, 아래 24px은 가로축 글자, 오른쪽은 세로축 숫자 자리다.
    const top = 26, bottom = DOSE_HEIGHT - 24, left = 4;
    const scale = D.yScale(axis.minKg, axis.maxKg, bottom - top);
    const ticks = scale.ticks.map(value => ({value,text:scale.step < 1 ? value.toFixed(1) : String(value)}));
    const right = width - Math.max(...ticks.map(t => measure(t.text, 500, 11))) - 15;
    const y = kg => top + (scale.max - kg) / (scale.max - scale.min) * (bottom - top);
    // 첫날 하나뿐이면 폭이 0이다. 앞뒤로 반나절을 더해 가운데에 찍는다.
    const single = axis.toDate <= axis.fromDate;
    const from = day(axis.fromDate) - (single ? .5 : 0), to = day(axis.toDate) + (single ? .5 : 0);
    const x = value => left + (value - from) / (to - from) * (right - left);

    const svg = svgNode('svg', {viewBox:`0 0 ${width} ${DOSE_HEIGHT}`,width,height:DOSE_HEIGHT,'aria-hidden':'true',focusable:'false'});
    const add = (tag, attrs, text) => svg.append(svgNode(tag, attrs, text));
    const label = (className, at, baseline, text) => add('text', {class:className,x:at,y:baseline,'text-anchor':'middle'}, text);

    const bands = [doseTrend.before, ...doseTrend.periods].filter(Boolean).map(period => {
      const start = single ? left : x(day(period.fromDate)), end = single ? right : x(day(period.toDate));
      const w = Math.max(end - start, period.current ? 4 : 0); // 오늘 바꾼 용량도 띠가 보이게 한다
      return {x:Math.min(start, right - w),w,text:D.periodText(period).name,current:period.current,shade:period.shade};
    });
    bands.forEach((band, i) => {
      add('rect', {class:`dose-band${band.current ? ' is-current' : band.shade ? ' is-shade' : ''}`,x:band.x,y:4,width:band.w,height:bottom - 4});
      if (i) add('path', {class:'dose-edge',d:`M${band.x.toFixed(2)} 4V${bottom}`});
    });
    for (const tick of ticks) {
      add('path', {class:'dose-grid',d:`M${left} ${y(tick.value).toFixed(2)}H${right.toFixed(2)}`});
      add('text', {class:'dose-axis',x:width - 1,y:y(tick.value) + 4,'text-anchor':'end'}, tick.text);
    }
    const bandWidth = (text, current) => current ? measure(text, 700, 12) : measure(text, 600, 11);
    for (const {index,x:at} of D.bandLabels(bands, bandWidth, right)) {
      label(`dose-name${bands[index].current ? ' is-current' : ''}`, at, 18, bands[index].text);
    }

    const many = dots.length > 150;
    for (const p of dots) add('circle', {class:`dose-other${many ? ' is-many' : ''}`,cx:x(day(p.date)),cy:y(p.kg),r:many ? 1.2 : 2});
    const spots = line.map(p => ({x:x(day(p.date)),y:y(p.kg),kg:p.kg}));
    const end = spots.at(-1), start = spots[0];
    if (spots.length > 1) add('polyline', {class:'dose-line',points:spots.map(p => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ')});
    // 점이 촘촘하면 작게 그린다.
    const radius = spots.length > 1 ? clamp((end.x - start.x) / (spots.length - 1) * .36, 2.4, 4) : 4;
    for (const p of spots) {
      add('circle', {class:'dose-dot',cx:p.x,cy:p.y,r:p === end ? 6 : radius,'stroke-width':p === end ? 2.5 : radius > 3 ? 2 : 1});
    }

    // 값은 처음과 마지막만 적는다. 마지막은 세로축 숫자와 겹치지 않게 점의 안쪽에 둔다.
    const sides = D.labelSides(line), endText = end.kg.toFixed(1), endHalf = measure(endText, 700, 12) / 2;
    const endAt = clamp(end.x + 5 - endHalf, endHalf, right + 5 - endHalf);
    if (spots.length > 1) {
      const text = start.kg.toFixed(1), half = measure(text, 600, 12) / 2;
      const baseline = start.y + (sides.first === 'above' ? -10 : 19), endBaseline = end.y + (sides.last === 'above' ? -12 : 21);
      // 두 점이 붙어 있고 높이도 비슷하면 첫 이름표를 왼쪽으로 민다.
      const close = Math.abs(baseline - endBaseline) < 14;
      label('dose-value', Math.max(half, close ? Math.min(start.x, endAt - endHalf - half - 4) : start.x), baseline, text);
    }
    label('dose-value is-last', endAt, end.y + (sides.last === 'above' ? -12 : 21), endText);

    // 가로축은 첫 투약일과 지금만 적는다. 가까우면 첫 투약일을 왼쪽으로 민다.
    const nowText = last.isNow ? '지금' : shortDay(last.date), nowHalf = measure(nowText, 500, 11) / 2;
    const firstText = `${shortDay(doseTrend.periods[0].fromDate)} 첫 투약`, firstHalf = measure(firstText, 500, 11) / 2;
    const nowAt = clamp(end.x, firstHalf * 2 + 10 + nowHalf, width - nowHalf);
    // 가운데에 맞추면 왼쪽 끝에 걸릴 때는 첫 구간의 시작선에서 글자를 시작한다.
    const firstX = x(day(doseTrend.periods[0].fromDate)), firstAt = firstX < firstHalf ? firstX + firstHalf : firstX;
    label('dose-axis', clamp(firstAt, firstHalf, nowAt - nowHalf - 10 - firstHalf), DOSE_HEIGHT - 6, firstText);
    label('dose-axis', nowAt, DOSE_HEIGHT - 6, nowText);

    host.replaceChildren(svg);
    doseDrawnWidth = width;
  }
  if (doseButton) {
    new ResizeObserver(() => { if ($('weight-dose-chart').clientWidth !== doseDrawnWidth) drawDoseChart(); }).observe($('weight-dose-chart'));
    doseButton.addEventListener('click', () => showWeightView('dose', {byUser:true}));
  }
  // ===== 용량별 보기 끝 =====
  async function get(url, asText = false) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const res = await fetch(url, {cache:'no-cache',signal:controller.signal});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await (asText ? res.text() : res.json());
    } finally { clearTimeout(timer); }
  }
  const isVaultEnvelope = (v) => Boolean(v && typeof v === 'object' && v.v === 2 && v.alg === 'A256GCM');
  // 받고 있던 요청을 버린다. 잠갔을 때와 키가 바뀌어 다시 부를 때 쓴다. 늦게 온 결과는 화면에 쓰지 않는다.
  function dropWeightLoad() {
    weightTicket += 1;
    weightLoading = null;
    $('weight-refresh').disabled = false;
  }
  function showWeightLocked(error) {
    dropWeightLoad();
    summary = null; config = null;
    clearDose();
    $('weight-panel').dataset.locked = 'true';
    const gate = $('weight-vault-gate');
    gate.hidden = false;
    set('weight-status', '잠금 해제 필요');
    if (!weightGateMounted && window.Vault) {
      weightGateMounted = true;
      const lead = document.createElement('p');
      lead.className = 'weight-vault-gate__lead';
      lead.textContent = '체중 기록이 잠겨 있습니다. 코드를 넣으면 표시됩니다.';
      const slot = document.createElement('div');
      gate.replaceChildren(lead, slot);
      const code = error && error.code;
      const msg = code === 'stale' ? window.Vault.message(error)
        : code === 'expired' ? '만료되었습니다. 코드를 다시 넣어 주세요.' : '';
      window.Vault.mountEntry(slot, { message: msg, onUnlocked: () => { weightGateMounted = false; dropWeightLoad(); loadWeight(); } });
    }
  }
  function hideWeightLocked() {
    weightGateMounted = false;
    delete $('weight-panel').dataset.locked;
    const gate = $('weight-vault-gate');
    if (gate) { gate.hidden = true; gate.replaceChildren(); }
  }
  async function unwrapWeight(raw, siteName) {
    if (!isVaultEnvelope(raw)) return raw;
    weightEncrypted = true;
    if (!window.Vault) throw new Error('vault unavailable');
    return window.Vault.decryptEnvelope(raw, siteName);
  }
  function loadWeight() {
    if (weightLoading) return weightLoading;
    const ticket = weightTicket;
    lastWeightAttempt = Date.now();
    $('weight-refresh').disabled = true;
    weightLoading = (async () => {
      const [s,c] = await Promise.allSettled([get('feeds/garmin-weight/data/summary.json'),get('garmin-weight/config.json')]);
      let nextConfig = config;
      let nextSummary = null;
      let lockedError = null;
      if (c.status === 'fulfilled') {
        try { nextConfig = await unwrapWeight(c.value, 'garmin-weight/config.json'); }
        catch (err) { if (err && err.name === 'VaultError' && ['locked','stale','expired'].includes(err.code)) lockedError = err; }
      }
      if (s.status === 'fulfilled') {
        try { nextSummary = await unwrapWeight(s.value, 'garmin-weight/data/summary.json'); }
        catch (err) { if (err && err.name === 'VaultError' && ['locked','stale','expired'].includes(err.code)) lockedError = err; }
      }
      if (ticket !== weightTicket) return; // 푸는 사이에 잠갔다
      if (lockedError) {
        showWeightLocked(lockedError);
        return;
      }
      hideWeightLocked();
      config = nextConfig;
      if (nextSummary && typeof nextSummary.current === 'object') {
        summary = nextSummary; renderWeight(); loadDose(isVaultEnvelope(s.value) ? s.value : null);
      } else {
        set('weight-status', summary ? '새로고침 실패 · 이전 기록 표시 중' : '체중 기록을 불러오지 못했습니다. 다시 시도해 주세요.');
        if (!summary) { setDoseState('off'); $('weight-chart').textContent = '체중 기록을 받으면 차트를 보여 줍니다.'; set('weight-measured', '불러오지 못함'); set('weight-prediction-note','추세와 예상을 불러오지 못했습니다. 새로고침해 주세요.'); }
      }
    })().finally(() => { if (ticket === weightTicket) { weightLoading = null; $('weight-refresh').disabled = false; } });
    return weightLoading;
  }
  window.addEventListener('vault:change', (event) => {
    if (!weightEncrypted) return;
    if (event.detail && event.detail.type === 'lock') {
      weightGateMounted = false;
      showWeightLocked({ code: 'locked' });
    } else if (!event.detail?.local) {
      weightGateMounted = false;
      dropWeightLoad(); loadWeight();
    }
  });
  $('weight-refresh').addEventListener('click', loadWeight);
  new ResizeObserver(() => { if (summary) renderChart(); }).observe($('weight-chart'));
  $('weight-prediction-toggle').addEventListener('click', () => {
    showPrediction = !showPrediction;
    if (!doseTrend) chosenView = 'range'; // 늦게 온 메모가 만지고 있는 보기를 바꾸지 않게 한다
    renderChart();
  });
  document.querySelectorAll('[data-days]').forEach(b => b.addEventListener('click', () => { range = Number(b.dataset.days); showWeightView('range', {byUser:true}); renderChart(); }));

  let busLoading = false;
  async function loadBus() {
    if (busLoading || $('bus-widget').shadowRoot) return;
    busLoading = true; $('bus-error').hidden = true;
    try {
      const html = await get('bus-arrival/index.html', true);
      const source = new DOMParser().parseFromString(html, 'text/html');
      const main = source.querySelector('main');
      if (!main || !window.BusApp || !window.BusAlarm || !window.BusDashboard) throw new Error('버스 구성요소 없음');
      const css = source.querySelector('style').textContent.replace(/:root/g, ':host').replace(/\bbody\b/g, '.bus-body');
      const body = document.createElement('div');
      body.className = 'bus-body loading';
      // The standalone page owns a native expandable diagnostics section and a settings drawer.
      // Do not reparent either into a second closed details element.
      main.querySelector('#alarm-banner')?.remove();
      body.append(main);
      const styles = document.createElement('style');
      styles.textContent = css + `
        /* Keep arrival-first behavior, using the containing desk's design tokens. */
        :host {
          color-scheme:light;
          --bg:var(--desk-surface); --surface:var(--desk-surface); --surface-2:var(--desk-soft);
          --ink:var(--desk-ink); --muted:var(--desk-muted); --line:var(--desk-line);
          --brand:var(--desk-accent); --on-brand:#ffffff;
          --wait:var(--desk-accent); --wait-soft:var(--desk-soft);
          --go:var(--desk-accent); --go-soft:var(--desk-soft);
          --warn:var(--desk-warm); --warn-soft:var(--desk-warn-soft);
          --danger:var(--desk-danger); --danger-soft:var(--desk-danger-soft);
          color:var(--ink);
        }
        .bus-body { box-sizing:border-box; padding:0; background:transparent; color:var(--ink);
          font:14px/1.6 var(--sans); }
        button,input { border-radius:var(--radius-control); }
        button { font-size:12px; font-weight:550; }
        .route-live-row { border-bottom-width:1px; }
        .route-data-state .status-chip { background:var(--surface-2); }
        .route-data-state .status-chip.stale,.route-data-state .status-chip.error,
        .hero .readiness .pill.bad { color:var(--danger); }
        .bus-body main { max-width:none; }
        .route-header { margin:0 0 12px; }
        .route-heading h1 { font-size:22px; }
        .route-heading h1 strong { font-size:1.2em; }
        .route-heading h1 span { font-size:12px; }
        .route-subtitle { font-size:12px; margin:3px 0 9px; }
        .route-header .detail-link { display:none; }
        .route-live-row { padding:6px 0; gap:8px; }
        .route-data-state { gap:4px 8px; }
        .route-data-state .status-chip { font-size:12px; }
        .route-data-state .freshness { font-size:11px; }
        .route-header #refresh { margin:0; }
        .hero { background:transparent; padding:0; }
        .hero-times { padding-top:10px; margin-bottom:18px; }
        .hero .arrival-label { font-size:12px; }
        .arrival-main-time { font:500 clamp(52px,5.5vw,72px)/1.1 var(--mono); letter-spacing:-.075em; }
        .hero .eta-row { margin-top:10px; }
        .hero .eta-num { font-size:30px; }
        .hero .eta-unit,.hero .eta-stops { font-size:12px; }
        .hero .arrival-priority-note { font-size:11px; }
        .verdict { border-radius:var(--radius-inset); padding:16px; }
        .decision-heading { font-size:clamp(20px,2.4vw,25px); }
        .departure-time-main { font-size:17px; }
        .verdict #verdict-text { margin-top:8px; font-size:14px; }
        .verdict .departure-context { font-size:12px; margin-top:12px; padding-top:10px; }
        .hero .arrival-next { margin-top:14px; padding:11px 0; font-size:13px; gap:8px; }
        .hero .arrival-next strong { font-size:19px; }
        .hero .arrival-next span:last-child { font-size:12px; }
        .hero-detail,.decision-note { font-size:12px; }
        .hero-actions { margin:6px 0 0; }
        .hero-settings { font-size:12px; }
        /* Global dashboard header already exposes OS permission and sound readiness. */
        #hero-alarm-perm,#hero-alarm-sound,.readiness .hero-time-label { display:none; }
        .readiness { display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin:10px 0 0; padding:8px 0; }
        .readiness .hero-next { font-size:11px; margin:0; }
        .readiness .alarm-state { margin:0; }
        .readiness .pill { background:var(--surface-2); color:var(--ink); border-color:var(--line); font-size:11px; }
        .hero-evidence summary,.prediction-details > summary { font-size:12px; }
        #alarm:not([hidden]) { width:min(96vw,620px); }
        @media(max-width:599px) {
          .route-heading h1 { font-size:20px; }
          .route-heading h1 span { font-size:11px; }
          .arrival-main-time { font-size:58px; }
          .hero .eta-num { font-size:28px; }
          .verdict { padding:16px; }
          .decision-heading { font-size:21px; }
        }
        @media(max-width:359px) {
          .route-heading h1 { font-size:18px; }
          .route-settings span { display:none; }
          .route-live-row { flex-wrap:wrap; }
          .arrival-main-time { font-size:clamp(50px,18vw,65px); }
          .hero .arrival-next { flex-wrap:wrap; }
        }
      `;
      // Preserve document-level h1/main semantics in the containing dashboard.
      const content = document.createElement('div'); content.append(...main.childNodes); body.replaceChildren(content);
      const shadow = $('bus-widget').attachShadow({mode:'open'});
      shadow.append(styles, body);
      window.BusApp.mount(shadow, {body,baseUrl:'/feeds/bus-arrival/',manageTitle:false,pauseHiddenPaint:true,revealSettings:() => {}});
      $('bus-widget').querySelector('p')?.remove();
    } catch (error) {
      $('bus-error').hidden = false;
      $('bus-widget').querySelector('p')?.remove();
    } finally { busLoading = false; }
  }
  $('bus-retry').addEventListener('click', loadBus);
  loadBus(); loadWeight();
  // Garmin publishes infrequently. Avoid polling it every minute alongside the bus.
  setInterval(() => { if (!document.hidden) loadWeight(); }, 30 * 60000);
  function onResume() {
    tick();
    if (Date.now() - lastWeightAttempt >= 30 * 60000) loadWeight();
  }
  document.addEventListener('visibilitychange', () => {
    set('page-status', document.hidden ? '화면 갱신 대기 · 알림 유지' : '한 화면에 필요한 일상만.');
    if (!document.hidden) onResume();
  });
  window.addEventListener('online', () => { loadWeight(); loadBus(); });
  window.addEventListener('pageshow', e => { if (e.persisted) onResume(); });
  window.addEventListener('storage', e => {
    if (e.key === 'wht.state.v2' || e.key === null) { state = M.normalize(read('wht.state.v2')); previousWork = null; syncInputs(); tick(); }
  });
})();
