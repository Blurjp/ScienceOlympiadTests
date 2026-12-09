import { NextRequest, NextResponse } from 'next/server';
import { stripe, getStripe, getSeasonEnd } from '@/lib/stripe';
import { getUserByStripeCustomerId, getUserById, updateUserSubscription } from '@/lib/database';
import { isCurrentSubscription } from '@/lib/subscription-events';
import Stripe from 'stripe';

/**
 * Resolve the local user for an event: prefer the Stripe customer ID, fall back
 * to the userId we stamp into checkout/subscription metadata. The fallback keeps
 * entitlement updates working if the customer row is missing or the customer was
 * created outside our checkout flow.
 */
async function resolveUserId(
  customerId: string | undefined,
  metadataUserId: string | undefined
): Promise<string | undefined> {
  if (customerId) {
    const user = await getUserByStripeCustomerId(customerId);
    if (user) return user.id;
  }
  if (metadataUserId) {
    const user = await getUserById(metadataUserId);
    if (user) return user.id;
  }
  return undefined;
}

/**
 * The subscription an invoice belongs to. Stripe moved this from
 * `invoice.subscription` to `invoice.parent.subscription_details`; which shape
 * arrives is decided by the webhook endpoint's API version, not by this SDK,
 * so both are read. Undefined for invoices that are not about a subscription
 * (one-off or manual invoices).
 */
function resolveInvoiceSubscriptionId(
  invoice: Stripe.Invoice
): string | undefined {
  const parent = invoice.parent;
  // Stripe's Parent.type is 'subscription_details' | 'quote_details'
  if (parent && parent.type !== 'subscription_details') return undefined;

  const fromParent = parent?.subscription_details?.subscription;
  if (typeof fromParent === 'string') return fromParent;
  if (fromParent?.id) return fromParent.id;

  const legacy = (invoice as unknown as { subscription?: string | { id: string } }).subscription;
  return typeof legacy === 'string' ? legacy : legacy?.id;
}

/**
 * True when the user already holds a live subscription that was created after
 * this checkout. A retried Season Pass checkout must not replace a newer
 * subscription with the pass. Lookup failures propagate so Stripe retries the
 * event instead of letting a stale checkout through.
 */
async function hasNewerSubscription(
  userId: string,
  checkoutCreated: number
): Promise<boolean> {
  const user = await getUserById(userId);
  if (!user?.subscriptionId || user.subscriptionStatus !== 'active') return false;
  const current = await stripe.subscriptions.retrieve(user.subscriptionId);
  return current.created > checkoutCreated;
}

