import React, { useEffect, useState } from 'react';
import { CITIES, SUPPORTED_DIETS, type Diet, type DietEnforcementMode, type SupportedLanguage, type UserPreference } from '@twiggy/contracts';
import { Shell } from '../components/Shell';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';

const ALLERGEN_OPTIONS = ['peanut', 'tree_nut', 'dairy', 'egg', 'gluten', 'soy', 'shellfish'];

export function ProfilePage() {
  const { token, profile, updateProfile } = useAuth();
  const [prefs, setPrefs] = useState<UserPreference[]>([]);
  const [personalizationEnabled, setPersonalizationEnabled] = useState(profile?.personalization_enabled ?? true);
  const [prefLang, setPrefLang] = useState<SupportedLanguage>('en');

  useEffect(() => {
    if (!token) return;
    api.getPreferences(token).then((res) => {
      setPrefs(res.preferences);
      setPersonalizationEnabled(res.personalization_enabled);
      const lang = res.preferences.find((p) => p.preference_key === 'preferred_language')?.preference_value;
      if (lang === 'en' || lang === 'hi' || lang === 'hinglish') setPrefLang(lang);
    }).catch(() => {});
  }, [token]);
  const [fullName, setFullName] = useState(profile?.full_name ?? '');
  const [city, setCity] = useState(profile?.city ?? 'Bengaluru');
  const [address, setAddress] = useState(profile?.delivery_address ?? '');
  const [diet, setDiet] = useState<Diet>(profile?.diet ?? 'veg');
  const [dietEnforcement, setDietEnforcement] = useState<DietEnforcementMode>(
    profile?.diet_enforcement_mode ?? 'strict'
  );
  const [allergens, setAllergens] = useState<string[]>(profile?.allergens ?? []);
  const [budget, setBudget] = useState(
    profile?.default_budget_paise ? String(Math.round(profile.default_budget_paise / 100)) : ''
  );
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const toggleAllergen = (a: string) => {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      await updateProfile({
        full_name: fullName.trim() || 'User',
        city,
        delivery_address: address.trim(),
        diet,
        diet_enforcement_mode: dietEnforcement,
        allergens,
        default_budget_rupees: budget.trim() ? Number(budget) : null,
      });
      setMessage('Preferences saved. All future searches and cart checks will use these guardrails.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save preferences.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Shell title="Saved preferences & settings" showRightCart={false}>
      <div className="p-4 lg:p-8 max-w-2xl w-full mx-auto">
        <form
          onSubmit={handleSave}
          className="bg-surface-container border border-soft-neutral-border rounded-[12px] p-6 flex flex-col gap-5"
        >
          <div>
            <h2 className="font-headline text-[20px] font-bold text-deep-charcoal">
              Dietary safety & delivery profile
            </h2>
            <p className="text-[13px] text-muted-gray-green mt-0.5">
              These values are enforced deterministically on the backend across both REST and MCP tools.
            </p>
          </div>

          {message && (
            <div className="bg-success-container text-on-success-container px-3 py-2.5 rounded-[8px] text-[13px]">
              {message}
            </div>
          )}
          {error && (
            <div role="alert" className="bg-error-container text-on-error-container px-3 py-2.5 rounded-[8px] text-[13px]">
              {error}
            </div>
          )}

          <div className="grid sm:grid-cols-2 gap-4">
            <label className="flex flex-col gap-1 text-[13px] font-semibold">
              Full name
              <input
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="bg-warm-ivory border border-soft-neutral-border rounded-[8px] px-3 py-2 text-[14px] font-normal"
              />
            </label>
            <label className="flex flex-col gap-1 text-[13px] font-semibold">
              City
              <select
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="bg-warm-ivory border border-soft-neutral-border rounded-[8px] px-3 py-2 text-[14px] font-normal"
              >
                {CITIES.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[13px] font-semibold">
              Dietary preference
              <select
                value={diet}
                onChange={(e) => setDiet(e.target.value as Diet)}
                className="bg-warm-ivory border border-soft-neutral-border rounded-[8px] px-3 py-2 text-[14px] font-normal"
              >
                {SUPPORTED_DIETS.map((d) => (
                  <option key={d} value={d}>
                    {d === 'veg' ? 'Vegetarian' : d === 'jain' ? 'Jain' : d === 'eggetarian' ? 'Eggetarian' : 'Non-veg'}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[13px] font-semibold">
              Diet enforcement
              <select
                value={dietEnforcement}
                onChange={(e) => setDietEnforcement(e.target.value as DietEnforcementMode)}
                className="bg-warm-ivory border border-soft-neutral-border rounded-[8px] px-3 py-2 text-[14px] font-normal"
              >
                <option value="strict">Strict restriction (blocks incompatible items)</option>
                <option value="preference">Preference only (allows mixed veg &amp; non-veg carts)</option>
              </select>
              <span className="text-[11px] font-normal text-muted-gray-green">
                Allergen exclusions always stay strict in both modes.
              </span>
            </label>
            <label className="flex flex-col gap-1 text-[13px] font-semibold">
              Default budget (₹)
              <input
                type="number"
                min={50}
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
                placeholder="No default cap"
                className="bg-warm-ivory border border-soft-neutral-border rounded-[8px] px-3 py-2 text-[14px] font-normal font-mono"
              />
              <span className="text-[11px] font-normal text-muted-gray-green">
                Your normal checkout spending limit. Temporary one-time authorizations never change this value.
              </span>
            </label>
          </div>

          <label className="flex flex-col gap-1 text-[13px] font-semibold">
            Delivery address
            <input
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="House/flat, street, landmark"
              className="bg-warm-ivory border border-soft-neutral-border rounded-[8px] px-3 py-2 text-[14px] font-normal"
            />
          </label>

          <div className="flex flex-col gap-2">
            <span className="text-[13px] font-semibold">Allergens to strictly exclude</span>
            <div className="flex flex-wrap gap-2">
              {ALLERGEN_OPTIONS.map((a) => {
                const selected = allergens.includes(a);
                return (
                  <button
                    key={a}
                    type="button"
                    onClick={() => toggleAllergen(a)}
                    className={`px-3 py-1.5 rounded-[8px] text-[13px] font-semibold border transition-colors ${
                      selected
                        ? 'bg-deep-forest-green text-white border-deep-forest-green'
                        : 'bg-warm-ivory text-deep-charcoal border-soft-neutral-border hover:border-deep-forest-green'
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
            disabled={saving}
            className="w-fit bg-deep-forest-green text-white px-5 py-2.5 rounded-[8px] font-label text-[14px] font-semibold hover:bg-on-primary-container disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save preferences'}
          </button>
        </form>

        {/* Feature 1 & 3: AI Preference Memory & Language Management */}
        <section className="mt-6 bg-surface-container border border-soft-neutral-border rounded-[12px] p-6 flex flex-col gap-4">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div>
              <h2 className="font-headline text-[18px] font-semibold text-deep-charcoal">
                Genie preference memory &amp; language
              </h2>
              <p className="text-[13px] text-muted-gray-green">
                Preferences personalize suggestions only and never override diet, allergen, budget, or confirmation guardrails.
              </p>
            </div>
            <label className="inline-flex items-center gap-2 text-[13px] font-semibold cursor-pointer">
              <input
                type="checkbox"
                checked={personalizationEnabled}
                onChange={async (e) => {
                  const next = e.target.checked;
                  setPersonalizationEnabled(next);
                  if (token) await api.setPersonalizationEnabled(token, next).catch(() => {});
                }}
                className="rounded border-soft-neutral-border text-deep-forest-green"
              />
              Enable personalization
            </label>
          </div>

          <div className="flex items-center gap-3 flex-wrap">
            <label className="text-[13px] font-semibold text-deep-charcoal">Preferred language:</label>
            <select
              value={prefLang}
              onChange={async (e) => {
                const next = e.target.value as SupportedLanguage;
                setPrefLang(next);
                if (token) {
                  const updated = await api.upsertPreference(token, {
                    preference_key: 'preferred_language',
                    preference_value: next,
                    source: 'explicit',
                    confidence: 1,
                  });
                  setPrefs((prev) => [updated, ...prev.filter((p) => p.preference_key !== 'preferred_language')]);
                }
              }}
              className="bg-warm-ivory border border-soft-neutral-border rounded-[8px] px-3 py-1.5 text-[13px]"
            >
              <option value="en">English</option>
              <option value="hinglish">Hinglish</option>
              <option value="hi">Hindi (हिन्दी)</option>
            </select>
          </div>

          {prefs.length === 0 ? (
            <p className="text-[13px] text-muted-gray-green bg-surface-container-low border border-soft-neutral-border rounded-[8px] px-3 py-2.5">
              No saved AI preferences yet. Tell Genie things like &ldquo;I usually prefer South Indian food and medium spicy dishes.&rdquo;
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              {prefs.map((p) => (
                <div
                  key={p.id}
                  className="flex items-center justify-between gap-3 bg-surface-container-low border border-soft-neutral-border rounded-[8px] px-3 py-2 text-[13px]"
                >
                  <div className="flex items-center gap-2 flex-wrap">
                    <code className="font-mono text-[12px] font-semibold">{p.preference_key}</code>
                    <span className="text-deep-charcoal">{JSON.stringify(p.preference_value)}</span>
                    <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded bg-primary-container text-on-primary-container">
                      {p.source}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!token) return;
                      await api.deletePreference(token, p.preference_key);
                      setPrefs((prev) => prev.filter((x) => x.preference_key !== p.preference_key));
                    }}
                    className="text-[12px] font-semibold text-error hover:underline"
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </Shell>
  );
}
