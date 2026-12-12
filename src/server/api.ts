import express, { type NextFunction, type Request, type Response } from 'express';
import type { GeneralUpdate, HomeAssistantUpdate, ModuleUpdate } from '../shared/types.js';
import {
  hashPassword,
  parseCookies,
  SESSION_COOKIE,
  SESSION_MAX_AGE_S,
  SessionStore,
  verifyPassword,
} from './auth.js';
import type { Dashboard } from './dashboard.js';
import { ValidationError } from './settings-schema.js';

export function createApi(dashboard: Dashboard): express.Router {
  const sessions = new SessionStore();
  const router = express.Router();
  router.use(express.json({ limit: '100kb' }));

  const sessionToken = (req: Request) => parseCookies(req.headers.cookie)[SESSION_COOKIE];
  const isAuthenticated = (req: Request) =>
    !dashboard.passwordHash || sessions.isValid(sessionToken(req));

  const setSessionCookie = (res: Response, token: string) => {
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MAX_AGE_S}`,
    );
  };

  // ---- Auth (unprotected) ----

  router.get('/auth', (req, res) => {
    res.json({ required: !!dashboard.passwordHash, authenticated: isAuthenticated(req) });
  });

  router.post('/auth/login', async (req, res) => {
    const hash = dashboard.passwordHash;
    if (!hash) {
      res.json({ ok: true });
      return;
    }
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!(await verifyPassword(password, hash))) {
      // Small delay to slow down guessing.
      await new Promise((resolve) => setTimeout(resolve, 1000));
      res.status(401).json({ error: 'Incorrect password' });
      return;
    }
    setSessionCookie(res, sessions.create());
    res.json({ ok: true });
  });

  router.post('/auth/logout', (req, res) => {
    sessions.revoke(sessionToken(req));
    res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
    res.json({ ok: true });
  });

  // ---- Everything below requires auth (when a password is set) ----

  router.use((req, res, next) => {
    if (isAuthenticated(req)) next();
    else res.status(401).json({ error: 'Not logged in' });
  });

  router.get('/settings', async (_req, res) => {
    res.json(await dashboard.settingsState());
  });

  router.put('/settings/general', async (req, res) => {
    const body = (req.body ?? {}) as GeneralUpdate;
    await dashboard.updateGeneral({
      ...(body.theme !== undefined ? { theme: String(body.theme) } : {}),
      ...(body.grid !== undefined ? { grid: body.grid } : {}),
      ...(body.layoutMode !== undefined ? { layoutMode: body.layoutMode } : {}),
      ...(body.timezone !== undefined ? { timezone: String(body.timezone).trim() } : {}),
      ...(body.homeAssistant !== undefined ? { homeAssistant: haUpdate(body.homeAssistant) } : {}),
    });
    res.json(await dashboard.settingsState());
  });

  router.post('/settings/home-assistant/test', async (req, res) => {
    res.json(await dashboard.testHomeAssistant(haUpdate(req.body ?? {})));
  });

  router.put('/settings/password', async (req, res) => {
    const password: unknown = req.body?.password;
    if (password === null || password === '') {
      await dashboard.setPasswordHash(null);
      sessions.revokeAll();
    } else if (typeof password === 'string') {
      if (password.length < 4) throw new ValidationError('Password must be at least 4 characters');
      await dashboard.setPasswordHash(await hashPassword(password));
      // Log out every other session, keep this one logged in.
      sessions.revokeAll();
      setSessionCookie(res, sessions.create());
    } else {
      throw new ValidationError('Password must be text');
    }
    res.json(await dashboard.settingsState());
  });

  router.put('/modules/:id', async (req, res) => {
    const body = (req.body ?? {}) as ModuleUpdate;
    if (body.settings !== undefined && (typeof body.settings !== 'object' || body.settings === null)) {
      throw new ValidationError('settings must be an object');
    }
    await dashboard.updateModule(String(req.params.id), body);
    res.json(await dashboard.settingsState());
  });

  router.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ValidationError) {
      res.status(400).json({ error: err.message });
      return;
    }
    if (err instanceof SyntaxError) {
      res.status(400).json({ error: 'Invalid JSON' });
      return;
    }
    console.error('[api]', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return router;
}

function haUpdate(raw: unknown): HomeAssistantUpdate {
  if (typeof raw !== 'object' || raw === null) throw new ValidationError('homeAssistant must be an object');
  const { url, token } = raw as Record<string, unknown>;
  if (url !== undefined && typeof url !== 'string') throw new ValidationError('Home Assistant URL must be text');
  if (token !== undefined && token !== null && typeof token !== 'string') {
    throw new ValidationError('Home Assistant token must be text');
  }
  return {
    ...(url !== undefined ? { url } : {}),
    ...(token !== undefined ? { token } : {}),
  };
}
