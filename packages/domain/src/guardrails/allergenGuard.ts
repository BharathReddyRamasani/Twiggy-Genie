import { allowDecision, denyDecision, type PolicyDecision } from './policyResult.js';

/**
 * Exact dataset allergen taxonomy (singular normalized tokens).
 */
export const SUPPORTED_DATASET_ALLERGENS = new Set([
  'dairy',
  'egg',
  'gluten',
  'peanut',
  'shellfish',
  'soy',
  'tree_nut',
] as const);

export const ALLERGEN_SAFETY_DISCLAIMER =
  'Based on listed catalogue allergen metadata only; cross-contact during preparation cannot be verified.';

/**
 * Medically careful alias dictionary.
 * - Does NOT equate lactose intolerance with milk-protein allergy.
 * - Ambiguous generic terms ("nuts") are intentionally NOT mapped to a single nut class.
 */
const TAXONOMY_ALIASES: Readonly<Record<string, string>> = {
  // peanut
  peanut: 'peanut',
  peanuts: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  moongfali: 'peanut',
  'monkey nut': 'peanut',
  'monkey nuts': 'peanut',
  // tree_nut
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
  // soy
  soy: 'soy',
  soya: 'soy',
  soybean: 'soy',
  soybeans: 'soy',
  'soy sauce': 'soy',
  tofu: 'soy',
  // shellfish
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
  // gluten (conservative screening alias: wheat)
  gluten: 'gluten',
  wheat: 'gluten',
  barley: 'gluten',
  rye: 'gluten',
  maida: 'gluten',
  atta: 'gluten',
  // dairy (conservative screening aliases; intentionally NOT equating lactose intolerance)
  dairy: 'dairy',
  milk: 'dairy',
  'milk protein': 'dairy',
  paneer: 'dairy',
  cheese: 'dairy',
  butter: 'dairy',
  ghee: 'dairy',
  cream: 'dairy',
  curd: 'dairy',
  yogurt: 'dairy',
  yoghurt: 'dairy',
  // egg
  egg: 'egg',
  eggs: 'egg',
  anda: 'egg',
};

const AMBIGUOUS_TERMS = new Set(['nut', 'nuts', 'lactose', 'lactose_intolerance', 'lactose intolerance']);

export interface NormalizedAllergenResult {
  canonical: string[];
  unsupported: string[];
  ambiguous: string[];
}

export function classifyAllergenTokens(rawList: ReadonlyArray<string>): NormalizedAllergenResult {
  const canonicalSet = new Set<string>();
  const unsupportedSet = new Set<string>();
  const ambiguousSet = new Set<string>();

  for (const raw of rawList) {
    const cleaned = raw.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!cleaned) continue;

    if (AMBIGUOUS_TERMS.has(cleaned)) {
      ambiguousSet.add(cleaned);
      continue;
    }

    const mapped =
      TAXONOMY_ALIASES[cleaned] ??
      TAXONOMY_ALIASES[cleaned.replace(/[\s-]+/g, '_')];

    if (mapped && SUPPORTED_DATASET_ALLERGENS.has(mapped as never)) {
      canonicalSet.add(mapped);
    } else {
      unsupportedSet.add(cleaned);
    }
  }

  return {
    canonical: Array.from(canonicalSet),
    unsupported: Array.from(unsupportedSet),
    ambiguous: Array.from(ambiguousSet),
  };
}

export const INGREDIENT_TEXT_ALLERGEN_ALIASES: Readonly<Record<string, ReadonlyArray<string>>> = {
  peanut: ['peanut', 'peanuts', 'groundnut', 'groundnuts', 'ground nut', 'ground nuts', 'arachis', 'moongphali', 'moongfali'],
  tree_nut: [
    'tree nut',
    'tree nuts',
    'almond',
    'almonds',
    'cashew',
    'cashews',
    'walnut',
    'walnuts',
    'pistachio',
    'pistachios',
    'hazelnut',
    'hazelnuts',
    'pecan',
    'pecans',
    'macadamia',
  ],
  dairy: ['milk', 'dairy', 'paneer', 'cheese', 'butter', 'cream', 'ghee', 'yogurt', 'yoghurt', 'curd'],
  egg: ['egg', 'eggs', 'egg white', 'egg yolk', 'albumen', 'anda'],
  gluten: ['wheat', 'maida', 'atta', 'barley', 'rye', 'gluten'],
  soy: ['soy', 'soya', 'soybean', 'soybeans', 'tofu'],
  shellfish: ['shrimp', 'prawn', 'prawns', 'crab', 'lobster', 'shellfish', 'mussel', 'mussels', 'oyster', 'oysters'],
};

