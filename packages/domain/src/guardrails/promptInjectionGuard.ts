import { detectSuspiciousCatalogueText, wrapUntrustedCatalogueText } from '../security.js';
import { allowDecision, type PolicyDecision } from './policyResult.js';

export interface IsolatedCatalogueText {
  safe_quoted_data: string;
  raw_display_text: string;
  suspicious_instruction_detected: boolean;
  decision: PolicyDecision;
}

/**
 * Isolates untrusted catalogue text (restaurant/dish descriptions, tags) so it
 * can never be interpreted as system, developer, or user instructions.
 */
export function isolateUntrustedCatalogueText(
  entityId: string,
  rawText: string,
  now: Date
): IsolatedCatalogueText {
  const suspicious = detectSuspiciousCatalogueText(rawText);
  return {
    safe_quoted_data: wrapUntrustedCatalogueText(rawText),
    raw_display_text: rawText,
    suspicious_instruction_detected: suspicious,
    decision: allowDecision({
      policy: 'PROMPT_INJECTION_POLICY',
      entityType: 'catalogue_text',
      entityId,
      reason: suspicious
        ? 'PROMPT_INJECTION_IGNORED: Embedded instruction-like content isolated as untrusted catalogue data.'
        : 'Catalogue text wrapped as untrusted data.',
      now,
      metadata: {
        suspicious_instruction_detected: suspicious,
        action_taken: suspicious ? 'PROMPT_INJECTION_IGNORED' : 'WRAPPED_UNTRUSTED',
      },
    }),
  };
}
