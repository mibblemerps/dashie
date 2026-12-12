import { defineModule, importanceSetting } from '../../server/module-api.js';
import {
  fetchMemories,
  fetchPreview,
  type ImmichAccount,
  ImmichError,
  type ImmichMemory,
  normaliseBaseUrl,
} from './api.js';
import type { ImmichData, ImmichPhoto } from './types.js';

interface ImmichSettings {
  serverUrl: string;
  apiKey: string;
  partnerApiKey: string;
  timezone: string;
  maxPhotos: number;
  slideSeconds: number;
  fit: string;
  showCaption: boolean;
  importance: number;
}

/** Memories are re-checked this often, which also picks up the new day's memories soon after midnight. */
const REFRESH_MS = 15 * 60_000;

/** A photo picked for the slideshow, before its preview is downloaded. */
export interface PickedPhoto {
  assetId: string;
  /** Index of the account that can see it. */
  account: number;
  year: number;
  takenAt: string;
}

/**
 * Merges each account's memories into one slideshow: photos only (no videos), without
 * duplicates (the same file uploaded to both libraries), at most `max` spread evenly over
 * the years, then in order of when they were taken.
 */
export function pickPhotos(memoriesByAccount: ImmichMemory[][], max: number): PickedPhoto[] {
  const seen = new Set<string>();
  const byYear = new Map<number, PickedPhoto[]>();
  memoriesByAccount.forEach((memories, account) => {
    for (const memory of memories) {
      for (const asset of memory.assets ?? []) {
        if (asset.type !== 'IMAGE' || asset.isTrashed) continue;
        const key = asset.checksum ?? asset.id;
        if (seen.has(key) || seen.has(asset.id)) continue;
        seen.add(key);
        seen.add(asset.id);
        const year = memory.data?.year ?? Number(asset.localDateTime.slice(0, 4));
        const photo: PickedPhoto = { assetId: asset.id, account, year, takenAt: asset.localDateTime.replace(/Z$/, '') };
        const list = byYear.get(year) ?? [];
        list.push(photo);
        byYear.set(year, list);
      }
    }
  });

  // Round-robin over the years so one busy year doesn't crowd out the rest.
  const years = [...byYear.values()].map((list) => list.sort((a, b) => a.takenAt.localeCompare(b.takenAt)));
  const picked: PickedPhoto[] = [];
  for (let i = 0; picked.length < max && years.some((list) => i < list.length); i++) {
    for (const list of years) {
      if (i < list.length && picked.length < max) picked.push(list[i]!);
    }
  }
  return picked.sort((a, b) => a.year - b.year || a.takenAt.localeCompare(b.takenAt));
}

/** Today's date as YYYY-MM-DD in `timeZone` (or the server's zone). */
export function localDate(now: Date, timeZone: string | undefined): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

