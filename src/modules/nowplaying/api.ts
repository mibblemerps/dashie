// Client for the Music Stats server's now-playing endpoint.
import type { NowPlayingTrack } from './types.js';

const REQUEST_TIMEOUT_MS = 10_000;

export class NowPlayingError extends Error {}

/** Strips whitespace, trailing slashes and a trailing `/api`, so either form of the URL works. */
export function normaliseBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '').replace(/\/api$/, '');
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/** Maps the server's response to tracks, skipping malformed items. Playing tracks come first. */
export function parseItems(body: unknown): NowPlayingTrack[] {
  const items = (body as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) throw new NowPlayingError('Unexpected response from the Music Stats server.');
  const tracks: NowPlayingTrack[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Record<string, unknown>;
    const title = str(raw.title);
    if (!title) continue;
    const artworkUrl = str(raw.artwork_url);
    tracks.push({
      device: str(raw.device_name),
      title,
      artist: str(raw.artist),
      album: str(raw.album),
      artworkUrl: /^https?:\/\//i.test(artworkUrl) ? artworkUrl : '',
      durationMs: num(raw.duration_ms),
      positionMs: num(raw.position_ms),
      playing: raw.playing === true,
      updatedAt: num(raw.updated_at),
    });
  }
  // Stable sort, so the server's order is kept within each group.
  return tracks.sort((a, b) => Number(b.playing) - Number(a.playing));
}

/** The track's position at `now`, advancing while it's playing and never past the end. */
export function currentPosition(track: NowPlayingTrack, now: number): number {
  let position = track.positionMs;
  if (track.playing && track.updatedAt > 0) position += Math.max(0, now - track.updatedAt);
  return track.durationMs > 0 ? Math.min(position, track.durationMs) : position;
}

export async function fetchNowPlaying(baseUrl: string, token: string, signal: AbortSignal): Promise<NowPlayingTrack[]> {
  let res: Response;
  try {
    res = await fetch(`${normaliseBaseUrl(baseUrl)}/api/now-playing`, {
      headers: { authorization: `Bearer ${token.trim()}`, accept: 'application/json' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });
  } catch (err) {
    if (signal.aborted) throw err;
    const reason = err instanceof Error ? (err.cause instanceof Error ? err.cause.message : err.message) : String(err);
    throw new NowPlayingError(`Couldn't reach the Music Stats server: ${reason}`);
  }
  if (res.status === 401 || res.status === 403) throw new NowPlayingError('The Music Stats server rejected the token.');
  if (!res.ok) throw new NowPlayingError(`The Music Stats server returned HTTP ${res.status}.`);
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new NowPlayingError('Unexpected response from the Music Stats server.');
  }
  return parseItems(body);
}
