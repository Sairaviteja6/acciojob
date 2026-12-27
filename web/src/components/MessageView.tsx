import React, { useState } from 'react';
import { CheckCircle2, Clock, MapPin, ShieldAlert, Sparkles, Zap } from 'lucide-react';
import type { ChatMessage, ToolTraceEntry } from '../types';

function summarizeToolCall(t: ToolTraceEntry): { label: string; summary: string } {
  const r = (t.result ?? {}) as Record<string, unknown>;
  if (t.isError) {
    return {
      label: `Blocked: ${t.tool}`,
      summary: String(r.error ?? 'Blocked by guardrail'),
    };
  }
  switch (t.tool) {
    case 'search_restaurants': {
      const count = Number(r.total_found ?? 0);
      const city = String(r.city ?? '');
      const rests = (r.restaurants as Array<{ name: string }> | undefined) ?? [];
      return {
        label: `Searched ${city} (${count})`,
        summary:
          count > 0
            ? `Found ${count} open restaurant(s): ${rests.slice(0, 3).map((x) => x.name).join(', ')}`
            : 'No matching open dishes found for those filters.',
      };
    }
    case 'get_menu': {
      const rest = (r.restaurant as { name?: string } | undefined)?.name ?? 'restaurant';
      const safeCount = Array.isArray(r.safe_dishes) ? r.safe_dishes.length : 0;
      const blockedCount = Number(r.blocked_dishes_count ?? 0);
      return {
        label: `Menu: ${rest}`,
        summary: `${safeCount} safe dish(es) available (${blockedCount} filtered by diet/allergens).`,
      };
    }
    case 'add_to_cart': {
      const total = Number(r.total ?? 0);
      const cnt = Number(r.item_count ?? 0);
      return {
        label: `Cart updated (${cnt})`,
        summary: `${cnt} item(s) in cart • Total ₹${total}`,
      };
    }
    case 'view_cart': {
      const cnt = Number(r.item_count ?? 0);
      return {
        label: cnt > 0 ? `Cart (${cnt} items)` : 'Cart empty',
        summary: cnt > 0 ? `Total ₹${r.total ?? 0}` : 'No items currently in cart.',
      };
    }
    case 'preview_order': {
      const total = Number(r.total ?? 0);
      const eta = Number(r.eta_minutes ?? 0);
      return {
        label: `Preview ready (₹${total})`,
        summary: `Order preview ready from ${String(r.restaurant_name ?? '')} • ETA ${eta} mins • Confirmation token issued.`,
      };
    }
    case 'place_order': {
      return {
        label: `Placed ${String(r.id ?? '')}`,
        summary: `Order ${String(r.id ?? '')} confirmed (${String(r.status ?? 'PLACED')}).`,
      };
    }
    default:
      return { label: t.tool, summary: `Completed in ${t.durationMs}ms` };
  }
}

function renderFormattedText(text: string): React.ReactNode {
  return text.split('\n').map((line, idx) => {
    const parts = line.split(/(\*\*[^*]+\*\*)/g);
    return (
      <div key={idx} style={{ minHeight: line.trim() ? undefined : 8 }}>
        {parts.map((part, pIdx) =>
          part.startsWith('**') && part.endsWith('**') ? (
            <strong key={pIdx}>{part.slice(2, -2)}</strong>
          ) : (
            <span key={pIdx}>{part}</span>
          )
        )}
      </div>
    );
  });
}

interface Props {
  message: ChatMessage;
  isLatestAssistant: boolean;
  streaming: boolean;
  onQuickSend: (text: string) => void;
}

