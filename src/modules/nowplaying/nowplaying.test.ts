import { describe, expect, it } from 'vitest';
import { currentPosition, normaliseBaseUrl, NowPlayingError, parseItems } from './api.js';
import type { NowPlayingTrack } from './types.js';

function track(extra: Partial<NowPlayingTrack> = {}): NowPlayingTrack {
  return {
    device: 'PC',
    title: 'Song',
    artist: 'Artist',
    album: '',
    artworkUrl: '',
    durationMs: 200_000,
    positionMs: 50_000,
    playing: true,
    updatedAt: 1_000_000,
    ...extra,
  };
}

describe('normaliseBaseUrl', () => {
  it('strips whitespace, trailing slashes and /api', () => {
    expect(normaliseBaseUrl(' http://host:7777/ ')).toBe('http://host:7777');
    expect(normaliseBaseUrl('http://host:7777/api/')).toBe('http://host:7777');
  });
});

describe('parseItems', () => {
  it('maps items, skips ones without a title, and puts playing first', () => {
    const tracks = parseItems({
      items: [
        { device_name: 'Phone', title: 'Paused song', artist: 'A', playing: false, duration_ms: 1000, position_ms: 10, updated_at: 5 },
        { device_name: 'PC', title: '' },
        null,
        {
          device_name: 'PC',
          title: ' Playing song ',
          artist: 'B',
          album: 'X',
          artwork_url: 'https://img/1.jpg',
          duration_ms: 273021,
          position_ms: 143931,
          playing: true,
          updated_at: 1797082210218,
        },
      ],
    });
    expect(tracks).toEqual([
      {
        device: 'PC',
        title: 'Playing song',
        artist: 'B',
        album: 'X',
        artworkUrl: 'https://img/1.jpg',
        durationMs: 273021,
        positionMs: 143931,
        playing: true,
        updatedAt: 1797082210218,
      },
      { device: 'Phone', title: 'Paused song', artist: 'A', album: '', artworkUrl: '', durationMs: 1000, positionMs: 10, playing: false, updatedAt: 5 },
    ]);
  });

  it('drops non-http artwork and bad numbers', () => {
    const [t] = parseItems({ items: [{ title: 'S', artwork_url: 'javascript:alert(1)', duration_ms: 'x', position_ms: -5, playing: 'yes' }] });
    expect(t).toMatchObject({ artworkUrl: '', durationMs: 0, positionMs: 0, playing: false });
  });

  it('rejects a response without items', () => {
    expect(() => parseItems({ error: 'nope' })).toThrow(NowPlayingError);
    expect(() => parseItems(null)).toThrow(NowPlayingError);
  });
});

describe('currentPosition', () => {
  it('advances while playing and stops at the end', () => {
    expect(currentPosition(track(), 1_010_000)).toBe(60_000);
    expect(currentPosition(track(), 9_000_000)).toBe(200_000);
  });

  it('holds still while paused or when the clock is behind', () => {
    expect(currentPosition(track({ playing: false }), 1_010_000)).toBe(50_000);
    expect(currentPosition(track(), 900_000)).toBe(50_000);
  });
});