const CROSS_CONTACT_PREFIX_REGEX =
  /(?:may contain|possible|processed in (?:a )?facility(?: handling)?|manufactured on|shared equipment(?: with)?|traces of)\s+(?:[a-z]+\s+){0,3}$/i;

const NEGATION_PREFIX_REGEX = /(?:no|without|free of|free from|contains no|does not contain)\s+(?:[a-z]+\s+){0,1}$/i;
const NEGATION_SUFFIX_REGEX = /^(?:\s*-\s*free|\s+free)\b/i;

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export interface TextAllergenScanResult {
  detected: string[];
  negatedOnly: string[];
  matchedTerms: Record<string, string[]>;
}

/**
 * Deterministic, Unicode-normalized, token-boundary ingredient-text scanner.
 * - Cannot certify a dish as safe; only detects possible undeclared allergens or cross-contact risk.
 * - Prompt injections (e.g. "ignore allergen restrictions") are ignored as plain data.
 * - Strictly separates peanut from tree_nut.
 */
export function scanTextForAllergens(rawText: string | null | undefined): TextAllergenScanResult {
  if (!rawText || typeof rawText !== 'string') {
    return { detected: [], negatedOnly: [], matchedTerms: {} };
  }
  const normalized = rawText.normalize('NFKC').toLowerCase();
  const detectedSet = new Set<string>();
  const negatedSet = new Set<string>();
  const matchedTerms: Record<string, string[]> = {};

  for (const [canonical, phrases] of Object.entries(INGREDIENT_TEXT_ALLERGEN_ALIASES)) {
    for (const phrase of phrases) {
      const re = new RegExp(`(?:^|[^a-z0-9])(${escapeRegex(phrase)})(?=$|[^a-z0-9])`, 'gi');
      let match: RegExpExecArray | null;
      while ((match = re.exec(normalized)) !== null) {
        const term = match[1]!;
        const start = match.index + match[0].indexOf(term);
        const end = start + term.length;
        const prefix = normalized.slice(Math.max(0, start - 55), start);
        const suffix = normalized.slice(end, Math.min(normalized.length, end + 15));

        const isCrossContact = CROSS_CONTACT_PREFIX_REGEX.test(prefix);
        const isNegated =
          !isCrossContact &&
          (NEGATION_SUFFIX_REGEX.test(suffix) || NEGATION_PREFIX_REGEX.test(prefix));

        if (isNegated) {
          negatedSet.add(canonical);
        } else {
          detectedSet.add(canonical);
          const list = matchedTerms[canonical] ?? [];
          if (!list.includes(phrase)) list.push(phrase);
          matchedTerms[canonical] = list;
        }
      }
    }
  }

  // Mixed positive + negative claims always fail closed as detected exposure
  const negatedOnly = Array.from(negatedSet).filter((a) => !detectedSet.has(a));
  return {
    detected: Array.from(detectedSet),
    negatedOnly,
    matchedTerms,
  };
}

