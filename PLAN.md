# Dashie - Home Dashboard

- NodeJS/TypeScript application
- Serves up a web UI dashboard.
- Expected deployment will be on a Raspberry Pi running the web UI in a full-screen "kiosk" browser.
- The settings page will use Vue but the actual dashboard shouldn't use a JS framework.
- The dashboard will update via a persistent websocket connection. The dashboard should self-recover from disconnects.

## Modular Architecture

Modules will be at the core of the dashboard. A module might be something like "Time", "Weather", "Lightning", "Power Usage".

These modules will be laid out in a grid layout on the dashboard. Modules expose a size (width x height).

> **Todo:** Investigate whether we can dynamically load modules from a directory at runtime or if they need to be
> manually imported via code. Dynamic would be nice but need to weigh pros/cons.

Each module will expose an "interface" which is what will be displayed on the dashboard. It'll expose settings via an
API for the main settings page to interface with.

Modules are isolated: no code-dependencies on other modules.

Some modules are **pinned**, these will always show in the same spot on the dashboard grid.

Other modules are *dynamic*. They will be added to the remaining space of the dashboard and re-arranged by *importance*.
If there is not enough room on the dashboard, the lowest-importance modules are dropped.

A module exposes an "importance" score, generally represented as a decimal 0-1. For example a lightning strike map might have an importance of `0` normally, but
when a storm rolls in it might change to `0.75`. A module showing "passive" information (like power usage) might be `0.1`.

An importance of `0` means it should be hidden.

These importance scores would ideally be configurable via a module's exposed settings. Eg. lightning module might have a
"strike detected nearby importance".

Regarding layout stability: importance scores should only change when meaningful importance has changed, and should always
trigger a re-layout.

Modules will handle fetching/processing data on the backend. This will then be sent as JSON over WebSocket to the module
on the front-end which will then display the data.

## Settings Page

The app will expose a settings page (`/settings`).

- Enable/disable available modules.
- Add/remove pinned modules from the dashboard.
- Change module settings.
- Rearrange pinned modules on the dashboard.
- Protected with a simple password from settings. If no password is set authentication is skipped. Password should be hashed.
- Change general dashboard settings: theme, grid size, etc.
- Changing certain settings (like theme or maybe grid size) should send a refresh command via websocket to the dashboard, triggering a page reload.

All settings will be stored in a JSON file. This JSON file effectively describes the entire dashboard.

### Module Configuration

Modules will expose their settings through an API (presumably the modules would expose a main TS interface, settings
could be exposed through that).

Exposed settings should provide:

- **ID**
- **Display Name** - displayed on settings page to user
- **Type** - data type (eg. `number`, `string`, `bool`, `enum`)
- **Default** - default value
- **Hint** - subtext displayed on the settings page to explain the setting.
- **Enum** - if `enum`: list of valid options
- **Secret** - field is masked (password field)
- **Min** - minimum value (for numbers)
- **Max** - maximum value (for numbers)

## Themes

Modules should use a standard set of CSS classes so that whole dashboard can be re-themed. CSS vars should be utilized
to make theming easier.

The settings page will allow the user to switch to a different theme, which simply changes the CSS of the dashboard.

To start off with there will be one theme.

## Dashboard Layout

It should be a grid. Let's default to 16 wide, 9 tall but this will be configurable via the settings page.

If trying to resize the grid in a way that would cut off pinned modules the resize should be blocked.

Other than the grid the dashboard shouldn't have any other UI elements. Modules do all the heavy lifting.

## Alerts System

There will be an alerts system that any module can call into to trigger an "alert".

A module can also read alerts from this system. There will be an alerts module that pulls all active alerts and displays them.

Alerts will have the following data:

- ID
- Icon
- Name
- Image (optional)
- Body text
- Date/time
- Persistent

A persistent alert will always remain at the top of the alerts list when displayed by the alerts module. The persistent
status of an alert is automatically cleared by the alerts system every 60 seconds. It's up to the module to "re-mark"
the alert as persistent periodically (eg. every 30s) to keep it persistent. Persistent notifications should be displayed highlighted and
instead of showing the date/time it should just show "Now".
