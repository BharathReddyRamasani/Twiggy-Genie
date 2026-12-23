export type TimeOfDaySlot = 'breakfast' | 'lunch' | 'evening_snack' | 'dinner' | 'late_night';

export interface TimeOfDaySuggestion {
  slot: TimeOfDaySlot;
  ist_hour: number;
  label: string;
  hint: string;
}

function getIstHour(now: Date): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const raw = Number.parseInt(parts.find((p) => p.type === 'hour')?.value ?? '12', 10);
  return Number.isFinite(raw) ? raw % 24 : 12;
}

/**
 * Zero-dependency time-of-day meal hint in Asia/Kolkata (IST).
 * Soft recommendation ONLY — never overrides diet, allergens, budget, hours, or user requests.
 */
export function getTimeOfDaySuggestion(now: Date = new Date()): TimeOfDaySuggestion {
  const hour = getIstHour(now);
  if (hour >= 5 && hour < 11) {
    return {
      slot: 'breakfast',
      ist_hour: hour,
      label: 'Breakfast',
      hint: 'Soft time-of-day hint (morning in IST): lighter breakfast staples like idli, dosa, poha, or South Indian tiffin often fit well — only if eligible for your diet, allergens, and budget.',
    };
  }
  if (hour >= 11 && hour < 16) {
    return {
      slot: 'lunch',
      ist_hour: hour,
      label: 'Lunch',
      hint: 'Soft time-of-day hint (lunchtime in IST): balanced bowls, thalis, biryani, or quick wraps often fit well — only if eligible for your diet, allergens, and budget.',
    };
  }
  if (hour >= 16 && hour < 19) {
    return {
      slot: 'evening_snack',
      ist_hour: hour,
      label: 'Evening snack',
      hint: 'Soft time-of-day hint (evening in IST): lighter snacks, chaat, street food, or quick bites often fit well — only if eligible for your diet, allergens, and budget.',
    };
  }
  if (hour >= 19 && hour < 23) {
    return {
      slot: 'dinner',
      ist_hour: hour,
      label: 'Dinner',
      hint: 'Soft time-of-day hint (dinner time in IST): hearty curries, biryani, noodles, or comforting meals often fit well — only if eligible for your diet, allergens, and budget.',
    };
  }
  return {
    slot: 'late_night',
    ist_hour: hour,
    label: 'Late night',
    hint: 'Soft time-of-day hint (late night in IST): verify open hours carefully (only overnight kitchens accept orders) and keep suggestions quick & eligible.',
  };
}
