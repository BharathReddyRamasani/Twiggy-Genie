/**
 * Injectable Clock abstraction so restaurant opening-hour evaluation always uses
 * real Asia/Kolkata time in production and deterministic fixed timestamps in tests.
 */
export interface Clock {
  now(): Date;
}

export const SYSTEM_CLOCK: Clock = {
  now: () => new Date(),
};

export function createFixedClock(isoOrDate: string | Date): Clock {
  const fixedMs = typeof isoOrDate === 'string' ? new Date(isoOrDate).getTime() : isoOrDate.getTime();
  if (!Number.isFinite(fixedMs)) {
    throw new Error(`Invalid fixed clock timestamp: ${String(isoOrDate)}`);
  }
  return {
    now: () => new Date(fixedMs),
  };
}
