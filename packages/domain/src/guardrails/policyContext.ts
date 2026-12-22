import { randomUUID } from 'node:crypto';
import type { Profile } from '@twiggy/contracts';
import type { Clock } from '../clock.js';
import type { PricingPolicy } from '../money.js';

export interface PolicyContext {
  traceId: string;
  operation: string;
  userId: string | null;
  profile: Profile | null;
  now: Date;
  pricingPolicy: PricingPolicy;
  confirmationTtlSeconds: number;
}

export function createPolicyContext(input: {
  traceId?: string;
  operation: string;
  userId: string | null;
  profile: Profile | null;
  clock: Clock;
  pricingPolicy: PricingPolicy;
  confirmationTtlSeconds: number;
}): PolicyContext {
  return {
    traceId: input.traceId ?? randomUUID(),
    operation: input.operation,
    userId: input.userId,
    profile: input.profile,
    now: input.clock.now(),
    pricingPolicy: input.pricingPolicy,
    confirmationTtlSeconds: input.confirmationTtlSeconds,
  };
}
