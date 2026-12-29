import { KR_DEFAULTS, SCENARIO_COLORS } from "../model/defaults.js";
import { normalizeInput } from "./migration.js";
import { rollForwardAges, currentMonth } from "./planYear.js";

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
  try { storage ??= globalThis.localStorage; } catch { storageError = true; warning = '브라우저 저장소에 접근할 수 없습니다. 이 탭의 변경사항은 새로고침 후 사라질 수 있습니다.'; }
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
      warning = '읽을 수 없는 저장 데이터가 있어 원본을 유지했습니다. 백업 파일로 복원하거나 다른 저장 설정을 확인해주세요.';
    }
  }
  const base = makeScenario(`퇴직 ${KR_DEFAULTS.retireAge}세`, { ...KR_DEFAULTS, balanceMonth: month });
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
const AUTO_NAME_RE = /^퇴직 \d+세$/;   // 자동 생성 이름만 퇴직 나이 변경 시 따라 바뀐다 (사용자가 붙인 이름은 보존)

function readFlag(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function writeFlag(key, value) {
  try { localStorage.setItem(key, value); } catch {}
}

// 시나리오 이름 인라인 편집 (Esc 취소 / Enter·포커스 이탈 확정)

export { LS_KEY, LEGACY_LS_KEYS, uid, makeScenario, withPlanColors, loadInitial, saveScenarios, VERSION_KEY, WIZARD_KEY, AUTO_NAME_RE, readFlag, writeFlag };
