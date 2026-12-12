'use strict';

(() => {
  // Clean Light 디자인 토큰(tokens.css)과 일치하는 차트·상태 색.
  const THEME = {
    primary: '#6D28D9',
    primaryTint: '#F3E8FF',
    primaryFill: 'rgba(109, 40, 217, 0.09)',
    fat: '#E85D88',
    fatText: '#BE185D',
    fatTint: '#FDF2F8',
    otherBar: '#9CA3AF',
    guardrail: '#D97706',
    guardrailText: '#92400E',
    guardrailTint: '#FEF3C7',
    textPrimary: '#14171F',
    textSecondary: '#6B7280',
    bg: '#F7F8FA',
    surface: '#FFFFFF',
    surfaceSubtle: '#F3F4F6',
    border: '#EAECEF',

    // 차트 계열 별칭(하위 호환 + Clean Light 통일)
    actual: '#6B7280',
    actualFill: 'rgba(109, 40, 217, 0.06)',
    actualPoint: '#6D28D9',
    ma7: '#6D28D9',
    ma14: '#9CA3AF',
    predict: '#6D28D9',
    predictFill: 'rgba(109, 40, 217, 0.09)',
    target: '#6B7280',
    muscle: '#6D28D9',
    tick: '#6B7280',
    crosshair: '#EAECEF',
    font: '"Pretendard Variable", Pretendard, system-ui, -apple-system, "Segoe UI", sans-serif',
    grid: 'transparent',
    syncStale: '#D97706',
    syncWarn: '#D97706',
  };

  const fmtKg = (v, d = 1) => (Number.isFinite(v) ? `${v.toFixed(d)} kg` : '–');
  const fmtKgBare = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : '–');

  // 주간 감량률(양수 = 감량)을 체중 변화 방향으로 적는다: 감량은 −(U+2212), 증량은 +.
  // 반올림하면 0인 값은 ±0.00이다.
  function fmtWeekly(lossKg, digits = 2) {
    if (!Number.isFinite(lossKg)) return '–';
    const magnitude = Math.abs(lossKg).toFixed(digits);
    if (Number(magnitude) === 0) return `±${magnitude}`;
    return `${lossKg > 0 ? '−' : '+'}${magnitude}`;
  }

  // 수집 엔드포인트의 화면용 이름(sync.failedEndpoints).
  const ENDPOINT_LABELS = {
    get_stats: '일일 요약',
    get_heart_rates: '심박',
    get_sleep_data: '수면',
    get_body_composition: '체성분',
    get_activities_fordate: '활동',
    get_activities_by_date: '활동',
    get_training_readiness: '훈련 준비도',
    get_training_status: '훈련 상태',
  };
  const endpointLabels = (names) => [...new Set((names || []).map((name) => ENDPOINT_LABELS[name] || String(name)))];

  // 백테스트 모델의 화면용 이름(modelDiagnostics.modelAudit의 키).
  const MODEL_LABELS = {
    current: '운영 · 비율 감쇠',
    legacy_target_decay: '이전 모델 · 목표 수렴',
    ewma_flat: '변화 없음',
    ma7: '최근 7회 평균',
    linreg_28d: '28일 회귀',
    linreg_56d: '56일 회귀',
    linreg_84d: '84일 회귀',
    weighted_linreg_56d: '56일 가중 회귀',
    robust_56d: '56일 강건 회귀',
    kalman: 'Kalman',
  };
  const modelLabel = (name) => MODEL_LABELS[name] || String(name);

  // 오늘 날짜(KST, YYYY-MM-DD). 요약의 날짜가 모두 KST 기준이다.
  const todayKst = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });

  // 마지막 체중 측정 후 지난 날 수. 요약이 센 값과 실제 오늘 기준 중 큰 쪽이다.
  function measurementAgeDays(coverage, today = todayKst()) {
    const fromSummary = coverage?.daysSinceLastMeasurement;
    const last = coverage?.lastMeasurementAt;
    const fromToday = last ? Math.round((Date.parse(today) - Date.parse(last)) / 86400000) : NaN;
    const candidates = [fromSummary, fromToday].filter(Number.isFinite);
    return candidates.length ? Math.max(0, ...candidates) : null;
  }

  const yearOf = (iso) => Number(String(iso).slice(0, 4));
  const fmtDate = (iso, reference) => {
    if (!iso) return '–';
    const d = new Date(`${iso}T00:00:00`);
    const text = `${d.getMonth() + 1}월 ${d.getDate()}일`;
    return reference && yearOf(reference) !== d.getFullYear() ? `${d.getFullYear()}년 ${text}` : text;
  };
  const fmtDateShort = (iso, reference) => {
    const d = new Date(`${iso}T00:00:00`);
    const text = `${d.getMonth() + 1}/${d.getDate()}`;
    return reference && yearOf(reference) !== d.getFullYear() ? `${d.getFullYear()}/${text}` : text;
  };

  // etaStatus: reached / date / beyond(2년 안에 닿지 않음) / no_loss / unknown
  function fmtEta(goal) {
    if (goal?.etaStatus === 'beyond') return '2년 이후';
    if (goal?.etaStatus === 'no_loss') return '감량 추세 아님';
    if (!goal || !Number.isFinite(goal.etaDays)) return '계산 불가';
    if (goal.etaDays <= 0) return '도달';
    const weeks = Math.floor(goal.etaDays / 7);
    const days = goal.etaDays % 7;
    if (weeks > 0 && days > 0) return `${weeks}주 ${days}일`;
    if (weeks > 0) return `${weeks}주`;
    return `${days}일`;
  }

  function fmtEtaRange(goal) {
    const range = goal?.etaRangeDays;
    if (!range || !Number.isFinite(range.min)) return null;
    const minWeeks = Math.round(range.min / 7);
    if (range.maxBeyond) return `약 ${minWeeks}주~2년 이후 범위`;
    if (!Number.isFinite(range.max)) return null;
    if (range.min === range.max) return `${range.min}일`;
    const maxWeeks = Math.round(range.max / 7);
    return `약 ${minWeeks}~${maxWeeks}주 범위`;
  }

  function firstValidDaily(points) {
    for (const p of points || []) if (Number.isFinite(p?.valueKg)) return p;
    return null;
  }

  function lastValidDaily(points) {
    const arr = points || [];
    for (let i = arr.length - 1; i >= 0; i -= 1) if (Number.isFinite(arr[i]?.valueKg)) return arr[i];
    return null;
  }

  function sliceByRange(points, rangeDays, endDate = null) {
    if (rangeDays === 'all' || !Array.isArray(points)) return points || [];
    const anchor = endDate || (points.length ? points[points.length - 1].date : null);
    const lastDate = anchor ? new Date(`${anchor}T00:00:00`) : new Date();
    const cutoff = new Date(lastDate);
    cutoff.setDate(cutoff.getDate() - rangeDays);
    return points.filter((p) => {
      const date = new Date(`${p.date}T00:00:00`);
      return date >= cutoff && (!endDate || date <= lastDate);
    });
  }

  // 백엔드가 시나리오마다 만든 곡선(13점)과 80% 구간을 쓴다. 없으면 기준 예측선을 쓴다.
  function scenarioSeries(summary, scenario) {
    const series = summary?.predictions?.scenarios?.[scenario]?.series;
    if (Array.isArray(series) && series.length) return series;
    const ci = new Map((summary?.predictionCI?.series || []).map((p) => [p.date, p]));
    return (summary?.series?.prediction || []).map((p) => ({
      date: p.date,
      valueKg: p.valueKg,
      lower80: ci.get(p.date)?.lower80 ?? p.valueKg,
      upper80: ci.get(p.date)?.upper80 ?? p.valueKg,
    }));
  }

  const DAY_MS = 86400000;
  function dayNumber(iso) {
    const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
    return Date.UTC(y, m - 1, d) / DAY_MS;
  }
  function dayIso(n) {
    return new Date(Math.round(n) * DAY_MS).toISOString().slice(0, 10);
  }

  const FORECAST_MAX_WEEKS = 12;
  function forecastWeeks(pastDays) {
    if (!Number.isFinite(pastDays)) return FORECAST_MAX_WEEKS;
    return Math.max(1, Math.min(FORECAST_MAX_WEEKS, Math.floor(pastDays / 14)));
  }

  const MONDAY = 4; // 1970-01-05(일 번호 4)가 월요일
  function dateTicks(min, max, maxTicks) {
    const first = Math.ceil(min);
    const last = Math.floor(max);
    if (!Number.isFinite(first) || !Number.isFinite(last) || last < first) return [];
    const everyDays = (step, anchor) => {
      const out = [];
      for (let n = first + ((((anchor - first) % step) + step) % step); n <= last; n += step) out.push(n);
      return out;
    };
    const everyMonths = (step) => {
      const out = [];
      const start = new Date(first * DAY_MS);
      let year = start.getUTCFullYear();
      let month = start.getUTCMonth();
      for (;;) {
        const n = Date.UTC(year, month, 1) / DAY_MS;
        if (n > last) break;
        if (n >= first && month % step === 0) out.push(n);
        month += 1;
        if (month > 11) { month = 0; year += 1; }
      }
      return out;
    };
    const limit = Math.max(2, Math.floor(maxTicks) || 2);
    const candidates = [
      () => everyDays(1, 0), () => everyDays(2, 0), () => everyDays(7, MONDAY), () => everyDays(14, MONDAY),
      () => everyMonths(1), () => everyMonths(2), () => everyMonths(3), () => everyMonths(6), () => everyMonths(12),
    ];
    let widest = [];
    for (const build of candidates) {
      const ticks = build();
      if (!ticks.length) continue;
      if (ticks.length <= limit) return ticks;
      widest = ticks;
    }
    const stride = Math.ceil(widest.length / limit);
    return widest.filter((_, index) => index % stride === 0);
  }

  function tickLabel(value, previous, spansYears) {
    const iso = dayIso(value);
    const year = yearOf(iso);
    const marksYear = previous == null ? Boolean(spansYears) : yearOf(dayIso(previous)) !== year;
    return marksYear ? [fmtDateShort(iso), String(year)] : fmtDateShort(iso);
  }

  // ---------- 주간 감량률 ----------
  const WEEKLY_RULES = { fastPct: 1.0, plateauPct: 0.25, plateauWeeks: 3, minWeighInsPerWeek: 3 };

  function trendOn(byDay, day) {
    for (let back = 0; back <= 3; back += 1) {
      const value = byDay.get(day - back);
      if (Number.isFinite(value)) return value;
    }
    return null;
  }

  const trendByDay = (ewma) => new Map((ewma || []).filter((p) => Number.isFinite(p.valueKg)).map((p) => [dayNumber(p.date), p.valueKg]));

  function weeklyLosses(ewma, endDay, weeks) {
    const byDay = trendByDay(ewma);
    const out = [];
    for (let i = 0; i < weeks; i += 1) {
      const end = trendOn(byDay, endDay - 7 * i);
      const start = trendOn(byDay, endDay - 7 * (i + 1));
      out.push(end === null || start === null ? null : ((start - end) / start) * 100);
    }
    return out;
  }

  function weighInsPerWeek(daily, endDay, weeks) {
    const days = (daily || []).filter((p) => Number.isFinite(p.valueKg)).map((p) => dayNumber(p.date));
    return Array.from({ length: weeks }, (_, i) => days.filter((d) => d <= endDay - 7 * i && d > endDay - 7 * (i + 1)).length);
  }

  function weekState(lossPct, weighIns, rules = WEEKLY_RULES) {
    if (lossPct === null || weighIns < rules.minWeighInsPerWeek) return 'unknown';
    if (lossPct > rules.fastPct) return 'fast';
    if (lossPct >= rules.plateauPct) return 'ok';
    return lossPct <= -rules.plateauPct ? 'gain' : 'flat';
  }

  function weeklyRate(summary, weeks = 4, endDay = null) {
    const daily = summary?.series?.daily || [];
    const ewma = summary?.series?.ewma || [];
    if (!daily.length) return null;
    const end = endDay ?? dayNumber(daily[daily.length - 1].date);
    const byDay = trendByDay(ewma);
    const losses = weeklyLosses(ewma, end, weeks);
    const counts = weighInsPerWeek(daily, end, weeks);
    const rows = losses.map((lossPct, i) => {
      const startKg = trendOn(byDay, end - 7 * (i + 1));
      const endKg = trendOn(byDay, end - 7 * i);
      return {
        from: dayIso(end - 7 * (i + 1) + 1),
        to: dayIso(end - 7 * i),
        lossPct,
        changeKg: startKg === null || endKg === null ? null : endKg - startKg,
        weighIns: counts[i],
        state: weekState(lossPct, counts[i]),
      };
    });
    const judged = rows.slice(0, WEEKLY_RULES.plateauWeeks);
    const measuredEnough = judged.length === WEEKLY_RULES.plateauWeeks && judged.every((week) => week.state !== 'unknown');
    return {
      weeks: rows,
      measuredEnough,
      plateau: measuredEnough ? judged.every((week) => week.lossPct < WEEKLY_RULES.plateauPct) : null,
      tooFast: rows[0].state === 'fast',
    };
  }

  // ---------- Clean Light 신규 순수 헬퍼 (Step 1 + Step 2) ----------

  // 일별 실측을 ISO 주(월~일) 단위로 묶어 주간 평균 체중을 계산한다.
  // rangeDays가 null/undefined이면 최근 8주, 숫자면 해당 일수 범위, 'all'이면 전체 주를 돌려준다.
  function weeklyAverages(daily, rangeDays = null) {
    if (!Array.isArray(daily) || !daily.length) return [];
    const scoped = rangeDays == null ? daily : sliceByRange(daily, rangeDays);
    const buckets = new Map();
    for (const point of scoped) {
      if (!point || typeof point.date !== 'string' || !Number.isFinite(point.valueKg)) continue;
      const d = dayNumber(point.date);
      const monday = d - ((((d - MONDAY) % 7) + 7) % 7);
      let entry = buckets.get(monday);
      if (!entry) {
        entry = { monday, sum: 0, count: 0, minKg: point.valueKg, maxKg: point.valueKg, lastDate: point.date };
        buckets.set(monday, entry);
      }
      entry.sum += point.valueKg;
      entry.count += 1;
      if (point.valueKg < entry.minKg) entry.minKg = point.valueKg;
      if (point.valueKg > entry.maxKg) entry.maxKg = point.valueKg;
      if (point.date > entry.lastDate) entry.lastDate = point.date;
    }
    const ordered = [...buckets.values()].sort((a, b) => a.monday - b.monday);
    const sliced = rangeDays == null ? ordered.slice(-8) : ordered;
    return sliced.map((b, index) => {
      const weekStart = dayIso(b.monday);
      const weekEnd = dayIso(b.monday + 6);
      const avgKg = Math.round((b.sum / b.count) * 100) / 100;
      const prev = index > 0 ? Math.round((sliced[index - 1].sum / sliced[index - 1].count) * 100) / 100 : null;
      return {
        weekStart,
        weekEnd,
        lastDate: b.lastDate,
        label: fmtDateShort(weekStart),
        avgKg,
        minKg: Math.round(b.minKg * 100) / 100,
        maxKg: Math.round(b.maxKg * 100) / 100,
        count: b.count,
        deltaPrevKg: prev === null ? null : Math.round((avgKg - prev) * 100) / 100,
        isCurrent: index === sliced.length - 1,
      };
    });
  }

  // 체중(kg)과 신장(cm)으로 BMI와 간결한 구간 라벨을 계산한다.
  function computeBmi(weightKg, heightCm) {
    if (!Number.isFinite(weightKg) || !Number.isFinite(heightCm) || weightKg <= 0 || heightCm <= 0) return null;
    const heightM = heightCm / 100;
    const bmi = Math.round((weightKg / (heightM * heightM)) * 10) / 10;
    const label = bmi < 18.5 ? '저체중'
      : bmi < 23.0 ? '정상'
      : bmi < 25.0 ? '과체중'
      : bmi < 30.0 ? '비만 1단계'
      : '비만 2단계 이상';
    return { bmi, label };
  }

  const MILESTONES = [
    {
      pct: 20,
      next: null,
      headline: '시작 대비 20% 이상 감량을 달성했어요',
      detail: '체중 변화가 큰 구간입니다. 골격근과 영양 균형을 꾸준히 점검하세요.',
    },
    {
      pct: 15,
      next: 20,
      headline: '시작 대비 15% 감량 구간에 들어섰어요',
      detail: '지방 위주 감량이 이어지도록 단백질과 근력 운동을 챙겨주세요.',
    },
    {
      pct: 10,
      next: 15,
      headline: '시작 대비 10% 이상 감량했어요',
      detail: '대사와 심혈관 지표 전반의 긍정적 변화가 기대되는 구간입니다.',
    },
    {
      pct: 5,
      next: 10,
      headline: '시작 대비 5% 감량 마일스톤을 넘었어요',
      detail: '혈당·혈압 등 대사 건강에 의미 있는 변화가 나타나는 구간입니다.',
    },
    {
      pct: 3,
      next: 5,
      headline: '시작 대비 3% 감량을 넘어섰어요',
      detail: '초기 감량 리듬이 자리 잡았습니다. 현재 페이스를 안정적으로 이어가세요.',
    },
  ];

  // 시작 체중 대비 누적 감량률 마일스톤(3%, 5%, 10%, 15%, 20%) 판정 및 담백한 안내 문구.
  function milestoneInsight(startKg, currentKg) {
    if (!Number.isFinite(startKg) || !Number.isFinite(currentKg) || startKg <= 0) return null;
    const lostKg = Math.round((startKg - currentKg) * 100) / 100;
    const lossPct = Math.round(((lostKg / startKg) * 100) * 10) / 10;
    for (const tier of MILESTONES) {
      if (lossPct >= tier.pct) {
        return {
          milestonePct: tier.pct,
          nextMilestonePct: tier.next,
          lostKg,
          lossPct,
          headline: tier.headline,
          detail: tier.detail,
        };
      }
    }
    if (lostKg > 0) {
      const remainTo3 = Math.max(0.1, Math.round((startKg * 0.03 - lostKg) * 10) / 10);
      return {
        milestonePct: 0,
        nextMilestonePct: 3,
        lostKg,
        lossPct,
        headline: `시작 대비 ${lossPct.toFixed(1)}% 감량 중이에요`,
        detail: `첫 마일스톤(3%)까지 ${remainTo3.toFixed(1)} kg 남았습니다.`,
      };
    }
    return {
      milestonePct: 0,
      nextMilestonePct: 3,
      lostKg,
      lossPct,
      headline: '시작 체중 근처에서 흐름을 기록 중이에요',
      detail: '꾸준히 기록하면 주간 추세와 체성분 변화를 더 정확히 볼 수 있습니다.',
    };
  }

  const round2 = (v) => Math.round(v * 100) / 100;

  // 선택 기간 동안 감량된 체중을 지방 · 근육 · 그 밖(수분 등)으로 분해하고 3단계 판정을 돌려준다.
  // seriesInput은 summary.series({ bodyComposition, ewma, daily }) 또는 bodyComposition 배열 모두 받는다.
  function bodyCompositionBreakdown(seriesInput, rangeDays = 'all', endDate = null) {
    const rawComp = Array.isArray(seriesInput) ? seriesInput : (seriesInput?.bodyComposition || []);
    const ewmaList = Array.isArray(seriesInput) ? [] : (seriesInput?.ewma || []);
    const dailyList = Array.isArray(seriesInput) ? [] : (seriesInput?.daily || []);

    const sliced = sliceByRange(rawComp, rangeDays, endDate);
    const valid = sliced.filter(
      (p) => p && typeof p.date === 'string' && Number.isFinite(p.bodyFatKg) && Number.isFinite(p.muscleMassKg),
    );
    const hasEstimated = valid.some((p) => Boolean(p.estimated));

    // 골격근 최근 2구간 연속 하락 여부(실측 우선, 없으면 전체 유효점 기준)
    const measuredMuscle = valid.filter((p) => !p.estimated);
    const muscleSample = measuredMuscle.length >= 3 ? measuredMuscle : valid;
    let consecutiveMuscleDrop = false;
    if (muscleSample.length >= 3) {
      const tail = muscleSample.slice(-3);
      consecutiveMuscleDrop = tail[2].muscleMassKg < tail[1].muscleMassKg - 0.05
        && tail[1].muscleMassKg < tail[0].muscleMassKg - 0.05;
    }

    if (valid.length < 2) {
      return {
        status: 'insufficient',
        fromDate: valid[0]?.date || null,
        toDate: valid[valid.length - 1]?.date || null,
        totalLossKg: null,
        fatLossKg: null,
        muscleLossKg: null,
        otherLossKg: null,
        fatSharePct: null,
        muscleSharePct: null,
        otherSharePct: null,
        barPcts: { fat: 0, muscle: 0, other: 0 },
        consecutiveMuscleDrop,
        muscleGuard: consecutiveMuscleDrop,
        hasEstimated,
        tone: consecutiveMuscleDrop ? 'warn' : 'neutral',
        verdict: consecutiveMuscleDrop
          ? '근손실 비중이 높아졌어요. 최근 활동량과 단백질 섭취를 점검해 보세요.'
          : '감량폭이 0.5 kg 이상 쌓이면 구성을 분해해 보여 드립니다.',
      };
    }

    const first = valid[0];
    const last = valid[valid.length - 1];

    const ewmaByDate = new Map(ewmaList.filter((p) => Number.isFinite(p?.valueKg)).map((p) => [p.date, p.valueKg]));
    const dailyByDate = new Map(dailyList.filter((p) => Number.isFinite(p?.valueKg)).map((p) => [p.date, p.valueKg]));
    const weightOf = (pt) => {
      if (Number.isFinite(pt.weightKg)) return pt.weightKg;
      if (ewmaByDate.has(pt.date)) return ewmaByDate.get(pt.date);
      if (dailyByDate.has(pt.date)) return dailyByDate.get(pt.date);
      if (Number.isFinite(pt.bodyFatPercent) && pt.bodyFatPercent > 0) {
        return (pt.bodyFatKg / pt.bodyFatPercent) * 100;
      }
      return null;
    };

    const startW = weightOf(first);
    const endW = weightOf(last);
    const totalLossKg = Number.isFinite(startW) && Number.isFinite(endW) ? round2(startW - endW) : null;
    const fatLossKg = round2(first.bodyFatKg - last.bodyFatKg);
    const muscleLossKg = round2(first.muscleMassKg - last.muscleMassKg);

    if (!Number.isFinite(totalLossKg) || totalLossKg < 0.5) {
      return {
        status: 'insufficient',
        fromDate: first.date,
        toDate: last.date,
        totalLossKg,
        fatLossKg,
        muscleLossKg,
        otherLossKg: Number.isFinite(totalLossKg) ? round2(totalLossKg - fatLossKg - muscleLossKg) : null,
        fatSharePct: null,
        muscleSharePct: null,
        otherSharePct: null,
        barPcts: { fat: 0, muscle: 0, other: 0 },
        consecutiveMuscleDrop,
        muscleGuard: consecutiveMuscleDrop,
        hasEstimated,
        tone: consecutiveMuscleDrop ? 'warn' : 'neutral',
        verdict: consecutiveMuscleDrop
          ? '근손실 비중이 높아졌어요. 최근 활동량과 단백질 섭취를 점검해 보세요.'
          : '감량폭이 0.5 kg 이상 쌓이면 구성을 분해해 보여 드립니다.',
      };
    }

    const otherLossKg = round2(totalLossKg - fatLossKg - muscleLossKg);
    const fatSharePct = Math.round(((fatLossKg / totalLossKg) * 100) * 10) / 10;
    const muscleSharePct = Math.round(((muscleLossKg / totalLossKg) * 100) * 10) / 10;
    const otherSharePct = Math.round((100 - fatSharePct - muscleSharePct) * 10) / 10;

    const barFat = Math.max(0, fatLossKg);
    const barMuscle = Math.max(0, muscleLossKg);
    const barOther = Math.max(0, otherLossKg);
    const barSum = barFat + barMuscle + barOther || 1;
    const barPcts = {
      fat: Math.round((barFat / barSum) * 1000) / 10,
      muscle: Math.round((barMuscle / barSum) * 1000) / 10,
      other: Math.round((barOther / barSum) * 1000) / 10,
    };

    let tone = 'ok';
    let verdict = '체수분·글리코겐 변동이 함께 섞여 있어요. 2주 이상 추세로 지켜보세요.';
    let muscleGuard = false;
    if (muscleSharePct > 25 || consecutiveMuscleDrop) {
      tone = 'warn';
      verdict = '근손실 비중이 높아졌어요. 최근 활동량과 단백질 섭취를 점검해 보세요.';
      muscleGuard = true;
    } else if (fatSharePct >= 75) {
      tone = 'good';
      verdict = '지방 위주로 잘 빠지고 있어요.';
    } else if (fatSharePct >= 60) {
      tone = 'ok';
      verdict = '전반적으로 양호해요. 단백질·근력 운동을 챙겨주세요.';
    }

    return {
      status: 'ok',
      fromDate: first.date,
      toDate: last.date,
      totalLossKg,
      fatLossKg,
      muscleLossKg,
      otherLossKg,
      fatSharePct,
      muscleSharePct,
      otherSharePct,
      barPcts,
      consecutiveMuscleDrop,
      muscleGuard,
      hasEstimated,
      tone,
      verdict,
    };
  }

  window.GWAppHelpers = {
    THEME,
    WEEKLY_RULES,
    trendOn,
    weeklyLosses,
    weighInsPerWeek,
    weekState,
    weeklyRate,
    weeklyAverages,
    computeBmi,
    milestoneInsight,
    bodyCompositionBreakdown,
    fmtKg,
    fmtKgBare,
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
  };
})();
