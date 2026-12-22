/* Small, dependency-free calculations shared by the dashboard and its tests. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PersonalDashboard = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const defaults = () => ({start:{h:9,m:0},end:{h:18,m:0},baseH:8,baseM:0,breakH:1,breakM:0,notifyEnabled:false});
  const integer = (value, max, fallback) => Number.isInteger(value) && value >= 0 && value <= max ? value : fallback;
  function normalize(value) {
    const d = defaults(), s = value || {};
    for (const k of ['start','end']) {
      d[k].h = integer(s[k]?.h, 23, d[k].h);
      d[k].m = integer(s[k]?.m, 59, d[k].m);
    }
    for (const k of ['baseH','baseM','breakH','breakM']) d[k] = integer(s[k], k.endsWith('H') ? 23 : 59, d[k]);
    d.notifyEnabled = s.notifyEnabled === true;
    return d;
  }
  const minutes = t => t.h * 60 + t.m;
  function nudgeTime(time, delta) {
    const total = ((minutes(time) + delta) % 1440 + 1440) % 1440;
    return {h:Math.floor(total / 60), m:total % 60};
  }
  function work(state, now = new Date()) {
    const s = normalize(state), from = minutes(s.start), to = minutes(s.end);
    const start = new Date(now), end = new Date(now);
    start.setHours(s.start.h, s.start.m, 0, 0);
    end.setHours(s.end.h, s.end.m, 0, 0);
    if (to <= from) {
      end.setDate(end.getDate() + 1);
      if (now < start) {
        start.setDate(start.getDate() - 1);
        end.setDate(end.getDate() - 1);
      }
    }
    const total = (end - start) / 1000;
    const phase = now < start ? 'waiting' : now >= end ? 'done' : 'working';
    const elapsed = Math.max(0, Math.min(total, (now - start) / 1000));
    const remain = Math.max(0, Math.ceil((end - (now < start ? start : now)) / 1000));
    const breakM = s.breakH * 60 + s.breakM;
    const workM = Math.round(total / 60) - breakM;
    return {start,end,phase,elapsed,remain,percent:100 * elapsed / total,workM,breakM,extraM:workM - s.baseH * 60 - s.baseM};
  }
  const validDate = date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date));
  const dated = list => Array.isArray(list) ? list.filter(p => p && validDate(p.date)).sort((a,b) => a.date.localeCompare(b.date)) : [];
  function points(summary, days = 30) {
    const daily = dated(summary?.series?.daily);
    const lastDate = daily.at(-1)?.date;
    if (!lastDate) return [];
    const cutoff = Date.parse(lastDate) - (days - 1) * 86400000;
    return daily.filter(p => Number.isFinite(p.valueKg) && Number.isFinite(Date.parse(p.date)) && Date.parse(p.date) >= cutoff);
  }
  function weightChart(summary, days = 30, showPrediction = true) {
    const actual = points(summary, days);
    const lastDate = dated(summary?.series?.daily).at(-1)?.date;
    const cutoff = Date.parse(lastDate) - (days - 1) * 86400000;
    const trend = dated(summary?.series?.ewma).filter(p => Number.isFinite(p.valueKg) && Date.parse(p.date) >= cutoff && p.date <= lastDate);
    const enabled = summary?.modelDiagnostics?.trend?.predictionEnabled !== false;
    // Show two weeks so the forecast does not crowd out measured history.
    // The complete three-month forecast remains available to the summary cards.
    const forecastEnd = Date.parse(lastDate) + 14 * 86400000;
    const prediction = enabled && showPrediction ? dated(summary?.series?.prediction).filter(p =>
      Number.isFinite(p.valueKg) && p.date >= (actual.at(-1)?.date || lastDate || '') &&
      Date.parse(p.date) <= forecastEnd) : [];
    const central = new Map(prediction.map(p => [p.date,p.valueKg]));
    // Keep the original model's 80% band aligned with its published prediction.
    const band = dated(summary?.predictionCI?.series).filter(p => central.has(p.date) &&
      [p.central,p.lower80,p.upper80].every(Number.isFinite) && p.lower80 <= p.central && p.central <= p.upper80)
      .map(p => ({date:p.date,lower:central.get(p.date) - (p.central - p.lower80),upper:central.get(p.date) + (p.upper80 - p.central)}));
    // The published interval has no point for week 0, so the band used to begin a week after the forecast line.
    // Start it at the forecast's first point with zero width.
    const start = prediction[0];
    if (band.length && start && band[0].date > start.date) band.unshift({date:start.date,lower:start.valueKg,upper:start.valueKg});
    return {actual,trend,prediction,band,enabled};
  }
  function weightChange(summary) {
    const p = points(summary, 30);
    return p.length > 1 ? p.at(-1).valueKg - p[0].valueKg : null;
  }
  const finiteNumber = v => (v === null || v === undefined || v === '' || typeof v === 'boolean') ? null : (Number.isFinite(Number(v)) ? Number(v) : null);
  function bmiLabel(bmi) {
    if (!Number.isFinite(bmi)) return '';
    if (bmi < 18.5) return '저체중';
    if (bmi < 23.0) return '정상';
    if (bmi < 25.0) return '과체중';
    if (bmi < 30.0) return '비만 1단계';
    return '비만 2단계 이상';
  }
  function weightGoal(summary, config) {
    const c = summary?.current || {}, g = summary?.goal || {};
    const daily = dated(summary?.series?.daily);
    const firstDaily = daily.find(p => Number.isFinite(p.valueKg));
    const currentKg = finiteNumber(c.weightEwmaKg) ?? finiteNumber(c.weightKg);
    const measuredKg = finiteNumber(c.weightKg);
    const startKg = finiteNumber(config?.startWeightKg) ?? finiteNumber(g.startWeightKg) ?? (firstDaily ? firstDaily.valueKg : null);
    const checkpointKg = finiteNumber(config?.checkpointWeightKg) ?? finiteNumber(g.checkpointWeightKg);
    const targetKg = finiteNumber(config?.targetWeightKg) ?? finiteNumber(g.targetWeightKg);
    const extendedTargetKg = finiteNumber(config?.extendedTargetWeightKg) ?? finiteNumber(g.extendedTargetWeightKg);
    const heightCm = finiteNumber(config?.heightCm);
    const bmi = finiteNumber(c.bmi) ?? (measuredKg !== null && heightCm !== null && heightCm > 0 ? Math.round((measuredKg / ((heightCm / 100) ** 2)) * 10) / 10 : null);
    const totalKg = startKg !== null && targetKg !== null ? startKg - targetKg : null;
    const doneKg = startKg !== null && currentKg !== null ? Math.round((startKg - currentKg) * 10) / 10 : null;
    const pct = totalKg !== null && totalKg > 0 && currentKg !== null
      ? (currentKg <= targetKg ? 100 : Math.max(0, Math.min(100, ((startKg - currentKg) / totalKg) * 100)))
      : null;
    const remainingKg = finiteNumber(g.remainingKg) ?? (currentKg !== null && targetKg !== null ? Math.round((currentKg - targetKg) * 10) / 10 : null);
    const hasCheckpoint = checkpointKg !== null && startKg !== null && targetKg !== null && checkpointKg < startKg && checkpointKg > targetKg;
    const checkpointRemainingKg = checkpointKg !== null && currentKg !== null ? Math.round((currentKg - checkpointKg) * 10) / 10 : null;
    const checkpointReached = checkpointKg !== null && currentKg !== null ? currentKg <= checkpointKg : false;
    const checkpointPinPct = hasCheckpoint ? Math.max(8, Math.min(92, ((startKg - checkpointKg) / totalKg) * 100)) : null;

    // Next upcoming milestone matching garmin-weight ladder: -5%, checkpoint, -10%, BMI<25, main target
    let nextMilestone = null;
    if (startKg !== null && targetKg !== null && startKg > targetKg && currentKg !== null) {
      const lossPct = Math.round(((startKg - currentKg) / startKg) * 1000) / 10;
      const raw = [];
      const pct5 = Math.round(startKg * 0.95 * 10) / 10;
      if (pct5 < startKg && pct5 > targetKg) raw.push({ kind: 'pct', pct: 5, weightKg: pct5, label: '−5%', priority: 2 });
      if (hasCheckpoint) raw.push({ kind: 'checkpoint', weightKg: Math.round(checkpointKg * 10) / 10, label: '중간 목표', priority: 4 });
      const pct10 = Math.round(startKg * 0.90 * 10) / 10;
      if (pct10 < startKg && pct10 > targetKg) raw.push({ kind: 'pct', pct: 10, weightKg: pct10, label: '−10%', priority: 2 });
      if (heightCm !== null && heightCm > 0) {
        const hm = heightCm / 100;
        if (startKg / (hm * hm) >= 25.0) {
          const bmi25 = Math.floor((25.0 * hm * hm - 0.01) * 2) / 2;
          if (bmi25 < startKg && bmi25 > targetKg) raw.push({ kind: 'bmi', weightKg: Math.round(bmi25 * 10) / 10, label: 'BMI 25 아래', priority: 3 });
        }
      }
      raw.push({ kind: 'goal', weightKg: Math.round(targetKg * 10) / 10, label: '목표', priority: 5 });
      raw.sort((a, b) => b.weightKg - a.weightKg || b.priority - a.priority);
      const steps = [];
      for (const item of raw) {
        const prev = steps[steps.length - 1];
        if (prev && Math.abs(prev.weightKg - item.weightKg) <= 0.35) {
          if (item.priority > prev.priority) steps[steps.length - 1] = item;
        } else steps.push(item);
      }
      const next = steps.find(step => !((step.kind === 'pct' && lossPct >= step.pct) || currentKg <= step.weightKg + 1e-6));
      if (next) nextMilestone = { kind: next.kind, label: next.label, weightKg: next.weightKg, remainKg: Math.max(0.1, Math.round((currentKg - next.weightKg) * 10) / 10) };
    }
    return {
      startKg, checkpointKg, targetKg, extendedTargetKg, currentKg, bmi, bmiLabel: bmiLabel(bmi),
      doneKg, pct, remainingKg, hasCheckpoint, checkpointRemainingKg, checkpointReached, checkpointPinPct, nextMilestone,
    };
  }
  return { defaults, normalize, nudgeTime, work, points, weightChange, weightChart, bmiLabel, weightGoal };
});
