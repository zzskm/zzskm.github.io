import { cachedScenarioBand } from "./model/cache.js";
import { useAnalysis } from "./features/analysis/useAnalysis.js";
import { usePlanRates } from "./features/analysis/usePlanRates.js";
import { BackupError, checkBackupSize, serializeBackup, parseBackup } from "./state/backup.js";
import { applyInputPatch, lifespanPatch } from "./state/inputUpdates.js";
import { SECTION_FIELDS } from "./state/sections.js";
import { exampleKeys, exampleSections, isExampleHousehold } from "./state/exampleValues.js";
import React, { useState, useMemo, useEffect, useCallback } from "react";
import { flushSync } from "react-dom";
import { ASSUMPTIONS } from "./model/assumptions.js";
import { KR_DEFAULTS, SCENARIO_COLORS } from "./model/defaults.js";
import { npYearsFor } from "./model/pension.js";
import { concerns, mcVerdict } from "./insights/conclusion.js";
import { cannotCalculate, inputProblems, leftWrong, looksTooGood } from "./insights/inputProblems.js";
import { validateInput } from "./model/validation.js";
import { CompareMenu } from "./features/comparison/CompareMenu.jsx";
import { PlanCards } from "./features/comparison/PlanCards.jsx";
import { PlanSwitch } from "./features/comparison/PlanSwitch.jsx";
import { InputPanel } from "./features/inputs/InputPanel.jsx";
import { BusyBadge } from "./components/Busy.jsx";
import { MoreMenu } from "./components/MoreMenu.jsx";
import { Notice } from "./components/Notice.jsx";
import { fmt만원, fmt월만원 } from "./utils/formatting.js";
import { useDebugMode, useIsMobile } from "./components/hooks.js";
import { FieldContext } from "./components/NumericField.jsx";
import { Conclusion } from "./features/results/Conclusion.jsx";
import { FixInput, InputDoubts } from "./features/results/InputCheck.jsx";
import { Adjustments } from "./features/results/Adjustments.jsx";
import { Rework } from "./features/results/Rework.jsx";
import { AssetChart } from "./features/results/AssetChart.jsx";
import { AgeTable } from "./features/results/AgeTable.jsx";
import { ResultDetails } from "./features/results/ResultDetails.jsx";
import { AssumptionsModal } from "./components/Modal.jsx";
import { SetupWizard } from "./features/wizard/SetupWizard.jsx";
import { normalizeInput } from "./state/migration.js";
import { AGES_UPDATED_NOTICE, currentMonth, withBalanceMonth } from "./state/planYear.js";
import { LS_KEY, uid, makeScenario, withPlanColors, loadInitial, saveScenarios, VERSION_KEY, WIZARD_KEY, readFlag, writeFlag } from "./state/scenarioStore.js";
import { changedName, planWord, retireName, uniqueName, withInput } from "./state/planName.js";
import { ScenarioNameEditor, NameInput } from "./features/comparison/ScenarioNameEditor.jsx";
import { UpgradeNotice } from "./features/upgrade/UpgradeNotice.jsx";

const BACKUP_FILE = "retirement-scenarios.json";
const fromGroup = plan => !!plan.origin?.startsWith("preset:");   // '한 번에 여러 개 비교'로 만든 계획

