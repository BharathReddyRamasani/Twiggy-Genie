import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';

interface CartPanelProps {
  onCloseMobile?: () => void;
}

export function CartPanel({ onCloseMobile }: CartPanelProps) {
  const { token, cart, profile, refreshCart, setPreview } = useAuth();
  const navigate = useNavigate();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleQty = async (itemId: string, nextQty: number) => {
    if (!token) return;
    setBusyId(itemId);
    setError(null);
    try {
      await api.updateCartItem(token, itemId, nextQty);
      setPreview(null);
      await refreshCart();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update cart item.');
    } finally {
      setBusyId(null);
    }
  };

  const handleClear = async () => {
    if (!token) return;
    setBusyId('clear');
    setError(null);
    try {
      await api.clearCart(token);
      setPreview(null);
      await refreshCart();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear cart.');
    } finally {
      setBusyId(null);
    }
  };

  const handleReview = () => {
    onCloseMobile?.();
    navigate('/checkout');
  };

  const itemCount = cart?.item_count ?? 0;

  return (
    <div className="flex flex-col justify-between h-full p-5">
      <div className="flex flex-col gap-4 min-h-0 overflow-y-auto">
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-soft-neutral-border">
          <div className="flex items-center gap-2">
            <h2 className="font-title text-[18px] font-semibold text-deep-charcoal">Your cart</h2>
            <span className="font-label text-[12px] font-semibold bg-deep-forest-green text-white px-2 py-0.5 rounded-full tabular-nums">
              {itemCount === 1 ? '1 item' : `${itemCount} items`}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {itemCount > 0 && (
              <button
                type="button"
                disabled={busyId === 'clear'}
                onClick={handleClear}
                className="font-label text-[12px] font-semibold text-muted-gray-green hover:text-error transition-colors"
              >
                Clear
              </button>
            )}
            {onCloseMobile && (
              <button
                type="button"
                onClick={onCloseMobile}
                aria-label="Close cart"
                className="p-1 rounded hover:bg-surface-container-low text-outline"
              >
                <span className="material-symbols-outlined text-[20px]">close</span>
              </button>
            )}
          </div>
        </div>

        {error && (
          <div role="alert" className="bg-error-container text-on-error-container text-[13px] px-3 py-2 rounded-[8px]">
            {error}
          </div>
        )}

        {itemCount === 0 || !cart?.restaurant ? (
          <div className="bg-surface-container-low border border-soft-neutral-border rounded-[12px] p-6 text-center flex flex-col items-center gap-2">
            <span className="material-symbols-outlined text-outline text-[32px]" aria-hidden="true">
              shopping_bag
            </span>
            <h3 className="font-title text-[16px] font-semibold text-deep-charcoal">
              Your cart is empty
            </h3>
            <p className="font-body text-[13px] text-muted-gray-green">
              Ask Genie for a dish or browse restaurants to add verified options.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="bg-surface-container-low border border-soft-neutral-border rounded-[8px] p-3 flex items-center justify-between gap-2">
              <div className="flex flex-col min-w-0">
                <span className="font-title text-[14px] font-semibold text-deep-charcoal truncate">
                  {cart.restaurant.name}
                </span>
                <span className="font-body text-[13px] text-muted-gray-green">
                  {cart.restaurant.city} • {cart.eta?.label ?? 'ETA pending'}
                </span>
              </div>
              <span
                className={`font-label text-[11px] font-semibold px-2 py-0.5 rounded-[6px] shrink-0 ${
                  cart.restaurant.hours.accepts_orders
                    ? 'bg-success-container text-on-success-container'
                    : 'bg-error-container text-on-error-container'
                }`}
              >
                {cart.restaurant.hours.accepts_orders ? 'Open' : 'Closed'}
              </span>
            </div>

            <div className="flex flex-col gap-3">
              {cart.items.map((item) => (
                <div
                  key={item.id}
                  className="flex flex-col gap-1.5 pb-3 border-b border-soft-neutral-border"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-title text-[14px] font-semibold text-deep-charcoal">
                      {item.dish_name}
                    </span>
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => handleQty(item.id, 0)}
                      aria-label={`Remove ${item.dish_name}`}
                      className="text-outline hover:text-error"
                    >
                      <span className="material-symbols-outlined text-[16px]">delete</span>
                    </button>
                  </div>
                  <span className="font-body text-[12px] text-muted-gray-green">
                    {item.jain_friendly ? 'Jain-friendly' : item.veg_type === 'veg' ? 'Vegetarian' : item.veg_type === 'egg' ? 'Egg' : 'Non-veg'}
                    {item.allergens && item.allergens.length > 0 ? ` • ${item.allergens.join(', ')}` : ' • No listed allergens'}
                  </span>
                  <div className="flex items-center justify-between pt-1">
                    <div className="inline-flex items-center border border-soft-neutral-border rounded-[8px] bg-warm-ivory">
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        aria-label="Decrease quantity"
                        onClick={() => handleQty(item.id, item.quantity - 1)}
                        className="px-2.5 py-0.5 text-deep-charcoal hover:bg-surface-container-high disabled:opacity-50"
                      >
                        −
                      </button>
                      <span className="font-mono text-[12px] px-2 tabular-nums">{item.quantity}</span>
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        aria-label="Increase quantity"
                        onClick={() => handleQty(item.id, item.quantity + 1)}
                        className="px-2.5 py-0.5 text-deep-charcoal hover:bg-surface-container-high disabled:opacity-50"
                      >
                        +
                      </button>
                    </div>
                    <span className="font-mono text-[13px] font-medium text-deep-charcoal tabular-nums">
                      {item.line_total_formatted}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            <div
              className={`px-3 py-2 rounded-[8px] flex items-start gap-2 text-[12px] ${
                cart.safety_summary.all_eligible
                  ? 'bg-primary-container text-on-primary-container'
                  : 'bg-error-container text-on-error-container'
              }`}
            >
              <span className="material-symbols-outlined text-[16px] shrink-0 mt-0.5" aria-hidden="true">
                {cart.safety_summary.all_eligible ? 'verified_user' : 'warning'}
              </span>
              <span>
                {cart.safety_summary.all_eligible
                  ? `Checked against ${profile?.diet ?? 'your'} diet${
                      profile?.allergens.length ? ` & ${profile.allergens.join(', ')} exclusions` : ''
                    }. Listed metadata only.`
                  : cart.safety_summary.issues.join(' ')}
              </span>
            </div>

            {cart.requires_high_value_ack && (
              <div className="bg-warning-container text-on-warning-container px-3 py-2 rounded-[8px] text-[12px] font-medium">
                Total exceeds ₹{cart.high_value_threshold_rupees.toLocaleString('en-IN')}. Extra explicit confirmation will be required before placing.
              </div>
            )}
          </div>
        )}
      </div>

      {itemCount > 0 && cart && (
        <div className="pt-4 mt-4 border-t border-soft-neutral-border flex flex-col gap-3 shrink-0">
          <div className="flex flex-col gap-1.5 text-[13px]">
            <div className="flex justify-between">
              <span className="text-muted-gray-green">Subtotal</span>
              <span className="font-mono tabular-nums text-deep-charcoal">{cart.subtotal_formatted}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-gray-green">Delivery fee</span>
              <span className="font-mono tabular-nums text-deep-charcoal">
                {cart.delivery_fee_paise === 0 ? 'Free' : cart.delivery_fee_formatted}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-gray-green">Taxes &amp; charges</span>
              <span className="font-mono tabular-nums text-deep-charcoal">
                {cart.tax_paise === 0 ? '₹0' : cart.tax_formatted}
              </span>
            </div>
            <div className="flex justify-between pt-2 border-t border-soft-neutral-border items-baseline">
              <span className="font-title text-[15px] font-semibold text-deep-charcoal">Final total</span>
              <span className="font-mono text-[18px] font-medium tabular-nums text-deep-charcoal">
                {cart.total_formatted}
              </span>
            </div>
          </div>

          <button
            type="button"
            disabled={!cart.safety_summary.all_eligible}
            onClick={handleReview}
            className="w-full inline-flex items-center justify-center gap-2 bg-warm-mango text-on-warm-mango px-4 py-2.5 rounded-[8px] font-label text-[14px] font-semibold hover:bg-tertiary-container transition-colors disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-deep-forest-green"
          >
            Review order
            <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
              arrow_forward
            </span>
          </button>
          <p className="text-[11px] font-semibold text-muted-gray-green text-center">
            No order is placed until you explicitly confirm.
          </p>
        </div>
      )}
    </div>
  );
}
