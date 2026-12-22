import { cachedScenarioBand } from "./model/cache.js";
import { useAnalysis } from "./features/analysis/useAnalysis.js";
import { serializeBackup, parseBackup } from "./state/backup.js";
import { applyInputPatch } from "./state/inputUpdates.js";
import { SECTION_FIELDS } from "./state/sections.js";
import React, { useState, useMemo, useEffect } from "react";
import { ASSUMPTIONS, CURRENT_YEAR } from "./model/assumptions.js";
import { UI_RANGES, KR_DEFAULTS, SCENARIO_COLORS } from "./model/defaults.js";
import { autoPensionStartAge, pensionClaimFactor, autoNpYears, npYearsFor } from "./model/pension.js";
import { isAlreadyRetired, serviceYearsAtRetirement, severanceMode, severancePatch } from "./model/effectiveInput.js";
import { mcVerdict, statusText } from "./insights/conclusion.js";
import { STRESS_PRESETS } from "./model/scenarios.js";
import { validateInput } from "./model/validation.js";
import { CompareMenu } from "./features/comparison/CompareMenu.jsx";
import { HouseholdPresetPicker } from "./features/comparison/HouseholdPresetPicker.jsx";
import { QuickEditor } from "./components/QuickEditor.jsx";
import { HOUSEHOLD_PRESETS, createHouseholdPresetInput } from "./features/comparison/householdPresets.js";
import { fmt만원, fmt만원월 } from "./utils/formatting.js";
import { useDebugMode, useIsMobile } from "./components/hooks.js";
import { FieldContext, Slider, NumberInput, SalaryInput } from "./components/NumericField.jsx";
import { Toggle, Section } from "./components/Section.jsx";
import { Conclusion } from "./features/results/Conclusion.jsx";
import { Adjustments } from "./features/results/Adjustments.jsx";
import { AssetChart } from "./features/results/AssetChart.jsx";
import { AgeTable } from "./features/results/AgeTable.jsx";
import { ResultDetails } from "./features/results/ResultDetails.jsx";
import { AssumptionsModal } from "./components/Modal.jsx";
import { SetupWizard } from "./features/wizard/SetupWizard.jsx";
import { normalizeInput } from "./state/migration.js";
import { AGES_UPDATED_NOTICE } from "./state/planYear.js";
import { LS_KEY, uid, makeScenario, loadInitial, saveScenarios, ADV_KEY, VERSION_KEY, WIZARD_KEY, AUTO_NAME_RE, readFlag, writeFlag } from "./state/scenarioStore.js";
import { ScenarioNameEditor } from "./features/comparison/ScenarioNameEditor.jsx";
import { DefaultReference } from "./components/DefaultReference.jsx";
import { HomePlanFields, homePlanSummary } from "./components/HomePlanFields.jsx";
import { UpgradeNotice } from "./features/upgrade/UpgradeNotice.jsx";
import { LateLifeCutField, CareFields } from "./components/LaterLifeFields.jsx";

const medicalScaleText = ASSUMPTIONS.lifeCycle.medicalMonthlyByAge.filter(r => r.amount > 0).map(r => `${r.fromAge}세 ${r.amount}만`).join(" · ");

