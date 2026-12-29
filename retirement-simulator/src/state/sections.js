// 묶음마다 '기본값으로'가 되돌리는 항목. 화면의 묶음(features/inputs/InputPanel.jsx)과 같아야 한다.
export const SECTION_FIELDS = {
  '나와 가족': ['currentAge','retireAge','spouseEnabled','spouseCurrentAge','spouseRetireAge','children','selfLifeExpectancy','spouseLifeExpectancy','childCostMultiplier'],
  '버는 돈': ['selfCurrentSalary','selfSalaryBasis','spouseCurrentSalary','spouseSalaryBasis','selfNpInputMode','selfNpManualMonthly','selfNpAutoMode','selfNpYears','selfPensionStartAge','spouseNpInputMode','spouseNpManualMonthly','spouseNpAutoMode','spouseNpYears','spousePensionStartAge','applyBasicPension','salaryGrowthRate','postRetireSideIncome','postRetireWorkUntilAge','includeSeveranceLumpSum','dcContributionEnabled','serviceYears'],
  '쓰는 돈': ['workingLivingCost','bridgeLivingCost','retirementLivingCost','lateLifeSpendingCut','applyMedicalCost','medicalCostMultiplier','careEnabled','careYears','careMonthlyCost','applyHealthInsurance'],
  '가진 돈': ['savingsBalance','investmentBalance','investmentReturnRate','savingsReturnRate','returnVolatility','monthlyAddSaving'],
  '집과 대출': ['housingMode','housePrice','hasMortgage','mortgageBalance','monthlyMortgagePayment','mortgageRate','mortgagePriority','deposit','monthlyRent','housingMaintenance','houseInflationRate','allowAutoHousingConversion','downsizeEnabled','downsizeAge','downsizeRatio','downsizeCostRate','homePensionEnabled','homePensionAge'],
  '물가와 시장 충격': ['inflationRate','stressTest','projectionStress','scenarioBandSpread'],
};