function App() {
  const [initial] = useState(() => loadInitial());
  const [storageBlocked, setStorageBlocked] = useState(initial.storageError);
  const [scenarios, setScenarios] = useState(initial.scenarios);
  const [activeId, setActiveId] = useState(initial.activeId);
  const [showWizard, setShowWizard] = useState(() => initial.isNew);
  const [wizardSeen, setWizardSeen] = useState(() => readFlag(WIZARD_KEY) === "1");
  const [showAssumptions, setShowAssumptions] = useState(false); // C7
  const [renaming, setRenaming] = useState(false);   // 좁은 화면의 머리글에서 이름을 고치는 중
  const [revision, setRevision] = useState(0);   // 값을 한꺼번에 바꿨을 때 입력칸에 남은 글을 지우게 한다
  const [wrongFields, setWrongFields] = useState({});   // 잘못 넣은 채 둔 칸
  const onLeftWrong = useCallback((key, field) => setWrongFields(prev => { const { [key]: _, ...rest } = prev; return field ? { ...rest, [key]: field } : rest; }), []);
  const debugMode = useDebugMode(); // C9
  const [mobileView, setMobileView] = useState("results"); // "results" | "inputs"
  const isMobile = useIsMobile(640);     // 차트 높이 등
  const isStacked = useIsMobile(1024);   // 입력/결과가 세로로 쌓이는 구간 → 탭 전환
  const [notice, setNotice] = useState(() => {
    let message = initial.warning;
    if (!message && initial.wasLegacyMigrated) message = "개인연금을 ‘투자·퇴직연금’에 합쳤습니다. 가진 돈을 확인해 주세요.";
    const text = [initial.agesUpdated && AGES_UPDATED_NOTICE, message].filter(Boolean).join(" ");
    return text ? { text, stays: !!initial.agesUpdated } : null;   // 나이 안내는 한 번만 뜨므로 직접 닫을 때까지 둔다
  });
  const say = (text, options) => setNotice({ text, ...options });
  // 되돌리기는 이 화면에서만 기억한다. 저장 형식은 그대로다.
  // endsOn: 이 계획(또는 "any")을 더 고치면 되돌릴 때 그 변경까지 잃으므로 되돌리기를 거둔다
  const sayUndoable = (text, undo, endsOn, options) => say(text, { ...options, undo: true, endsOn, action: { label: "되돌리기", run: () => { undo(); setRevision(n => n + 1); say("되돌렸습니다."); } } });
  const edited = id => setNotice(n => n?.endsOn && (n.endsOn === "any" || n.endsOn === id) ? (n.stays ? { text: n.text, stays: true } : null) : n);

  // 예전 모델로 저장한 계획이 있으면 이전·새 결과를 닫을 때까지 보여준다. 새로 시작한 사람에게는 보이지 않는다
  const [upgradePlans, setUpgradePlans] = useState(() =>
    !initial.isNew && readFlag(VERSION_KEY) !== ASSUMPTIONS.version ? initial.scenarios.map(({ id, name, input }) => ({ id, name, input })) : null);
  const closeUpgrade = () => { writeFlag(VERSION_KEY, ASSUMPTIONS.version); setUpgradePlans(null); };
  useEffect(() => { if (initial.isNew) writeFlag(VERSION_KEY, ASSUMPTIONS.version); }, []);

  // Ctrl+Z: 글자를 고치는 중이면 브라우저의 되돌리기를 따른다
  useEffect(() => {
    if (!notice?.undo || showWizard || showAssumptions) return;
    const onKey = e => {
      if (e.code !== "KeyZ" || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.target.closest?.("input, select, textarea")) return;
      e.preventDefault();
      notice.action.run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [notice, showWizard, showAssumptions]);

  useEffect(() => {
    if (!storageBlocked && !saveScenarios(scenarios, activeId)) say("계획을 저장하지 못했습니다. ⋯ 메뉴에서 백업 파일을 내려받아 두세요.", { error: true });
  }, [scenarios, activeId, storageBlocked]);

  const active = scenarios.find(s => s.id === activeId) || scenarios[0];
  const setInputField = (k) => (v) => {
    edited(active.id);
    setScenarios(prev => prev.map(s => {
      if (s.id !== active.id) return s;
      const newInput = normalizeInput({ ...s.input, ...withBalanceMonth(s.input, { [k]: v }), _sources: { ...s.input._sources, [k]: "user" } });
      return withInput(s, newInput, prev);
    }));
  };
  const setInputPatch = (patch, options) => {
    edited(active.id);
    setScenarios(prev => prev.map(s =>
      s.id === active.id ? withInput(s, applyInputPatch(s.input, patch, options), prev) : s
    ));
  };
  const renameScenario = (id, name) => {
    const trimmed = name.trim();
    if (!trimmed || trimmed === scenarios.find(s => s.id === id)?.name) return;
    edited(id);
    setScenarios(prev => prev.map(s => s.id === id ? { ...s, name: trimmed } : s));
  };
  const endRenaming = (name, byKey) => {
    flushSync(() => { renameScenario(active.id, name); setRenaming(false); });
    if (byKey) focusOn("[data-plan-current]");
  };
  // 비교할 퇴직 나이는 +5, −5, +10 순으로 제안한다
  const nextRetireAge = (() => {
    const { currentAge, retireAge } = active.input;
    const age = Math.min(75, Math.max(currentAge + 1, 25, retireAge + ([5, -5, 10][scenarios.length - 1] ?? 5)));
    return age === retireAge ? null : age;
  })();
  // 누른 단추가 사라질 때 초점을 옮길 곳
  const focusOn = selector => document.querySelector(selector)?.focus({ preventScroll: true });
  // 새 계획을 열고 결과 맨 위로 간다. 새 계획의 결론과 원래 계획과의 비교가 거기 있다. edit이면 값을 고치려는 것이라 입력 화면으로 간다
  const addPlan = (name, input, edit = false) => {
    if (scenarios.length >= SCENARIO_COLORS.length) return;
    const next = makeScenario(uniqueName(name, scenarios), input, scenarios);
    const view = mobileView, top = window.scrollY, pressed = document.activeElement?.getAttribute("aria-label");
    flushSync(() => { setScenarios(prev => [...prev, next]); setActiveId(next.id); });
    switchMobileView(edit ? "inputs" : "results");
    focusOn("[data-headline]");
    say(`${planWord(next.name)}을 만들어 열었습니다.${edit ? " 값을 고치면 이 계획만 바뀝니다." : ""}`, {
      opened: true,
      action: { label: "원래 계획으로", run: () => {
        flushSync(() => { openPlan(active.id); setMobileView(view); });
        window.scrollTo({ top });
        focusOn(pressed ? `#results-panel [aria-label="${CSS.escape(pressed)}"]` : "[data-headline]");
      } },
    });
  };
  // 계획을 골라 연다. 새로 만든 계획을 보고 있다는 알림은 이제 맞지 않으므로 거둔다
  const openPlan = id => { setActiveId(id); setNotice(n => n?.opened ? null : n); };
  const addRetirementPlan = () => addPlan(retireName(nextRetireAge), { ...active.input, retireAge: nextRetireAge });
  const copyPlan = () => addPlan(`${active.name} 복사`, active.input, true);

  const removeScenario = (id) => {
    if (scenarios.length <= 1) return;
    const at = scenarios.findIndex(s => s.id === id), gone = scenarios[at], next = scenarios.filter(s => s.id !== id);
    flushSync(() => { setScenarios(next); if (activeId === id) setActiveId(next[0].id); });
    focusOn("[data-plan-current]");   // 누른 × 단추가 없어졌다
    sayUndoable(`${planWord(gone.name)}을 지웠습니다.`, () => {
      setScenarios(prev => prev.some(s => s.id === id) ? prev : withPlanColors([...prev.slice(0, at), gone, ...prev.slice(at)]));
      if (activeId === id) setActiveId(id);
    });
  };

  // 계획 하나의 값을 덮어쓴 일을 되돌린다. 이름도 값을 따라 바뀌므로 통째로 되살린다
  const restorePlan = plan => () => setScenarios(prev => prev.map(s => s.id === plan.id ? plan : s));
  const resetActive = () => {
    setScenarios(prev => prev.map(s => s.id === active.id ? withInput(s, normalizeInput({ ...KR_DEFAULTS, balanceMonth: currentMonth() }), prev) : s));
    setRevision(n => n + 1);
    sayUndoable(`${planWord(active.name)}을 처음 값으로 바꿨습니다.`, restorePlan(active), active.id);
  };

  const restoreAll = () => { setScenarios(scenarios); setActiveId(active.id); };
  const applyPreset = (preset) => {
    // 앞서 만든 묶음은 새 묶음으로 바꾼다. 직접 만든 계획이 하나도 없으면 지금 보는 계획을 남긴다
    const own = scenarios.filter(s => !fromGroup(s)), manual = own.length ? own : [{ ...active, origin: undefined }];
    const generated = preset.generate(active.input), made = generated.slice(0, Math.max(0, SCENARIO_COLORS.length - manual.length));
    if (made.length === 0) return;
    const newScenarios = [];
    for (const { patch } of made) newScenarios.push({ ...makeScenario(uniqueName(changedName(active.input, patch, preset.label), [...manual, ...newScenarios]), { ...active.input, ...patch }), color: null, origin: `preset:${preset.id}` });
    setScenarios(withPlanColors([...manual, ...newScenarios]));
    switchMobileView("results");
    if (!manual.some(s => s.id === active.id)) setActiveId(manual[0].id);
    const replaced = scenarios.length - manual.length;
    sayUndoable([
      made.length < generated.length ? `계획은 ${SCENARIO_COLORS.length}개까지라 ‘${preset.label}’ ${generated.length}개 중 ${made.length}개만 만들었습니다.` : `‘${preset.label}’ 계획 ${made.length}개를 만들었습니다.`,
      replaced > 0 && `앞서 만든 묶음 비교 ${replaced}개는 지웠습니다.`,
    ].filter(Boolean).join(" "), restoreAll, "any");
  };

  const clearPreset = () => {
    const next = scenarios.filter(s => !fromGroup(s));
    if (!next.length) return;
    setScenarios(next);
    if (!next.some(s => s.id === active.id)) setActiveId(next[0].id);
    sayUndoable(`묶음 비교 계획 ${scenarios.length - next.length}개를 지웠습니다.`, restoreAll, "any");
  };

  const applyInsightAsNewScenario = ({ label, name, patch }) => addPlan(name ?? changedName(active.input, patch, label), { ...active.input, ...patch });

  const markWizardSeen = () => { writeFlag(WIZARD_KEY, "1"); setWizardSeen(true); };
  const openWizard = () => { setShowWizard(true); markWizardSeen(); };
  const closeWizard = () => { setShowWizard(false); markWizardSeen(); };

  const handleWizardComplete = (result) => {
    setScenarios(prev => prev.map(s => s.id === active.id
      ? withInput(s, normalizeInput(result), prev)
      : s));
    setRevision(n => n + 1);
    // 처음 온 사람에게는 되돌릴 자기 값이 없다
    if (wizardSeen) sayUndoable(`${planWord(active.name)}에 빠른 설정 값을 넣었습니다.`, restorePlan(active), active.id);
    closeWizard();
    switchMobileView("results");   // 넣은 값으로 나온 결론을 바로 보여 준다
  };

  // 결과 계산
  const bandsById = useMemo(() => {
    const m = new Map();
    for (const s of scenarios) m.set(s.id, cachedScenarioBand(s.input));
    return m;
  }, [scenarios]);

  const activeBand = bandsById.get(active.id);
  const activeResult = activeBand.mid;

  // 앞뒤가 안 맞는 입력. stop이면 결과를 보여 주지 않고 계산도 하지 않는다
  const i = active.input;
  const problems = useMemo(() => inputProblems(i), [i]);
  const stops = problems.filter(p => p.kind === "stop"), blocked = stops.length > 0;
  // 아직 예시 값인 묶음
  const examples = useMemo(() => exampleSections(i), [i]);

  // 성공확률, 조정안, 필요한 소득은 worker에서 센다. 그래프와 표는 바로 바뀐다.
  // 결론은 성공확률과 한 몸이라, 새 값이 나올 때까지 앞선 입력의 결론을 통째로 남기고 다시 계산하는 중이라고 표시한다
  const analysis = useAnalysis(active.id, i, !blocked);
  const { mc, insights, targets, rework } = analysis;
  const shown = mc.value ? { input: mc.input, result: mc.input === i ? activeResult : cachedScenarioBand(mc.input).mid } : { input: i, result: activeResult };
  // 결론에 붙는 표시도 그 결론을 낸 입력에서 나온다. 새 입력의 표시를 붙이면, 막 고친 값의 앞선 결과가 좋은 결과나 내 결과처럼 보인다
  const shownExamples = useMemo(() => exampleSections(shown.input), [shown.input]);
  const doubtful = looksTooGood(shown.input) || looksTooGood(i);
  const usable = useMemo(() => scenarios.filter(s => !cannotCalculate(s.input)), [scenarios]);
  const knownRate = usePlanRates(usable, active.id, blocked || !mc.busy);
  // rate는 숫자, undefined(계산 중), null(계산하지 못함). fix면 입력을 먼저 고쳐야 한다
  const rateOf = plan => !usable.includes(plan) ? { fix: true }
    : plan.id !== active.id ? { rate: knownRate(plan.input) }
    : { rate: mc.value ? mc.value.successRate : mc.busy ? undefined : null, busy: mc.busy };

  // C9: 디버그 콘솔 로그
  useEffect(() => {
    if (!debugMode) return;
    const bEnd = activeResult.assetBucketsAtEnd;
    const bTotal = bEnd.savings + bEnd.investments;
    const yaf = activeResult.yearlyAssetFlow;
    const lastY = yaf[yaf.length - 1] ?? {};
    const retireY = yaf.find(y => y.age === i.retireAge) ?? {};
    const warnings = validateInput(i);

    console.group(`[RetireSim Debug] 계획: ${active.name}`);
    console.table({
      준비율: activeResult.readinessRatio + "%",
      자산소진: activeResult.depletionAge ? activeResult.depletionAge + "세" : "없음",
      시뮬종료나이: activeResult.simEndAge + "세",
      퇴직시금융자산: fmt만원(activeResult.totalAssetsAtRetirement),
      브릿지인출: fmt만원(activeResult.bridgeShortfall),
      본인연금월: fmt월만원(activeResult.selfNpMonthly),
      배우자연금월: fmt월만원(activeResult.spouseNpMonthly),
      스트레스테스트: i.stressTest,
      주거모드: i.housingMode,
      "종료_예금": fmt만원(bEnd.savings) + (bTotal > 0 ? ` (${Math.round(bEnd.savings/bTotal*100)}%)` : ""),
      "종료_투자": fmt만원(bEnd.investments) + (bTotal > 0 ? ` (${Math.round(bEnd.investments/bTotal*100)}%)` : ""),
      "종료_순자산": fmt만원(lastY.netWorth ?? 0),
      "종료_금융자산": fmt만원(lastY.financialAssets ?? 0),
      "퇴직시_관리비월": fmt월만원(retireY.maintMonthly ?? 0),
      "퇴직시_주거비월": fmt월만원(retireY.rentMonthly ?? 0),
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

  // 입력과 결과를 바꾸면 화면 맨 위에서 시작한다
  const switchMobileView = (view) => {
    setMobileView(view);
    try { window.scrollTo({ top: 0 }); } catch {}
  };

  const moveTab = e => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const view = mobileView === "results" ? "inputs" : "results";
    switchMobileView(view);
    document.getElementById(`${view}-tab`)?.focus();
  };

  const fieldErrors = Object.fromEntries(problems.filter(p => p.kind !== "note").map(p => [p.field, p.text]));
  // 고칠 칸으로 간다. 좁은 화면이면 입력 화면으로 바꾸고, 접힌 곳에 있으면 펼친다
  const goTo = selector => {
    flushSync(() => setMobileView("inputs"));
    const field = document.querySelector(`#inputs-panel ${selector}`), folded = field?.closest("details");
    if (!field) return;
    if (folded) folded.open = true;
    field.focus({ preventScroll: true });
    field.scrollIntoView({ block: "center" });
  };
  const goToField = key => goTo(`[data-field-key="${key}"]`);
  const skipToResults = e => {
    e.preventDefault();
    flushSync(() => switchMobileView("results"));
    focusOn("[data-headline]");
  };
  const confirmExamples = () => setInputPatch(Object.fromEntries(exampleKeys(examples).map(k => [k, i[k]])), { source: "checked" });
  const resetFields = fields => {
    const patch = Object.fromEntries(fields.map(k=>[k,k === "projectionStress" ? false : KR_DEFAULTS[k]]));
    setInputPatch(patch, { source: "default" });
    setRevision(n => n + 1);
  };
  const resetSection = title => {
    resetFields(SECTION_FIELDS[title] ?? []);
    sayUndoable(`‘${title}’ 값을 모두 기본값으로 바꿨습니다.`, restorePlan(active), active.id);
  };
  const exportJSON = () => {
    try {
      const url=URL.createObjectURL(new Blob([serializeBackup(scenarios,activeId)],{type:'application/json'}));
      const a=document.createElement('a'); a.href=url; a.download=BACKUP_FILE; a.click(); setTimeout(()=>URL.revokeObjectURL(url),1000);
      say(`계획 ${scenarios.length}개를 백업 파일로 내려받았습니다. 파일 이름은 ${BACKUP_FILE}입니다.`);
    } catch (error) { say(`백업 파일을 만들지 못했습니다. ${error instanceof BackupError ? error.message : "다른 브라우저에서 해 보세요."}`, { error: true }); }
  };
  const importJSON = async event => {
    const file=event.target.files?.[0]; event.target.value=''; if(!file) return;
    try {
      checkBackupSize(file.size);
      const restored=parseBackup(await file.text(),undefined,{unfinished:true}), additions=[];
      // Import appends instead of replacing the current plans.
      for(const s of restored.scenarios) additions.push({...s,id:uid(),color:null,name:uniqueName(s.name,[...scenarios,...additions])});
      setScenarios(prev=>withPlanColors([...prev,...additions])); setActiveId(additions[0].id); setStorageBlocked(false);
      switchMobileView("results");
      sayUndoable([
        `백업 파일에서 계획 ${additions.length}개를 가져왔습니다. 있던 계획은 그대로입니다.`,
        restored.olderModel&&"예전 계산 방식으로 만든 백업이라 결과가 다를 수 있습니다.",
        restored.agesUpdated&&AGES_UPDATED_NOTICE,
      ].filter(Boolean).join(" "), restoreAll, "any", { stays: restored.agesUpdated });
    } catch(error) { say(`백업 파일을 가져오지 못했습니다. ${error instanceof BackupError ? error.message : "파일을 읽을 수 없습니다."}`, { error: true }); }
  };

  return (
    <FieldContext.Provider value={{input:i,errors:fieldErrors,revision,examples,onLeftWrong,onReset:k=>resetFields([k]),onResetSection:resetSection}}>
    <div className="min-h-screen">
      <a href="#results-panel" onClick={skipToResults} className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-40 focus:rounded-md focus:bg-slate-900 focus:px-4 focus:py-3 focus:text-sm focus:text-white">결과로 건너뛰기</a>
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

      {storageBlocked && <p role="alert" className="max-w-7xl mx-auto px-4 py-2 text-sm text-red-700">지금은 넣은 값이 저장되지 않습니다. 남겨 두려면 오른쪽 위 ⋯ 메뉴에서 백업 파일을 내려받으세요.</p>}
      <header className="border-b border-slate-200 bg-white sticky top-0 z-10">
        <div className={`max-w-7xl mx-auto px-4 ${isStacked ? "pt-1" : "pt-1.5"}`}>
          <div className="flex items-center gap-2 sm:gap-3 justify-between">
            <div className="flex items-baseline gap-3 min-w-0">
              <h1 className="text-sm tracking-tight sm:text-base sm:tracking-normal font-semibold truncate">은퇴 현금흐름 시뮬레이터</h1>
              <span className="text-[13px] text-slate-600 hidden md:inline">노후에 돈이 모자라지 않는지 미리 확인</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={() => setShowAssumptions(true)}
                className="hidden sm:block text-sm px-3 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 transition-colors"
              >ⓘ 가정</button>
              <button
                onClick={openWizard}
                className={`text-sm px-2 sm:px-3 rounded-lg font-medium transition-all bg-slate-900 text-white hover:bg-slate-700 shadow-sm ${!wizardSeen ? "ring-2 ring-amber-300 ring-offset-2 animate-pulse motion-reduce:animate-none" : ""}`}
              >🪄 빠른 설정</button>
              <MoreMenu onExport={exportJSON} onImport={importJSON} onAssumptions={() => setShowAssumptions(true)} onRename={() => setRenaming(true)} />
            </div>
          </div>
          <div className={`flex items-center gap-1 ${isStacked ? "mt-0.5 pb-1" : "mt-1 -mb-px"}`}>
            {renaming ? <NameInput name={active.name} onDone={endRenaming} className="flex-1 min-w-0 h-11 border border-field rounded-md px-2.5" />
              : <PlanSwitch narrow={isStacked} plans={scenarios} activeId={active.id} rateOf={rateOf} onOpen={openPlan} onRemove={removeScenario} />}
            <CompareMenu input={i} scenarios={scenarios} nextRetireAge={nextRetireAge} hasGroup={scenarios.some(fromGroup) && !scenarios.every(fromGroup)}
              onAddRetirement={addRetirementPlan} onCopy={copyPlan} onPreset={applyPreset} onClearPreset={clearPreset} />
          </div>
        </div>
      </header>

      <main className={`max-w-7xl mx-auto px-4 py-5 grid grid-cols-1 lg:grid-cols-12 gap-5 ${isStacked ? "pb-28" : ""}`}>
        {/* 입력 패널 */}
        <aside
          id="inputs-panel"
          role={isStacked ? "tabpanel" : undefined}
          aria-labelledby={isStacked ? "inputs-tab" : undefined}
          className={`lg:col-span-4 ${isStacked && mobileView !== "inputs" ? "hidden" : ""}`}
        >
          <h2 className="sr-only">입력</h2>
          <div data-inputs-box className="lg:sticky lg:top-28 bg-white rounded-xl border border-slate-200 p-4 lg:max-h-[calc(100vh-8rem)] lg:overflow-y-auto">
            <div className="mb-3 pb-2 border-b border-slate-100">
              <ScenarioNameEditor key={active.id} name={active.name} color={active.color} onRename={(n) => renameScenario(active.id, n)} />
            </div>
            <InputPanel key={`inputs-${active.id}`} input={i} result={activeResult} onChange={setInputField} onPatch={setInputPatch} />
            <p className="mt-4 flex items-center justify-between gap-3 text-[13px] leading-snug text-slate-600"><span>처음 값은 중위 수준의 예시입니다.</span><button type="button" className="shrink-0 px-1 underline underline-offset-4" onClick={() => setShowAssumptions(true)}>출처 보기</button></p>
            <button
              onClick={resetActive}
              className="w-full mt-1 px-3 py-2 text-sm rounded-md border border-slate-200 text-slate-600 hover:bg-slate-50"
            >이 계획을 처음 값으로 되돌리기</button>
          </div>
        </aside>

        {/* 결과 패널 */}
        <section
          id="results-panel"
          role={isStacked ? "tabpanel" : undefined}
          aria-labelledby={isStacked ? "results-tab" : undefined}
          className={`lg:col-span-8 space-y-4 min-w-0 break-keep ${isStacked && mobileView !== "results" ? "hidden" : ""}`}
        >
          {upgradePlans && <UpgradeNotice plans={upgradePlans} onClose={closeUpgrade} />}

          {/* C9: 디버그 배너 */}
          {debugMode && (
            <div className="rounded-xl border border-violet-200 bg-violet-50 p-3 text-[13px] text-violet-800 font-mono space-y-0.5">
              <div className="font-semibold mb-1">🛠 Debug Mode</div>
              <div>처음 부족: {activeResult.depletionAge ?? "없음"}</div>
              <div>퇴직시자산: {fmt만원(activeResult.totalAssetsAtRetirement)} | 브릿지인출: {fmt만원(activeResult.bridgeShortfall)}</div>
              <div>시뮬종료나이: {activeResult.simEndAge} | 가입연수: {npYearsFor(i)}년</div>
              <div>MC 성공확률: {mc.busy ? "계산 중" : `${mc.value?.successRate}%`} | 실패 중앙 고갈: {mc.value?.medianDepletionAge ?? "없음"} | P50 최종: {fmt만원(mc.value?.p50Final)}</div>
              <div className="text-violet-800">console에 상세 데이터 출력됨 (F12)</div>
            </div>
          )}

          {blocked ? <FixInput problems={stops} onFix={goToField} /> : <>
            <InputDoubts problems={[...leftWrong(wrongFields), ...problems]} onFix={goToField} />
            <Conclusion {...shown} mc={mc.value} busy={mc.busy} doubtful={doubtful} examples={shownExamples} example={isExampleHousehold(shown.input)}
              onSetup={openWizard} onExample={() => goTo(`section[aria-label="${shownExamples[0]}"] :is(input, select)`)} onConfirm={confirmExamples}
              onApplyLife90={() => setInputPatch(lifespanPatch(i, 90, { extend: true }))} />
          </>}
          {scenarios.length > 1 && <PlanCards plans={scenarios} bandsById={bandsById} rateOf={rateOf} activeId={active.id} onActivate={openPlan} />}
          {!blocked && <>
            {analysis.error && <div role="alert" className="text-sm text-amber-800 bg-white border border-amber-200 rounded-xl p-3">{analysis.error}<button type="button" className="underline ml-3" onClick={analysis.retry}>다시 계산</button></div>}
            <Adjustments input={insights.input} insights={insights.value} targets={targets.value} busy={insights.busy} failed={insights.failed} canCompare={scenarios.length < SCENARIO_COLORS.length} onCompare={applyInsightAsNewScenario} />
            <AssetChart scenarios={usable} bandsById={bandsById} active={active} isMobile={isMobile} />
            <Rework input={rework.input} rework={rework.value} busy={rework.busy} failed={rework.failed} folded={isMobile} canCompare={scenarios.length < SCENARIO_COLORS.length} onCompare={applyInsightAsNewScenario} />
            <AgeTable input={i} result={activeResult} />
            <ResultDetails input={i} band={activeBand} mc={mc.value} mcEndAge={shown.result.simEndAge} targets={targets.value} busy={targets.busy} isMobile={isMobile} />
          </>}

          <footer className="text-[13px] text-slate-600 pb-8 leading-relaxed">
            <p>모든 금액은 오늘 돈 기준입니다. 연금, 건강보험료, 세금은 단순하게 추정한 값이라 실제와 다를 수 있습니다. 참고용이며 투자·세무·연금 자문이 아닙니다. 중요한 결정 전에는 국민연금공단 ‘내 연금 알아보기’와 전문가에게 확인하세요.</p>
            <button type="button" onClick={() => setShowAssumptions(true)} className="underline underline-offset-4 text-slate-800 hover:text-slate-900">용어와 계산 방식, 넣지 않은 것 보기</button>
          </footer>
        </section>
      </main>

      <div className="fixed bottom-0 inset-x-0 z-30 pointer-events-none">
        <Notice notice={notice} onClose={() => setNotice(null)} />
        {/* 입력과 결과가 세로로 쌓이는 화면(<1024px): 엄지가 닿는 아래쪽에서 바꾸고, 입력하면서 결과를 바로 본다 */}
        {isStacked && (
          <div className="relative pointer-events-auto bg-white border-t border-slate-200 px-4 pt-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))] shadow-[0_-2px_8px_rgba(15,23,42,0.06)]" data-bottom-bar>
            {mobileView === "inputs" && !blocked && mc.busy && mc.value && <BusyBadge />}
            {mobileView === "inputs" && blocked && (
              <button type="button" onClick={() => goToField(stops[0].field)} className="block w-full pb-1.5 text-sm font-semibold text-slate-900 underline underline-offset-4">입력을 먼저 고쳐 주세요</button>
            )}
            {mobileView === "inputs" && !blocked && (
              <p className={`pb-1.5 text-center text-sm text-slate-700 ${mc.busy ? "opacity-60" : ""}`}>
                <b className="text-slate-900">성공확률 {mc.value ? <><span className="num">{mc.value.successRate}%</span> · {mcVerdict(mc.value.successRate).text}</> : mc.busy ? "계산 중…" : "모름"}</b>{concerns(shown.input, shown.result).map(text => ` · ${text}`)}
              </p>
            )}
            <div className="grid grid-cols-2 gap-1 bg-slate-100 rounded-lg p-1 max-w-md mx-auto" role="tablist" aria-label="화면 전환" onKeyDown={moveTab}>
              {[["results", "결과"], ["inputs", "입력"]].map(([view, label]) => (
                <button key={view} id={`${view}-tab`} type="button" role="tab" aria-selected={mobileView === view} aria-controls={`${view}-panel`} tabIndex={mobileView === view ? 0 : -1}
                  onClick={() => switchMobileView(view)}
                  className={`rounded-md text-sm ${mobileView === view ? "bg-white shadow text-slate-900 font-semibold" : "text-slate-700"}`}>{label}</button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
    </FieldContext.Provider>
  );
}


export { App };

