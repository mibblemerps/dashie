import type { Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { ServerMessage } from '../shared/types.js';
import type { Dashboard } from './dashboard.js';

export const WS_PATH = '/ws';
/** The dashboard treats the connection as dead if it hears nothing for ~2.5 of these. */
const PING_INTERVAL_MS = 15_000;

/**
 * Attaches the dashboard WebSocket to the HTTP server. Uses `noServer` so other
 * upgrade handlers (Vite's HMR socket in dev) keep working.
 */
export function attachWebSocket(server: Server, dashboard: Dashboard, buildId: string): () => void {
  const wss = new WebSocketServer({ noServer: true });
  const alive = new WeakMap<WebSocket, boolean>();

  server.on('upgrade', (req, socket, head) => {
    const { pathname } = new URL(req.url ?? '/', 'http://localhost');
    if (pathname !== WS_PATH) return;
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  const send = (ws: WebSocket, msg: ServerMessage) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  };

  wss.on('connection', (ws) => {
    alive.set(ws, true);
    ws.on('pong', () => alive.set(ws, true));
    ws.on('error', () => ws.terminate());
    send(ws, dashboard.initMessage(buildId));
  });

  const unsubscribe = dashboard.subscribe((msg) => {
    const json = JSON.stringify(msg);
    for (const ws of wss.clients) {
      if (ws.readyState === WebSocket.OPEN) ws.send(json);
    }
  });

  // Protocol-level pings let the server drop dead clients; app-level pings
  // let the browser notice a dead server (browsers can't see protocol pings).
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.get(ws)) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      ws.ping();
      send(ws, { type: 'ping' });
    }
  }, PING_INTERVAL_MS);

  return () => {
    clearInterval(heartbeat);
    unsubscribe();
    for (const ws of wss.clients) ws.terminate();
    wss.close();
  };
}
