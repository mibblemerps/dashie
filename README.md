# Dashie

A modular home dashboard built for a Raspberry Pi running a full-screen kiosk browser.

- **Dashboard** (`/`): plain TypeScript, no framework. Updates live over a WebSocket and reconnects by itself.
- **Settings** (`/settings/`): a Vue app for enabling modules, editing their settings, arranging pinned modules, and picking the theme and grid size.
- **Server**: Node + Express. Modules fetch and process data here and push JSON to their front-end half.

## Quick start

```sh
npm install
npm run dev        # http://localhost:3000 (Vite middleware, hot reload)
```

Production without Docker:

```sh
npm ci
npm run build
npm start          # serves dist/, listens on PORT (default 3000)
```

You need Node 22 or newer. Optional environment variables (or a `.env` file, see `.env.example`):

| Variable        | Default            | Purpose                       |
| --------------- | ------------------ | ----------------------------- |
| `PORT`          | `3000`             | HTTP port                     |
| `HOST`          | `0.0.0.0`          | Bind address                  |
| `DASHIE_CONFIG` | `data/config.json` | Where all settings are stored |

Other scripts: `npm test` (unit tests), `npm run typecheck`.

## Deploying: server in Docker, Pi as a kiosk

The recommended setup runs the Dashie server in Docker on a home server, and the Raspberry Pi only runs a
full-screen browser pointed at it.

### On the home server

```sh
git clone <this repo> dashie && cd dashie   # or copy the folder over
mkdir -p data && sudo chown 1000:1000 data  # the container runs as UID 1000
docker compose up -d --build
```

Dashie is now on port 3000: the dashboard at `http://<server>:3000/` and settings at
`http://<server>:3000/settings/`. Settings are stored in `./data/config.json` on the host, so they survive
rebuilds. To move existing settings over, copy your old `data/config.json` into `./data/` before starting.

To update: `git pull && docker compose up -d --build`. The dashboards on the Pi notice the restart and reload
themselves.

`docker compose logs -f` shows the server log. The container has a health check against `/api/auth`.

### Automatic updates (GHCR + Watchtower)

Every push to `main` runs `.github/workflows/docker.yml`, which builds the image for amd64 and arm64 and
publishes it as `ghcr.io/mibblemerps/dashie:latest`. For a server that should follow `main` automatically,
use `deploy/server/compose.yaml` instead of building locally:

```sh
mkdir -p /opt/dashie/data && chown 1000:1000 /opt/dashie/data
cp deploy/server/compose.yaml /opt/dashie/compose.yaml
cd /opt/dashie && docker compose up -d
```

It serves Dashie on port 80 (`http://<server>/`), from the published image, plus Watchtower, which checks for a new image every 5 minutes, restarts
Dashie on it and deletes the old image. Watchtower only touches containers labelled
`com.centurylinklabs.watchtower.enable=true`, so other containers on the server are left alone.

### On the Raspberry Pi

The Pi only needs Chromium (and `curl`, both preinstalled on Raspberry Pi OS desktop). It doesn't need Node
or a copy of the code beyond `deploy/kiosk.sh`.

1. If the Pi used to run the server itself, stop it: `sudo systemctl disable --now dashie`.
2. Copy `deploy/kiosk.sh` to the Pi, e.g. `~/kiosk.sh`, and `chmod +x` it.
3. Start it when the desktop starts. On Raspberry Pi OS Bookworm or later (labwc), add this line to
   `~/.config/labwc/autostart`:

   ```sh
   /home/pi/kiosk.sh http://<server>:3000/ &   # or http://<server>/ with deploy/server/compose.yaml
   ```

   On older Wayfire-based images, put `kiosk = /home/pi/kiosk.sh http://<server>:3000/` under `[autostart]` in
   `~/.config/wayfire.ini` instead.

The script waits until the server answers before opening Chromium, so the Pi can boot before the server does.
It also installs the emoji font (`fonts-noto-color-emoji`) on first run if it's missing, using passwordless
`sudo` (the default on Raspberry Pi OS). If that fails, install it by hand or module icons will be missing.
After that the page needs no babysitting: if the server goes away it shows a small red dot in the corner and
keeps retrying, with backoff up to 30s, and it reloads itself when the server comes back. Changing the theme or
grid size in Settings reloads it too.

Give the server a fixed address (a DHCP reservation or a hostname such as `homeserver.local`) so the kiosk URL
doesn't change.

## How it works

### Config

Everything (enabled modules, pinned positions, module settings, theme, grid, password hash, Home Assistant
connection) lives in one JSON
file (`data/config.json`). Writes are atomic (temp file + rename), so a power cut can't corrupt it. If you lock
yourself out, stop Dashie, set `"passwordHash": null` in that file and start it again.

### Layout

The grid defaults to 16×9. Every module has a size in cells: its default, or whatever you set in the Layout tab.
Drag a pinned module's bottom-right corner, or type a W×H for any module. Any size from 1×1 up to the grid
works. Modules adapt their content to whatever size they're given.

