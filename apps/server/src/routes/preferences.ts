import type { FastifyInstance } from 'fastify';
import {
  PreferenceSettingsInputSchema,
  UpsertPreferenceInputSchema,
} from '@twiggy/contracts';
import type { CommerceRepository } from '@twiggy/domain';
import type { AuthService } from '../auth.js';

export function registerPreferenceRoutes(
  app: FastifyInstance,
  repo: CommerceRepository,
  authService: AuthService
): void {
  app.get('/api/preferences', async (req) => {
    const auth = await authService.verifyRequest(req);
    const items = await repo.listUserPreferences(auth.userId);
    return {
      personalization_enabled: auth.profile.personalization_enabled ?? true,
      preferences: items,
    };
  });

  app.put('/api/preferences', async (req) => {
    const auth = await authService.verifyRequest(req);
    const input = UpsertPreferenceInputSchema.parse(req.body);
    return repo.upsertUserPreference({
      userId: auth.userId,
      preferenceKey: input.preference_key,
      preferenceValue: input.preference_value,
      source: input.source,
      confidence: input.confidence,
    });
  });

  app.delete('/api/preferences/:key', async (req) => {
    const auth = await authService.verifyRequest(req);
    const { key } = req.params as { key: string };
    const deleted = await repo.deleteUserPreference(auth.userId, decodeURIComponent(key));
    return { deleted, preference_key: key };
  });

  app.patch('/api/preferences/settings', async (req) => {
    const auth = await authService.verifyRequest(req);
    const input = PreferenceSettingsInputSchema.parse(req.body);
    await repo.setPersonalizationEnabled(auth.userId, input.personalization_enabled);
    return { personalization_enabled: input.personalization_enabled };
  });
}
