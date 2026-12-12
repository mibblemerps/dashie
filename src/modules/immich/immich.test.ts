import { describe, expect, it } from 'vitest';
import { type ImmichAsset, type ImmichMemory, normaliseBaseUrl } from './api.js';
import { localDate, pickPhotos } from './server.js';

function asset(id: string, localDateTime: string, extra: Partial<ImmichAsset> = {}): ImmichAsset {
  return { id, type: 'IMAGE', ownerId: 'u1', localDateTime, checksum: `sum-${id}`, ...extra };
}

function memory(year: number, assets: ImmichAsset[]): ImmichMemory {
  return { id: `m${year}`, type: 'on_this_day', data: { year }, assets };
}

describe('pickPhotos', () => {
  it('merges accounts, skips videos and duplicates, and sorts by year then time', () => {
    const mine = [
      memory(2022, [asset('a', '2022-12-12T15:00:00.000Z'), asset('v', '2022-12-12T09:00:00.000Z', { type: 'VIDEO' })]),
      memory(2020, [asset('b', '2020-12-12T10:00:00.000Z')]),
    ];
    const partner = [
      memory(2022, [
        asset('c', '2022-12-12T08:00:00.000Z'),
        // Same file as "a", uploaded to the partner's library too.
        asset('a2', '2022-12-12T15:00:00.000Z', { checksum: 'sum-a' }),
      ]),
    ];
    const picked = pickPhotos([mine, partner], 10);
    expect(picked.map((p) => [p.assetId, p.account])).toEqual([
      ['b', 0],
      ['c', 1],
      ['a', 0],
    ]);
    expect(picked[0]!.takenAt).toBe('2020-12-12T10:00:00.000');
  });

  it('spreads the limit evenly over the years', () => {
    const busy = Array.from({ length: 10 }, (_, i) => asset(`x${i}`, `2021-12-12T${String(10 + i)}:00:00.000Z`));
    const picked = pickPhotos([[memory(2021, busy), memory(2019, [asset('y', '2019-12-12T12:00:00.000Z')])]], 3);
    expect(picked.map((p) => p.assetId)).toEqual(['y', 'x0', 'x1']);
  });

  it('returns nothing when there are no memories', () => {
    expect(pickPhotos([[], []], 10)).toEqual([]);
  });
});

describe('helpers', () => {
  it('works out the date in a timezone', () => {
    const now = new Date('2026-12-11T14:00:00Z');
    expect(localDate(now, 'UTC')).toBe('2026-12-11');
    expect(localDate(now, 'Australia/Adelaide')).toBe('2026-12-12');
  });

  it('accepts the server URL with or without /api', () => {
    expect(normaliseBaseUrl(' http://immich.local:2283/api/ ')).toBe('http://immich.local:2283');
    expect(normaliseBaseUrl('https://photos.example.com')).toBe('https://photos.example.com');
  });
});
