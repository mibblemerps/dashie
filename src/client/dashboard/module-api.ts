/**
 * Front-end half of a module. The dashboard creates one container element per
 * placed module (`<section class="module module--<id>">`) and calls `mount`.
 * `update` receives whatever the server half passed to `ctx.publish`.
 */
export interface ClientModule<D = unknown> {
  /** Must match the server module's ID. */
  id: string;
  mount(el: HTMLElement): ClientModuleInstance<D>;
}

export interface ClientModuleInstance<D = unknown> {
  update(data: D): void;
  /** Clear timers etc. Called when the module is removed from the board. */
  destroy?(): void;
}

export function defineClientModule<D>(module: ClientModule<D>): ClientModule<D> {
  return module;
}

/** Tiny element helper. Always sets text via textContent, so it's safe for untrusted strings. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

/** Standard module header used by the built-in modules. */
export function moduleHeader(title: string, icon?: string): HTMLElement {
  const header = h('header', 'module-header');
  if (icon) header.append(h('span', 'module-icon', icon));
  header.append(h('span', 'module-title', title));
  return header;
}

export function formatRelativeTime(time: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - time) / 1000));
  if (seconds < 60) return 'Just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
