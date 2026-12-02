/** Calculates the application fee for a new payment in minor currency units. */
export const applicationFeeAmount = (
  amount: number,
  tenantDomain: string,
): number => {
  // Preserve the section-app rate for Charles University Prague.
  const rate =
    tenantDomain === 'cu-prague.esn.world' && amount > 100_000 ? 0.025 : 0.035;

  return Math.round(amount * rate);
};
