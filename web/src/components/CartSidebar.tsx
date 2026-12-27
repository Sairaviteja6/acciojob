import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, ShoppingBag, Trash2, XCircle } from 'lucide-react';
import { apiFetch } from '../api';
import type { CartView, OrderRecord, OrderStatus } from '../types';

const STATUS_STEPS: OrderStatus[] = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
];

interface Props {
  cart: CartView | null;
  activeOrder: OrderRecord | null;
  onCartChange: (cart: CartView) => void;
  onOrderPlaced: (order: OrderRecord) => void;
  onOrderUpdated: (order: OrderRecord) => void;
}

export function CartSidebar({
  cart,
  activeOrder,
  onCartChange,
  onOrderPlaced,
  onOrderUpdated,
}: Props) {
  const [previewConfId, setPreviewConfId] = useState<string | null>(null);
  const [requiresHighValue, setRequiresHighValue] = useState(false);
  const [highValueAck, setHighValueAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const updateQty = async (dishId: string, nextQty: number) => {
    setErr('');
    setPreviewConfId(null);
    setHighValueAck(false);
    try {
      const updated = await apiFetch<CartView>(`/api/cart/items/${dishId}`, {
        method: 'PATCH',
        body: JSON.stringify({ quantity: nextQty }),
      });
      onCartChange(updated);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to update');
    }
  };

  const clear = async () => {
    setErr('');
    setPreviewConfId(null);
    const updated = await apiFetch<CartView>('/api/cart', { method: 'DELETE' });
    onCartChange(updated);
  };

  const handlePreview = async () => {
    setErr('');
    setBusy(true);
    try {
      const preview = await apiFetch<{
        confirmation_id: string;
        requires_high_value_confirmation: boolean;
      }>('/api/orders/preview', { method: 'POST', body: JSON.stringify({}) });
      setPreviewConfId(preview.confirmation_id);
      setRequiresHighValue(preview.requires_high_value_confirmation);
      setHighValueAck(false);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Preview failed');
    } finally {
      setBusy(false);
    }
  };

  const handlePlace = async () => {
    if (!previewConfId) return;
    setErr('');
    setBusy(true);
    try {
      const order = await apiFetch<OrderRecord>('/api/orders', {
        method: 'POST',
        body: JSON.stringify({
          confirmation_id: previewConfId,
          high_value_confirmed: requiresHighValue ? highValueAck : false,
        }),
      });
      setPreviewConfId(null);
      setHighValueAck(false);
      onOrderPlaced(order);
      onCartChange(await apiFetch<CartView>('/api/cart'));
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Order failed');
    } finally {
      setBusy(false);
    }
  };

  const handleCancelOrder = async (orderId: string) => {
    setErr('');
    try {
      const updated = await apiFetch<OrderRecord>(`/api/orders/${orderId}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Cancelled from live tracker' }),
      });
      onOrderUpdated(updated);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Cancel failed');
    }
  };

  return (
    <div className="sidebar-stack">
      <div className="card section-card">
        <div className="section-title">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <ShoppingBag size={17} color="#fc8019" />
            Live Cart
          </span>
          {cart && cart.items.length > 0 && (
            <button
              className="btn btn-secondary"
              style={{ padding: '4px 8px', fontSize: 11 }}
              onClick={clear}
              type="button"
            >
              <Trash2 size={12} /> Clear
            </button>
          )}
        </div>

        {!cart || cart.items.length === 0 ? (
          <div style={{ fontSize: 13, color: 'var(--muted)', padding: '14px 0' }}>
            Your cart is empty. Ask Genie to recommend something or browse restaurants!
          </div>
        ) : (
          <>
            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 4 }}>
              {cart.restaurant?.name}{' '}
              <span className="badge badge-muted">{cart.restaurant?.eta_minutes} mins ETA</span>
            </div>

            {cart.items.map((item) => (
              <div key={item.dish_id} className="cart-item-row">
                <div>
                  <div style={{ fontSize: 13, fontWeight: 700 }}>{item.name}</div>
                  <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                    ₹{item.unit_price} each • Spice {item.spice_level}/5
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <div className="qty-box">
                    <button type="button" onClick={() => updateQty(item.dish_id, item.quantity - 1)}>
                      -
                    </button>
                    <span>{item.quantity}</span>
                    <button type="button" onClick={() => updateQty(item.dish_id, item.quantity + 1)}>
                      +
                    </button>
                  </div>
                  <strong style={{ fontSize: 13, minWidth: 46, textAlign: 'right' }}>
                    ₹{item.line_total}
                  </strong>
                </div>
              </div>
            ))}

            <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 12, fontSize: 15, fontWeight: 800 }}>
              <span>Total</span>
              <span>₹{cart.total}</span>
            </div>

            {cart.requires_high_value_confirm && (
              <div className="alert-warn" style={{ marginTop: 10, display: 'flex', gap: 8 }}>
                <AlertTriangle size={16} style={{ flexShrink: 0 }} />
                <span>High-value order above ₹2,000 — requires explicit second confirmation.</span>
              </div>
            )}

            {err && <div className="alert-error" style={{ marginTop: 10 }}>{err}</div>}

            {!previewConfId ? (
              <button
                type="button"
                className="btn btn-primary"
                style={{ width: '100%', marginTop: 12 }}
                onClick={handlePreview}
                disabled={busy}
              >
                {busy ? 'Preparing Preview...' : 'Preview Order & Get Confirmation ID'}
              </button>
            ) : (
              <div style={{ marginTop: 12, padding: 10, background: 'var(--surface-2)', borderRadius: 10, border: '1px solid var(--line)' }}>
                <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                  Confirmation ID: <code className="mono">{previewConfId.slice(0, 18)}...</code>
                </div>
                {requiresHighValue && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, marginTop: 8 }}>
                    <input
                      type="checkbox"
                      checked={highValueAck}
                      onChange={(e) => setHighValueAck(e.target.checked)}
                    />
                    I confirm placing this ₹{cart.total} order (&gt; ₹2,000)
                  </label>
                )}
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ width: '100%', marginTop: 8 }}
                  onClick={handlePlace}
                  disabled={busy || (requiresHighValue && !highValueAck)}
                >
                  <CheckCircle2 size={15} />
                  {busy ? 'Placing...' : `Confirm & Place Order (₹${cart.total})`}
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {activeOrder && (
        <div className="card section-card">
          <div className="section-title">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <Clock size={16} color="#fc8019" />
              Live Order Tracker
            </span>
            <span className={`badge ${activeOrder.status === 'CANCELLED' ? 'badge-nonveg' : 'badge-brand'}`}>
              {activeOrder.status}
            </span>
          </div>
          <div style={{ fontSize: 13, fontWeight: 700 }}>
            {activeOrder.id} • {activeOrder.restaurant_name}
          </div>
          <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>
            ₹{activeOrder.total} • ETA {activeOrder.eta_minutes} mins
          </div>

          {activeOrder.status === 'CANCELLED' ? (
            <div className="alert-error" style={{ marginTop: 10 }}>
              Order cancelled.
            </div>
          ) : (
            <div className="timeline">
              {STATUS_STEPS.map((step) => {
                const curIdx = STATUS_STEPS.indexOf(activeOrder.status);
                const stepIdx = STATUS_STEPS.indexOf(step);
                const isDone = stepIdx < curIdx || activeOrder.status === 'DELIVERED';
                const isActive = stepIdx === curIdx && activeOrder.status !== 'DELIVERED';
                return (
                  <div
                    key={step}
                    className={`timeline-step ${isDone ? 'done' : isActive ? 'active' : ''}`}
                  >
                    <span className="dot" />
                    <span>{step.replace(/_/g, ' ')}</span>
                  </div>
                );
              })}
            </div>
          )}

          {['PLACED', 'ACCEPTED', 'PREPARING'].includes(activeOrder.status) && (
            <button
              type="button"
              className="btn btn-danger"
              style={{ width: '100%', marginTop: 12 }}
              onClick={() => handleCancelOrder(activeOrder.id)}
            >
              <XCircle size={14} /> Cancel Order
            </button>
          )}
        </div>
      )}
    </div>
  );
}
