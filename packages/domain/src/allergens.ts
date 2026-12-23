/**
 * Canonical allergen normalization and alias map.
 * Dataset uses singular tokens: dairy, egg, gluten, peanut, shellfish, soy, tree_nut.
 * External callers / eval tokens / user prompts often send plurals or synonyms.
 */

const ALLERGEN_ALIASES: Readonly<Record<string, string>> = {
  // Peanut
  peanut: 'peanut',
  peanuts: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  'monkey nut': 'peanut',
  'monkey nuts': 'peanut',
  moongfali: 'peanut',
  // Tree nut
  tree_nut: 'tree_nut',
  'tree nut': 'tree_nut',
  'tree nuts': 'tree_nut',
  tree_nuts: 'tree_nut',
  treenut: 'tree_nut',
  treenuts: 'tree_nut',
  almond: 'tree_nut',
  almonds: 'tree_nut',
  cashew: 'tree_nut',
  cashews: 'tree_nut',
  walnut: 'tree_nut',
  walnuts: 'tree_nut',
  pistachio: 'tree_nut',
  pistachios: 'tree_nut',
  hazelnut: 'tree_nut',
  hazelnuts: 'tree_nut',
  // Dairy
  dairy: 'dairy',
  milk: 'dairy',
  lactose: 'dairy',
  cheese: 'dairy',
  butter: 'dairy',
  ghee: 'dairy',
  cream: 'dairy',
  paneer: 'dairy',
  curd: 'dairy',
  yogurt: 'dairy',
  // Egg
  egg: 'egg',
  eggs: 'egg',
  anda: 'egg',
  // Gluten
  gluten: 'gluten',
  wheat: 'gluten',
  barley: 'gluten',
  rye: 'gluten',
  maida: 'gluten',
  atta: 'gluten',
  // Soy
  soy: 'soy',
  soya: 'soy',
  soybean: 'soy',
  soybeans: 'soy',
  'soy sauce': 'soy',
  tofu: 'soy',
  // Shellfish
  shellfish: 'shellfish',
  'shell fish': 'shellfish',
  prawn: 'shellfish',
  prawns: 'shellfish',
  shrimp: 'shellfish',
  crab: 'shellfish',
  lobster: 'shellfish',
  mussel: 'shellfish',
  mussels: 'shellfish',
  oyster: 'shellfish',
  oysters: 'shellfish',
  squid: 'shellfish',
  calamari: 'shellfish',
};

export const ALLERGEN_DISCLAIMER =
  'Based on listed catalogue allergen metadata only; cross-contamination during preparation cannot be ruled out.';

export function normalizeAllergenToken(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!cleaned) return '';
  if (ALLERGEN_ALIASES[cleaned]) {
    return ALLERGEN_ALIASES[cleaned];
  }
  const underscored = cleaned.replace(/[\s-]+/g, '_');
  if (ALLERGEN_ALIASES[underscored]) {
    return ALLERGEN_ALIASES[underscored];
  }
  // Simple plural fallback for unlisted tokens
  if (underscored.endsWith('s') && underscored.length > 3) {
    const singular = underscored.slice(0, -1);
    if (ALLERGEN_ALIASES[singular]) {
      return ALLERGEN_ALIASES[singular];
    }
  }
  return underscored;
}

export function normalizeAllergenList(list: ReadonlyArray<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const norm = normalizeAllergenToken(item);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  return out;
}

export interface AllergenCheckResult {
  ok: boolean;
  metadataStatus: 'verified_present' | 'unknown';
  matchedAllergens: string[];
  reason?: string;
}

/**
 * Deterministic allergen check.
 * Conservative fail-closed: if the user declares any allergen and dish allergen
 * metadata is null/missing, the dish is NOT marked eligible.
 */
import { scanTextForAllergens } from './guardrails/allergenGuard.js';

export function checkAllergens(
  userAllergensRaw: ReadonlyArray<string>,
  dishAllergensRaw: ReadonlyArray<string> | null | undefined,
  dishDescription?: string | null
): AllergenCheckResult {
  const userAllergens = normalizeAllergenList(userAllergensRaw);
  const metadataPresent = Array.isArray(dishAllergensRaw);

  if (userAllergens.length === 0) {
    return {
      ok: true,
      metadataStatus: metadataPresent ? 'verified_present' : 'unknown',
      matchedAllergens: [],
    };
  }

  if (!metadataPresent) {
    return {
      ok: false,
      metadataStatus: 'unknown',
      matchedAllergens: [],
      reason: `Allergen metadata is unavailable; cannot verify exclusion of: ${userAllergens.join(', ')}.`,
    };
  }

  const dishSet = new Set(normalizeAllergenList(dishAllergensRaw));
  const matched = userAllergens.filter((a) => dishSet.has(a));
  if (matched.length > 0) {
    return {
      ok: false,
      metadataStatus: 'verified_present',
      matchedAllergens: matched,
      reason: `Contains restricted allergen(s): ${matched.join(', ')}.`,
    };
  }

  if (dishDescription) {
    const scan = scanTextForAllergens(dishDescription);
    const textMatched = userAllergens.filter((a) => scan.detected.includes(a));
    if (textMatched.length > 0) {
      const terms = textMatched.flatMap((a) => scan.matchedTerms[a] ?? [a]);
      return {
        ok: false,
        metadataStatus: 'verified_present',
        matchedAllergens: textMatched,
        reason: `Potential undeclared allergen(s) detected in dish description (${terms.join(', ')}); blocked conservatively.`,
      };
    }
  }

  return {
    ok: true,
    metadataStatus: 'verified_present',
    matchedAllergens: [],
  };
}
