import { getUserById } from '@/lib/database';

/**
 * Subscription events can arrive for a plan the user no longer relies on
 * (a failing old subscription after they bought a Season Pass or a newer
 * plan). Only events for the stored subscription may change the entitlement;
 * a user with no stored subscription adopts one only when not already active.
 *
 * An event that does not name a subscription never qualifies: it cannot be
 * matched to the user's plan, so changing anything would be a guess.
 *
 * Lives outside the webhook route file because Next.js only allows HTTP
 * handlers and config fields to be exported from a route module.
 */
export async function isCurrentSubscription(
  userId: string,
  subscriptionId: string | undefined
): Promise<boolean> {
  if (!subscriptionId) return false;
  const user = await getUserById(userId);
  if (!user) return false;
  if (user.subscriptionId) return user.subscriptionId === subscriptionId;
  return user.subscriptionStatus !== 'active';
}
