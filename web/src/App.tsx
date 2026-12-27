import { useEffect, useRef, useState } from 'react';
import {
  CloudSun,
  MessageSquare,
  Mic,
  MicOff,
  Send,
  ShieldCheck,
  Sparkles,
  Store,
  User,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { apiFetch, getStoredToken, setStoredToken, streamGenieChat, type AuthResponse } from './api';
import { CartSidebar } from './components/CartSidebar';
import { GroupOrderView } from './components/GroupOrderView';
import { MessageView } from './components/MessageView';
import { ProfileModal } from './components/ProfileModal';
import { RestaurantsView } from './components/RestaurantsView';
import type {
  CartView,
  ChatMessage,
  Diet,
  OrderRecord,
  ToolTraceEntry,
  UserProfile,
} from './types';

interface SuggestionsPayload {
  meal_slot: string;
  city: string;
  weather: { condition: string; tempC: number };
  headline: string;
  subtitle: string;
  quick_prompt: string;
  preferences: {
    has_history: boolean;
    favorite_restaurant: { id: string; name: string } | null;
    usual_dishes: Array<{ dish_id: string; name: string; restaurant_name: string }>;
  };
}

type Tab = 'chat' | 'restaurants' | 'group';

export default function App() {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [cart, setCart] = useState<CartView | null>(null);
  const [activeOrder, setActiveOrder] = useState<OrderRecord | null>(null);
  const [suggestions, setSuggestions] = useState<SuggestionsPayload | null>(null);
  const [tab, setTab] = useState<Tab>('chat');
  const [showProfileModal, setShowProfileModal] = useState(false);

  const [sessionId] = useState(() => `web_${Math.random().toString(36).slice(2, 10)}`);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const [listening, setListening] = useState(false);

  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);

  const bootstrapSession = async () => {
    let token = getStoredToken();
    if (!token) {
      try {
        const res = await apiFetch<AuthResponse>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email: 'demo@twiggy.in', password: 'twiggy123' }),
        });
        setStoredToken(res.token);
        token = res.token;
      } catch {
        setShowProfileModal(true);
        return;
      }
    }

    try {
      const me = await apiFetch<{ user: UserProfile }>('/api/auth/me', {}, token);
      setUser(me.user);
      const [c, sugg, ordersRes] = await Promise.all([
        apiFetch<CartView>('/api/cart', {}, token),
        apiFetch<SuggestionsPayload>('/api/suggestions', {}, token),
        apiFetch<{ orders: OrderRecord[] }>('/api/orders', {}, token),
      ]);
      setCart(c);
      setSuggestions(sugg);
      const active = ordersRes.orders.find(
        (o) => !['DELIVERED', 'CANCELLED'].includes(o.status)
      );
      setActiveOrder(active ?? ordersRes.orders[0] ?? null);
    } catch {
      setStoredToken(null);
      setShowProfileModal(true);
    }
  };

  useEffect(() => {
    bootstrapSession();
  }, []);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streaming]);

  // G3: Live order status updates via SSE
  useEffect(() => {
    if (!activeOrder) return;
    if (activeOrder.status === 'DELIVERED' || activeOrder.status === 'CANCELLED') return;
    const token = getStoredToken();
    if (!token) return;

    const es = new EventSource(
      `/api/orders/${activeOrder.id}/events?token=${encodeURIComponent(token)}`
    );
    es.addEventListener('order_status', (evt) => {
      const updated = JSON.parse((evt as MessageEvent).data) as OrderRecord;
      setActiveOrder((prev) => {
        if (prev && prev.status !== updated.status) {
          setMessages((msgs) => [
            ...msgs,
            {
              id: `sse_${Date.now()}_${updated.status}`,
              role: 'assistant',
              content: `Live Order Update (**${updated.id}**): Status is now **${updated.status.replace(/_/g, ' ')}**.`,
            },
          ]);
        }
        return updated;
      });
    });

    return () => es.close();
  }, [activeOrder?.id, activeOrder?.status]);

  const quickSwitchDiet = async (diet: Diet) => {
    if (!user || user.diet === diet) return;
    const res = await apiFetch<{ user: UserProfile }>('/api/auth/profile', {
      method: 'PATCH',
      body: JSON.stringify({ diet }),
    });
    setUser(res.user);
  };

  const speakText = (text: string) => {
    if (!voiceEnabled || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const clean = text.replace(/\*\*/g, '').replace(/[⚠️📦]/g, '');
    const utter = new SpeechSynthesisUtterance(clean);
    utter.lang = 'en-IN';
    window.speechSynthesis.speak(utter);
  };

  const toggleVoiceInput = () => {
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown })
        .SpeechRecognition ??
      (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
    if (!SpeechRec) {
      alert('Speech recognition is not supported in this browser. Try Chrome/Edge.');
      return;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rec = new (SpeechRec as any)();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.onresult = (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => {
      const transcript = e.results[0]?.[0]?.transcript ?? '';
      if (transcript) {
        setInput(transcript);
        sendMessage(transcript);
      }
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  };

  const sendMessage = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (!text || streaming) return;
    if (!overrideText) setInput('');

    const userMsg: ChatMessage = { id: `u_${Date.now()}`, role: 'user', content: text };
    const botId = `a_${Date.now()}`;
    const initialBotMsg: ChatMessage = {
      id: botId,
      role: 'assistant',
      content: '',
      toolTraces: [],
    };

    setMessages((prev) => [...prev, userMsg, initialBotMsg]);
    setStreaming(true);

    try {
      await streamGenieChat(text, sessionId, {
        onMeta: (meta) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === botId ? { ...m, mode: meta.mode, model: meta.model } : m
            )
          );
        },
        onToolCall: (tc) => {
          const placeholder: ToolTraceEntry = {
            id: tc.id,
            tool: tc.tool,
            args: tc.args,
            result: { status: 'running...' },
            durationMs: 0,
          };
          setMessages((prev) =>
            prev.map((m) =>
              m.id === botId
                ? { ...m, toolTraces: [...(m.toolTraces ?? []), placeholder] }
                : m
            )
          );
        },
        onToolResult: (tr) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === botId
                ? {
                    ...m,
                    toolTraces: (m.toolTraces ?? []).map((t) =>
                      t.id === tr.id ? tr : t
                    ),
                  }
                : m
            )
          );
        },
        onCartUpdate: (c) => setCart(c),
        onOrderUpdate: (o) => setActiveOrder(o),
        onToken: (chunk) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === botId ? { ...m, content: m.content + chunk } : m
            )
          );
        },
        onDone: (payload) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === botId
                ? {
                    ...m,
                    content: payload.reply,
                    toolTraces: payload.tool_traces,
                    mode: payload.mode,
                    model: payload.model,
                  }
                : m
            )
          );
          setCart(payload.cart);
          if (payload.latest_order) setActiveOrder(payload.latest_order);
          speakText(payload.reply);
        },
        onError: (err) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === botId ? { ...m, content: `⚠️ ${err}` } : m
            )
          );
        },
      });
    } catch (e) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === botId
            ? { ...m, content: `⚠️ ${e instanceof Error ? e.message : 'Chat error'}` }
            : m
        )
      );
    } finally {
      setStreaming(false);
    }
  };

  const quickChips = [
    {
      label: '🔥 Spicy Veg < ₹300',
      prompt: 'Order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian',
    },
    {
      label: '🇮🇳 Hinglish Snacks',
      prompt: 'Kuch crispy veg snacks dikhao 250 ke andar',
    },
    ...(suggestions?.preferences.usual_dishes[0]
      ? [
          {
            label: `⭐ Usual (${suggestions.preferences.usual_dishes[0].name})`,
            prompt: `Order ${suggestions.preferences.usual_dishes[0].name} from ${suggestions.preferences.usual_dishes[0].restaurant_name}`,
          },
        ]
      : []),
    {
      label: '🏢 10x Paneer (₹2,000+ check)',
      prompt: 'Order 10 paneer biryanis for the office',
    },
    {
      label: '❓ Something Nice',
      prompt: 'Something nice',
    },
  ];

  const latestAssistantId = [...messages].reverse().find((m) => m.role === 'assistant')?.id;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-logo">T</div>
          <div>
            <div className="brand-title">Twiggy Genie</div>
            <div className="brand-sub">AI Food Concierge • Powered by MCP</div>
          </div>
        </div>

        <nav className="nav-tabs">
          <button type="button" className={`nav-tab ${tab === 'chat' ? 'active' : ''}`} onClick={() => setTab('chat')}>
            <MessageSquare size={15} /> Genie Chat
          </button>
          <button type="button" className={`nav-tab ${tab === 'restaurants' ? 'active' : ''}`} onClick={() => setTab('restaurants')}>
            <Store size={15} /> Explore Menus
          </button>
          <button type="button" className={`nav-tab ${tab === 'group' ? 'active' : ''}`} onClick={() => setTab('group')}>
            <Users size={15} /> Group Order
          </button>
        </nav>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {suggestions && (
            <span className="badge badge-muted" title={suggestions.subtitle}>
              <CloudSun size={12} /> {suggestions.city} • {suggestions.weather.tempC}°C
            </span>
          )}
          <button type="button" className="profile-pill" onClick={() => setShowProfileModal(true)}>
            <User size={14} color="#ff5200" />
            {user ? (
              <>
                <span>{user.name}</span>
                <span className={`badge badge-${user.diet === 'nonveg' ? 'nonveg' : user.diet === 'eggetarian' ? 'egg' : user.diet}`}>
                  {user.diet}
                </span>
                {user.allergens.length > 0 && (
                  <span className="badge badge-nonveg">No {user.allergens.join(', ')}</span>
                )}
              </>
            ) : (
              <span>Sign In</span>
            )}
          </button>
        </div>
      </header>

      <main className="main-grid">
        <div>
          {tab === 'chat' && (
            <div className="card chat-panel">
              <div className="chat-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div style={{ width: 34, height: 34, borderRadius: 10, background: 'var(--brand-soft)', display: 'grid', placeItems: 'center' }}>
                    <Sparkles size={18} color="#ff5200" />
                  </div>
                  <div>
                    <div style={{ fontWeight: 800, fontSize: 14.5, display: 'flex', alignItems: 'center', gap: 6 }}>
                      Genie Ordering Assistant
                      <span className="badge badge-veg" style={{ fontSize: 10 }}>
                        <ShieldCheck size={10} /> Guardrails Active
                      </span>
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                      {user
                        ? `${user.city} • Budget ₹${user.budget} • Ask in English, Hinglish, or Voice`
                        : 'Sign in to start ordering'}
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {user && (
                    <div style={{ display: 'flex', gap: 3, background: 'var(--surface-3)', padding: 3, borderRadius: 9 }}>
                      {(['veg', 'jain', 'eggetarian', 'nonveg'] as Diet[]).map((d) => (
                        <button
                          key={d}
                          type="button"
                          onClick={() => quickSwitchDiet(d)}
                          style={{
                            border: 'none',
                            borderRadius: 7,
                            padding: '4px 8px',
                            fontSize: 11,
                            fontWeight: 700,
                            cursor: 'pointer',
                            background: user.diet === d ? '#fff' : 'transparent',
                            color: user.diet === d ? 'var(--brand)' : 'var(--muted)',
                            boxShadow: user.diet === d ? 'var(--shadow-sm)' : 'none',
                          }}
                        >
                          {d === 'eggetarian' ? 'Egg' : d === 'nonveg' ? 'Non-Veg' : d.charAt(0).toUpperCase() + d.slice(1)}
                        </button>
                      ))}
                    </div>
                  )}
                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ padding: '6px 10px', fontSize: 11.5 }}
                    onClick={() => setVoiceEnabled((v) => !v)}
                    title="Toggle spoken replies"
                  >
                    {voiceEnabled ? <Volume2 size={14} /> : <VolumeX size={14} />}
                  </button>
                </div>
              </div>

              <div className="chat-messages">
                {messages.length === 0 && (
                  <div className="hero-welcome">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                      <div>
                        <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--brand-dark)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                          {suggestions?.meal_slot ?? 'Fresh Picks'} • {suggestions?.weather.condition ?? 'Ready to Deliver'}
                        </div>
                        <h3 style={{ margin: '4px 0 6px', fontSize: 20 }}>
                          {suggestions?.headline ?? 'What are you craving today?'}
                        </h3>
                      </div>
                      {suggestions?.preferences.has_history && suggestions.preferences.favorite_restaurant && (
                        <button
                          type="button"
                          className="btn btn-secondary"
                          style={{ fontSize: 12, padding: '7px 12px' }}
                          onClick={() =>
                            sendMessage(
                              `Order ${suggestions.preferences.usual_dishes[0]?.name ?? 'my usual'} from ${suggestions.preferences.favorite_restaurant?.name}`
                            )
                          }
                        >
                          ⭐ Reorder Usual from {suggestions.preferences.favorite_restaurant.name}
                        </button>
                      )}
                    </div>
                    <p style={{ margin: 0, fontSize: 13.5, color: 'var(--muted)' }}>
                      {suggestions?.subtitle ?? 'Tell Genie your mood, budget, spice preference, or delivery time — your diet and allergens are strictly enforced in code.'}
                    </p>
                  </div>
                )}

                {messages.map((m) => (
                  <MessageView
                    key={m.id}
                    message={m}
                    isLatestAssistant={m.id === latestAssistantId}
                    streaming={streaming}
                    onQuickSend={(t) => sendMessage(t)}
                  />
                ))}
                <div ref={chatEndRef} />
              </div>

              <div className="chat-chips">
                {quickChips.map((c) => (
                  <button
                    key={c.label}
                    type="button"
                    className="chip-btn"
                    title={c.prompt}
                    onClick={() => sendMessage(c.prompt)}
                    disabled={streaming}
                  >
                    {c.label}
                  </button>
                ))}
              </div>

              <form
                className="chat-input-bar"
                onSubmit={(e) => {
                  e.preventDefault();
                  sendMessage();
                }}
              >
                <button
                  type="button"
                  className={`btn ${listening ? 'btn-danger' : 'btn-secondary'} btn-icon`}
                  onClick={toggleVoiceInput}
                  title="Voice ordering (Speech-to-Text)"
                >
                  {listening ? <MicOff size={17} /> : <Mic size={17} />}
                </button>
                <input
                  className="input"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="Try 'paneer butter masala', 'spicy veg under 300', 'make it two', 'haan order kar do'..."
                  disabled={streaming}
                />
                <button className="btn btn-primary" type="submit" disabled={streaming || !input.trim()}>
                  <Send size={15} /> Send
                </button>
              </form>
            </div>
          )}

          {tab === 'restaurants' && user && (
            <RestaurantsView user={user} onCartChange={setCart} />
          )}

          {tab === 'group' && user && (
            <GroupOrderView user={user} onCartImported={setCart} />
          )}
        </div>

        <CartSidebar
          cart={cart}
          activeOrder={activeOrder}
          onCartChange={setCart}
          onOrderPlaced={setActiveOrder}
          onOrderUpdated={setActiveOrder}
        />
      </main>

      {showProfileModal && (
        <ProfileModal
          user={user}
          onClose={() => setShowProfileModal(false)}
          onAuthSuccess={() => bootstrapSession()}
        />
      )}
    </div>
  );
}
