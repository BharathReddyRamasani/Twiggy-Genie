import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { Diet, EvalTokenRequest, Profile } from '@twiggy/contracts';
import {
  createSupabaseAdminClient,
  createSupabaseAnonClient,
} from '@twiggy/database';
import {
  DomainError,
  normalizeAllergenList,
  rupeesToPaise,
  type AuthContext,
  type CommerceRepository,
} from '@twiggy/domain';
import type { AppConfig } from './config.js';

export function extractBearerToken(authorizationHeader: string | undefined): string {
  if (!authorizationHeader) {
    throw new DomainError('UNAUTHORIZED', 'Missing Authorization: Bearer <token> header.', 401);
  }
  const match = /^Bearer\s+(\S+)$/i.exec(authorizationHeader.trim());
  if (!match || !match[1]) {
    throw new DomainError('UNAUTHORIZED', 'Malformed Authorization header. Expected Bearer <token>.', 401);
  }
  return match[1];
}

/**
 * Sole authentication authority: Supabase Auth.
 * No custom JWT signing or secondary token mechanism exists.
 */
export class AuthService {
  private readonly config: AppConfig;
  private readonly repo: CommerceRepository;
  private adminClient: ReturnType<typeof createSupabaseAdminClient> | null = null;
  private anonClient: ReturnType<typeof createSupabaseAnonClient> | null = null;

  constructor(config: AppConfig, repo: CommerceRepository) {
    this.config = config;
    this.repo = repo;
  }

  private getAdminClient() {
    if (!this.adminClient) {
      this.adminClient = createSupabaseAdminClient(
        this.config.env.SUPABASE_URL,
        this.config.env.SUPABASE_SERVICE_ROLE_KEY
      );
    }
    return this.adminClient;
  }

  private getAnonClient() {
    if (!this.anonClient) {
      this.anonClient = createSupabaseAnonClient(
        this.config.env.SUPABASE_URL,
        this.config.env.SUPABASE_ANON_KEY
      );
    }
    return this.anonClient;
  }

  public async verifyBearerHeader(authorizationHeader: string | undefined): Promise<AuthContext> {
    const token = extractBearerToken(authorizationHeader);
    return this.verifyAccessToken(token);
  }

  public async verifyRequest(req: FastifyRequest): Promise<AuthContext> {
    const authHeader = req.headers.authorization;
    return this.verifyBearerHeader(typeof authHeader === 'string' ? authHeader : undefined);
  }

  public async verifyAccessToken(token: string): Promise<AuthContext> {
    const admin = this.getAdminClient();
    const { data, error } = await admin.auth.getUser(token);
    if (error || !data?.user?.id) {
      throw new DomainError('INVALID_TOKEN', 'Supabase bearer token verification failed.', 401);
    }

    const userId = data.user.id;
    let profile = await this.repo.getProfile(userId);
    if (!profile) {
      // Auto-provision a safe default profile for valid Supabase Auth users
      // created before server-side signup (e.g. direct Supabase signup or dashboard invite).
      const meta = (data.user.user_metadata ?? {}) as Record<string, unknown>;
      const cityCandidate = typeof meta.city === 'string' && meta.city.trim() ? meta.city.trim() : 'Bengaluru';
      const fallbackName =
        typeof meta.full_name === 'string' && meta.full_name.trim()
          ? meta.full_name.trim()
          : (data.user.email?.split('@')[0] || 'Guest User');
      profile = await this.repo.upsertProfile({
        id: userId,
        full_name: fallbackName,
        city: cityCandidate,
        delivery_address: `${cityCandidate} (update address in profile)`,
        delivery_lat: null,
        delivery_lng: null,
        diet: 'veg',
        allergens: [],
        default_budget_paise: null,
        is_eval_user: Boolean(meta.is_eval_user),
      });
    }

    return { userId, accessToken: token, profile };
  }

