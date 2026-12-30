/**
 * Tests for lib/subscription-status.ts: the one rule for who has Pro.
 *
 * The cases mirror how sign-in treats an account (getSubscriptionStatus):
 * a monthly subscriber keeps Pro until Stripe's webhook says otherwise, and
 * a Season Pass lasts until its season ends.
 */
import { isProSubscription } from '@/lib/subscription-status';

const NOW = new Date('2026-12-30T12:00:00Z');
const past = '2026-11-01T00:00:00.000Z';
const future = '2027-06-01T00:00:00.000Z';

describe('isProSubscription', () => {
  test('a monthly subscriber keeps Pro until a webhook says otherwise, even past the recorded period end', () => {
    expect(isProSubscription({ subscriptionStatus: 'active', subscriptionId: 'sub_1', subscriptionCurrentPeriodEnd: future }, NOW)).toBe(true);
    expect(isProSubscription({ subscriptionStatus: 'active', subscriptionId: 'sub_1', subscriptionCurrentPeriodEnd: past }, NOW)).toBe(true);
    expect(isProSubscription({ subscriptionStatus: 'active', subscriptionId: 'sub_1', subscriptionCurrentPeriodEnd: null }, NOW)).toBe(true);
  });

  test('a Season Pass lasts until its season ends', () => {
    expect(isProSubscription({ subscriptionStatus: 'active', subscriptionId: null, subscriptionCurrentPeriodEnd: future }, NOW)).toBe(true);
    expect(isProSubscription({ subscriptionStatus: 'active', subscriptionId: null, subscriptionCurrentPeriodEnd: NOW.toISOString() }, NOW)).toBe(true);
  });

  test('a Season Pass whose season has ended is no longer Pro', () => {
    expect(isProSubscription({ subscriptionStatus: 'active', subscriptionId: null, subscriptionCurrentPeriodEnd: past }, NOW)).toBe(false);
    // The same row, read by default "now", against a date safely in the past
    expect(
      isProSubscription({ subscriptionStatus: 'active', subscriptionId: null, subscriptionCurrentPeriodEnd: '2020-01-01T00:00:00.000Z' })
    ).toBe(false);
  });

  test('an active account with no subscription and no end date is Pro', () => {
    expect(isProSubscription({ subscriptionStatus: 'active', subscriptionId: null, subscriptionCurrentPeriodEnd: null }, NOW)).toBe(true);
    expect(isProSubscription({ subscriptionStatus: 'active', subscriptionId: undefined, subscriptionCurrentPeriodEnd: undefined }, NOW)).toBe(true);
  });

  test('anything but active is not Pro', () => {
    for (const subscriptionStatus of ['free', 'canceled', 'past_due', undefined, null]) {
      expect(isProSubscription({ subscriptionStatus, subscriptionId: 'sub_1', subscriptionCurrentPeriodEnd: future }, NOW)).toBe(false);
    }
  });
});
