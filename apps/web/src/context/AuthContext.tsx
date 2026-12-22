import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { CartView, Diet, OrderPreviewResult, Profile, UpdateProfileInput } from '@twiggy/contracts';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { api, ApiError } from '../lib/api';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
const isRealSupabase =
  Boolean(SUPABASE_URL && SUPABASE_ANON_KEY && !SUPABASE_URL.includes('your-project-ref'));

export const supabaseClient: SupabaseClient | null = isRealSupabase
  ? createClient(SUPABASE_URL!, SUPABASE_ANON_KEY!)
  : null;

const TOKEN_STORAGE_KEY = 'twiggy_genie_token';

interface AuthContextValue {
  token: string | null;
  profile: Profile | null;
  cart: CartView | null;
  preview: OrderPreviewResult | null;
  loading: boolean;
  llmConfigured: boolean;
  authMode: string;
  setPreview: (p: OrderPreviewResult | null) => void;
  refreshCart: () => Promise<CartView | null>;
  refreshProfile: () => Promise<Profile | null>;
  updateProfile: (input: UpdateProfileInput) => Promise<Profile>;
  addDishToCart: (dishId: string, quantity?: number, replaceCart?: boolean) => Promise<CartView>;
  conflictState: {
    dishId: string;
    quantity: number;
    currentName: string;
    requestedName: string;
  } | null;
  clearConflict: () => void;
  loginWithSupabase: (email: string, password: string) => Promise<void>;
  signupWithSupabase: (email: string, password: string, prefs: { full_name: string; city: string; diet: Diet; allergens: string[]; budget?: number }) => Promise<void>;
  startQuickSession: (prefs: { full_name: string; city: string; diet: Diet; allergens: string[]; budget?: number }) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem(TOKEN_STORAGE_KEY));
  const [profile, setProfile] = useState<Profile | null>(null);
  const [cart, setCart] = useState<CartView | null>(null);
  const [preview, setPreview] = useState<OrderPreviewResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [llmConfigured, setLlmConfigured] = useState(false);
  const [authMode, setAuthMode] = useState('unknown');
  const [conflictState, setConflictState] = useState<AuthContextValue['conflictState']>(null);

  const refreshProfile = useCallback(async (tok?: string | null) => {
    const activeToken = tok ?? token;
    if (!activeToken) return null;
    const p = await api.getProfile(activeToken);
    setProfile(p);
    return p;
  }, [token]);

  const refreshCart = useCallback(async (tok?: string | null) => {
    const activeToken = tok ?? token;
    if (!activeToken) return null;
    const c = await api.getCart(activeToken);
    setCart(c);
    return c;
  }, [token]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const h = await api.health();
        if (active) {
          setLlmConfigured(h.llm_configured);
          setAuthMode(h.auth_mode);
        }
      } catch {
        // server unreachable
      }

      const stored = localStorage.getItem(TOKEN_STORAGE_KEY);
      if (stored) {
        try {
          const p = await api.getProfile(stored);
          const c = await api.getCart(stored);
          if (active) {
            setToken(stored);
            setProfile(p);
            setCart(c);
          }
        } catch {
          localStorage.removeItem(TOKEN_STORAGE_KEY);
          if (active) {
            setToken(null);
            setProfile(null);
            setCart(null);
          }
        }
      }
      if (active) setLoading(false);
    })();
    return () => {
      active = false;
    };
  }, []);

  const persistToken = useCallback(async (newToken: string) => {
    localStorage.setItem(TOKEN_STORAGE_KEY, newToken);
    setToken(newToken);
    const p = await api.getProfile(newToken);
    const c = await api.getCart(newToken);
    setProfile(p);
    setCart(c);
  }, []);

  const loginWithSupabase = async (email: string, password: string) => {
    if (!supabaseClient) {
      throw new Error('Supabase Auth is not configured in frontend env. Use the quick demo/eval sign-in below or set VITE_SUPABASE_URL & VITE_SUPABASE_ANON_KEY.');
    }
    const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password });
    if (error || !data.session?.access_token) {
      const msg = error?.message ?? 'Sign in failed.';
      if (/rate limit|429|too many/i.test(msg)) {
        throw new Error('Too many sign-in attempts right now. Please wait a minute and try again.');
      }
      if (/invalid login credentials/i.test(msg)) {
        throw new Error('Incorrect email or password. If you are new, switch to "Need an account?" to sign up.');
      }
      throw new Error(msg);
    }
    await persistToken(data.session.access_token);
  };

  const signupWithSupabase = async (
    email: string,
    password: string,
    prefs: { full_name: string; city: string; diet: Diet; allergens: string[]; budget?: number }
  ) => {
    const res = await api.signup({
      email: email.trim(),
      password,
      full_name: prefs.full_name.trim() || 'Guest User',
      city: prefs.city,
      diet: prefs.diet,
      allergens: prefs.allergens,
      budget: prefs.budget,
    });
    if (res.email_confirmation_required || !res.token) {
      throw new Error(
        res.message ?? 'Account created! Please check your email inbox to confirm your address before signing in.'
      );
    }
    await persistToken(res.token);
  };

  const startQuickSession = async (prefs: {
    full_name: string;
    city: string;
    diet: Diet;
    allergens: string[];
    budget?: number;
  }) => {
    const { token: newToken } = await api.createEvalSession({
      diet: prefs.diet,
      allergens: prefs.allergens,
      city: prefs.city,
      budget: prefs.budget,
    });
    if (prefs.full_name.trim()) {
      await api.updateProfile(newToken, { full_name: prefs.full_name.trim() });
    }
    await persistToken(newToken);
  };

  const updateProfile = async (input: UpdateProfileInput) => {
    if (!token) throw new Error('Not authenticated.');
    const updated = await api.updateProfile(token, input);
    setProfile(updated);
    return updated;
  };

  const addDishToCart = async (dishId: string, quantity = 1, replaceCart = false) => {
    if (!token) throw new Error('Not authenticated.');
    try {
      const updated = await api.addToCart(token, { dish_id: dishId, quantity, replace_cart: replaceCart });
      setCart(updated);
      setPreview(null);
      setConflictState(null);
      return updated;
    } catch (err) {
      if (
        err instanceof ApiError &&
        (err.code === 'CART_RESTAURANT_CONFLICT' ||
          err.details?.conflict_type === 'CART_RESTAURANT_CONFLICT')
      ) {
        setConflictState({
          dishId,
          quantity,
          currentName: String(err.details?.current_restaurant_name ?? 'another restaurant'),
          requestedName: String(err.details?.requested_restaurant_name ?? 'this restaurant'),
        });
      }
      throw err;
    }
  };

  const logout = async () => {
    if (supabaseClient) await supabaseClient.auth.signOut().catch(() => {});
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    setToken(null);
    setProfile(null);
    setCart(null);
    setPreview(null);
  };

  return (
    <AuthContext.Provider
      value={{
        token,
        profile,
        cart,
        preview,
        loading,
        llmConfigured,
        authMode,
        setPreview,
        refreshCart: () => refreshCart(),
        refreshProfile: () => refreshProfile(),
        updateProfile,
        addDishToCart,
        conflictState,
        clearConflict: () => setConflictState(null),
        loginWithSupabase,
        signupWithSupabase,
        startQuickSession,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
