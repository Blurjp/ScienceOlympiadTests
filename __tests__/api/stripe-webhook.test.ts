/**
 * Stripe webhook: events for a subscription the user no longer relies on
 * (a failing or cancelled old plan) must not wipe a newer plan or a paid
 * Season Pass.
 */
const mockConstructEvent = jest.fn();
const mockRetrieveSubscription = jest.fn();

jest.mock('@/lib/stripe', () => ({
  getStripe: () => ({
    webhooks: { constructEvent: (body: string, signature: string) => mockConstructEvent(body, signature) },
  }),
  getSeasonEnd: () => new Date('2027-05-31T23:59:59Z'),
  stripe: { subscriptions: { retrieve: (...args: unknown[]) => mockRetrieveSubscription(...args) } },
}));

jest.mock('@/lib/database', () => ({
  getUserByStripeCustomerId: jest.fn().mockResolvedValue({ id: 'user-1' }),
  getUserById: jest.fn(),
  updateUserSubscription: jest.fn().mockResolvedValue(undefined),
}));

import { NextRequest } from 'next/server';
import { POST } from '@/app/api/stripe/webhook/route';
import { isCurrentSubscription } from '@/lib/subscription-events';
import { getUserById, updateUserSubscription } from '@/lib/database';

const mockGetUserById = getUserById as jest.MockedFunction<typeof getUserById>;
const mockUpdate = updateUserSubscription as jest.MockedFunction<typeof updateUserSubscription>;

// Recorded calls must not leak between tests (each test asserts on its own event)
beforeEach(() => {
  jest.clearAllMocks();
});

const userWith = (overrides: Record<string, unknown>) => ({
  id: 'user-1',
  email: 'user@example.com',
  subscriptionStatus: 'free',
  subscriptionId: undefined,
  ...overrides,
});

async function deliver(event: { type: string; data: { object: Record<string, unknown> } }) {
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';
  mockConstructEvent.mockReturnValue(event);
  return POST(
    new NextRequest('http://localhost/api/stripe/webhook', {
      method: 'POST',
      body: '{}',
      headers: { 'stripe-signature': 'sig' },
    })
  );
}

describe('isCurrentSubscription', () => {
  test('accepts events for the stored subscription', async () => {
    mockGetUserById.mockResolvedValue(userWith({ subscriptionId: 'sub_new' }) as never);

    await expect(isCurrentSubscription('user-1', 'sub_new')).resolves.toBe(true);
    await expect(isCurrentSubscription('user-1', 'sub_old')).resolves.toBe(false);
  });

  test('protects a Season Pass (no subscription) from old subscription events', async () => {
    mockGetUserById.mockResolvedValue(
      userWith({ subscriptionStatus: 'active', subscriptionId: null }) as never
    );

    await expect(isCurrentSubscription('user-1', 'sub_old')).resolves.toBe(false);
  });

  test('lets a user without an active plan adopt the subscription an event describes', async () => {
    mockGetUserById.mockResolvedValue(userWith({ subscriptionId: null }) as never);

    await expect(isCurrentSubscription('user-1', 'sub_new')).resolves.toBe(true);
  });

  test('never qualifies an event that does not name a subscription', async () => {
    mockGetUserById.mockResolvedValue(userWith({ subscriptionId: null }) as never);

    await expect(isCurrentSubscription('user-1', undefined)).resolves.toBe(false);
    expect(mockGetUserById).not.toHaveBeenCalled();
  });
});

describe('customer.subscription.deleted', () => {
  const oldPlanDeleted = {
    type: 'customer.subscription.deleted',
    data: { object: { id: 'sub_old', customer: 'cus_1', metadata: {} } },
  };

  test('ignores the old plan when the user now holds a Season Pass', async () => {
    mockGetUserById.mockResolvedValue(
      userWith({ subscriptionStatus: 'active', subscriptionId: null }) as never
    );

    const response = await deliver(oldPlanDeleted);

    expect(response.status).toBe(200);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  test('ends access when the deleted subscription is the current one', async () => {
    mockGetUserById.mockResolvedValue(userWith({ subscriptionId: 'sub_old' }) as never);

    await deliver(oldPlanDeleted);

    expect(mockUpdate).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ subscriptionStatus: 'free' }),
      // Clearing a plan requires the stored id to match exactly, so a Season
      // Pass that arrived in the meantime is never wiped
      { subscriptionId: 'sub_old', allowUnset: false }
    );
  });
});

