import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type {
  AgentState,
  DishSummary,
  OrderPreviewResult,
  PageContext,
  ToolTraceEvent,
} from '@twiggy/contracts';
import { useAuth } from './AuthContext';
import { api } from '../lib/api';

export interface RecommendedCard {
  restaurant_name: string;
  dish: DishSummary;
  accepts_orders: boolean;
}

export interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  traces?: ToolTraceEvent[];
  preview?: OrderPreviewResult | null;
  cards?: RecommendedCard[];
  error?: boolean;
}

export interface ConversationSummary {
  id: string;
  title: string;
  agent_state: AgentState;
  updated_at: string;
}

interface GenieContextValue {
  conversations: ConversationSummary[];
  conversationId: string | undefined;
  agentState: AgentState;
  turns: ChatTurn[];
  liveTraces: ToolTraceEvent[];
  busy: boolean;
  loadingHistory: boolean;
  hasUnreadReply: boolean;
  drawerOpen: boolean;
  drawerExpanded: boolean;
  setDrawerOpen: (open: boolean) => void;
  setDrawerExpanded: (expanded: boolean) => void;
  clearUnread: () => void;
  refreshConversations: () => Promise<void>;
  selectConversation: (id: string) => Promise<void>;
  deleteConversation: (id: string) => Promise<boolean>;
  startNewConversation: () => void;
  sendMessage: (text: string, pageContext?: PageContext) => Promise<void>;
}

const GenieContext = createContext<GenieContextValue | null>(null);

function formatTurnTime(iso?: string): string {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
}

