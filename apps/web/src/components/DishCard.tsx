import React from 'react';
import type { DishSummary } from '@twiggy/contracts';

interface DishCardProps {
  dish: DishSummary;
  restaurantName?: string;
  onAdd: (dishId: string) => void;
  onRequestMixedCart?: (dish: DishSummary) => void;
  adding?: boolean;
  inCartQty?: number;
  disabled?: boolean;
}

export function DishCard({
  dish,
  restaurantName,
  onAdd,
  onRequestMixedCart,
  adding = false,
  inCartQty = 0,
  disabled = false,
}: DishCardProps) {
  const isEligible = dish.safety.eligible;
  // Offer explicit family/mixed-cart switch ONLY when blocked solely by diet (NEVER for allergens!)
  const canRequestFamilyMixed =
    !isEligible &&
    !dish.safety.diet_ok &&
    dish.safety.allergen_ok &&
    dish.veg_type !== null &&
    dish.is_available &&
    !disabled &&
    Boolean(onRequestMixedCart);
  const vegLabel =
    dish.jain_friendly
      ? 'Jain-friendly'
      : dish.veg_type === 'veg'
        ? 'Vegetarian'
        : dish.veg_type === 'egg'
          ? 'Contains egg'
          : dish.veg_type === 'nonveg'
            ? 'Non-veg'
            : 'Diet unknown';

  const spiceLabel =
    dish.spice_level !== null && dish.spice_level >= 4
      ? 'High Spice'
      : dish.spice_level !== null && dish.spice_level >= 3
        ? 'Spicy'
        : dish.spice_level !== null && dish.spice_level >= 1
          ? `Spice ${dish.spice_level}/5`
          : 'Mild';

  return (
    <article
      className={`bg-surface-container border rounded-[12px] overflow-hidden flex flex-col justify-between h-full transition-colors ${
        isEligible ? 'border-soft-neutral-border hover:border-deep-forest-green' : 'border-error/30 bg-surface-container-low/60'
      }`}
    >
      <div className="p-4 flex flex-col gap-3">
        {/* Stylized local culinary header */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex flex-col gap-0.5 min-w-0">
            <h3 className="font-title text-[16px] font-semibold text-deep-charcoal leading-snug">
              {dish.name}
            </h3>
            <p className="font-body text-[13px] text-muted-gray-green">
              {restaurantName ? `${restaurantName} • ` : ''}
              {dish.eta.label}
              {dish.rating !== null ? ` • ★ ${dish.rating.toFixed(1)}` : ''}
            </p>
          </div>
          <span className="font-mono text-[14px] font-medium text-deep-charcoal tabular-nums shrink-0">
            {dish.price_formatted}
          </span>
        </div>

        <div className="flex flex-wrap gap-1.5">
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] text-[12px] font-semibold border border-soft-neutral-border ${
              dish.veg_type === 'veg'
                ? 'bg-success-container text-on-success-container'
                : dish.veg_type === 'egg'
                  ? 'bg-warning-container text-on-warning-container'
                  : 'bg-error-container text-on-error-container'
            }`}
          >
            <span className="material-symbols-outlined text-[14px]" aria-hidden="true">
              {dish.veg_type === 'veg' ? 'eco' : 'restaurant'}
            </span>
            {vegLabel}
          </span>

          {dish.spice_level !== null && dish.spice_level > 0 && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] text-[12px] font-semibold bg-warning-container text-on-warning-container border border-soft-neutral-border">
              <span className="material-symbols-outlined text-[14px]" aria-hidden="true">
                local_fire_department
              </span>
              {spiceLabel}
            </span>
          )}

          {dish.safety.allergen_metadata_status === 'unknown' ? (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] text-[12px] font-semibold bg-warning-container text-on-warning-container border border-soft-neutral-border">
              Allergen data unavailable
            </span>
          ) : dish.allergens && dish.allergens.length > 0 ? (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] text-[12px] font-semibold bg-surface-container-low text-deep-charcoal border border-soft-neutral-border">
              Contains: {dish.allergens.join(', ')}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] text-[12px] font-semibold bg-surface-container-low text-deep-charcoal border border-soft-neutral-border">
              <span className="material-symbols-outlined text-[14px]" aria-hidden="true">
                verified_user
              </span>
              No listed allergens
            </span>
          )}
        </div>

        <div
          className={`px-3 py-2 rounded-[8px] text-[13px] ${
            !isEligible
              ? 'bg-error-container text-on-error-container'
              : dish.eta.cross_city || dish.safety.diet_warning
                ? 'bg-warning-container text-on-warning-container'
                : 'bg-primary-container text-on-primary-container'
          }`}
        >
          {!isEligible
            ? dish.safety.reasons.join(' ')
            : dish.eta.cross_city && dish.eta.cross_city_warning
              ? dish.eta.cross_city_warning
              : dish.safety.diet_warning
                ? dish.safety.diet_warning
                : dish.match_reasons.join(' • ')}
        </div>
      </div>

      <footer className="px-4 py-3 border-t border-soft-neutral-border flex items-center justify-between gap-2 bg-surface-container">
        <span className="font-label text-[12px] font-semibold text-muted-gray-green tabular-nums">
          Prep: {dish.prep_minutes} mins • {dish.id}
        </span>
        {canRequestFamilyMixed ? (
          <button
            type="button"
            onClick={() => onRequestMixedCart?.(dish)}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-[8px] font-label text-[12px] font-semibold bg-warning-container text-on-warning-container border border-soft-neutral-border hover:border-deep-forest-green transition-colors"
          >
            <span className="material-symbols-outlined text-[15px]" aria-hidden="true">
              group_add
            </span>
            Allow for family
          </button>
        ) : (
          <button
            type="button"
            disabled={disabled || !dish.is_available || !isEligible || adding}
            onClick={() => onAdd(dish.id)}
            className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-[8px] font-label text-[12px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-deep-forest-green ${
              !dish.is_available || !isEligible || disabled
                ? 'bg-surface-container-high text-muted-gray-green cursor-not-allowed border border-soft-neutral-border'
                : inCartQty > 0
                  ? 'bg-deep-forest-green text-white hover:bg-on-primary-container'
                  : 'bg-primary-container text-on-primary-container border border-soft-neutral-border hover:bg-deep-forest-green hover:text-white'
            }`}
          >
            <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
              {inCartQty > 0 ? 'check' : 'add'}
            </span>
            {!dish.is_available
              ? 'Unavailable'
              : !isEligible
                ? 'Restricted'
                : adding
                  ? 'Adding...'
                  : inCartQty > 0
                    ? `In cart (${inCartQty})`
                    : 'Add to cart'}
          </button>
        )}
      </footer>
    </article>
  );
}