describe('invoice.payment_failed', () => {
  test('does not mark a Season Pass holder as past_due', async () => {
    mockGetUserById.mockResolvedValue(
      userWith({ subscriptionStatus: 'active', subscriptionId: null }) as never
    );

    const response = await deliver({
      type: 'invoice.payment_failed',
      data: {
        object: {
          customer: 'cus_1',
          parent: { type: 'subscription', subscription_details: { subscription: 'sub_old' } },
        },
      },
    });

    expect(response.status).toBe(200);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  test('reads the subscription id from the legacy invoice.subscription shape', async () => {
    mockGetUserById.mockResolvedValue(userWith({ subscriptionId: 'sub_old' }) as never);

    await deliver({
      type: 'invoice.payment_failed',
      data: { object: { customer: 'cus_1', subscription: 'sub_old' } },
    });

    expect(mockUpdate).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ subscriptionStatus: 'past_due' }),
      expect.objectContaining({ subscriptionId: 'sub_old' })
    );
  });

  test('an invoice that names no subscription leaves every plan untouched', async () => {
    mockGetUserById.mockResolvedValue(
      userWith({ subscriptionStatus: 'active', subscriptionId: null }) as never
    );

    // One-off/manual invoices, and every invoice on an older webhook API
    // version that sends no `parent`, arrive like this.
    const response = await deliver({
      type: 'invoice.payment_failed',
      data: { object: { customer: 'cus_1' } },
    });

    expect(response.status).toBe(200);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  test('an invoice for a non-subscription parent is ignored', async () => {
    mockGetUserById.mockResolvedValue(userWith({ subscriptionId: null }) as never);

    // An invoice for a quote names its parent but is not about a subscription
    await deliver({
      type: 'invoice.payment_failed',
      data: {
        object: {
          customer: 'cus_1',
          parent: { type: 'quote_details', subscription_details: { subscription: 'sub_x' } },
        },
      },
    });

    expect(mockUpdate).not.toHaveBeenCalled();
  });
});

describe('checkout.session.completed', () => {
  const subscriptionSession = {
    type: 'checkout.session.completed',
    data: {
      object: {
        mode: 'subscription',
        customer: 'cus_1',
        subscription: 'sub_new',
        created: 1_767_000_000,
        metadata: {},
      },
    },
  };

  test('does not let a retried checkout overwrite a newer subscription', async () => {
    mockGetUserById.mockResolvedValue(userWith({ subscriptionId: 'sub_newer' }) as never);

    const response = await deliver({
      ...subscriptionSession,
      data: { object: { ...subscriptionSession.data.object, subscription: 'sub_old' } },
    });

    expect(response.status).toBe(200);
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockRetrieveSubscription).not.toHaveBeenCalled();
  });

  test('activates the subscription for a user who relies on it', async () => {
    mockGetUserById.mockResolvedValue(userWith({ subscriptionId: 'sub_new' }) as never);
    mockRetrieveSubscription.mockResolvedValue({
      id: 'sub_new',
      cancel_at_period_end: false,
      items: { data: [{ current_period_end: 1_769_596_800 }] },
    });

    await deliver(subscriptionSession);

    expect(mockUpdate).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ subscriptionStatus: 'active', subscriptionId: 'sub_new' }),
      expect.objectContaining({ subscriptionId: 'sub_new' })
    );
  });

  test('a retried Season Pass checkout does not replace a newer subscription', async () => {
    mockGetUserById.mockResolvedValue(
      userWith({ subscriptionStatus: 'active', subscriptionId: 'sub_newer' }) as never
    );
    mockRetrieveSubscription.mockResolvedValue({ created: 1_767_000_500 });

    const response = await deliver({
      type: 'checkout.session.completed',
      data: {
        object: {
          mode: 'payment',
          customer: 'cus_1',
          created: 1_767_000_000,
          metadata: { plan: 'season', userId: 'user-1' },
        },
      },
    });

    expect(response.status).toBe(200);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  test('applies a Season Pass when no newer subscription exists', async () => {
    mockGetUserById.mockResolvedValue(
      userWith({ subscriptionStatus: 'active', subscriptionId: 'sub_older' }) as never
    );
    mockRetrieveSubscription.mockResolvedValue({ created: 1_766_000_000 });

    await deliver({
      type: 'checkout.session.completed',
      data: {
        object: {
          mode: 'payment',
          customer: 'cus_1',
          created: 1_767_000_000,
          metadata: { plan: 'season', userId: 'user-1' },
        },
      },
    });

    expect(mockUpdate).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({
        subscriptionStatus: 'active',
        subscriptionId: null,
        subscriptionCancelAtPeriodEnd: null,
      })
    );
  });
});
