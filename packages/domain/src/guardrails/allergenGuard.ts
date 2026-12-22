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
  // dairy (conservative screening alias: milk; intentionally NOT equating lactose intolerance)
  dairy: 'dairy',
  milk: 'dairy',
  'milk protein': 'dairy',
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

export function evaluateAllergenPolicy(
  userAllergensRaw: ReadonlyArray<string>,
  dish: { id: string; allergens: ReadonlyArray<string> | null | undefined },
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
      metadata: { matched_allergens: conflicts },
    });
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
