import { describe, expect, it } from 'vitest';
import { computeLayout, type LayoutItem } from './layout.js';

const item = (moduleId: string, w: number, h: number, importance: number, pinned: LayoutItem['pinned'] = null) => ({
  moduleId,
  size: { w, h },
  importance,
  pinned,
});

describe('computeLayout', () => {
  it('places pinned modules exactly, regardless of importance', () => {
    const layout = computeLayout({ cols: 4, rows: 4 }, [item('a', 2, 2, 0, { x: 2, y: 2 })]);
    expect(layout.placements).toEqual([{ moduleId: 'a', x: 2, y: 2, w: 2, h: 2, pinned: true }]);
  });

  it('places dynamic modules by importance, first-fit from the top-left', () => {
    const layout = computeLayout({ cols: 4, rows: 2 }, [
      item('low', 2, 2, 0.1),
      item('high', 2, 2, 0.9),
    ]);
    expect(layout.placements.map((p) => [p.moduleId, p.x, p.y])).toEqual([
      ['high', 0, 0],
      ['low', 2, 0],
    ]);
  });

  it('fills around pinned modules', () => {
    const layout = computeLayout({ cols: 4, rows: 2 }, [item('pin', 2, 2, 0, { x: 0, y: 0 }), item('dyn', 2, 1, 0.5)]);
    expect(layout.placements.find((p) => p.moduleId === 'dyn')).toMatchObject({ x: 2, y: 0 });
  });

  it('hides importance 0 dynamic modules', () => {
    const layout = computeLayout({ cols: 4, rows: 4 }, [item('hidden', 1, 1, 0)]);
    expect(layout.placements).toEqual([]);
    expect(layout.dropped).toEqual([]);
  });

  it('drops the lowest-importance modules when there is no room', () => {
    const layout = computeLayout({ cols: 2, rows: 2 }, [item('a', 2, 2, 0.5), item('b', 2, 2, 0.4)]);
    expect(layout.placements.map((p) => p.moduleId)).toEqual(['a']);
    expect(layout.dropped).toEqual(['b']);
  });

  it('lets a smaller lower-importance module use a gap a bigger one cannot', () => {
    const layout = computeLayout({ cols: 3, rows: 2 }, [
      item('big', 2, 2, 0.9),
      item('wide', 2, 2, 0.5),
      item('small', 1, 1, 0.1),
    ]);
    expect(layout.placements.map((p) => p.moduleId)).toEqual(['big', 'small']);
    expect(layout.dropped).toEqual(['wide']);
  });

  it('breaks importance ties by module ID so the order is stable', () => {
    const a = computeLayout({ cols: 2, rows: 1 }, [item('b', 1, 1, 0.5), item('a', 1, 1, 0.5)]);
    expect(a.placements.map((p) => p.moduleId)).toEqual(['a', 'b']);
  });

  it('drops pinned modules that would overlap instead of breaking', () => {
    const layout = computeLayout({ cols: 2, rows: 2 }, [
      item('a', 2, 2, 0, { x: 0, y: 0 }),
      item('b', 1, 1, 0, { x: 1, y: 1 }),
    ]);
    expect(layout.placements.map((p) => p.moduleId)).toEqual(['a']);
    expect(layout.dropped).toEqual(['b']);
  });
});

