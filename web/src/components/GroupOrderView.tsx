import { useState } from 'react';
import { Link2, Users, Plus, Check } from 'lucide-react';
import { apiFetch } from '../api';
import type { CartView, DishItem, RestaurantSummary, UserProfile } from '../types';

interface GroupOrderData {
  code: string;
  city: string;
  title: string;
  status: string;
  restaurant: { id: string; name: string; cuisine: string } | null;
  items: Array<{
    id: number;
    participant_name: string;
    dish_id: string;
    dish_name: string;
    unit_price: number;
    quantity: number;
    line_total: number;
  }>;
  total: number;
}

interface Props {
  user: UserProfile;
  onCartImported: (cart: CartView) => void;
}

export function GroupOrderView({ user, onCartImported }: Props) {
  const [title, setTitle] = useState(`${user.name}'s Team Lunch`);
  const [group, setGroup] = useState<GroupOrderData | null>(null);
  const [joinCode, setJoinCode] = useState('');
  const [friendName, setFriendName] = useState('Riya');
  const [dishId, setDishId] = useState('');
  const [sampleDishes, setSampleDishes] = useState<DishItem[]>([]);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');

  const createGroup = async () => {
    setErr('');
    setMsg('');
    try {
      const restRes = await apiFetch<{ restaurants: RestaurantSummary[] }>('/api/restaurants?limit=1');
      const firstRest = restRes.restaurants[0];
      const created = await apiFetch<GroupOrderData>('/api/group-orders', {
        method: 'POST',
        body: JSON.stringify({ title, restaurant_id: firstRest?.id }),
      });
      setGroup(created);
      if (firstRest) {
        setSampleDishes(firstRest.sample_safe_dishes ?? []);
        if (firstRest.sample_safe_dishes?.[0]) {
          setDishId(firstRest.sample_safe_dishes[0].id);
        }
      }
      setMsg(`Created group link code ${created.code}! Share it with friends.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to create group order');
    }
  };

  const loadGroup = async (code: string) => {
    setErr('');
    try {
      const data = await apiFetch<GroupOrderData>(`/api/group-orders/${code.trim()}`);
      setGroup(data);
      if (data.restaurant) {
        const m = await apiFetch<{ safe_dishes: DishItem[] }>(`/api/restaurants/${data.restaurant.id}/menu`);
        setSampleDishes(m.safe_dishes);
        if (m.safe_dishes[0]) setDishId(m.safe_dishes[0].id);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Group not found');
    }
  };

  const addFriendItem = async () => {
    if (!group || !dishId) return;
    setErr('');
    try {
      const updated = await apiFetch<GroupOrderData>(`/api/group-orders/${group.code}/items`, {
        method: 'POST',
        body: JSON.stringify({ participant_name: friendName, dish_id: dishId, quantity: 1 }),
      });
      setGroup(updated);
      setMsg(`${friendName} added an item!`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to add');
    }
  };

  const importToCart = async () => {
    if (!group) return;
    setErr('');
    try {
      const cart = await apiFetch<CartView>(`/api/group-orders/${group.code}/import`, {
        method: 'POST',
      });
      onCartImported(cart);
      setMsg('Imported group items into your checkout cart!');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Import failed');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="card section-card">
        <div className="section-title">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <Users size={18} color="#fc8019" />
            Group Orders (Bonus Feature)
          </span>
        </div>
        <p style={{ fontSize: 13, color: 'var(--muted)', marginTop: 0 }}>
          Start a shared order link so friends can add dishes to one restaurant basket, then import into your guarded cart for checkout.
        </p>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 10, marginBottom: 12 }}>
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Group order title" />
          <button className="btn btn-primary" type="button" onClick={createGroup}>
            <Link2 size={15} /> Create Group Link
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 10 }}>
          <input className="input" value={joinCode} onChange={(e) => setJoinCode(e.target.value)} placeholder="Or enter existing group code (e.g. GRP-A1B2C3)" />
          <button className="btn btn-secondary" type="button" onClick={() => loadGroup(joinCode)}>
            Join / Load Group
          </button>
        </div>
      </div>

      {err && <div className="alert-error">{err}</div>}
      {msg && <div className="badge badge-veg" style={{ padding: '8px 12px' }}>{msg}</div>}

      {group && (
        <div className="card section-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <div>
              <h3 style={{ margin: 0 }}>{group.title}</h3>
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                Share Code: <code className="mono">{group.code}</code> •{' '}
                {group.restaurant ? `${group.restaurant.name} (${group.restaurant.id})` : 'Any open restaurant'}
              </div>
            </div>
            <span className="badge badge-brand">₹{group.total} total</span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr auto', gap: 10, marginBottom: 14 }}>
            <input className="input" value={friendName} onChange={(e) => setFriendName(e.target.value)} placeholder="Friend name" />
            <select className="select" value={dishId} onChange={(e) => setDishId(e.target.value)}>
              {sampleDishes.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} (₹{d.price})
                </option>
              ))}
            </select>
            <button className="btn btn-secondary" type="button" onClick={addFriendItem}>
              <Plus size={14} /> Add Friend Item
            </button>
          </div>

          {group.items.map((item) => (
            <div key={item.id} className="cart-item-row">
              <div>
                <strong>{item.dish_name}</strong>{' '}
                <span className="badge badge-muted">{item.participant_name}</span>
              </div>
              <strong>
                {item.quantity}x • ₹{item.line_total}
              </strong>
            </div>
          ))}

          {group.items.length > 0 && (
            <button className="btn btn-primary" style={{ marginTop: 14, width: '100%' }} type="button" onClick={importToCart}>
              <Check size={15} /> Import Group Basket into My Guarded Cart
            </button>
          )}
        </div>
      )}
    </div>
  );
}