export function MessageView({ message, isLatestAssistant, streaming, onQuickSend }: Props) {
  const [selectedTraceId, setSelectedTraceId] = useState<string | null>(null);
  const [showRawJson, setShowRawJson] = useState(false);

  if (message.role === 'user') {
    return (
      <div className="msg-row user">
        <div className="msg-bubble">{message.content}</div>
      </div>
    );
  }

  const traces = message.toolTraces ?? [];
  const selectedTrace = traces.find((t) => t.id === selectedTraceId) ?? null;
  const totalMs = traces.reduce((s, t) => s + t.durationMs, 0);

  // Check if this turn produced an order preview or placed order to render an interactive visual card
  const previewTrace = [...traces].reverse().find((t) => t.tool === 'preview_order' && !t.isError);
  const placedTrace = [...traces].reverse().find((t) => t.tool === 'place_order' && !t.isError);
  const searchTrace = [...traces].reverse().find((t) => t.tool === 'search_restaurants' && !t.isError);

  const previewData = previewTrace?.result as
    | {
        restaurant_name: string;
        items: Array<{ dish_id: string; name: string; veg_type: string; quantity: number; line_total: number }>;
        total: number;
        eta_minutes: number;
        delivery_address: string;
        requires_high_value_confirmation?: boolean;
      }
    | undefined;

  const altRestaurants =
    !previewData && !placedTrace && searchTrace
      ? ((searchTrace.result as {
          restaurants?: Array<{
            name: string;
            sample_safe_dishes?: Array<{ id: string; name: string; price: number; veg_type: string }>;
          }>;
        }).restaurants ?? [])
      : [];

  return (
    <div className="msg-row assistant">
      {traces.length > 0 && (
        <div className="tool-strip">
          <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <Zap size={12} color="#ff5200" /> {traces.length} MCP step{traces.length > 1 ? 's' : ''} ({totalMs}ms)
          </span>
          {traces.map((t) => {
            const info = summarizeToolCall(t);
            const active = selectedTraceId === t.id;
            return (
              <button
                key={t.id}
                type="button"
                className={`tool-chip ${t.isError ? 'error' : ''} ${active ? 'active' : ''}`}
                onClick={() => {
                  setSelectedTraceId(active ? null : t.id);
                  setShowRawJson(false);
                }}
              >
                {t.isError ? <ShieldAlert size={11} /> : <Sparkles size={11} />}
                {info.label}
              </button>
            );
          })}
        </div>
      )}

      {selectedTrace && (
        <div className="tool-detail-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <div>
              <strong>{summarizeToolCall(selectedTrace).label}</strong>
              <div style={{ color: 'var(--muted)', marginTop: 2 }}>
                {summarizeToolCall(selectedTrace).summary}
              </div>
            </div>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ padding: '4px 8px', fontSize: 11 }}
              onClick={() => setShowRawJson((v) => !v)}
            >
              {showRawJson ? 'Hide Payload' : 'Dev Payload'}
            </button>
          </div>
          {showRawJson && (
            <pre className="mono" style={{ marginTop: 8, background: '#1c1917', color: '#f5f5f4', padding: 10, borderRadius: 8, fontSize: 11, maxHeight: 180, overflow: 'auto' }}>
              {JSON.stringify({ tool: selectedTrace.tool, args: selectedTrace.args, result: selectedTrace.result }, null, 2)}
            </pre>
          )}
        </div>
      )}

      <div className="msg-bubble">
        {message.content ? (
          renderFormattedText(message.content)
        ) : (
          <span style={{ color: 'var(--muted)' }}>
            {streaming ? 'Genie is checking live restaurants & guardrails...' : ''}
          </span>
        )}

        {previewData && !placedTrace && (
          <div className="order-preview-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <strong style={{ fontSize: 14 }}>{previewData.restaurant_name}</strong>
              <span className="badge badge-brand">
                <Clock size={11} /> {previewData.eta_minutes} mins
              </span>
            </div>
            {previewData.items.map((item) => (
              <div key={item.dish_id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13, padding: '4px 0' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                  <span className={`diet-mark ${item.veg_type === 'nonveg' ? 'nonveg' : item.veg_type === 'egg' ? 'egg' : ''}`} />
                  {item.quantity}x {item.name}
                </span>
                <strong className="price-display">₹{item.line_total}</strong>
              </div>
            ))}
            <div style={{ borderTop: '1px dashed var(--line)', marginTop: 8, paddingTop: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, color: 'var(--muted)' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <MapPin size={12} /> {previewData.delivery_address}
              </span>
              <strong className="price-display" style={{ fontSize: 15, color: 'var(--ink)' }}>
                Total ₹{previewData.total}
              </strong>
            </div>

            {isLatestAssistant && (
              <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ flex: 1, padding: '8px 12px' }}
                  disabled={streaming}
                  onClick={() => onQuickSend('yes')}
                >
                  <CheckCircle2 size={15} />
                  {previewData.requires_high_value_confirmation
                    ? `Confirm High-Value Order (₹${previewData.total})`
                    : `Confirm & Place Order (₹${previewData.total})`}
                </button>
              </div>
            )}
          </div>
        )}

        {isLatestAssistant && altRestaurants.length > 0 && message.content.includes('not available') && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
            {altRestaurants.slice(0, 3).map((r) => {
              const dish = r.sample_safe_dishes?.[0];
              if (!dish) return null;
              return (
                <button
                  key={dish.id}
                  type="button"
                  className="chip-btn"
                  disabled={streaming}
                  onClick={() => onQuickSend(`order ${dish.name}`)}
                >
                  Order {dish.name} (₹{dish.price})
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
