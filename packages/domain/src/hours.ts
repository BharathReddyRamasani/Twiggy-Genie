import type { HoursStatus } from '@twiggy/contracts';

const TIME_RANGE_REGEX = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/;

function getIstMinutesSinceMidnight(now: Date): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const hourStr = parts.find((p) => p.type === 'hour')?.value ?? '0';
  const minStr = parts.find((p) => p.type === 'minute')?.value ?? '0';
  const hour = Number.parseInt(hourStr, 10) % 24;
  const minute = Number.parseInt(minStr, 10);
  return hour * 60 + minute;
}

export function isWithinOpenHours(openHours: string, now: Date = new Date()): boolean | null {
  const trimmed = openHours.trim();
  const match = TIME_RANGE_REGEX.exec(trimmed);
  if (!match) return null;

  const sh = Number.parseInt(match[1] ?? '', 10);
  const sm = Number.parseInt(match[2] ?? '', 10);
  const eh = Number.parseInt(match[3] ?? '', 10);
  const em = Number.parseInt(match[4] ?? '', 10);

  if (sh < 0 || sh > 23 || sm < 0 || sm > 59 || eh < 0 || eh > 24 || em < 0 || em > 59) {
    return null;
  }

  const startMin = sh * 60 + sm;
  const endMin = eh === 24 && em === 0 ? 1440 : eh * 60 + em;
  const currentMin = getIstMinutesSinceMidnight(now);

  if (startMin === endMin) {
    return true; // 24-hour window
  }
  if (endMin > startMin) {
    return currentMin >= startMin && currentMin < endMin;
  }
  // Overnight window (e.g., 18:00-02:00)
  return currentMin >= startMin || currentMin < endMin;
}

export function evaluateRestaurantHours(
  restaurant: { is_open: boolean; open_hours: string },
  options: { now?: Date } = {}
): HoursStatus {
  const now = options.now ?? new Date();
  const withinHours = restaurant.open_hours
    ? isWithinOpenHours(restaurant.open_hours, now)
    : null;

  // can_accept_orders = is_open AND is_within_hours (always enforced in Asia/Kolkata)
  let acceptsOrders = false;
  let statusLabel: 'open' | 'closed' | 'unknown' = 'closed';

  if (!restaurant.is_open) {
    acceptsOrders = false;
    statusLabel = 'closed';
  } else if (withinHours === null) {
    // Missing or malformed opening hours fail closed
    acceptsOrders = false;
    statusLabel = 'unknown';
  } else if (!withinHours) {
    acceptsOrders = false;
    statusLabel = 'closed';
  } else {
    acceptsOrders = true;
    statusLabel = 'open';
  }

  return {
    open_hours: restaurant.open_hours,
    timezone: 'Asia/Kolkata',
    is_open_flag: restaurant.is_open,
    is_within_hours: withinHours,
    accepts_orders: acceptsOrders,
    status_label: statusLabel,
  };
}