export async function POST(request: NextRequest) {
  const body = await request.text();
  const signature = request.headers.get('stripe-signature');

  if (!signature) {
    return NextResponse.json(
      { error: 'Missing Stripe signature' },
      { status: 400 }
    );
  }

  let event: Stripe.Event;

  try {
    event = getStripe().webhooks.constructEvent(
      body,
      signature,
      process.env.STRIPE_WEBHOOK_SECRET!
    );
  } catch (err: any) {
    console.error('Webhook signature verification failed:', err.message);
    return NextResponse.json(
      { error: `Webhook Error: ${err.message}` },
      { status: 400 }
    );
  }

  try {
    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object as Stripe.Checkout.Session;

        if (session.mode === 'payment' && session.metadata?.plan === 'season' && session.customer) {
          // Season Pass: one-time payment grants Pro-level access through May 31.
          // No Stripe subscription object exists, so subscriptionId stays null —
          // read-time expiry in getSubscriptionStatus() revokes access at season end.
          const customerId = typeof session.customer === 'string'
            ? session.customer
            : session.customer?.id;

          const userId = await resolveUserId(customerId, session.metadata?.userId);
          if (userId && !(await hasNewerSubscription(userId, session.created))) {
            await updateUserSubscription(userId, {
              subscriptionStatus: 'active',
              subscriptionId: null,
              subscriptionCurrentPeriodEnd: getSeasonEnd(new Date(session.created * 1000)).toISOString(),
              // A pass never renews; do not inherit a subscription's cancel flag
              subscriptionCancelAtPeriodEnd: null,
            });
          }
        } else if (session.mode === 'subscription' && session.customer) {
          const customerId = typeof session.customer === 'string'
            ? session.customer
            : session.customer.id;

          const userId = await resolveUserId(customerId, session.metadata?.userId);
          if (userId) {
            // Get the subscription details
            const subscriptionId = typeof session.subscription === 'string'
              ? session.subscription
              : session.subscription?.id;

            // A retried checkout for a plan the user no longer relies on must
            // not overwrite a newer subscription or a Season Pass.
            if (subscriptionId && (await isCurrentSubscription(userId, subscriptionId))) {
              const subscription = await stripe.subscriptions.retrieve(subscriptionId, {
                expand: ['items.data'],
              }) as Stripe.Subscription;

              // Get current_period_end from the first subscription item
              const currentPeriodEnd = subscription.items?.data?.[0]?.current_period_end;

              await updateUserSubscription(userId, {
                subscriptionStatus: 'active',
                subscriptionId: subscription.id,
                subscriptionCancelAtPeriodEnd: !!subscription.cancel_at_period_end,
                subscriptionCurrentPeriodEnd: currentPeriodEnd
                  ? new Date(currentPeriodEnd * 1000).toISOString()
                  : undefined,
              }, { subscriptionId: subscription.id });
            }
          }
        }
        break;
      }

      case 'customer.subscription.updated': {
        const subscription = event.data.object as Stripe.Subscription;
        const customerId = typeof subscription.customer === 'string'
          ? subscription.customer
          : subscription.customer.id;

        const userId = await resolveUserId(customerId, subscription.metadata?.userId);
        if (userId && (await isCurrentSubscription(userId, subscription.id))) {
          let status: 'free' | 'active' | 'canceled' | 'past_due' = 'free';

          switch (subscription.status) {
            case 'active':
            case 'trialing':
              status = 'active';
              break;
            case 'past_due':
              status = 'past_due';
              break;
            case 'canceled':
            case 'unpaid':
              status = 'canceled';
              break;
            default:
              status = 'free';
          }

          // Get current_period_end from the first subscription item
          const currentPeriodEnd = subscription.items?.data?.[0]?.current_period_end;

          await updateUserSubscription(userId, {
            subscriptionStatus: status,
            subscriptionId: subscription.id,
            subscriptionCancelAtPeriodEnd: !!subscription.cancel_at_period_end,
            subscriptionCurrentPeriodEnd: currentPeriodEnd
              ? new Date(currentPeriodEnd * 1000).toISOString()
              : undefined,
          }, { subscriptionId: subscription.id });
        }
        break;
      }

      case 'customer.subscription.deleted': {
        const subscription = event.data.object as Stripe.Subscription;
        const customerId = typeof subscription.customer === 'string'
          ? subscription.customer
          : subscription.customer.id;

        const userId = await resolveUserId(customerId, subscription.metadata?.userId);
        if (userId && (await isCurrentSubscription(userId, subscription.id))) {
          await updateUserSubscription(userId, {
            subscriptionStatus: 'free',
            // null explicitly clears these columns (undefined would skip them)
            subscriptionId: null,
            subscriptionCurrentPeriodEnd: null,
            subscriptionCancelAtPeriodEnd: null,
          }, { subscriptionId: subscription.id, allowUnset: false });
        }
        break;
      }

      case 'invoice.payment_failed': {
        const invoice = event.data.object as Stripe.Invoice;
        const customerId = typeof invoice.customer === 'string'
          ? invoice.customer
          : invoice.customer?.id;

        const failedSubscriptionId = resolveInvoiceSubscriptionId(invoice);

        // An invoice that is not about a subscription says nothing about the
        // user's plan: leave a Season Pass or a live subscription untouched.
        if (customerId && failedSubscriptionId) {
          const userId = await resolveUserId(customerId, undefined);
          if (userId && (await isCurrentSubscription(userId, failedSubscriptionId))) {
            await updateUserSubscription(userId, {
              subscriptionStatus: 'past_due',
              // Link the plan when adopting one, so stale events can be told apart
              subscriptionId: failedSubscriptionId,
            }, { subscriptionId: failedSubscriptionId });
          }
        }
        break;
      }

      case 'invoice.paid': {
        const invoice = event.data.object as Stripe.Invoice;
        const customerId = typeof invoice.customer === 'string'
          ? invoice.customer
          : invoice.customer?.id;

        // Works for both the current (invoice.parent) and legacy
        // (invoice.subscription) payload shapes; see resolveInvoiceSubscriptionId.
        const subscriptionId = resolveInvoiceSubscriptionId(invoice);

        if (customerId && subscriptionId) {
          const userId = await resolveUserId(customerId, undefined);
          if (userId && (await isCurrentSubscription(userId, subscriptionId))) {
            const subscription = await stripe.subscriptions.retrieve(subscriptionId, {
              expand: ['items.data'],
            }) as Stripe.Subscription;

            // Get current_period_end from the first subscription item
            const currentPeriodEnd = subscription.items?.data?.[0]?.current_period_end;

            await updateUserSubscription(userId, {
              subscriptionStatus: 'active',
              subscriptionId,
              subscriptionCurrentPeriodEnd: currentPeriodEnd
                ? new Date(currentPeriodEnd * 1000).toISOString()
                : undefined,
            }, { subscriptionId });
          }
        }
        break;
      }

      default:
        // Unhandled event type
        console.log(`Unhandled event type: ${event.type}`);
    }

    return NextResponse.json({ received: true });
  } catch (error: any) {
    console.error('Webhook handler error:', error);
    return NextResponse.json(
      { error: 'Webhook handler failed' },
      { status: 500 }
    );
  }
}