1. **Pinned** modules are placed exactly where they're pinned, whatever their importance.
2. **Dynamic** modules with importance > 0 are sorted by importance, highest first, with ties broken by module
   ID. Each one is then placed first-fit, scanning from the top-left.
3. Dynamic modules that don't fit are dropped. The Layout tab in Settings lists them.

The server computes the layout and re-sends it only when it changes, which happens when a module's importance
changes or the config does. The server also rejects any change that would leave pinned modules overlapping or
cut off, and that includes shrinking the grid.

### Alerts

Any module can call `ctx.alerts.raise({ id, icon, name, body, image?, persistent? })`. IDs are namespaced per
module (`weather:storm`), so raising the same ID again updates the alert instead of duplicating it.

- **Persistent** works as a 60-second lease. A module keeps an alert persistent by calling
  `ctx.alerts.markPersistent(id)` regularly, e.g. every 30s. Once the lease lapses the
  alert becomes a normal one.
- **Normal** alerts expire after 24 hours, or after `ttlMs` if the module sets one. They can also be cleared
  with `ctx.alerts.clear(id)`. At most 100 alerts are kept, and the oldest non-persistent ones are dropped
  first.
- Disabling a module clears its alerts.
- `icon` is an emoji or short text.

The Alerts module lists persistent alerts first, highlighted and timed "Now", followed by the rest, newest first.

## Writing a module

A module is a folder in `src/modules/<id>/` with two halves. Both are registered by hand in
`src/modules/registry.server.ts` and `src/modules/registry.client.ts`.

**`server.ts`** runs in Node:

```ts
import { defineModule, importanceSetting } from '../../server/module-api.js';

export default defineModule<{ city: string; importance: number }>({
  id: 'example',
  name: 'Example',
  description: 'Shown on the settings page.',
  size: { w: 3, h: 2 },        // default size; users can resize it
  settings: [
    { id: 'city', name: 'City', type: 'string', default: '', hint: 'Subtext on the settings page' },
    importanceSetting('importance', 'Importance', 0.4),
  ],
  start(ctx) {
    ctx.setImportance(ctx.settings.importance);
    ctx.interval(async () => {
      const res = await fetch('https://example.com/api', { signal: ctx.signal });
      ctx.publish(await res.json()); // sent to the front-end as JSON
    }, 60_000, true);
  },
});
```

Setting types are `number` (with `min`, `max`, `step`, and `null` meaning "not set"), `string` (with `secret`,
which masks the field and never sends the value to the browser), `bool`, and `enum` (with `options`).

### Reading from Home Assistant

The Home Assistant connection (URL and long-lived access token) is set once under Settings → General and
shared by every module through `ctx.homeAssistant`:

```ts
import { HomeAssistantError, numericState } from '../../server/module-api.js';

ctx.interval(async () => {
  if (!ctx.homeAssistant.configured) return; // re-check each time: it can be set up while running
  const reading = numericState(await ctx.homeAssistant.getState('sensor.power')); // null if unavailable
  if (reading) ctx.publish({ watts: reading.value, unit: reading.unit });
}, 30_000, true);
```

Requests are cancelled when the module stops and time out after 10s. Errors are `HomeAssistantError`s with
messages written for the user (bad token, unknown entity, can't connect), so they can go straight on screen.
Changing the connection doesn't restart modules, because the client reads the saved settings on every request.

A module can also define `validateSettings(settings, { signal, cacheDir, log })`, for problems the settings
schema can't express (say, a place name that doesn't exist). It runs when settings are saved or the module is
enabled. Return a message to reject the save (the user sees it straight away), or `null` to accept. Throwing,
or taking more than 15s, means "couldn't check": it's logged and the save goes ahead, so being offline never
blocks saving.

A module can serve files to its front-end, such as images, with `ctx.assets.put(name, data, contentType)`,
which returns the URL to use (`/modules/<id>/assets/<name>?v=<hash>`). The URL changes with the content, so
browsers cache it hard. `ctx.assets.delete(name)` removes one, and they're all removed when the module stops.

If a module's ID changes, add the old and new IDs to `RENAMED_MODULES` in `src/server/config.ts`, so its saved
settings and cache directory move with it.

`ctx.cacheDir` is a directory (`data/cache/<id>/`) where a module can keep files across restarts, e.g. the result
of an expensive download. It may not exist yet, so create it before writing.

Everything registered through `ctx` (intervals, alert subscriptions, the abort `signal`) is cleaned up when
the module stops. A module stops when it's disabled, and it restarts with new settings when they change. If
`start` throws, the error is shown in the module's cell.

### Background modules

A module that has no UI and only runs on the server (for example, one that watches a feed and raises alerts)
uses `defineBackgroundModule` and is registered in `registry.server.ts` only:

