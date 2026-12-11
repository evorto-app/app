/** Calculates the application fee for a new payment in minor currency units. */
export const applicationFeeAmount = (
  amount: number,
  reducedApplicationFeeEligible: boolean,
): number => {
  // Preserve the section-app rate for Charles University Prague.
  const rate =
    reducedApplicationFeeEligible && amount > 100_000 ? 0.025 : 0.035;

  return Math.round(amount * rate);
};
