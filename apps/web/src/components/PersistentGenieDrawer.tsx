import React, { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { extractPageContextFromPath, useGenie } from '../context/GenieContext';
import { DishCard } from './DishCard';
import { renderInlineMarkdown } from './MessageFormatting';
import { ToolActivityPanel } from './ToolActivityPanel';

/**
 * Persistent global Genie launcher & docked side drawer shown on all authenticated routes
 * EXCEPT `/` (where the full-page GenieWorkspacePage already renders the exact same conversation).
 */
export function PersistentGenieDrawer() {
  const location = useLocation();
  const navigate = useNavigate();
  const { cart, addDishToCart, llmConfigured } = useAuth();
  const {
    conversations,
    conversationId,
    agentState,
    turns,
    liveTraces,
    busy,
    loadingHistory,
    hasUnreadReply,
    drawerOpen,
    drawerExpanded,
    setDrawerOpen,
    setDrawerExpanded,
    selectConversation,
    deleteConversation,
    startNewConversation,
    sendMessage,
  } = useGenie();

  const [input, setInput] = useState('');
  const [showHistory, setShowHistory] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [addingDishId, setAddingDishId] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  // Full-page Genie workspace already displays the active conversation on `/`
  const isHomeWorkspace = location.pathname === '/';

  useEffect(() => {
    if (drawerOpen && !isHomeWorkspace) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [drawerOpen, isHomeWorkspace, turns.length, liveTraces.length, busy]);

  if (isHomeWorkspace) return null;

  const pageContext = extractPageContextFromPath(location.pathname);
  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || busy) return;
    setInput('');
    void sendMessage(trimmed, pageContext);
  };

  return (
    <>
      {/* Floating Launcher Pill (Desktop & Mobile) */}
      {!drawerOpen && (
        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          aria-label="Open Genie assistant"
          className="fixed bottom-20 right-4 lg:bottom-6 lg:right-6 z-40 inline-flex items-center gap-2 bg-deep-forest-green text-white px-4 py-3 rounded-full shadow-lg border border-fresh-lime/30 hover:bg-on-primary-container transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-mango"
        >
          <span className="relative flex h-2.5 w-2.5">
            {busy && (
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-fresh-lime opacity-75" />
            )}
            <span
              className={`relative inline-flex rounded-full h-2.5 w-2.5 ${
                hasUnreadReply
                  ? 'bg-warm-mango'
                  : busy || llmConfigured
                    ? 'bg-fresh-lime'
                    : 'bg-outline'
              }`}
            />
          </span>
          <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
            auto_awesome
          </span>
          <span className="font-label text-[13px] font-semibold">
            {busy ? 'Genie working…' : turns.length > 0 ? 'Continue Genie chat' : 'Ask Genie'}
          </span>
          {turns.length > 0 && (
            <span className="font-mono text-[11px] bg-white/15 px-1.5 py-0.5 rounded-full tabular-nums">
              {turns.length}
            </span>
          )}
          {hasUnreadReply && (
            <span className="ml-0.5 inline-flex items-center px-1.5 py-0.5 rounded-full bg-warm-mango text-on-warm-mango text-[10px] font-bold">
              New
            </span>
          )}
        </button>
      )}

      {/* Docked Side Panel (Desktop) / Bottom Sheet (Mobile) */}
      {drawerOpen && (
        <div
          role="dialog"
          aria-label="Persistent Genie assistant"
          className={`fixed z-50 bg-surface-container border border-soft-neutral-border shadow-2xl flex flex-col overflow-hidden bottom-0 left-0 right-0 h-[82vh] rounded-t-[16px] lg:top-0 lg:bottom-0 lg:left-auto lg:right-0 lg:h-screen lg:rounded-t-none lg:border-l lg:border-t-0 transition-all ${
            drawerExpanded ? 'lg:w-[560px]' : 'lg:w-[410px]'
          }`}
        >
          {/* Drawer Header */}
          <div className="px-4 py-3 bg-surface-container-low border-b border-soft-neutral-border flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-7 h-7 rounded-[8px] bg-deep-forest-green text-white flex items-center justify-center shrink-0">
                <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                  auto_awesome
                </span>
              </div>
              <div className="flex flex-col min-w-0">
                <span className="font-title text-[14px] font-semibold text-deep-charcoal truncate">
                  Genie Assistant
                </span>
                <span className="font-mono text-[10px] text-muted-gray-green truncate">
                  {busy ? 'Streaming MCP response…' : `State: ${agentState}`}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setShowHistory((v) => !v)}
                title="Switch conversation"
                aria-label="Conversation history"
                className="p-1.5 rounded-[6px] text-outline hover:bg-surface-container hover:text-deep-charcoal"
              >
                <span className="material-symbols-outlined text-[18px]">history</span>
              </button>
              <button
                type="button"
                onClick={() => startNewConversation()}
                disabled={busy}
                title="New conversation"
                aria-label="New conversation"
                className="p-1.5 rounded-[6px] text-outline hover:bg-surface-container hover:text-deep-charcoal disabled:opacity-40"
              >
                <span className="material-symbols-outlined text-[18px]">add_comment</span>
              </button>
              <button
                type="button"
                onClick={() => setDrawerExpanded(!drawerExpanded)}
                title={drawerExpanded ? 'Compact width' : 'Expand width'}
                aria-label={drawerExpanded ? 'Compact width' : 'Expand width'}
                className="hidden lg:inline-flex p-1.5 rounded-[6px] text-outline hover:bg-surface-container hover:text-deep-charcoal"
              >
                <span className="material-symbols-outlined text-[18px]">
                  {drawerExpanded ? 'close_fullscreen' : 'open_in_full'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setDrawerOpen(false);
                  navigate('/');
                }}
                title="Open full workspace"
                aria-label="Open full Genie workspace"
                className="p-1.5 rounded-[6px] text-outline hover:bg-surface-container hover:text-deep-charcoal"
              >
                <span className="material-symbols-outlined text-[18px]">open_in_new</span>
              </button>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                title="Minimize"
                aria-label="Minimize Genie assistant"
                className="p-1.5 rounded-[6px] text-outline hover:bg-surface-container hover:text-deep-charcoal"
              >
                <span className="material-symbols-outlined text-[18px]">close</span>
              </button>
            </div>
          </div>

          {/* Optional Conversation History Switcher */}
          {showHistory && (
            <div className="max-h-44 overflow-y-auto bg-warm-ivory border-b border-soft-neutral-border p-2 flex flex-col gap-1 shrink-0">
              <div className="flex items-center justify-between px-2 py-1 text-[11px] font-semibold text-muted-gray-green">
                <span>Recent conversations</span>
                <button
                  type="button"
                  onClick={() => {
                    startNewConversation();
                    setShowHistory(false);
                  }}
                  className="text-deep-forest-green hover:underline"
                >
                  + New chat
                </button>
              </div>
              {conversations.length === 0 ? (
                <p className="px-2 py-2 text-[12px] text-muted-gray-green">No saved conversations yet.</p>
              ) : (
                conversations.map((c) => (
                  <div key={c.id} className="flex items-center gap-1">
                    {confirmDeleteId === c.id ? (
                      <div className="flex-1 flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[8px] bg-error-container text-on-error-container text-[11px]">
                        <span className="font-semibold">Delete permanently?</span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={async () => {
                              await deleteConversation(c.id);
                              setConfirmDeleteId(null);
                            }}
                            className="font-bold text-error hover:underline"
                          >
                            Delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="text-muted-gray-green hover:underline"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={async () => {
                            await selectConversation(c.id);
                            setShowHistory(false);
                          }}
                          className={`flex-1 min-w-0 text-left px-2.5 py-2 rounded-[8px] text-[12px] transition-colors flex items-center justify-between gap-2 ${
                            c.id === conversationId
                              ? 'bg-primary-container text-on-primary-container font-semibold'
                              : 'hover:bg-surface-container text-deep-charcoal'
                          }`}
                        >
                          <span className="truncate">{c.title}</span>
                          <span className="font-mono text-[10px] text-muted-gray-green shrink-0">
                            {c.agent_state}
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={busy && c.id === conversationId}
                          onClick={() => setConfirmDeleteId(c.id)}
                          aria-label={`Delete ${c.title}`}
                          title="Delete conversation"
                          className="p-1.5 rounded-[6px] text-outline/60 hover:text-error hover:bg-error-container/40 shrink-0"
                        >
                          <span className="material-symbols-outlined text-[15px]">delete</span>
                        </button>
                      </>
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          {/* Subtle context pill */}
          {(pageContext.restaurant_id || pageContext.order_id) && (
            <div className="px-4 py-1.5 bg-warm-ivory border-b border-soft-neutral-border text-[11px] text-muted-gray-green flex items-center gap-1.5 shrink-0">
              <span className="material-symbols-outlined text-[14px] text-deep-forest-green">visibility</span>
              <span>
                Context:{' '}
                {pageContext.restaurant_id
                  ? `viewing restaurant ${pageContext.restaurant_id}`
                  : `viewing order ${pageContext.order_id?.slice(0, 8)}…`}
              </span>
            </div>
          )}

          {/* Conversation Scroll Area */}
          <div className="flex-1 overflow-y-auto px-4 py-4 flex flex-col gap-3">
            {loadingHistory ? (
              <div className="text-[13px] text-muted-gray-green text-center py-8">
                Restoring conversation...
              </div>
            ) : turns.length === 0 ? (
              <div className="bg-warm-ivory border border-soft-neutral-border rounded-[12px] p-4 text-[13px] text-muted-gray-green flex flex-col gap-1.5">
                <p className="font-semibold text-deep-charcoal">Same chat everywhere you browse</p>
                <p>
                  Ask Genie to search, compare, add to cart, or check order status. Your conversation stays intact as you move across pages.
                </p>
              </div>
            ) : (
              turns.map((turn) =>
                turn.role === 'user' ? (
                  <div key={turn.id} className="flex flex-col items-end gap-0.5">
                    <div className="bg-deep-forest-green text-white px-3.5 py-2.5 rounded-[12px] max-w-[88%] text-[13px]">
                      {turn.content}
                    </div>
                    <span className="text-[10px] font-semibold text-muted-gray-green tabular-nums">
                      You • {turn.timestamp}
                    </span>
                  </div>
                ) : (
                  <div key={turn.id} className="flex flex-col gap-2">
                    {turn.traces && turn.traces.length > 0 && (
                      <ToolActivityPanel traces={turn.traces} defaultOpen={false} />
                    )}
                    <div
                      className={`border rounded-[12px] px-3.5 py-2.5 text-[13px] leading-relaxed whitespace-pre-wrap ${
                        turn.error
                          ? 'bg-error-container border-error/30 text-on-error-container'
                          : 'bg-warm-ivory border-soft-neutral-border text-deep-charcoal'
                      }`}
                    >
                      {turn.error ? turn.content : renderInlineMarkdown(turn.content)}
                    </div>
                    {turn.cards && turn.cards.length > 0 && (
                      <div className="flex flex-col gap-2">
                        {turn.cards.map((c) => {
                          const qty = cart?.items.find((i) => i.dish_id === c.dish.id)?.quantity ?? 0;
                          return (
                            <DishCard
                              key={`${turn.id}-d-${c.dish.id}`}
                              dish={c.dish}
                              restaurantName={c.restaurant_name}
                              inCartQty={qty}
                              disabled={!c.accepts_orders}
                              adding={addingDishId === c.dish.id}
                              onAdd={async (dishId) => {
                                setAddingDishId(dishId);
                                try {
                                  await addDishToCart(dishId, 1);
                                } finally {
                                  setAddingDishId(null);
                                }
                              }}
                            />
                          );
                        })}
                      </div>
                    )}
                    {turn.preview && (
                      <button
                        type="button"
                        onClick={() => {
                          setDrawerOpen(false);
                          navigate('/checkout');
                        }}
                        className="w-full bg-warm-mango text-on-warm-mango px-3 py-2 rounded-[8px] font-label text-[12px] font-semibold flex items-center justify-between"
                      >
                        <span>Review preview • {turn.preview.total_formatted}</span>
                        <span className="material-symbols-outlined text-[16px]">arrow_forward</span>
                      </button>
                    )}
                    <span className="text-[10px] font-semibold text-muted-gray-green tabular-nums">
                      Genie • {turn.timestamp}
                    </span>
                  </div>
                )
              )
            )}

            {busy && (
              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-1.5 text-[12px] text-muted-gray-green">
                  <span className="material-symbols-outlined text-[16px] text-deep-forest-green">
                    progress_activity
                  </span>
                  Genie is running MCP tools…
                </div>
                {liveTraces.length > 0 && <ToolActivityPanel traces={liveTraces} defaultOpen={true} />}
              </div>
            )}
            <div ref={bottomRef} />
          </div>

          {/* Drawer Composer */}
          <form
            onSubmit={handleSend}
            className="px-3 py-3 bg-surface-container-low border-t border-soft-neutral-border flex items-center gap-2 shrink-0"
          >
            <label htmlFor="persistent-genie-input" className="sr-only">
              Message Genie
            </label>
            <input
              id="persistent-genie-input"
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={busy}
              placeholder="Ask Genie about this page or your cart…"
              className="flex-1 bg-surface-container border border-soft-neutral-border rounded-[8px] px-3 py-2 text-[13px] focus:outline-none focus:ring-2 focus:ring-deep-forest-green"
            />
            <button
              type="submit"
              disabled={busy || !input.trim()}
              className="bg-deep-forest-green text-white px-3 py-2 rounded-[8px] font-label text-[12px] font-semibold hover:bg-on-primary-container disabled:opacity-50 shrink-0"
            >
              Send
            </button>
          </form>
        </div>
      )}
    </>
  );
}
