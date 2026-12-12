import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { serverModules } from '../modules/registry.server.js';
import { createApi } from './api.js';
import { ConfigStore } from './config.js';
import { Dashboard } from './dashboard.js';
import { attachWebSocket } from './ws.js';

const here = dirname(fileURLToPath(import.meta.url));
const isDev = import.meta.url.endsWith('.ts');
const root = findProjectRoot(here);

try {
  process.loadEnvFile(join(root, '.env'));
} catch {
  // .env is optional
}

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '0.0.0.0';
const configPath = resolve(root, process.env.DASHIE_CONFIG ?? 'data/config.json');
const clientDir = join(root, 'dist/client');
const themesDir = isDev ? join(root, 'public/themes') : join(clientDir, 'themes');
/** Changes every server start, so dashboards reload to pick up new code after a restart. */
const buildId = randomBytes(8).toString('hex');

async function listThemes(): Promise<string[]> {
  const files = await readdir(themesDir).catch(() => [] as string[]);
  return files
    .filter((f) => f.endsWith('.css'))
    .map((f) => f.slice(0, -4))
    .filter((name) => /^[\w-]+$/.test(name))
    .sort();
}

async function main(): Promise<void> {
  const store = new ConfigStore(configPath);
  const dashboard = new Dashboard({
    modules: serverModules,
    store,
    config: await store.load(),
    listThemes,
    cacheDir: join(dirname(configPath), 'cache'),
  });
  await dashboard.start();

  const app = express();
  app.disable('x-powered-by');
  const server = createServer(app);

  app.use('/api', createApi(dashboard));

  // The dashboard always links /theme.css; this serves whichever theme is selected.
  app.get('/theme.css', async (_req, res) => {
    const themes = await listThemes();
    const theme = themes.includes(dashboard.theme) ? dashboard.theme : themes[0];
    if (!theme) {
      res.status(404).end();
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(join(themesDir, `${theme}.css`));
  });

  // Files modules publish for their front-ends (ctx.assets). URLs carry a content hash, so cache hard.
  app.get('/modules/:id/assets/:name', (req, res) => {
    const asset = dashboard.asset(req.params.id, req.params.name);
    if (!asset) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', asset.contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
    res.send(asset.data);
  });

  // Express's non-strict routing also matches "/settings/" here, so check the exact path.
  app.get('/settings', (req, res, next) => {
    if (req.path === '/settings') res.redirect(301, '/settings/');
    else next();
  });

  if (isDev) {
    const { createServer: createVite } = await import('vite');
    const vite = await createVite({
      configFile: join(root, 'vite.config.ts'),
      server: { middlewareMode: true, hmr: { server } },
      appType: 'mpa',
    });
    app.use(vite.middlewares);
  } else {
    if (!existsSync(join(clientDir, 'index.html'))) {
      throw new Error(`No client build found in ${clientDir}. Run "npm run build" first.`);
    }
    app.use(
      express.static(clientDir, {
        setHeaders(res, path) {
          if (path.includes(`${join('dist', 'client', 'assets')}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      }),
    );
  }

  const closeWs = attachWebSocket(server, dashboard, buildId);

  server.listen(port, host, () => {
    console.log(`Dashie running at http://${host === '0.0.0.0' ? 'localhost' : host}:${port}/`);
    console.log(`Settings at http://${host === '0.0.0.0' ? 'localhost' : host}:${port}/settings/`);
    console.log(`Config file: ${configPath}${isDev ? ' (dev mode)' : ''}`);
  });

  const shutdown = async () => {
    console.log('Shutting down…');
    closeWs();
    await dashboard.stop();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

function findProjectRoot(start: string): string {
  let dir = start;
  while (!existsSync(join(dir, 'package.json'))) {
    const parent = dirname(dir);
    if (parent === dir) throw new Error('Could not find project root (package.json)');
    dir = parent;
  }
  return dir;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