```ts
import { defineBackgroundModule } from '../../server/module-api.js';

export default defineBackgroundModule<{ region: string }>({
  id: 'example-alerts',
  name: 'Example alerts',
  description: 'Raises an alert when something happens.',
  settings: [{ id: 'region', name: 'Region', type: 'string', default: '' }],
  start(ctx) {
    ctx.interval(async () => {
      // ...
      ctx.alerts.raise({ id: 'thing', icon: '⚠️', name: 'Something happened', body: '' });
    }, 5 * 60_000, true);
  },
});
```

It has no size, never appears in the layout, and its `ctx` has no `publish` or `setImportance`. Instead it has
`ctx.setError(message | null)`, which shows a problem (say, a failing fetch) on its card on the Modules tab.
Everything else (settings, intervals, alerts, Home Assistant, cleanup, `cacheDir`) works the same. If `start` throws, that
error is shown on the card too.

**`client.ts`** runs in the dashboard:

```ts
import { defineClientModule, h, moduleHeader } from '../../client/dashboard/module-api.js';

export default defineClientModule<MyData>({
  id: 'example',
  mount(el) {
    return {
      update(data) {
        el.replaceChildren(moduleHeader('Example'), h('div', 'module-body text-lg', data.text));
      },
      destroy() {},
    };
  },
});
```

Modules don't import each other. A module that throws while rendering only breaks its own cell.

Because users can resize modules, the client half should adapt to its cell. Every module cell is a CSS size
container, so container queries work. Use `em` thresholds: they resolve against the module's font size, which
scales with the screen, so they behave the same on a 7" touchscreen and a 1080p TV:

```css
@container (max-height: 8em) {
  .module--example .details { display: none; }
}
```

The cell also has `data-w` and `data-h` attributes (in grid cells) for exact matching.

### Why a static registry rather than scanning a directory

This answers the todo in PLAN.md. Importing modules explicitly means the TypeScript compiler checks every
module and Vite bundles their client halves like any other code. Loading modules at runtime would need a
separate client build per module, or loading untyped scripts on the fly. Adding a module costs two import
lines. Each module is self-describing (ID, size, settings schema), so switching to directory scanning later
would only change how the two registry arrays are built.

## Themes

A theme is a CSS file in `public/themes/`. The dashboard always loads `/theme.css`, which the server maps to
the selected theme. The theme loads last, so it can override anything. It should define the `--dashie-*` CSS
variables and style the standard classes listed at the top of `public/themes/default.css` (`.module`,
`.module-header`, `.text-xl`, `.muted`, `.list-item`, `.highlight`, `.meter` and so on). Built-in modules use
only those classes and variables. To add a theme, drop in a new `.css` file and it appears in Settings.

## Built-in modules

| Module      | Size | Notes                                                                                                                  |
| ----------- | ---- | ---------------------------------------------------------------------------------------------------------------------- |
| **Clock**   | 4×2  | Ticks in the browser. 12/24h, seconds, date, timezone. Hides the date when one row tall.                               |
| **Weather** | 4×3  | Open-Meteo, no API key. Set latitude and longitude in Settings. Drops the forecast, then details, when smaller. Shows wind gusts, UV (in daylight) and rain rate (while raining). Optionally takes temperature, humidity, wind, gusts, feels-like, rain rate and UV from your own weather station's Home Assistant sensors (📡 in the header). Each field falls back to Open-Meteo if its sensor is unset or unavailable. Units are converted from the sensor's `unit_of_measurement`. |
| **Alerts**  | 4×5  | Lists active alerts. Hidden when empty unless pinned (configurable).                                                   |
| **BOM**     | 4×4  | Bureau of Meteorology radar loop from the nearest public radar (or a chosen one) at 64–512 km, with your location marked. Uses the rain/storm importance when the latest frame shows rain within a set distance, or a thunderstorm, cyclone or severe weather warning is in force, and the clear-weather importance otherwise. Also raises a persistent alert for each BOM warning covering your location (a BOM forecast town, or latitude/longitude) until it's cancelled, final or expired. Everything comes from BOM's official anonymous FTP feed. On first run it downloads BOM's warning-area boundaries (~90 MB, about a minute and a half) to find which districts, catchments and so on contain your location. They're kept in `data/cache/bom/` and re-downloaded after 30 days, so changing location later takes a few seconds. Flood warnings apply to a whole river catchment, so they can cover a wide area. Warnings show in the Alerts module. |
| **Lightning map** | 4×4 | Live strikes from [Blitzortung.org](https://www.blitzortung.org/)'s community detector network (the data behind lightningmaps.org) on an OpenStreetMap map around a latitude/longitude (Adelaide by default). Strikes show for a set time, coloured by age. The map keeps the set radius visible and fills wider or taller cells with more map. Raises an alert when a strike lands within the alert distance, then waits a cooldown (kept across restarts) before alerting again. Uses the nearby importance while there are strikes within a separate "nearby" distance, and the other importance otherwise. Strikes come from Blitzortung's public websocket, so there's no history from before the module started. Map tiles are cached in `data/cache/lightning/` for 30 days. |
