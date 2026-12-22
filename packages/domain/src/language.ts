import type { SupportedLanguage } from '@twiggy/contracts';

const DEVANAGARI_REGEX = /[\u0900-\u097F]/;

const HINGLISH_MARKERS = [
  'mujhe',
  'chahiye',
  'karo',
  'dikhao',
  'batao',
  'andar',
  'bhai',
  'yaar',
  'accha',
  'acha',
  'achha',
  'kitna',
  'abhi',
  'mera',
  'meri',
  'mere',
  'bhej',
  'nahi',
  'nhi',
  'kya',
  'hai',
  'hain',
  'ek',
  'isko',
  'kar',
  'kar do',
  'dena',
  'mat',
  'hua',
  'haan',
  'kuch',
  'teekha',
  'kam',
  'bahut',
  'khana',
  'mangwa',
  'order karo',
  'status kya',
  'total kitna',
  'peanuts nahi',
  'ke andar',
  'mein',
  'par',
  'se',
];

/**
 * Deterministic, zero-cost language detector supporting English, Hindi (Devanagari),
 * and Hinglish (Romanized Hindi / mixed English-Hindi).
 */
export function detectLanguage(text: string): {
  language: SupportedLanguage;
  confidence: number;
  locale: 'en-IN' | 'hi-IN';
} {
  const trimmed = text.trim();
  if (!trimmed) {
    return { language: 'en', confidence: 0.5, locale: 'en-IN' };
  }

  if (DEVANAGARI_REGEX.test(trimmed)) {
    return { language: 'hi', confidence: 0.98, locale: 'hi-IN' };
  }

  const lower = trimmed.toLowerCase();
  const words = lower.split(/[^a-z]+/).filter(Boolean);
  let hits = 0;
  for (const marker of HINGLISH_MARKERS) {
    if (marker.includes(' ')) {
      if (lower.includes(marker)) hits += 2;
    } else if (words.includes(marker)) {
      hits += 1;
    }
  }

  if (hits >= 2 || (hits === 1 && words.length <= 5)) {
    return { language: 'hinglish', confidence: Math.min(0.95, 0.55 + hits * 0.12), locale: 'en-IN' };
  }

  return { language: 'en', confidence: 0.85, locale: 'en-IN' };
}

/**
 * Resolves effective response language:
 * 1. Explicit current message language (when strongly detected as hi/hinglish).
 * 2. Saved preferred_language preference.
 * 3. Default English ('en').
 */
export function resolveResponseLanguage(
  message: string,
  savedLanguage?: SupportedLanguage | null
): { language: SupportedLanguage; locale: 'en-IN' | 'hi-IN' } {
  const detected = detectLanguage(message);
  if (detected.language === 'hi' || detected.language === 'hinglish') {
    return { language: detected.language, locale: detected.locale };
  }
  if (savedLanguage && (savedLanguage === 'hi' || savedLanguage === 'hinglish' || savedLanguage === 'en')) {
    return { language: savedLanguage, locale: savedLanguage === 'hi' ? 'hi-IN' : 'en-IN' };
  }
  return { language: 'en', locale: 'en-IN' };
}

export function buildLanguageInstruction(language: SupportedLanguage): string {
  switch (language) {
    case 'hi':
      return 'Respond naturally in Hindi (Devanagari). Keep restaurant names, dish IDs (e.g. D0001), restaurant IDs (e.g. R001), numeric INR prices (₹), quantities, and status enum values (PLACED, PREPARING, etc.) exact and untranslated.';
    case 'hinglish':
      return 'Respond naturally in Hinglish (friendly Romanized Hindi mixed with English, e.g. "Your order abhi PREPARING stage mein hai"). Keep restaurant names, dish IDs (e.g. D0001), restaurant IDs (e.g. R001), numeric INR prices (₹), quantities, and status enum values exact and untranslated.';
    case 'en':
    default:
      return 'Respond naturally in clear English. Keep restaurant IDs, dish IDs, numeric INR prices (₹), quantities, and status enum values exact.';
  }
}
