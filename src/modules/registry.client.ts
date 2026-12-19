// Front-end halves of all modules. Keep in sync with registry.server.ts.
import type { ClientModule } from '../client/dashboard/module-api.js';
import alerts from './alerts/client.js';
import bom from './bom/client.js';
import clock from './clock/client.js';
import immich from './immich/client.js';
import internet from './internet/client.js';
import lightning from './lightning/client.js';
import nowplaying from './nowplaying/client.js';
import outages from './outages/client.js';
import pager from './pager/client.js';
import power from './power/client.js';
import rivercam from './rivercam/client.js';
import rooms from './rooms/client.js';
import water from './water/client.js';
import weather from './weather/client.js';

export const clientModules: ClientModule<any>[] = [clock, weather, alerts, bom, pager, outages, rivercam, power, rooms, water, lightning, immich, nowplaying, internet];