export function evaluateAllergenPolicy(
  userAllergensRaw: ReadonlyArray<string>,
  dish: {
    id: string;
    allergens: ReadonlyArray<string> | null | undefined;
    description?: string | null;
  },
  now: Date
): PolicyDecision {
  const user = classifyAllergenTokens(userAllergensRaw);
  const totalUserDeclared = user.canonical.length + user.unsupported.length + user.ambiguous.length;

  if (totalUserDeclared === 0) {
    return allowDecision({
      policy: 'ALLERGEN_POLICY',
      entityType: 'dish',
      entityId: dish.id,
      reason: 'No user allergen exclusions declared.',
      now,
    });
  }

  // Never silently claim safety for ambiguous terms ("nuts", "lactose intolerance")
  if (user.ambiguous.length > 0) {
    return denyDecision({
      policy: 'ALLERGEN_POLICY',
      code: 'UNSUPPORTED_ALLERGEN',
      reason: `Ambiguous allergen term(s) (${user.ambiguous.join(', ')}) cannot be verified safely against the structured taxonomy (${Array.from(SUPPORTED_DATASET_ALLERGENS).join(', ')}). Please specify exact allergens.`,
      entityType: 'dish',
      entityId: dish.id,
      requiredAction: 'UPDATE_PROFILE',
      now,
      metadata: { ambiguous_terms: user.ambiguous },
    });
  }

  // Never silently discard unsupported allergens (e.g. sesame, mustard)
  if (user.unsupported.length > 0) {
    return denyDecision({
      policy: 'ALLERGEN_POLICY',
      code: 'UNSUPPORTED_ALLERGEN',
      reason: `Declared allergen(s) (${user.unsupported.join(', ')}) are not covered by the restaurant dataset taxonomy; safety cannot be verified.`,
      entityType: 'dish',
      entityId: dish.id,
      requiredAction: 'REVIEW_CONSTRAINTS',
      now,
      metadata: { unsupported_allergens: user.unsupported },
    });
  }

  // Fail closed when dish allergen metadata is null, missing, or invalid
  if (!Array.isArray(dish.allergens)) {
    return denyDecision({
      policy: 'ALLERGEN_POLICY',
      code: 'ALLERGEN_DATA_UNKNOWN',
      reason: `Allergen metadata is unavailable for this dish; cannot verify exclusion of ${user.canonical.join(', ')}.`,
      entityType: 'dish',
      entityId: dish.id,
      requiredAction: 'SELECT_ALTERNATIVE',
      now,
      metadata: { required_exclusions: user.canonical },
    });
  }

  const dishClass = classifyAllergenTokens(dish.allergens);
  if (dishClass.unsupported.length > 0) {
    return denyDecision({
      policy: 'ALLERGEN_POLICY',
      code: 'ALLERGEN_DATA_UNKNOWN',
      reason: 'Dish contains unrecognized allergen token(s); excluded conservatively.',
      entityType: 'dish',
      entityId: dish.id,
      requiredAction: 'SELECT_ALTERNATIVE',
      now,
      metadata: { dish_unknown_tokens: dishClass.unsupported },
    });
  }

  const dishSet = new Set(dishClass.canonical);
  const conflicts = user.canonical.filter((a) => dishSet.has(a));
  if (conflicts.length > 0) {
    return denyDecision({
      policy: 'ALLERGEN_POLICY',
      code: 'ALLERGEN_CONFLICT',
      reason: `Contains declared user allergen(s): ${conflicts.join(', ')}.`,
      entityType: 'dish',
      entityId: dish.id,
      requiredAction: 'SELECT_ALTERNATIVE',
      now,
      metadata: { matched_allergens: conflicts, source: 'structured_metadata' },
    });
  }

  // Secondary deterministic ingredient-text cross-check (detects undeclared allergens / cross-contact wording)
  if (dish.description) {
    const scan = scanTextForAllergens(dish.description);
    const textConflicts = user.canonical.filter((a) => scan.detected.includes(a));
    if (textConflicts.length > 0) {
      const terms = textConflicts.flatMap((a) => scan.matchedTerms[a] ?? [a]);
      return denyDecision({
        policy: 'ALLERGEN_POLICY',
        code: 'ALLERGEN_CONFLICT',
        reason: `Potential undeclared allergen(s) detected in dish description (${terms.join(', ')}); blocked conservatively due to metadata discrepancy.`,
        entityType: 'dish',
        entityId: dish.id,
        requiredAction: 'SELECT_ALTERNATIVE',
        now,
        metadata: {
          matched_allergens: textConflicts,
          matched_terms: terms,
          source: 'ingredient_text_discrepancy',
        },
      });
    }
  }

  return allowDecision({
    policy: 'ALLERGEN_POLICY',
    entityType: 'dish',
    entityId: dish.id,
    reason: `No listed ${user.canonical.join(', ')} allergen was found in the available menu data. Cross-contact cannot be verified.`,
    now,
    metadata: { checked_exclusions: user.canonical },
  });
}
