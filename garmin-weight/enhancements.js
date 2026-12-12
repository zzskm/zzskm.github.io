'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const isFiniteNumber = (v) => v !== null && v !== '' && typeof v !== 'boolean' && Number.isFinite(Number(v));
  const { fmtWeekly, modelLabel, weeklyRate, fmtDateShort, WEEKLY_RULES } = window.GWAppHelpers;

  function isLowConfidence(summary) {
    return summary?.modelDiagnostics?.confidence?.level === 'low';
  }

  function hasWeights(summary) {
    return (summary?.series?.daily || []).some((p) => Number.isFinite(p.valueKg));
  }

  function longRangeCaveat(summary) {
    const longRange = summary?.modelDiagnostics?.longRange;
    if (!longRange || longRange.status === 'ok' || !hasWeights(summary)) return null;
    if (longRange.status === 'worse_than_flat' && isFiniteNumber(longRange.maeKg) && isFiniteNumber(longRange.flatMaeKg)) {
      return `3개월 값은 장기 추정입니다 · 84일 검증 오차 ${Number(longRange.maeKg).toFixed(2)} kg, 변화 없음 가정 ${Number(longRange.flatMaeKg).toFixed(2)} kg`;
    }
    return '3개월 값은 장기 추정입니다 · 84일 검증 표본이 아직 모자랍니다';
  }

  function readMae(backtest, horizon) {
    const value = backtest?.[horizon]?.maeKg;
    return isFiniteNumber(value) ? Number(value) : null;
  }

  const AUDIT_HORIZONS = ['7d', '14d', '28d', '84d'];

  function okMae(stats, horizon) {
    return stats?.[horizon]?.status === 'ok' ? readMae(stats, horizon) : null;
  }

  function shadowRow(diagnostics) {
    const gate = diagnostics.selectedModel || {};
    const audit = diagnostics.modelAudit || {};
    if (gate.status === 'shadow_leader' && audit[gate.name]) return { name: gate.name, passed: true };
    const baseStats = diagnostics.backtest || {};
    let best = null;
    Object.entries(audit).forEach(([name, stats]) => {
      if (name === 'kalman' || name === 'ewma_flat' || name === 'legacy_target_decay') return;
      const ratios = AUDIT_HORIZONS
        .map((h) => {
          const base = okMae(baseStats, h);
          const mae = okMae(stats, h);
          return base && mae !== null ? mae / base : null;
        })
        .filter((v) => v !== null);
      if (!ratios.length) return;
      const score = ratios.reduce((a, b) => a + b, 0) / ratios.length;
      if (!best || score < best.score) best = { name, score };
    });
    return best ? { name: best.name, passed: false } : null;
  }

  function renderModelAudit(summary) {
    const strip = $('modelStrip');
    if (!strip) return;

    let audit = $('modelAudit');
    if (!audit) {
      audit = document.createElement('div');
      audit.id = 'modelAudit';
      audit.className = 'model-audit';
      strip.appendChild(audit);
    }

    const diagnostics = summary?.modelDiagnostics || {};
    const counts = diagnostics.backtestSampleCounts || {};
    const models = diagnostics.modelAudit || {};
    const shadow = shadowRow(diagnostics);
    const hasLegacy = Boolean(models.legacy_target_decay);
    const showShadow = shadow && !(hasLegacy && shadow.name === 'legacy_target_decay');

    const rows = [
      { label: modelLabel('current'), stats: diagnostics.backtest || {}, operational: true },
      hasLegacy && { label: modelLabel('legacy_target_decay'), stats: models.legacy_target_decay || {} },
      showShadow && {
        label: `섀도 · ${modelLabel(shadow.name)}`,
        stats: models[shadow.name] || {},
        note: shadow.passed ? '게이트 통과 · 예측에는 쓰지 않음' : '게이트 미통과',
      },
      { label: modelLabel('kalman'), stats: models.kalman || {} },
      { label: modelLabel('ewma_flat'), stats: models.ewma_flat || {} },
    ].filter(Boolean);

    const best = Object.fromEntries(AUDIT_HORIZONS.map((h) => {
      const values = rows.map((row) => okMae(row.stats, h)).filter((v) => v !== null);
      return [h, values.length ? Math.min(...values) : null];
    }));

    const table = document.createElement('table');
    table.className = 'audit-table';
    const head = table.createTHead().insertRow();
    const corner = document.createElement('th');
    corner.scope = 'col';
    corner.textContent = '모델';
    head.appendChild(corner);
    AUDIT_HORIZONS.forEach((h) => {
      const th = document.createElement('th');
      th.scope = 'col';
      th.textContent = h.replace('d', '일');
      const n = document.createElement('span');
      n.className = 'audit-n';
      n.textContent = `n=${Number.isFinite(counts[h]) ? counts[h] : '–'}`;
      th.appendChild(n);
      head.appendChild(th);
    });

    const body = table.createTBody();
    rows.forEach((row) => {
      const tr = body.insertRow();
      if (row.operational) tr.className = 'is-operational';
      const th = document.createElement('th');
      th.scope = 'row';
      th.textContent = row.label;
      if (row.note) {
        const note = document.createElement('span');
        note.className = 'audit-note';
        note.textContent = row.note;
        th.appendChild(note);
      }
      tr.appendChild(th);
      AUDIT_HORIZONS.forEach((h) => {
        const td = tr.insertCell();
        const mae = okMae(row.stats, h);
        td.textContent = mae === null ? '–' : mae.toFixed(2);
        if (mae !== null && mae === best[h]) td.className = 'is-best';
      });
    });

    const label = document.createElement('p');
    label.className = 'audit-label';
    label.textContent = '모델 검증 · 예측 오차(MAE, kg)';
    const wrap = document.createElement('div');
    wrap.className = 'audit-table-wrap';
    wrap.appendChild(table);
    const verdict = document.createElement('p');
    verdict.className = 'audit-sub';
    const leader = diagnostics.selectedModel?.status === 'shadow_leader' ? modelLabel(diagnostics.selectedModel.name) : null;
    verdict.textContent = `${leader ? `섀도 후보 ${leader}이(가) 게이트를 통과했지만` : '게이트를 통과한 섀도 후보가 없고'} 예측은 운영 모델로 계산합니다. 모든 모델을 같은 기준 시점(n)으로 비교했습니다.`;
    audit.replaceChildren(label, wrap, verdict);
  }

  function renderPredictionGuard(summary) {
    const guard = $('predictionGuard');
    if (!guard) return;
    const titleEl = $('predictionGuardTitle');
    const textEl = $('predictionGuardText');
    const noteEl = $('predictionGuardNote');
    const caveat = longRangeCaveat(summary);

    if (!hasWeights(summary)) {
      guard.hidden = false;
      if (titleEl) titleEl.textContent = '기록 없음';
      if (textEl) textEl.textContent = '체중을 재면 추세와 예측을 보여 줍니다.';
      if (noteEl) noteEl.textContent = '';
    } else if (isLowConfidence(summary)) {
      const diagnostics = summary?.modelDiagnostics || {};
      const reasons = (diagnostics.confidence?.reasons || []).filter(Boolean);
      guard.hidden = false;
      if (titleEl) titleEl.textContent = '참고용 예측';
      if (textEl) {
        textEl.textContent = reasons.length
          ? reasons.join(' · ')
          : '최근 측정률이 낮아 예측 신뢰도가 낮습니다.';
      }
      if (noteEl) {
        const score = diagnostics.confidence?.score ?? 0;
        const measured = diagnostics.coverage?.measuredDays ?? '–';
        const total = diagnostics.coverage?.totalDays ?? 30;
        noteEl.textContent = `신뢰도 ${score}/6 · 측정 ${measured}/${total}일`;
      }
    } else if (caveat) {
      guard.hidden = false;
      if (titleEl) titleEl.textContent = '장기 추정';
      if (textEl) textEl.textContent = caveat;
      if (noteEl) noteEl.textContent = '12주 예측 참고용';
    } else {
      guard.hidden = true;
    }
  }

  // ---------- 주간 감량률 (상세 정보 아코디언 내부) ----------
  function fmtPctChange(lossPct) {
    if (!Number.isFinite(lossPct)) return '–';
    const magnitude = Math.abs(lossPct).toFixed(2);
    if (Number(magnitude) === 0) return `±${magnitude}%`;
    return `${lossPct > 0 ? '−' : '+'}${magnitude}%`;
  }

  const WEEK_STATE_LABELS = { fast: '빠름', ok: '적정', flat: '정체 수준', gain: '증가', unknown: '측정 부족' };
  const TRACK_MIN = -0.5;
  const TRACK_MAX = 1.5;
  const trackPos = (lossPct) => ((Math.max(TRACK_MIN, Math.min(TRACK_MAX, lossPct)) - TRACK_MIN) / (TRACK_MAX - TRACK_MIN)) * 100;

  function weeklyVerdict(rate) {
    const latest = rate.weeks[0];
    const judged = rate.weeks.slice(0, WEEKLY_RULES.plateauWeeks);
    if (rate.tooFast) return { tone: 'warn', text: `빠름 · 최근 7일 ${fmtPctChange(latest.lossPct)} (기준 ${WEEKLY_RULES.fastPct}%)` };
    if (rate.plateau === null) {
      const short = judged.filter((week) => week.state === 'unknown').length;
      return { tone: 'unknown', text: `판단할 수 없음 · 최근 ${WEEKLY_RULES.plateauWeeks}주 중 ${short}주가 측정 ${WEEKLY_RULES.minWeighInsPerWeek}회 미만` };
    }
    if (rate.plateau) return { tone: 'warn', text: `정체 · ${WEEKLY_RULES.plateauWeeks}주 연속 ${WEEKLY_RULES.plateauPct}% 미만` };
    return { tone: 'ok', text: `정체 아님 · 최근 7일 ${fmtPctChange(latest.lossPct)}` };
  }

  function node(tag, className, text, children = []) {
    const n = document.createElement(tag);
    if (className) n.className = className;
    if (text !== undefined && text !== null) n.textContent = text;
    children.forEach((child) => n.appendChild(child));
    return n;
  }

  function weeklyRow(week, reference) {
    const hasValue = week.weighIns > 0 && Number.isFinite(week.lossPct);
    const when = `${fmtDateShort(week.from, reference)}~${fmtDateShort(week.to, reference)}`;
    const track = node('span', 'weekly-track', null, [node('span', 'weekly-band'), node('span', 'weekly-zero')]);
    if (hasValue) {
      const barEl = node('span', 'weekly-bar');
      const zero = trackPos(0);
      const at = trackPos(week.lossPct);
      barEl.style.left = `${Math.min(zero, at).toFixed(2)}%`;
      barEl.style.width = `${Math.max(Math.abs(at - zero), 0.8).toFixed(2)}%`;
      track.appendChild(barEl);
    }
    const value = hasValue ? fmtPctChange(week.lossPct) : '–';
    const label = WEEK_STATE_LABELS[week.state];
    const row = node('li', 'weekly-row', null, [
      node('span', 'weekly-when', when),
      track,
      node('span', 'weekly-value', value),
      node('span', 'weekly-meta', `측정 ${week.weighIns}회`),
      node('span', 'weekly-state', label),
    ]);
    row.dataset.state = week.state;
    const kg = hasValue && Number.isFinite(week.changeKg)
      ? `, 추세 체중 ${week.changeKg > 0 ? '+' : week.changeKg < 0 ? '−' : '±'}${Math.abs(week.changeKg).toFixed(2)} kg`
      : '';
    const text = `${when}: ${hasValue ? `주간 변화 ${value}${kg}` : '변화를 알 수 없음'}, 측정 ${week.weighIns}회, ${label}`;
    row.title = text;
    track.setAttribute('role', 'img');
    track.setAttribute('aria-label', text);
    return row;
  }

  function renderWeeklyRate(summary) {
    const panel = $('weeklyPanel');
    if (!panel) return;
    const rate = hasWeights(summary) ? weeklyRate(summary, 4) : null;
    panel.hidden = !rate;
    if (!rate) return;
    const daily = summary.series.daily;
    const reference = daily[daily.length - 1].date;
    const shown = rate.weeks.filter((week) => week.to >= daily[0].date);
    $('weeklyRows').replaceChildren(...shown.map((week) => weeklyRow(week, reference)));
    const verdict = weeklyVerdict(rate);
    const verdictEl = $('weeklyVerdict');
    if (verdictEl) {
      verdictEl.textContent = verdict.text;
      verdictEl.dataset.tone = verdict.tone;
      verdictEl.className = `status-badge status-badge--${verdict.tone === 'warn' ? 'guardrail' : verdict.tone === 'ok' ? 'primary' : 'neutral'}`;
    }
    const recent = rate.weeks[0].weighIns;
    const need = WEEKLY_RULES.minWeighInsPerWeek;
    const lead = recent < need ? `최근 7일에 ${recent}회 쟀습니다(${need}회부터 판정). ` : '';
    $('weeklyNote').replaceChildren(
      node('span', 'weekly-note-lead', lead),
      node('span', 'weekly-legend-swatch'),
      document.createTextNode(` 색 띠는 주 ${WEEKLY_RULES.plateauPct}~${WEEKLY_RULES.fastPct}% 감량 구간, 세로선은 변화 없음입니다. `
        + `${WEEKLY_RULES.plateauPct}% 미만이 ${WEEKLY_RULES.plateauWeeks}주 이어지면 정체, ${WEEKLY_RULES.fastPct}%를 넘으면 빠름으로 봅니다.`),
    );
  }

  function scaleBar(trackClass, fillClass, pct) {
    const fill = node('span', fillClass);
    const ratio = Math.max(0, Math.min(100, pct)) / 100;
    fill.style.transform = `scaleX(${ratio.toFixed(4)})`;
    return node(trackClass === 'windows-bar-track' ? 'span' : 'div', trackClass, null, [fill]);
  }

  function detailRow(label, value, accent = false) {
    return node('div', accent ? 'detail-row detail-row-accent' : 'detail-row', null, [
      node('span', 'detail-row-label', label),
      node('span', 'detail-row-value', value),
    ]);
  }

  function renderDetails(s) {
    const diagnostics = s.modelDiagnostics || {};
    const tw = diagnostics.trendWindows || {};
    const rows = ['7d', '14d', '28d']
      .map((k) => ({ key: k, v: Number.isFinite(tw[k]?.weeklyLossKg) ? tw[k].weeklyLossKg : null }))
      .filter((r) => r.v !== null);
    const maxAbs = rows.length ? Math.max(...rows.map((r) => Math.abs(r.v)), 0.0001) : 1;
    const detailTrend = $('detailTrend');
    if (detailTrend) {
      const bars = rows.map((r) => node('div', r.key === '7d' ? 'windows-row is-recent' : 'windows-row', null, [
        node('span', null, r.key.replace('d', '일')),
        scaleBar('windows-bar-track', 'windows-bar-fill', (Math.abs(r.v) / maxAbs) * 100),
        node('span', 'windows-val', fmtWeekly(r.v)),
      ]));
      detailTrend.replaceChildren(bars.length ? node('div', 'windows-bars', null, bars) : node('p', 'detail-note', '표본 부족'));
    }

    const coverage = diagnostics.coverage || s.coverage || {};
    const detailQuality = $('detailQuality');
    if (detailQuality) {
      const dq = diagnostics.dataQuality || {};
      const outliers = dq.outlierCandidates ?? 0;
      const outlierLabel = isFiniteNumber(dq.outlierWindowDays) ? `이상치 · ${dq.outlierWindowDays}일` : '이상치';
      const outlierHelp = '추세에서 0.8 kg 넘게 벗어나 추세에 일부만 반영한 측정 수입니다.';
      const coveragePct = dq.recentCoveragePct ?? (coverage.last30Pct ?? 0);
      const outlierLevel = outliers <= 3 ? '낮음' : (outliers <= 8 ? '중간' : '높음');
      const coverageLevel = coveragePct >= 80 ? '좋음' : (coveragePct >= 50 ? '보통' : '부족');
      detailQuality.replaceChildren(node('div', 'quality-section', null, [
        node('div', 'quality-row', null, [
          Object.assign(node('span', 'quality-row-label', outlierLabel), { title: outlierHelp }),
          scaleBar('quality-bar-track', 'quality-bar-fill', outliers * 10),
          node('span', 'quality-val', `${outlierLevel}${outliers > 0 ? ` ${outliers}` : ''}`),
        ]),
        node('div', 'quality-row', null, [
          node('span', 'quality-row-label', '측정률'),
          scaleBar('quality-bar-track', 'quality-bar-fill quality-bar-fill--accent', coveragePct),
          node('span', 'quality-val', `${coverageLevel} ${Number(coveragePct).toFixed(0)}%`),
        ]),
      ]));
    }

    const calib = diagnostics.calibration || {};
    const eff = calib.exerciseEfficiency;
    const kcal = diagnostics.kcalPerKg;
    const detailMetabolic = $('detailMetabolic');
    if (detailMetabolic) {
      detailMetabolic.replaceChildren(
        node('p', null, `감량 반응: ${Number.isFinite(eff) ? (eff < 0.7 ? '운동 대비 변화 느림' : '운동 대비 변화 안정적') : '–'}`),
        node('p', null, `1 kg 변화 기준: ${Number.isFinite(kcal) ? `${Math.round(kcal).toLocaleString('ko-KR')} kcal` : '–'}`),
        node('p', null, calib.interpretation || ''),
      );
    }

    const detailMae = $('detailMae');
    if (detailMae) {
      const mae = (h) => {
        const bt = diagnostics.backtest?.[h];
        return bt?.status === 'ok' ? `${Number(bt.maeKg).toFixed(2)} kg` : '표본 부족';
      };
      const ciHitRate = s.predictionCI?.hitRate || {};
      const ci7 = Number.isFinite(ciHitRate['7d']) ? `${Math.round(Number(ciHitRate['7d']) * 100)}%` : '검증 대기';
      const longRange = diagnostics.longRange || {};
      const flatMae = isFiniteNumber(longRange.flatMaeKg) ? ` · 변화 없음 ${Number(longRange.flatMaeKg).toFixed(2)} kg` : '';
      detailMae.replaceChildren(
        detailRow('7일 예측 오차', mae('7d')),
        detailRow('14일 예측 오차', mae('14d')),
        detailRow('84일 예측 오차', `${mae('84d')}${diagnostics.backtest?.['84d']?.status === 'ok' ? flatMae : ''}`, longRange.status === 'worse_than_flat'),
        detailRow('7일 신뢰구간 적중률', ci7, true),
      );
    }
  }

  window.addEventListener('garmin-weight:summary-ready', (event) => {
    const summary = event.detail.summary;
    renderPredictionGuard(summary);
    renderModelAudit(summary);
    renderWeeklyRate(summary);
    renderDetails(summary);
  });
})();
