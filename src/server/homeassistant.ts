// Small client for the Home Assistant REST API, shared by every module.
// https://developers.home-assistant.io/docs/api/rest/

export interface HomeAssistantConfig {
  /** Base URL, e.g. `http://homeassistant.local:8123`. Empty means not set up. */
  url: string;
  /** Long-lived access token, or null if not set. */
  token: string | null;
}

export interface HaEntityState {
  entity_id: string;
  /** Always a string in HA, even for numeric sensors. */
  state: string;
  attributes: Record<string, unknown>;
  last_changed: string;
  last_updated: string;
}

/** One state change from `/api/history`. */
export interface HaHistoryPoint {
  state: string;
  /** Epoch ms of the change. */
  at: number;
}

export class HomeAssistantError extends Error {
  override name = 'HomeAssistantError';
}

const REQUEST_TIMEOUT_MS = 10_000;

/** Trims whitespace and trailing slashes. Throws if it isn't an http(s) URL. Empty stays empty. */
export function normalizeHaUrl(raw: string): string {
  const url = raw.trim().replace(/\/+$/, '');
  if (!url) return '';
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new HomeAssistantError('Home Assistant URL must be a full URL, e.g. http://homeassistant.local:8123');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new HomeAssistantError('Home Assistant URL must start with http:// or https://');
  }
  return url;
}

/**
 * Reads its config through a getter on every request, so a change on the
 * settings page applies straight away without restarting modules.
 */
export class HomeAssistant {
  constructor(private readonly getConfig: () => HomeAssistantConfig) {}

  get configured(): boolean {
    const { url, token } = this.getConfig();
    return !!url && !!token;
  }

  getState(entityId: string, signal?: AbortSignal): Promise<HaEntityState> {
    return this.request<HaEntityState>(`/api/states/${encodeURIComponent(entityId)}`, signal, {
      404: `Entity "${entityId}" not found in Home Assistant`,
    });
  }

  /** Every entity's state in one request, keyed by entity ID. */
  async getStates(signal?: AbortSignal): Promise<Map<string, HaEntityState>> {
    const states = await this.request<HaEntityState[]>('/api/states', signal);
    if (!Array.isArray(states)) throw new HomeAssistantError('Home Assistant sent an unexpected list of states');
    return new Map(states.map((s) => [s.entity_id, s]));
  }

  /**
   * Each entity's state changes from `start` until now, oldest first. HA puts the
   * state at `start` first, so the list always begins with a baseline.
   */
  async getHistory(entityIds: string[], start: Date, signal?: AbortSignal): Promise<Map<string, HaHistoryPoint[]>> {
    const result = new Map<string, HaHistoryPoint[]>(entityIds.map((id) => [id, []]));
    if (entityIds.length === 0) return result;
    const query = `filter_entity_id=${entityIds.map(encodeURIComponent).join(',')}&minimal_response&no_attributes`;
    const body = await this.request<unknown>(`/api/history/period/${start.toISOString()}?${query}`, signal);
    if (!Array.isArray(body)) throw new HomeAssistantError('Home Assistant sent unexpected history');
    for (const series of body) {
      if (!Array.isArray(series) || series.length === 0) continue;
      // With minimal_response only the first point names its entity.
      const entityId = (series[0] as { entity_id?: string }).entity_id;
      const points = entityId ? result.get(entityId) : undefined;
      if (!points) continue;
      for (const p of series as { state?: unknown; last_changed?: string }[]) {
        const at = Date.parse(p.last_changed ?? '');
        if (typeof p.state === 'string' && Number.isFinite(at)) points.push({ state: p.state, at });
      }
    }
    return result;
  }

  private timeZone: { url: string; zone: string } | null = null;

  /** HA's time zone, e.g. "Australia/Adelaide". Cached per URL. */
  async getTimeZone(signal?: AbortSignal): Promise<string> {
    const { url } = this.getConfig();
    if (this.timeZone?.url === url) return this.timeZone.zone;
    const body = await this.request<{ time_zone?: string }>('/api/config', signal);
    const zone = body.time_zone;
    if (!zone) throw new HomeAssistantError('Home Assistant didn’t say which time zone it’s in');
    this.timeZone = { url, zone };
    return zone;
  }

  /** Checks a URL/token pair (saved or not) and returns HA's location name and version. */
  static async test(
    config: HomeAssistantConfig,
    signal?: AbortSignal,
  ): Promise<{ locationName: string; version: string }> {
    const body = await new HomeAssistant(() => config).request<{ location_name?: string; version?: string }>(
      '/api/config',
      signal,
    );
    return { locationName: body.location_name ?? 'Home Assistant', version: body.version ?? 'unknown version' };
  }

  private async request<T>(path: string, signal?: AbortSignal, messages: Record<number, string> = {}): Promise<T> {
    const { url, token } = this.getConfig();
    if (!url || !token) {
      throw new HomeAssistantError('Home Assistant isn’t set up. Add its URL and token in Settings → General.');
    }
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch(url + path, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      const reason = timeout.aborted ? 'timed out' : describeFetchError(err);
      throw new HomeAssistantError(`Couldn’t reach Home Assistant at ${url} (${reason})`);
    }
    if (!res.ok) {
      const message =
        messages[res.status] ??
        (res.status === 401 || res.status === 403
          ? 'Home Assistant rejected the access token'
          : `Home Assistant returned HTTP ${res.status}`);
      throw new HomeAssistantError(message);
    }
    try {
      return (await res.json()) as T;
    } catch {
      throw new HomeAssistantError('Home Assistant sent a response that isn’t JSON. Check the URL.');
    }
  }
}

function describeFetchError(err: unknown): string {
  // Node's fetch hides the useful part (ECONNREFUSED, ENOTFOUND...) in `cause`.
  const cause = (err as { cause?: { code?: string; message?: string } })?.cause;
  return cause?.code ?? cause?.message ?? (err instanceof Error ? err.message : String(err));
}

/**
 * A sensor's numeric value and unit, or null when HA has no reading
 * (`unavailable`, `unknown`, or anything that isn't a number).
 */
export function numericState(entity: HaEntityState): { value: number; unit: string | null } | null {
  const value = Number(entity.state);
  if (entity.state.trim() === '' || !Number.isFinite(value)) return null;
  const unit = entity.attributes.unit_of_measurement;
  return { value, unit: typeof unit === 'string' && unit ? unit : null };
}
