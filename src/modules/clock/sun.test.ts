import { describe, expect, it } from 'vitest';
import { crossings, dayCurve, localDayStart, sunElevation } from './sun.js';

const ADELAIDE = { lat: -34.9285, lon: 138.6007 };

describe('sunElevation', () => {
  it('matches the summer solstice noon height in Adelaide', () => {
    // Solar noon in Adelaide on 21 Dec 2026 is about 13:15 ACDT (02:45 UTC).
    const elevation = sunElevation(Date.UTC(2026, 11, 21, 2, 45), ADELAIDE.lat, ADELAIDE.lon);
    expect(elevation).toBeCloseTo(90 - 34.9285 + 23.44, 0);
  });

  it('is below the horizon at local midnight', () => {
    expect(sunElevation(Date.UTC(2026, 11, 21, 14, 45), ADELAIDE.lat, ADELAIDE.lon)).toBeLessThan(-30);
  });
});

describe('crossings', () => {
  it('finds sunrise and sunset in London on the summer solstice', () => {
    const dayStart = localDayStart(Date.UTC(2026, 5, 21, 12), 'Europe/London');
    const { rise, set } = crossings(dayCurve(dayStart, 51.5074, -0.1278));
    // Published times: sunrise 04:43, sunset 21:21 BST.
    const minutes = (t: number | null) => (t! - dayStart) / 60_000;
    expect(Math.abs(minutes(rise) - (4 * 60 + 43))).toBeLessThan(3);
    expect(Math.abs(minutes(set) - (21 * 60 + 21))).toBeLessThan(3);
  });

  it('finds none in polar night', () => {
    const dayStart = localDayStart(Date.UTC(2026, 11, 12, 12), 'UTC');
    expect(crossings(dayCurve(dayStart, 78.2, 15.6))).toEqual({ rise: null, set: null });
  });
});

describe('localDayStart', () => {
  it('returns local midnight in the given zone', () => {
    // 02:00 UTC on 12 Dec is 12:30 ACDT, so local midnight is 13:30 UTC on 11 Dec.
    expect(localDayStart(Date.UTC(2026, 11, 12, 2, 0, 5, 250), 'Australia/Adelaide')).toBe(
      Date.UTC(2026, 11, 11, 13, 30),
    );
  });
});
