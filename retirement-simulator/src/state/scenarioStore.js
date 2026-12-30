import { KR_DEFAULTS, SCENARIO_COLORS } from "../model/defaults.js";
import { normalizeInput } from "./migration.js";
import { rollForwardAges, currentMonth } from "./planYear.js";
import { retireName } from "./planName.js";

const LS_KEY = "retirement-sim-v5";
const LEGACY_LS_KEYS = ["retirement-sim-v4", "retirement-sim-v3-stepwise", "retirement-sim-v2"];

function uid() { return Math.random().toString(36).slice(2, 9); }

// 2026-12 전에 쓰던 색. 파랑 둘과 보라가 서로 비슷해 새 색으로 바꿔 읽는다
const OLD_COLORS = ["#3b82f6", "#0ea5e9", "#f59e0b", "#8b5cf6"];
// 아직 쓰지 않은 첫 번째 색
function nextColor(scenarios) {
  const used = scenarios.map(s => s.color);
  return SCENARIO_COLORS.find(c => !used.includes(c)) ?? SCENARIO_COLORS[used.length % SCENARIO_COLORS.length];
}
function withPlanColors(scenarios) {
  const done = [];
  for (const s of scenarios) {
    const color = SCENARIO_COLORS[OLD_COLORS.indexOf(s.color)] ?? s.color;
    done.push({ ...s, color: color && !done.some(d => d.color === color) ? color : nextColor(done) });
  }
  return done;
}

function makeScenario(name, input, others = []) {
  return {
    id: uid(),
    name,
    color: nextColor(others),
    input: normalizeInput(input),
  };
}

function loadInitial(storage, year, month = currentMonth()) {
  let storageError = false;
  let warning = null;
  try { storage ??= globalThis.localStorage; } catch { storageError = true; warning = '이 브라우저에는 계획을 저장할 수 없습니다. 창을 닫으면 넣은 값이 사라집니다.'; }
  for (const key of [LS_KEY, ...LEGACY_LS_KEYS]) {
    try {
      let agesUpdated = false;
      const raw = storage?.getItem(key);
      if (!raw) continue;
      const obj = JSON.parse(raw);
      if (!Array.isArray(obj.scenarios) || !obj.scenarios.length) throw new Error('Invalid scenarios');
      const scenarios = withPlanColors(obj.scenarios.map(s => {
        if (!s?.input || typeof s.input !== 'object') throw new Error('Invalid scenario');
        const rolled = rollForwardAges(s.input, year);
        if (rolled.years > 0) agesUpdated = true;
        return { ...s, id: s.id || uid(), input: normalizeInput(rolled.input) };
      }));
      return { scenarios, activeId: scenarios.some(s=>s.id===obj.activeId)?obj.activeId:scenarios[0].id,
        isNew: false, storageError, warning, agesUpdated, wasLegacyMigrated: key === 'retirement-sim-v4' };
    } catch {
      if (key === LS_KEY) storageError = true;
      warning = '저장된 계획을 읽지 못했습니다. 원본은 지우지 않았습니다. 백업 파일이 있으면 ⋯ 메뉴에서 가져와 주세요.';
    }
  }
  const base = makeScenario(retireName(KR_DEFAULTS.retireAge), { ...KR_DEFAULTS, balanceMonth: month });
  return { scenarios: [base], activeId: base.id, isNew: true, storageError, warning, agesUpdated: false };
}
function saveScenarios(scenarios, activeId, storage) {
  try {
    storage ??= globalThis.localStorage;
    const raw = storage.getItem(LS_KEY);
    // Keep the exact pre-refactor payload before the first write. Do not replace it later.
    if (raw && !storage.getItem('retirement-sim-recovery-v5')) storage.setItem('retirement-sim-recovery-v5', raw);
    storage.setItem(LS_KEY, JSON.stringify({ scenarios, activeId }));
    return true;
  } catch { return false; }
}

const VERSION_KEY = "retirement-sim-assumptions-version";
const WIZARD_KEY = "retirement-sim-wizard-seen";

function readFlag(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function writeFlag(key, value) {
  try { localStorage.setItem(key, value); } catch {}
}

export { LS_KEY, LEGACY_LS_KEYS, uid, makeScenario, withPlanColors, loadInitial, saveScenarios, VERSION_KEY, WIZARD_KEY, readFlag, writeFlag };
