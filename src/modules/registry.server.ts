// Server halves of all modules. To add a module, import it here and in
// registry.client.ts. (A static registry keeps type-checking and bundling simple;
// see README for the trade-off versus scanning a directory at runtime.)
import type { ServerModule } from '../server/module-api.js';
import alerts from './alerts/server.js';
import bom from './bom/server.js';
import clock from './clock/server.js';
import immich from './immich/server.js';
import internet from './internet/server.js';
import lightning from './lightning/server.js';
import nowplaying from './nowplaying/server.js';
import outages from './outages/server.js';
import pager from './pager/server.js';
import power from './power/server.js';
import rivercam from './rivercam/server.js';
import rooms from './rooms/server.js';
import water from './water/server.js';
import weather from './weather/server.js';

export const serverModules: ServerModule<any>[] = [clock, weather, alerts, bom, pager, outages, rivercam, power, rooms, water, lightning, immich, nowplaying, internet];
