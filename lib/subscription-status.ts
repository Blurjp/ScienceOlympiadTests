/**
 * Who has Pro right now.
 *
 * This is the app's one definition of Pro. Sign-in reads it (through
 * getSubscriptionStatus in lib/database.ts), and the admin dashboard counts
 * and badges with it, so the number the dashboard shows is the number of
 * accounts that actually get Pro.
 *
 * Free of server-only code: the dashboard is a client component.
 */

/** What the users table records about an account's subscription. The field
 * names are the table's and the dashboard's, so a row of either can be passed. */
export interface SubscriptionFacts {
  subscriptionStatus?: string | null;
  /** Stripe's subscription object. A Season Pass is a one-off payment and has none. */
  subscriptionId?: string | null;
  /** When the current paid period ends, as an ISO date. */
  subscriptionCurrentPeriodEnd?: string | null;
}

/**
 * An active Season Pass lasts until its season ends. Monthly Pro is kept
 * current by Stripe's webhooks, which renew this date too, so it is not
 * consulted here: until a webhook says otherwise, a monthly subscriber keeps
 * Pro.
 */
export function isProSubscription(facts: SubscriptionFacts, now: Date = new Date()): boolean {
  if (facts.subscriptionStatus !== 'active') return false;
  if (facts.subscriptionId) return true;
  const end = facts.subscriptionCurrentPeriodEnd
    ? new Date(facts.subscriptionCurrentPeriodEnd)
    : null;
  if (!end || Number.isNaN(end.getTime())) return true;
  return end.getTime() >= now.getTime();
}
