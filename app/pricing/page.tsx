import { Suspense } from 'react';
import { getActivePromotion } from '@/lib/promotion';
import { PricingPage } from '@/components/subscription/pricing-page';

// The promotion window is time-based and its overrides are server env vars,
// so the advertised price must be decided per request, never at build time.
export const dynamic = 'force-dynamic';

export default function PricingRoute() {
  return (
    <Suspense>
      <PricingPage promotion={getActivePromotion()} />
    </Suspense>
  );
}
