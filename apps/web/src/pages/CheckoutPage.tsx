import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { BudgetAuthorizationChallenge, OrderPreviewResult } from '@twiggy/contracts';
import { Shell } from '../components/Shell';
import { useAuth } from '../context/AuthContext';
import { api, ApiError } from '../lib/api';

export function CheckoutPage() {
  const { token, cart, profile, refreshCart, setPreview } = useAuth();
  const navigate = useNavigate();

  const [address, setAddress] = useState(profile?.delivery_address ?? '');
  const [previewData, setPreviewData] = useState<OrderPreviewResult | null>(null);
  const [budgetChallenge, setBudgetChallenge] = useState<BudgetAuthorizationChallenge | null>(null);
  const [authorizedInput, setAuthorizedInput] = useState('');
  const [highValueChecked, setHighValueChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);

  useEffect(() => {
    if (!previewData) {
      setSecondsLeft(null);
      return;
    }
    const update = () => {
      const rem = Math.max(0, Math.floor((new Date(previewData.expires_at).getTime() - Date.now()) / 1000));
      setSecondsLeft(rem);
    };
    update();
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, [previewData]);

  const handleGeneratePreview = async () => {
    if (!token) return;
    setBusy(true);
    setError(null);
    setBudgetChallenge(null);
    setHighValueChecked(false);
    try {
      const prev = await api.previewOrder(token, {
        delivery_address: address.trim() || undefined,
      });
      setPreviewData(prev);
      setPreview(prev);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'BUDGET_OVERRIDE_REQUIRED') {
        const chall = err.details?.challenge as BudgetAuthorizationChallenge | undefined;
        if (chall) {
          setBudgetChallenge(chall);
          setAuthorizedInput(String(Math.ceil(chall.required_amount_rupees)));
          return;
        }
      }
      setError(err instanceof Error ? err.message : 'Failed to create order preview.');
    } finally {
      setBusy(false);
    }
  };

  const handleAuthorizeOneTimeBudget = async () => {
    if (!token || !budgetChallenge) return;
    const amount = Number(authorizedInput);
    if (!Number.isFinite(amount) || amount * 100 < budgetChallenge.required_amount_paise) {
      setError(`Enter at least ${budgetChallenge.required_amount_formatted} to authorize this checkout.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.authorizeCheckoutBudget(token, {
        challenge_id: budgetChallenge.challenge_id,
        authorized_budget_rupees: amount,
        explicit_confirm: true,
      });
      setBudgetChallenge(null);
      // Generate fresh preview requiring a SEPARATE explicit Place Order confirmation
      const prev = await api.previewOrder(token, {
        delivery_address: address.trim() || undefined,
      });
      setPreviewData(prev);
      setPreview(prev);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to authorize one-time budget.');
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeBudget = async () => {
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      await api.revokeCheckoutBudget(token);
      setBudgetChallenge(null);
      setPreviewData(null);
      setPreview(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revert to saved budget.');
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveGroup = async (restaurantId: string) => {
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      await api.clearRestaurantGroup(token, restaurantId);
      setPreviewData(null);
      setPreview(null);
      await refreshCart();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove restaurant group.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmPlaceOrder = async () => {
    if (!token || !previewData) return;
    if (previewData.requires_high_value_ack && !highValueChecked) {
      setError('Please check the additional acknowledgement box for orders above ₹2,000.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const order = await api.placeOrder(token, previewData.confirmation_id, highValueChecked);
      setPreview(null);
      setPreviewData(null);
      await refreshCart();
      navigate(`/orders/${order.id}`, { state: { justPlaced: true } });
    } catch (err) {
      if (err instanceof ApiError && ['CONFIRMATION_EXPIRED', 'CART_MODIFIED', 'PRICE_CHANGED'].includes(err.code)) {
        setPreviewData(null);
      }
      setError(err instanceof Error ? err.message : 'Order placement failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell title="Review & confirm order" showRightCart={false}>
      <div className="p-4 lg:p-8 max-w-3xl w-full mx-auto flex flex-col gap-5">
        <button
          type="button"
          onClick={() => navigate(-1)}
          className="inline-flex items-center gap-1 text-[13px] font-semibold text-deep-forest-green w-fit hover:underline"
        >
          <span className="material-symbols-outlined text-[16px]">arrow_back</span>
          Edit cart / go back
        </button>

        {error && (
          <div role="alert" className="bg-error-container text-on-error-container px-4 py-3 rounded-[8px] text-[14px]">
            {error}
          </div>
        )}

        {!cart || cart.item_count === 0 ? (
          <div className="bg-surface-container border border-soft-neutral-border rounded-[12px] p-10 text-center flex flex-col items-center gap-3">
            <span className="material-symbols-outlined text-[36px] text-outline">shopping_bag</span>
            <p className="font-title text-[16px] font-semibold text-deep-charcoal">Your cart is empty</p>
            <button
              type="button"
              onClick={() => navigate('/discover')}
              className="bg-deep-forest-green text-white px-4 py-2 rounded-[8px] font-label text-[13px] font-semibold"
            >
              Browse restaurants
            </button>
          </div>
        ) : !previewData ? (
          <div className="bg-surface-container border border-soft-neutral-border rounded-[12px] p-6 flex flex-col gap-5">
            <div>
              <h2 className="font-headline text-[20px] font-bold text-deep-charcoal">
                Step 1: Generate verified order preview
              </h2>
              <p className="text-[14px] text-muted-gray-green mt-1">
                We revalidate availability, prices, restaurant hours, diet & allergen safety, and compute a short-lived confirmation token before any order can be placed.
              </p>
            </div>

            <label className="flex flex-col gap-1.5 text-[13px] font-semibold text-deep-charcoal">
              Delivery address
              <input
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder={`${profile?.city ?? 'City'} delivery address`}
                className="bg-warm-ivory border border-soft-neutral-border rounded-[8px] px-3 py-2.5 text-[14px] font-normal"
              />
            </label>

            <div className="border-t border-soft-neutral-border pt-4 flex flex-col gap-3 text-[14px]">
              {(cart.groups && cart.groups.length > 0 ? cart.groups : []).length > 1 && (
                <div className="bg-primary-container/70 text-on-primary-container rounded-[8px] px-3 py-2 text-[12px]">
                  This combined checkout creates <strong>{cart.groups!.length} independent restaurant orders</strong> with separate kitchens and delivery ETAs.
                </div>
              )}
              {(cart.groups ?? []).map((grp) => (
                <div key={grp.cart_id} className="bg-surface-container-low border border-soft-neutral-border rounded-[8px] p-3 flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-semibold text-deep-charcoal">
                      {grp.restaurant.name} <span className="font-normal text-muted-gray-green">({grp.eta.label})</span>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRemoveGroup(grp.restaurant.id)}
                      className="text-[11px] font-semibold text-muted-gray-green hover:text-error"
                    >
                      Remove
                    </button>
                  </div>
                  {grp.eta.cross_city && grp.eta.cross_city_warning && (
                    <div role="alert" className="bg-warning-container text-on-warning-container rounded-[6px] px-2.5 py-1.5 text-[12px]">
                      {grp.eta.cross_city_warning}
                    </div>
                  )}
                  {grp.items.map((it) => (
                    <div key={it.id} className="flex justify-between text-[13px]">
                      <span className="text-muted-gray-green">{it.quantity}× {it.dish_name}</span>
                      <span className="font-mono tabular-nums">{it.line_total_formatted}</span>
                    </div>
                  ))}
                  <div className="flex justify-between pt-1 border-t border-soft-neutral-border text-[12px] font-semibold">
                    <span>Restaurant subtotal</span>
                    <span className="font-mono tabular-nums">{grp.subtotal_formatted}</span>
                  </div>
                </div>
              ))}
              <div className="flex justify-between pt-2 border-t border-soft-neutral-border font-semibold">
                <span>Combined estimated total</span>
                <span className="font-mono tabular-nums">{cart.total_formatted}</span>
              </div>
            </div>

            {budgetChallenge && (
              <div
                role="region"
                aria-label="One-time budget authorization"
                className="bg-warning-container text-on-warning-container border border-warm-mango rounded-[10px] p-4 flex flex-col gap-3"
              >
                <div className="flex flex-col gap-1">
                  <h3 className="font-title text-[15px] font-bold">
                    One-time budget authorization required
                  </h3>
                  <p className="text-[13px]">
                    Your combined checkout total is <strong>{budgetChallenge.required_amount_formatted}</strong>, which exceeds your saved default budget of <strong>{budgetChallenge.saved_budget_formatted}</strong> by <strong>{budgetChallenge.excess_formatted}</strong>. Authorizing applies to <strong>this checkout only</strong> — your saved profile budget stays {budgetChallenge.saved_budget_formatted}.
                  </p>
                </div>
                <label className="flex flex-col gap-1 text-[12px] font-semibold">
                  Authorized maximum for this checkout only (₹)
                  <input
                    type="number"
                    min={Math.ceil(budgetChallenge.required_amount_rupees)}
                    value={authorizedInput}
                    onChange={(e) => setAuthorizedInput(e.target.value)}
                    className="bg-warm-ivory border border-soft-neutral-border rounded-[8px] px-3 py-2 text-[14px] font-mono text-deep-charcoal"
                  />
                </label>
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleAuthorizeOneTimeBudget()}
                    className="flex-1 bg-deep-forest-green text-white px-4 py-2.5 rounded-[8px] font-label text-[13px] font-semibold hover:bg-on-primary-container disabled:opacity-50"
                  >
                    {busy ? 'Authorizing...' : `Authorize ₹${authorizedInput || budgetChallenge.required_amount_rupees} for this order only`}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRevokeBudget()}
                    className="border border-soft-neutral-border bg-surface-container px-4 py-2.5 rounded-[8px] font-label text-[13px] font-semibold text-deep-charcoal"
                  >
                    Keep {budgetChallenge.saved_budget_formatted} budget
                  </button>
                </div>
              </div>
            )}

            <button
              type="button"
              disabled={busy}
              onClick={handleGeneratePreview}
              className="w-full bg-deep-forest-green text-white px-4 py-3 rounded-[8px] font-label text-[14px] font-semibold hover:bg-on-primary-container disabled:opacity-50"
            >
              {busy ? 'Validating cart...' : 'Create order preview'}
            </button>
          </div>
        ) : (
          <div className="bg-surface-container border border-soft-neutral-border rounded-[12px] p-6 flex flex-col gap-5">
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div>
                <h2 className="font-headline text-[20px] font-bold text-deep-charcoal">
                  Step 2: Explicitly confirm your order
                </h2>
                <p className="text-[13px] text-muted-gray-green mt-0.5">
                  Preview verified against server records. No order has been placed yet.
                </p>
              </div>
              <span
                className={`font-mono text-[12px] font-semibold px-2.5 py-1 rounded-[6px] tabular-nums ${
                  secondsLeft !== null && secondsLeft <= 30
                    ? 'bg-error-container text-on-error-container'
                    : 'bg-success-container text-on-success-container'
                }`}
              >
                Expires in {secondsLeft ?? 0}s
              </span>
            </div>

            {previewData.separate_delivery_notice && (
              <div className="bg-warning-container text-on-warning-container border border-soft-neutral-border rounded-[8px] px-3 py-2 text-[13px]">
                {previewData.separate_delivery_notice}
              </div>
            )}

            <div className="bg-surface-container-low border border-soft-neutral-border rounded-[8px] p-4 flex flex-col gap-1.5 text-[13px]">
              <div><strong>Restaurants:</strong> {previewData.restaurant_count ?? 1} ({(previewData.groups ?? []).map((g) => g.restaurant.name).join(', ') || previewData.restaurant.name})</div>
              <div><strong>Deliver to:</strong> {previewData.delivery_address}</div>
              <div><strong>Confirmation ID:</strong> <code className="font-mono">{previewData.confirmation_id.slice(0, 14)}…</code> (hashed on server)</div>
            </div>

            <div className="flex flex-col gap-3 text-[14px]">
              {(previewData.groups ?? []).map((grp) => (
                <div key={grp.cart_id} className="border border-soft-neutral-border rounded-[8px] p-3 flex flex-col gap-1.5">
                  <div className="flex justify-between items-center font-semibold text-[13px]">
                    <span>{grp.restaurant.name} ({grp.restaurant.city})</span>
                    <span className="text-muted-gray-green font-normal">{grp.eta.label}</span>
                  </div>
                  {grp.items.map((it) => (
                    <div key={it.id} className="flex justify-between text-[13px]">
                      <span>{it.quantity}× {it.dish_name}</span>
                      <span className="font-mono tabular-nums">{it.line_total_formatted}</span>
                    </div>
                  ))}
                  <div className="flex justify-between text-[12px] font-semibold pt-1 border-t border-soft-neutral-border">
                    <span>Restaurant subtotal</span>
                    <span className="font-mono tabular-nums">{grp.subtotal_formatted}</span>
                  </div>
                </div>
              ))}
              <div className="flex justify-between text-muted-gray-green pt-2 border-t border-soft-neutral-border">
                <span>Subtotal</span>
                <span className="font-mono tabular-nums">{previewData.subtotal_formatted}</span>
              </div>
              <div className="flex justify-between text-muted-gray-green">
                <span>Delivery fee</span>
                <span className="font-mono tabular-nums">
                  {previewData.delivery_fee_paise === 0 ? 'Free' : previewData.delivery_fee_formatted}
                </span>
              </div>
              <div className="flex justify-between text-muted-gray-green">
                <span>Taxes &amp; charges</span>
                <span className="font-mono tabular-nums">
                  {previewData.tax_paise === 0 ? '₹0' : previewData.tax_formatted}
                </span>
              </div>
              <div className="flex justify-between pt-2 border-t border-soft-neutral-border font-bold text-[17px]">
                <span>Final total</span>
                <span className="font-mono tabular-nums">{previewData.total_formatted}</span>
              </div>
            </div>

            {previewData.budget_authorization && (
              <div className="bg-primary-container text-on-primary-container border border-soft-neutral-border rounded-[8px] px-3 py-2 text-[12px] flex items-center justify-between gap-2 flex-wrap">
                <span>
                  One-time budget authorized: <strong>{previewData.budget_authorization.authorized_budget_formatted}</strong> (saved default stays {previewData.budget_authorization.saved_budget_formatted ?? 'unset'}).
                </span>
                <button
                  type="button"
                  onClick={() => void handleRevokeBudget()}
                  className="font-semibold text-deep-forest-green hover:underline"
                >
                  Revoke override
                </button>
              </div>
            )}

            <div className="bg-primary-container text-on-primary-container rounded-[8px] p-3 text-[12px] flex flex-col gap-1">
              {previewData.validation_summary.map((line, i) => (
                <div key={i}>✓ {line}</div>
              ))}
              <div className="opacity-80 mt-1">{previewData.safety_disclaimer}</div>
            </div>

            {previewData.requires_high_value_ack && (
              <label className="bg-warning-container text-on-warning-container border border-warm-mango rounded-[8px] p-4 flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={highValueChecked}
                  onChange={(e) => setHighValueChecked(e.target.checked)}
                  className="mt-0.5 rounded border-warning text-deep-forest-green"
                />
                <span className="text-[13px] font-semibold">
                  {previewData.high_value_warning} I explicitly acknowledge this total is above ₹2,000.
                </span>
              </label>
            )}

            <div className="flex items-center gap-3 flex-wrap">
              <button
                type="button"
                onClick={() => setPreviewData(null)}
                className="flex-1 border border-soft-neutral-border bg-surface-container px-4 py-3 rounded-[8px] font-label text-[14px] font-semibold text-deep-charcoal hover:bg-surface-container-low"
              >
                Edit / cancel preview
              </button>
              <button
                type="button"
                disabled={busy || secondsLeft === 0 || (previewData.requires_high_value_ack && !highValueChecked)}
                onClick={handleConfirmPlaceOrder}
                className="flex-1 bg-warm-mango text-on-warm-mango px-4 py-3 rounded-[8px] font-label text-[14px] font-semibold hover:bg-tertiary-container disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {busy ? 'Placing order...' : `Confirm order • ${previewData.total_formatted}`}
              </button>
            </div>
          </div>
        )}
      </div>
    </Shell>
  );
}
