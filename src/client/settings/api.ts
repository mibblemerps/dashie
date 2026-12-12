import type {
  GeneralUpdate,
  HomeAssistantTestResult,
  HomeAssistantUpdate,
  ModuleUpdate,
  SettingsState,
} from '../../shared/types.js';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new ApiError(res.status, json.error ?? `Request failed (${res.status})`);
  return json as T;
}

export const api = {
  auth: () => request<{ required: boolean; authenticated: boolean }>('GET', '/auth'),
  login: (password: string) => request<{ ok: true }>('POST', '/auth/login', { password }),
  logout: () => request<{ ok: true }>('POST', '/auth/logout'),
  settings: () => request<SettingsState>('GET', '/settings'),
  updateGeneral: (update: GeneralUpdate) => request<SettingsState>('PUT', '/settings/general', update),
  testHomeAssistant: (update: HomeAssistantUpdate) =>
    request<HomeAssistantTestResult>('POST', '/settings/home-assistant/test', update),
  setPassword: (password: string | null) => request<SettingsState>('PUT', '/settings/password', { password }),
  updateModule: (id: string, update: ModuleUpdate) =>
    request<SettingsState>('PUT', `/modules/${encodeURIComponent(id)}`, update),
};