function App() {
  const [initial] = useState(() => loadInitial());
  const [storageBlocked, setStorageBlocked] = useState(initial.storageError);
  const [scenarios, setScenarios] = useState(initial.scenarios);
  const [activeId, setActiveId] = useState(initial.activeId);
  const [advancedMode, setAdvancedMode] = useState(() => readFlag(ADV_KEY) === "1");
  const [editorMode, setEditorMode] = useState(() => readFlag("retirement-sim-editor-mode") === "full" ? "full" : "quick");
  const [showWizard, setShowWizard] = useState(() => initial.isNew);
  const [wizardSeen, setWizardSeen] = useState(() => readFlag(WIZARD_KEY) === "1");
  const [showAssumptions, setShowAssumptions] = useState(false); // C7
  const [activePresetId, setActivePresetId] = useState(null);
  const [resetArmed, setResetArmed] = useState(false);
  const debugMode = useDebugMode(); // C9
  const [mobileView, setMobileView] = useState("results"); // "results" | "inputs"
  const isMobile = useIsMobile(640);     // 차트 높이 등
  const isStacked = useIsMobile(1024);   // 입력/결과가 세로로 쌓이는 구간 → 탭 전환
  const [toast, setToast] = useState(() => {
    let message = initial.warning;
    if (!message && initial.wasLegacyMigrated) message = "개인연금이 투자성 자산에 통합되었습니다. 자산 항목을 다시 확인해주세요.";
    return [initial.agesUpdated && AGES_UPDATED_NOTICE, message].filter(Boolean).join(" ") || null;
  });

  // 예전 모델로 저장한 계획이 있으면 이전·새 결과를 닫을 때까지 보여준다. 새로 시작한 사람에게는 보이지 않는다
  const [upgradePlans, setUpgradePlans] = useState(() =>
    !initial.isNew && readFlag(VERSION_KEY) !== ASSUMPTIONS.version ? initial.scenarios.map(({ id, name, input }) => ({ id, name, input })) : null);
  const closeUpgrade = () => { writeFlag(VERSION_KEY, ASSUMPTIONS.version); setUpgradePlans(null); };
  useEffect(() => { if (initial.isNew) writeFlag(VERSION_KEY, ASSUMPTIONS.version); }, []);
  useEffect(() => { writeFlag(ADV_KEY, advancedMode ? "1" : "0"); }, [advancedMode]);
  useEffect(() => { writeFlag("retirement-sim-editor-mode", editorMode); }, [editorMode]);

  useEffect(() => {
    if (!toast || toast.includes(AGES_UPDATED_NOTICE)) return;   // 한 번만 뜨므로 직접 닫을 때까지 둔다
    const t = setTimeout(() => setToast(null), Math.max(6000, toast.length * 130));
    return () => clearTimeout(t);
  }, [toast]);

  // 리셋 버튼: 첫 클릭은 확인 단계, 3초 안에 다시 누르면 실행
  useEffect(() => {
    if (!resetArmed) return;
    const t = setTimeout(() => setResetArmed(false), 3000);
    return () => clearTimeout(t);
  }, [resetArmed]);

  useEffect(() => {
    if (!storageBlocked && !saveScenarios(scenarios, activeId)) setToast("설정을 저장하지 못했습니다. JSON 백업을 내려받아 보관해주세요.");
  }, [scenarios, activeId, storageBlocked]);

  const active = scenarios.find(s => s.id === activeId) || scenarios[0];
  const setInputField = (k) => (v) => {
    setScenarios(prev => prev.map(s => {
      if (s.id !== active.id) return s;
      const newInput = normalizeInput({ ...s.input, [k]: v, _sources: { ...s.input._sources, [k]: "user" } });
      const update = { ...s, input: newInput };
      if (k === "retireAge" && AUTO_NAME_RE.test(s.name)) update.name = `퇴직 ${v}세`;
      return update;
    }));
  };
  const setInputPatch = (patch, options) => {
    setScenarios(prev => prev.map(s =>
      s.id === active.id ? { ...s, input: applyInputPatch(s.input, patch, options) } : s
    ));
  };
  const renameScenario = (id, name) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setScenarios(prev => prev.map(s => s.id === id ? { ...s, name: trimmed } : s));
  };
  const addChild = () => {
    if (active.input.children.length >= 5) return;
    setInputField("children")([
      ...active.input.children,
      { id: uid(), birthYear: CURRENT_YEAR - Math.max(0, active.input.currentAge - 35) },
    ]);
  };
  const updateChild = (id, birthYear) => {
    setInputField("children")(active.input.children.map(c => c.id === id ? { ...c, birthYear } : c));
  };
  const removeChild = (id) => {
    setInputField("children")(active.input.children.filter(c => c.id !== id));
  };

  // 비교할 퇴직 나이는 +5, −5, +10 순으로 제안한다
  const nextRetireAge = (() => {
    const { currentAge, retireAge } = active.input;
    const age = Math.min(75, Math.max(currentAge + 1, 25, retireAge + ([5, -5, 10][scenarios.length - 1] ?? 5)));
    return age === retireAge ? null : age;
  })();
  const addPlan = (name, input) => {
    if (scenarios.length >= SCENARIO_COLORS.length) return;
    const next = makeScenario(name, input, scenarios.length);
    setScenarios(prev => [...prev, next]);
    setActiveId(next.id);
  };
  const addRetirementPlan = () => addPlan(`퇴직 ${nextRetireAge}세`, { ...active.input, retireAge: nextRetireAge });
  const copyPlan = () => addPlan(`${active.name} 복사`, active.input);

  const removeScenario = (id) => {
    if (scenarios.length <= 1) return;
    const next = scenarios.filter(s => s.id !== id);
    setScenarios(next);
    // 프리셋 시나리오가 모두 사라지면 프리셋 상태 초기화
    if (!next.some(s => s.origin?.startsWith("preset:"))) setActivePresetId(null);
    if (activeId === id) setActiveId(next[0].id);
  };

  // Household starter scenarios are isolated from exploratory comparison presets.
  // Avoid mixing the user's existing financial inputs with unrelated sample values.
  const addHouseholdPreset = (id) => {
    if (scenarios.length >= SCENARIO_COLORS.length) return;
    const preset = HOUSEHOLD_PRESETS.find(p=>p.id===id);
    if (!preset) return;
    const next = makeScenario(`중위소득 · ${preset.label}`, createHouseholdPresetInput(id), scenarios.length);
    setScenarios(prev=>[...prev,next]);
    setActiveId(next.id);
    setActivePresetId(null);
  };
  const replaceWithHouseholdPreset = (id) => {
    const preset = HOUSEHOLD_PRESETS.find(p=>p.id===id);
    if (!preset) return;
    setScenarios(prev=>prev.map(s=>s.id===active.id
      ? {...s,name:`중위소득 · ${preset.label}`,input:createHouseholdPresetInput(id),origin:undefined}
      : s));
    setActivePresetId(null);
  };

  const resetActive = () => {
    if (!resetArmed) { setResetArmed(true); return; }
    setResetArmed(false);
    setScenarios(prev => prev.map(s => s.id === activeId ? { ...s, input: normalizeInput(KR_DEFAULTS) } : s));
  };

  const applyPreset = (preset) => {
    // 기존 프리셋 시나리오 제거 (origin이 "preset:"으로 시작하는 것들)
    const manual = scenarios.filter(s => !s.origin || !s.origin.startsWith("preset:"));
    const baseInput = active.input;
    const generated = preset.generate(baseInput);
    // 총 시나리오 수를 SCENARIO_COLORS 수(4) 이하로 제한
    const maxNew = Math.max(0, SCENARIO_COLORS.length - manual.length);
    const trimmed = generated.slice(0, maxNew);
    if (trimmed.length === 0) return;
    const newScenarios = trimmed.map((g, idx) => ({
      id: uid(),
      name: g.suffix,
      color: SCENARIO_COLORS[(manual.length + idx) % SCENARIO_COLORS.length],
      input: normalizeInput({ ...baseInput, ...g.patch }),
      origin: `preset:${preset.id}`,
    }));
    setScenarios([...manual, ...newScenarios]);
    setActivePresetId(preset.id);
  };

  const clearPreset = () => {
    setScenarios(prev => prev.filter(s => !s.origin || !s.origin.startsWith("preset:")));
    setActivePresetId(null);
  };

  const applyInsightAsNewScenario = (ins) => {
    if (scenarios.length >= SCENARIO_COLORS.length) return;
    const newInput = normalizeInput({ ...active.input, ...(typeof ins.patch === "function" ? ins.patch(active.input) : ins.patch) });
    const nextColor = SCENARIO_COLORS[scenarios.length];
    const newId = uid();
    setScenarios(prev => [...prev, { id: newId, name: ins.label, color: nextColor, input: newInput }]);
    setActiveId(newId);
  };

  const markWizardSeen = () => { writeFlag(WIZARD_KEY, "1"); setWizardSeen(true); };
  const openWizard = () => { setShowWizard(true); markWizardSeen(); };
  const closeWizard = () => { setShowWizard(false); markWizardSeen(); };

  const handleWizardComplete = ({input: result, createComparison}) => {
    const updatedName = `퇴직 ${result.retireAge}세`;
    const laterAge = Math.min(75, result.retireAge + 2);
    setScenarios(prev => {
      const updated = prev.map(s => s.id === active.id
        ? { ...s, name: AUTO_NAME_RE.test(s.name) ? updatedName : s.name, input: normalizeInput(result) }
        : s);
      // 처음 설정할 때만 '퇴직 +5세' 비교 시나리오를 자동 추가 (다시 실행할 때마다 쌓이지 않도록)
      if (createComparison && !isAlreadyRetired(result) && prev.length < SCENARIO_COLORS.length && laterAge !== result.retireAge)
        updated.push(makeScenario(`퇴직 ${laterAge}세`, { ...result, retireAge: laterAge }, 1));
      return updated;
    });
    closeWizard();
  };

  // 결과 계산
  const bandsById = useMemo(() => {
    const m = new Map();
    for (const s of scenarios) m.set(s.id, cachedScenarioBand(s.input));
    return m;
  }, [scenarios]);

  const activeBand = bandsById.get(active.id);
  const activeResult = activeBand.mid;

  // C10: 몬테카를로 + 개선 제안 — 렌더 밖에서 디바운스 계산 (입력 안정화 300ms 후 1회, 활성 시나리오만).
  // 결론 문장은 바로 바뀌고, 성공확률과 조정안만 계산 중이라고 표시한다.
  const analysis = useAnalysis(active.input);
  const mcState = analysis.state;
  const mcStale = analysis.stale;
  const mcResult = !mcStale ? mcState?.mc ?? null : null;
  const insights = !mcStale ? mcState?.insights ?? null : null;
  const targets = !mcStale ? mcState?.targets ?? null : null;

  // 기본값 대비 변경 여부 헬퍼 (슬라이더 강조 표시용)
  const normalizedDefaults = useMemo(() => normalizeInput(KR_DEFAULTS), []);
  const changedFrom = (field) => {
    const cur = i[field]; const def = normalizedDefaults[field];
    if (typeof def === "number") return Math.abs(cur - def) > 0.001;
    return cur !== def;
  };

  const i = active.input;

  // C9: 입력 정합성 검증
  const validationWarnings = useMemo(() => validateInput(i), [i]);

  // C9: 디버그 콘솔 로그
  useEffect(() => {
    if (!debugMode) return;
    const bEnd = activeResult.assetBucketsAtEnd;
    const bTotal = bEnd.savings + bEnd.investments;
    const yaf = activeResult.yearlyAssetFlow;
    const lastY = yaf[yaf.length - 1] ?? {};
    const retireY = yaf.find(y => y.age === i.retireAge) ?? {};
    const warnings = validateInput(i);

    console.group(`[RetireSim Debug] 시나리오: ${active.name}`);
    console.table({
      준비율: activeResult.readinessRatio + "%",
      자산소진: activeResult.depletionAge ? activeResult.depletionAge + "세" : "없음",
      시뮬종료나이: activeResult.simEndAge + "세",
      퇴직시금융자산: fmt만원(activeResult.totalAssetsAtRetirement),
      브릿지인출: fmt만원(activeResult.bridgeShortfall),
      본인연금월: fmt만원월(activeResult.selfNpMonthly),
      배우자연금월: fmt만원월(activeResult.spouseNpMonthly),
      스트레스테스트: i.stressTest,
      주거모드: i.housingMode,
      "종료_저축성": fmt만원(bEnd.savings) + (bTotal > 0 ? ` (${Math.round(bEnd.savings/bTotal*100)}%)` : ""),
      "종료_투자성": fmt만원(bEnd.investments) + (bTotal > 0 ? ` (${Math.round(bEnd.investments/bTotal*100)}%)` : ""),
      "종료_순자산": fmt만원(lastY.netWorth ?? 0),
      "종료_금융자산": fmt만원(lastY.financialAssets ?? 0),
      "퇴직시_관리비월": fmt만원월(retireY.maintMonthly ?? 0),
      "퇴직시_주거비월": fmt만원월(retireY.rentMonthly ?? 0),
      cascade이벤트: activeResult.downsizeEvents.length + "건",
    });
    if (activeResult.downsizeEvents.length > 0) {
      console.group("cascade 이벤트");
      console.table(activeResult.downsizeEvents);
      console.groupEnd();
    }
    if (warnings.length > 0) {
      console.group("입력 검증 경고");
      console.table(warnings);
      console.groupEnd();
    }
    console.log("yearlyAssetFlow:", yaf);
    console.groupEnd();
  }, [activeResult, debugMode, active.name, i]);

  // 입력 모드·시나리오가 바뀌면 (세로 배치일 때) 화면 맨 위에서 시작
  const switchMobileView = (view) => {
    setMobileView(view);
    try { window.scrollTo({ top: 0 }); } catch {}
  };

  const lifeQuickPick = [85, 90, 95];
  const lifeQuickActive = (age) => i.selfLifeExpectancy === age && (!i.spouseEnabled || i.spouseLifeExpectancy === age);
  const applyLifespan = (age) => setInputPatch({
    selfLifeExpectancy: age,
    ...(i.spouseEnabled ? { spouseLifeExpectancy: age } : {}),
  });
  const householdNet = i.selfCurrentSalary + (i.spouseEnabled ? (i.spouseCurrentSalary ?? 0) : 0);

  const fieldErrors = {};
  const alreadyRetired = isAlreadyRetired(i);
  if (i.selfLifeExpectancy <= Math.max(i.currentAge, i.retireAge)) fieldErrors.selfLifeExpectancy = '계획 수명은 현재·퇴직 나이보다 커야 합니다.';
  if (i.spouseEnabled && i.spouseLifeExpectancy <= i.spouseCurrentAge) fieldErrors.spouseLifeExpectancy = '배우자 계획 수명을 확인해주세요.';
  const resetFields = fields => {
    const patch = Object.fromEntries(fields.map(k=>[k,k === "projectionStress" ? false : KR_DEFAULTS[k]]));
    setInputPatch(patch, { source: "default" });
  };
  const exportJSON = () => {
    try {
      const url=URL.createObjectURL(new Blob([serializeBackup(scenarios,activeId)],{type:'application/json'}));
      const a=document.createElement('a'); a.href=url; a.download='retirement-scenarios.json'; a.click(); setTimeout(()=>URL.revokeObjectURL(url),1000);
    } catch (error) { setToast(`백업 실패: ${error.message}`); }
  };
  const importJSON = async event => {
    const file=event.target.files?.[0]; event.target.value=''; if(!file) return;
    try {
      if(file.size>2_000_000) throw new Error('백업 파일은 2MB 이하여야 합니다.');
      const restored=parseBackup(await file.text());
      // Import appends instead of replacing the current plans.
      const additions=restored.scenarios.map(s=>({...s,id:uid()}));
      setScenarios(prev=>[...prev,...additions]); setActiveId(additions[0].id); setStorageBlocked(false);
      setToast(`백업을 비교 시나리오로 추가했습니다. 기존 설정은 유지됩니다.${restored.olderModel?' 예전 계산 방식으로 만든 백업이라 결과가 달라질 수 있습니다.':''}${restored.agesUpdated?` ${AGES_UPDATED_NOTICE}`:''}`);
    } catch(error) { setToast(`가져오기 실패: ${error.message}`); }
  };

  return (
    <FieldContext.Provider value={{input:i,errors:fieldErrors,onReset:k=>resetFields([k]),onResetSection:title=>resetFields(SECTION_FIELDS[title]??[])}}>
    <div className="min-h-screen">
      {showWizard && (
        <SetupWizard
          key={active.id}
          scenarioId={active.id}
          initial={active.input}
          onComplete={handleWizardComplete}
          onClose={closeWizard}
        />
      )}
      {showAssumptions && <AssumptionsModal onClose={() => setShowAssumptions(false)} />}

      <div className="max-w-7xl mx-auto px-4 py-2 flex gap-3 flex-wrap text-xs">
        <button type="button" onClick={exportJSON} className="underline">JSON 백업 내보내기</button>
        <label className="underline flex items-center gap-2">JSON 가져오기<input type="file" accept=".json,application/json" onChange={importJSON} className="max-w-[200px]" /></label>
        {storageBlocked && <p role="alert">저장 원본 보호를 위해 자동 저장이 중단되었습니다. JSON으로 백업해주세요.</p>}
      </div>
      <header className="border-b border-slate-200 bg-white sticky top-0 z-10">
        <div className="max-w-7xl mx-auto px-4 py-2.5">
          <div className="flex items-baseline gap-3 flex-wrap justify-between">
            <div className="flex items-baseline gap-3">
              <h1 className="text-base font-semibold">은퇴 현금흐름 시뮬레이터</h1>
              <span className="text-xs text-slate-500 hidden md:inline">노후에 돈이 모자라지 않는지 미리 확인</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={() => setShowAssumptions(true)}
                className="text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 transition-colors"
                title="시뮬레이션에 사용된 가정과 상수를 확인합니다"
              >ⓘ 가정</button>
              <button
                onClick={openWizard}
                className={`text-sm px-3 py-1.5 rounded-lg font-medium transition-all bg-slate-900 text-white hover:bg-slate-700 shadow-sm ${!wizardSeen ? "ring-2 ring-amber-300 ring-offset-2 animate-pulse" : ""}`}
                title="기본 정보 몇 가지만 입력하면 자동으로 시나리오를 만들어 드립니다"
              >🪄 빠른 설정</button>
            </div>
          </div>
          {/* 입력/결과가 세로로 쌓이는 화면(<1024px): 결과/입력 토글 */}
          {isStacked && (
            <div className="mt-1.5 flex gap-1 text-xs bg-slate-100 rounded-lg p-0.5 w-fit" role="tablist" aria-label="화면 전환">
              <button
                id="results-tab"
                role="tab"
                aria-selected={mobileView === "results"}
                aria-controls="results-panel"
                onClick={() => switchMobileView("results")}
                className={`px-4 py-1.5 rounded-md transition-all ${mobileView === "results" ? 'bg-white shadow text-slate-900 font-medium' : 'text-slate-500'}`}
              >결과</button>
              <button
                id="inputs-tab"
                role="tab"
                aria-selected={mobileView === "inputs"}
                aria-controls="inputs-panel"
                onClick={() => switchMobileView("inputs")}
                className={`px-4 py-1.5 rounded-md transition-all ${mobileView === "inputs" ? 'bg-white shadow text-slate-900 font-medium' : 'text-slate-500'}`}
              >입력</button>
            </div>
          )}
          {/* 시나리오 탭 */}
          <div className="mt-1.5 flex items-center gap-1 -mb-px">
            <div className="flex items-center gap-1 overflow-x-auto min-w-0">
              {scenarios.map(s => (
                <div key={s.id} className={`scenario-tab flex items-center gap-1 px-2 py-1 rounded-t border-b-2 transition-colors shrink-0 ${s.id === activeId ? 'border-current bg-slate-50' : 'border-transparent hover:bg-slate-50'}`} style={{ color: s.color }}>
                  <button
                    onClick={() => setActiveId(s.id)}
                    aria-current={s.id === activeId ? "true" : undefined}
                    className="text-xs font-medium"
                  >{isMobile && s.name.length > 6 ? s.name.slice(0, 6) + '…' : s.name}</button>
                  {scenarios.length > 1 && <span className="text-xs text-slate-700 whitespace-nowrap" data-plan-status>{statusText(bandsById.get(s.id).mid)}</span>}
                  {scenarios.length > 1 && (
                    <button onClick={() => removeScenario(s.id)} className="text-xs text-slate-500 hover:text-red-500 px-0.5" title="삭제" aria-label={`${s.name} 시나리오 삭제`}>×</button>
                  )}
                </div>
              ))}
            </div>
            <CompareMenu input={i} scenarios={scenarios} nextRetireAge={nextRetireAge} activePresetId={activePresetId}
              onAddRetirement={addRetirementPlan} onCopy={copyPlan} onPreset={applyPreset} onClearPreset={clearPreset} />
          </div>
        </div>
      </header>

      <main className={`max-w-7xl mx-auto px-4 py-5 grid grid-cols-1 lg:grid-cols-12 gap-5 ${isStacked && mobileView === "inputs" ? "pb-24" : ""}`}>
        {/* 입력 패널 */}
        <aside
          id="inputs-panel"
          role={isStacked ? "tabpanel" : undefined}
          aria-labelledby={isStacked ? "inputs-tab" : undefined}
          className={`lg:col-span-4 xl:col-span-3 ${isStacked && mobileView !== "inputs" ? "hidden" : ""}`}
        >
          <div className="lg:sticky lg:top-24 bg-white rounded-xl border border-slate-200 p-4 lg:max-h-[calc(100vh-7rem)] lg:overflow-y-auto">
            <div className="mb-3 pb-2 border-b border-slate-100 flex items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="text-[11px] uppercase tracking-wider text-slate-500">편집 중</div>
                <ScenarioNameEditor key={active.id} name={active.name} color={active.color} onRename={(n) => renameScenario(active.id, n)} />
              </div>
              <div className="flex gap-1 text-xs bg-slate-100 rounded-lg p-0.5 shrink-0" role="group" aria-label="입력 범위">
                <button type="button" aria-pressed={editorMode==="quick"} onClick={()=>setEditorMode("quick")} className={`px-2.5 py-1 rounded-md transition-all ${editorMode==="quick" ? 'bg-white shadow text-slate-900 font-medium' : 'text-slate-500 hover:text-slate-700'}`}>간편</button>
                <button type="button" aria-pressed={editorMode==="full"} onClick={()=>setEditorMode("full")} className={`px-2.5 py-1 rounded-md transition-all ${editorMode==="full" ? 'bg-white shadow text-slate-900 font-medium' : 'text-slate-500 hover:text-slate-700'}`}>전체</button>
              </div>
            </div>

            {/* 2026 median-income household starters, distinct from comparison presets. */}
            <HouseholdPresetPicker onAdd={addHouseholdPreset} onReplace={replaceWithHouseholdPreset}
              canAdd={scenarios.length < SCENARIO_COLORS.length} />

            {editorMode === "quick" ? (
              <QuickEditor input={i} onChange={setInputField} onPatch={setInputPatch} onDetailed={()=>setEditorMode("full")} />
            ) : <>
            <div className="flex items-center justify-between gap-2 mt-3 mb-3 rounded-md bg-slate-50 p-2">
              <span className="text-[11px] text-slate-600">상세 설정 범위</span>
              <div className="flex gap-1 text-xs" role="group" aria-label="상세 입력 범위">
                <button type="button" aria-pressed={!advancedMode} onClick={()=>setAdvancedMode(false)} className={`border rounded px-2 py-1 ${!advancedMode?'bg-slate-900 text-white':'bg-white text-slate-600'}`}>기본</button>
                <button type="button" aria-pressed={advancedMode} onClick={()=>setAdvancedMode(true)} className={`border rounded px-2 py-1 ${advancedMode?'bg-slate-900 text-white':'bg-white text-slate-600'}`}>고급</button>
              </div>
            </div>

            {/* 프로필 */}
            <DefaultReference />
            <Section title="프로필" defaultOpen summary={`${i.currentAge}→${i.retireAge}→${i.selfPensionStartAge}세`}>
              <Slider label="현재 나이" value={i.currentAge} {...UI_RANGES.currentAge} fieldKey="currentAge" onChange={setInputField("currentAge")} format={v => `${v}세`} changed={changedFrom("currentAge")} />
              <Slider label="퇴직 나이" value={i.retireAge} {...UI_RANGES.retireAge} fieldKey="retireAge" onChange={setInputField("retireAge")} format={v => `${v}세`} changed={changedFrom("retireAge")} hint={alreadyRetired ? "이미 은퇴한 계획으로 계산합니다. 받은 퇴직금은 금융자산에 넣어 주세요." : undefined} />
              <Slider label={i.spouseEnabled ? "계획 수명 (본인)" : "계획 수명"} value={i.selfLifeExpectancy} {...UI_RANGES.selfLifeExpectancy} fieldKey="selfLifeExpectancy" onChange={setInputField("selfLifeExpectancy")} format={v => `${v}세`} changed={changedFrom("selfLifeExpectancy")}
                hint="통계청 2024: 40세 기대여명 남 41.9년·여 47.4년(평균 약 82·87세). 평균은 절반이 그보다 오래 산다는 뜻이라 90세 전후를 권장합니다." />
              <div className="flex items-center gap-1.5 -mt-1 mb-3 flex-wrap" role="group" aria-label="계획 수명 빠른 선택">
                <span className="text-[11px] text-slate-500">빠른 선택</span>
                {lifeQuickPick.map(age => (
                  <button key={age} type="button" aria-pressed={lifeQuickActive(age)} onClick={() => applyLifespan(age)}
                    className={`px-2.5 py-1 rounded-full border text-[11px] transition-colors ${lifeQuickActive(age) ? "bg-slate-900 text-white border-slate-900" : "border-slate-300 text-slate-600 hover:bg-slate-50"}`}>{age}세</button>
                ))}
                {i.spouseEnabled && <span className="text-[11px] text-slate-500">부부 공통</span>}
              </div>
              {advancedMode && (
                <Slider label="국민연금 개시 나이" value={i.selfPensionStartAge} {...UI_RANGES.selfPensionStartAge} fieldKey="selfPensionStartAge" onChange={setInputField("selfPensionStartAge")} format={v => `${v}세`} hint={`법정 ${autoPensionStartAge(i.currentAge)}세 · 조기 −6%/연기 +7.2%/년 → 수령액 ×${pensionClaimFactor(i.selfPensionStartAge, autoPensionStartAge(i.currentAge)).toFixed(2)}`} />
              )}
            </Section>

            {/* 가구 (배우자·자녀) — 기본 모드에서도 바로 편집 */}
            <Section title="가구" summary={`${i.spouseEnabled ? "부부" : "1인"} · 자녀 ${i.children.length}명`}>
              <Toggle label="배우자 반영" value={i.spouseEnabled} fieldKey="spouseEnabled" onChange={setInputField("spouseEnabled")} hint="배우자의 소득·연금·수명을 함께 계산" />
              {i.spouseEnabled && <>
                <Slider label="배우자 현재 나이" value={i.spouseCurrentAge} {...UI_RANGES.spouseCurrentAge} fieldKey="spouseCurrentAge" onChange={setInputField("spouseCurrentAge")} format={v => `${v}세`} />
                <Slider label="배우자 퇴직 나이" value={i.spouseRetireAge} {...UI_RANGES.spouseRetireAge} fieldKey="spouseRetireAge" onChange={setInputField("spouseRetireAge")} format={v => `${v}세`} />
                {advancedMode && <>
                  <Slider label="배우자 계획 수명" value={i.spouseLifeExpectancy} {...UI_RANGES.spouseLifeExpectancy} fieldKey="spouseLifeExpectancy" onChange={setInputField("spouseLifeExpectancy")} format={v => `${v}세`} />
                  <Slider label="배우자 국민연금 개시" value={i.spousePensionStartAge} {...UI_RANGES.spousePensionStartAge} fieldKey="spousePensionStartAge" onChange={setInputField("spousePensionStartAge")} format={v => `${v}세`} hint={`법정 ${autoPensionStartAge(i.spouseCurrentAge)}세 → 수령액 ×${pensionClaimFactor(i.spousePensionStartAge, autoPensionStartAge(i.spouseCurrentAge)).toFixed(2)}`} />
                </>}
              </>}
              <div className="mt-1 pt-2 border-t border-slate-100">
                <div className="text-xs text-slate-700 font-medium mb-2">자녀</div>
                {i.children.length === 0 && <p className="text-xs text-slate-500 mb-2">자녀 없음</p>}
                {i.children.map((child, idx) => (
                  <div key={child.id} className="flex items-end gap-2 mb-2">
                    <div className="flex-1">
                      <NumberInput
                        label={`자녀 ${idx + 1} 현재 나이 (${child.birthYear}년생)`}
                        value={CURRENT_YEAR - child.birthYear}
                        onChange={v => updateChild(child.id, CURRENT_YEAR - Math.min(40, Math.max(0, v ?? 0)))}
                        suffix="세"
                      />
                    </div>
                    <button onClick={() => removeChild(child.id)} className="mb-3 px-2 py-1.5 text-xs rounded border border-slate-200 text-slate-600 hover:text-red-600" aria-label={`자녀 ${idx + 1} 삭제`}>삭제</button>
                  </div>
                ))}
                {i.children.length < 5 && (
                  <button onClick={addChild} className="mb-3 px-2.5 py-1.5 text-xs rounded border border-slate-200 text-slate-600 hover:bg-slate-50">+ 자녀 추가</button>
                )}
                {advancedMode && (
                  <Slider label="사교육비 강도" value={i.childCostMultiplier} {...UI_RANGES.childCostMultiplier} fieldKey="childCostMultiplier" onChange={setInputField("childCostMultiplier")} format={v => `${v.toFixed(1)}×`} hint="1.0 = 표준 (0~6세 50 / 초중고 80 / 대학 150만원 월)" />
                )}
              </div>
            </Section>

            {/* 소득 */}
            <Section title="소득" defaultOpen summary={`세후 ${fmt만원(householdNet)}/년`}>
              <SalaryInput
                name="본인 소득"
                netAnnual={i.selfCurrentSalary}
                basis={i.selfSalaryBasis ?? "gross"}
                onChangeNet={setInputField("selfCurrentSalary")}
                onChangeBasis={setInputField("selfSalaryBasis")}
              />
              {i.spouseEnabled && (
                <SalaryInput
                  name="배우자 소득"
                  netAnnual={i.spouseCurrentSalary}
                  basis={i.spouseSalaryBasis ?? "gross"}
                  onChangeNet={setInputField("spouseCurrentSalary")}
                  onChangeBasis={setInputField("spouseSalaryBasis")}
                />
              )}
              {advancedMode && <>
                <Slider label="연봉 상승률" value={i.salaryGrowthRate} {...UI_RANGES.salaryGrowthRate} fieldKey="salaryGrowthRate" onChange={setInputField("salaryGrowthRate")} format={v => `${v.toFixed(1)}%`} hint="명목 기준. 물가상승률을 빼면 실질 상승률이 됩니다." />
                <Slider label="브릿지 소득 (퇴직~연금전)" value={i.postRetireSideIncome} {...UI_RANGES.postRetireSideIncome} fieldKey="postRetireSideIncome" onChange={setInputField("postRetireSideIncome")} format={v => `${v}만/월`} showAnnual hint="퇴직 후 재취업·프리랜서 등으로 버는 월 소득 (세후)" />
                {/* 국민연금 — 본인 */}
                <div className="mt-1 mb-1">
                  <Toggle label="본인 국민연금 직접 입력"
                    value={i.selfNpInputMode === "manual"}
                    onChange={v => setInputField("selfNpInputMode")(v ? "manual" : "auto")}
                    hint="공단 홈페이지나 앱의 예상연금 조회 금액을 넣으면 가장 정확합니다. 오늘 가치 금액을 넣어 주세요." />
                </div>
                {i.selfNpInputMode === "manual" ? (
                  <Slider label="본인 예상 수령액" value={i.selfNpManualMonthly} {...UI_RANGES.selfNpManualMonthly} fieldKey="selfNpManualMonthly" onChange={setInputField("selfNpManualMonthly")} format={v => `${v}만/월`} />
                ) : (
                  <>
                    <Toggle label="가입연수 자동 계산" value={i.selfNpAutoMode} fieldKey="selfNpAutoMode" onChange={setInputField("selfNpAutoMode")} hint={`25세부터 ${Math.min(i.retireAge, ASSUMPTIONS.krPolicy.npMandatoryUntilAge)}세 전까지 ${autoNpYears(i.retireAge)}년으로 추정합니다. 60세부터는 일해도 가입기간에 넣지 않습니다.`} />
                    {!i.selfNpAutoMode && (
                      <Slider label="본인 가입연수" value={i.selfNpYears} {...UI_RANGES.selfNpYears} fieldKey="selfNpYears" onChange={setInputField("selfNpYears")} format={v => `${v}년`} />
                    )}
                  </>
                )}
                {/* 국민연금 — 배우자 */}
                {i.spouseEnabled && <>
                  <div className="mt-1 mb-1">
                    <Toggle label="배우자 국민연금 직접 입력"
                      value={i.spouseNpInputMode === "manual"}
                      onChange={v => setInputField("spouseNpInputMode")(v ? "manual" : "auto")}
                      hint={(i.spouseCurrentSalary ?? 0) <= 0 ? "소득이 0이면 자동 추정 연금은 0입니다. 가입 이력이 있다면 직접 입력하세요." : "공단 예상연금 조회 금액을 넣으면 가장 정확합니다."} />
                  </div>
                  {i.spouseNpInputMode === "manual" ? (
                    <Slider label="배우자 예상 수령액" value={i.spouseNpManualMonthly} {...UI_RANGES.spouseNpManualMonthly} fieldKey="spouseNpManualMonthly" onChange={setInputField("spouseNpManualMonthly")} format={v => `${v}만/월`} />
                  ) : (
                    <>
                      <Toggle label="배우자 가입연수 자동" value={i.spouseNpAutoMode} fieldKey="spouseNpAutoMode" onChange={setInputField("spouseNpAutoMode")} hint={`25세부터 ${Math.min(i.spouseRetireAge, ASSUMPTIONS.krPolicy.npMandatoryUntilAge)}세 전까지 ${autoNpYears(i.spouseRetireAge)}년으로 추정합니다.`} />
                      {!i.spouseNpAutoMode && (
                        <Slider label="배우자 가입연수" value={i.spouseNpYears} {...UI_RANGES.spouseNpYears} fieldKey="spouseNpYears" onChange={setInputField("spouseNpYears")} format={v => `${v}년`} />
                      )}
                    </>
                  )}
                </>}
              </>}
            </Section>

            {/* 자산 */}
            <Section title="자산" summary={`금융 ${fmt만원(i.investmentBalance + i.savingsBalance)}`}>
              <Slider label="저축성 자산 (예금·MMF 등)" value={i.savingsBalance} {...UI_RANGES.savingsBalance} fieldKey="savingsBalance" onChange={setInputField("savingsBalance")} format={fmt만원} changed={changedFrom("savingsBalance")} hint="안정적 수익. 스트레스 테스트 미적용." />
              <Slider label="투자성 자산 (DC/IRP·주식·ETF)" value={i.investmentBalance} {...UI_RANGES.investmentBalance} fieldKey="investmentBalance" onChange={setInputField("investmentBalance")} format={fmt만원} hint={`DC/IRP를 별도 자산에 중복 합산하지 마세요. 현재 잔액만 입력하세요.${severanceMode(i) === "dc" ? " 근로 기간에는 회사 적립(세전 연봉÷12)이 자동으로 더해집니다." : ""} 스트레스 테스트 적용.`} changed={changedFrom("investmentBalance")} />
              {advancedMode && (
                <Slider label="월 투자 적립 (잉여현금 중)" value={i.monthlyAddSaving} {...UI_RANGES.monthlyAddSaving} fieldKey="monthlyAddSaving" onChange={setInputField("monthlyAddSaving")} format={v => `${v}만/월`} showAnnual hint="생활비·대출을 내고 남는 돈 중 투자성 자산으로 보내는 금액. 남는 돈은 모두 저축성에 쌓이므로 총액은 같고 수익률 차이만 반영됩니다." />
              )}
            </Section>

            {/* 주거 */}
            <Section title="주거" summary={
              i.housingMode === "own" ? `자가 ${fmt만원(i.housePrice)}` :
              i.housingMode === "jeonse" ? `전세 ${fmt만원(i.deposit)}` :
              `월세 ${i.monthlyRent}만/월`
            }>
              {/* 주거 모드 선택 */}
              <div className="flex gap-1 mb-3 text-xs" role="group" aria-label="주거 형태">
                {[["own","🏠 자가"],["jeonse","🔑 전세"],["monthly_rent","🏢 월세"]].map(([mode, label]) => (
                  <button key={mode} type="button"
                    aria-pressed={i.housingMode === mode}
                    onClick={() => setInputPatch({ housingMode: mode })}
                    className={`flex-1 py-2 rounded-lg border text-xs font-medium transition-colors ${i.housingMode === mode ? "border-slate-800 bg-slate-900 text-white" : "border-slate-200 text-slate-600 hover:border-slate-300"}`}
                  >{label}</button>
                ))}
              </div>
              {/* 자가 전용 */}
              {i.housingMode === "own" && <>
                <Slider label="주택 시세" value={i.housePrice} {...UI_RANGES.housePrice} fieldKey="housePrice" onChange={setInputField("housePrice")} format={fmt만원} changed={changedFrom("housePrice")} />
                <Toggle label="주택 대출 보유" value={i.hasMortgage} onChange={(v) => setInputPatch({ hasMortgage: v })} />
                {i.hasMortgage && <>
                  <Slider label="대출 잔액" value={i.mortgageBalance} {...UI_RANGES.mortgageBalance} fieldKey="mortgageBalance" onChange={setInputField("mortgageBalance")} format={fmt만원} />
                  <Slider label="월 원리금" value={i.monthlyMortgagePayment} {...UI_RANGES.monthlyMortgagePayment} fieldKey="monthlyMortgagePayment" onChange={setInputField("monthlyMortgagePayment")} format={v => `${v}만/월`} hint="명목 고정 금액으로 상환합니다 (물가가 오르면 실질 부담은 줄어듦)." />
                  {advancedMode && (
                    <Slider label="대출 금리" value={i.mortgageRate ?? 4.0} {...UI_RANGES.mortgageRate} fieldKey="mortgageRate" onChange={setInputField("mortgageRate")} format={v => `${v.toFixed(1)}%`} hint="명목 금리로 잔액에 이자 부과" />
                  )}
                  <div className="rounded-lg border border-slate-200 p-3 space-y-2">
                    <div className="text-xs font-semibold text-slate-700">퇴직 후 대출 상환 우선순위</div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-1" role="group" aria-label="퇴직 후 대출 상환 우선순위">
                      {[
                        ["scheduled", "기존 정기 상환"],
                        ["surplus", "잉여현금 우선 상환"],
                        ["buffered", "2년 예비자금 확보 후 추가 상환"],
                      ].map(([value,label])=>(
                        <button key={value} type="button" aria-pressed={(i.mortgagePriority ?? "surplus")===value}
                          onClick={()=>setInputField("mortgagePriority")(value)}
                          className={`rounded border px-2 py-2 text-xs ${(i.mortgagePriority ?? "surplus")===value?"bg-slate-900 text-white border-slate-900":"bg-white text-slate-700 border-slate-200"}`}>{label}</button>
                      ))}
                    </div>
                    <p className="text-[11px] text-slate-500">
                      정기 원리금과 필수 생활비를 먼저 지출합니다. 잉여현금을 대출 원금에 우선 상환하며, 적극 상환 옵션은 24개월 지출액을 현금성 자산에 남기고 남는 예금만 사용합니다. 주식·DC·IRP를 강제 인출하지 않습니다. 중도상환수수료는 별도로 반영되지 않습니다.
                    </p>
                  </div>
                </>}
                {advancedMode && <Toggle label="자산 부족 시 주택 자동 전환" value={i.allowAutoHousingConversion===true} onChange={setInputField("allowAutoHousingConversion")}
                  hint="금융자산이 600만원 아래면 자가→전세, 이후 전세→월세로 자동 이동합니다. 실제 이사 계획이 없으면 끄세요." />}
              </>}
              {/* 전세 전용 */}
              {i.housingMode === "jeonse" && (
                <Slider label="전세 보증금" value={i.deposit} {...UI_RANGES.deposit} fieldKey="deposit" onChange={setInputField("deposit")} format={fmt만원} hint="2년마다 오른 집값만큼 보증금을 올려 준다고 봅니다." />
              )}
              {/* 월세 전용 */}
              {i.housingMode === "monthly_rent" && <>
                <Slider label="보증금" value={i.deposit} {...UI_RANGES.deposit} fieldKey="deposit" onChange={setInputField("deposit")} format={fmt만원} />
                <Slider label="월세" value={i.monthlyRent} {...UI_RANGES.monthlyRent} fieldKey="monthlyRent" onChange={setInputField("monthlyRent")} format={v => `${v}만/월`} showAnnual />
              </>}
              {/* 공통: 관리비 */}
              <Slider label="월 관리비" value={i.housingMaintenance ?? 20} {...UI_RANGES.housingMaintenance} fieldKey="housingMaintenance" onChange={setInputField("housingMaintenance")} format={v => `${v}만/월`} showAnnual />
            </Section>

            {/* 생활비 */}
            <Section title="생활비 (현재가치)" summary={`${i.workingLivingCost}/${i.bridgeLivingCost}/${i.retirementLivingCost}만`}>
              <Slider label="근로기" value={i.workingLivingCost} {...UI_RANGES.workingLivingCost} fieldKey="workingLivingCost" onChange={setInputField("workingLivingCost")} format={v => `${v}만/월`} changed={changedFrom("workingLivingCost")} showAnnual hint="대출·주거·양육비 제외. 50세 전 의료비는 여기에 포함하세요. 차량·여행·경조사·부모 부양 같은 비정기 지출도 포함하세요. 남는 돈은 전부 저축된다고 가정합니다." />
              <Slider label="브릿지 기간 (퇴직~연금 개시)" value={i.bridgeLivingCost} {...UI_RANGES.bridgeLivingCost} fieldKey="bridgeLivingCost" onChange={setInputField("bridgeLivingCost")} format={v => `${v}만/월`} changed={changedFrom("bridgeLivingCost")} showAnnual />
              <Slider label="연금 수령기 (기준액)" value={i.retirementLivingCost} {...UI_RANGES.retirementLivingCost} fieldKey="retirementLivingCost" onChange={setInputField("retirementLivingCost")} format={v => `${v}만/월`} changed={changedFrom("retirementLivingCost")} showAnnual hint="입력한 금액을 그대로 씁니다. 주거비·의료비·간병비는 따로 더합니다. 부부 중 한 사람만 남으면 70%로 계산합니다." />
              <LateLifeCutField input={i} onChange={setInputField("lateLifeSpendingCut")} />
              <p className="text-[11px] text-slate-500 leading-snug">
                참고: 국민연금연구원 노후보장패널(50세 이상 응답) — 부부 최소 216.6만 · 적정 298.1만/월, 개인 최소 139.2만 · 적정 197.6만/월.
              </p>
              <div className="mt-2 pt-2 border-t border-slate-100">
                <Slider label="노년기 의료비 ×배율" value={i.medicalCostMultiplier} {...UI_RANGES.medicalCostMultiplier} fieldKey="medicalCostMultiplier" onChange={setInputField("medicalCostMultiplier")} format={v => `${v.toFixed(1)}×`} hint={`1.0 = 평균 본인부담 (1인 월 ${medicalScaleText}). 간병비는 넣지 않았습니다. 큰 병에 대비하려면 높이세요.`} />
                <CareFields input={i} onChange={setInputField} />
              </div>
            </Section>

            {advancedMode && i.housingMode === "own" && (
              <Section title="노후 집 활용" summary={homePlanSummary(i)}>
                <HomePlanFields input={i} result={activeResult} onChange={setInputField} onPatch={setInputPatch} />
              </Section>
            )}

            {/* 시장 가정 */}
            <Section title="시장 가정" summary={`투자 ${i.investmentReturnRate.toFixed(1)}% / 저축 ${i.savingsReturnRate?.toFixed(1) ?? 3.0}% / 물가 ${i.inflationRate.toFixed(1)}%`}>
              <Toggle label="시장 충격을 기본 결과에 반영" value={i.projectionStress === true} onChange={setInputField("projectionStress")} hint="켜면 선택한 충격 가정을 기본 지표·그래프와 몬테카를로 표본에 함께 적용합니다." />
              <Slider label="투자성 수익률" value={i.investmentReturnRate} {...UI_RANGES.investmentReturnRate} fieldKey="investmentReturnRate" onChange={setInputField("investmentReturnRate")} format={v => `${v.toFixed(1)}%`} changed={changedFrom("investmentReturnRate")} hint="연복리(CAGR) 기준 명목 수익률. DC/IRP·주식·ETF 등에 적용, 스트레스 테스트 적용." />
              <Slider label="저축성 수익률" value={i.savingsReturnRate ?? 3.0} {...UI_RANGES.savingsReturnRate} fieldKey="savingsReturnRate" onChange={setInputField("savingsReturnRate")} format={v => `${v.toFixed(1)}%`} hint="예금·MMF 등 안정 자산. 시장 충격 미적용." />
              <Slider label="물가상승률 (기준)" value={i.inflationRate} {...UI_RANGES.inflationRate} fieldKey="inflationRate" onChange={setInputField("inflationRate")} format={v => `${v.toFixed(1)}%`} />
              {advancedMode && <>
                <Slider label="수익률 밴드 ±" value={i.scenarioBandSpread} {...UI_RANGES.scenarioBandSpread} fieldKey="scenarioBandSpread" onChange={setInputField("scenarioBandSpread")} format={v => `±${v.toFixed(1)}%p`} />
                <Slider label="수익률 변동성 (몬테카를로)" value={i.returnVolatility ?? 12} {...UI_RANGES.returnVolatility} fieldKey="returnVolatility" onChange={setInputField("returnVolatility")} format={v => `±${v.toFixed(1)}%`} hint="연 수익률 표준편차. 주식 위주 15~20 / 혼합 10~12 / 채권 위주 5~8" />
                {i.housingMode !== "monthly_rent" && <Slider label={i.housingMode === "own" ? "주택 상승률" : "집값 상승률 (전세 보증금에 적용)"} value={i.houseInflationRate} {...UI_RANGES.houseInflationRate} fieldKey="houseInflationRate" onChange={setInputField("houseInflationRate")} format={v => `${v.toFixed(1)}%`} />}
                {/* C1: 시퀀스 리스크 스트레스 테스트 */}
                <div className="mt-3 pt-3 border-t border-slate-100">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs text-slate-600 font-medium">시퀀스 리스크 충격</span>
                    <span className="text-[11px] text-slate-500">차트에서 토글로 표시</span>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {Object.entries(STRESS_PRESETS).map(([key, preset]) => (
                      <label key={key}
                        className={`flex items-center gap-1.5 px-2 py-1.5 rounded-lg border text-[11px] cursor-pointer transition-colors ${i.stressTest === key ? "border-slate-800 bg-slate-50 font-medium" : "border-slate-200 hover:border-slate-300"}`}>
                        <input type="radio" name="stressTest" value={key}
                          checked={i.stressTest === key}
                          onChange={() => setInputField("stressTest")(key)}
                          className="accent-slate-900 w-3 h-3 shrink-0"
                        />
                        <span style={{ color: key !== "none" ? preset.color : undefined }}>{preset.label}</span>
                      </label>
                    ))}
                  </div>
                  {i.stressTest !== "none" && (
                    <p className="text-[11px] text-slate-500 mt-1.5 leading-relaxed">
                      {STRESS_PRESETS[i.stressTest]?.desc}
                    </p>
                  )}
                </div>
              </>}
            </Section>

            {advancedMode && (
              <>
              <Section title="세제·건보·의료">
                <Toggle label="건강보험료 적용" value={i.applyHealthInsurance} fieldKey="applyHealthInsurance" onChange={setInputField("applyHealthInsurance")} hint="퇴직 후 지역가입자 추정 (배우자가 근로 중이면 피부양자 가능)" />
                <Toggle label="기초연금 반영" value={i.applyBasicPension !== false} fieldKey="applyBasicPension" onChange={setInputField("applyBasicPension")} hint="65세+ 소득인정액 하위 단순 추정 (월 최대 34.97만, 부부 각 −20%)" />
                <div className="mb-3">
                  <span className="text-xs text-slate-700">퇴직급여</span>
                  <div className="flex gap-1 mt-1" role="group" aria-label="퇴직급여">
                    {[["dc","퇴직연금(DC) 적립"],["lump","퇴직금 한 번에"],["none","없음"]].map(([mode, label]) => (
                      <button key={mode} type="button" aria-pressed={severanceMode(i) === mode}
                        onClick={() => setInputPatch(severancePatch(mode))}
                        className={`flex-1 px-1 py-1.5 rounded-lg border text-[11px] font-medium transition-colors ${severanceMode(i) === mode ? "border-slate-800 bg-slate-900 text-white" : "border-slate-200 text-slate-600 hover:border-slate-300"}`}
                      >{label}</button>
                    ))}
                  </div>
                  <p className="text-[11px] text-slate-500 mt-1">{{
                    dc: "근로 기간에 매년 세전 연봉의 1/12을 투자성 자산에 더합니다.",
                    lump: "퇴직할 때 퇴직금을 저축성 자산에 한 번 더합니다. DC 적립은 더하지 않습니다.",
                    none: "퇴직급여를 더하지 않습니다.",
                  }[severanceMode(i)]}</p>
                  {severanceMode(i) === "lump" && !alreadyRetired && <div className="mt-2">
                    <Slider label="지금 직장 근속연수" value={i.serviceYears} {...UI_RANGES.serviceYears} fieldKey="serviceYears" onChange={setInputField("serviceYears")} format={v => `${v}년`} hint={`퇴직할 때 ${serviceYearsAtRetirement(i)}년치를 받습니다. 이전 직장에서 받은 퇴직금은 금융자산에 넣어 주세요.`} />
                  </div>}
                </div>
                <Toggle label="노년기 의료비 반영" value={i.applyMedicalCost !== false} onChange={v => setInputField("applyMedicalCost")(v)} hint="50세부터 평균 본인부담을 생활비와 따로 더합니다. 배율은 생활비 칸에서 바꿉니다." />
              </Section>

              </>
            )}
            </>}

            <button
              onClick={resetActive}
              className={`w-full mt-2 px-3 py-2 text-xs rounded-md border transition-colors ${resetArmed ? "border-red-300 bg-red-50 text-red-700 font-medium" : "border-slate-200 text-slate-500 hover:bg-slate-50"}`}
            >{resetArmed ? "정말 리셋할까요? 한 번 더 누르면 초기화됩니다" : "이 시나리오 기본값으로 리셋"}</button>
          </div>
        </aside>

        {/* 결과 패널 */}
        <section
          id="results-panel"
          role={isStacked ? "tabpanel" : undefined}
          aria-labelledby={isStacked ? "results-tab" : undefined}
          className={`lg:col-span-8 xl:col-span-9 space-y-4 min-w-0 break-keep ${isStacked && mobileView !== "results" ? "hidden" : ""}`}
        >

          {/* 마이그레이션 토스트 */}
          {toast && (
            <div className="flex items-start gap-2 rounded-xl border border-blue-200 bg-blue-50 p-3 text-xs text-blue-800" role="status" aria-live="polite">
              <span className="shrink-0 font-bold">ℹ</span>
              <span className="flex-1">{toast}</span>
              <button onClick={() => setToast(null)} aria-label="알림 닫기" className="text-blue-500 hover:text-blue-700 text-base leading-none shrink-0 w-6 h-6">×</button>
            </div>
          )}

          {upgradePlans && <UpgradeNotice plans={upgradePlans} onClose={closeUpgrade} />}

          {/* C9: 검증 경고 배너 */}
          {validationWarnings.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 space-y-1" role="alert" aria-live="polite">
              {validationWarnings.map(w => (
                <div key={w.key} className={`flex items-start gap-2 text-xs ${w.level === "error" ? "text-red-700" : "text-amber-800"}`}>
                  <span className="shrink-0 font-bold">{w.level === "error" ? "⚠" : "!"}</span>
                  <span>{w.msg}</span>
                </div>
              ))}
            </div>
          )}

          {/* C9: 디버그 배너 */}
          {debugMode && (
            <div className="rounded-xl border border-violet-200 bg-violet-50 p-3 text-xs text-violet-700 font-mono space-y-0.5">
              <div className="font-semibold mb-1">🛠 Debug Mode</div>
              <div>처음 부족: {activeResult.depletionAge ?? "없음"}</div>
              <div>퇴직시자산: {fmt만원(activeResult.totalAssetsAtRetirement)} | 브릿지인출: {fmt만원(activeResult.bridgeShortfall)}</div>
              <div>시뮬종료나이: {activeResult.simEndAge} | 가입연수: {npYearsFor(i)}년</div>
              <div>MC 성공확률: {mcResult ? `${mcResult.successRate}%` : "계산 중"} | 실패 중앙 고갈: {mcResult?.medianDepletionAge ?? "없음"} | P50 최종: {fmt만원(mcResult?.p50Final)}</div>
              <div className="text-violet-400">console에 상세 데이터 출력됨 (F12)</div>
            </div>
          )}

          <Conclusion input={i} result={activeResult} mc={mcResult} stale={mcStale} onApplyLife90={() => applyLifespan(90)} />
          {analysis.error && <div role="alert" className="text-sm text-amber-800 bg-white border border-amber-200 rounded-xl p-3">{analysis.error}<button type="button" className="underline ml-3" onClick={analysis.retry}>다시 계산</button></div>}
          <Adjustments input={i} insights={insights} targets={targets} failed={!!analysis.error} canCompare={scenarios.length < SCENARIO_COLORS.length} onCompare={applyInsightAsNewScenario} />
          <AssetChart scenarios={scenarios} bandsById={bandsById} active={active} isMobile={isMobile} onActivate={setActiveId} />
          <AgeTable input={i} result={activeResult} />
          <ResultDetails input={i} band={activeBand} mc={mcResult} targets={targets} isMobile={isMobile} />

          <footer className="text-xs text-slate-500 pb-8 leading-relaxed space-y-2">
            <p>
              ※ 모든 금액은 <b className="text-slate-600">현재가치(오늘 돈)</b> 기준입니다. 수익률·연봉상승률·주택상승률·대출금리는 연 % 명목 값으로 입력하며 내부에서 물가를 반영해 환산합니다.
            </p>
            <p>
              국민연금(2026 개혁안 소득대체율 43%)·기초연금·건강보험료·세금은 모두 <b className="text-slate-600">단순화한 추정</b>이며 실제와 다를 수 있습니다.
              세부 가정과 반영하지 않은 항목은 <button type="button" onClick={() => setShowAssumptions(true)} className="underline hover:text-slate-700">ⓘ 가정</button>에서 확인하세요.
            </p>
            <p>
              이 도구는 교육·참고용이며 투자·세무·연금 자문이 아닙니다. 중요한 결정 전에는 국민연금공단 '내 연금 알아보기'와 전문가 상담으로 확인하세요.
            </p>
            <details>
              <summary className="cursor-pointer select-none text-slate-600 hover:text-slate-800">용어·계산 방식 자세히</summary>
              <div className="mt-2 space-y-1.5">
                <p><b className="text-slate-600">성공확률</b>: 몬테카를로 {ASSUMPTIONS.monteCarlo.runs.toLocaleString()}회에서 수명까지 한 해도 자금이 부족하지 않은 비율. 수익률 변동성은 고급 {'>'} 시장 가정에서 조정합니다.</p>
                <p><b className="text-slate-600">몇 세까지 버팁니다</b>: 수익률이 매년 같다고 볼 때 금융자산이 마이너스가 되지 않는 마지막 나이입니다.</p>
                <p><b className="text-slate-600">매달 부족액</b>: 퇴직 후 월 생활비를 이만큼 줄이면 부족한 해가 없어지는 가장 작은 금액입니다. 연금을 받기 전과 받는 동안의 생활비를 똑같이 줄인다고 보고 찾습니다.</p>
                <p><b className="text-slate-600">퇴직 후 대출 상환</b>: 필수 지출과 정기 원리금을 먼저 반영하고 잉여현금을 원금에 추가 상환합니다. 적극 상환은 2년 지출 예비자금 초과 예금만 사용합니다. 연 단위 근사이며 중도상환수수료와 실제 금리변동은 미반영합니다.</p>
                <p><b className="text-slate-600">주거 전환</b>: 기본적으로 집을 임의로 매도하지 않습니다. 고급 설정을 켜면 금융자산 부족 시 자가→전세→월세 자동 전환을 가정하므로 실제 거주 계획과 다를 수 있습니다.</p>
                <p><b className="text-slate-600">주택연금</b>: 살던 집을 담보로 매달 받는 돈입니다. 고급 {'>'} 노후 집 활용에서 고릅니다. 받은 돈과 이자는 빚으로 쌓이고 마지막에 집값으로 갚습니다.</p>
                <p><b className="text-slate-600">브릿지</b>: 퇴직 후 국민연금 개시 전까지 근로소득·연금이 모두 없는 기간.</p>
                <p><b className="text-slate-600">시퀀스 리스크</b>: 퇴직 직후 시장이 나빠지면 같은 평균 수익률이어도 자산이 더 빨리 줄어드는 위험. 경미(-5%p, 3년) / 중간(-10%p, 5년) / 2008(-30%→반등) 중 고르고, 자산 그래프에서 겹쳐 봅니다.</p>
                <p><b className="text-slate-600">인출 순서</b>: 부족한 돈은 저축성 자산에서 먼저 꺼내고, 모자라면 투자성 자산에서 꺼냅니다.</p>
                <p><b className="text-slate-600">본인·배우자 최대 수명</b> 기준으로 계산합니다. 디버그: URL에 ?debug=1 추가 시 상세 로그.</p>
              </div>
            </details>
          </footer>
        </section>
      </main>

      {/* 세로 배치(<1024px) 입력 화면 하단 바 — 입력하면서 결과 변화를 바로 확인 */}
      {isStacked && mobileView === "inputs" && (
        <div className="fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur border-t border-slate-200 px-4 pt-2.5 flex items-center justify-between gap-3"
          style={{ paddingBottom: "max(0.625rem, env(safe-area-inset-bottom))" }}>
          <div className={`min-w-0 transition-opacity ${mcStale ? "opacity-60" : ""}`}>
            {mcResult ? (
              <>
                <span className="block text-base font-bold text-slate-900">{statusText(activeResult)}</span>
                <span className="block text-[13px] text-slate-600">성공확률 <span className="num">{mcResult.successRate}%</span> · {mcVerdict(mcResult.successRate).text}</span>
              </>
            ) : (
              <span className="text-xs text-slate-500">성공확률 계산 중…</span>
            )}
          </div>
          <button
            onClick={() => switchMobileView("results")}
            className="shrink-0 bg-slate-900 text-white rounded-full px-5 py-2.5 text-sm font-semibold shadow-lg flex items-center gap-2 active:scale-95 transition-transform"
          >
            결과 보기 →
          </button>
        </div>
      )}
    </div>
    </FieldContext.Provider>
  );
}


export { App };

