import type { UserPreference } from '@twiggy/contracts';

export interface ExtractedPreferenceCandidate {
  preference_key: string;
  preference_value: unknown;
  source: 'explicit' | 'inferred';
  confidence: number;
  reason: string;
}

const KNOWN_CUISINES = [
  'South Indian',
  'North Indian',
  'Chinese',
  'Biryani',
  'Street Food',
  'Healthy',
  'Seafood',
  'Desserts',
];

const TEMPORARY_MARKERS = /\b(today|right now|this time|abhi|aaj|tonight|for now|just once)\b/i;
const EXPLICIT_MARKERS = /\b(usually|always|prefer|typically|favourite|favorite|mostly|i like|i love|hamesha|pasand hai|dislike|hate|don'?t like|avoid)\b/i;

/**
 * Deterministic, zero-extra-LLM preference extractor.
 * Strictly separates explicit persistent preferences from temporary one-off requests.
 * NEVER extracts or overrides dietary/allergen safety restrictions (those live on profiles).
 */
export function extractExplicitPreferences(message: string): ExtractedPreferenceCandidate[] {
  const trimmed = message.trim();
  if (!trimmed) return [];

  const isTemporary = TEMPORARY_MARKERS.test(trimmed);
  const isExplicit = EXPLICIT_MARKERS.test(trimmed);

  // Do NOT persist temporary requests (e.g., "Today I want something very spicy")
  if (isTemporary && !/\b(usually|always|prefer|hamesha)\b/i.test(trimmed)) {
    return [];
  }
  if (!isExplicit) {
    return [];
  }

  const out: ExtractedPreferenceCandidate[] = [];

  // Preferred cuisine
  for (const cuisine of KNOWN_CUISINES) {
    const re = new RegExp(`\\b${cuisine.replace(/\s+/g, '\\s+')}\\b`, 'i');
    if (re.test(trimmed) && !/\b(dislike|hate|avoid|don'?t like)\b/i.test(trimmed)) {
      out.push({
        preference_key: 'preferred_cuisine',
        preference_value: cuisine,
        source: 'explicit',
        confidence: 0.95,
        reason: `Explicitly stated preference for ${cuisine}.`,
      });
      break;
    }
  }

  // Preferred spice level (explicit only)
  if (/\b(very spicy|extra spicy|bahut teekha|high spice)\b/i.test(trimmed)) {
    out.push({
      preference_key: 'preferred_spice_level',
      preference_value: 'high',
      source: 'explicit',
      confidence: 0.9,
      reason: 'Explicitly stated high spice preference.',
    });
  } else if (/\b(medium spicy|medium spice|moderate spice)\b/i.test(trimmed)) {
    out.push({
      preference_key: 'preferred_spice_level',
      preference_value: 'medium',
      source: 'explicit',
      confidence: 0.9,
      reason: 'Explicitly stated medium spice preference.',
    });
  } else if (/\b(mild|less spicy|not spicy|low spice|kam teekha)\b/i.test(trimmed)) {
    out.push({
      preference_key: 'preferred_spice_level',
      preference_value: 'mild',
      source: 'explicit',
      confidence: 0.9,
      reason: 'Explicitly stated mild spice preference.',
    });
  }

  // Preferred response style
  if (/\b(concise|short replies?|brief)\b/i.test(trimmed)) {
    out.push({
      preference_key: 'response_style',
      preference_value: 'concise',
      source: 'explicit',
      confidence: 0.9,
      reason: 'Explicitly requested concise responses.',
    });
  } else if (/\b(detailed|explain in detail)\b/i.test(trimmed)) {
    out.push({
      preference_key: 'response_style',
      preference_value: 'detailed',
      source: 'explicit',
      confidence: 0.9,
      reason: 'Explicitly requested detailed responses.',
    });
  }

  // Preferred language (only when explicitly stated as a preference, NOT from a single language switch)
  if (/\b(always|usually|prefer)\b.*\bhinglish\b/i.test(trimmed)) {
    out.push({
      preference_key: 'preferred_language',
      preference_value: 'hinglish',
      source: 'explicit',
      confidence: 0.98,
      reason: 'Explicitly requested Hinglish as default language.',
    });
  } else if (/\b(always|usually|prefer)\b.*\bhindi\b/i.test(trimmed)) {
    out.push({
      preference_key: 'preferred_language',
      preference_value: 'hi',
      source: 'explicit',
      confidence: 0.98,
      reason: 'Explicitly requested Hindi as default language.',
    });
  } else if (/\b(always|usually|prefer)\b.*\benglish\b/i.test(trimmed)) {
    out.push({
      preference_key: 'preferred_language',
      preference_value: 'en',
      source: 'explicit',
      confidence: 0.98,
      reason: 'Explicitly requested English as default language.',
    });
  }

  // Disliked ingredient (explicit non-safety preference)
  const dislikeMatch = /\b(?:dislike|hate|don'?t like)\s+([a-zA-Z ]{3,30})(?:[.,]|$|\band\b)/i.exec(trimmed);
  if (dislikeMatch && dislikeMatch[1]) {
    const val = dislikeMatch[1].trim().toLowerCase();
    if (val) {
      out.push({
        preference_key: 'disliked_ingredient',
        preference_value: val,
        source: 'explicit',
        confidence: 0.85,
        reason: `Explicitly stated dislike for ${val}.`,
      });
    }
  }

  return out;
}

/**
 * Formats ONLY relevant active preferences into a compact prompt section.
 * Explicitly reminds the model of strict priority:
 * Food safety & allergens > Profile constraints > Explicit current turn > Stored preferences > AI recs.
 */
export function formatCompactPreferenceContext(
  preferences: ReadonlyArray<UserPreference>,
  maxItems = 8
): string {
  const active = preferences
    .filter((p) => p.is_active)
    .slice(0, maxItems)
    .map((p) => `${p.preference_key}=${JSON.stringify(p.preference_value)} (${p.source})`);

  if (active.length === 0) return '';
  return `\nSAVED USER PREFERENCES (lower priority than allergens, profile diet, and current turn instructions): ${active.join('; ')}.`;
}
