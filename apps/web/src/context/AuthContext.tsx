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
  addDishToCart: (dishId: string, quantity?: number, replaceCart?: boolean) => Promise<CartView | null>;
  conflictState: {
    dishId: string;
    quantity: number;
    currentName: string;
    requestedName: string;
  } | null;
  clearConflict: () => void;
  dietConflictState: {
    dishId: string;
    quantity: number;
    dishName: string;
    reason: string;
  } | null;
  requestMixedCart: (dishId: string, dishName: string, reason: string, quantity?: number) => void;
  clearDietConflict: () => void;
  allowMixedCartAndAdd: () => Promise<void>;
  cartNotice: string | null;
  clearCartNotice: () => void;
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
  const [dietConflictState, setDietConflictState] = useState<AuthContextValue['dietConflictState']>(null);
  const [cartNotice, setCartNotice] = useState<string | null>(null);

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

      // Prefer a fresh Supabase session token (auto-refreshes expired JWTs) before falling back to localStorage
      let candidateToken: string | null = localStorage.getItem(TOKEN_STORAGE_KEY);
      if (supabaseClient) {
        try {
          const { data } = await supabaseClient.auth.getSession();
          if (data.session?.access_token) {
            candidateToken = data.session.access_token;
            localStorage.setItem(TOKEN_STORAGE_KEY, candidateToken);
          }
        } catch {
          // ignore and try stored token
        }
      }

      if (candidateToken) {
        try {
          const p = await api.getProfile(candidateToken);
          const c = await api.getCart(candidateToken);
          if (active) {
            setToken(candidateToken);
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

    // Keep token synced whenever Supabase automatically refreshes the session JWT (prevents 401 after 1h / hard refresh)
    const { data: authSub } = supabaseClient
      ? supabaseClient.auth.onAuthStateChange((event, session) => {
          if (!active) return;
          if (event === 'TOKEN_REFRESHED' && session?.access_token) {
            localStorage.setItem(TOKEN_STORAGE_KEY, session.access_token);
            setToken(session.access_token);
          } else if (event === 'SIGNED_OUT') {
            localStorage.removeItem(TOKEN_STORAGE_KEY);
            setToken(null);
            setProfile(null);
            setCart(null);
          }
        })
      : { data: { subscription: null } };

    return () => {
      active = false;
      authSub?.subscription?.unsubscribe();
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
    setPreview(null);
    await refreshCart().catch(() => {});
    return updated;
  };

  const logout = useCallback(async () => {
    if (supabaseClient) await supabaseClient.auth.signOut().catch(() => {});
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    setToken(null);
    setProfile(null);
    setCart(null);
    setPreview(null);
    setConflictState(null);
    setDietConflictState(null);
    setCartNotice(null);
  }, []);

  const addDishToCart = async (
    dishId: string,
    quantity = 1,
    replaceCart = false
  ): Promise<CartView | null> => {
    if (!token) {
      setCartNotice('Please sign in to add items to your cart.');
      return null;
    }
    setCartNotice(null);
    try {
      const updated = await api.addToCart(token, { dish_id: dishId, quantity, replace_cart: replaceCart });
      setCart(updated);
      setPreview(null);
      setConflictState(null);
      setDietConflictState(null);
      return updated;
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 401 || err.code === 'INVALID_TOKEN' || err.code === 'UNAUTHORIZED') {
          await logout();
          return null;
        }
        if (
          err.code === 'CART_RESTAURANT_CONFLICT' ||
          err.details?.conflict_type === 'CART_RESTAURANT_CONFLICT'
        ) {
          setConflictState({
            dishId,
            quantity,
            currentName: String(err.details?.current_restaurant_name ?? 'another restaurant'),
            requestedName: String(err.details?.requested_restaurant_name ?? 'this restaurant'),
          });
          // Handled cleanly via the "Replace cart items?" confirmation modal — no uncaught rejection
          return null;
        }
        if (
          err.code === 'DIETARY_RESTRICTION_VIOLATION' &&
          (profile?.diet_enforcement_mode ?? 'strict') === 'strict'
        ) {
          setDietConflictState({
            dishId,
            quantity,
            dishName: dishId,
            reason: err.message,
          });
          // Handled cleanly via explicit family/mixed-cart confirmation modal
          return null;
        }
        setCartNotice(err.message);
        return null;
      }
      setCartNotice(err instanceof Error ? err.message : 'Could not add item to cart.');
      return null;
    }
  };

  const requestMixedCart = (dishId: string, dishName: string, reason: string, quantity = 1) => {
    setDietConflictState({ dishId, quantity, dishName, reason });
  };

  const allowMixedCartAndAdd = async () => {
    if (!dietConflictState || !token) return;
    const pending = dietConflictState;
    try {
      const updatedProfile = await api.updateProfile(token, { diet_enforcement_mode: 'preference' });
      setProfile(updatedProfile);
      setDietConflictState(null);
      await addDishToCart(pending.dishId, pending.quantity, false);
    } catch (err) {
      setDietConflictState(null);
      setCartNotice(err instanceof Error ? err.message : 'Failed to update dietary enforcement mode.');
    }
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
        dietConflictState,
        requestMixedCart,
        clearDietConflict: () => setDietConflictState(null),
        allowMixedCartAndAdd,
        cartNotice,
        clearCartNotice: () => setCartNotice(null),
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
