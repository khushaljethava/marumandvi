// Tiny API client. The token is the player's only credential; it lives in this browser.
const TOKEN_KEY = 'pom:token';
const store = {
  get: k => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} },
};

async function call(method, url, body, { keepalive = false } = {}) {
  const token = store.get(TOKEN_KEY);
  const r = await fetch(url, {
    method, keepalive,
    headers: { ...(body && { 'Content-Type': 'application/json' }), ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  if (r.status === 204) return null;
  const json = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(json.error || `HTTP ${r.status}`), { status: r.status });
  return json;
}

export const api = {
  hasToken: () => !!store.get(TOKEN_KEY),
  forget: () => store.set(TOKEN_KEY, null),
  async createPlayer(name) {
    const p = await call('POST', '/api/players', { name });
    store.set(TOKEN_KEY, p.token);
    return p;
  },
  me: () => call('GET', '/api/me'),
  rename: name => call('PATCH', '/api/me', { name }),
  getProgress: city => call('GET', `/api/progress/${city}`),
  putProgress: (city, p, opts) => call('PUT', `/api/progress/${city}`, p, opts),
  places: city => call('GET', `/api/cities/${city}/places`),
  local: store,
};
