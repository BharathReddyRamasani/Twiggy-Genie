import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CITIES, SUPPORTED_DIETS, type Diet } from '@twiggy/contracts';
import { useAuth } from '../context/AuthContext';

const ALLERGEN_OPTIONS = ['peanut', 'tree_nut', 'dairy', 'egg', 'gluten', 'soy', 'shellfish'];

export function AuthPage({ mode }: { mode: 'login' | 'signup' }) {
  const { loginWithSupabase, signupWithSupabase, startQuickSession, authMode } = useAuth();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [city, setCity] = useState<string>('Bengaluru');
  const [diet, setDiet] = useState<Diet>('veg');
  const [allergens, setAllergens] = useState<string[]>(['peanut']);
  const [budget, setBudget] = useState<string>('500');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleAllergen = (item: string) => {
    setAllergens((prev) => (prev.includes(item) ? prev.filter((a) => a !== item) : [...prev, item]));
  };

  const handleSupabaseSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'login') {
        await loginWithSupabase(email, password);
        navigate('/');
      } else {
        const parsedBudget = budget.trim() ? Number(budget) : undefined;
        await signupWithSupabase(email, password, {
          full_name: fullName || 'Guest User',
          city,
          diet,
          allergens,
          budget: parsedBudget && Number.isFinite(parsedBudget) && parsedBudget > 0 ? parsedBudget : undefined,
        });
        navigate('/');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleQuickStart = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const parsedBudget = budget.trim() ? Number(budget) : undefined;
      await startQuickSession({
        full_name: fullName || 'Aarav Sharma',
        city,
        diet,
        allergens,
        budget: parsedBudget && Number.isFinite(parsedBudget) && parsedBudget > 0 ? parsedBudget : undefined,
      });
      navigate('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start session.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-warm-ivory flex items-center justify-center p-4 lg:p-8">
      <div className="w-full max-w-4xl grid lg:grid-cols-2 bg-surface-container border border-soft-neutral-border rounded-[16px] overflow-hidden">
        {/* Brand Panel */}
        <div className="bg-surface-container-low border-b lg:border-b-0 lg:border-r border-soft-neutral-border p-8 flex flex-col justify-between gap-6">
          <div className="flex flex-col gap-5">
            <div className="flex items-center gap-2.5">
              <div className="w-10 h-10 rounded-[8px] bg-deep-forest-green flex items-center justify-center shrink-0">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
                  <path d="M12 3C7.5 3 4 6.8 4 11.2C4 16.5 8.5 20.5 12 21C15.5 20.5 20 16.5 20 11.2C20 6.8 16.5 3 12 3Z" stroke="#FAF8F3" strokeWidth="1.75" />
                  <path d="M12 7V15M9 11L12 8L15 11" stroke="#A8CF65" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </div>
              <div>
                <h1 className="font-headline text-[20px] font-bold text-deep-charcoal">Twiggy Genie</h1>
                <p className="font-label text-[12px] font-semibold text-muted-gray-green">MCP-Enabled AI Food Commerce</p>
              </div>
            </div>
            <h2 className="font-display text-[28px] font-bold text-deep-charcoal leading-tight">
              Order safely with transparent AI tool execution.
            </h2>
            <p className="font-body text-[15px] text-muted-gray-green leading-relaxed">
              Every search, dietary check, allergen exclusion, ETA calculation, cart update, and order confirmation runs deterministically through Twiggy's live MCP server.
            </p>
          </div>
          <div className="bg-surface-container border border-soft-neutral-border rounded-[12px] p-4 flex flex-col gap-2 text-[13px]">
            <div className="flex items-center gap-2 text-deep-forest-green font-semibold">
              <span className="material-symbols-outlined text-[18px]">verified_user</span>
              Backend-enforced guardrails
            </div>
            <p className="text-muted-gray-green">
              Supports Vegetarian, Jain, Eggetarian, and Non-veg preferences with conservative allergen filtering, ₹2,000+ extra confirmation, and prompt-injection isolation.
            </p>
          </div>
        </div>

        {/* Forms Panel */}
        <div className="p-8 flex flex-col gap-6">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-headline text-[20px] font-semibold text-deep-charcoal">
              {mode === 'login' ? 'Sign in to Twiggy Genie' : 'Create your account'}
            </h3>
            <button
              type="button"
              onClick={() => navigate(mode === 'login' ? '/signup' : '/login')}
              className="font-label text-[12px] font-semibold text-deep-forest-green hover:underline"
            >
              {mode === 'login' ? 'Need an account?' : 'Have an account?'}
            </button>
          </div>

          {error && (
            <div role="alert" className="bg-error-container text-on-error-container px-3 py-2.5 rounded-[8px] text-[13px]">
              {error}
            </div>
          )}

          {/* Quick Session via POST /api/eval/token */}
          <form onSubmit={handleQuickStart} className="bg-primary-container/50 border border-soft-neutral-border rounded-[12px] p-4 flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <span className="font-title text-[14px] font-semibold text-on-primary-container">
                Start instant authenticated session
              </span>
              <span className="font-mono text-[11px] bg-surface-container px-2 py-0.5 rounded text-deep-forest-green border border-soft-neutral-border">
                {authMode === 'supabase' ? 'Supabase' : 'Local PG'}
              </span>
            </div>

            <div className="grid sm:grid-cols-2 gap-2.5">
              <label className="flex flex-col gap-1 text-[12px] font-semibold text-deep-charcoal">
                Full name
                <input
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Aarav Sharma"
                  className="bg-surface-container border border-soft-neutral-border rounded-[8px] px-3 py-2 text-[14px] font-normal"
                />
              </label>
              <label className="flex flex-col gap-1 text-[12px] font-semibold text-deep-charcoal">
                City
                <select
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="bg-surface-container border border-soft-neutral-border rounded-[8px] px-3 py-2 text-[14px] font-normal"
                >
                  {CITIES.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[12px] font-semibold text-deep-charcoal">
                Diet
                <select
                  value={diet}
                  onChange={(e) => setDiet(e.target.value as Diet)}
                  className="bg-surface-container border border-soft-neutral-border rounded-[8px] px-3 py-2 text-[14px] font-normal"
                >
                  {SUPPORTED_DIETS.map((d) => (
                    <option key={d} value={d}>
                      {d === 'veg' ? 'Vegetarian' : d === 'jain' ? 'Jain' : d === 'eggetarian' ? 'Eggetarian' : 'Non-veg'}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[12px] font-semibold text-deep-charcoal">
                Default budget (₹)
                <input
                  type="number"
                  min={50}
                  value={budget}
                  onChange={(e) => setBudget(e.target.value)}
                  className="bg-surface-container border border-soft-neutral-border rounded-[8px] px-3 py-2 text-[14px] font-normal font-mono tabular-nums"
                />
              </label>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-[12px] font-semibold text-deep-charcoal">Exclude allergens</span>
              <div className="flex flex-wrap gap-1.5">
                {ALLERGEN_OPTIONS.map((a) => {
                  const selected = allergens.includes(a);
                  return (
                    <button
                      key={a}
                      type="button"
                      onClick={() => toggleAllergen(a)}
                      className={`px-2.5 py-1 rounded-[6px] text-[12px] font-semibold border transition-colors ${
                        selected
                          ? 'bg-deep-forest-green text-white border-deep-forest-green'
                          : 'bg-surface-container text-deep-charcoal border-soft-neutral-border hover:border-deep-forest-green'
                      }`}
                    >
                      {a.replace('_', ' ')}
                    </button>
                  );
                })}
              </div>
            </div>

            <button
              type="submit"
              disabled={busy}
              className="mt-1 w-full bg-deep-forest-green text-white px-4 py-2.5 rounded-[8px] font-label text-[14px] font-semibold hover:bg-on-primary-container transition-colors disabled:opacity-50"
            >
              {busy ? 'Creating session...' : 'Enter Genie workspace'}
            </button>
          </form>

          <div className="relative flex items-center py-1">
            <div className="flex-grow border-t border-soft-neutral-border" />
            <span className="shrink mx-3 text-[12px] font-semibold text-muted-gray-green">or Supabase email auth</span>
            <div className="flex-grow border-t border-soft-neutral-border" />
          </div>

          <form onSubmit={handleSupabaseSubmit} className="flex flex-col gap-3">
            <label className="flex flex-col gap-1 text-[12px] font-semibold text-deep-charcoal">
              Email
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="bg-warm-ivory border border-soft-neutral-border rounded-[8px] px-3 py-2 text-[14px] font-normal"
              />
            </label>
            <label className="flex flex-col gap-1 text-[12px] font-semibold text-deep-charcoal">
              Password
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="bg-warm-ivory border border-soft-neutral-border rounded-[8px] px-3 py-2 text-[14px] font-normal"
              />
            </label>
            <button
              type="submit"
              disabled={busy}
              className="w-full bg-surface-container text-deep-charcoal border border-soft-neutral-border px-4 py-2 rounded-[8px] font-label text-[13px] font-semibold hover:bg-surface-container-low transition-colors disabled:opacity-50"
            >
              {mode === 'login' ? 'Sign in with email' : 'Sign up with email'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
