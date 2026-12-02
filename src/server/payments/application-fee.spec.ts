import { describe, expect, it } from '@effect/vitest';

import { applicationFeeAmount } from './application-fee';

describe('applicationFeeAmount', () => {
  it('keeps the default rate rounding for existing charge amounts', () => {
    expect(
      [0, 1, 99, 100, 1000, 12_345, 100_001].map((amount) =>
        applicationFeeAmount(amount, 'tenant.example.com'),
      ),
    ).toEqual([0, 0, 3, 4, 35, 432, 3500]);
  });

  it('uses the Prague rate strictly above the existing threshold', () => {
    expect(
      [99_999, 100_000, 100_001, 100_020].map((amount) =>
        applicationFeeAmount(amount, 'cu-prague.esn.world'),
      ),
    ).toEqual([3500, 3500, 2500, 2501]);
    expect(
      applicationFeeAmount(100_001, 'cu-prague.esn.world.example.com'),
    ).toBe(3500);
  });
});
