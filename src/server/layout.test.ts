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
