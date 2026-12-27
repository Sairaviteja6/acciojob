import { useEffect, useState } from 'react';
import { Clock, Flame, Plus, Search, ShieldAlert, Star } from 'lucide-react';
import { apiFetch } from '../api';
import type { CartView, DishItem, RestaurantSummary, UserProfile } from '../types';

interface Props {
  user: UserProfile;
  onCartChange: (cart: CartView) => void;
}

export function RestaurantsView({ user, onCartChange }: Props) {
  const [query, setQuery] = useState('');
  const [cuisine, setCuisine] = useState('');
  const [maxEta, setMaxEta] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [includeClosed, setIncludeClosed] = useState(false);
  const [restaurants, setRestaurants] = useState<RestaurantSummary[]>([]);
  const [selectedRest, setSelectedRest] = useState<RestaurantSummary | null>(null);
  const [menuDishes, setMenuDishes] = useState<DishItem[]>([]);
  const [blockedDishes, setBlockedDishes] = useState<DishItem[]>([]);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const loadRestaurants = async () => {
    setErr('');
    const qs = new URLSearchParams();
    if (query) qs.set('query', query);
    if (cuisine) qs.set('cuisine', cuisine);
    if (maxEta) qs.set('max_eta_minutes', maxEta);
    if (maxPrice) qs.set('max_price', maxPrice);
    if (includeClosed) qs.set('include_closed', 'true');
    qs.set('limit', '24');
    try {
      const res = await apiFetch<{ restaurants: RestaurantSummary[] }>(`/api/restaurants?${qs}`);
      setRestaurants(res.restaurants);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to load restaurants');
    }
  };

  useEffect(() => {
    loadRestaurants();
  }, [user.city, user.diet, user.allergens.join(',')]);

  const openMenu = async (rest: RestaurantSummary) => {
    setSelectedRest(rest);
    setMsg('');
    setErr('');
    const res = await apiFetch<{ safe_dishes: DishItem[]; blocked_dishes?: DishItem[] }>(
      `/api/restaurants/${rest.id}/menu?include_blocked=true`
    );
    setMenuDishes(res.safe_dishes);
    setBlockedDishes(res.blocked_dishes ?? []);
  };

  const addDish = async (dishId: string) => {
    setErr('');
    setMsg('');
    try {
      const updated = await apiFetch<CartView>('/api/cart/items', {
        method: 'POST',
        body: JSON.stringify({ dish_id: dishId, quantity: 1 }),
      });
      onCartChange(updated);
      setMsg(`Added ${dishId} to cart!`);
    } catch (e) {
      const text = e instanceof Error ? e.message : 'Failed to add';
      if (text.includes('already contains items')) {
        if (window.confirm(`${text}\n\nReplace current cart with this restaurant?`)) {
          const updated = await apiFetch<CartView>('/api/cart/items', {
            method: 'POST',
            body: JSON.stringify({ dish_id: dishId, quantity: 1, replace_cart: true }),
          });
          onCartChange(updated);
          setMsg(`Replaced cart and added ${dishId}!`);
        }
      } else {
        setErr(text);
      }
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="card section-card">
        <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr 1fr auto', gap: 10, alignItems: 'center' }}>
          <input
            className="input"
            placeholder={`Search dishes or restaurants in ${user.city}...`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && loadRestaurants()}
          />
          <select className="select" value={cuisine} onChange={(e) => setCuisine(e.target.value)}>
            <option value="">All Cuisines</option>
            {['South Indian', 'North Indian', 'Biryani', 'Chinese', 'Desserts', 'Street Food', 'Healthy', 'Seafood'].map(
              (c) => (
                <option key={c} value={c}>{c}</option>
              )
            )}
          </select>
          <input
            className="input"
            type="number"
            placeholder="Max Price (₹)"
            value={maxPrice}
            onChange={(e) => setMaxPrice(e.target.value)}
          />
          <input
            className="input"
            type="number"
            placeholder="Max ETA (min)"
            value={maxEta}
            onChange={(e) => setMaxEta(e.target.value)}
          />
          <button className="btn btn-primary" type="button" onClick={loadRestaurants}>
            <Search size={15} /> Filter
          </button>
        </div>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginTop: 10, fontSize: 12, color: 'var(--muted)' }}>
          <input type="checkbox" checked={includeClosed} onChange={(e) => setIncludeClosed(e.target.checked)} />
          Show closed restaurants (orders blocked in code)
        </label>
      </div>

      {err && <div className="alert-error">{err}</div>}
      {msg && <div className="badge badge-veg" style={{ padding: '8px 12px', fontSize: 12 }}>{msg}</div>}

      {selectedRest ? (
        <div className="card section-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <div>
              <h3 style={{ margin: 0 }}>{selectedRest.name} ({selectedRest.id})</h3>
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                {selectedRest.cuisine} • {selectedRest.city} • {selectedRest.distance_km} km away •{' '}
                {selectedRest.is_open ? 'Open' : 'CLOSED'}
              </div>
            </div>
            <button className="btn btn-secondary" type="button" onClick={() => setSelectedRest(null)}>
              Back to List
            </button>
          </div>

          <h4 style={{ margin: '10px 0' }}>Safe Dishes for You ({menuDishes.length})</h4>
          <div className="restaurants-grid">
            {menuDishes.map((d) => (
              <div key={d.id} style={{ border: '1px solid var(--line)', borderRadius: 12, padding: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <strong style={{ fontSize: 14 }}>{d.name}</strong>
                  <span className={`badge ${d.veg_type === 'veg' ? 'badge-veg' : d.veg_type === 'egg' ? 'badge-egg' : 'badge-nonveg'}`}>
                    {d.jain_friendly ? 'jain' : d.veg_type}
                  </span>
                </div>
                <div style={{ fontSize: 12, color: 'var(--muted)', display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <span>₹{d.price}</span>
                  <span><Clock size={12} /> {d.eta_minutes}m</span>
                  <span><Flame size={12} /> Spice {d.spice_level}/5</span>
                  <span>★ {d.rating}</span>
                </div>
                {d.allergens.length > 0 && (
                  <div style={{ fontSize: 11, color: 'var(--muted)' }}>Contains: {d.allergens.join(', ')}</div>
                )}
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ marginTop: 'auto' }}
                  disabled={!selectedRest.is_open}
                  onClick={() => addDish(d.id)}
                >
                  <Plus size={14} /> {selectedRest.is_open ? 'Add to Cart' : 'Restaurant Closed'}
                </button>
              </div>
            ))}
          </div>

          {blockedDishes.length > 0 && (
            <>
              <h4 style={{ margin: '18px 0 10px', color: 'var(--red)', display: 'flex', alignItems: 'center', gap: 6 }}>
                <ShieldAlert size={16} /> Guardrail-Blocked Dishes ({blockedDishes.length})
              </h4>
              <div className="restaurants-grid">
                {blockedDishes.slice(0, 9).map((d) => (
                  <div key={d.id} style={{ border: '1px solid #fecaca', background: '#fff5f5', borderRadius: 12, padding: 12, opacity: 0.9 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <strong style={{ fontSize: 13 }}>{d.name}</strong>
                      <span className="badge badge-nonveg">BLOCKED</span>
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--red)', marginTop: 4 }}>{d.blocked_reason}</div>
                    <button
                      type="button"
                      className="btn btn-danger"
                      style={{ marginTop: 8, width: '100%', padding: '6px 10px', fontSize: 11 }}
                      onClick={() => addDish(d.id)}
                    >
                      Test Server Guardrail Block
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="restaurants-grid">
          {restaurants.map((r) => (
            <div key={r.id} className="card section-card" style={{ display: 'flex', flexDirection: 'column', gap: 8, opacity: r.is_open ? 1 : 0.65 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', gap: 8 }}>
                <div>
                  <div style={{ fontWeight: 800, fontSize: 15 }}>{r.name}</div>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>{r.cuisine} • {r.id}</div>
                </div>
                <span className={`badge ${r.is_open ? 'badge-veg' : 'badge-nonveg'}`}>
                  {r.is_open ? <><Star size={11} /> {r.rating}</> : 'CLOSED'}
                </span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                {r.distance_km} km • Fastest safe ETA: <strong>{r.est_min_eta_minutes} mins</strong> • {r.matching_safe_dishes_count} safe dishes
              </div>
              {r.injection_stripped && (
                <div className="badge badge-brand">Prompt injection neutralized</div>
              )}
              <button type="button" className="btn btn-secondary" style={{ marginTop: 'auto' }} onClick={() => openMenu(r)}>
                View Menu & Guardrails
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