function accountsFrom(settings: ImmichSettings): ImmichAccount[] {
  const baseUrl = normaliseBaseUrl(settings.serverUrl);
  return [settings.apiKey, settings.partnerApiKey]
    .map((key) => key.trim())
    .filter((key) => key !== '')
    .map((apiKey) => ({ baseUrl, apiKey }));
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export default defineModule<ImmichSettings>({
  id: 'immich',
  name: 'Immich memories',
  description:
    "A slideshow of today's \"On this day\" memories from Immich: photos taken on this date in previous years. Immich only makes memories from each person's own library (partner sharing doesn't add to them), so to include a partner's photos, add an API key from their account too. Hidden on days with no memories.",
  size: { w: 4, h: 4 },
  defaultImportance: 0,
  settings: [
    {
      id: 'serverUrl',
      category: 'Immich',
      name: 'Server URL',
      type: 'string',
      default: '',
      placeholder: 'e.g. http://immich.local:2283',
    },
    {
      id: 'apiKey',
      category: 'Immich',
      name: 'API key',
      type: 'string',
      default: '',
      secret: true,
      hint: 'Account Settings → API Keys in Immich. It needs the memory.read and asset.view permissions.',
    },
    {
      id: 'partnerApiKey',
      category: 'Immich',
      name: "Partner's API key (optional)",
      type: 'string',
      default: '',
      secret: true,
      hint: "An API key from your partner's account, to include their memories too. Photos in both libraries are only shown once.",
    },
    {
      id: 'timezone',
      category: 'Immich',
      name: 'Timezone',
      type: 'string',
      default: '',
      placeholder: 'e.g. Australia/Adelaide',
      hint: "IANA timezone name, used to work out today's date. Leave blank to use the server's timezone (UTC in Docker unless TZ is set).",
    },
    { id: 'maxPhotos', category: 'Slideshow', name: 'Most photos to show', type: 'number', default: 40, min: 1, max: 200, hint: 'Spread evenly over the years when there are more.' },
    { id: 'slideSeconds', category: 'Slideshow', name: 'Seconds per photo', type: 'number', default: 10, min: 3, max: 600 },
    {
      id: 'fit',
      category: 'Slideshow',
      name: 'Fit',
      type: 'enum',
      default: 'contain',
      options: [
        { value: 'contain', label: 'Whole photo, on a blurred backdrop' },
        { value: 'cover', label: 'Fill the cell (crops)' },
      ],
    },
    { id: 'showCaption', category: 'Slideshow', name: 'Show how many years ago', type: 'bool', default: true },
    importanceSetting('importance', 'Importance', 0.5, 'Used on days with memories; the module is always hidden on days without any (unless pinned).'),
  ],

  async validateSettings(settings, { signal }) {
    const accounts = accountsFrom(settings);
    if (accounts.length === 0) return null; // not set up yet
    if (!/^https?:\/\//i.test(settings.serverUrl.trim())) return 'The server URL must start with http:// or https://.';
    const timezone = settings.timezone.trim();
    if (timezone) {
      try {
        new Intl.DateTimeFormat(undefined, { timeZone: timezone });
      } catch {
        return `Unknown timezone "${timezone}".`;
      }
    }
    const today = localDate(new Date(), timezone || undefined);
    for (const [i, account] of accounts.entries()) {
      try {
        await fetchMemories(account, today, signal);
      } catch (err) {
        if (err instanceof ImmichError) return accounts.length > 1 ? `${i === 0 ? 'Your' : "Partner's"} API key: ${err.message}` : err.message;
        throw err;
      }
    }
    return null;
  },

  start(ctx) {
    const { settings } = ctx;
    const accounts = accountsFrom(settings);
    const timezone = settings.timezone.trim() || undefined;
    if (timezone) new Intl.DateTimeFormat(undefined, { timeZone: timezone }); // throws for unknown zones

    let importance: number | null = null;
    const setImportance = (hasPhotos: boolean) => {
      const next = hasPhotos ? settings.importance : 0;
      if (next === importance) return;
      importance = next;
      ctx.setImportance(next);
    };
    setImportance(false);

    if (!settings.serverUrl.trim() || accounts.length === 0) {
      ctx.publish({ status: 'unconfigured' } satisfies ImmichData);
      return;
    }

    /** Preview URLs by asset ID, kept while the asset is in the slideshow. */
    const previews = new Map<string, string>();
    let shownDate: string | null = null;
    let shown: ImmichPhoto[] = [];
    ctx.publish({ status: 'loading' } satisfies ImmichData);

    const refresh = async () => {
      const date = localDate(new Date(), timezone);
      const results = await Promise.allSettled(accounts.map((account) => fetchMemories(account, date, ctx.signal)));
      if (ctx.signal.aborted) return;

      const failures = results.flatMap((r, i) => (r.status === 'rejected' ? [{ i, reason: message(r.reason) }] : []));
      for (const f of failures) ctx.log.warn(`account ${f.i + 1}:`, f.reason);
      if (failures.length === accounts.length) {
        // Keep showing today's photos through a blip; otherwise show the problem.
        if (shownDate === date && shown.length > 0) return;
        shownDate = null;
        shown = [];
        setImportance(false);
        ctx.publish({ status: 'error', message: failures[0]!.reason } satisfies ImmichData);
        return;
      }

      const memories = results.map((r) => (r.status === 'fulfilled' ? r.value : []));
      const picked = pickPhotos(memories, settings.maxPhotos);

      const photos: ImmichPhoto[] = [];
      let previewError: string | null = null;
      for (const photo of picked) {
        let url = previews.get(photo.assetId);
        if (!url) {
          try {
            const { data, contentType } = await fetchPreview(accounts[photo.account]!, photo.assetId, ctx.signal);
            url = ctx.assets.put(`${photo.assetId}.jpg`, data, contentType);
            previews.set(photo.assetId, url);
          } catch (err) {
            if (ctx.signal.aborted) return;
            previewError = message(err);
            continue;
          }
        }
        photos.push({ url, year: photo.year, takenAt: photo.takenAt });
      }
      if (previewError) ctx.log.warn('some previews failed:', previewError);

      // Drop previews that are no longer in the slideshow.
      const keep = new Set(picked.map((p) => p.assetId));
      for (const id of previews.keys()) {
        if (keep.has(id)) continue;
        ctx.assets.delete(`${id}.jpg`);
        previews.delete(id);
      }

      shownDate = date;
      shown = photos;
      setImportance(photos.length > 0);
      const warning =
        failures.length > 0
          ? `${failures[0]!.i === 0 ? 'Your' : "Partner's"} account: ${failures[0]!.reason}`
          : previewError
            ? `Some photos couldn't be loaded: ${previewError}`
            : undefined;
      ctx.publish({
        status: 'ok',
        date,
        photos,
        slideSeconds: settings.slideSeconds,
        fit: settings.fit === 'cover' ? 'cover' : 'contain',
        showCaption: settings.showCaption,
        ...(warning ? { warning } : {}),
      } satisfies ImmichData);
    };

    let running = false;
    ctx.interval(async () => {
      if (running) return;
      running = true;
      try {
        await refresh();
      } catch (err) {
        if (!ctx.signal.aborted) ctx.log.error('refresh failed:', message(err));
      } finally {
        running = false;
      }
    }, REFRESH_MS, true);
  },
});
