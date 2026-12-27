import React, { useState } from 'react';
import { X } from 'lucide-react';
import { apiFetch, setStoredToken, type AuthResponse } from '../api';
import type { Diet, UserProfile } from '../types';

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
const ALLERGENS = ['peanut', 'shellfish', 'dairy', 'gluten', 'soy', 'egg', 'tree_nut'];

interface Props {
  user: UserProfile | null;
  onClose: () => void;
  onAuthSuccess: (user: UserProfile) => void;
}

export function ProfileModal({ user, onClose, onAuthSuccess }: Props) {
  const [mode, setMode] = useState<'profile' | 'login' | 'signup'>(user ? 'profile' : 'login');
  const [email, setEmail] = useState('demo@twiggy.in');
  const [password, setPassword] = useState('twiggy123');
  const [name, setName] = useState(user?.name ?? 'Aarav Sharma');
  const [city, setCity] = useState(user?.city ?? 'Bengaluru');
  const [address, setAddress] = useState(user?.address ?? '');
  const [diet, setDiet] = useState<Diet>(user?.diet ?? 'veg');
  const [allergens, setAllergens] = useState<string[]>(user?.allergens ?? []);
  const [budget, setBudget] = useState(user?.budget ?? 500);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const toggleAllergen = (a: string) => {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      if (mode === 'login') {
        const res = await apiFetch<AuthResponse>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        });
        setStoredToken(res.token);
        onAuthSuccess(res.user);
      } else if (mode === 'signup') {
        const res = await apiFetch<AuthResponse>('/api/auth/signup', {
          method: 'POST',
          body: JSON.stringify({
            email,
            password,
            name,
            city,
            address: address || undefined,
            diet,
            allergens,
            budget: Number(budget),
          }),
        });
        setStoredToken(res.token);
        onAuthSuccess(res.user);
      } else {
        const res = await apiFetch<{ user: UserProfile }>('/api/auth/profile', {
          method: 'PATCH',
          body: JSON.stringify({
            name,
            city,
            address: address || undefined,
            diet,
            allergens,
            budget: Number(budget),
          }),
        });
        onAuthSuccess(res.user);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <h3 style={{ margin: 0, fontSize: 18 }}>
            {mode === 'profile' ? 'Profile & Guardrails' : mode === 'login' ? 'Log In' : 'Create Account'}
          </h3>
          <button className="btn btn-secondary btn-icon" onClick={onClose} type="button">
            <X size={16} />
          </button>
        </div>

        <div style={{ display: 'flex', gap: 6, marginBottom: 16 }}>
          {user && (
            <button
              type="button"
              className={`btn ${mode === 'profile' ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setMode('profile')}
            >
              Edit Profile
            </button>
          )}
          <button
            type="button"
            className={`btn ${mode === 'login' ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setMode('login')}
          >
            Log In
          </button>
          <button
            type="button"
            className={`btn ${mode === 'signup' ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setMode('signup')}
          >
            Sign Up
          </button>
        </div>

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {(mode === 'login' || mode === 'signup') && (
            <>
              <div>
                <label style={{ fontSize: 12, fontWeight: 700 }}>Email</label>
                <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
              </div>
              <div>
                <label style={{ fontSize: 12, fontWeight: 700 }}>Password</label>
                <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
              </div>
            </>
          )}

          {(mode === 'signup' || mode === 'profile') && (
            <>
              <div>
                <label style={{ fontSize: 12, fontWeight: 700 }}>Name</label>
                <input className="input" value={name} onChange={(e) => setName(e.target.value)} required />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ fontSize: 12, fontWeight: 700 }}>City</label>
                  <select className="select" value={city} onChange={(e) => setCity(e.target.value)}>
                    {CITIES.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label style={{ fontSize: 12, fontWeight: 700 }}>Diet</label>
                  <select className="select" value={diet} onChange={(e) => setDiet(e.target.value as Diet)}>
                    <option value="veg">Veg</option>
                    <option value="jain">Jain</option>
                    <option value="eggetarian">Eggetarian</option>
                    <option value="nonveg">Non-Veg</option>
                  </select>
                </div>
              </div>
              <div>
                <label style={{ fontSize: 12, fontWeight: 700 }}>Delivery Address</label>
                <input className="input" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Leave blank for city default" />
              </div>
              <div>
                <label style={{ fontSize: 12, fontWeight: 700 }}>Default Budget (₹)</label>
                <input className="input" type="number" min={100} value={budget} onChange={(e) => setBudget(Number(e.target.value))} />
              </div>
              <div>
                <label style={{ fontSize: 12, fontWeight: 700, display: 'block', marginBottom: 6 }}>
                  Allergens (hard-blocked in code)
                </label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {ALLERGENS.map((a) => {
                    const active = allergens.includes(a);
                    return (
                      <button
                        key={a}
                        type="button"
                        className={`chip-btn`}
                        style={
                          active
                            ? { background: '#fef2f2', color: '#b91c1c', borderColor: '#fca5a5' }
                            : undefined
                        }
                        onClick={() => toggleAllergen(a)}
                      >
                        {active ? '✕ ' : '+ '}{a}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          {error && <div className="alert-error">{error}</div>}

          <button className="btn btn-primary" type="submit" disabled={loading}>
            {loading ? 'Saving...' : mode === 'login' ? 'Log In (Demo: demo@twiggy.in / twiggy123)' : mode === 'signup' ? 'Create Account' : 'Save Profile'}
          </button>
        </form>
      </div>
    </div>
  );
}
