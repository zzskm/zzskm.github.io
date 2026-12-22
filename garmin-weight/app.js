'use strict';

(() => {
  const SUMMARY_URL = '../feeds/garmin-weight/data/summary.json';
  const CONFIG_URL = './config.json';
  const SUMMARY_SITE_NAME = 'garmin-weight/data/summary.json';
  const CONFIG_SITE_NAME = 'garmin-weight/config.json';
  const DATA_CACHE = 'gw-data-v2';

  const isVaultEnvelope = (value) => Boolean(value && typeof value === 'object' && value.v === 2 && value.alg === 'A256GCM');
  const SYNC_LATE_HOURS = 24;
  const STALE_MEASUREMENT_DAYS = 3;
  const TICK_SPACING_PX = 58;
  const MAX_TICKS = 10;

  let encryptedMode = false;
  let gateMounted = false;
  let lastFingerprint = null;

  const state = {
    summary: null,
    config: null,
    range: 90,
    chartMode: 'weekly',
    pickedMode: null, // 사용자가 고른 탭. 고르지 않았으면 null이고, 잠그면 지운다.
    dose: { trend: null, known: false }, // known: 이번에 연 뒤 용량 결과를 받았는가
    inbody: { records: [], calibrated: null },
    bodyCompMode: 'calibrated', // 'calibrated' | 'raw'
    scenario: 'base',
    charts: {
      weight: null,
      bodyComp: null,
      forecast: null,
    },
    readoutData: {
      weight: null,
      bodyComp: null,
      forecast: null,
    },
  };

  const el = (id) => document.getElementById(id);
  const appRoot = document.querySelector('.app');

  const {
    THEME,
    finiteNumber,
    makeEl,
    nearestDay,
    fmtKg,
    fmtKgBare,
    fmtSignedKg,
    fmtWeekly,
    endpointLabels,
    modelLabel,
    todayKst,
    measurementAgeDays,
    fmtDate,
    fmtDateShort,
    fmtEta,
    fmtEtaRange,
    firstValidDaily,
    lastValidDaily,
    sliceByRange,
    scenarioSeries,
    dayNumber,
    dayIso,
    yearOf,
    forecastWeeks,
    dateTicks,
    tickLabel,
    weeklyAverages,
    bmiLabel,
    computeBmi,
    milestoneInsight,
    bodyCompositionBreakdown,
    calibrateBodyComposition,
    summarizeBodyComposition,
  } = window.GWAppHelpers;

  // 측정값과 주간 평균은 0.1 kg로 먼저 반올림해 쓴다. 84.35.toFixed(1)은 84.3이라 요약·용량별 보기의 84.4와 어긋난다.
  const fmtMeasured = (kg) => fmtKgBare(Number.isFinite(kg) ? Math.round(kg * 10) / 10 : null);

  const prefersReducedMotion = () => Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

  const referenceDate = () => {
    const daily = state.summary?.series?.daily || [];
    return daily.length ? daily[daily.length - 1].date : null;
  };

  function setText(id, value) {
    const node = el(id);
    if (node) node.textContent = value;
  }

  function canonicalCacheUrl(relPath) {
    const url = new URL(relPath, window.location.href);
    url.search = '';
    return url.toString();
  }

  function payloadFingerprint(summaryObj, configObj) {
    return `${summaryObj?.generatedAt || ''}|${JSON.stringify(summaryObj?.current || null)}|${JSON.stringify(summaryObj?.goal || null)}|${JSON.stringify(configObj || null)}`;
  }

  // 고정 상단 Readout 바 렌더링(손가락 가림 없음, narrated-UI 금지)
  function renderReadoutBar(containerId, dateText, items) {
    const host = el(containerId);
    if (!host) return;
    if (!dateText && (!items || !items.length)) {
      host.replaceChildren();
      return;
    }
    const dateSpan = makeEl('span', 'readout-date', dateText || '');
    const valuesWrap = makeEl('span', 'readout-values');
    (items || []).forEach((item) => {
      const cls = item.tone ? `readout-item readout-item--${item.tone}` : 'readout-item';
      const wrap = makeEl('span', cls);
      if (item.label) wrap.appendChild(makeEl('span', 'readout-item-label', item.label));
      wrap.appendChild(makeEl('span', 'readout-item-val', item.value));
      valuesWrap.appendChild(wrap);
    });
    host.replaceChildren(dateSpan, valuesWrap);
  }

  function resolveGoalConfig(s, cfg, firstDaily) {
    return {
      startKg: finiteNumber(cfg?.startWeightKg) ?? finiteNumber(s?.goal?.startWeightKg) ?? (firstDaily ? firstDaily.valueKg : null),
      checkpointKg: finiteNumber(cfg?.checkpointWeightKg) ?? finiteNumber(s?.goal?.checkpointWeightKg),
      targetKg: finiteNumber(cfg?.targetWeightKg) ?? finiteNumber(s?.goal?.targetWeightKg),
      extendedTargetKg: finiteNumber(cfg?.extendedTargetWeightKg) ?? finiteNumber(s?.goal?.extendedTargetWeightKg),
      heightCm: finiteNumber(cfg?.heightCm),
    };
  }

  function fmtRangeLabel(rangeVal) {
    if (rangeVal === 'all') return '전체 기간';
    if (rangeVal === 30) return '최근 1개월';
    if (rangeVal === 90) return '최근 3개월';
    if (rangeVal === 180) return '최근 6개월';
    return `최근 ${rangeVal}일`;
  }

  // ====================== L1: HERO & INSIGHT ======================
  function renderHero() {
    const s = state.summary;
    const cfg = state.config;
    const daily = s.series?.daily || [];
    const start = firstValidDaily(daily);
    const last = lastValidDaily(daily);
    const goalInfo = resolveGoalConfig(s, cfg, start);
    const { startKg: startVal, checkpointKg, targetKg: target, extendedTargetKg, heightCm } = goalInfo;

    const diagnostics = s.modelDiagnostics || {};
    const confidence = diagnostics.confidence || {};
    const coverage = diagnostics.coverage || s.coverage || {};
    const topCoverage = s.coverage || {};
    const bt14 = diagnostics.backtest?.['14d'];
    const trendWindows = diagnostics.trendWindows || {};
    const rolling = s.rolling || {};
    const current = s.current || {};

    const hasData = Boolean(last);
    const trendKg = Number.isFinite(current.weightEwmaKg) ? current.weightEwmaKg : null;
    const weeklyChange = Number.isFinite(rolling.lossRateDetail?.blended) ? rolling.lossRateDetail.blended : null;
    const confidenceLevel = confidence.level || 'low';
    const longRangeCaveat = hasData && diagnostics.longRange && diagnostics.longRange.status !== 'ok';

    const lastVal = last ? last.valueKg : null;
    const progressKg = Number.isFinite(trendKg) ? trendKg : lastVal;
    setText('currentWeight', fmtMeasured(current.weightKg));
    setText('trendWeight', Number.isFinite(trendKg) ? `${trendKg.toFixed(1)} kg` : '–');

    // BMI: 백엔드 current.bmi 우선, 없으면 config.heightCm으로 계산
    const bmiComputed = computeBmi(current.weightKg, heightCm);
    const bmiVal = Number.isFinite(current.bmi) ? current.bmi : (bmiComputed ? bmiComputed.bmi : null);
    setText('bmiValue', Number.isFinite(bmiVal) ? bmiVal.toFixed(1) : '–');
    setText('bmiLabel', bmiLabel(bmiVal));

    setText('heroWeeklyChange', Number.isFinite(weeklyChange) ? `${fmtWeekly(weeklyChange)} kg` : '–');
    {
      const summaryRemaining = finiteNumber(s.goal?.remainingKg);
      const summaryTarget = finiteNumber(s.goal?.targetWeightKg);
      const remaining = summaryRemaining !== null && (target === null || summaryTarget === target)
        ? summaryRemaining
        : (Number.isFinite(progressKg) && target !== null ? Math.round((progressKg - target) * 100) / 100 : summaryRemaining);
      setText('toTarget', !Number.isFinite(remaining) ? '–' : remaining <= 0 ? '도달' : `${remaining.toFixed(1)} kg`);
      let subText = '';
      if (checkpointKg !== null && Number.isFinite(progressKg) && target !== null && checkpointKg > target) {
        if (progressKg > checkpointKg) {
          subText = `중간까지 ${(progressKg - checkpointKg).toFixed(1)}`;
        } else if (Number.isFinite(remaining) && remaining > 0) {
          subText = '중간 목표 달성';
        } else if (extendedTargetKg !== null) {
          subText = '다음 목표 검토';
        }
      } else if (Number.isFinite(remaining) && remaining <= 0 && extendedTargetKg !== null) {
        subText = '다음 목표 검토';
      }
      setText('toTargetSub', subText);
    }

    setText('etaValue', fmtEta(s.goal));
    const etaAfter = el('etaAfter');
    if (etaAfter) etaAfter.hidden = !(s.goal?.etaStatus === 'date' && s.goal.etaDays > 0);
    {
      const etaDate = s.goal?.etaDate ? fmtDateShort(s.goal.etaDate, referenceDate()) : null;
      const parts = [etaDate, etaDate ? fmtEtaRange(s.goal) : null];
      if (longRangeCaveat && ['date', 'beyond'].includes(s.goal?.etaStatus)) parts.push('장기 참고용');
      const slowBasis = Boolean(rolling.lossRateDetail?.longRangeApplied);
      const etaStatus = s.goal?.etaStatus;
      const againstWeeklyChange = ['date', 'beyond'].includes(etaStatus) && Number.isFinite(weeklyChange) && weeklyChange <= 0;
      if (slowBasis && (etaStatus === 'no_loss' || againstWeeklyChange)) parts.push('4~8주 추세 기준');
      if (
        checkpointKg !== null
        && !s.goal?.checkpointReached
        && s.goal?.checkpointEtaStatus === 'date'
        && Number.isFinite(s.goal?.checkpointEtaDays)
        && s.goal.checkpointEtaDays > 0
        && (etaStatus === 'beyond' || (Number.isFinite(s.goal?.etaDays) && s.goal.etaDays > 90))
      ) {
        parts.push(`중간 목표 ${fmtEta({ etaStatus: 'date', etaDays: s.goal.checkpointEtaDays })}`);
      }
      const etaText = parts.filter(Boolean).join(' · ');
      setText('etaSub', etaText);
      const etaRow = el('etaSubRow');
      if (etaRow) etaRow.hidden = !etaText || etaStatus === 'reached';
    }

    // 마지막 측정 경과일 & stale Guardrail 처리
    const daysSince = measurementAgeDays(topCoverage);
    const isStale = Number.isFinite(daysSince) && daysSince >= STALE_MEASUREMENT_DAYS;
    const heroNode = document.querySelector('.hero');
    if (heroNode) heroNode.dataset.stale = isStale ? 'true' : 'false';
    const elLast = el('lastEntry');
    if (elLast) {
      if (Number.isFinite(daysSince)) {
        elLast.textContent = daysSince <= 0 ? '오늘' : `${Math.round(daysSince)}일 전`;
      } else if (last?.date) {
        elLast.textContent = fmtDateShort(last.date);
      } else {
        elLast.textContent = '–';
      }
    }

    // 상태 배지
    const badge = el('statusBadge');
    const reason = el('statusReason');
    const trendDir = diagnostics.trend?.direction;
    if (badge) {
      badge.textContent = !hasData ? '기록 없음'
        : trendDir === 'losing' ? '감량 중'
        : trendDir === 'gaining' ? '체중 증가 중'
        : trendDir === 'warming_up' ? '추세 파악 중'
        : '유지';
      badge.className = `status-badge status-badge--${
        !hasData ? 'neutral'
          : trendDir === 'losing' ? 'primary'
          : trendDir === 'gaining' ? 'fat'
          : 'neutral'
      }`;
    }
    if (reason) {
      reason.textContent = !hasData ? '체중 기록이 아직 없습니다'
        : confidenceLevel === 'low' ? '예상 신뢰도 낮음(참고용)' : '';
    }

    // 목표 진행률 바 (transform: scaleX 전용) + 중간 목표 핀
    const fillNode = el('heroProgressFill');
    const barNode = el('heroProgressBar');
    const wrapNode = el('heroProgressWrap');
    const pinNode = el('heroCheckpointPin');
    const pinLabel = el('heroCheckpointLabel');
    if (Number.isFinite(startVal) && Number.isFinite(progressKg) && Number.isFinite(target)) {
      const totalKg = startVal - target;
      const done = startVal - progressKg;
      const pctGoal = progressKg <= target ? 100 : (totalKg > 0 ? Math.max(0, Math.min(100, (done / totalKg) * 100)) : 0);
      setText('heroProgressStart', `시작 ${fmtKgBare(startVal)}`);
      setText('heroProgressTarget', `목표 ${fmtKgBare(target)} kg`);
      setText('heroProgressDelta', `${done >= 0 ? '−' : '+'}${Math.abs(done).toFixed(1)} kg`);
      setText('goalProgressBig', `${pctGoal.toFixed(0)}% 달성`);
      if (fillNode) fillNode.style.transform = `scaleX(${(pctGoal / 100).toFixed(4)})`;
      if (barNode) barNode.setAttribute('aria-valuenow', String(Math.round(pctGoal)));

      const showPin = checkpointKg !== null && totalKg > 0 && checkpointKg < startVal && checkpointKg > target;
      if (pinNode && wrapNode) {
        pinNode.hidden = !showPin;
        wrapNode.dataset.hasPin = showPin ? 'true' : 'false';
        if (showPin) {
          const pinPct = Math.max(8, Math.min(92, ((startVal - checkpointKg) / totalKg) * 100));
          pinNode.style.left = `${pinPct.toFixed(2)}%`;
          pinNode.dataset.reached = progressKg <= checkpointKg ? 'true' : 'false';
          if (pinLabel) pinLabel.textContent = `중간 목표 ${fmtKgBare(checkpointKg)}kg`;
        }
      }
    } else {
      setText('heroProgressStart', Number.isFinite(startVal) ? `시작 ${fmtKgBare(startVal)}` : '시작 –');
      setText('heroProgressTarget', Number.isFinite(target) ? `목표 ${fmtKgBare(target)} kg` : '목표 –');
      setText('heroProgressDelta', '–');
      setText('goalProgressBig', '–');
      if (fillNode) fillNode.style.transform = 'scaleX(0)';
      if (barNode) barNode.setAttribute('aria-valuenow', '0');
      if (pinNode) pinNode.hidden = true;
      if (wrapNode) wrapNode.dataset.hasPin = 'false';
    }

    // L1 마일스톤 & 측정 공백 인사이트 카드
    renderInsightCard(s, goalInfo, progressKg, isStale, daysSince);

    // 체성분 핵심 수치 (보정 모드면 인바디 보정 기준, 원본 모드면 Garmin current 기준)
    renderBodyCompMetrics(s);

    // Garmin 7일 활동 방어 지표
    setText('stepsAvg', Number.isFinite(rolling.last7StepsAvg) ? (rolling.last7StepsAvg / 1000).toFixed(1) : '0.0');
    setText('exerciseMinutes', String(Math.round(rolling.last7ExerciseMinutes ?? 0)));
    setText('activeDays', String(rolling.last7ActiveDays ?? 0));
    setText('restingHr', Number.isFinite(rolling.last7RestingHrAvg) ? String(Math.round(rolling.last7RestingHrAvg)) : '–');

    // L3 모델 진단 영역 수치
    const measured = coverage.measuredDays ?? coverage.last30Measured ?? 0;
    const total = coverage.totalDays ?? coverage.last30Total ?? 30;
    const pct = coverage.pct ?? coverage.last30Pct ?? 0;
    setText('summaryCoverageText', `${measured}/${total}일`);
    setText('summaryCoveragePct', `(${pct}%)`);
    const windowDays = topCoverage.windowStart && topCoverage.windowEnd
      ? daily.filter((p) => p.date >= topCoverage.windowStart && p.date <= topCoverage.windowEnd)
      : (total > 0 ? daily.slice(-total) : []);
    drawCoverageDots('summaryDots', windowDays);

    setText('summaryRangeBox', Number.isFinite(rolling.last7WeightRangeKg) ? `${rolling.last7WeightRangeKg.toFixed(1)} kg` : '–');
    const trend7 = trendWindows['7d']?.weeklyLossKg;
    const trend28 = trendWindows['28d']?.weeklyLossKg;
    setText('summaryChange7d', Number.isFinite(trend7) ? `${fmtWeekly(trend7)} kg/주` : '–');
    setText('summaryChange28d', Number.isFinite(trend28) ? `${fmtWeekly(trend28)} kg/주` : '–');
    setText('summaryMae14d', bt14?.status === 'ok' && Number.isFinite(bt14.maeKg) ? `${bt14.maeKg.toFixed(2)} kg` : '–');

    renderModelStrip(s);
    renderScenarioSummary(s);
    renderLossBreakdown();
  }

  function renderMilestoneSteps(steps) {
    const host = el('milestoneSteps');
    if (!host) return;
    if (!Array.isArray(steps) || !steps.length) {
      host.hidden = true;
      host.replaceChildren();
      return;
    }
    host.hidden = false;
    host.replaceChildren(...steps.map((step) => {
      const stateKey = step.achieved ? 'achieved' : (step.isNext ? 'next' : 'upcoming');
      const chip = makeEl('span', 'milestone-step');
      chip.dataset.state = stateKey;
      chip.append(
        makeEl('span', 'milestone-step-kg', step.shortLabel),
        makeEl('span', 'milestone-step-label', step.label),
      );
      chip.title = step.achieved
        ? `${step.label} (${step.weightKg.toFixed(1)} kg) 달성`
        : `${step.label} (${step.weightKg.toFixed(1)} kg)까지 ${step.remainKg.toFixed(1)} kg 남음`;
      return chip;
    }));
  }

  function renderInsightCard(s, goalInfo, progressKg, isStale, daysSince) {
    const card = el('insightCard');
    const tag = el('insightTag');
    if (!card) return;

    const backendHeadline = s.insight?.headline || '';
    const backendExtra = (s.insight?.lines || []).slice(1).join(' ');
    const backendState = s.insight?.state || null;
    const stalePriority = isStale || Boolean(s.insight?.stale);

    if (stalePriority) {
      card.hidden = false;
      if (tag) {
        tag.textContent = '측정 공백';
        tag.className = 'status-badge status-badge--guardrail';
      }
      setText('insightHeadline', backendHeadline || `마지막 측정 뒤 ${Math.round(daysSince)}일이 지났습니다.`);
      setText('insightLines', backendExtra || '체중계 동기화 상태를 확인하고 다시 측정해 주세요.');
      renderMilestoneSteps([]);
      return;
    }

    const milestone = milestoneInsight(goalInfo.startKg, progressKg, {
      targetKg: goalInfo.targetKg,
      checkpointKg: goalInfo.checkpointKg,
      heightCm: goalInfo.heightCm,
      extendedTargetKg: goalInfo.extendedTargetKg,
    });
    const isWarnState = Boolean(backendHeadline)
      && (backendState === 'gaining' || backendState === 'plateau_after_loss' || backendState === 'plateau_no_loss');

    if (isWarnState) {
      card.hidden = false;
      if (tag) {
        tag.textContent = backendState === 'gaining' ? '체중 증가 주의' : '정체 구간';
        tag.className = 'status-badge status-badge--guardrail';
      }
      setText('insightHeadline', backendHeadline);
      const nextHint = milestone?.nextStep
        ? `다음 단계 목표(${milestone.nextStep.label} · ${milestone.nextStep.weightKg.toFixed(1)} kg)까지 ${milestone.nextStep.remainKg.toFixed(1)} kg 남았습니다.`
        : '';
      setText('insightLines', [backendExtra, nextHint].filter(Boolean).join(' '));
      renderMilestoneSteps(milestone?.steps || []);
      return;
    }

    if (milestone) {
      card.hidden = false;
      if (tag) {
        tag.textContent = milestone.tag || (milestone.milestonePct > 0 ? `${milestone.milestonePct}% 달성` : '감량 요약');
        tag.className = 'status-badge status-badge--primary';
      }
      setText('insightHeadline', milestone.headline);
      const subParts = [milestone.detail];
      if (backendHeadline && backendHeadline !== milestone.headline) subParts.push(backendHeadline);
      if (backendExtra) subParts.push(backendExtra);
      setText('insightLines', subParts.filter(Boolean).join(' '));
      renderMilestoneSteps(milestone.steps || []);
      return;
    }

    card.hidden = !backendHeadline;
    if (tag) {
      tag.textContent = '안내';
      tag.className = 'status-badge status-badge--primary';
    }
    setText('insightHeadline', backendHeadline);
    setText('insightLines', backendExtra);
    renderMilestoneSteps([]);
  }

  function renderModelStrip(s) {
    const diag = s.modelDiagnostics || {};
    const confidence = diag.confidence || {};
    const trend = diag.trendWindows || {};
    const backtest = diag.backtest || {};
    const quality = diag.dataQuality || {};

    const confEl = el('modelConfidence');
    if (confEl) {
      const level = confidence.level || 'low';
      const score = confidence.score ?? '–';
      const coldStart = diag.trend?.rateSource === 'cold_start_flat' ? ' · 초기라 지금 체중 유지로 예상' : '';
      confEl.textContent = `${confidence.label || '낮음'} · 6점 만점에 ${score}점${coldStart}`;
      confEl.className = `model-strip-main model-strip-main--${level}`;
      const shadow = diag.selectedModel?.name;
      if (shadow && shadow !== 'current') confEl.title = `비교 후보: ${modelLabel(shadow)}. 비교만 하고 예상에는 쓰지 않습니다.`;
      else confEl.removeAttribute('title');
    }

    const diagHint = el('modelDiagHint');
    if (diagHint && confidence.label) {
      const mae14 = backtest['14d']?.status === 'ok' && Number.isFinite(backtest['14d'].maeKg)
        ? ` · 14일 예상 오차 ${backtest['14d'].maeKg.toFixed(2)} kg`
        : '';
      diagHint.textContent = `신뢰도 ${confidence.label}${mae14}`;
    }

    const trendEl = el('modelTrend');
    if (trendEl) {
      const parts = ['7d', '14d', '28d'].map((k) => {
        const v = trend[k]?.weeklyLossKg;
        const day = k.replace('d', '일');
        return Number.isFinite(v) ? `${day}\u00a0${fmtWeekly(v)}/주` : `${day}\u00a0–`;
      });
      const nodes = [];
      parts.forEach((text, i) => {
        if (i) nodes.push(document.createTextNode('  '));
        const item = makeEl('span', '', text);
        item.style.whiteSpace = 'nowrap';
        nodes.push(item);
      });
      trendEl.replaceChildren(...nodes);
    }

    const valEl = el('modelValidate');
    if (valEl) {
      const mae = backtest['14d'];
      const maeText = mae?.status === 'ok' && Number.isFinite(mae.maeKg)
        ? `14일 평균 오차 ${mae.maeKg.toFixed(2)} kg`
        : '14일 비교 기록 부족';
      const covPct = Number.isFinite(quality.recentCoveragePct)
        ? ` · 측정 ${quality.recentCoveragePct.toFixed(0)}%`
        : '';
      valEl.textContent = maeText + covPct;
    }
  }

  function drawCoverageDots(id, last30) {
    const host = el(id);
    if (!host) return;
    const latestIso = last30.length ? last30[last30.length - 1].date : null;
    host.replaceChildren(...last30.map((p) => {
      const has = Number.isFinite(p.valueKg);
      const dot = document.createElement('span');
      dot.className = has ? (p.date === latestIso ? 'dot-cell has-today' : 'dot-cell has') : 'dot-cell';
      const label = `${p.date}${has ? ` · ${fmtMeasured(p.valueKg)} kg` : ' · 기록 없음'}`;
      dot.setAttribute('role', 'img');
      dot.setAttribute('aria-label', label);
      dot.title = label;
      return dot;
    }));
  }

  // ====================== L2: 시나리오 요약 & 빠진 무게 구성 ======================
  function renderScenarioSummary(s) {
    const sc = s.predictions?.scenarios || {};
    const active = sc[state.scenario] || sc.base || null;
    const activeSeries = scenarioSeries(s, state.scenario);

    const optKg = sc.optimistic?.threeMonthWeightKg;
    const baseKg = sc.base?.threeMonthWeightKg;
    const conKg = sc.conservative?.threeMonthWeightKg;
    setText('scenarioOpt', Number.isFinite(optKg) ? `${optKg.toFixed(1)} kg` : '–');
    setText('scenarioBase', Number.isFinite(baseKg) ? `${baseKg.toFixed(1)} kg` : '–');
    setText('scenarioCon', Number.isFinite(conKg) ? `${conKg.toFixed(1)} kg` : '–');

    document.querySelectorAll('.scenario-compare-item[data-compare]').forEach((item) => {
      item.classList.toggle('is-active', item.dataset.compare === state.scenario);
    });

    const oneMonthPt = activeSeries[4] || null;
    const oneMonthVal = Number.isFinite(oneMonthPt?.valueKg) ? oneMonthPt.valueKg : s.predictions?.oneMonthWeightKg;
    const threeMonthVal = Number.isFinite(active?.threeMonthWeightKg) ? active.threeMonthWeightKg : s.predictions?.threeMonthWeightKg;
    setText('forecastOneMonth', Number.isFinite(oneMonthVal) ? `${oneMonthVal.toFixed(1)} kg` : '–');
    setText('forecastThreeMonth', Number.isFinite(threeMonthVal) ? `${threeMonthVal.toFixed(1)} kg` : '–');

    let paceText = '–';
    if (Number.isFinite(active?.weeklyLossPct)) {
      const pct = active.weeklyLossPct;
      const mag = Math.abs(pct).toFixed(2);
      paceText = Number(mag) === 0 ? '±0.00%' : `${pct > 0 ? '−' : '+'}${mag}%`;
    } else if (Number.isFinite(active?.effectiveWeeklyLossKg)) {
      paceText = `${fmtWeekly(active.effectiveWeeklyLossKg)} kg`;
    }
    setText('forecastPace', paceText);

    const fallbackAssumptions = {
      optimistic: '최근 속도의 1.2배로 보되 주 1.0%를 넘지 않을 때',
      base: '최근 속도가 이어질 때',
      conservative: '지금의 절반쯤 속도로 줄 때',
    };
    const assumption = active?.assumptionText || active?.description || fallbackAssumptions[state.scenario] || fallbackAssumptions.base;
    setText('scenarioAssumption', assumption);
  }

  function renderLossBreakdown() {
    const s = state.summary;
    if (!s) return;
    const endDate = referenceDate();
    const compSeries = activeBodyCompSeries(s);
    const breakdown = bodyCompositionBreakdown({ ...(s.series || {}), bodyComposition: compSeries }, state.range, endDate);
    const calNote = el('calcBasisCalibrationNote');
    if (calNote) calNote.hidden = !isBodyCompCalibrated();

    const fatBar = el('breakdownFatBar');
    const muscleBar = el('breakdownMuscleBar');
    const otherBar = el('breakdownOtherBar');
    const barWrap = el('lossBreakdownBar');
    const legendHost = el('lossBreakdownLegend');
    const verdictEl = el('lossBreakdownVerdict');
    const guardBadge = el('activityGuardBadge');

    setText('lossBreakdownSpan', fmtRangeLabel(state.range));
    if (guardBadge) guardBadge.hidden = !Boolean(breakdown.muscleGuard);

    if (breakdown.status !== 'ok') {
      setText('lossBreakdownTitle', '빠진 체중의 구성');
      if (fatBar) { fatBar.hidden = true; fatBar.style.flexGrow = '0'; }
      if (muscleBar) { muscleBar.hidden = true; muscleBar.style.flexGrow = '0'; }
      if (otherBar) { otherBar.hidden = true; otherBar.style.flexGrow = '0'; }
      if (barWrap) barWrap.setAttribute('aria-label', '감량 구성을 계산할 기록이 부족합니다');
      if (legendHost) legendHost.replaceChildren();
      if (verdictEl) {
        verdictEl.textContent = breakdown.verdict;
        verdictEl.dataset.tone = breakdown.tone;
      }
      return;
    }

    setText('lossBreakdownTitle', `빠진 ${breakdown.totalLossKg.toFixed(1)} kg의 구성`);
    const segs = [
      [fatBar, breakdown.barPcts.fat],
      [muscleBar, breakdown.barPcts.muscle],
      [otherBar, breakdown.barPcts.other],
    ];
    segs.forEach(([barEl, pctVal]) => {
      if (!barEl) return;
      const show = pctVal > 0;
      barEl.hidden = !show;
      barEl.style.flexGrow = show ? String(pctVal) : '0';
    });
    if (barWrap) {
      barWrap.setAttribute(
        'aria-label',
        `총 감량 ${breakdown.totalLossKg.toFixed(1)} kg 중 지방 ${breakdown.fatSharePct.toFixed(0)}%, 근육 ${breakdown.muscleSharePct.toFixed(0)}%, 기타 ${breakdown.otherSharePct.toFixed(0)}%`,
      );
    }

    if (legendHost) {
      const items = [
        { key: 'fat', label: '지방', kg: breakdown.fatLossKg, pct: breakdown.fatSharePct },
        { key: 'muscle', label: '근육', kg: breakdown.muscleLossKg, pct: breakdown.muscleSharePct },
        { key: 'other', label: '기타', kg: breakdown.otherLossKg, pct: breakdown.otherSharePct },
      ];
      legendHost.replaceChildren(...items.map((item) => {
        const box = makeEl('div', `breakdown-item breakdown-item--${item.key}`);
        const head = makeEl('span', 'breakdown-item-head');
        head.append(makeEl('span', `breakdown-dot breakdown-dot--${item.key}`), document.createTextNode(item.label));
        const valText = item.kg >= 0 ? `−${item.kg.toFixed(1)} kg` : `+${Math.abs(item.kg).toFixed(1)} kg`;
        box.append(
          head,
          makeEl('span', 'breakdown-val', valText),
          makeEl('span', 'breakdown-pct', `${Math.round(item.pct)}%`),
        );
        return box;
      }));
    }

    if (verdictEl) {
      verdictEl.textContent = breakdown.verdict;
      verdictEl.dataset.tone = breakdown.tone;
    }
  }

  // ====================== CHARTS: PLUGINS & SCRUBBING ======================
  const toXY = (arr) => (arr || []).filter((p) => Number.isFinite(p?.valueKg)).map((p) => ({ x: dayNumber(p.date), y: p.valueKg }));

  const crosshairPlugin = {
    id: 'gwCrosshair',
    afterDatasetsDraw(chart) {
      const px = chart.$crosshairX;
      if (!Number.isFinite(px)) return;
      const { ctx, chartArea: area } = chart;
      if (!area || px < area.left || px > area.right) return;
      ctx.save();
      ctx.strokeStyle = THEME.crosshair;
      ctx.lineWidth = 1;
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(px, area.top);
      ctx.lineTo(px, area.bottom);
      ctx.stroke();
      ctx.restore();
    },
  };

  function dateAxisOptions({ maxTicks = MAX_TICKS, spacingPx = TICK_SPACING_PX } = {}) {
    return {
      type: 'linear',
      grid: { display: false },
      border: { display: false },
      afterBuildTicks: (axis) => {
        const count = Math.min(maxTicks, Math.max(2, Math.floor(axis.width / spacingPx)));
        axis.ticks = dateTicks(axis.min, axis.max, count).map((value) => ({ value }));
      },
      ticks: {
        autoSkip: false,
        maxRotation: 0,
        color: THEME.tick,
        font: { size: 11, weight: 500 },
        callback(value, index, ticks) {
          const spansYears = yearOf(dayIso(this.min)) !== yearOf(dayIso(this.max));
          return tickLabel(value, index > 0 ? ticks[index - 1].value : null, spansYears);
        },
      },
    };
  }

  function ciBandDatasets(band, order) {
    return [
      {
        label: 'ciUpper',
        data: band.map((p) => ({ x: dayNumber(p.date), y: p.upper80 })),
        borderColor: 'transparent',
        borderWidth: 0,
        pointRadius: 0,
        pointHoverRadius: 0,
        spanGaps: true,
        fill: '+1',
        backgroundColor: THEME.predictFill,
        tension: 0.25,
        order,
      },
      {
        label: 'ciLower',
        data: band.map((p) => ({ x: dayNumber(p.date), y: p.lower80 })),
        borderColor: 'transparent',
        borderWidth: 0,
        pointRadius: 0,
        pointHoverRadius: 0,
        spanGaps: true,
        fill: false,
        tension: 0.25,
        order,
      },
    ];
  }

  function chartGoalLines(s, cfg) {
    const target = finiteNumber(cfg?.targetWeightKg) ?? finiteNumber(s?.goal?.targetWeightKg);
    const checkpoint = finiteNumber(cfg?.checkpointWeightKg) ?? finiteNumber(s?.goal?.checkpointWeightKg);
    const lines = [];
    if (target !== null) lines.push({ value: target, label: `목표 ${target.toFixed(1)} kg`, dash: [5, 4], alpha: 1 });
    if (checkpoint !== null && (target === null || Math.abs(checkpoint - target) >= 0.5)) {
      lines.push({ value: checkpoint, label: `중간 ${checkpoint.toFixed(1)} kg`, dash: [3, 4], alpha: 0.65, insideOnly: true });
    }
    return lines;
  }

  // 목표선과 글자의 자리. py는 선의 높이(축 밖이면 null), label은 쓸 글자(앞의 글자와 겹치면 null)다.
  function goalLineLayout(chart, opts) {
    const y = chart.scales.y;
    if (!y) return [];
    const lines = Array.isArray(opts?.lines)
      ? opts.lines
      : (Number.isFinite(opts?.value) ? [{ value: opts.value, label: `목표 ${opts.value.toFixed(1)} kg`, dash: [5, 4], alpha: 1 }] : []);
    const { ctx, chartArea: area } = chart;
    const right = area.right - 4;
    const labels = [];
    const layout = [];
    ctx.save();
    ctx.font = `600 11px ${THEME.font}`;
    for (const line of lines) {
      const val = line?.value;
      if (!Number.isFinite(val)) continue;
      const below = val < y.min;
      const inRange = !below && val <= y.max;
      if (!inRange && line.insideOnly) continue;
      const py = inRange ? y.getPixelForValue(val) : null;
      const labelY = inRange ? py - 4 : (below ? area.bottom - 4 : area.top + 4);
      let label = null;
      if (!labels.some((prev) => Math.abs(prev.y - labelY) < 15)) {
        const text = inRange ? line.label : `${line.label} ${below ? '↓' : '↑'}`;
        const baseline = inRange || below ? 'bottom' : 'top';
        const top = baseline === 'top' ? labelY : labelY - 13;
        label = { text, baseline, y: labelY, left: right - ctx.measureText(text).width, right, top, bottom: top + 13 };
        labels.push(label);
      }
      layout.push({ line, py, label });
    }
    ctx.restore();
    return layout;
  }

  const targetLinePlugin = {
    id: 'targetLine',
    // private-log.js의 "인바디" 상자가 이 글자를 피하도록 먼저 자리를 알려 둔다. 그 표시가 이 플러그인보다 먼저 그려진다.
    beforeDatasetsDraw(chart, _args, opts) {
      chart.$gwGoalLabels = goalLineLayout(chart, opts).map((item) => item.label).filter(Boolean);
    },
    afterDatasetsDraw(chart, _args, opts) {
      const { ctx, chartArea: area } = chart;
      ctx.save();
      ctx.font = `600 11px ${THEME.font}`;
      ctx.textAlign = 'right';
      ctx.strokeStyle = THEME.target;
      ctx.fillStyle = THEME.target;
      for (const { line, py, label } of goalLineLayout(chart, opts)) {
        ctx.globalAlpha = line.alpha ?? 1;
        if (py !== null) {
          ctx.setLineDash(line.dash || [5, 4]);
          ctx.lineWidth = line.insideOnly ? 1 : 1.25;
          ctx.beginPath();
          ctx.moveTo(area.left, py);
          ctx.lineTo(area.right, py);
          ctx.stroke();
        }
        if (label) {
          ctx.textBaseline = label.baseline;
          ctx.fillText(label.text, label.right, label.y);
        }
      }
      ctx.restore();
    },
  };

  // 주간 평균 차트: 각 포인트 위에 수치 직접 표기, 이번 주(마지막 점)는 바이올렛 필 배지 강조
  const directValueLabelsPlugin = {
    id: 'directValueLabels',
    afterDatasetsDraw(chart, _args, opts) {
      if (!opts?.enabled) return;
      const meta = chart.getDatasetMeta(0);
      if (!meta || !meta.data?.length) return;
      const dataset = chart.data.datasets[0];
      const { ctx, chartArea: area } = chart;
      const points = meta.data;
      const lastIdx = points.length - 1;

      ctx.save();
      ctx.textBaseline = 'middle';

      // 먼저 마지막 점(이번 주) 필 배지를 계산하고 그린다
      const lastPt = points[lastIdx];
      const lastRaw = dataset.data[lastIdx];
      const lastVal = typeof lastRaw === 'object' ? lastRaw?.y : lastRaw;
      let pillLeft = Infinity;
      if (lastPt && Number.isFinite(lastVal)) {
        const text = fmtMeasured(lastVal);
        ctx.font = `700 12px ${THEME.font}`;
        const textW = ctx.measureText(text).width;
        const padX = 9;
        const pillW = textW + padX * 2;
        const pillH = 22;
        const cx = Math.min(Math.max(lastPt.x, area.left + pillW / 2), area.right - pillW / 2);
        const cy = Math.max(area.top + pillH / 2 + 2, lastPt.y - 20);
        const x0 = cx - pillW / 2;
        const y0 = cy - pillH / 2;
        const r = pillH / 2;
        pillLeft = x0 - 6;

        ctx.fillStyle = THEME.primary;
        ctx.beginPath();
        ctx.moveTo(x0 + r, y0);
        ctx.lineTo(x0 + pillW - r, y0);
        ctx.arcTo(x0 + pillW, y0, x0 + pillW, y0 + r, r);
        ctx.arcTo(x0 + pillW, y0 + pillH, x0 + pillW - r, y0 + pillH, r);
        ctx.lineTo(x0 + r, y0 + pillH);
        ctx.arcTo(x0, y0 + pillH, x0, y0 + pillH - r, r);
        ctx.arcTo(x0, y0, x0 + r, y0, r);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.fillText(text, cx, cy + 0.5);
      }

      // 이전 주 포인트 라벨(충돌 방지)
      ctx.font = `600 12px ${THEME.font}`;
      ctx.fillStyle = THEME.textPrimary;
      ctx.textAlign = 'center';
      let lastRight = -Infinity;
      for (let i = 0; i < lastIdx; i += 1) {
        const pt = points[i];
        const raw = dataset.data[i];
        const val = typeof raw === 'object' ? raw?.y : raw;
        if (!pt || !Number.isFinite(val)) continue;
        const text = fmtMeasured(val);
        const w = ctx.measureText(text).width;
        const leftEdge = pt.x - w / 2;
        const rightEdge = pt.x + w / 2;
        if (leftEdge < lastRight + 6 || rightEdge > pillLeft) continue;
        const yPos = Math.max(area.top + 10, pt.y - 16);
        ctx.fillText(text, pt.x, yPos);
        lastRight = rightEdge;
      }
      ctx.restore();
    },
  };

  // 포인터·터치 스크럽 바인딩 (마우스 이동 + 모바일 터치 드래그 대응, rAF 스로틀로 이중 그리기 방지)
  // 차트가 모드 전환(용량별 · 주간 · 일별)으로 재생성돼도 최신 콜백을 쓰도록 canvas에 핸들러를 갱신 저장한다.
  function bindChartScrub(canvas, getChart, onScrub, onLeave) {
    if (!canvas) return;
    canvas.__gwScrub = { getChart, onScrub, onLeave };
    if (canvas.dataset.scrubBound === 'true') return;
    canvas.dataset.scrubBound = 'true';

    let rafId = 0;
    const scheduleDraw = (chart) => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        if (chart && chart.ctx) chart.draw();
      });
    };

    const handlePoint = (evt) => {
      const cfg = canvas.__gwScrub;
      const chart = cfg?.getChart();
      if (!chart || !chart.chartArea) return;
      const elements = chart.getElementsAtEventForMode(evt, 'nearest', { axis: 'x', intersect: false }, false);
      if (!elements || !elements.length) return;
      const first = elements[0];
      chart.$crosshairX = first.element?.x ?? null;
      scheduleDraw(chart);
      cfg.onScrub(first, chart);
    };

    const handleLeave = () => {
      const cfg = canvas.__gwScrub;
      const chart = cfg?.getChart();
      if (chart) {
        chart.$crosshairX = null;
        scheduleDraw(chart);
      }
      cfg?.onLeave();
    };

    if (typeof window !== 'undefined' && 'PointerEvent' in window) {
      canvas.addEventListener('pointerdown', handlePoint);
      canvas.addEventListener('pointermove', (evt) => {
        if (evt.pointerType === 'mouse' || evt.buttons > 0 || evt.pressure > 0) handlePoint(evt);
      });
      canvas.addEventListener('pointerleave', handleLeave);
      canvas.addEventListener('pointercancel', handleLeave);
    } else {
      canvas.addEventListener('touchmove', (evt) => {
        if (evt.touches && evt.touches.length === 1) handlePoint(evt.touches[0]);
      }, { passive: true });
      canvas.addEventListener('touchend', handleLeave, { passive: true });
    }
  }

  function setNotice(id, text) {
    const notice = el(id);
    if (!notice) return;
    notice.textContent = text || '';
    notice.hidden = !text;
  }

  // ====================== CHART 1: 체중 추이 ======================
  function renderWeightReadoutAt(indexOrPoint) {
    const info = state.readoutData.weight;
    if (!info) return;
    if (info.mode === 'dose') {
      showDoseReadout(indexOrPoint);
      return;
    }
    if (info.mode === 'weekly') {
      const weeks = info.weeks;
      if (!weeks.length) {
        renderReadoutBar('weightChartReadout', '', []);
        return;
      }
      const idx = Number.isInteger(indexOrPoint) ? Math.max(0, Math.min(weeks.length - 1, indexOrPoint)) : weeks.length - 1;
      const w = weeks[idx];
      const rangeStr = `${fmtDateShort(w.weekStart, referenceDate())}~${fmtDateShort(w.weekEnd, referenceDate())}`;
      const items = [{ label: w.isCurrent ? '이번 주 평균' : '주간 평균', value: `${fmtMeasured(w.avgKg)} kg`, tone: 'primary' }];
      if (Number.isFinite(w.deltaPrevKg)) items.push({ label: '전주 대비', value: fmtSignedKg(w.deltaPrevKg) });
      items.push({ label: '측정', value: `${w.count}회` });
      renderReadoutBar('weightChartReadout', rangeStr, items);
      return;
    }

    // daily mode
    const byDay = info.byDay;
    const days = info.days;
    if (!days.length) {
      renderReadoutBar('weightChartReadout', '', []);
      return;
    }
    const dayKey = Number.isFinite(indexOrPoint) ? indexOrPoint : (info.defaultDay ?? days[days.length - 1]);
    const chosen = nearestDay(days, dayKey);
    const rec = byDay.get(chosen);
    if (!rec) return;
    const dateLabel = fmtDate(dayIso(chosen), referenceDate());
    const items = [];
    if (Number.isFinite(rec.actual)) {
      items.push({ label: '측정', value: `${fmtMeasured(rec.actual)} kg`, tone: rec.limited ? 'guard' : '' });
    }
    if (Number.isFinite(rec.ewma)) items.push({ label: '추세', value: `${rec.ewma.toFixed(1)} kg`, tone: 'primary' });
    if (Number.isFinite(rec.pred)) {
      const ci = Number.isFinite(rec.lower) && Number.isFinite(rec.upper)
        ? ` (${rec.lower.toFixed(1)}~${rec.upper.toFixed(1)})`
        : '';
      items.push({ label: '예상', value: `${rec.pred.toFixed(1)} kg${ci}`, tone: 'primary' });
    }
    if (rec.limited) items.push({ label: '', value: '크게 벗어난 날', tone: 'guard' });
    renderReadoutBar('weightChartReadout', dateLabel, items);
  }

  function visibleForecast(s, pastDays) {
    const series = scenarioSeries(s, state.scenario);
    if (!series.length) return { weeks: 0, points: [] };
    const weeks = forecastWeeks(pastDays);
    const limit = dayNumber(series[0].date) + weeks * 7;
    return { weeks, points: series.filter((p) => dayNumber(p.date) <= limit) };
  }

  function renderWeightChart(updateMode) {
    // 차트를 만들기 직전에 알린다. private-log.js가 이때 일별 차트의 표시를 등록하므로 만든 뒤에 다시 그리지 않아도 된다.
    if (window.Chart && !state.charts.weight) window.dispatchEvent(new CustomEvent('garmin-weight:chart-ready'));
    drawWeightChart(updateMode);
  }

  function drawWeightChart(updateMode) {
    const canvas = el('weightChart');
    if (!canvas || !window.Chart || !state.summary) return;
    const s = state.summary;
    const cfg = state.config;
    const dailyAll = s.series?.daily || [];
    const hasWeights = dailyAll.some((p) => Number.isFinite(p.valueKg));
    if (!hasWeights) {
      setNotice('chartNotice', '표시할 체중 기록이 아직 없습니다.');
      renderReadoutBar('weightChartReadout', '', []);
      return;
    }
    setNotice('chartNotice', '');

    const isWeekly = state.chartMode === 'weekly';
    const dailyLegend = el('weightDailyLegend');
    if (dailyLegend) dailyLegend.hidden = state.chartMode !== 'daily';
    const limitedHelp = el('limitedHelp');
    if (limitedHelp && state.chartMode !== 'daily') limitedHelp.hidden = true;

    // 보기마다 축·플러그인이 다르므로 보기가 바뀌면 차트를 새로 만든다(일별과 용량별은 축 종류가 같아 축으로는 구분할 수 없다).
    if (state.charts.weight && canvas.dataset.chartMode !== state.chartMode) {
      state.charts.weight.destroy();
      state.charts.weight = null;
    }
    canvas.dataset.chartMode = state.chartMode;

    Chart.defaults.font.family = THEME.font;
    Chart.defaults.color = THEME.tick;

    if (state.chartMode === 'dose') {
      renderDoseChart(canvas, updateMode);
      return;
    }

    const noAnim = prefersReducedMotion();

    if (isWeekly) {
      const weeks = weeklyAverages(dailyAll, state.range);
      if (!weeks.length) {
        setNotice('chartNotice', '선택한 기간에 체중 기록이 없습니다.');
        return;
      }
      const labels = weeks.map((w) => w.label);
      const values = weeks.map((w) => w.avgKg);
      const lastIdx = weeks.length - 1;

      if (!state.charts.weight) {
        state.charts.weight = new Chart(canvas, {
          type: 'line',
          data: { labels: [], datasets: [] },
          plugins: [directValueLabelsPlugin, crosshairPlugin],
          options: {
            responsive: true,
            maintainAspectRatio: false,
            ...(noAnim ? { animation: false } : {}),
            interaction: { mode: 'nearest', axis: 'x', intersect: false },
            layout: { padding: { top: 30, right: 18, left: 14, bottom: 4 } },
            plugins: {
              legend: { display: false },
              tooltip: { enabled: false },
              directValueLabels: { enabled: true },
            },
            scales: {
              x: {
                type: 'category',
                grid: { display: false },
                border: { display: false },
                ticks: { color: THEME.tick, font: { size: 11, weight: 500 }, maxRotation: 0, autoSkip: true, maxTicksLimit: 8 },
              },
              y: {
                display: false,
                grid: { display: false },
                grace: '16%',
              },
            },
          },
        });
        bindChartScrub(
          canvas,
          () => state.charts.weight,
          (elem) => renderWeightReadoutAt(elem.index),
          () => renderWeightReadoutAt(null),
        );
      }

      const chart = state.charts.weight;
      chart.data.labels = labels;
      chart.data.datasets = [{
        label: '주간 평균',
        data: values,
        borderColor: THEME.primary,
        borderWidth: 2.5,
        tension: 0.3,
        fill: false,
        pointRadius: (ctx) => (ctx.dataIndex === lastIdx ? 5 : 3.5),
        pointHoverRadius: 5.5,
        pointBackgroundColor: (ctx) => (ctx.dataIndex === lastIdx ? THEME.primary : '#FFFFFF'),
        pointBorderColor: THEME.primary,
        pointBorderWidth: 2,
      }];
      chart.canvas.setAttribute('aria-label', `주간 평균 체중 추이, ${fmtRangeLabel(state.range)}, 최근 주 평균 ${fmtMeasured(weeks[lastIdx].avgKg)} kg`);
      state.readoutData.weight = { mode: 'weekly', weeks };
      renderWeightReadoutAt(lastIdx);
      chart.update(updateMode);
      return;
    }

    // Daily · Forecast mode
    const daily = sliceByRange(dailyAll, state.range);
    const limitedDates = new Set(s.modelDiagnostics?.dataQuality?.limitedDates || []);
    const actual = toXY(daily).map((pt) => (limitedDates.has(dayIso(pt.x)) ? { ...pt, limited: true } : pt));
    // 크게 벗어난 날이 보이는 기간에 없으면 범례와 설명을 함께 숨긴다.
    const hasLimited = actual.some((pt) => pt.limited);
    document.querySelectorAll('[data-legend="limited"]').forEach((item) => { item.hidden = !hasLimited; });
    if (limitedHelp) limitedHelp.hidden = !hasLimited;
    const ewma = toXY(sliceByRange(s.series?.ewma || [], state.range));
    const pastDays = daily.length ? dayNumber(daily[daily.length - 1].date) - dayNumber(daily[0].date) : NaN;
    const forecast = visibleForecast(s, pastDays);
    document.querySelectorAll('[data-legend="forecast"]').forEach((item) => {
      item.textContent = forecast.weeks ? `예상 · ${forecast.weeks}주` : '예상';
    });

    const goalLines = chartGoalLines(s, cfg);

    if (!state.charts.weight) {
      state.charts.weight = new Chart(canvas, {
        type: 'line',
        data: { datasets: [] },
        plugins: [targetLinePlugin, crosshairPlugin],
        options: {
          responsive: true,
          maintainAspectRatio: false,
          ...(noAnim ? { animation: false } : {}),
          interaction: { mode: 'nearest', axis: 'x', intersect: false },
          plugins: {
            legend: { display: false },
            tooltip: { enabled: false },
            targetLine: { value: null, lines: [] },
          },
          scales: {
            x: dateAxisOptions({ maxTicks: MAX_TICKS, spacingPx: TICK_SPACING_PX }),
            y: {
              grid: { display: false },
              border: { display: false },
              ticks: { color: THEME.tick, font: { size: 11, weight: 500 }, maxTicksLimit: 5 },
            },
          },
        },
      });
      bindChartScrub(
        canvas,
        () => state.charts.weight,
        (elem, ch) => {
          const raw = ch.data.datasets[elem.datasetIndex]?.data?.[elem.index];
          renderWeightReadoutAt(raw?.x ?? null);
        },
        () => renderWeightReadoutAt(null),
      );
    }

    const band = forecast.points.filter((p) => Number.isFinite(p.upper80) && Number.isFinite(p.lower80));
    const predLine = forecast.points.filter((p) => Number.isFinite(p.valueKg));

    const whenLimited = (limitedVal, normalVal) => (ctx) => (ctx.raw?.limited ? limitedVal : normalVal);
    const datasets = [
      ...ciBandDatasets(band, 4),
      {
        label: '예상',
        data: predLine.map((p) => ({ x: dayNumber(p.date), y: p.valueKg, lower: p.lower80, upper: p.upper80 })),
        borderColor: THEME.predict,
        borderWidth: 2,
        borderDash: [5, 4],
        pointRadius: 0,
        pointHoverRadius: 3.5,
        tension: 0.25,
        spanGaps: true,
        fill: false,
        order: 2,
      },
      {
        label: '추세',
        data: ewma,
        borderColor: THEME.primary,
        borderWidth: 2.5,
        pointRadius: 0,
        pointHoverRadius: 3.5,
        tension: 0.3,
        spanGaps: true,
        fill: false,
        order: 1,
      },
      {
        label: '측정',
        data: actual,
        showLine: false,
        borderColor: THEME.actual,
        pointRadius: whenLimited(3.5, 2.5),
        pointHoverRadius: 4.5,
        pointBackgroundColor: whenLimited('#FFFFFF', THEME.actual),
        pointBorderColor: whenLimited(THEME.guardrail, THEME.actual),
        pointBorderWidth: whenLimited(2, 0),
        order: 0,
      },
    ];

    const allDays = datasets.flatMap((ds) => ds.data.map((pt) => pt.x));
    let firstX = allDays.length ? Math.min(...allDays) : undefined;
    let lastX = allDays.length ? Math.max(...allDays) : undefined;
    if (allDays.length && lastX - firstX < 1) { firstX -= 1; lastX += 1; }

    const chart = state.charts.weight;
    chart.options.plugins.targetLine.value = goalLines[0]?.value ?? null;
    chart.options.plugins.targetLine.lines = goalLines;
    chart.options.scales.x.min = firstX;
    chart.options.scales.x.max = lastX;
    chart.data.datasets = datasets;

    // Build readout lookup map
    const byDay = new Map();
    const put = (d, patch) => byDay.set(d, { ...(byDay.get(d) || {}), ...patch });
    actual.forEach((pt) => put(pt.x, { actual: pt.y, limited: Boolean(pt.limited) }));
    ewma.forEach((pt) => put(pt.x, { ewma: pt.y }));
    predLine.forEach((pt) => put(dayNumber(pt.date), { pred: pt.valueKg, lower: pt.lower80, upper: pt.upper80 }));
    const sortedDays = [...byDay.keys()].sort((a, b) => a - b);
    // Default readout points to latest measured/ewma day rather than far future
    const latestPastDay = ewma.length ? ewma[ewma.length - 1].x : (actual.length ? actual[actual.length - 1].x : sortedDays[sortedDays.length - 1]);

    state.readoutData.weight = { mode: 'daily', byDay, days: sortedDays, defaultDay: latestPastDay };
    renderWeightReadoutAt(latestPastDay);
    chart.canvas.setAttribute('aria-label', `일별 체중 추이와 예상 차트, ${fmtRangeLabel(state.range)}`);
    chart.update(updateMode);
  }

  // ====================== 용량별 보기 시작 ======================
  // 용량과 그 계산 결과는 private-log.js가 이벤트로 보낸다. 여기서는 메모를 읽지 않고 받은 것만 그린다.
  const DOSE_WAIT_MS = 2000;
  const WEIGHT_CHART_LABEL = '체중 추이 차트';
  // 그림 영역 바깥 여백(px). 위는 용량 글자, 아래는 가로축 글자, 왼쪽은 체중 눈금 자리다.
  const DOSE_PAD = { top: 26, right: 12, bottom: 24 };
  const DOSE_BAND_TOP = 22;
  const DOSE_AXIS_WIDTH = 36;

  let doseWait = null; // { promise, finish }. 잠금을 푼 뒤 한 번만 기다린다.

  function waitForDose() {
    if (state.dose.known || !window.Vault?.isUnlocked('me')) return Promise.resolve();
    if (!doseWait) {
      let finish;
      const promise = new Promise((resolve) => { finish = resolve; });
      const timer = setTimeout(() => endDoseWait(), DOSE_WAIT_MS);
      doseWait = { promise, finish, timer, active: true };
    }
    return doseWait.promise;
  }

  function endDoseWait() {
    if (!doseWait?.active) return;
    doseWait.active = false;
    clearTimeout(doseWait.timer);
    syncDoseView();
    doseWait.finish();
  }

  // 사용자가 고른 탭이 먼저다. 고르지 않았으면 용량별을 그릴 수 있을 때 용량별, 아니면 주간이다.
  function resolveChartMode() {
    const ready = Boolean(state.dose.trend);
    const { pickedMode } = state;
    if (pickedMode && (pickedMode !== 'dose' || ready)) return pickedMode;
    return ready ? 'dose' : 'weekly';
  }

  // 앞 보기의 글자가 남지 않게 읽기 줄과 차트 설명을 비운다.
  function clearWeightView() {
    state.readoutData.weight = null;
    el('weightChartReadout')?.replaceChildren();
    el('weightChart')?.setAttribute('aria-label', WEIGHT_CHART_LABEL);
  }

  // 탭, 큰 글씨, 목록, 기간 버튼 자리를 지금 상태에 맞춘다. 보기가 바뀌었으면 true.
  function syncDoseView() {
    const { trend } = state.dose;
    const mode = resolveChartMode();
    const changed = mode !== state.chartMode;
    const isDose = mode === 'dose';
    state.chartMode = mode;
    if (changed) clearWeightView();

    const card = el('weightTrendCard');
    if (card) {
      card.dataset.dose = trend ? 'on' : doseWait?.active ? 'wait' : 'off';
      card.dataset.view = mode;
    }
    const tab = el('doseTab');
    if (tab) tab.hidden = !trend;
    document.querySelectorAll('.seg-btn[data-chart-mode]').forEach((btn) => {
      const on = btn.dataset.chartMode === mode;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });

    renderDoseSummary(trend, isDose);
    renderDoseList(trend, isDose);
    showDoseReadout(null);
    placeRangeGroup(isDose);
    return changed;
  }

  // 같은 기간 버튼 묶음을 옮겨 붙인다. 용량별 차트는 기간을 쓰지 않으므로 체성분 변화 카드로 보낸다.
  function placeRangeGroup(isDose) {
    const group = el('rangeGroup');
    const weightSlot = el('weightRangeSlot');
    const bodySlot = el('bodyRangeSlot');
    if (!group || !weightSlot || !bodySlot) return;
    const slot = isDose ? bodySlot : weightSlot;
    const focused = group.contains(document.activeElement) ? document.activeElement : null;
    // 숨은 자리에서는 포커스를 받지 못하므로 자리를 먼저 보인 뒤 옮긴다.
    bodySlot.hidden = !isDose;
    const toolbar = weightSlot.closest('.card-toolbar');
    if (toolbar) toolbar.hidden = isDose;
    if (group.parentNode !== slot) {
      slot.append(group);
      focused?.focus({ preventScroll: true });
    }
  }

  function renderDoseSummary(trend, visible) {
    const text = trend ? window.GWDoseTrend.headline(trend) : null;
    setText('doseNow', text?.now || '');
    setText('doseTotal', text?.total || '');
    setText('doseChange', text?.change || '');
    const change = el('doseChange');
    if (change) change.hidden = !text?.change;
    const box = el('doseSummary');
    if (box) box.hidden = !visible;
  }

  function doseRow(period) {
    const text = window.GWDoseTrend.periodText(period);
    const tone = period.current ? ' is-current' : period.before ? ' is-before' : '';
    const swatch = makeEl('span', `dose-swatch${period.current ? ' is-current' : period.shade ? ' is-shade' : ''}`);
    swatch.setAttribute('aria-hidden', 'true');

    // "8주 · 89.2 → 83.3 kg"를 주 수와 체중으로 나눠 담는다. 이어 읽으면 원래 글자 그대로다.
    const span = makeEl('span', 'dose-span');
    const cut = text.span.indexOf(' · ');
    if (cut < 0) span.textContent = text.span;
    else {
      span.append(
        makeEl('span', 'dose-weeks', text.span.slice(0, cut)),
        makeEl('span', 'dose-sep', ' · '),
        makeEl('span', 'dose-range', text.span.slice(cut + 3)),
      );
    }

    const change = makeEl('span', 'dose-change');
    if (text.change) change.append(makeEl('strong', '', text.change));
    if (text.perWeek) change.append(' ', makeEl('small', '', text.perWeek));

    const row = makeEl('li', `dose-row${tone}`);
    row.append(swatch, makeEl('strong', 'dose-mg', text.name), ' ', span, ' ', change);
    return row;
  }

  function renderDoseList(trend, visible) {
    const list = el('doseList');
    if (!list) return;
    const periods = trend ? [trend.before, ...trend.periods].filter(Boolean) : [];
    list.replaceChildren(...periods.map(doseRow));
    list.hidden = !visible || !periods.length;
  }

  // 범례와 읽기 줄은 높이가 같고 한 번에 하나만 보인다. 그래서 바뀌어도 차트가 움직이지 않는다.
  function showDoseReadout(point) {
    const legend = el('doseLegend');
    const bar = el('weightChartReadout');
    if (!legend || !bar) return;
    const isDose = state.chartMode === 'dose';
    const on = isDose && Boolean(point);
    if (isDose) {
      bar.replaceChildren(...(on ? [
        makeEl('span', 'readout-date', fmtDate(point.date, state.dose.trend?.asOf)),
        ' · ',
        makeEl('span', 'readout-dose', point.dose ? `${point.dose} ${point.week}주차` : '투약 전'),
        ' · ',
        makeEl('span', 'readout-kg', `${point.kg.toFixed(1)} kg`),
      ] : []));
    }
    legend.hidden = on;
    bar.hidden = isDose && !on;
  }

  const cssColor = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  function doseChartView(trend) {
    let fromX = dayNumber(trend.axis.fromDate);
    let toX = dayNumber(trend.axis.toDate);
    const periods = [trend.before, ...trend.periods].filter(Boolean)
      .map((p) => ({ period: p, from: dayNumber(p.fromDate), to: dayNumber(p.toDate) }));
    // 첫 투약일이 오늘이면 폭이 0이다. 하루씩 벌리고 띠도 같이 늘린다.
    if (toX - fromX < 1) {
      fromX -= 1;
      toX += 1;
      periods[0].from = fromX;
      periods[periods.length - 1].to = toX;
    }
    const toPoint = (p) => ({ x: dayNumber(p.date), y: p.kg, date: p.date, kg: p.kg, dose: p.dose, week: p.week });
    return {
      trend,
      fromX,
      toX,
      periods,
      line: trend.line.map(toPoint),
      dots: trend.dots.map(toPoint),
      firstDoseX: dayNumber(trend.periods[0].fromDate),
      colors: { current: cssColor('--primary-tint'), shade: cssColor('--surface-subtle'), surface: cssColor('--surface') },
    };
  }

  // 구간 띠. 눈금선보다 먼저 그려 띠 위로 눈금선이 보이게 한다.
  function drawDoseBands(chart, view) {
    const { ctx, chartArea: area, scales: { x } } = chart;
    const top = area.top - DOSE_BAND_TOP;
    const bands = view.periods.map(({ period, from, to }) => {
      const left = x.getPixelForValue(from);
      return { x: left, w: x.getPixelForValue(to) - left, text: window.GWDoseTrend.periodText(period).name, current: Boolean(period.current), shade: period.shade };
    });
    ctx.save();
    bands.forEach((band, i) => {
      ctx.fillStyle = band.current ? view.colors.current : band.shade ? view.colors.shade : view.colors.surface;
      ctx.fillRect(band.x, top, band.w, area.bottom - top);
      if (i === 0) return;
      ctx.fillStyle = `${THEME.textPrimary}22`;
      ctx.fillRect(Math.round(band.x), top, 1, area.bottom - top);
    });

    const fontOf = (current) => (current ? `700 12px ${THEME.font}` : `600 11px ${THEME.font}`);
    const widthOf = (text, current) => {
      ctx.font = fontOf(current);
      return ctx.measureText(text).width;
    };
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = THEME.textPrimary;
    window.GWDoseTrend.bandLabels(bands, widthOf, area.right).forEach(({ index, x: center }) => {
      const band = bands[index];
      ctx.font = fontOf(band.current);
      // 회색 띠 위에서도 글자 대비가 4.5를 넘도록 보조 글자색 대신 본문색을 옅게 쓴다.
      ctx.globalAlpha = band.current ? 1 : 0.7;
      ctx.fillText(band.text, center, area.top - DOSE_BAND_TOP / 2 + 1);
    });
    ctx.restore();
  }

  // 값 이름표는 처음과 마지막만. 마지막은 오른쪽 맞춤으로 안쪽에 둔다.
  function drawDoseValues(chart, view) {
    const { ctx, chartArea: area, scales: { x, y } } = chart;
    const sides = window.GWDoseTrend.labelSides(view.trend.line);
    const put = (point, side, weight, isLast) => {
      const text = point.kg.toFixed(1);
      ctx.font = `${weight} 12px ${THEME.font}`;
      const width = ctx.measureText(text).width;
      const px = x.getPixelForValue(point.x);
      const right = isLast ? px + 5 : px + width / 2;
      const left = Math.min(Math.max(right - width, area.left + 2), chart.width - width);
      const gap = isLast ? 17 : 14;
      const top = y.getPixelForValue(point.y) + (side === 'above' ? -gap : gap);
      ctx.strokeText(text, left, top);
      ctx.fillText(text, left, top);
    };
    ctx.save();
    // 다른 날 점이나 가리킨 세로선과 겹쳐도 읽히게 바탕색 테두리를 두른다.
    ctx.strokeStyle = view.colors.surface;
    ctx.lineWidth = 4;
    ctx.lineJoin = 'round';
    ctx.fillStyle = THEME.textPrimary;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    if (view.line.length > 1) put(view.line[0], sides.first, 600, false);
    put(view.line[view.line.length - 1], sides.last, 700, true);
    ctx.restore();
  }

  // 가로축은 첫 투약일과 지금뿐이다. 겹치면 왼쪽 글자를 먼저 왼쪽으로, 모자라면 오른쪽 글자를 오른쪽으로 민다.
  function drawDoseAxis(chart, view) {
    const { ctx, chartArea: area, scales: { x } } = chart;
    const [first] = view.trend.periods;
    const { last } = view.trend;
    ctx.save();
    ctx.font = `500 11px ${THEME.font}`;
    ctx.fillStyle = THEME.tick;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const label = (text, px) => {
      const width = ctx.measureText(text).width;
      // 가운데 맞춤이 왼쪽 눈금 자리로 넘어가면 그 날짜에서 시작하게 둔다.
      const start = px - width / 2 < area.left ? Math.max(px, area.left) : px - width / 2;
      return { text, width, left: Math.min(start, chart.width - width) };
    };
    const a = label(`${fmtDate(first.fromDate, view.trend.asOf)} 첫 투약`, x.getPixelForValue(view.firstDoseX));
    const b = label(last.isNow ? '지금' : fmtDate(last.date, view.trend.asOf), x.getPixelForValue(dayNumber(last.date)));
    let overlap = a.left + a.width + 10 - b.left;
    if (overlap > 0) {
      const moved = Math.min(overlap, Math.max(0, a.left));
      a.left -= moved;
      overlap -= moved;
      b.left = Math.min(b.left + overlap, chart.width - b.width);
    }
    const textY = area.bottom + 15;
    [a, b].forEach((item) => ctx.fillText(item.text, item.left, textY));
    ctx.restore();
  }

  const doseTrendPlugin = {
    id: 'gwDoseTrend',
    beforeDraw(chart) {
      if (chart.$gwDose && chart.chartArea) drawDoseBands(chart, chart.$gwDose);
    },
    beforeDatasetsDraw(chart) {
      // 공용 십자선 색은 구간 띠 위에서 보이지 않아 여기서 따로 그린다.
      const px = chart.$crosshairX;
      const area = chart.chartArea;
      if (!area || !Number.isFinite(px)) return;
      chart.ctx.save();
      chart.ctx.fillStyle = `${THEME.textPrimary}66`;
      chart.ctx.fillRect(Math.round(px), area.top, 1, area.bottom - area.top);
      chart.ctx.restore();
    },
    afterDatasetsDraw(chart) {
      const view = chart.$gwDose;
      if (!view || !chart.chartArea) return;
      drawDoseValues(chart, view);
      drawDoseAxis(chart, view);
    },
  };

  function createDoseChart(canvas) {
    // 세로축은 그림 영역의 실제 높이로 정한다. 크기가 바뀌면 Chart.js가 다시 부른다.
    const scaleOf = (axis) => {
      const view = axis.chart.$gwDose;
      return view ? window.GWDoseTrend.yScale(view.trend.axis.minKg, view.trend.axis.maxKg, axis.maxHeight) : null;
    };
    const chart = new Chart(canvas, {
      type: 'line',
      data: { datasets: [] },
      plugins: [doseTrendPlugin],
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { mode: 'nearest', axis: 'x', intersect: false },
        layout: { padding: DOSE_PAD },
        plugins: { legend: { display: false }, tooltip: { enabled: false } },
        scales: {
          x: { type: 'linear', display: false },
          y: {
            type: 'linear',
            bounds: 'data',
            border: { display: false },
            grid: { color: `${THEME.textPrimary}12`, drawTicks: false },
            ticks: {
              color: THEME.tick,
              font: { size: 11, weight: 500 },
              padding: 6,
              autoSkip: false,
              callback(value) { return (this.$gwStep ?? 1) < 1 ? value.toFixed(1) : String(value); },
            },
            afterDataLimits(axis) {
              const scale = scaleOf(axis);
              if (!scale) return;
              axis.min = scale.min;
              axis.max = scale.max;
            },
            afterBuildTicks(axis) {
              const scale = scaleOf(axis);
              if (!scale) return;
              axis.$gwStep = scale.step;
              axis.ticks = scale.ticks.map((value) => ({ value }));
            },
            afterFit(axis) { axis.width = DOSE_AXIS_WIDTH; },
          },
        },
      },
    });
    bindChartScrub(
      canvas,
      () => state.charts.weight,
      (elem, ch) => renderWeightReadoutAt(ch.data.datasets[elem.datasetIndex]?.data?.[elem.index] ?? null),
      () => renderWeightReadoutAt(null),
    );
    return chart;
  }

  function renderDoseChart(canvas, updateMode) {
    const { trend } = state.dose;
    if (!trend) return;
    if (!state.charts.weight) state.charts.weight = createDoseChart(canvas);
    const chart = state.charts.weight;
    const view = doseChartView(trend);
    const lastIdx = view.line.length - 1;
    const isLast = (ctx) => ctx.dataIndex === lastIdx;
    // 점 간격이 좁으면 점과 흰 테두리를 줄여 선이 이어져 보이게 한다.
    const lineRadius = (ch) => {
      const x = ch.scales.x;
      const span = x && lastIdx > 0 ? x.getPixelForValue(view.line[lastIdx].x) - x.getPixelForValue(view.line[0].x) : NaN;
      return Number.isFinite(span) ? Math.max(2.4, Math.min(4, (span / lastIdx) * 0.36)) : 4;
    };
    const crowded = view.dots.length > 150;
    const dotColor = `${THEME.actual}${crowded ? '47' : '66'}`;

    chart.$gwDose = view;
    chart.options.scales.x.min = view.fromX;
    chart.options.scales.x.max = view.toX;
    chart.data.datasets = [
      {
        label: '투약한 날 측정',
        data: view.line,
        borderColor: THEME.primary,
        borderWidth: 2,
        borderJoinStyle: 'round',
        borderCapStyle: 'round',
        tension: 0,
        fill: false,
        clip: false,
        pointRadius: (ctx) => (isLast(ctx) ? 6 : lineRadius(ctx.chart)),
        pointHoverRadius: (ctx) => (isLast(ctx) ? 6 : lineRadius(ctx.chart)),
        pointBackgroundColor: THEME.primary,
        pointHoverBackgroundColor: THEME.primary,
        pointBorderColor: view.colors.surface,
        pointHoverBorderColor: view.colors.surface,
        pointBorderWidth: (ctx) => (isLast(ctx) ? 2.5 : lineRadius(ctx.chart) > 3 ? 2 : 1),
        pointHoverBorderWidth: (ctx) => (isLast(ctx) ? 2.5 : lineRadius(ctx.chart) > 3 ? 2 : 1),
        order: 0,
      },
      {
        label: '다른 날 측정',
        data: view.dots,
        showLine: false,
        clip: false,
        pointRadius: crowded ? 1.2 : 2,
        pointHoverRadius: crowded ? 1.2 : 2,
        pointBackgroundColor: dotColor,
        pointHoverBackgroundColor: dotColor,
        pointBorderWidth: 0,
        pointHoverBorderWidth: 0,
        order: 1,
      },
    ];
    state.readoutData.weight = { mode: 'dose' };
    showDoseReadout(null);
    canvas.setAttribute('aria-label', window.GWDoseTrend.headline(trend).aria);
    chart.update(updateMode);
  }

  function clearDose() {
    if (doseWait) {
      const { finish, timer } = doseWait;
      doseWait = null;
      clearTimeout(timer);
      finish();
    }
    state.dose.trend = null;
    state.dose.known = false;
    state.pickedMode = null;
    return syncDoseView();
  }

  function handleDoseReady({ trend = null, reason = '' } = {}) {
    let changed;
    if (reason === 'locked') {
      changed = clearDose();
    } else {
      state.dose.trend = reason === 'ready' ? trend : null;
      state.dose.known = true;
      changed = syncDoseView();
      endDoseWait();
    }
    // 첫 차트를 그리는 중이면 drawCharts가 이어서 그린다. 잠갔을 때는 용량이 한 화면이라도 남지 않게 바로 그린다.
    if (appRoot.dataset.chart !== 'drawn' || !(changed || state.chartMode === 'dose')) return;
    if (reason === 'locked') renderNow('weight', 'none');
    else queueCharts(['weight'], { mode: 'none' });
  }

  // private-log.js가 먼저 보내도 놓치지 않게 스크립트를 읽는 즉시 듣는다.
  window.addEventListener('garmin-weight:dose-ready', (event) => handleDoseReady(event.detail || {}));
  // ====================== 용량별 보기 끝 ======================

  // ====================== CHART 2: 체성분 2라인 (골격근 vs 체지방) ======================
  function rawBodyCompSeriesFrom(s) {
    const raw = s?.series?.bodyComposition;
    if (Array.isArray(raw) && raw.length) return raw;
    // 이전 요약 호환: muscleMass만 있는 경우
    return (s?.series?.muscleMass || [])
      .filter((p) => Number.isFinite(p?.valueKg))
      .map((p) => ({ date: p.date, muscleMassKg: p.valueKg, bodyFatKg: null, bodyFatPercent: null, estimated: false }));
  }

  function isBodyCompCalibrated() {
    return Boolean(state.inbody.calibrated?.calibrated && state.bodyCompMode === 'calibrated');
  }

  function activeBodyCompSeries(s) {
    if (isBodyCompCalibrated()) return state.inbody.calibrated.series;
    return rawBodyCompSeriesFrom(s);
  }

  function syncBodyCompModeUi() {
    const toggle = el('bodyCompModeToggle');
    const hasCalibrated = Boolean(state.inbody.calibrated?.calibrated);
    if (toggle) toggle.hidden = !hasCalibrated;
    document.querySelectorAll('.seg-btn[data-bodycomp-mode]').forEach((btn) => {
      const active = btn.dataset.bodycompMode === state.bodyCompMode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function recomputeBodyComp() {
    if (state.summary && state.inbody.records.length) {
      state.inbody.calibrated = calibrateBodyComposition(
        rawBodyCompSeriesFrom(state.summary),
        state.inbody.records,
        { ewmaSeries: state.summary.series?.ewma, dailySeries: state.summary.series?.daily },
      );
    } else {
      state.inbody.calibrated = null;
    }
    syncBodyCompModeUi();
  }

  function clearInbody() {
    state.inbody.records = [];
    state.inbody.calibrated = null;
    state.bodyCompMode = 'calibrated';
    syncBodyCompModeUi();
  }

  function renderBodyCompMetrics(s) {
    if (!s) return;
    const current = s.current || {};
    const calibrated = isBodyCompCalibrated();
    const metrics = calibrated
      ? summarizeBodyComposition(state.inbody.calibrated.series, state.inbody.calibrated.records, current)
      : {
        muscleMassKg: current.muscleMassKg,
        muscleMassDelta30d: current.muscleMassDelta30d,
        bodyFatKg: Number.isFinite(current.bodyFatKg)
          ? current.bodyFatKg
          : (Number.isFinite(current.weightKg) && Number.isFinite(current.bodyFatPercent)
            ? Math.round((current.weightKg * current.bodyFatPercent / 100) * 10) / 10
            : null),
        bodyFatKgDelta30d: current.bodyFatKgDelta30d,
        bodyFatPercent: current.bodyFatPercent,
        bodyFatDelta30d: current.bodyFatDelta30d,
        visceralFat: current.visceralFat,
      };

    setText('muscleMass', Number.isFinite(metrics.muscleMassKg) ? metrics.muscleMassKg.toFixed(1) : '–');
    setText('muscleMassDelta', Number.isFinite(metrics.muscleMassDelta30d)
      ? `${fmtSignedKg(metrics.muscleMassDelta30d)} · 30일 대비` : '');

    setText('bodyFatKg', Number.isFinite(metrics.bodyFatKg) ? metrics.bodyFatKg.toFixed(1) : '–');
    setText('bodyFatKgDelta', Number.isFinite(metrics.bodyFatKgDelta30d)
      ? `${fmtSignedKg(metrics.bodyFatKgDelta30d)} · 30일 대비` : '');

    setText('bodyFat', Number.isFinite(metrics.bodyFatPercent) ? metrics.bodyFatPercent.toFixed(1) : '–');
    setText('bodyFatDelta', Number.isFinite(metrics.bodyFatDelta30d)
      ? `${metrics.bodyFatDelta30d > 0 ? '+' : metrics.bodyFatDelta30d < 0 ? '−' : '±'}${Math.abs(metrics.bodyFatDelta30d).toFixed(1)}%p · 30일 대비` : '');

    setText('visceralFat', Number.isFinite(metrics.visceralFat) ? String(metrics.visceralFat) : '–');
  }

  function handleInbodyReady({ records = [], reason = '' } = {}) {
    if (reason === 'locked') {
      clearInbody();
    } else {
      state.inbody.records = reason === 'ready' && Array.isArray(records) ? records : [];
      recomputeBodyComp();
    }
    if (!state.summary) return;
    renderBodyCompMetrics(state.summary);
    renderLossBreakdown();
    if (appRoot.dataset.chart !== 'drawn') return;
    if (reason === 'locked') renderNow('bodyComp', 'none');
    else queueCharts(['bodyComp'], { mode: 'none' });
  }

  window.addEventListener('garmin-weight:inbody-ready', (event) => handleInbodyReady(event.detail || {}));

  function renderBodyCompReadoutAt(dayKey) {
    const info = state.readoutData.bodyComp;
    if (!info || !info.days.length) {
      renderReadoutBar('bodyCompReadout', '', []);
      return;
    }
    const chosen = nearestDay(info.days, dayKey);
    const rec = info.byDay.get(chosen);
    if (!rec) return;
    const items = [];
    if (Number.isFinite(rec.muscleMassKg)) items.push({ label: '골격근', value: `${rec.muscleMassKg.toFixed(1)} kg`, tone: 'primary' });
    if (Number.isFinite(rec.bodyFatKg)) items.push({ label: '체지방', value: `${rec.bodyFatKg.toFixed(1)} kg`, tone: 'fat' });
    if (rec.inbodyAnchor) items.push({ label: '', value: '인바디 측정', tone: 'primary' });
    else if (rec.source === 'calibrated') items.push({ label: '', value: '인바디 보정', tone: 'neutral' });
    if (rec.estimated) items.push({ label: '', value: '추정', tone: 'guard' });
    renderReadoutBar('bodyCompReadout', fmtDate(rec.date, referenceDate()), items);
  }

  function renderBodyCompChart(updateMode) {
    const canvas = el('bodyCompChart');
    if (!canvas || !window.Chart || !state.summary) return;
    const s = state.summary;
    const calibrated = isBodyCompCalibrated();
    const full = activeBodyCompSeries(s);
    const scoped = sliceByRange(full, state.range, referenceDate());
    const valid = scoped.filter((p) => Number.isFinite(p.muscleMassKg) || Number.isFinite(p.bodyFatKg));

    const anchorLegend = el('bodyCompAnchorLegend');
    if (anchorLegend) anchorLegend.hidden = !calibrated;

    const calBadge = el('bodyCompCalibratedBadge');
    if (calBadge) {
      calBadge.textContent = calibrated ? `인바디 ${state.inbody.calibrated.meta.usedCount}회 보정` : '';
      calBadge.hidden = !(calibrated && valid.length > 0);
    }
    const estBadge = el('bodyCompEstimatedBadge');
    if (estBadge) {
      // 보정 시계열에서는 인바디를 잰 날이 추정일이 아니므로 보이는 날만 본다.
      const hasEstimated = valid.some((p) => Boolean(p.estimated)) || (!calibrated && Boolean(s.bodyCompositionMeta?.hasEstimated));
      estBadge.hidden = !(valid.length > 0 && hasEstimated);
    }

    if (!valid.length) {
      setNotice('bodyCompNotice', '표시할 체성분 기록이 아직 없습니다.');
      renderReadoutBar('bodyCompReadout', '', []);
      return;
    }
    setNotice('bodyCompNotice', '');

    const musclePts = valid
      .filter((p) => Number.isFinite(p.muscleMassKg))
      .map((p) => ({
        x: dayNumber(p.date),
        y: p.muscleMassKg,
        estimated: Boolean(p.estimated),
        inbodyAnchor: Boolean(p.inbodyAnchor),
        source: p.source || 'garmin',
      }));
    const fatPts = valid
      .filter((p) => Number.isFinite(p.bodyFatKg))
      .map((p) => ({
        x: dayNumber(p.date),
        y: p.bodyFatKg,
        estimated: Boolean(p.estimated),
        inbodyAnchor: Boolean(p.inbodyAnchor),
        source: p.source || 'garmin',
      }));

    const noAnim = prefersReducedMotion();
    if (!state.charts.bodyComp) {
      state.charts.bodyComp = new Chart(canvas, {
        type: 'line',
        data: { datasets: [] },
        plugins: [crosshairPlugin],
        options: {
          responsive: true,
          maintainAspectRatio: false,
          ...(noAnim ? { animation: false } : {}),
          interaction: { mode: 'nearest', axis: 'x', intersect: false },
          plugins: {
            legend: { display: false },
            tooltip: { enabled: false },
          },
          scales: {
            x: dateAxisOptions({ maxTicks: 6, spacingPx: 64 }),
            yMuscle: {
              type: 'linear',
              position: 'left',
              display: true,
              grid: { display: false },
              border: { display: false },
              ticks: { color: THEME.primary, font: { size: 11, weight: 500 }, maxTicksLimit: 4 },
            },
            yFat: {
              type: 'linear',
              position: 'right',
              display: true,
              grid: { display: false },
              border: { display: false },
              ticks: { color: THEME.fatText, font: { size: 11, weight: 500 }, maxTicksLimit: 4 },
            },
          },
        },
      });
      bindChartScrub(
        canvas,
        () => state.charts.bodyComp,
        (elem, ch) => {
          const raw = ch.data.datasets[elem.datasetIndex]?.data?.[elem.index];
          renderBodyCompReadoutAt(raw?.x ?? null);
        },
        () => renderBodyCompReadoutAt(null),
      );
    }

    const isDashedSeg = (ctx) => {
      if (calibrated) {
        return (ctx.p0?.raw?.source === 'garmin' && ctx.p0?.raw?.estimated)
          || (ctx.p1?.raw?.source === 'garmin' && ctx.p1?.raw?.estimated);
      }
      return Boolean(ctx.p0?.raw?.estimated || ctx.p1?.raw?.estimated);
    };

    const datasets = [];
    if (musclePts.length) {
      datasets.push({
        label: '골격근량',
        data: musclePts,
        yAxisID: 'yMuscle',
        borderColor: THEME.primary,
        borderWidth: 2.5,
        tension: 0.3,
        spanGaps: true,
        fill: false,
        pointRadius: (ctx) => (calibrated ? (ctx.raw?.inbodyAnchor ? 5 : 0) : (ctx.raw?.estimated ? 0 : 2.5)),
        pointHoverRadius: (ctx) => (ctx.raw?.inbodyAnchor ? 6 : 4),
        pointBackgroundColor: THEME.primary,
        pointBorderColor: '#FFFFFF',
        pointBorderWidth: (ctx) => (ctx.raw?.inbodyAnchor ? 2 : 0),
        segment: {
          borderDash: (ctx) => (isDashedSeg(ctx) ? [5, 4] : undefined),
          borderColor: (ctx) => (isDashedSeg(ctx) ? 'rgba(109, 40, 217, 0.48)' : undefined),
        },
      });
    }
    if (fatPts.length) {
      datasets.push({
        label: '체지방량',
        data: fatPts,
        yAxisID: 'yFat',
        borderColor: THEME.fat,
        borderWidth: 2.5,
        tension: 0.3,
        spanGaps: true,
        fill: false,
        pointRadius: (ctx) => (calibrated ? (ctx.raw?.inbodyAnchor ? 5 : 0) : (ctx.raw?.estimated ? 0 : 2.5)),
        pointHoverRadius: (ctx) => (ctx.raw?.inbodyAnchor ? 6 : 4),
        pointBackgroundColor: THEME.fat,
        pointBorderColor: '#FFFFFF',
        pointBorderWidth: (ctx) => (ctx.raw?.inbodyAnchor ? 2 : 0),
        segment: {
          borderDash: (ctx) => (isDashedSeg(ctx) ? [5, 4] : undefined),
          borderColor: (ctx) => (isDashedSeg(ctx) ? 'rgba(232, 93, 136, 0.5)' : undefined),
        },
      });
    }

    const allDays = valid.map((p) => dayNumber(p.date));
    let minX = Math.min(...allDays);
    let maxX = Math.max(...allDays);
    if (maxX - minX < 1) { minX -= 1; maxX += 1; }

    const chart = state.charts.bodyComp;
    chart.options.scales.x.min = minX;
    chart.options.scales.x.max = maxX;
    chart.options.scales.yMuscle.display = musclePts.length > 0;
    chart.options.scales.yFat.display = fatPts.length > 0;
    chart.data.datasets = datasets;

    const byDay = new Map(valid.map((p) => [dayNumber(p.date), p]));
    const days = [...byDay.keys()].sort((a, b) => a - b);
    state.readoutData.bodyComp = { byDay, days };
    renderBodyCompReadoutAt(days[days.length - 1]);
    const modeLabel = calibrated ? '인바디 보정' : 'Garmin 그대로';
    chart.canvas.setAttribute('aria-label', `골격근량과 체지방량 변화 차트 (${modeLabel}), ${fmtRangeLabel(state.range)}`);
    chart.update(updateMode);
  }

  // ====================== CHART 3: 예상 체중 (시나리오) ======================
  const SCENARIO_LABELS = { optimistic: '낙관', base: '기본', conservative: '신중' };
  function renderForecastReadoutAt(dayKey) {
    const info = state.readoutData.forecast;
    if (!info || !info.days.length) {
      renderReadoutBar('forecastChartReadout', '', []);
      return;
    }
    const chosen = nearestDay(info.days, dayKey);
    const rec = info.byDay.get(chosen);
    if (!rec) return;
    const items = [];
    if (Number.isFinite(rec.pred)) {
      items.push({ label: '예상', value: `${rec.pred.toFixed(1)} kg`, tone: 'primary' });
      if (Number.isFinite(rec.lower) && Number.isFinite(rec.upper) && rec.upper - rec.lower >= 0.05) {
        items.push({ label: '예상 범위(80%)', value: `${rec.lower.toFixed(1)}~${rec.upper.toFixed(1)} kg` });
      }
    } else if (Number.isFinite(rec.ewma)) {
      items.push({ label: '추세', value: `${rec.ewma.toFixed(1)} kg`, tone: 'primary' });
    }
    renderReadoutBar('forecastChartReadout', fmtDate(dayIso(chosen), referenceDate()), items);
  }

  function renderForecastChart(updateMode) {
    const canvas = el('forecastChart');
    if (!canvas || !window.Chart || !state.summary) return;
    const s = state.summary;
    const cfg = state.config;
    const predPoints = scenarioSeries(s, state.scenario).filter((p) => Number.isFinite(p.valueKg));
    if (!predPoints.length) {
      setNotice('forecastChartNotice', '체중 기록이 쌓이면 예상 체중 곡선을 표시합니다.');
      renderReadoutBar('forecastChartReadout', '', []);
      return;
    }
    setNotice('forecastChartNotice', '');

    const recentEwma = toXY(sliceByRange(s.series?.ewma || [], 28));
    const band = predPoints.filter((p) => Number.isFinite(p.upper80) && Number.isFinite(p.lower80));
    const goalLines = chartGoalLines(s, cfg);
    const noAnim = prefersReducedMotion();

    if (!state.charts.forecast) {
      state.charts.forecast = new Chart(canvas, {
        type: 'line',
        data: { datasets: [] },
        plugins: [targetLinePlugin, crosshairPlugin],
        options: {
          responsive: true,
          maintainAspectRatio: false,
          ...(noAnim ? { animation: false } : {}),
          interaction: { mode: 'nearest', axis: 'x', intersect: false },
          plugins: {
            legend: { display: false },
            tooltip: { enabled: false },
            targetLine: { value: null, lines: [] },
          },
          scales: {
            x: dateAxisOptions({ maxTicks: 6, spacingPx: 64 }),
            y: {
              grid: { display: false },
              border: { display: false },
              ticks: { color: THEME.tick, font: { size: 11, weight: 500 }, maxTicksLimit: 5 },
            },
          },
        },
      });
      bindChartScrub(
        canvas,
        () => state.charts.forecast,
        (elem, ch) => {
          const raw = ch.data.datasets[elem.datasetIndex]?.data?.[elem.index];
          renderForecastReadoutAt(raw?.x ?? null);
        },
        () => renderForecastReadoutAt(null),
      );
    }

    const datasets = [
      ...ciBandDatasets(band, 3),
      {
        label: '최근 추세',
        data: recentEwma,
        borderColor: THEME.primary,
        borderWidth: 2.5,
        pointRadius: 0,
        pointHoverRadius: 3.5,
        tension: 0.3,
        spanGaps: true,
        fill: false,
        order: 1,
      },
      {
        label: '예상 체중',
        data: predPoints.map((p) => ({ x: dayNumber(p.date), y: p.valueKg, lower: p.lower80, upper: p.upper80 })),
        borderColor: THEME.primary,
        borderWidth: 2,
        borderDash: [5, 4],
        pointRadius: (ctx) => (ctx.dataIndex === predPoints.length - 1 ? 4 : 0),
        pointBackgroundColor: THEME.primary,
        pointHoverRadius: 4.5,
        tension: 0.25,
        spanGaps: true,
        fill: false,
        order: 0,
      },
    ];

    const allDays = datasets.flatMap((ds) => ds.data.map((pt) => pt.x));
    let minX = Math.min(...allDays);
    let maxX = Math.max(...allDays);
    if (maxX - minX < 1) { minX -= 1; maxX += 1; }

    const chart = state.charts.forecast;
    chart.options.plugins.targetLine.value = goalLines[0]?.value ?? null;
    chart.options.plugins.targetLine.lines = goalLines;
    chart.options.scales.x.min = minX;
    chart.options.scales.x.max = maxX;
    chart.data.datasets = datasets;

    const byDay = new Map();
    recentEwma.forEach((pt) => byDay.set(pt.x, { ewma: pt.y }));
    predPoints.forEach((pt) => byDay.set(dayNumber(pt.date), { pred: pt.valueKg, lower: pt.lower80, upper: pt.upper80 }));
    const days = [...byDay.keys()].sort((a, b) => a - b);
    state.readoutData.forecast = { byDay, days };
    renderForecastReadoutAt(days[days.length - 1]);
    chart.canvas.setAttribute('aria-label', `예상 체중 차트, ${SCENARIO_LABELS[state.scenario] || SCENARIO_LABELS.base}`);
    chart.update(updateMode);
  }

  const CHART_RENDERERS = { weight: renderWeightChart, bodyComp: renderBodyCompChart, forecast: renderForecastChart };

  // 요약, 메모, 인바디, 글꼴이 잇달아 오면 그리기를 모아 다음 화면에서 차트마다 한 번만 그린다.
  // 그릴 때의 state를 읽으므로 늘 최신이다. 사용자가 누른 것은 모으지 않고 renderNow로 바로 그린다.
  const chartQueue = new Map(); // 차트 이름 → { redraw, mode }. redraw가 거짓이면 자료는 그대로 두고 다시 칠하기만 한다.
  let chartFrame = 0;
  let chartsDone = false; // 이번에 다 그리면 data-chart를 drawn으로 바꾼다.

  function queueCharts(names, { redraw = true, mode, done = false } = {}) {
    names.forEach((name) => {
      const waiting = chartQueue.get(name);
      // 움직이며 그리라는 요청(mode 없음)이 하나라도 있으면 그것을 따른다.
      const keep = !waiting?.redraw || (redraw && mode === undefined);
      chartQueue.set(name, redraw && keep ? { redraw, mode } : waiting || { redraw, mode });
    });
    if (done) chartsDone = true;
    // 숨은 탭에서는 다음 화면이 오지 않으므로 바로 그린다.
    if (document.visibilityState === 'hidden') flushCharts();
    else if (!chartFrame) chartFrame = requestAnimationFrame(flushCharts);
  }

  function dropQueuedCharts() {
    cancelAnimationFrame(chartFrame);
    chartFrame = 0;
    chartQueue.clear();
    chartsDone = false;
  }

  function flushCharts() {
    const jobs = [...chartQueue];
    const done = chartsDone;
    dropQueuedCharts();
    if (!state.summary) return;
    try {
      jobs.forEach(([name, { redraw, mode }]) => {
        if (redraw) CHART_RENDERERS[name](mode);
        else state.charts[name]?.update('none');
      });
      if (done) appRoot.dataset.chart = 'drawn';
    } catch (err) {
      chartFailed(err);
    }
  }

  function renderNow(name, mode) {
    chartQueue.delete(name);
    CHART_RENDERERS[name](mode);
  }

  function chartFailed(err) {
    setNotice('chartNotice', '차트를 그리지 못했습니다.');
    console.error('[garmin-weight chart]', err);
  }

  document.addEventListener('visibilitychange', () => { if (chartQueue.size) flushCharts(); });

  // private-log.js가 일별 차트 위의 표시(용량 띠, 인바디 선)를 바꿨다. 다른 보기에는 표시가 없다. 잠근 것이면 바로 지운다.
  window.addEventListener('garmin-weight:marks-changed', (event) => {
    if (!state.charts.weight || state.chartMode !== 'daily') return;
    if (event.detail?.now) state.charts.weight.update('none');
    else queueCharts(['weight'], { redraw: false });
  });

  // ====================== CONTROLS & SHORTCUTS ======================
  function bindControls() {
    // 용량별 / 주간 / 일별·예측 토글. 지금 탭을 다시 눌러도 고른 것으로 기억한다.
    document.querySelectorAll('.seg-btn[data-chart-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.pickedMode = btn.dataset.chartMode;
        if (syncDoseView()) renderNow('weight', 'none');
      });
    });

    // 기간 필터 필(1개월=30, 3개월=90, 6개월=180, 전체=all) -> 체중·체성분·감량 구성 동기화
    document.querySelectorAll('.pill-btn[data-range]').forEach((btn) => {
      btn.addEventListener('click', () => {
        // 주간·일별을 보며 기간을 고르면 그 탭을 고른 것이다. 늦게 온 메모가 화면을 바꾸지 않는다.
        if (state.summary && state.chartMode !== 'dose' && !doseWait?.active) state.pickedMode = state.chartMode;
        state.range = btn.dataset.range === 'all' ? 'all' : parseInt(btn.dataset.range, 10);
        document.querySelectorAll('.pill-btn[data-range]').forEach((b) => {
          b.classList.toggle('is-active', b === btn);
          b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
        });
        renderLossBreakdown();
        if (state.chartMode !== 'dose') renderNow('weight');
        renderNow('bodyComp');
      });
    });

    // 체성분 기준 토글(인바디 보정 / Garmin 원본) -> 핵심 수치·감량 구성·차트 동기화
    document.querySelectorAll('.seg-btn[data-bodycomp-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.bodycompMode === 'raw' ? 'raw' : 'calibrated';
        if (state.bodyCompMode === next) return;
        state.bodyCompMode = next;
        syncBodyCompModeUi();
        if (state.summary) {
          renderBodyCompMetrics(state.summary);
          renderLossBreakdown();
        }
        renderNow('bodyComp', 'none');
      });
    });

    // 시나리오 헤더 토글(낙관·기본·신중) -> 즉시 반영
    document.querySelectorAll('.scenario[data-scenario]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.scenario = btn.dataset.scenario;
        document.querySelectorAll('.scenario[data-scenario]').forEach((b) => {
          b.classList.toggle('is-active', b === btn);
          b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
        });
        if (state.summary) renderScenarioSummary(state.summary);
        renderNow('forecast', 'none');
        if (state.chartMode === 'daily') renderNow('weight', 'none');
      });
    });

    el('reloadBtn')?.addEventListener('click', () => load());

    document.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target.closest?.('textarea, select, [contenteditable], input:not([type="checkbox"]):not([type="radio"])')) return;
      if (appRoot.dataset.state === 'locked') return;
      if (e.key === 'r' || e.key === 'R') {
        if (!appRoot.dataset.busy) load();
        return;
      }
      if (e.key === '1') document.querySelector('.pill-btn[data-range="30"]')?.click();
      if (e.key === '2') document.querySelector('.pill-btn[data-range="90"]')?.click();
      if (e.key === '3') document.querySelector('.pill-btn[data-range="180"]')?.click();
      if (e.key === '4') document.querySelector('.pill-btn[data-range="all"]')?.click();
    });
  }

  // ====================== SYNC PILL & CHART CDN LOADER ======================
  // .sync-extra로 감싼 글자는 휴대폰에서 숨긴다(style.css). 앞말(.sync-prefix)은 화면에서만 숨긴다.
  // covWarn: 측정률이 낮아서만 노란색이다. 까닭이 보이도록 휴대폰에서도 측정률을 쓴다.
  function renderSyncPill({ prefix = '', text, cov = '', covWarn = false, extra = '', warn = false, title = '' }) {
    const pill = el('lastSync');
    const host = pill?.querySelector('.sync-text');
    if (!pill || !host) return;
    pill.dataset.tone = warn ? 'warn' : '';
    const dot = makeEl('span', 'sync-dot');
    dot.dataset.tone = warn ? 'warn' : '';
    const main = makeEl('span', 'sync-main');
    if (prefix) main.append(makeEl('span', 'sync-extra sync-prefix', prefix));
    main.append(text);
    const nodes = [dot, main];
    if (cov) nodes.push(makeEl('span', covWarn ? 'sync-cov' : 'sync-cov sync-extra', cov));
    if (extra) nodes.push(document.createTextNode(extra));
    host.replaceChildren(...nodes);
    // 경고 문구가 붙어 길어지면 휴대폰에서는 제목과 버튼 아래 줄로 내린다.
    const topbar = pill.closest('.topbar');
    if (topbar) topbar.dataset.sync = extra || covWarn || text.length > 20 ? 'long' : '';
    if (title) pill.title = title;
    else pill.removeAttribute('title');
  }

  function updateSyncStatus(s, { offlineCopy = false } = {}) {
    const sync = s.sync || null;
    const syncStamp = sync?.lastSuccessAt || s.generatedAt;
    const syncAt = syncStamp ? new Date(syncStamp) : null;
    const syncAgeHours = syncAt && Number.isFinite(syncAt.getTime()) ? (Date.now() - syncAt.getTime()) / 3600000 : null;
    const syncLate = syncAgeHours != null && syncAgeHours > SYNC_LATE_HOURS;
    const failedEndpoints = Array.isArray(sync?.failedEndpoints) ? sync.failedEndpoints : [];
    const failedItems = endpointLabels(failedEndpoints);
    const cov = s.coverage;
    const daysSince = measurementAgeDays(cov);
    const stale = Number.isFinite(daysSince) && daysSince >= STALE_MEASUREMENT_DAYS;
    const lowCoverage = cov && cov.last30Pct < 70;
    const syncText = syncAgeHours != null
      ? syncAt.toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      : '불러옴';
    const notes = [];
    if (offlineCopy) notes.push('최신 기록을 불러오지 못해 이 기기에 저장된 마지막 내용을 보여 줍니다.');
    if (syncLate) notes.push(`마지막 동기화 뒤 ${Math.floor(syncAgeHours)}시간이 지났습니다.`);
    if (failedItems.length) notes.push(`일부 항목을 받지 못했습니다: ${failedItems.join(', ')} (${failedEndpoints.join(', ')})`);
    if (stale) notes.push(`마지막 측정 뒤 ${Math.round(daysSince)}일째 새 측정이 없습니다.`);

    const otherWarn = Boolean(syncLate || stale || offlineCopy || failedItems.length);
    renderSyncPill({
      prefix: syncAgeHours != null ? '동기화 ' : '',
      text: syncText,
      cov: cov ? ` · 측정 ${cov.last30Measured}/${cov.last30Total}일` : '',
      covWarn: Boolean(lowCoverage && !otherWarn),
      extra: (offlineCopy ? ' · 저장된 기록 표시 중' : '')
        + (syncLate ? ` · ${Math.floor(syncAgeHours)}시간째 동기화 안 됨` : '')
        + (failedItems.length ? ` · 일부 실패(${failedItems.join(', ')})` : '')
        + (stale ? ` · 마지막 측정 ${Math.round(daysSince)}일 전` : ''),
      warn: Boolean(otherWarn || lowCoverage),
      title: notes.join(' '),
    });
  }

  function chartLibrary() {
    if (window.Chart) return Promise.resolve(true);
    let script = el('chartLib');
    if (!script) return Promise.resolve(false);
    if (script.dataset.failed) {
      const fresh = document.createElement('script');
      fresh.id = script.id;
      fresh.async = true;
      fresh.integrity = script.integrity;
      fresh.crossOrigin = script.crossOrigin;
      fresh.src = script.src;
      script.replaceWith(fresh);
      script = fresh;
    }
    return new Promise((resolve) => {
      const settle = (ok) => {
        script.removeEventListener('load', onLoad);
        script.removeEventListener('error', onError);
        if (!ok) script.dataset.failed = 'true';
        resolve(ok);
      };
      const onLoad = () => settle(Boolean(window.Chart));
      const onError = () => settle(false);
      script.addEventListener('load', onLoad);
      script.addEventListener('error', onError);
    });
  }

  let chartRequest = 0;
  async function drawCharts() {
    const request = ++chartRequest;
    dropQueuedCharts(); // 아래에서 모두 다시 그린다.
    const hasWeights = (state.summary?.series?.daily || []).some((p) => Number.isFinite(p.valueKg));
    if (!hasWeights) {
      setNotice('chartNotice', '표시할 체중 기록이 아직 없습니다.');
      setNotice('bodyCompNotice', '표시할 체성분 기록이 아직 없습니다.');
      setNotice('forecastChartNotice', '체중 기록이 쌓이면 예상 체중 곡선을 표시합니다.');
      appRoot.dataset.chart = 'empty';
      return;
    }
    // 잠금이 풀린 채 열리면 용량 결과를 잠깐 기다린다. 주간이 보였다가 용량별로 바뀌지 않게 하려는 것이다.
    const doseSettled = waitForDose();
    syncDoseView();
    if (!window.Chart || doseWait?.active) {
      appRoot.dataset.chart = 'loading';
      setNotice('chartNotice', '차트를 불러오는 중입니다.');
      const [ok] = await Promise.all([chartLibrary(), doseSettled]);
      if (request !== chartRequest) return;
      if (!ok) {
        setNotice('chartNotice', '차트를 불러오지 못했습니다. 숫자는 최신입니다.');
        setNotice('bodyCompNotice', '차트를 불러오지 못했습니다.');
        setNotice('forecastChartNotice', '차트를 불러오지 못했습니다.');
        appRoot.dataset.chart = 'unavailable';
        return;
      }
    }
    queueCharts(Object.keys(CHART_RENDERERS), { done: true });
  }

  function requestCharts() {
    drawCharts().catch(chartFailed);
  }

  // ====================== LOCK GATE & ENCRYPTED SWR ======================
  function destroyAllCharts() {
    Object.keys(state.charts).forEach((key) => {
      if (state.charts[key]) {
        state.charts[key].destroy();
        state.charts[key] = null;
      }
    });
  }

  // 잠그면 화면 안의 숫자를 모두 지운다. 숨은 곳과 aria-label, title, 진행 막대까지 자료를 넣기 전 모습으로 되돌린다.
  // 지울 곳을 하나씩 적지 않으므로 새 숫자가 늘어도 빠지지 않는다. 다시 열면 그리는 함수들이 새로 채운다.
  // 버튼(고른 기간·시나리오)은 그대로 둔다. 비공개 기록의 카드들은 private-log.js가 지운다.
  const blankPage = (() => {
    const skip = 'button, svg, #privateBrief, #inbodyPanel, #privateLog';
    const nodes = [...appRoot.querySelectorAll('.topbar, .topbar *, main, main *, .foot, .foot *')].filter((node) => !node.closest(skip));
    const isValue = (name) => /^(aria-|data-)|^(title|style|class|hidden)$/.test(name);
    // 차트 아래 설명은 펼친 것도 접는다. 다른 접는 칸은 고른 버튼처럼 둔다.
    const isHelpValue = (name) => name === 'open' || isValue(name);
    return nodes.map((node) => {
      // 캔버스의 크기와 표식은 Chart.js와 bindChartScrub의 것이다. 설명만 되돌린다.
      const owns = node.tagName === 'CANVAS' ? (name) => name === 'aria-label' : node.id === 'limitedHelp' ? isHelpValue : isValue;
      return {
        node,
        owns,
        attributes: new Map([...node.attributes].filter(({ name }) => owns(name)).map(({ name, value }) => [name, value])),
        children: [...node.childNodes].map((child) => [child, child.nodeType === Node.TEXT_NODE ? child.data : null]),
      };
    });
  })();

  function clearPage() {
    Object.keys(state.readoutData).forEach((key) => { state.readoutData[key] = null; });
    blankPage.forEach(({ node, owns, attributes, children }) => {
      [...node.attributes].forEach(({ name }) => { if (owns(name) && !attributes.has(name)) node.removeAttribute(name); });
      attributes.forEach((value, name) => { if (node.getAttribute(name) !== value) node.setAttribute(name, value); });
      children.forEach(([child, text]) => { if (text !== null && child.data !== text) child.data = text; });
      const same = node.childNodes.length === children.length && children.every(([child], i) => node.childNodes[i] === child);
      if (!same) node.replaceChildren(...children.map(([child]) => child));
    });
  }

  let lockTicket = 0; // 잠글 때마다 오른다. 받는 사이에 잠갔으면 그 결과를 버린다.
  function showLockedGate(error) {
    lockTicket += 1;
    chartRequest += 1; // 기다리던 그리기를 버린다.
    dropQueuedCharts();
    destroyAllCharts();
    clearDose(); // 옮겨 둔 기간 버튼을 제자리에 돌려놓은 뒤에 화면을 비운다.
    clearInbody();
    clearPage();
    delete el('weightChart')?.dataset.chartMode;
    delete appRoot.dataset.chart;
    state.summary = null;
    state.config = null;
    lastFingerprint = null;
    delete appRoot.dataset.loadedOnce;
    appRoot.dataset.state = 'locked';
    const lockBtn = el('vaultLockBtn');
    if (lockBtn) lockBtn.hidden = true;
    const wrap = el('vaultGateWrap');
    const gate = el('vaultGate');
    const gateEntry = el('vaultGateEntry');
    if (wrap) wrap.hidden = false;
    if (gate) gate.hidden = false;
    if (gateEntry && window.Vault) {
      const code = error && error.code;
      const msg = code === 'stale' ? window.Vault.message(error)
        : code === 'expired' ? '만료되었습니다. 코드를 다시 넣어 주세요.' : '';
      if (!gateMounted) {
        gateMounted = true;
        window.Vault.mountEntry(gateEntry, { message: msg, onUnlocked: () => { gateMounted = false; load(); } });
      }
    }
    // 만료와 키 교체는 vault:change 없이 올 수 있다. private-log.js가 비공개 기록을 지우게 알린다.
    window.dispatchEvent(new CustomEvent('garmin-weight:locked'));
  }

  function hideLockedGate() {
    gateMounted = false;
    const wrap = el('vaultGateWrap');
    const gate = el('vaultGate');
    const gateEntry = el('vaultGateEntry');
    if (wrap) wrap.hidden = true;
    if (gate) gate.hidden = true;
    if (gateEntry) gateEntry.replaceChildren();
    const lockBtn = el('vaultLockBtn');
    if (lockBtn) lockBtn.hidden = !(encryptedMode && window.Vault && window.Vault.isUnlocked('me'));
  }

  async function unwrapIfEncrypted(raw, siteName) {
    if (!isVaultEnvelope(raw)) return raw;
    encryptedMode = true;
    if (!window.Vault) throw new Error('vault module missing');
    return window.Vault.decryptEnvelope(raw, siteName);
  }

  // Encrypted SWR: 평문을 localStorage에 저장하지 않고 Cache API(gw-data-v2)의 암호문만 메모리에서 복호화한다.
  async function readCachedEncryptedPair() {
    if (typeof caches === 'undefined') return null;
    try {
      const cache = await caches.open(DATA_CACHE);
      const [sumRes, cfgRes] = await Promise.all([
        cache.match(canonicalCacheUrl(SUMMARY_URL)),
        cache.match(canonicalCacheUrl(CONFIG_URL)),
      ]);
      if (!sumRes || !cfgRes || !sumRes.ok || !cfgRes.ok) return null;
      const [sumRaw, cfgRaw] = await Promise.all([sumRes.json(), cfgRes.json()]);
      const needsVault = isVaultEnvelope(sumRaw) || isVaultEnvelope(cfgRaw);
      if (needsVault && (!window.Vault || !window.Vault.isUnlocked('me'))) return null;
      const [summaryObj, configObj] = await Promise.all([
        unwrapIfEncrypted(sumRaw, SUMMARY_SITE_NAME),
        unwrapIfEncrypted(cfgRaw, CONFIG_SITE_NAME),
      ]);
      return {
        summary: summaryObj,
        config: configObj,
        fingerprint: payloadFingerprint(summaryObj, configObj),
      };
    } catch {
      return null;
    }
  }

  // 요약을 다른 스크립트에 알린다. 투약 주차와 다음 투약일은 오늘 날짜로 계산하므로 알린 날짜(KST)를 적어 둔다.
  let announcedDay = null;
  function announceSummary() {
    announcedDay = todayKst();
    window.dispatchEvent(new CustomEvent('garmin-weight:summary-ready', { detail: { summary: state.summary, config: state.config } }));
  }

  // private-log.js가 요약보다 늦게 오면 이 이벤트로 다시 달라고 한다.
  window.addEventListener('garmin-weight:summary-request', () => {
    if (state.summary && appRoot.dataset.state !== 'locked') announceSummary();
  });

  function applyLoadedData(summaryObj, configObj, { offlineCopy = false, fingerprint = null } = {}) {
    state.summary = summaryObj;
    state.config = configObj;
    lastFingerprint = fingerprint || payloadFingerprint(summaryObj, configObj);
    recomputeBodyComp();
    hideLockedGate();
    renderHero();
    updateSyncStatus(summaryObj, { offlineCopy });
    setText(
      'statusLine',
      `${configObj?.displayName || '체중 트래커'} · 목표 ${fmtKg(finiteNumber(configObj?.targetWeightKg) ?? finiteNumber(summaryObj.goal?.targetWeightKg))} · ${(summaryObj.series?.daily || []).length}일 기록`,
    );
    announceSummary();
    appRoot.dataset.state = 'ready';
    appRoot.dataset.loadedOnce = 'true';
    lastLoadOk = true;
    requestCharts();
  }

  function describeLoadError(err) {
    const status = /\((\d{3})\)/.exec(String(err?.message || ''))?.[1];
    if (status) return `서버 응답 ${status}`;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return '오프라인';
    if (err instanceof SyntaxError) return '기록 형식 오류';
    return '네트워크 오류';
  }

  const REFRESH_AFTER_MS = 10 * 60 * 1000;
  let lastLoadAt = 0;
  let lastLoadOk = false;
  let busyTicket = 0; // 마지막으로 시작한 새로고침. 앞의 것이 늦게 끝나도 버튼을 먼저 풀지 않는다.

  async function load({ background = false, prevFingerprint = null } = {}) {
    const reload = el('reloadBtn');
    const firstLoad = !appRoot.dataset.loadedOnce;
    const ticket = lockTicket;
    const busy = background ? 0 : ++busyTicket;
    if (!background) {
      if (reload) { reload.classList.add('is-spinning'); reload.disabled = true; }
      if (firstLoad) appRoot.dataset.state = 'loading';
      appRoot.dataset.busy = 'true';
    }
    try {
      const [summaryRes, configRes] = await Promise.all([
        // 늘 같은 주소로, 바뀌었는지 서버에 묻는다(no-cache). 그대로면 304라 본문을 다시 받지 않고, 바뀌었으면 바로 새것이 온다.
        fetch(SUMMARY_URL, { cache: 'no-cache' }),
        fetch(CONFIG_URL, { cache: 'no-cache' }),
      ]);
      if (!summaryRes.ok) throw new Error(`summary.json (${summaryRes.status})`);
      if (!configRes.ok) throw new Error(`config.json (${configRes.status})`);
      const offlineCopy = summaryRes.headers.get('X-GW-From-Cache') === '1';
      const [summaryRaw, configRaw] = await Promise.all([summaryRes.json(), configRes.json()]);

      let nextSummary;
      let nextConfig;
      try {
        nextSummary = await unwrapIfEncrypted(summaryRaw, SUMMARY_SITE_NAME);
        nextConfig = await unwrapIfEncrypted(configRaw, CONFIG_SITE_NAME);
      } catch (err) {
        if (ticket !== lockTicket) return;
        if (err && err.name === 'VaultError' && ['locked', 'stale', 'expired'].includes(err.code)) {
          lastLoadOk = false;
          showLockedGate(err);
          return;
        }
        throw err;
      }

      if (ticket !== lockTicket) return;

      const nextFp = payloadFingerprint(nextSummary, nextConfig);
      // 요약이 그대로여도 날짜가 바뀌었으면 다시 그린다.
      if (background && prevFingerprint && nextFp === prevFingerprint && appRoot.dataset.loadedOnce === 'true' && announcedDay === todayKst()) {
        state.summary = nextSummary;
        state.config = nextConfig;
        updateSyncStatus(nextSummary, { offlineCopy });
        lastLoadOk = true;
        return;
      }

      applyLoadedData(nextSummary, nextConfig, { offlineCopy, fingerprint: nextFp });
    } catch (err) {
      if (ticket !== lockTicket) return;
      if (background && appRoot.dataset.loadedOnce === 'true') {
        // 백그라운드 SWR 갱신 실패 시 이미 렌더된 캐시 화면을 유지한다.
        return;
      }
      lastLoadOk = false;
      const why = describeLoadError(err);
      if (firstLoad) {
        appRoot.dataset.state = 'error';
        const badge = el('statusBadge');
        if (badge) { badge.textContent = '불러오지 못함'; badge.className = 'status-badge status-badge--guardrail'; }
        setText('statusReason', `${why} · 다시 불러오기를 눌러 주세요`);
        renderSyncPill({ text: '불러오기 실패', warn: true });
        setText('statusLine', `기록을 불러오지 못했습니다(${why}).`);
      } else {
        renderSyncPill({ text: `새로고침 실패(${why}) · 이전 기록 표시 중`, warn: true });
      }
      console.error('[garmin-weight load]', err);
    } finally {
      lastLoadAt = Date.now();
      if (!background && busy === busyTicket) {
        if (reload) { reload.classList.remove('is-spinning'); reload.disabled = false; }
        delete appRoot.dataset.busy;
      }
    }
  }

  async function boot() {
    if (window.Vault?.ready) {
      try {
        await window.Vault.ready();
      } catch {
        // Vault 초기화 오류는 load()의 복호화 단계에서 처리한다.
      }
    }
    const ticket = lockTicket;
    const cached = await readCachedEncryptedPair();
    if (ticket !== lockTicket) return; // 푸는 사이에 잠갔다. 다시 열면 그때 새로 받는다.
    if (cached) {
      applyLoadedData(cached.summary, cached.config, { offlineCopy: false, fingerprint: cached.fingerprint });
      load({ background: true, prevFingerprint: cached.fingerprint });
      return;
    }
    load();
  }

  function refreshIfStale() {
    if (document.visibilityState !== 'visible' || appRoot.dataset.busy || appRoot.dataset.state === 'locked') return;
    if (!lastLoadOk || Date.now() - lastLoadAt >= REFRESH_AFTER_MS) {
      load({ background: Boolean(appRoot.dataset.loadedOnce), prevFingerprint: lastFingerprint });
    }
  }

  document.addEventListener('visibilitychange', refreshIfStale);
  window.addEventListener('online', () => {
    refreshIfStale();
    if (state.summary && appRoot.dataset.chart === 'unavailable') requestCharts();
  });

  document.fonts?.addEventListener?.('loadingdone', () => {
    queueCharts(Object.keys(state.charts).filter((name) => state.charts[name]), { redraw: false });
  });

  el('vaultLockBtn')?.addEventListener('click', () => {
    window.Vault?.lock();
  });

  window.addEventListener('vault:change', (event) => {
    if (!encryptedMode) return;
    const type = event.detail && event.detail.type;
    if (type === 'lock') {
      gateMounted = false;
      showLockedGate({ code: 'locked' });
    } else if (!event.detail?.local) {
      gateMounted = false;
      load();
    }
  });

  bindControls();
  boot();
})();