function dedupeTurns(items: ChatTurn[]): ChatTurn[] {
  const seen = new Set<string>();
  const out: ChatTurn[] = [];
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

export function extractPageContextFromPath(pathname: string): PageContext {
  const restMatch = /^\/restaurants\/([^/]+)/.exec(pathname);
  const orderMatch = /^\/orders\/([0-9a-f-]{36})/i.exec(pathname);
  return {
    path: pathname,
    ...(restMatch?.[1] ? { restaurant_id: decodeURIComponent(restMatch[1]) } : {}),
    ...(orderMatch?.[1] ? { order_id: orderMatch[1] } : {}),
  };
}

export function GenieProvider({ children }: { children: React.ReactNode }) {
  const { token, profile, refreshCart, setPreview } = useAuth();

  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [conversationId, setConversationId] = useState<string | undefined>(undefined);
  const [agentState, setAgentState] = useState<AgentState>('IDLE');
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [liveTraces, setLiveTraces] = useState<ToolTraceEvent[]>([]);
  const [busy, setBusy] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [hasUnreadReply, setHasUnreadReply] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerExpanded, setDrawerExpanded] = useState(false);

  const activeStreamAbortRef = useRef<AbortController | null>(null);
  const orderUnsubscribersRef = useRef<Map<string, () => void>>(new Map());
  const lastSeenOrderStatusRef = useRef<Map<string, string>>(new Map());
  const activeUserIdRef = useRef<string | null>(null);
  const busyRef = useRef(false);
  const drawerOpenRef = useRef(false);
  const restoredForUserRef = useRef<string | null>(null);

  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  useEffect(() => {
    drawerOpenRef.current = drawerOpen;
    if (drawerOpen) setHasUnreadReply(false);
  }, [drawerOpen]);

  const clearOrderSubscriptions = useCallback(() => {
    for (const unsub of orderUnsubscribersRef.current.values()) {
      unsub();
    }
    orderUnsubscribersRef.current.clear();
    lastSeenOrderStatusRef.current.clear();
  }, []);

  // G3: Push real-time order lifecycle transitions directly into the active Genie chat thread
  const watchOrderInChat = useCallback(
    (tok: string, orderId: string) => {
      if (!orderId || orderUnsubscribersRef.current.has(orderId)) return;
      const unsub = api.subscribeOrderEvents(tok, orderId, {
        onUpdate: (ev) => {
          const prevStatus = lastSeenOrderStatusRef.current.get(ev.orderId);
          lastSeenOrderStatusRef.current.set(ev.orderId, ev.status);
          // Skip initial snapshot duplicate; announce every real status transition in chat
          if (!prevStatus || prevStatus === ev.status) return;
          setTurns((prev) =>
            dedupeTurns([
              ...prev,
              {
                id: `order-sse-${ev.orderId}-${ev.status}-${ev.updatedAt}`,
                role: 'assistant',
                content: `Live order update (\`${ev.orderId.slice(0, 8)}…\`): **${prevStatus} → ${ev.status}**${ev.reason ? ` — ${ev.reason}` : ''}`,
                timestamp: formatTurnTime(ev.updatedAt),
              },
            ])
          );
          if (!drawerOpenRef.current && window.location.pathname !== '/') {
            setHasUnreadReply(true);
          }
          if (ev.status === 'DELIVERED' || ev.status === 'CANCELLED') {
            orderUnsubscribersRef.current.get(ev.orderId)?.();
            orderUnsubscribersRef.current.delete(ev.orderId);
          }
        },
        onError: () => {
          orderUnsubscribersRef.current.delete(orderId);
        },
      });
      orderUnsubscribersRef.current.set(orderId, unsub);
    },
    []
  );

  const resetAllState = useCallback(() => {
    activeStreamAbortRef.current?.abort();
    activeStreamAbortRef.current = null;
    clearOrderSubscriptions();
    setConversations([]);
    setConversationId(undefined);
    setAgentState('IDLE');
    setTurns([]);
    setLiveTraces([]);
    setBusy(false);
    setLoadingHistory(false);
    setHasUnreadReply(false);
    setDrawerOpen(false);
    restoredForUserRef.current = null;
  }, []);

  const hydrateConversation = useCallback(
    async (tok: string, id: string) => {
      const detail = await api.getConversation(tok, id);
      if (activeUserIdRef.current === null) return;
      setConversationId(detail.conversation.id);
      setAgentState(detail.conversation.agent_state);
      if (detail.conversation.pending_preview_snapshot) {
        setPreview({
          ...detail.conversation.pending_preview_snapshot,
          confirmation_id: '[STORED_SERVER_SIDE]',
        });
      }
      const mapped: ChatTurn[] = detail.messages
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .map((m) => ({
          id: m.id,
          role: m.role === 'user' ? 'user' : 'assistant',
          content: m.content,
          timestamp: formatTurnTime(m.created_at),
          traces: m.metadata?.tool_traces,
          cards: m.metadata?.cards,
          preview: m.metadata?.preview ?? null,
        }));
      setTurns(dedupeTurns(mapped));
    },
    [setPreview]
  );

  const refreshConversations = useCallback(async () => {
    if (!token) return;
    try {
      const list = await api.listConversations(token);
      setConversations(
        list.map((c) => ({
          id: c.id,
          title: c.title,
          agent_state: c.agent_state,
          updated_at: c.updated_at,
        }))
      );
    } catch {
      // non-fatal
    }
  }, [token]);

  // Restore latest persisted conversation on login/refresh; wipe completely on logout/user switch
  useEffect(() => {
    const userId = profile?.id ?? null;
    if (!token || !userId) {
      if (activeUserIdRef.current !== null) {
        activeUserIdRef.current = null;
        resetAllState();
      }
      return;
    }

    if (activeUserIdRef.current !== userId) {
      // Different authenticated user logged in: isolate memory strictly
      activeStreamAbortRef.current?.abort();
      activeStreamAbortRef.current = null;
      activeUserIdRef.current = userId;
      restoredForUserRef.current = null;
      setTurns([]);
      setConversationId(undefined);
      setLiveTraces([]);
      setBusy(false);
      setHasUnreadReply(false);
    }

    if (restoredForUserRef.current === userId) return;
    restoredForUserRef.current = userId;

    let cancelled = false;
    (async () => {
      setLoadingHistory(true);
      try {
        const list = await api.listConversations(token);
        if (cancelled) return;
        setConversations(
          list.map((c) => ({
            id: c.id,
            title: c.title,
            agent_state: c.agent_state,
            updated_at: c.updated_at,
          }))
        );
        if (list.length > 0 && list[0]) {
          await hydrateConversation(token, list[0].id);
        }
      } catch {
        // leave empty cleanly if no history yet
      } finally {
        if (!cancelled) setLoadingHistory(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [token, profile?.id, hydrateConversation, resetAllState]);

  useEffect(() => {
    return () => clearOrderSubscriptions();
  }, [clearOrderSubscriptions]);

  const selectConversation = useCallback(
    async (id: string) => {
      if (!token || id === conversationId || busyRef.current) return;
      setLoadingHistory(true);
      setLiveTraces([]);
      try {
        await hydrateConversation(token, id);
        setHasUnreadReply(false);
      } finally {
        setLoadingHistory(false);
      }
    },
    [token, conversationId, hydrateConversation]
  );

  const startNewConversation = useCallback(() => {
    if (busyRef.current) return;
    setConversationId(undefined);
    setTurns([]);
    setLiveTraces([]);
    setAgentState('IDLE');
    setHasUnreadReply(false);
    setPreview(null);
  }, [setPreview]);

  const deleteConversation = useCallback(
    async (id: string): Promise<boolean> => {
      if (!token) return false;
      if (busyRef.current && id === conversationId) return false;
      try {
        await api.deleteConversation(token, id);
        const remaining = conversations.filter((c) => c.id !== id);
        setConversations(remaining);
        if (id === conversationId) {
          if (remaining.length > 0 && remaining[0]) {
            await hydrateConversation(token, remaining[0].id);
          } else {
            startNewConversation();
          }
        }
        return true;
      } catch {
        return false;
      }
    },
    [token, conversationId, conversations, hydrateConversation, startNewConversation]
  );

  const sendMessage = useCallback(
    async (text: string, pageContext?: PageContext) => {
      const trimmed = text.trim();
      if (!trimmed || !token || busyRef.current) return;

      const userTurnId = `local-u-${Date.now()}`;
      const userTurn: ChatTurn = {
        id: userTurnId,
        role: 'user',
        content: trimmed,
        timestamp: formatTurnTime(),
      };
      setTurns((prev) => [...prev, userTurn]);
      setBusy(true);
      busyRef.current = true;
      setLiveTraces([]);

      const traceMap = new Map<string, ToolTraceEvent>();
      const streamingTurnId = `local-stream-${Date.now()}`;
      let streamedReply = '';
      let latestPreview: OrderPreviewResult | null = null;
      let latestCards: RecommendedCard[] = [];
      let encounteredError: { code: string; message: string } | null = null;

      // Abort ONLY on logout/user-switch — NEVER on route navigation!
      const abortController = new AbortController();
      activeStreamAbortRef.current = abortController;

      try {
        await api.streamAgentChat(
          token,
          {
            conversation_id: conversationId,
            message: trimmed,
            page_context: pageContext,
          },
          {
            onState: (s) => setAgentState(s),
            onToolTrace: (t) => {
              traceMap.set(t.trace_id, t);
              setLiveTraces(Array.from(traceMap.values()));
            },
            onPreview: (p) => {
              latestPreview = p;
              setPreview(p);
            },
            onCards: (cards) => {
              latestCards = cards;
            },
            onToken: (delta) => {
              streamedReply += delta;
              const snapshot = streamedReply;
              setTurns((prev) => {
                const exists = prev.some((t) => t.id === streamingTurnId);
                if (exists) {
                  return prev.map((t) => (t.id === streamingTurnId ? { ...t, content: snapshot } : t));
                }
                return [
                  ...prev,
                  {
                    id: streamingTurnId,
                    role: 'assistant' as const,
                    content: snapshot,
                    timestamp: formatTurnTime(),
                    traces: Array.from(traceMap.values()),
                  },
                ];
              });
            },
            onDone: (done) => {
              setConversationId(done.conversation_id);
              setAgentState(done.agent_state);
              if (done.preview) setPreview(done.preview);
              setTurns((prev) => {
                const withoutStream = prev.filter((t) => t.id !== streamingTurnId);
                return dedupeTurns([
                  ...withoutStream,
                  {
                    id: `local-a-${Date.now()}`,
                    role: 'assistant',
                    content: done.reply || streamedReply,
                    timestamp: formatTurnTime(),
                    traces: done.tool_traces,
                    preview: done.preview ?? latestPreview,
                    cards: done.cards && done.cards.length > 0 ? done.cards : latestCards,
                  },
                ]);
              });
              // G3: Automatically subscribe chat thread to live SSE updates for newly placed/tracked orders
              for (const tr of done.tool_traces ?? []) {
                if (tr.status === 'completed' && (tr.tool_name === 'place_order' || tr.tool_name === 'track_order')) {
                  const rs = tr.result_summary as { order_id?: unknown; order_ids?: unknown } | undefined;
                  if (typeof rs?.order_id === 'string') watchOrderInChat(token, rs.order_id);
                  if (Array.isArray(rs?.order_ids)) {
                    for (const oid of rs.order_ids) {
                      if (typeof oid === 'string') watchOrderInChat(token, oid);
                    }
                  }
                }
              }
              if (!drawerOpenRef.current && window.location.pathname !== '/') {
                setHasUnreadReply(true);
              }
            },
            onError: (err) => {
              encounteredError = err;
              setTurns((prev) => [
                ...prev,
                {
                  id: `local-e-${Date.now()}`,
                  role: 'assistant',
                  content: `${err.code}: ${err.message}`,
                  timestamp: formatTurnTime(),
                  traces: Array.from(traceMap.values()),
                  error: true,
                },
              ]);
            },
          },
          { signal: abortController.signal }
        );

        if (!encounteredError) {
          await refreshCart().catch(() => {});
          await refreshConversations().catch(() => {});
        }
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        const msg =
          err instanceof Error && /failed to fetch/i.test(err.message)
            ? 'Could not reach the Twiggy Genie server (network or CORS error). Make sure the backend is running on http://localhost:3001 and try again.'
            : err instanceof Error
              ? err.message
              : 'Unexpected network error while contacting Genie.';
        setTurns((prev) => [
          ...prev,
          {
            id: `local-e-${Date.now()}`,
            role: 'assistant',
            content: `CONNECTION_ERROR: ${msg}`,
            timestamp: formatTurnTime(),
            traces: Array.from(traceMap.values()),
            error: true,
          },
        ]);
      } finally {
        if (activeStreamAbortRef.current === abortController) {
          activeStreamAbortRef.current = null;
        }
        setLiveTraces([]);
        setBusy(false);
        busyRef.current = false;
      }
    },
    [token, conversationId, refreshCart, refreshConversations, setPreview, watchOrderInChat]
  );

  return (
    <GenieContext.Provider
      value={{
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
        clearUnread: () => setHasUnreadReply(false),
        refreshConversations,
        selectConversation,
        deleteConversation,
        startNewConversation,
        sendMessage,
      }}
    >
      {children}
    </GenieContext.Provider>
  );
}

export function useGenie() {
  const ctx = useContext(GenieContext);
  if (!ctx) throw new Error('useGenie must be used inside GenieProvider');
  return ctx;
}
