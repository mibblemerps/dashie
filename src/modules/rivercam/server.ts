import { defineModule, importanceSetting } from '../../server/module-api.js';
import {
  BASE_URL,
  isFlooding,
  parseEvents,
  parseLevels,
  parseStatus,
  type RawLevels,
  type RawStatus,
  type Status,
} from './feed.js';
import type { RivercamData } from './types.js';

interface RivercamSettings {
  floodLevel: number;
  refreshSeconds: number;
  importanceFlood: number;
  importanceNormal: number;
}

type Fetch = typeof fetch;

interface Snapshot {
  status: Status;
  readings: [number, number][];
  peakM: number | null;
  eventCount: number;
}

export function createRivercamModule(fetchImpl: Fetch = (...args) => fetch(...args)) {
  return defineModule<RivercamSettings>({
    id: 'rivercam',
    name: 'Katherine River Cam',
    description:
      'Live camera and river height of the Katherine River at the Katherine Bridge, from rivercam.justlexx.com. Hidden until the river is flooding.',
    size: { w: 4, h: 4 },
    defaultImportance: 0,
    settings: [
      {
        id: 'floodLevel',
        name: 'Counts as flooding above (m)',
        type: 'number',
        default: 1.5,
        min: 0.1,
        max: 30,
        step: 0.1,
        hint: 'River height on the bridge gauge.',
      },
      {
        id: 'refreshSeconds',
        name: 'Check every (seconds)',
        type: 'number',
        default: 60,
        min: 30,
        max: 900,
        hint: 'The camera takes a new frame about once a minute.',
      },
      { ...importanceSetting('importanceFlood', 'Importance while flooding', 0.8), category: 'Importance' },
      {
        ...importanceSetting(
          'importanceNormal',
          'Importance when not flooding',
          0,
          '0 hides the module when the river is below the flood level (unless pinned).',
        ),
        category: 'Importance',
      },
    ],

    start(ctx) {
      const { settings } = ctx;

      let importance: number | null = null;
      const setImportance = (next: number) => {
        if (next === importance) return;
        importance = next;
        ctx.setImportance(next);
      };

      const getJson = async (path: string): Promise<unknown> => {
        const res = await fetchImpl(`${BASE_URL}${path}`, {
          signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(20_000)]),
          headers: { 'User-Agent': 'Dashie dashboard', Accept: 'application/json' },
        });
        if (!res.ok) throw new Error(`River Cam returned HTTP ${res.status}`);
        return res.json();
      };

      let last: Snapshot | null = null;
      ctx.publish({ status: 'loading' } satisfies RivercamData);

      const show = (snap: Snapshot, error?: string) => {
        const flooding = isFlooding(snap.status.levelM, settings.floodLevel);
        ctx.publish({
          status: 'ok',
          ...snap.status,
          flooding,
          floodLevelM: settings.floodLevel,
          peakM: snap.peakM,
          eventCount: snap.eventCount,
          readings: snap.readings,
          ...(error ? { error } : {}),
        } satisfies RivercamData);
        setImportance(flooding ? settings.importanceFlood : settings.importanceNormal);
      };

      const refresh = async () => {
        try {
          const [status, levels, events] = await Promise.all([
            getJson('/api/status'),
            getJson('/api/levels?hours=24'),
            // Events are nice to have; don't lose the rest if they fail.
            getJson('/api/events').catch(() => null),
          ]);
          const parsedEvents = events === null && last ? { peakM: last.peakM, eventCount: last.eventCount } : parseEvents(events);
          last = {
            status: parseStatus(status as RawStatus),
            readings: parseLevels(levels as RawLevels),
            ...parsedEvents,
          };
          show(last);
        } catch (err) {
          if (ctx.signal.aborted) return;
          const message = err instanceof Error ? err.message : String(err);
          ctx.log.warn('refresh failed:', message);
          if (last) show(last, message);
          else ctx.publish({ status: 'error', message: `Couldn’t reach River Cam: ${message}` } satisfies RivercamData);
        }
      };

      ctx.interval(refresh, settings.refreshSeconds * 1000, true);
    },
  });
}

export default createRivercamModule();
