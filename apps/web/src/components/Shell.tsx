import React, { useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { CartPanel } from './CartPanel';

export function Shell({
  children,
  showRightCart = true,
  title = 'Genie Assistant',
}: {
  children: React.ReactNode;
  showRightCart?: boolean;
  title?: string;
}) {
  const { profile, cart, llmConfigured, conflictState, clearConflict, addDishToCart, logout } = useAuth();
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
  const navigate = useNavigate();

  const guardrailsLabel = profile
    ? [
        profile.diet.charAt(0).toUpperCase() + profile.diet.slice(1),
        ...profile.allergens.map((a) => `No ${a}`),
        profile.default_budget_paise ? `≤₹${Math.round(profile.default_budget_paise / 100)}` : null,
      ]
        .filter(Boolean)
        .join(' • ')
    : 'Not configured';

  const navItems = [
    { to: '/', label: 'Genie workspace', shortLabel: 'Genie', icon: 'auto_awesome' },
    { to: '/discover', label: 'Discover restaurants', shortLabel: 'Discover', icon: 'storefront' },
    { to: '/orders', label: 'Previous orders', shortLabel: 'Orders', icon: 'receipt_long' },
    { to: '/profile', label: 'Saved preferences', shortLabel: 'Profile', icon: 'tune' },
  ];

  const handleReplaceCart = async () => {
    if (!conflictState) return;
    await addDishToCart(conflictState.dishId, conflictState.quantity, true);
  };

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-warm-ivory text-deep-charcoal">
      {/* LEFT SIDEBAR — Desktop */}
      <aside
        aria-label="Primary navigation"
        className="hidden lg:flex lg:w-60 shrink-0 min-h-screen sticky top-0 h-screen bg-surface-container-low border-r border-soft-neutral-border flex-col justify-between p-4"
      >
        <div className="flex flex-col gap-6">
          <div className="flex items-center gap-2 px-1">
            <div className="w-9 h-9 rounded-[8px] bg-deep-forest-green flex items-center justify-center shrink-0" aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
                <path d="M12 3C7.5 3 4 6.8 4 11.2C4 16.5 8.5 20.5 12 21C15.5 20.5 20 16.5 20 11.2C20 6.8 16.5 3 12 3Z" stroke="#FAF8F3" strokeWidth="1.75" />
                <path d="M12 7V15M9 11L12 8L15 11" stroke="#A8CF65" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
            <div className="flex flex-col">
              <span className="font-title text-[16px] font-semibold text-deep-charcoal leading-tight">
                Twiggy Genie
              </span>
              <span className="font-label text-[11px] font-semibold text-muted-gray-green">
                AI Food Commerce
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => navigate('/', { state: { newChat: Date.now() } })}
            className="w-full inline-flex items-center justify-center gap-2 bg-deep-forest-green text-white px-3 py-2 rounded-[8px] font-label text-[14px] font-semibold hover:bg-on-primary-container transition-colors"
          >
            <span className="material-symbols-outlined text-[18px]" aria-hidden="true">add</span>
            New conversation
          </button>

          <nav className="flex flex-col gap-1" aria-label="Workspace sections">
            {navItems.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/'}
                className={({ isActive }) =>
                  `flex items-center gap-3 px-3 py-2 rounded-[8px] font-body text-[14px] transition-colors ${
                    isActive
                      ? 'bg-primary-container text-on-primary-container border border-soft-neutral-border font-semibold'
                      : 'text-outline hover:bg-surface-container hover:text-deep-charcoal'
                  }`
                }
              >
                <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                  {item.icon}
                </span>
                {item.label}
              </NavLink>
            ))}
          </nav>
        </div>

        <div className="pt-4 border-t border-soft-neutral-border flex flex-col gap-2">
          <div className="bg-surface-container border border-soft-neutral-border rounded-[8px] p-2.5 flex flex-col gap-0.5">
            <span className="font-label text-[11px] font-semibold text-muted-gray-green">
              Active guardrails
            </span>
            <span className="font-label text-[12px] font-semibold text-on-success-container">
              {guardrailsLabel}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 px-1">
            <div className="flex flex-col min-w-0">
              <span className="font-title text-[13px] font-semibold text-deep-charcoal truncate">
                {profile?.full_name || 'Guest User'}
              </span>
              <span className="font-body text-[12px] text-muted-gray-green truncate">
                {profile?.city ?? ''}
              </span>
            </div>
            <button
              type="button"
              onClick={logout}
              title="Sign out"
              className="p-1.5 rounded-[8px] text-outline hover:bg-surface-container hover:text-error transition-colors"
            >
              <span className="material-symbols-outlined text-[18px]">logout</span>
            </button>
          </div>
        </div>
      </aside>

      {/* CENTER CONTENT */}
      <div className="flex-1 min-w-0 flex flex-col min-h-screen pb-28 lg:pb-0">
        <header className="bg-surface-container border-b border-soft-neutral-border px-4 lg:px-6 py-3 flex items-center justify-between gap-3 sticky top-0 z-20">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              role="status"
              aria-label="MCP status"
              className={`inline-block w-2.5 h-2.5 rounded-full shrink-0 border ${
                llmConfigured
                  ? 'bg-fresh-lime border-deep-forest-green'
                  : 'bg-warm-mango border-warning'
              }`}
            />
            <h1 className="font-title text-[16px] font-semibold text-deep-charcoal truncate">
              {title}
            </h1>
            <span className="hidden sm:inline-flex font-label text-[11px] font-semibold bg-success-container text-on-success-container px-2 py-0.5 rounded-[6px] border border-soft-neutral-border">
              {llmConfigured ? 'Online • MCP Ready' : 'MCP Ready • LLM key needed'}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="hidden sm:inline-flex items-center gap-1 bg-surface-container-low px-3 py-1 rounded-[8px] border border-soft-neutral-border font-label text-[12px] font-semibold text-deep-charcoal">
              <span className="material-symbols-outlined text-deep-forest-green text-[15px]" aria-hidden="true">
                location_on
              </span>
              {profile?.city ?? 'City'}
            </span>
            {showRightCart && (
              <button
                type="button"
                onClick={() => setMobileCartOpen(true)}
                className="lg:hidden inline-flex items-center gap-1.5 bg-warm-mango text-on-warm-mango px-3 py-1.5 rounded-[8px] font-label text-[12px] font-semibold tabular-nums"
              >
                <span className="material-symbols-outlined text-[16px]">shopping_bag</span>
                {cart?.item_count ?? 0} • {cart?.total_formatted ?? '₹0'}
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 min-w-0 flex flex-col">{children}</main>
      </div>

      {/* RIGHT LIVE CART — Desktop */}
      {showRightCart && (
        <aside
          aria-label="Your cart"
          className="hidden lg:block w-[360px] shrink-0 sticky top-0 h-screen bg-surface-container border-l border-soft-neutral-border"
        >
          <CartPanel />
        </aside>
      )}

      {/* MOBILE BOTTOM NAVIGATION */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 bg-surface-container border-t border-soft-neutral-border grid grid-cols-4 px-2 py-2 z-30"
      >
        {navItems.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.to === '/'}
            className={({ isActive }) =>
              `flex flex-col items-center gap-0.5 py-1 rounded-[8px] font-label text-[11px] font-semibold ${
                isActive ? 'text-deep-forest-green bg-primary-container' : 'text-muted-gray-green'
              }`
            }
          >
            <span className="material-symbols-outlined text-[20px]" aria-hidden="true">
              {item.icon}
            </span>
            {item.shortLabel}
          </NavLink>
        ))}
      </nav>

      {/* MOBILE CART BOTTOM SHEET */}
      {mobileCartOpen && (
        <div className="lg:hidden fixed inset-0 z-50 bg-deep-charcoal/40 flex flex-col justify-end">
          <div className="bg-surface-container rounded-t-[16px] max-h-[85vh] overflow-hidden flex flex-col border-t border-soft-neutral-border">
            <CartPanel onCloseMobile={() => setMobileCartOpen(false)} />
          </div>
        </div>
      )}

      {/* SINGLE-RESTAURANT CART CONFLICT MODAL */}
      {conflictState && (
        <div className="fixed inset-0 z-50 bg-deep-charcoal/40 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-surface-container border border-soft-neutral-border rounded-[12px] p-6 max-w-md w-full flex flex-col gap-4">
            <h2 className="font-headline text-[18px] font-semibold text-deep-charcoal">
              Replace cart items?
            </h2>
            <p className="font-body text-[14px] text-muted-gray-green">
              Your cart currently contains items from <strong>{conflictState.currentName}</strong>.
              Twiggy supports one restaurant per order. Would you like to clear your current cart
              and add from <strong>{conflictState.requestedName}</strong>?
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={clearConflict}
                className="px-4 py-2 rounded-[8px] border border-soft-neutral-border font-label text-[13px] font-semibold text-deep-charcoal hover:bg-surface-container-low"
              >
                Keep current cart
              </button>
              <button
                type="button"
                onClick={handleReplaceCart}
                className="px-4 py-2 rounded-[8px] bg-deep-forest-green text-white font-label text-[13px] font-semibold hover:bg-on-primary-container"
              >
                Replace cart
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
