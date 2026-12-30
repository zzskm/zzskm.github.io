// The plan keeps values entered for every housing type so switching back restores them.
// Only the values that belong to the current type may reach a calculation.
export function effectiveHousing(input) {
  const housingMode = input.housingMode ?? "own";
  const own = housingMode === "own";
  const hasMortgage = own && !!input.hasMortgage;
  return {
    housingMode,
    housePrice: own ? input.housePrice : 0,
    hasMortgage,
    mortgageBalance: hasMortgage ? input.mortgageBalance : 0,
    monthlyMortgagePayment: hasMortgage ? input.monthlyMortgagePayment : 0,
    downsizeEnabled: own && !!input.downsizeEnabled,
    homePensionEnabled: own && homePlan(input) === "pension",
    deposit: own ? 0 : input.deposit ?? 0,
    monthlyRent: housingMode === "monthly_rent" ? input.monthlyRent ?? 0 : 0,
  };
}

// One plan for the home in old age. Older screens know only downsizeEnabled, so if both are on, that one was chosen last.
export function homePlan(input) {
  if (input.downsizeEnabled) return "downsize";
  return input.homePensionEnabled ? "pension" : "none";
}
// Whether the home is sold for a deposit and monthly rent once the money runs out. Downsizing plans always do, after downsizing.
export function movesToRent(input) {
  return input.housingMode === "own" && (input.allowAutoHousingConversion === true || homePlan(input) === "downsize");
}
export function homePlanPatch(plan) {
  return { downsizeEnabled: plan === "downsize", homePensionEnabled: plan === "pension" };
}

// Severance is received once: yearly DC contributions, one lump sum at retirement, or neither.
// includeSeveranceLumpSum predates the choice, so older plans and older screens still agree on it.
export function severanceMode(input) {
  if (input.includeSeveranceLumpSum) return "lump";
  return input.dcContributionEnabled === false ? "none" : "dc";
}
export function severancePatch(mode) {
  return { includeSeveranceLumpSum: mode === "lump", dcContributionEnabled: mode === "dc" };
}

// Years at the present job when it ends. Severance from earlier jobs was paid out and belongs to the balances.
export function serviceYearsAtRetirement(input) {
  return Math.max(0, input.serviceYears ?? 0) + Math.max(0, input.retireAge - input.currentAge);
}

// The balances already hold everything up to balanceMonth, so the first year adds only the months from then on.
// Plans without a month keep the whole year.
export function firstYearShare(input) {
  const month = input.balanceMonth;
  return Number.isInteger(month) && month >= 1 && month <= 12 ? (13 - month) / 12 : 1;
}

// A retirement age at or below the current age means the planner has already retired:
// retirement-time events are over, and everything that would start at retirement starts now.
export function isAlreadyRetired(input) { return input.retireAge <= input.currentAge; }
export function retirementStartAge(input) { return Math.max(input.retireAge, input.currentAge); }

// Work after retirement pays until the planner reaches this age: 70 means through 69.
// Plans that do not set it follow the start of the national pension, as every plan did before the setting existed.
export function sideWorkEndAge(input) { return input.postRetireWorkUntilAge ?? input.selfPensionStartAge; }
export function hasSideWork(input) { return input.postRetireSideIncome > 0 && sideWorkEndAge(input) > retirementStartAge(input); }
