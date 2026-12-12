import { defineModule, importanceSetting } from '../../server/module-api.js';
import { fetchNowPlaying, NowPlayingError } from './api.js';
import type { NowPlayingData, NowPlayingTrack } from './types.js';

interface NowPlayingSettings {
  serverUrl: string;
  token: string;
  pollSeconds: number;
  importance: number;
  pausedImportance: number;
}

/** Consecutive failed polls before the last known track is replaced by the error. */
const FAILURES_BEFORE_ERROR = 3;

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export default defineModule<NowPlayingSettings>({
  id: 'nowplaying',
  name: 'Now playing',
  description: "What's playing right now, from a Music Stats server.",
  size: { w: 4, h: 2 },
  defaultImportance: 0,
  settings: [
    {
      id: 'serverUrl',
      category: 'Music Stats',
      name: 'Server URL',
      type: 'string',
      default: '',
      placeholder: 'e.g. http://10.1.32.133:7777',
    },
    {
      id: 'token',
      category: 'Music Stats',
      name: 'Token',
      type: 'string',
      default: '',
      secret: true,
      hint: "The server token, the same one you sign in to Music Stats with.",
    },
    { id: 'pollSeconds', category: 'Music Stats', name: 'Check every (seconds)', type: 'number', default: 5, min: 2, max: 60 },
    importanceSetting('importance', 'Importance while playing', 0.5),
    importanceSetting(
      'pausedImportance',
      'Importance while paused',
      0.2,
      'Used when something is paused but nothing is playing. The module is hidden when nothing is playing or paused (unless pinned).',
    ),
  ],

  async validateSettings(settings, { signal }) {
    if (!settings.serverUrl.trim() || !settings.token.trim()) return null; // not set up yet
    if (!/^https?:\/\//i.test(settings.serverUrl.trim())) return 'The server URL must start with http:// or https://.';
    try {
      await fetchNowPlaying(settings.serverUrl, settings.token, signal);
    } catch (err) {
      if (err instanceof NowPlayingError) return err.message;
      throw err;
    }
    return null;
  },

  start(ctx) {
    const { settings } = ctx;

    let importance: number | null = null;
    const updateImportance = (tracks: NowPlayingTrack[]) => {
      const next = tracks.some((t) => t.playing) ? settings.importance : tracks.length > 0 ? settings.pausedImportance : 0;
      if (next === importance) return;
      importance = next;
      ctx.setImportance(next);
    };
    updateImportance([]);

    if (!settings.serverUrl.trim() || !settings.token.trim()) {
      ctx.publish({ status: 'unconfigured' } satisfies NowPlayingData);
      return;
    }

    let lastPublished = '';
    const publish = (data: NowPlayingData) => {
      const json = JSON.stringify(data);
      if (json === lastPublished) return;
      lastPublished = json;
      ctx.publish(data);
    };
    publish({ status: 'loading' });

    let hasData = false;
    let failures = 0;
    let running = false;
    ctx.interval(
      async () => {
        if (running) return;
        running = true;
        try {
          const tracks = await fetchNowPlaying(settings.serverUrl, settings.token, ctx.signal);
          if (ctx.signal.aborted) return;
          failures = 0;
          hasData = true;
          updateImportance(tracks);
          publish({ status: 'ok', tracks });
        } catch (err) {
          if (ctx.signal.aborted) return;
          failures++;
          // Log the first failure of a run, then stay quiet until it recovers.
          if (failures === 1) ctx.log.warn('poll failed:', message(err));
          // Keep showing the last track through a blip.
          if (hasData && failures < FAILURES_BEFORE_ERROR) return;
          hasData = false;
          updateImportance([]);
          publish({ status: 'error', message: message(err) });
        } finally {
          running = false;
        }
      },
      settings.pollSeconds * 1000,
      true,
    );
  },
});
