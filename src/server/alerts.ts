import type { Alert } from '../shared/types.js';

/** How long a "persistent" mark lasts before the module must re-mark it. */
export const PERSISTENT_WINDOW_MS = 60_000;
/** Non-persistent alerts expire after this long unless the module sets its own TTL. */
export const DEFAULT_TTL_MS = 24 * 60 * 60_000;
/** Hard cap on stored alerts; the oldest non-persistent ones are dropped first. */
export const MAX_ALERTS = 100;

export interface RaiseAlert {
  /** Module-local ID. Raising the same ID again updates the existing alert. */
  id: string;
  icon: string;
  name: string;
  body: string;
  image?: string;
  persistent?: boolean;
  /** Override how long the alert lives, in milliseconds. */
  ttlMs?: number;
}

interface StoredAlert extends Alert {
  persistentUntil: number;
  expiresAt: number;
}

type Listener = (alerts: Alert[]) => void;

/**
 * Central store any module can raise alerts into or read alerts from.
 *
 * Persistence is a lease: marking an alert persistent keeps it persistent for
 * PERSISTENT_WINDOW_MS, after which it reverts to a normal alert unless the
 * module re-marks it (e.g. every 30s).
 */
export class AlertService {
  private alerts = new Map<string, StoredAlert>();
  private listeners = new Set<Listener>();
  private sweepTimer: NodeJS.Timeout | null = null;

  constructor(private now: () => number = Date.now) {}

  start(sweepIntervalMs = 5_000): void {
    this.sweepTimer ??= setInterval(() => this.sweep(), sweepIntervalMs);
    this.sweepTimer.unref();
  }

  stop(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = null;
  }

  raise(source: string, input: RaiseAlert): Alert {
    const now = this.now();
    const id = `${source}:${input.id}`;
    const alert: StoredAlert = {
      id,
      source,
      icon: input.icon,
      name: input.name,
      body: input.body,
      ...(input.image ? { image: input.image } : {}),
      time: now,
      persistent: !!input.persistent,
      persistentUntil: input.persistent ? now + PERSISTENT_WINDOW_MS : 0,
      expiresAt: now + (input.ttlMs ?? DEFAULT_TTL_MS),
    };
    this.alerts.set(id, alert);
    this.enforceCap();
    this.emit();
    return toPublic(alert);
  }

  /** Re-marks an alert as persistent. Returns false if the alert doesn't exist. */
  markPersistent(source: string, localId: string): boolean {
    const alert = this.alerts.get(`${source}:${localId}`);
    if (!alert) return false;
    const wasPersistent = alert.persistent;
    alert.persistent = true;
    alert.persistentUntil = this.now() + PERSISTENT_WINDOW_MS;
    if (!wasPersistent) this.emit();
    return true;
  }

  clear(source: string, localId: string): void {
    if (this.alerts.delete(`${source}:${localId}`)) this.emit();
  }

  clearSource(source: string): void {
    let changed = false;
    for (const [id, alert] of this.alerts) {
      if (alert.source === source) {
        this.alerts.delete(id);
        changed = true;
      }
    }
    if (changed) this.emit();
  }

  /** Active alerts: persistent first, then newest first. */
  list(): Alert[] {
    return [...this.alerts.values()]
      .sort((a, b) => Number(b.persistent) - Number(a.persistent) || b.time - a.time)
      .map(toPublic);
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Expires persistent leases and old alerts. Public for tests. */
  sweep(): void {
    const now = this.now();
    let changed = false;
    for (const [id, alert] of this.alerts) {
      if (alert.persistent && alert.persistentUntil <= now) {
        alert.persistent = false;
        changed = true;
      }
      if (!alert.persistent && alert.expiresAt <= now) {
        this.alerts.delete(id);
        changed = true;
      }
    }
    if (changed) this.emit();
  }

  private enforceCap(): void {
    if (this.alerts.size <= MAX_ALERTS) return;
    const removable = [...this.alerts.values()]
      .filter((a) => !a.persistent)
      .sort((a, b) => a.time - b.time);
    for (const alert of removable) {
      if (this.alerts.size <= MAX_ALERTS) break;
      this.alerts.delete(alert.id);
    }
  }

  private emit(): void {
    const snapshot = this.list();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch (err) {
        console.error('[alerts] listener failed', err);
      }
    }
  }
}

function toPublic({ persistentUntil: _p, expiresAt: _e, ...alert }: StoredAlert): Alert {
  return alert;
}
