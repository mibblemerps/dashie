// Minimal Immich API client: today's "on this day" memories and preview images.

const REQUEST_TIMEOUT_MS = 30_000;

/** The parts of Immich's memory response this module uses. */
export interface ImmichMemory {
  id: string;
  type: string;
  data: { year?: number };
  assets: ImmichAsset[];
}

export interface ImmichAsset {
  id: string;
  type: string;
  ownerId: string;
  /** Camera local time, e.g. "2021-12-12T14:03:00.000Z" (the Z is not a real offset). */
  localDateTime: string;
  /** Base64 SHA-1 of the original file. */
  checksum?: string;
  isTrashed?: boolean;
  visibility?: string;
}

export class ImmichError extends Error {}

export interface ImmichAccount {
  baseUrl: string;
  apiKey: string;
}

/** Strips trailing slashes and a trailing `/api`, so either form of the URL works. */
export function normaliseBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '').replace(/\/api$/, '');
}

async function request(account: ImmichAccount, path: string, signal: AbortSignal): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`${account.baseUrl}/api${path}`, {
      headers: { 'x-api-key': account.apiKey, accept: '*/*' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });
  } catch (err) {
    if (signal.aborted) throw err;
    const reason = err instanceof Error ? (err.cause instanceof Error ? err.cause.message : err.message) : String(err);
    throw new ImmichError(`Couldn't reach Immich: ${reason}`);
  }
  if (res.ok) return res;
  if (res.status === 401) throw new ImmichError('Immich rejected the API key.');
  if (res.status === 403) throw new ImmichError("The API key doesn't have the memory.read and asset.view permissions.");
  throw new ImmichError(`Immich returned HTTP ${res.status} for ${path.split('?')[0]}.`);
}

/** The account's "on this day" memories shown on `date` (YYYY-MM-DD). */
export async function fetchMemories(account: ImmichAccount, date: string, signal: AbortSignal): Promise<ImmichMemory[]> {
  const query = new URLSearchParams({ for: date, type: 'on_this_day', isTrashed: 'false' });
  const res = await request(account, `/memories?${query}`, signal);
  const body: unknown = await res.json();
  if (!Array.isArray(body)) throw new ImmichError('Unexpected response from Immich.');
  return body as ImmichMemory[];
}

/** The preview-size JPEG (about 1440px) of an asset. */
export async function fetchPreview(account: ImmichAccount, assetId: string, signal: AbortSignal): Promise<{ data: Buffer; contentType: string }> {
  const res = await request(account, `/assets/${encodeURIComponent(assetId)}/thumbnail?size=preview`, signal);
  const contentType = res.headers.get('content-type') ?? 'image/jpeg';
  return { data: Buffer.from(await res.arrayBuffer()), contentType };
}
