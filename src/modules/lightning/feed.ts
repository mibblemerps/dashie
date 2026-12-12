// Blitzortung.org's live strike feed (the one lightningmaps.org and map.blitzortung.org use).
// It's a websocket that, after a `{"a":111}` hello, sends one LZW-compressed JSON message per
// strike, worldwide. There's no history: only strikes from after the connection opens.

import { WebSocket } from 'ws';

export const FEED_HOSTS = ['ws1.blitzortung.org', 'ws2.blitzortung.org', 'ws3.blitzortung.org', 'ws8.blitzortung.org'];

/** The feed is global and busy, so this long without a message means the connection is stuck. */
const SILENCE_MS = 90_000;
const RETRY_MIN_MS = 5_000;
const RETRY_MAX_MS = 120_000;

export interface Strike {
  lat: number;
  lon: number;
  /** Epoch ms. */
  time: number;
}

/**
 * Undoes Blitzortung's LZW-style compression: characters below U+0100 are literals,
 * higher ones refer to the dictionary built up so far in the same message.
 */
export function decodeMessage(input: string): string {
  if (!input) return '';
  const chars = input.split('');
  const dictionary = new Map<number, string>();
  let previous = chars[0]!;
  let first = previous;
  const out = [previous];
  let next = 256;
  for (let i = 1; i < chars.length; i++) {
    const code = chars[i]!.charCodeAt(0);
    const entry = code < 256 ? chars[i]! : (dictionary.get(code) ?? previous + first);
    out.push(entry);
    first = entry.charAt(0);
    dictionary.set(next++, previous + first);
    previous = entry;
  }
  return out.join('');
}

/** Parses one feed message into a strike, or null if it isn't one. */
export function parseStrike(message: string): Strike | null {
  let data: unknown;
  try {
    data = JSON.parse(decodeMessage(message));
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const { lat, lon, time } = data as Record<string, unknown>;
  if (typeof lat !== 'number' || typeof lon !== 'number' || typeof time !== 'number') return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  // Nanoseconds since the epoch.
  return { lat, lon, time: Math.round(time / 1e6) };
}

export interface FeedHandlers {
  onStrike(strike: Strike): void;
  /** Called when the connection opens (true) or drops (false). */
  onConnected(connected: boolean): void;
  log: { info(...args: unknown[]): void; warn(...args: unknown[]): void };
}

/** Starts the feed and keeps it connected. Returns a function that stops it. */
export type OpenFeed = (handlers: FeedHandlers) => () => void;

export const openBlitzortung: OpenFeed = ({ onStrike, onConnected, log }) => {
  let stopped = false;
  let socket: WebSocket | null = null;
  let hostIndex = Math.floor(Math.random() * FEED_HOSTS.length);
  let retryMs = RETRY_MIN_MS;
  let retryTimer: NodeJS.Timeout | undefined;
  let silenceTimer: NodeJS.Timeout | undefined;
  let connected = false;

  const setConnected = (value: boolean) => {
    if (value === connected) return;
    connected = value;
    onConnected(value);
  };

  const connect = () => {
    if (stopped) return;
    const host = FEED_HOSTS[hostIndex % FEED_HOSTS.length]!;
    const ws = new WebSocket(`wss://${host}/`, { origin: 'https://map.blitzortung.org', handshakeTimeout: 15_000 });
    socket = ws;
    const resetSilence = () => {
      clearTimeout(silenceTimer);
      silenceTimer = setTimeout(() => {
        log.warn(`no data from ${host} for ${SILENCE_MS / 1000}s, reconnecting`);
        ws.terminate();
      }, SILENCE_MS);
    };

    ws.on('open', () => {
      log.info(`connected to ${host}`);
      ws.send('{"a":111}');
      retryMs = RETRY_MIN_MS;
      setConnected(true);
      resetSilence();
    });
    ws.on('message', (data) => {
      resetSilence();
      const strike = parseStrike(data.toString());
      if (strike) onStrike(strike);
    });
    ws.on('error', (err) => log.warn(`${host}:`, err.message));
    ws.on('close', () => {
      clearTimeout(silenceTimer);
      if (socket !== ws) return;
      socket = null;
      setConnected(false);
      if (stopped) return;
      hostIndex++; // try the next server
      retryTimer = setTimeout(connect, retryMs);
      retryMs = Math.min(RETRY_MAX_MS, retryMs * 2);
    });
  };

  connect();
  return () => {
    stopped = true;
    clearTimeout(retryTimer);
    clearTimeout(silenceTimer);
    socket?.terminate();
    socket = null;
  };
};
