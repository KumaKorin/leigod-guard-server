const API_BASE = '';

export function getToken(): string {
  return localStorage.getItem('leigod_guard_token') || '';
}

export function setToken(token: string) {
  localStorage.setItem('leigod_guard_token', token);
}

export function clearToken() {
  localStorage.removeItem('leigod_guard_token');
}

export async function request(path: string, options: RequestInit = {}) {
  const token = getToken();
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string>),
  };

  if (options.body) {
    headers['Content-Type'] = 'application/json';
  }

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
    credentials: 'same-origin',
  });

  const isAuthBypassPath =
    path.includes('/api/login') ||
    path.includes('/api/setup') ||
    path.includes('/api/status') ||
    path.includes('/api/auth/');

  if (res.status === 401 && !isAuthBypassPath) {
    clearToken();
    window.dispatchEvent(new Event('leigod-auth-expired'));
    throw new Error('未授权或登录已过期');
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `请求失败 (HTTP ${res.status})`);
  }

  return data;
}