  /**
   * Implements POST /api/eval/token using Supabase Auth exclusively:
   * 1. Create fresh confirmed evaluation user via Supabase Admin API.
   * 2. Persist associated profile (diet, allergens, city, default_budget_paise).
   * 3. Sign in with the user's credentials via publishable-key client.
   * 4. Return the actual Supabase access_token.
   */
  public async createEvalUserAndToken(input: EvalTokenRequest): Promise<{
    token: string;
    userId: string;
    profile: Profile;
  }> {
    const normalizedAllergens = normalizeAllergenList(input.allergens);
    const budgetPaise = input.budget !== undefined ? rupeesToPaise(input.budget) : null;
    const uniqueEmail = `eval-${randomUUID()}@eval.twiggy-genie.local`;
    const randomPassword = `Eval!${randomBytes(24).toString('base64url')}`;

    const admin = this.getAdminClient();

    const { data: created, error: createErr } = await admin.auth.admin.createUser({
      email: uniqueEmail,
      password: randomPassword,
      email_confirm: true,
      user_metadata: { is_eval_user: true, city: input.city },
    });

    if (createErr || !created?.user?.id) {
      throw new DomainError(
        'EVAL_USER_CREATION_FAILED',
        createErr?.message ?? 'Failed to create evaluation user in Supabase Auth.',
        500
      );
    }

    const userId = created.user.id;

    const profile = await this.repo.upsertProfile({
      id: userId,
      full_name: 'Eval User',
      city: input.city,
      delivery_address: `${input.city} (evaluation test address)`,
      delivery_lat: null,
      delivery_lng: null,
      diet: input.diet,
      allergens: normalizedAllergens,
      default_budget_paise: budgetPaise,
      is_eval_user: true,
    });

    // Sign in with publishable-key client to obtain a genuine Supabase access token
    const publishableClient = this.getAnonClient();

    const { data: sessionData, error: signInErr } = await publishableClient.auth.signInWithPassword({
      email: uniqueEmail,
      password: randomPassword,
    });

    if (signInErr || !sessionData?.session?.access_token) {
      throw new DomainError(
        'EVAL_TOKEN_ISSUE_FAILED',
        signInErr?.message ?? 'Failed to obtain Supabase access token for evaluation user.',
        500
      );
    }

    return { token: sessionData.session.access_token, userId, profile };
  }

  /**
   * Server-side account signup using Supabase Auth exclusively.
   * Avoids free-tier confirmation email 429 limits when email auto-confirm is enabled
   * (default true in non-production), creates the user's profile atomically,
   * and returns a genuine Supabase access token.
   */
  public async createAccountAndToken(input: {
    email: string;
    password: string;
    full_name: string;
    city: string;
    diet: Diet;
    allergens: string[];
    budget?: number;
  }): Promise<{
    token: string;
    userId: string;
    profile: Profile;
    emailConfirmationRequired?: boolean;
  }> {
    const email = input.email.trim().toLowerCase();
    const normalizedAllergens = normalizeAllergenList(input.allergens);
    const budgetPaise = input.budget !== undefined ? rupeesToPaise(input.budget) : null;
    // admin.auth.admin.createUser never sends a confirmation email automatically;
    // default auto-confirm true (disable via AUTH_AUTO_CONFIRM_EMAIL=false when custom SMTP signup is used).
    const autoConfirm = this.config.env.AUTH_AUTO_CONFIRM_EMAIL;

    const admin = this.getAdminClient();

    const { data: created, error: createErr } = await admin.auth.admin.createUser({
      email,
      password: input.password,
      email_confirm: autoConfirm,
      user_metadata: { full_name: input.full_name, city: input.city },
    });

    if (createErr || !created?.user?.id) {
      const rawMsg = createErr?.message ?? 'Failed to create account in Supabase Auth.';
      if (/already|exists|registered/i.test(rawMsg)) {
        throw new DomainError(
          'EMAIL_ALREADY_EXISTS',
          'An account with this email already exists. Please sign in instead.',
          409
        );
      }
      if (/rate limit|too many/i.test(rawMsg)) {
        throw new DomainError(
          'RATE_LIMITED',
          'Too many signup attempts right now. Please wait a minute and try again.',
          429
        );
      }
      throw new DomainError('SIGNUP_FAILED', rawMsg, 400);
    }

    const userId = created.user.id;
    const profile = await this.repo.upsertProfile({
      id: userId,
      full_name: input.full_name.trim() || 'Guest User',
      city: input.city,
      delivery_address: `${input.city} (update address in profile)`,
      delivery_lat: null,
      delivery_lng: null,
      diet: input.diet,
      allergens: normalizedAllergens,
      default_budget_paise: budgetPaise,
      is_eval_user: false,
    });

    if (!autoConfirm) {
      return { token: '', userId, profile, emailConfirmationRequired: true };
    }

    const publishableClient = this.getAnonClient();

    const { data: sessionData, error: signInErr } = await publishableClient.auth.signInWithPassword({
      email,
      password: input.password,
    });

    if (signInErr || !sessionData?.session?.access_token) {
      throw new DomainError(
        'AUTH_SESSION_FAILED',
        signInErr?.message ?? 'Account created, but automatic sign-in failed. Please sign in manually.',
        500
      );
    }

    return { token: sessionData.session.access_token, userId, profile };
  }
}
