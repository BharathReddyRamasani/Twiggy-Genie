import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { DishSummary } from '@twiggy/contracts';
import { DishCard } from '../components/DishCard';
import { Shell } from '../components/Shell';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';

export function RestaurantMenuPage() {
  const { id } = useParams<{ id: string }>();
  const { token, cart, profile, addDishToCart, requestMixedCart } = useAuth();
  const navigate = useNavigate();

  const [restaurant, setRestaurant] = useState<{
    id: string;
    name: string;
    city: string;
    cuisine: string;
    description_untrusted: string;
    rating: number | null;
    hours: { open_hours: string; accepts_orders: boolean; status_label: string };
    eta: { eta_minutes: number; eta_is_approximate: boolean; label: string };
  } | null>(null);
  const [items, setItems] = useState<DishSummary[]>([]);
  const [excludedCount, setExcludedCount] = useState(0);
  const [disclaimer, setDisclaimer] = useState('');
  const [showRestricted, setShowRestricted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [addingDishId, setAddingDishId] = useState<string | null>(null);

  useEffect(() => {
    if (!token || !id) return;
    setLoading(true);
    setError(null);
    api
      .getMenu(token, id, true)
      .then((res) => {
        setRestaurant(res.restaurant);
        setItems(res.items);
        setExcludedCount(res.excluded_count);
        setDisclaimer(res.disclaimer);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load menu.'))
      .finally(() => setLoading(false));
  }, [token, id, profile?.diet, profile?.diet_enforcement_mode, profile?.allergens.join(',')]);

  const handleAdd = async (dishId: string) => {
    setAddingDishId(dishId);
    setError(null);
    try {
      await addDishToCart(dishId, 1);
    } catch (err) {
      if (!(err instanceof Error && err.message.includes('already has items'))) {
        setError(err instanceof Error ? err.message : 'Failed to add dish.');
      }
    } finally {
      setAddingDishId(null);
    }
  };

  const qtyMap = new Map(cart?.items.map((i) => [i.dish_id, i.quantity]) ?? []);
  const displayed = showRestricted ? items : items.filter((d) => d.safety.eligible);

  return (
    <Shell title={restaurant?.name ?? 'Restaurant menu'} showRightCart>
      <div className="p-4 lg:p-6 max-w-5xl w-full mx-auto flex flex-col gap-5">
        <button
          type="button"
          onClick={() => navigate('/discover')}
          className="inline-flex items-center gap-1 text-[13px] font-semibold text-deep-forest-green w-fit hover:underline"
        >
          <span className="material-symbols-outlined text-[16px]">arrow_back</span>
          Back to restaurants
        </button>

        {error && (
          <div role="alert" className="bg-error-container text-on-error-container px-4 py-3 rounded-[8px] text-[14px]">
            {error}
          </div>
        )}

        {loading ? (
          <div className="bg-surface-container border border-soft-neutral-border rounded-[12px] p-10 text-center text-muted-gray-green">
            Loading menu...
          </div>
        ) : restaurant ? (
          <>
            <div className="bg-surface-container border border-soft-neutral-border rounded-[12px] p-6 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-2.5 flex-wrap">
                  <h2 className="font-headline text-[24px] font-bold text-deep-charcoal">
                    {restaurant.name}
                  </h2>
                  <span
                    className={`font-label text-[12px] font-semibold px-2.5 py-0.5 rounded-[6px] ${
                      restaurant.hours.accepts_orders
                        ? 'bg-success-container text-on-success-container'
                        : 'bg-error-container text-on-error-container'
                    }`}
                  >
                    {restaurant.hours.accepts_orders ? 'Open' : 'Closed — not accepting orders'}
                  </span>
                </div>
                <span className="font-mono text-[13px] text-muted-gray-green">
                  {restaurant.id} • {restaurant.eta.label}
                </span>
              </div>
              <p className="text-[14px] text-muted-gray-green">
                {restaurant.cuisine} • {restaurant.city} • {restaurant.rating !== null ? `★ ${restaurant.rating.toFixed(1)}` : 'Unrated'} • Hours: {restaurant.hours.open_hours} IST
              </p>
              <p className="text-[12px] text-muted-gray-green bg-surface-container-low border border-soft-neutral-border px-3 py-2 rounded-[8px]">
                {disclaimer}
              </p>
            </div>

            <div className="flex items-center justify-between gap-3 flex-wrap">
              <p className="text-[14px] font-semibold text-deep-charcoal">
                Showing {displayed.length} dish(es)
                {excludedCount > 0 ? ` • ${excludedCount} filtered out by your dietary/allergen profile` : ''}
              </p>
              {excludedCount > 0 && (
                <label className="inline-flex items-center gap-2 text-[13px] text-muted-gray-green cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showRestricted}
                    onChange={(e) => setShowRestricted(e.target.checked)}
                    className="rounded border-soft-neutral-border text-deep-forest-green"
                  />
                  Show restricted dishes (disabled)
                </label>
              )}
            </div>

            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {displayed.map((d) => (
                <DishCard
                  key={d.id}
                  dish={d}
                  onAdd={handleAdd}
                  onRequestMixedCart={
                    (profile?.diet_enforcement_mode ?? 'strict') === 'strict'
                      ? (dish) =>
                          requestMixedCart(
                            dish.id,
                            dish.name,
                            dish.safety.reasons.join(' '),
                            1
                          )
                      : undefined
                  }
                  adding={addingDishId === d.id}
                  inCartQty={qtyMap.get(d.id) ?? 0}
                  disabled={!restaurant.hours.accepts_orders}
                />
              ))}
            </div>
          </>
        ) : null}
      </div>
    </Shell>
  );
}
