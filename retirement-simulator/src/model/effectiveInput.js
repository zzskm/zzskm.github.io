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
    deposit: own ? 0 : input.deposit ?? 0,
    monthlyRent: housingMode === "monthly_rent" ? input.monthlyRent ?? 0 : 0,
  };
}
