'use strict';

(() => {
  // Clean Light 디자인 토큰(tokens.css)과 일치하는 차트·상태 색.
  const THEME = {
    primary: '#6D28D9',
    fat: '#E85D88',
    fatText: '#BE185D',
    guardrail: '#D97706',
    textPrimary: '#14171F',
    actual: '#676E7B',
    predict: '#6D28D9',
    predictFill: 'rgba(109, 40, 217, 0.09)',
    target: '#676E7B',
    tick: '#676E7B',
    crosshair: '#EAECEF',
    font: '"Pretendard Variable", Pretendard, system-ui, -apple-system, "Segoe UI", sans-serif',
  };

  function finiteNumber(v) {
    if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  const isFiniteNumber = (v) => finiteNumber(v) !== null;

  const fmtKg = (v, d = 1) => (Number.isFinite(v) ? `${v.toFixed(d)} kg` : '–');
  const fmtKgBare = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : '–');

  function fmtSignedKg(delta, digits = 1) {
    if (!Number.isFinite(delta)) return '–';
    const mag = Math.abs(delta).toFixed(digits);
    if (Number(mag) === 0) return `±${mag} kg`;
    return `${delta > 0 ? '+' : '−'}${mag} kg`;
  }

  // 빠진 체중의 구성에서 성분마다 보일 글자. 늘어난 성분과 전체보다 많이 줄어든 성분에는 몫(%)을 쓰지 않는다: 음수나 100%를 넘는 몫은 읽을 수 없다.
  // note는 지방이 전체보다 많이 줄었을 때의 한 줄(아니면 '').
  function breakdownTexts(breakdown) {
    const items = [
      ['fat', '지방', breakdown.fatLossKg, breakdown.fatSharePct],
      ['muscle', '근육', breakdown.muscleLossKg, breakdown.muscleSharePct],
      ['other', '기타', breakdown.otherLossKg, breakdown.otherSharePct],
    ].map(([key, label, lossKg, sharePct]) => {
      const size = Math.abs(lossKg).toFixed(1);
      const share = Math.round(sharePct);
      return {
        key,
        label,
        kg: Number(size) === 0 ? `${size} kg` : `${lossKg > 0 ? '−' : '+'}${size} kg`,
        pct: lossKg >= 0 && share <= 100 ? `${share}%` : '',
      };
    });
    return {
      items,
      spoken: items.map(({ label, kg, pct }) => `${label} ${pct || kg}`).join(', '),
      note: breakdown.fatLossKg > breakdown.totalLossKg && !items[0].pct ? '지방이 체중보다 더 줄었습니다(다른 성분이 늘었습니다).' : '',
    };
  }

  function makeEl(tag, className, text, children = []) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    if (children && children.length) node.append(...children);
    return node;
  }

  function nearestDay(days, targetDay) {
    if (!days || !days.length) return null;
    let chosen = days[days.length - 1];
    if (!Number.isFinite(targetDay)) return chosen;
    let best = Infinity;
    for (const d of days) {
      const dist = Math.abs(d - targetDay);
      if (dist < best) { best = dist; chosen = d; }
    }
    return chosen;
  }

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
    current: '적용 중',
    legacy_target_decay: '이전 계산법',
    ewma_flat: '변화 없음 가정',
    ma7: '최근 7회 평균',
    linreg_28d: '최근 28일 추세선',
    linreg_56d: '최근 56일 추세선',
    linreg_84d: '최근 84일 추세선',
    weighted_linreg_56d: '최근 56일 추세선(최근 비중 높임)',
    robust_56d: '최근 56일 추세선(튀는 값 영향 줄임)',
    kalman: '칼만 필터',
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

  // 일별 실측을 ISO 주(월~일) 단위로 먼저 묶어 첫 주의 부분 주 왜곡을 방지한 뒤 기간 필터를 적용한다.
  // rangeDays가 null/undefined이면 최근 8주, 숫자면 해당 일수 범위와 겹치는 주, 'all'이면 전체 주를 돌려준다.
  function weeklyAverages(daily, rangeDays = null) {
    if (!Array.isArray(daily) || !daily.length) return [];
    const buckets = new Map();
    let latestIso = null;
    for (const point of daily) {
      if (!point || typeof point.date !== 'string') continue;
      if (!latestIso || point.date > latestIso) latestIso = point.date;
      if (!Number.isFinite(point.valueKg)) continue;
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
    let sliced;
    if (rangeDays == null) {
      sliced = ordered.slice(-8);
    } else if (rangeDays === 'all' || !latestIso) {
      sliced = ordered;
    } else {
      const cutoffDay = dayNumber(latestIso) - rangeDays;
      sliced = ordered.filter((b) => (b.monday + 6) >= cutoffDay);
    }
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

  // 대한비만학회 기준 BMI 구간 라벨.
  function bmiLabel(bmi) {
    if (!Number.isFinite(bmi)) return '';
    if (bmi < 18.5) return '저체중';
    if (bmi < 23.0) return '정상';
    if (bmi < 25.0) return '과체중';
    if (bmi < 30.0) return '비만 1단계';
    return '비만 2단계 이상';
  }

  // 체중(kg)과 신장(cm)으로 BMI와 간결한 구간 라벨을 계산한다.
  function computeBmi(weightKg, heightCm) {
    if (!Number.isFinite(weightKg) || !Number.isFinite(heightCm) || weightKg <= 0 || heightCm <= 0) return null;
    const heightM = heightCm / 100;
    const bmi = Math.round((weightKg / (heightM * heightM)) * 10) / 10;
    return { bmi, label: bmiLabel(bmi) };
  }

  const MILESTONES = [
    {
      pct: 20,
      next: null,
      headline: '시작 대비 20% 이상 감량했습니다',
      detail: '체중 변화가 큰 구간입니다. 골격근과 영양 균형을 꾸준히 점검하세요.',
    },
    {
      pct: 15,
      next: 20,
      headline: '시작 대비 15% 이상 감량했습니다',
      detail: '지방 위주 감량이 이어지도록 단백질과 근력 운동을 챙겨 주세요.',
    },
    {
      pct: 10,
      next: 15,
      headline: '시작 대비 10% 이상 감량했습니다',
      detail: '대사 건강과 심장·혈관 지표가 두루 좋아질 것으로 기대되는 구간입니다.',
    },
    {
      pct: 5,
      next: 10,
      headline: '시작 대비 5% 이상 감량했습니다',
      detail: '혈당·혈압 등 대사 건강에 의미 있는 변화가 나타나는 구간입니다.',
    },
    {
      pct: 3,
      next: 5,
      headline: '시작 대비 3% 이상 감량했습니다',
      detail: '초기 감량 흐름이 자리 잡았습니다. 지금 속도를 꾸준히 이어 가세요.',
    },
  ];

  // 시작 체중·중간 목표·BMI 25 아래·목표를 결합한 자동 단계 목표 생성.
  // 예: 171cm / 시작 85kg / 중간 78kg / 목표 72kg → 80.8(-5%) → 78.0(중간) → 76.5(-10%) → 73.0(BMI<25) → 72.0(목표)
  function milestoneLadder(startKg, targetKg, opts = {}) {
    if (!Number.isFinite(startKg) || !Number.isFinite(targetKg) || startKg <= targetKg) return [];
    const checkpointKg = finiteNumber(opts.checkpointKg);
    const heightCm = finiteNumber(opts.heightCm);
    const extendedTargetKg = finiteNumber(opts.extendedTargetKg);
    const candidates = [];

    const pct5 = Math.round(startKg * 0.95 * 10) / 10;
    if (pct5 < startKg && pct5 > targetKg) {
      candidates.push({
        id: 'pct-5',
        kind: 'pct',
        priority: 2,
        pct: 5,
        weightKg: pct5,
        label: '−5%',
        shortLabel: `${pct5.toFixed(1)}kg`,
        tag: '5% 달성',
        headline: `시작 대비 5% 감량(${pct5.toFixed(1)} kg)을 넘었습니다`,
        detail: '혈당·혈압 등 대사 건강에 의미 있는 변화가 나타나는 구간입니다.',
      });
    }

    if (checkpointKg !== null && checkpointKg < startKg && checkpointKg > targetKg) {
      candidates.push({
        id: 'checkpoint',
        kind: 'checkpoint',
        priority: 4,
        pct: Math.round(((startKg - checkpointKg) / startKg) * 1000) / 10,
        weightKg: Math.round(checkpointKg * 10) / 10,
        label: '중간 목표',
        shortLabel: `${checkpointKg.toFixed(1)}kg`,
        tag: '중간 목표 달성',
        headline: `중간 목표(${checkpointKg.toFixed(1)} kg)에 도달했습니다`,
        detail: '초기 감량 구간을 안정적으로 통과했습니다. 목표까지 지금 흐름을 이어 가세요.',
      });
    }

    const pct10 = Math.round(startKg * 0.90 * 10) / 10;
    if (pct10 < startKg && pct10 > targetKg) {
      candidates.push({
        id: 'pct-10',
        kind: 'pct',
        priority: 2,
        pct: 10,
        weightKg: pct10,
        label: '−10%',
        shortLabel: `${pct10.toFixed(1)}kg`,
        tag: '10% 달성',
        headline: `시작 대비 10% 감량(${pct10.toFixed(1)} kg)을 넘었습니다`,
        detail: '대사 건강과 심장·혈관 지표가 두루 좋아질 것으로 기대되는 구간입니다.',
      });
    }

    if (heightCm !== null && heightCm > 0) {
      const heightM = heightCm / 100;
      const startBmi = startKg / (heightM * heightM);
      if (startBmi >= 25.0) {
        const bmi25Kg = Math.floor((25.0 * heightM * heightM - 0.01) * 2) / 2;
        if (bmi25Kg < startKg && bmi25Kg > targetKg) {
          candidates.push({
            id: 'bmi-25',
            kind: 'bmi',
            priority: 3,
            pct: Math.round(((startKg - bmi25Kg) / startKg) * 1000) / 10,
            weightKg: Math.round(bmi25Kg * 10) / 10,
            label: 'BMI 25 아래',
            shortLabel: `${bmi25Kg.toFixed(1)}kg`,
            tag: 'BMI 25 아래',
            headline: `BMI 25 아래(${bmi25Kg.toFixed(1)} kg)로 내려왔습니다`,
            detail: '대한비만학회 기준으로 비만이 아닌 과체중 구간입니다. 목표까지 이어 가며 여유를 만들어 보세요.',
          });
        }
      }
    }

    const mainDetail = extendedTargetKg !== null && extendedTargetKg < targetKg
      ? `비만 구간을 안정적으로 벗어났습니다. 인바디로 골격근이 유지되는지 확인한 뒤 다음 목표(${extendedTargetKg.toFixed(1)} kg)로 갈지, 지금 체중을 유지할지 정해 보세요.`
      : '목표 체중에 도달했습니다. 골격근과 영양 균형을 보며 유지 단계로 이어 가세요.';
    candidates.push({
      id: 'target',
      kind: 'goal',
      priority: 5,
      pct: Math.round(((startKg - targetKg) / startKg) * 1000) / 10,
      weightKg: Math.round(targetKg * 10) / 10,
      label: '목표',
      shortLabel: `${targetKg.toFixed(1)}kg`,
      tag: '목표 달성',
      headline: `목표(${targetKg.toFixed(1)} kg)를 달성했습니다`,
      detail: mainDetail,
    });

    // 체중 내림차순 정렬 후 0.35kg 이내로 겹치는 항목은 우선순위 높은 항목만 유지
    candidates.sort((a, b) => b.weightKg - a.weightKg || b.priority - a.priority);
    const merged = [];
    for (const item of candidates) {
      const prev = merged[merged.length - 1];
      if (prev && Math.abs(prev.weightKg - item.weightKg) <= 0.35) {
        if (item.priority > prev.priority) merged[merged.length - 1] = item;
      } else {
        merged.push(item);
      }
    }
    return merged;
  }

  // 시작 체중 대비 누적 감량률 마일스톤 판정.
  // opts에 targetKg가 주어지면 체크포인트·BMI 25·메인 목표를 통합한 사다리 모드로 계산하고,
  // 생략되면 기존 3/5/10/15/20% 마일스톤으로 호환 동작한다.
  function milestoneInsight(startKg, currentKg, opts = null) {
    if (!Number.isFinite(startKg) || !Number.isFinite(currentKg) || startKg <= 0) return null;
    const lostKg = Math.round((startKg - currentKg) * 100) / 100;
    const lossPct = Math.round(((lostKg / startKg) * 100) * 10) / 10;

    const targetKg = finiteNumber(opts?.targetKg);
    if (targetKg !== null && startKg > targetKg) {
      const ladder = milestoneLadder(startKg, targetKg, opts || {});
      let nextAssigned = false;
      const steps = ladder.map((step) => {
        const achieved = (step.kind === 'pct' && lossPct >= step.pct) || currentKg <= step.weightKg + 1e-6;
        const isNext = !achieved && !nextAssigned;
        if (isNext) nextAssigned = true;
        return {
          ...step,
          achieved,
          isNext,
          remainKg: achieved ? 0 : Math.max(0.1, Math.round((currentKg - step.weightKg) * 10) / 10),
        };
      });
      const achievedSteps = steps.filter((step) => step.achieved);
      const latestStep = achievedSteps.length ? achievedSteps[achievedSteps.length - 1] : null;
      const nextStep = steps.find((step) => step.isNext) || null;
      const milestonePct = latestStep ? latestStep.pct : 0;

      if (latestStep) {
        const nextHint = nextStep
          ? ` 다음 단계: ${nextStep.label}(${nextStep.weightKg.toFixed(1)} kg)까지 ${nextStep.remainKg.toFixed(1)} kg 남았습니다.`
          : '';
        return {
          mode: 'ladder',
          milestonePct,
          nextMilestonePct: nextStep ? nextStep.pct : null,
          lostKg,
          lossPct,
          tag: latestStep.tag,
          headline: latestStep.headline,
          detail: `${latestStep.detail}${nextHint}`,
          latestStep,
          nextStep,
          steps,
        };
      }

      if (lostKg > 0 && nextStep) {
        return {
          mode: 'ladder',
          milestonePct: 0,
          nextMilestonePct: nextStep.pct,
          lostKg,
          lossPct,
          tag: '다음 단계 목표',
          headline: `시작 대비 ${lossPct.toFixed(1)}% 감량 중입니다`,
          detail: `첫 단계 목표(${nextStep.label} · ${nextStep.weightKg.toFixed(1)} kg)까지 ${nextStep.remainKg.toFixed(1)} kg 남았습니다.`,
          latestStep: null,
          nextStep,
          steps,
        };
      }

      return {
        mode: 'ladder',
        milestonePct: 0,
        nextMilestonePct: nextStep ? nextStep.pct : null,
        lostKg,
        lossPct,
        tag: '목표 안내',
        headline: '시작 체중과 비슷합니다',
        detail: nextStep
          ? `첫 단계 목표(${nextStep.label} · ${nextStep.weightKg.toFixed(1)} kg)까지 ${nextStep.remainKg.toFixed(1)} kg 남았습니다.`
          : '꾸준히 기록하면 주간 추세와 체성분 변화를 더 정확히 볼 수 있습니다.',
        latestStep: null,
        nextStep,
        steps,
      };
    }

    for (const tier of MILESTONES) {
      if (lossPct >= tier.pct) {
        return {
          mode: 'pct',
          milestonePct: tier.pct,
          nextMilestonePct: tier.next,
          lostKg,
          lossPct,
          tag: `${tier.pct}% 달성`,
          headline: tier.headline,
          detail: tier.detail,
          latestStep: null,
          nextStep: null,
          steps: [],
        };
      }
    }
    if (lostKg > 0) {
      const remainTo3 = Math.max(0.1, Math.round((startKg * 0.03 - lostKg) * 10) / 10);
      return {
        mode: 'pct',
        milestonePct: 0,
        nextMilestonePct: 3,
        lostKg,
        lossPct,
        tag: '감량 요약',
        headline: `시작 대비 ${lossPct.toFixed(1)}% 감량 중입니다`,
        detail: `첫 단계 목표(3%)까지 ${remainTo3.toFixed(1)} kg 남았습니다.`,
        latestStep: null,
        nextStep: null,
        steps: [],
      };
    }
    return {
      mode: 'pct',
      milestonePct: 0,
      nextMilestonePct: 3,
      lostKg,
      lossPct,
      tag: '감량 요약',
      headline: '시작 체중과 비슷합니다',
      detail: '꾸준히 기록하면 주간 추세와 체성분 변화를 더 정확히 볼 수 있습니다.',
      latestStep: null,
      nextStep: null,
      steps: [],
    };
  }

  const round2 = (v) => Math.round(v * 100) / 100;

  // 골격근 감소 경고(2026-12-22 사용자 결정): 28일 간격으로 두 번 이어서 0.2 kg 넘게 줄면 울린다.
  const MUSCLE_DROP = { stepDays: 28, minKg: 0.2, lookbackDays: 7 };
  const MUSCLE_SHARE_VERDICT = '빠진 체중에서 근육이 차지하는 비중이 높습니다. 최근 활동량과 단백질 섭취를 점검해 보세요.';
  const MUSCLE_DROP_VERDICT = '최근 8주 동안 골격근이 계속 줄었습니다. 활동량과 단백질 섭취를 점검해 보세요.';

  // series는 기간으로 자르지 않은 전체 체성분이다. 추정일은 체중에 비율을 곱한 값이라 판정에 쓰지 않는다.
  // 세 시점마다 그날이나 그 앞 7일 안의 실측일을 읽는다. 실측이 56일에 걸쳐 있지 않으면 판정하지 않는다(false).
  function hasMuscleDrop(series, endDate = null) {
    const all = (series || [])
      .filter((p) => p && typeof p.date === 'string' && Number.isFinite(p.muscleMassKg))
      .map((p) => ({ day: dayNumber(p.date), kg: p.muscleMassKg, estimated: Boolean(p.estimated), smoothed: Boolean(p.source) }))
      .sort((a, b) => a.day - b.day);
    if (!all.length) return false;
    const endDay = endDate ? dayNumber(endDate) : all[all.length - 1].day;
    // 세 시점(56일 + 7일씩 세 번)과 완화에 쓰는 앞 14일이면 충분하다. 더 앞은 계산하지 않는다.
    const points = all.filter((p) => p.day <= endDay && p.day >= endDay - 91);
    // Garmin 원본은 하루 잡음이 0.2 kg보다 크다. 보정 시계열(source가 있다)과 같은 방법으로 완화한 뒤 읽는다.
    const kgs = points.some((p) => p.smoothed) ? points.map((p) => p.kg) : smoothGarminMetric(points, (p) => p.kg);
    const readAt = (day) => {
      for (let i = points.length - 1; i >= 0; i -= 1) {
        if (points[i].day < day - MUSCLE_DROP.lookbackDays) return null;
        if (points[i].day <= day && !points[i].estimated) return { day: points[i].day, kg: kgs[i] };
      }
      return null;
    };
    const last = readAt(endDay);
    const middle = last && readAt(last.day - MUSCLE_DROP.stepDays);
    const first = middle && readAt(middle.day - MUSCLE_DROP.stepDays);
    return Boolean(first) && middle.kg - last.kg > MUSCLE_DROP.minKg && first.kg - middle.kg > MUSCLE_DROP.minKg;
  }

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

    // 감소 경고는 고른 기간과 상관없이 전체 자료의 최근 56일로 본다.
    const consecutiveMuscleDrop = hasMuscleDrop(rawComp, endDate);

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
          ? MUSCLE_DROP_VERDICT
          : '0.5 kg 이상 빠지면 구성을 나눠 보여 드립니다.',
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
          ? MUSCLE_DROP_VERDICT
          : '0.5 kg 이상 빠지면 구성을 나눠 보여 드립니다.',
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
    let verdict = '몸속 수분 변화가 함께 섞여 있습니다. 2주 이상 추세를 지켜보세요.';
    let muscleGuard = false;
    if (muscleSharePct > 25 || consecutiveMuscleDrop) {
      tone = 'warn';
      verdict = muscleSharePct > 25 ? MUSCLE_SHARE_VERDICT : MUSCLE_DROP_VERDICT;
      muscleGuard = true;
    } else if (fatSharePct >= 75) {
      tone = 'good';
      verdict = '지방 위주로 잘 빠지고 있습니다.';
    } else if (fatSharePct >= 60) {
      tone = 'ok';
      verdict = '전반적으로 좋습니다. 단백질과 근력 운동을 챙겨 주세요.';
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

  // ====================== INBODY-ANCHORED BODY COMPOSITION CALIBRATION ======================
  // Garmin 체성분의 일별 체수분 노이즈를 시간 거리 기반 가우시안 커널로 완화한 뒤,
  // 인바디 측정일을 앵커로 삼아 구간별 오프셋(인바디 - Garmin 스무딩)을 선형 보간 적용한다.
  function smoothGarminMetric(points, getter, { sigmaDays = 3.5, windowDays = 14, estimatedWeight = 0.35 } = {}) {
    const out = new Array(points.length).fill(null);
    const twoSigmaSq = 2 * sigmaDays * sigmaDays;
    for (let i = 0; i < points.length; i += 1) {
      const selfVal = getter(points[i]);
      if (!Number.isFinite(selfVal)) continue;
      const centerDay = points[i].day;
      let weightedSum = 0;
      let weightTotal = 0;
      for (let j = 0; j < points.length; j += 1) {
        const val = getter(points[j]);
        if (!Number.isFinite(val)) continue;
        const dist = Math.abs(points[j].day - centerDay);
        if (dist > windowDays) continue;
        const baseW = Math.exp(-(dist * dist) / twoSigmaSq);
        const w = points[j].estimated ? baseW * estimatedWeight : baseW;
        weightedSum += val * w;
        weightTotal += w;
      }
      out[i] = weightTotal > 0 ? weightedSum / weightTotal : selfVal;
    }
    return out;
  }

  function interpolateGarminAt(day, points, values, maxGapDays = 14) {
    let prev = null;
    let next = null;
    for (let i = 0; i < points.length; i += 1) {
      const val = values[i];
      if (!Number.isFinite(val)) continue;
      const d = points[i].day;
      if (d === day) return val;
      if (d < day) prev = { day: d, val };
      else {
        next = { day: d, val };
        break;
      }
    }
    const prevOk = prev && (day - prev.day) <= maxGapDays;
    const nextOk = next && (next.day - day) <= maxGapDays;
    if (prevOk && nextOk) {
      const span = next.day - prev.day;
      const frac = span > 0 ? (day - prev.day) / span : 0;
      return prev.val + (next.val - prev.val) * frac;
    }
    if (prevOk) return prev.val;
    if (nextOk) return next.val;
    return null;
  }

  function offsetAtDay(day, anchors) {
    if (!anchors.length) return null;
    if (day <= anchors[0].day) return anchors[0].offset;
    const last = anchors[anchors.length - 1];
    if (day >= last.day) return last.offset;
    for (let i = 0; i < anchors.length - 1; i += 1) {
      const a = anchors[i];
      const b = anchors[i + 1];
      if (day >= a.day && day <= b.day) {
        const span = b.day - a.day;
        const frac = span > 0 ? (day - a.day) / span : 0;
        return a.offset + (b.offset - a.offset) * frac;
      }
    }
    return last.offset;
  }

  // 보정에 쓴 인바디 기록이 하나도 없으면 calibrated가 false이고 series는 원본이다.
  // records는 시계열에 넣은 인바디 기록이다. meta.usedCount는 골격근이나 체지방 가운데 하나라도 보정에 쓴 기록의 수다.
  function calibrateBodyComposition(rawSeries, inbodyRecords, options = {}) {
    const rawList = Array.isArray(rawSeries) ? rawSeries : [];
    const ewmaList = Array.isArray(options.ewmaSeries) ? options.ewmaSeries : [];
    const dailyList = Array.isArray(options.dailySeries) ? options.dailySeries : [];
    const sigmaDays = finiteNumber(options.sigmaDays) ?? 3.5;
    const windowDays = finiteNumber(options.windowDays) ?? 14;
    const maxAnchorGapDays = finiteNumber(options.maxAnchorGapDays) ?? 14;

    const ewmaByDate = new Map(
      ewmaList.filter((p) => p && typeof p.date === 'string' && Number.isFinite(p.valueKg)).map((p) => [p.date, p.valueKg]),
    );
    const dailyByDate = new Map(
      dailyList.filter((p) => p && typeof p.date === 'string' && Number.isFinite(p.valueKg)).map((p) => [p.date, p.valueKg]),
    );

    const inbodyByDate = new Map();
    for (const raw of Array.isArray(inbodyRecords) ? inbodyRecords : []) {
      if (!raw || typeof raw.date !== 'string') continue;
      const day = dayNumber(raw.date);
      if (!Number.isFinite(day)) continue;
      let weightKg = finiteNumber(raw.weightKg) ?? dailyByDate.get(raw.date) ?? ewmaByDate.get(raw.date) ?? null;
      const skeletalMuscleKg = finiteNumber(raw.skeletalMuscleKg);
      let bodyFatKg = finiteNumber(raw.bodyFatKg);
      let bodyFatPct = finiteNumber(raw.bodyFatPct);
      if (bodyFatKg === null && weightKg !== null && bodyFatPct !== null) {
        bodyFatKg = round2((weightKg * bodyFatPct) / 100);
      } else if (bodyFatPct === null && weightKg !== null && bodyFatKg !== null && weightKg > 0) {
        bodyFatPct = round2((bodyFatKg / weightKg) * 100);
      } else if (weightKg === null && bodyFatKg !== null && bodyFatPct !== null && bodyFatPct > 0) {
        weightKg = round2((bodyFatKg / bodyFatPct) * 100);
      }
      if (skeletalMuscleKg === null && bodyFatKg === null && bodyFatPct === null) continue;
      inbodyByDate.set(raw.date, {
        date: raw.date,
        day,
        weightKg,
        skeletalMuscleKg,
        bodyFatKg,
        bodyFatPct,
        visceralFat: finiteNumber(raw.visceralFat),
      });
    }

    const uncalibrated = {
      calibrated: false,
      series: rawList,
      records: [],
      meta: { inbodyCount: inbodyByDate.size, usedCount: 0, muscleAnchorCount: 0, fatAnchorCount: 0 },
    };
    if (inbodyByDate.size === 0) return uncalibrated;

    const garminByDate = new Map();
    for (const p of rawList) {
      if (!p || typeof p.date !== 'string') continue;
      const day = dayNumber(p.date);
      if (!Number.isFinite(day)) continue;
      garminByDate.set(p.date, {
        ...p,
        day,
        muscleMassKg: finiteNumber(p.muscleMassKg),
        bodyFatKg: finiteNumber(p.bodyFatKg),
        bodyFatPercent: finiteNumber(p.bodyFatPercent),
        estimated: Boolean(p.estimated),
      });
    }
    const garminPts = [...garminByDate.values()].sort((a, b) => a.day - b.day);
    const smoothMuscle = smoothGarminMetric(garminPts, (p) => p.muscleMassKg, { sigmaDays, windowDays });
    const smoothFat = smoothGarminMetric(garminPts, (p) => p.bodyFatKg, { sigmaDays, windowDays });
    const smoothByDate = new Map();
    garminPts.forEach((p, i) => {
      smoothByDate.set(p.date, { muscle: smoothMuscle[i], fat: smoothFat[i] });
    });

    const inbodyOrdered = [...inbodyByDate.values()].sort((a, b) => a.day - b.day);
    const muscleAnchors = [];
    const fatAnchors = [];
    for (const rec of inbodyOrdered) {
      if (rec.skeletalMuscleKg !== null) {
        const gVal = interpolateGarminAt(rec.day, garminPts, smoothMuscle, maxAnchorGapDays);
        if (Number.isFinite(gVal)) {
          muscleAnchors.push({ day: rec.day, date: rec.date, offset: rec.skeletalMuscleKg - gVal, value: rec.skeletalMuscleKg });
        }
      }
      if (rec.bodyFatKg !== null) {
        const gVal = interpolateGarminAt(rec.day, garminPts, smoothFat, maxAnchorGapDays);
        if (Number.isFinite(gVal)) {
          fatAnchors.push({ day: rec.day, date: rec.date, offset: rec.bodyFatKg - gVal, value: rec.bodyFatKg });
        }
      }
    }

    const usedDates = new Set([...muscleAnchors, ...fatAnchors].map((anchor) => anchor.date));
    if (usedDates.size === 0) return uncalibrated;
    // Garmin 자료가 시작되기 전의 기록은 보정에 쓴 것(maxAnchorGapDays 안)만 남긴다. 더 옛 기록이 들어가면
    // 차트의 가로축이 몇 해로 늘고 감량 구성의 시작점이 그날로 바뀐다.
    const garminStartDay = garminPts[0].day;
    const records = inbodyOrdered.filter((rec) => rec.day >= garminStartDay || usedDates.has(rec.date));

    // 추세 체중. 추세가 없는 날(저울 기록보다 며칠 앞선 인바디 측정일)은 가까운 날의 추세로 채운다.
    const trendPts = [...ewmaByDate].map(([date, kg]) => ({ day: dayNumber(date), kg })).sort((a, b) => a.day - b.day);
    const trendKgs = trendPts.map((p) => p.kg);

    const recordByDate = new Map(records.map((rec) => [rec.date, rec]));
    const allDates = [...new Set([...garminByDate.keys(), ...recordByDate.keys()])].sort();
    const series = [];
    for (const date of allDates) {
      const day = dayNumber(date);
      const g = garminByDate.get(date) || null;
      const sm = smoothByDate.get(date) || { muscle: null, fat: null };
      const inb = recordByDate.get(date) || null;

      let muscleMassKg = null;
      let muscleSource = null;
      if (inb && inb.skeletalMuscleKg !== null) {
        muscleMassKg = round2(inb.skeletalMuscleKg);
        muscleSource = 'inbody';
      } else if (Number.isFinite(sm.muscle)) {
        const off = offsetAtDay(day, muscleAnchors);
        if (Number.isFinite(off)) {
          muscleMassKg = Math.max(0, round2(sm.muscle + off));
          muscleSource = 'calibrated';
        } else {
          muscleMassKg = round2(sm.muscle);
          muscleSource = 'garmin';
        }
      }

      let bodyFatKg = null;
      let fatSource = null;
      if (inb && inb.bodyFatKg !== null) {
        bodyFatKg = round2(inb.bodyFatKg);
        fatSource = 'inbody';
      } else if (Number.isFinite(sm.fat)) {
        const off = offsetAtDay(day, fatAnchors);
        if (Number.isFinite(off)) {
          bodyFatKg = Math.max(0, round2(sm.fat + off));
          fatSource = 'calibrated';
        } else {
          bodyFatKg = round2(sm.fat);
          fatSource = 'garmin';
        }
      }

      const rawDerivedWeight = (g && Number.isFinite(g.bodyFatKg) && Number.isFinite(g.bodyFatPercent) && g.bodyFatPercent > 0)
        ? (g.bodyFatKg / g.bodyFatPercent) * 100
        : null;
      // 인바디를 잰 날도 추세 체중을 쓴다. 그날만 인바디 체중을 쓰면 총감량이 튄다.
      const weightKg = interpolateGarminAt(day, trendPts, trendKgs, maxAnchorGapDays)
        ?? dailyByDate.get(date) ?? finiteNumber(g?.weightKg) ?? rawDerivedWeight ?? inb?.weightKg;

      let bodyFatPercent = null;
      if (inb && inb.bodyFatPct !== null) {
        bodyFatPercent = round2(inb.bodyFatPct);
      } else if (bodyFatKg !== null && Number.isFinite(weightKg) && weightKg > 0) {
        bodyFatPercent = round2((bodyFatKg / weightKg) * 100);
      } else if (g && Number.isFinite(g.bodyFatPercent)) {
        bodyFatPercent = round2(g.bodyFatPercent);
      }

      if (muscleMassKg === null && bodyFatKg === null && bodyFatPercent === null) continue;

      const inbodyAnchor = Boolean(inb && (inb.skeletalMuscleKg !== null || inb.bodyFatKg !== null || inb.bodyFatPct !== null));
      const isCalibrated = muscleSource === 'calibrated' || fatSource === 'calibrated';
      series.push({
        date,
        muscleMassKg,
        bodyFatKg,
        bodyFatPercent,
        weightKg: Number.isFinite(weightKg) ? round2(weightKg) : null,
        visceralFat: inb?.visceralFat ?? null,
        estimated: inbodyAnchor ? false : Boolean(g?.estimated),
        source: inbodyAnchor ? 'inbody' : (isCalibrated ? 'calibrated' : 'garmin'),
        inbodyAnchor,
        rawMuscleMassKg: g?.muscleMassKg ?? null,
        rawBodyFatKg: g?.bodyFatKg ?? null,
        rawBodyFatPercent: g?.bodyFatPercent ?? null,
      });
    }

    return {
      calibrated: true,
      series,
      records,
      meta: {
        inbodyCount: inbodyOrdered.length,
        usedCount: usedDates.size,
        muscleAnchorCount: muscleAnchors.length,
        fatAnchorCount: fatAnchors.length,
      },
    };
  }

  // 보정된 체성분 시계열과 인바디 기록으로 상단 핵심 수치(현재값 + 30일 대비)를 계산한다.
  function summarizeBodyComposition(series, inbodyRecords = [], currentRaw = {}) {
    const valid = Array.isArray(series) ? series.filter((p) => p && typeof p.date === 'string') : [];
    const latestOf = (field) => {
      for (let i = valid.length - 1; i >= 0; i -= 1) {
        if (Number.isFinite(valid[i][field])) return valid[i];
      }
      return null;
    };
    const delta30Of = (field) => {
      const latest = latestOf(field);
      if (!latest) return null;
      const latestDay = dayNumber(latest.date);
      const targetDay = latestDay - 30;
      let best = null;
      let bestDist = Infinity;
      for (const p of valid) {
        if (!Number.isFinite(p[field])) continue;
        const d = dayNumber(p.date);
        if (d > latestDay - 15) continue;
        const dist = Math.abs(d - targetDay);
        if (dist <= 7 && dist < bestDist) {
          bestDist = dist;
          best = p;
        }
      }
      return best ? round2(latest[field] - best[field]) : null;
    };

    const latestMusclePt = latestOf('muscleMassKg');
    const latestFatKgPt = latestOf('bodyFatKg');
    const latestFatPctPt = latestOf('bodyFatPercent');

    let latestVisceral = null;
    const sortedInb = [...(Array.isArray(inbodyRecords) ? inbodyRecords : [])]
      .filter((r) => r && typeof r.date === 'string' && Number.isFinite(r.visceralFat))
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    if (sortedInb.length) latestVisceral = sortedInb[sortedInb.length - 1].visceralFat;
    else if (Number.isFinite(currentRaw?.visceralFat)) latestVisceral = currentRaw.visceralFat;

    return {
      muscleMassKg: latestMusclePt ? latestMusclePt.muscleMassKg : null,
      muscleMassDelta30d: delta30Of('muscleMassKg'),
      bodyFatKg: latestFatKgPt ? latestFatKgPt.bodyFatKg : null,
      bodyFatKgDelta30d: delta30Of('bodyFatKg'),
      bodyFatPercent: latestFatPctPt ? latestFatPctPt.bodyFatPercent : null,
      bodyFatDelta30d: delta30Of('bodyFatPercent'),
      visceralFat: latestVisceral,
    };
  }

  window.GWAppHelpers = {
    THEME,
    breakdownTexts,
    WEEKLY_RULES,
    finiteNumber,
    isFiniteNumber,
    makeEl,
    nearestDay,
    trendOn,
    weeklyLosses,
    weighInsPerWeek,
    weekState,
    weeklyRate,
    weeklyAverages,
    bmiLabel,
    computeBmi,
    milestoneLadder,
    milestoneInsight,
    bodyCompositionBreakdown,
    calibrateBodyComposition,
    summarizeBodyComposition,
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
  };
})();
