import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CITIES, type RestaurantSearchResult } from '@twiggy/contracts';
import { DishCard } from '../components/DishCard';
import { Shell } from '../components/Shell';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';

export function DiscoverPage() {
  const { token, profile, cart, addDishToCart } = useAuth();
  const navigate = useNavigate();

  const [city, setCity] = useState(profile?.city ?? 'Bengaluru');
  const [cuisine, setCuisine] = useState('');
  const [query, setQuery] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [maxEta, setMaxEta] = useState('');
  const [results, setResults] = useState<RestaurantSearchResult[]>([]);
  const [disclaimer, setDisclaimer] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [addingDishId, setAddingDishId] = useState<string | null>(null);

  const runSearch = async () => {
    if (!token) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.searchRestaurants(token, {
        city,
        cuisine: cuisine || undefined,
        query: query || undefined,
        max_price: maxPrice ? Number(maxPrice) : undefined,
        max_delivery_eta_minutes: maxEta ? Number(maxEta) : undefined,
        include_closed: true,
        limit: 20,
      });
      setResults(res.restaurants);
      setDisclaimer(res.disclaimer);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load restaurants.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void runSearch();
  }, [token, city, profile?.diet, profile?.diet_enforcement_mode, profile?.allergens.join(',')]);

  const handleAdd = async (dishId: string) => {
    setAddingDishId(dishId);
    setError(null);
    try {
      await addDishToCart(dishId, 1);
    } catch (err) {
      if (!(err instanceof Error && err.message.includes('already has items'))) {
        setError(err instanceof Error ? err.message : 'Could not add dish.');
      }
    } finally {
      setAddingDishId(null);
    }
  };

  const qtyMap = new Map(cart?.items.map((i) => [i.dish_id, i.quantity]) ?? []);

  return (
    <Shell title="Discover restaurants" showRightCart>
      <div className="p-4 lg:p-6 max-w-5xl w-full mx-auto flex flex-col gap-5">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runSearch();
          }}
          className="bg-surface-container border border-soft-neutral-border rounded-[12px] p-4 grid sm:grid-cols-2 lg:grid-cols-5 gap-3"
        >
          <select
            value={city}
            onChange={(e) => setCity(e.target.value)}
            aria-label="City"
            className="bg-warm-ivory border border-soft-neutral-border rounded-[8px] px-3 py-2 text-[14px]"
          >
            {CITIES.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Dish or craving (e.g. spicy)"
            className="bg-warm-ivory border border-soft-neutral-border rounded-[8px] px-3 py-2 text-[14px]"
          />
          <input
            value={cuisine}
            onChange={(e) => setCuisine(e.target.value)}
            placeholder="Cuisine (e.g. South Indian)"
            className="bg-warm-ivory border border-soft-neutral-border rounded-[8px] px-3 py-2 text-[14px]"
          />
          <div className="flex gap-2">
            <input
              type="number"
              min={50}
              value={maxPrice}
              onChange={(e) => setMaxPrice(e.target.value)}
              placeholder="Max ₹"
              className="w-1/2 bg-warm-ivory border border-soft-neutral-border rounded-[8px] px-2.5 py-2 text-[13px] font-mono"
            />
            <input
              type="number"
              min={10}
              value={maxEta}
              onChange={(e) => setMaxEta(e.target.value)}
              placeholder="ETA m"
              className="w-1/2 bg-warm-ivory border border-soft-neutral-border rounded-[8px] px-2.5 py-2 text-[13px] font-mono"
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="bg-deep-forest-green text-white px-4 py-2 rounded-[8px] font-label text-[13px] font-semibold hover:bg-on-primary-container transition-colors"
          >
            {loading ? 'Searching...' : 'Apply filters'}
          </button>
        </form>

        {disclaimer && (
          <p className="text-[12px] text-muted-gray-green px-1">
            Safety profile applied: <strong>{profile?.diet}</strong>
            {profile?.allergens.length ? `, excluding ${profile.allergens.join(', ')}` : ''}. {disclaimer}
          </p>
        )}

        {error && (
          <div role="alert" className="bg-error-container text-on-error-container px-4 py-3 rounded-[8px] text-[14px]">
            {error}
          </div>
        )}

        {loading && results.length === 0 ? (
          <div className="bg-surface-container border border-soft-neutral-border rounded-[12px] p-10 text-center text-muted-gray-green">
            Searching restaurants in {city}...
          </div>
        ) : results.length === 0 ? (
          <div className="bg-surface-container border border-soft-neutral-border rounded-[12px] p-10 text-center flex flex-col items-center gap-2">
            <span className="material-symbols-outlined text-[32px] text-outline">search_off</span>
            <p className="font-title text-[16px] font-semibold text-deep-charcoal">No matching restaurants found</p>
            <p className="text-[13px] text-muted-gray-green">Try relaxing your price, ETA, or query filter.</p>
          </div>
        ) : (
          <div className="flex flex-col gap-5">
            {results.map((r) => (
              <section
                key={r.id}
                className="bg-surface-container border border-soft-neutral-border rounded-[12px] p-5 flex flex-col gap-4"
              >
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="font-headline text-[18px] font-semibold text-deep-charcoal">
                        {r.name}
                      </h2>
                      <span className="font-mono text-[11px] text-muted-gray-green bg-surface-container-low px-1.5 py-0.5 rounded border border-soft-neutral-border">
                        {r.id}
                      </span>
                      <span
                        className={`font-label text-[11px] font-semibold px-2 py-0.5 rounded-[6px] ${
                          r.hours.accepts_orders
                            ? 'bg-success-container text-on-success-container'
                            : 'bg-error-container text-on-error-container'
                        }`}
                      >
                        {r.hours.accepts_orders ? 'Open' : 'Closed'}
                      </span>
                    </div>
                    <p className="text-[13px] text-muted-gray-green">
                      {r.cuisine} • {r.rating !== null ? `★ ${r.rating.toFixed(1)}` : 'Unrated'} • {r.eta.label} • Hours: {r.hours.open_hours} IST
                      {r.excluded_count > 0 ? ` • ${r.excluded_count} dish(es) filtered out for safety/ETA` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => navigate(`/restaurants/${r.id}`)}
                    className="inline-flex items-center gap-1 border border-soft-neutral-border bg-warm-ivory hover:border-deep-forest-green px-3 py-1.5 rounded-[8px] font-label text-[12px] font-semibold text-deep-charcoal"
                  >
                    View full menu
                    <span className="material-symbols-outlined text-[16px]">arrow_forward</span>
                  </button>
                </div>

                {r.matching_dishes.length > 0 && (
                  <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {r.matching_dishes.slice(0, 3).map((d) => (
                      <DishCard
                        key={d.id}
                        dish={d}
                        onAdd={handleAdd}
                        adding={addingDishId === d.id}
                        inCartQty={qtyMap.get(d.id) ?? 0}
                        disabled={!r.hours.accepts_orders}
                      />
                    ))}
                  </div>
                )}
              </section>
            ))}
          </div>
        )}
      </div>
    </Shell>
  );
}
