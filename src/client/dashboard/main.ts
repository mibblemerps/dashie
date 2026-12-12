import '../fonts.js';
import { clientModules } from '../../modules/registry.client.js';
import type { Layout, Placement, ServerMessage } from '../../shared/types.js';
import './dashboard.css';
import type { ClientModule, ClientModuleInstance } from './module-api.js';

const grid = document.getElementById('grid')!;
const definitions = new Map<string, ClientModule<unknown>>(clientModules.map((m) => [m.id, m]));

interface Mounted {
  el: HTMLElement;
  /** null while the module is showing an error. */
  instance: ClientModuleInstance | null;
}

const mounted = new Map<string, Mounted>();
/** Latest data per module, so a module that reappears renders immediately. */
const dataCache = new Map<string, unknown>();
const errors = new Map<string, string>();
let buildId: string | null = null;

// ---- Rendering ----

function applyLayout(layout: Layout): void {
  grid.style.gridTemplateColumns = `repeat(${layout.grid.cols}, minmax(0, 1fr))`;
  grid.style.gridTemplateRows = `repeat(${layout.grid.rows}, minmax(0, 1fr))`;

  const visible = new Set(layout.placements.map((p) => p.moduleId));
  for (const [id, entry] of mounted) {
    if (!visible.has(id)) unmount(id, entry);
  }
  for (const placement of layout.placements) {
    const entry = mounted.get(placement.moduleId) ?? mount(placement.moduleId);
    position(entry.el, placement);
  }
}

function position(el: HTMLElement, p: Placement): void {
  el.style.gridColumn = `${p.x + 1} / span ${p.w}`;
  el.style.gridRow = `${p.y + 1} / span ${p.h}`;
  // Exposed for module CSS that wants exact sizes, e.g. .module--clock[data-w='2'].
  el.dataset.w = String(p.w);
  el.dataset.h = String(p.h);
  el.classList.toggle('module--pinned', p.pinned);
}

function mount(id: string): Mounted {
  const el = document.createElement('section');
  el.className = `module module--${id}`;
  el.dataset.module = id;
  grid.append(el);
  const entry: Mounted = { el, instance: null };
  mounted.set(id, entry);

  const def = definitions.get(id);
  if (!def) {
    showError(entry, `No front-end for module "${id}"`);
    return entry;
  }
  try {
    entry.instance = def.mount(el);
  } catch (err) {
    console.error(`[${id}] mount failed`, err);
    showError(entry, 'Failed to display');
    return entry;
  }
  if (errors.has(id)) showError(entry, errors.get(id)!);
  else if (dataCache.has(id)) deliver(id, dataCache.get(id));
  return entry;
}

function unmount(id: string, entry: Mounted): void {
  try {
    entry.instance?.destroy?.();
  } catch (err) {
    console.error(`[${id}] destroy failed`, err);
  }
  entry.el.remove();
  mounted.delete(id);
}

/** Remounts a module from scratch, e.g. after an error clears. */
function remount(id: string): void {
  const entry = mounted.get(id);
  if (!entry) return;
  const { style, dataset, classList } = entry.el;
  const { gridColumn, gridRow } = style;
  const { w, h } = dataset;
  const pinned = classList.contains('module--pinned');
  unmount(id, entry);
  const fresh = mount(id);
  fresh.el.style.gridColumn = gridColumn;
  fresh.el.style.gridRow = gridRow;
  if (w && h) Object.assign(fresh.el.dataset, { w, h });
  fresh.el.classList.toggle('module--pinned', pinned);
}

function deliver(id: string, data: unknown): void {
  const entry = mounted.get(id);
  if (!entry?.instance) return;
  try {
    entry.instance.update(data);
  } catch (err) {
    // One broken module must never take the rest of the board down.
    console.error(`[${id}] update failed`, err);
    showError(entry, 'Failed to display');
  }
}

function showError(entry: Mounted, message: string): void {
  try {
    entry.instance?.destroy?.();
  } catch {
    // ignore
  }
  entry.instance = null;
  const box = document.createElement('div');
  box.className = 'module-body module-message module-error';
  box.textContent = `⚠ ${message}`;
  entry.el.replaceChildren(box);
}

// ---- Connection ----

const STALE_AFTER_MS = 40_000;
let socket: WebSocket | null = null;
let retryDelay = 1000;
let staleTimer: ReturnType<typeof setTimeout> | undefined;

function connect(): void {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${protocol}//${location.host}/ws`);
  socket = ws;

  ws.addEventListener('open', () => {
    retryDelay = 1000;
    document.body.classList.remove('dashie--disconnected');
    resetStaleTimer();
  });

  ws.addEventListener('message', (event) => {
    resetStaleTimer();
    let msg: ServerMessage;
    try {
      msg = JSON.parse(String(event.data)) as ServerMessage;
    } catch {
      return;
    }
    handle(msg);
  });

  ws.addEventListener('close', () => {
    if (socket !== ws) return;
    socket = null;
    clearTimeout(staleTimer);
    document.body.classList.add('dashie--disconnected');
    // Exponential backoff with jitter, capped at 30s.
    const delay = retryDelay * (0.75 + Math.random() * 0.5);
    retryDelay = Math.min(retryDelay * 2, 30_000);
    setTimeout(connect, delay);
  });

  ws.addEventListener('error', () => ws.close());
}

/** Browsers don't always notice a dead connection (e.g. Wi-Fi drop), so watch for server pings. */
function resetStaleTimer(): void {
  clearTimeout(staleTimer);
  staleTimer = setTimeout(() => socket?.close(), STALE_AFTER_MS);
}

function handle(msg: ServerMessage): void {
  switch (msg.type) {
    case 'init':
      // A different build ID means the server restarted (maybe with new code): start fresh.
      if (buildId !== null && buildId !== msg.buildId) {
        location.reload();
        return;
      }
      buildId = msg.buildId;
      dataCache.clear();
      for (const [id, data] of Object.entries(msg.data)) dataCache.set(id, data);
      errors.clear();
      for (const [id, message] of Object.entries(msg.errors)) errors.set(id, message);
      applyLayout(msg.layout);
      for (const [id, entry] of mounted) {
        if (errors.has(id)) showError(entry, errors.get(id)!);
        else if (dataCache.has(id)) deliver(id, dataCache.get(id));
      }
      break;
    case 'layout':
      applyLayout(msg.layout);
      break;
    case 'data':
      dataCache.set(msg.moduleId, msg.data);
      if (!errors.has(msg.moduleId)) deliver(msg.moduleId, msg.data);
      break;
    case 'moduleError': {
      const entry = mounted.get(msg.moduleId);
      if (msg.message === null) {
        if (errors.delete(msg.moduleId)) remount(msg.moduleId);
      } else {
        errors.set(msg.moduleId, msg.message);
        if (entry) showError(entry, msg.message);
      }
      break;
    }
    case 'reload':
      location.reload();
      break;
    case 'ping':
      break;
  }
}

connect();