describe('computeLayout in exact mode', () => {
  const exact = { mode: 'exact' as const };

  it('fits modules that first fit drops because of where it put an earlier one', () => {
    // First fit puts the 3×1 across the middle row, leaving no room for the 1×2.
    const items = [item('a', 1, 1, 0.9), item('b', 3, 1, 0.8), item('c', 1, 2, 0.7)];
    const grid = { cols: 3, rows: 3 };
    expect(computeLayout(grid, items).dropped).toEqual(['c']);
    const layout = computeLayout(grid, items, exact);
    expect(layout.dropped).toEqual([]);
    expect(layout.placements.map((p) => [p.moduleId, p.x, p.y])).toEqual([
      ['a', 0, 0],
      ['b', 0, 2],
      ['c', 1, 0],
    ]);
  });

  it('packs mixed heights into columns that first fit leaves gaps in', () => {
    // Four 4-wide columns of height 9, like the default grid.
    const heights = [3, 3, 3, 3, 3, 3, 4, 5, 4, 5];
    const items = heights.map((h, i) => item(`m${String(i).padStart(2, '0')}`, 4, h, 1 - i / 100));
    const grid = { cols: 16, rows: 9 };
    expect(computeLayout(grid, items).dropped.length).toBeGreaterThan(0);
    expect(computeLayout(grid, items, exact).dropped).toEqual([]);
  });

  it('never drops a more important module to fit less important ones', () => {
    const layout = computeLayout({ cols: 2, rows: 2 }, [item('big', 2, 2, 0.5), item('s1', 1, 1, 0.4), item('s2', 1, 1, 0.3)], exact);
    expect(layout.placements.map((p) => p.moduleId)).toEqual(['big']);
    expect(layout.dropped).toEqual(['s1', 's2']);
  });

  it('respects pinned modules and hides importance 0', () => {
    const layout = computeLayout(
      { cols: 4, rows: 2 },
      [item('pin', 2, 2, 0, { x: 0, y: 0 }), item('dyn', 2, 1, 0.5), item('hidden', 1, 1, 0)],
      exact,
    );
    expect(layout.placements).toEqual([
      { moduleId: 'pin', x: 0, y: 0, w: 2, h: 2, pinned: true },
      { moduleId: 'dyn', x: 2, y: 0, w: 2, h: 1, pinned: false },
    ]);
    expect(layout.dropped).toEqual([]);
  });

  it('keeps modules where they were when the importance order changes', () => {
    const grid = { cols: 4, rows: 2 };
    const before = computeLayout(grid, [item('a', 2, 2, 0.9), item('b', 2, 2, 0.5)], exact);
    expect(before.placements.map((p) => [p.moduleId, p.x])).toEqual([
      ['a', 0],
      ['b', 2],
    ]);
    const swapped = [item('a', 2, 2, 0.5), item('b', 2, 2, 0.9)];
    // First fit would swap them; exact keeps them put.
    expect(computeLayout(grid, swapped).placements.map((p) => [p.moduleId, p.x])).toEqual([
      ['b', 0],
      ['a', 2],
    ]);
    const after = computeLayout(grid, swapped, { ...exact, previous: before });
    expect(after.placements.map((p) => [p.moduleId, p.x])).toEqual([
      ['b', 2],
      ['a', 0],
    ]);
  });

  it('moves as few modules as possible to make room for a new one', () => {
    const grid = { cols: 3, rows: 2 };
    // a at (0,0) and b at (1,0) leave a 1×2 gap on the right but nothing 2 wide.
    const before = computeLayout(grid, [item('a', 1, 2, 0.9), item('b', 1, 1, 0.8)], exact);
    const after = computeLayout(grid, [item('a', 1, 2, 0.9), item('b', 1, 1, 0.8), item('c', 2, 1, 0.7)], {
      ...exact,
      previous: before,
    });
    expect(after.dropped).toEqual([]);
    expect(after.placements.find((p) => p.moduleId === 'a')).toMatchObject({ x: 0, y: 0 });
  });

  it('gives up within budget and drops instead of stalling', () => {
    const items = Array.from({ length: 30 }, (_, i) => item(`m${i}`, 1 + (i % 3), 1 + ((i * 7) % 4), 1 - i / 100));
    const start = Date.now();
    computeLayout({ cols: 16, rows: 9 }, items, { mode: 'exact', searchBudget: { perSearch: 500, total: 2000 } });
    expect(Date.now() - start).toBeLessThan(2000);
  });
});
