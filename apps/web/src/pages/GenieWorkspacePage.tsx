import React, { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { AgentState, DishSummary, OrderPreviewResult, ToolTraceEvent } from '@twiggy/contracts';
import { DishCard } from '../components/DishCard';
import { Shell } from '../components/Shell';
import { ToolActivityPanel } from '../components/ToolActivityPanel';
import {
  SpeechTranscript,
  VoiceInputButton,
  VoicePlaybackControls,
  VoiceRecordingIndicator,
  type VoiceState,
} from '../components/VoiceControls';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';
import {
  VOICE_INITIAL_TIMEOUT_MS,
  VOICE_SILENCE_TIMEOUT_MS,
  createSpeechRecognizer,
  speakText,
  stopSpeaking,
} from '../lib/speech';

interface RecommendedCard {
  restaurant_name: string;
  dish: DishSummary;
  accepts_orders: boolean;
}

interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  traces?: ToolTraceEvent[];
  preview?: OrderPreviewResult | null;
  cards?: RecommendedCard[];
  error?: boolean;
}

/**
 * Safely renders lightweight inline **bold**, `code`, and *italic* segments as React elements (no raw HTML injection).
 */
function renderInlineBold(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`|\*[^*\n]+\*)/g);
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={i} className="font-semibold text-deep-charcoal">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={i}
          className="font-mono text-[12px] bg-surface-container-low border border-soft-neutral-border px-1.5 py-0.5 rounded-[5px] text-deep-forest-green"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return (
        <em key={i} className="italic text-muted-gray-green">
          {part.slice(1, -1)}
        </em>
      );
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });
}

const STARTER_PROMPTS = [
  'Order something spicy under ₹300 that arrives in 30 minutes, no peanuts.',
  'Suggest Jain-friendly meals in my city.',
  'Show me vegetarian dishes under ₹350.',
  'What is in my cart right now?',
];

export function GenieWorkspacePage() {
  const { token, profile, cart, llmConfigured, refreshCart, setPreview, addDishToCart } = useAuth();
  const [addingDishId, setAddingDishId] = useState<string | null>(null);
  const location = useLocation();
  const navigate = useNavigate();
  const [conversationId, setConversationId] = useState<string | undefined>(undefined);
  const [agentState, setAgentState] = useState<AgentState>('IDLE');
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [liveTraces, setLiveTraces] = useState<ToolTraceEvent[]>([]);
  const [voiceState, setVoiceState] = useState<VoiceState>('idle');
  const [voiceLocale, setVoiceLocale] = useState<'en-IN' | 'hi-IN'>('en-IN');
  const [voiceTranscript, setVoiceTranscript] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [speakingTurnId, setSpeakingTurnId] = useState<string | null>(null);
  const recognizerRef = useRef<ReturnType<typeof createSpeechRecognizer>>(null);
  const userWantsListeningRef = useRef(false);
  const silenceTimerRef = useRef<number | null>(null);
  const committedTranscriptRef = useRef('');
  const sessionFinalRef = useRef('');
  const sessionInterimRef = useRef('');
  const hasHeardSpeechRef = useRef(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const clearSilenceTimer = () => {
    if (silenceTimerRef.current !== null) {
      window.clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
  };

  const stopVoiceSession = (nextState?: VoiceState) => {
    userWantsListeningRef.current = false;
    clearSilenceTimer();
    try {
      recognizerRef.current?.stop();
    } catch {
      // ignore if already stopped
    }
    const merged = [committedTranscriptRef.current, sessionFinalRef.current, sessionInterimRef.current]
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (merged) setVoiceTranscript(merged);
    setVoiceState(nextState ?? (merged ? 'ready' : 'idle'));
  };

  const scheduleSilenceStop = (ms: number) => {
    clearSilenceTimer();
    silenceTimerRef.current = window.setTimeout(() => {
      stopVoiceSession();
    }, ms);
  };

  useEffect(() => {
    return () => {
      userWantsListeningRef.current = false;
      clearSilenceTimer();
      recognizerRef.current?.abort();
      stopSpeaking();
    };
  }, []);

  const startRecognizerInstance = () => {
    const rec = createSpeechRecognizer(voiceLocale);
    if (!rec) {
      userWantsListeningRef.current = false;
      clearSilenceTimer();
      setVoiceError('Browser does not support SpeechRecognition.');
      setVoiceState('error');
      return;
    }
    recognizerRef.current = rec;
    sessionFinalRef.current = '';
    sessionInterimRef.current = '';

    rec.onresult = (event) => {
      let finals = '';
      let interim = '';
      for (let i = 0; i < event.results.length; i++) {
        const res = event.results[i];
        const piece = res?.[0]?.transcript ?? '';
        if (res?.isFinal) finals += piece + ' ';
        else interim += piece;
      }
      sessionFinalRef.current = finals.trim();
      sessionInterimRef.current = interim.trim();
      const combined = [committedTranscriptRef.current, sessionFinalRef.current, sessionInterimRef.current]
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (combined) {
        hasHeardSpeechRef.current = true;
        setVoiceTranscript(combined);
        // Reset silence timer on every heard word/phrase (allows natural 2-4s thinking pauses)
        scheduleSilenceStop(VOICE_SILENCE_TIMEOUT_MS);
      }
    };

    rec.onerror = (event) => {
      // Ignore benign pauses/no-speech/abort while our explicit silence timer controls stop
      if (event.error === 'no-speech' || event.error === 'aborted') {
        return;
      }
      userWantsListeningRef.current = false;
      clearSilenceTimer();
      setVoiceError(
        event.error === 'not-allowed'
          ? 'Microphone permission denied.'
          : `Speech error: ${event.error}`
      );
      setVoiceState('error');
    };

    rec.onend = () => {
      // Preserve words spoken before any browser-initiated session end
      const flushed = [committedTranscriptRef.current, sessionFinalRef.current, sessionInterimRef.current]
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      committedTranscriptRef.current = flushed;
      sessionFinalRef.current = '';
      sessionInterimRef.current = '';
      if (flushed) setVoiceTranscript(flushed);

      if (userWantsListeningRef.current) {
        // Browser ended continuous recognition early — seamlessly keep listening until silence timer or Stop
        try {
          startRecognizerInstance();
          return;
        } catch {
          userWantsListeningRef.current = false;
          clearSilenceTimer();
        }
      }
      setVoiceState((prev) => (prev === 'error' ? 'error' : flushed ? 'ready' : 'idle'));
    };

    rec.start();
  };

  const toggleVoice = () => {
    if (voiceState === 'listening') {
      stopVoiceSession();
      return;
    }
    stopSpeaking();
    setSpeakingTurnId(null);
    setVoiceError(null);
    committedTranscriptRef.current = '';
    sessionFinalRef.current = '';
    sessionInterimRef.current = '';
    hasHeardSpeechRef.current = false;
    setVoiceTranscript('');
    userWantsListeningRef.current = true;
    setVoiceState('listening');
    startRecognizerInstance();
    scheduleSilenceStop(VOICE_INITIAL_TIMEOUT_MS);
  };

  useEffect(() => {
    const state = location.state as { newChat?: number } | null;
    if (state?.newChat) {
      setConversationId(undefined);
      setTurns([]);
      setLiveTraces([]);
      setAgentState('IDLE');
    }
  }, [location.state]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [turns, liveTraces, busy]);

  const sendMessage = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || !token || busy) return;

    const userTurn: ChatTurn = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: trimmed,
      timestamp: new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }),
    };
    setTurns((prev) => [...prev, userTurn]);
    setInput('');
    setBusy(true);
    setLiveTraces([]);

    const traceMap = new Map<string, ToolTraceEvent>();
    let streamedReply = '';
    let latestPreview: OrderPreviewResult | null = null;
    let latestCards: RecommendedCard[] = [];
    let encounteredError: { code: string; message: string } | null = null;

    try {
      await api.streamAgentChat(
        token,
        { conversation_id: conversationId, message: trimmed },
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
          },
          onDone: (done) => {
            setConversationId(done.conversation_id);
            setAgentState(done.agent_state);
            if (done.preview) setPreview(done.preview);
            setTurns((prev) => [
              ...prev,
              {
                id: `a-${Date.now()}`,
                role: 'assistant',
                content: done.reply || streamedReply,
                timestamp: new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }),
                traces: done.tool_traces,
                preview: done.preview ?? latestPreview,
                cards: done.cards && done.cards.length > 0 ? done.cards : latestCards,
              },
            ]);
          },
          onError: (err) => {
            encounteredError = err;
            setTurns((prev) => [
              ...prev,
              {
                id: `e-${Date.now()}`,
                role: 'assistant',
                content: `${err.code}: ${err.message}`,
                timestamp: new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }),
                traces: Array.from(traceMap.values()),
                error: true,
              },
            ]);
          },
        }
      );

      if (!encounteredError) {
        await refreshCart().catch(() => {});
      }
    } catch (err) {
      const msg =
        err instanceof Error && /failed to fetch/i.test(err.message)
          ? 'Could not reach the Twiggy Genie server (network or CORS error). Make sure the backend is running on http://localhost:3001 and try again.'
          : err instanceof Error
            ? err.message
            : 'Unexpected network error while contacting Genie.';
      setTurns((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          role: 'assistant',
          content: `CONNECTION_ERROR: ${msg}`,
          timestamp: new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }),
          traces: Array.from(traceMap.values()),
          error: true,
        },
      ]);
    } finally {
      setLiveTraces([]);
      setBusy(false);
    }
  };

  return (
    <Shell title="Genie Assistant" showRightCart>
      <div className="flex-1 flex flex-col justify-between min-h-[calc(100vh-58px)]">
        <div className="flex-1 px-4 lg:px-6 py-6 max-w-4xl w-full mx-auto flex flex-col gap-6">
          {!llmConfigured && (
            <div className="bg-warning-container border border-soft-neutral-border text-on-warning-container rounded-[12px] p-4 flex items-start justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <span className="material-symbols-outlined text-[20px] mt-0.5 shrink-0">info</span>
                <div className="text-[13px]">
                  <strong>LLM key not configured yet.</strong> Set <code className="font-mono">GEMINI_API_KEY</code> in <code className="font-mono">twiggy-genie/.env</code> to enable Genie natural-language orchestration. Meanwhile, all REST APIs, Discover Restaurants, Menu, Cart, Preview, Order Placement, Live Tracking, and the remote <code className="font-mono">/mcp</code> server work end-to-end.
                </div>
              </div>
              <button
                type="button"
                onClick={() => navigate('/discover')}
                className="shrink-0 bg-deep-forest-green text-white px-3 py-1.5 rounded-[8px] font-label text-[12px] font-semibold"
              >
                Browse menu
              </button>
            </div>
          )}

          {/* Welcome Card matching Stitch export */}
          <section className="bg-surface-container border border-soft-neutral-border rounded-[12px] p-6 flex flex-col gap-4">
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div className="flex flex-col gap-1">
                <h2 className="font-headline text-[24px] font-bold text-deep-charcoal">
                  Hi{profile?.full_name ? `, ${profile.full_name.split(' ')[0]}` : ''}! I'm Genie. What would you like to eat today?
                </h2>
                <p className="font-body text-[15px] text-muted-gray-green">
                  Tell me what you're craving. I call Twiggy's live MCP tools to apply your {profile?.diet} preference
                  {profile?.allergens.length ? `, exclude ${profile.allergens.join(', ')}` : ''}, and calculate real ETAs.
                </p>
              </div>
              <span className="font-mono text-[11px] bg-surface-container-low text-muted-gray-green px-2.5 py-1 rounded-[6px] border border-soft-neutral-border">
                State: {agentState}
              </span>
            </div>
            <div className="grid sm:grid-cols-2 gap-2">
              {STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => setInput(prompt)}
                  className="text-left bg-warm-ivory border border-soft-neutral-border rounded-[8px] px-3 py-2.5 hover:border-deep-forest-green transition-colors flex items-center justify-between gap-2"
                >
                  <span className="font-body text-[13px] text-deep-charcoal">{prompt}</span>
                  <span className="material-symbols-outlined text-deep-forest-green text-[16px] shrink-0">
                    arrow_forward
                  </span>
                </button>
              ))}
            </div>
          </section>

          {/* Conversation Stream */}
          {turns.map((turn) =>
            turn.role === 'user' ? (
              <div key={turn.id} className="flex flex-col items-end gap-1">
                <div className="bg-deep-forest-green text-white px-4 py-3 rounded-[12px] max-w-xl">
                  <p className="font-body text-[15px]">{turn.content}</p>
                </div>
                <span className="font-label text-[11px] font-semibold text-muted-gray-green tabular-nums">
                  You • {turn.timestamp}
                </span>
              </div>
            ) : (
              <div key={turn.id} className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <div className="w-7 h-7 rounded-[8px] bg-deep-forest-green text-white flex items-center justify-center">
                      <span className="material-symbols-outlined text-[16px]">auto_awesome</span>
                    </div>
                    <span className="font-title text-[14px] font-semibold text-deep-charcoal">Genie</span>
                    <span className="font-label text-[11px] font-semibold text-muted-gray-green tabular-nums">
                      {turn.timestamp}
                    </span>
                  </div>
                  {!turn.error && (
                    <VoicePlaybackControls
                      isSpeaking={speakingTurnId === turn.id}
                      onSpeak={() => {
                        // Feedback-loop prevention: stop listening before speaking
                        recognizerRef.current?.stop();
                        setSpeakingTurnId(turn.id);
                        setVoiceState('speaking');
                        speakText(turn.content, {
                          locale: voiceLocale,
                          onEnd: () => {
                            setSpeakingTurnId(null);
                            setVoiceState('idle');
                          },
                          onError: () => {
                            setSpeakingTurnId(null);
                            setVoiceState('idle');
                          },
                        });
                      }}
                      onStop={() => {
                        setSpeakingTurnId(null);
                        setVoiceState('idle');
                      }}
                    />
                  )}
                </div>

                {turn.traces && turn.traces.length > 0 && (
                  <ToolActivityPanel traces={turn.traces} defaultOpen={true} />
                )}

                <div
                  className={`border rounded-[12px] p-4 ${
                    turn.error
                      ? 'bg-error-container border-error/30 text-on-error-container'
                      : 'bg-surface-container border-soft-neutral-border text-deep-charcoal'
                  }`}
                >
                  <p className="font-body text-[15px] whitespace-pre-wrap leading-relaxed">
                    {turn.error ? turn.content : renderInlineBold(turn.content)}
                  </p>
                </div>

                {turn.cards && turn.cards.length > 0 && (
                  <div className="grid sm:grid-cols-2 gap-3">
                    {turn.cards.map((c) => {
                      const qty = cart?.items.find((i) => i.dish_id === c.dish.id)?.quantity ?? 0;
                      return (
                        <DishCard
                          key={`${turn.id}-${c.dish.id}`}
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
                  <div className="bg-surface-container border border-warm-mango rounded-[12px] p-4 flex items-center justify-between gap-3">
                    <div>
                      <p className="font-title text-[14px] font-semibold text-deep-charcoal">
                        Order preview ready • {turn.preview.total_formatted}
                      </p>
                      <p className="font-body text-[13px] text-muted-gray-green">
                        {turn.preview.restaurant.name} • ETA {turn.preview.eta.label}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => navigate('/checkout')}
                      className="bg-warm-mango text-on-warm-mango px-4 py-2 rounded-[8px] font-label text-[13px] font-semibold"
                    >
                      Review & confirm
                    </button>
                  </div>
                )}
              </div>
            )
          )}

          {busy && (
            <div className="flex flex-col gap-3">
              <div className="flex items-center gap-2 text-muted-gray-green text-[13px]">
                <span className="material-symbols-outlined text-[18px] text-deep-forest-green">
                  progress_activity
                </span>
                Genie is calling MCP tools...
              </div>
              {liveTraces.length > 0 && <ToolActivityPanel traces={liveTraces} defaultOpen={true} />}
            </div>
          )}

          <div ref={bottomRef} />
        </div>

        {/* Sticky Bottom Composer with Voice + Hinglish/Hindi Locale */}
        <footer className="bg-surface-container border-t border-soft-neutral-border px-4 lg:px-6 py-3 sticky bottom-16 lg:bottom-0 z-10">
          <div className="max-w-4xl mx-auto flex flex-col gap-2">
            <VoiceRecordingIndicator state={voiceState} locale={voiceLocale} error={voiceError} />
            <SpeechTranscript
              transcript={voiceTranscript}
              onChange={(val) => {
                committedTranscriptRef.current = val;
                setVoiceTranscript(val);
              }}
              onDiscard={() => {
                stopVoiceSession('idle');
                committedTranscriptRef.current = '';
                setVoiceTranscript('');
              }}
              onSubmit={() => {
                const toSend = voiceTranscript.trim();
                stopVoiceSession('idle');
                committedTranscriptRef.current = '';
                setVoiceTranscript('');
                if (toSend) void sendMessage(toSend);
              }}
            />
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void sendMessage(input);
              }}
              className="flex items-center gap-2"
            >
              <select
                value={voiceLocale}
                onChange={(e) => setVoiceLocale(e.target.value as 'en-IN' | 'hi-IN')}
                aria-label="Voice language"
                className="bg-warm-ivory border border-soft-neutral-border rounded-[8px] px-2 py-2.5 text-[12px] font-semibold text-deep-charcoal"
              >
                <option value="en-IN">EN / Hinglish</option>
                <option value="hi-IN">हिन्दी</option>
              </select>
              <label htmlFor="genie-composer" className="sr-only">
                Tell Genie what you're craving
              </label>
              <input
                id="genie-composer"
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                disabled={busy}
                placeholder="Type or speak in English, Hindi, or Hinglish..."
                className="flex-1 bg-warm-ivory text-deep-charcoal placeholder:text-outline border border-soft-neutral-border rounded-[8px] px-4 py-2.5 text-[14px] focus:border-deep-forest-green focus:ring-2 focus:ring-primary-container focus:outline-none disabled:opacity-60"
              />
              <VoiceInputButton state={voiceState} onToggle={toggleVoice} disabled={busy} />
              <button
                type="submit"
                disabled={busy || !input.trim()}
                className="inline-flex items-center gap-1.5 bg-deep-forest-green text-white px-4 py-2.5 rounded-[8px] font-label text-[14px] font-semibold hover:bg-on-primary-container transition-colors disabled:opacity-50"
              >
                Send
                <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                  arrow_upward
                </span>
              </button>
            </form>
          </div>
        </footer>
      </div>
    </Shell>
  );
}
