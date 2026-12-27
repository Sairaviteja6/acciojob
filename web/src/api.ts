import type { CartView, OrderRecord, ToolTraceEntry, UserProfile } from './types';

const TOKEN_KEY = 'twiggy_token';

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token: string | null): void {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
  tokenOverride?: string | null
): Promise<T> {
  const token = tokenOverride ?? getStoredToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) ?? {}),
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export interface ChatStreamCallbacks {
  onMeta?: (meta: { mode: string; model: string; session_id: string }) => void;
  onToolCall?: (tc: { id: string; tool: string; args: Record<string, unknown> }) => void;
  onToolResult?: (tr: ToolTraceEntry) => void;
  onCartUpdate?: (cart: CartView) => void;
  onOrderUpdate?: (order: OrderRecord) => void;
  onToken?: (text: string) => void;
  onDone?: (payload: {
    reply: string;
    tool_traces: ToolTraceEntry[];
    cart: CartView;
    latest_order: OrderRecord | null;
    mode: string;
    model: string;
  }) => void;
  onError?: (msg: string) => void;
}

export async function streamGenieChat(
  message: string,
  sessionId: string,
  callbacks: ChatStreamCallbacks
): Promise<void> {
  const token = getStoredToken();
  const res = await fetch('/api/chat?stream=true', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ message, session_id: sessionId }),
  });

  if (!res.ok || !res.body) {
    const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
    throw new Error((err as { error?: string }).error || 'Chat request failed');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() ?? '';

    for (const block of blocks) {
      const lines = block.split('\n');
      let event = 'message';
      let dataStr = '';
      for (const line of lines) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
      }
      if (!dataStr) continue;
      const data = JSON.parse(dataStr);

      if (event === 'meta') callbacks.onMeta?.(data);
      else if (event === 'tool_call') callbacks.onToolCall?.(data);
      else if (event === 'tool_result') callbacks.onToolResult?.(data);
      else if (event === 'cart_update') callbacks.onCartUpdate?.(data);
      else if (event === 'order_update') callbacks.onOrderUpdate?.(data);
      else if (event === 'token') callbacks.onToken?.(data.text);
      else if (event === 'done') callbacks.onDone?.(data);
      else if (event === 'error') callbacks.onError?.(data.error);
    }
  }
}

export type AuthResponse = { token: string; user: UserProfile };
