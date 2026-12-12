<script setup lang="ts">
import { computed, ref } from 'vue';
import type { DisplayModuleInfo, GridPosition, ModuleSize, SettingsState } from '../../../shared/types.js';
import SizeInput from './SizeInput.vue';

const props = defineProps<{ state: SettingsState }>();
const emit = defineEmits<{
  pin: [id: string, pinned: GridPosition | null];
  resize: [id: string, size: ModuleSize | null];
}>();

/** How much of the bottom-right cell (as a fraction) acts as the resize handle. */
const HANDLE_FRACTION = 0.5;

const gridEl = ref<HTMLElement | null>(null);
/** Module chosen for placement (from the list, or by clicking a pinned block). */
const selected = ref<string | null>(null);
const hover = ref<GridPosition | null>(null);
const overHandle = ref(false);
const drag = ref<{ id: string; offset: GridPosition; start: GridPosition; moved: boolean } | null>(null);
/** `origin` is the block's top-left while resizing (its pin, or where the dynamic layout put it). */
const resizing = ref<{ id: string; origin: GridPosition; moved: boolean } | null>(null);

const grid = computed(() => props.state.general.grid);
/** Background modules have no cell, so the layout editor ignores them. */
const displayModules = computed(() =>
  props.state.modules.filter((m): m is DisplayModuleInfo => !m.background),
);
const modules = computed(() => new Map(displayModules.value.map((m) => [m.id, m])));
const enabled = computed(() => displayModules.value.filter((m) => m.enabled));
const pinned = computed(() => enabled.value.filter((m) => m.pinned));
const unpinned = computed(() => enabled.value.filter((m) => !m.pinned));
const dynamicPlacements = computed(() => props.state.layout.placements.filter((p) => !p.pinned));
const dropped = computed(() =>
  props.state.layout.dropped.map((id) => modules.value.get(id)?.name ?? id),
);

function pinnedAt(cell: GridPosition): DisplayModuleInfo | undefined {
  return pinned.value.find(
    (m) =>
      cell.x >= m.pinned!.x &&
      cell.x < m.pinned!.x + m.size.w &&
      cell.y >= m.pinned!.y &&
      cell.y < m.pinned!.y + m.size.h,
  );
}

/** A block on the grid (pinned or dynamic) covering `cell`. */
interface Block {
  mod: DisplayModuleInfo;
  pos: GridPosition;
  size: ModuleSize;
}

function blockAt(cell: GridPosition): Block | undefined {
  const mod = pinnedAt(cell);
  if (mod) return { mod, pos: mod.pinned!, size: mod.size };
  const p = dynamicPlacements.value.find(
    (d) => cell.x >= d.x && cell.x < d.x + d.w && cell.y >= d.y && cell.y < d.y + d.h,
  );
  const dyn = p && modules.value.get(p.moduleId);
  return dyn ? { mod: dyn, pos: { x: p.x, y: p.y }, size: { w: p.w, h: p.h } } : undefined;
}

function sizeAllowed(mod: DisplayModuleInfo, size: ModuleSize): boolean {
  return (
    size.w >= mod.minSize.w && size.h >= mod.minSize.h && size.w <= mod.maxSize.w && size.h <= mod.maxSize.h
  );
}

/** Same rules the server enforces: inside the grid and not overlapping another pinned module. */
function canPlace(mod: DisplayModuleInfo, pos: GridPosition, size: ModuleSize = mod.size): boolean {
  const { w, h } = size;
  if (pos.x < 0 || pos.y < 0 || pos.x + w > grid.value.cols || pos.y + h > grid.value.rows) return false;
  return !pinned.value.some((other) => {
    if (other.id === mod.id) return false;
    const o = other.pinned!;
    return pos.x < o.x + other.size.w && o.x < pos.x + w && pos.y < o.y + other.size.h && o.y < pos.y + h;
  });
}

/** Size a module would get if its bottom-right corner (top-left at `origin`) were dragged to `cell`, clamped to its limits. */
function resizeTo(mod: DisplayModuleInfo, origin: GridPosition, cell: GridPosition): ModuleSize {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  return {
    w: clamp(cell.x - origin.x + 1, mod.minSize.w, mod.maxSize.w),
    h: clamp(cell.y - origin.y + 1, mod.minSize.h, mod.maxSize.h),
  };
}

/**
 * Whether a resize can be applied. Pinned modules must stay in the grid and clear of other pins;
 * dynamic ones only need to respect their limits, since the layout repacks them anyway.
 */
function canResize(mod: DisplayModuleInfo, size: ModuleSize): boolean {
  if (!sizeAllowed(mod, size)) return false;
  return !mod.pinned || canPlace(mod, mod.pinned, size);
}

const ghost = computed(() => {
  if (!hover.value) return null;
  if (resizing.value?.moved) {
    const mod = modules.value.get(resizing.value.id)!;
    const pos = resizing.value.origin;
    const size = resizeTo(mod, pos, hover.value);
    return { mod, pos, size, valid: canResize(mod, size) };
  }
  if (resizing.value) return null;
  const id = drag.value?.moved ? drag.value.id : drag.value ? null : selected.value;
  const mod = id ? modules.value.get(id) : undefined;
  if (!mod) return null;
  const offset = drag.value?.offset ?? { x: 0, y: 0 };
  const pos = { x: hover.value.x - offset.x, y: hover.value.y - offset.y };
  return { mod, pos, size: mod.size, valid: canPlace(mod, pos) };
});

/** Cell under the pointer, plus where inside that cell (0-1) the pointer is. */
function locate(event: PointerEvent): { cell: GridPosition; fx: number; fy: number } | null {
  const rect = gridEl.value?.getBoundingClientRect();
  if (!rect) return null;
  const gx = ((event.clientX - rect.left) / rect.width) * grid.value.cols;
  const gy = ((event.clientY - rect.top) / rect.height) * grid.value.rows;
  const x = Math.floor(gx);
  const y = Math.floor(gy);
  if (x < 0 || y < 0 || x >= grid.value.cols || y >= grid.value.rows) return null;
  return { cell: { x, y }, fx: gx - x, fy: gy - y };
}

/** The block (pinned or dynamic) whose resize handle (bottom-right corner) is under the pointer. */
function handleAt(hit: ReturnType<typeof locate>): Block | undefined {
  if (!hit) return undefined;
  const block = blockAt(hit.cell);
  if (!block) return undefined;
  const isCornerCell =
    hit.cell.x === block.pos.x + block.size.w - 1 && hit.cell.y === block.pos.y + block.size.h - 1;
  const inCorner = hit.fx >= 1 - HANDLE_FRACTION && hit.fy >= 1 - HANDLE_FRACTION;
  return isCornerCell && inCorner ? block : undefined;
}

function onPointerDown(event: PointerEvent) {
  const hit = locate(event);
  if (!hit) return;
  hover.value = hit.cell;
  const handle = handleAt(hit);
  if (handle && !selected.value) {
    resizing.value = { id: handle.mod.id, origin: handle.pos, moved: false };
    gridEl.value?.setPointerCapture(event.pointerId);
    return;
  }
  const mod = pinnedAt(hit.cell);
  // Pressing on a pinned block starts a drag, unless we're placing a different module.
  if (mod && (!selected.value || selected.value === mod.id)) {
    drag.value = {
      id: mod.id,
      offset: { x: hit.cell.x - mod.pinned!.x, y: hit.cell.y - mod.pinned!.y },
      start: hit.cell,
      moved: false,
    };
    gridEl.value?.setPointerCapture(event.pointerId);
  }
}

function onPointerMove(event: PointerEvent) {
  const hit = locate(event);
  const cell = hit?.cell ?? null;
  hover.value = cell;
  overHandle.value = !drag.value && !selected.value && (!!resizing.value || !!handleAt(hit));
  if (resizing.value && cell) {
    const mod = modules.value.get(resizing.value.id)!;
    const size = resizeTo(mod, resizing.value.origin, cell);
    if (size.w !== mod.size.w || size.h !== mod.size.h) resizing.value.moved = true;
  }
  if (drag.value && cell && (cell.x !== drag.value.start.x || cell.y !== drag.value.start.y)) {
    drag.value.moved = true;
  }
}

function onPointerUp(event: PointerEvent) {
  const cell = locate(event)?.cell ?? hover.value;
  const currentResize = resizing.value;
  const currentDrag = drag.value;
  resizing.value = null;
  drag.value = null;

  if (currentResize) {
    if (currentResize.moved && cell) {
      const mod = modules.value.get(currentResize.id)!;
      resize(mod, resizeTo(mod, currentResize.origin, cell));
    }
    return;
  }
  if (currentDrag) {
    if (!currentDrag.moved) {
      // A click on a pinned block selects it for placement.
      selected.value = selected.value === currentDrag.id ? null : currentDrag.id;
      return;
    }
    if (cell) {
      place(modules.value.get(currentDrag.id)!, {
        x: cell.x - currentDrag.offset.x,
        y: cell.y - currentDrag.offset.y,
      });
    }
    return;
  }
  if (selected.value && cell) place(modules.value.get(selected.value)!, cell);
}

function place(mod: DisplayModuleInfo, pos: GridPosition) {
  if (!canPlace(mod, pos)) return;
  if (mod.pinned?.x !== pos.x || mod.pinned?.y !== pos.y) emit('pin', mod.id, pos);
  selected.value = null;
}

function resize(mod: DisplayModuleInfo, size: ModuleSize) {
  if (!canResize(mod, size)) return;
  if (size.w === mod.size.w && size.h === mod.size.h) return;
  emit('resize', mod.id, size);
}

/** Why a size typed into the list can't be applied, if it can't. */
function sizeProblem(mod: DisplayModuleInfo, size: ModuleSize): string | null {
  if (!sizeAllowed(mod, size)) {
    return `Must be between ${mod.minSize.w}×${mod.minSize.h} and ${mod.maxSize.w}×${mod.maxSize.h}`;
  }
  if (mod.pinned && !canPlace(mod, mod.pinned, size)) return 'Would overlap another module or leave the grid';
  return null;
}

function isDefaultSize(mod: DisplayModuleInfo) {
  return mod.size.w === mod.defaultSize.w && mod.size.h === mod.defaultSize.h;
}

function blockStyle(pos: GridPosition, size: ModuleSize) {
  // Clamp so a ghost dragged partly off the grid still renders inside it.
  const x = Math.max(0, Math.min(pos.x, grid.value.cols - 1));
  const y = Math.max(0, Math.min(pos.y, grid.value.rows - 1));
  return {
    gridColumn: `${x + 1} / span ${Math.max(1, Math.min(size.w, grid.value.cols - x))}`,
    gridRow: `${y + 1} / span ${Math.max(1, Math.min(size.h, grid.value.rows - y))}`,
  };
}

function nameOf(id: string) {
  return modules.value.get(id)?.name ?? id;
}
</script>

<template>
  <section class="layout-editor">
    <div class="card">
      <h2>Layout</h2>
      <p class="muted">
        <template v-if="selected">
          Click where the top-left corner of <strong>{{ nameOf(selected) }}</strong> should go.
          <button class="link" @click="selected = null">Cancel</button>
        </template>
        <template v-else>
          Drag pinned modules to move them, or drag any module's bottom-right corner to resize it. Dashed
          outlines show where dynamic modules are right now, which changes with their importance.
        </template>
      </p>

      <div
        ref="gridEl"
        :class="['layout-grid', { 'over-handle': overHandle }]"
        :style="{
          gridTemplateColumns: `repeat(${grid.cols}, 1fr)`,
          gridTemplateRows: `repeat(${grid.rows}, 1fr)`,
          aspectRatio: `${grid.cols} / ${grid.rows}`,
        }"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointerleave="hover = drag || resizing ? hover : null"
      >
        <div
          v-for="i in grid.cols * grid.rows"
          :key="`cell-${i}`"
          class="layout-cell"
          :style="{ gridColumn: ((i - 1) % grid.cols) + 1, gridRow: Math.floor((i - 1) / grid.cols) + 1 }"
        ></div>
        <div
          v-for="p in dynamicPlacements"
          :key="`dyn-${p.moduleId}`"
          :class="['layout-block', 'dynamic', { dragging: resizing?.moved && resizing.id === p.moduleId }]"
          :style="blockStyle(p, p)"
        >
          <span>{{ nameOf(p.moduleId) }}</span>
          <i class="resize-handle" aria-hidden="true"></i>
        </div>
        <div
          v-for="m in pinned"
          :key="`pin-${m.id}`"
          :class="[
            'layout-block',
            'pinned',
            {
              selected: selected === m.id,
              dragging: (drag?.moved && drag.id === m.id) || (resizing?.moved && resizing.id === m.id),
            },
          ]"
          :style="blockStyle(m.pinned!, m.size)"
        >
          <span>{{ m.name }}</span>
          <i class="resize-handle" aria-hidden="true"></i>
        </div>
        <div
          v-if="ghost"
          :class="['layout-block', 'ghost', { invalid: !ghost.valid }]"
          :style="blockStyle(ghost.pos, ghost.size)"
        >
          <span>{{ resizing ? `${ghost.mod.name} ${ghost.size.w}×${ghost.size.h}` : ghost.mod.name }}</span>
        </div>
      </div>
      <p v-if="dropped.length" class="warn-text small">
        Not shown right now (no room): {{ dropped.join(', ') }}
      </p>
    </div>

    <div class="layout-lists">
      <div class="card">
        <h3>Pinned</h3>
        <p v-if="!pinned.length" class="muted small">Nothing pinned yet.</p>
        <ul class="plain-list">
          <li v-for="m in pinned" :key="m.id">
            <span class="list-main">
              {{ m.name }} <span class="muted small">at {{ m.pinned!.x }}, {{ m.pinned!.y }}</span>
            </span>
            <SizeInput
              :size="m.size"
              :min="m.minSize"
              :max="m.maxSize"
              :is-default="isDefaultSize(m)"
              :problem="(size) => sizeProblem(m, size)"
              @change="(size) => resize(m, size)"
              @reset="emit('resize', m.id, null)"
            />
            <span class="row-actions">
              <button class="ghost small" @click="selected = m.id">Move</button>
              <button class="ghost small" @click="emit('pin', m.id, null)">Unpin</button>
            </span>
          </li>
        </ul>
      </div>
      <div class="card">
        <h3>Dynamic</h3>
        <p class="muted small">Placed in the remaining space, highest importance first.</p>
        <p v-if="!unpinned.length" class="muted small">All enabled modules are pinned.</p>
        <ul class="plain-list">
          <li v-for="m in unpinned" :key="m.id">
            <span class="list-main">
              {{ m.name }}
              <span class="muted small">importance {{ m.importance?.toFixed(2) ?? '—' }}</span>
            </span>
            <SizeInput
              :size="m.size"
              :min="m.minSize"
              :max="m.maxSize"
              :is-default="isDefaultSize(m)"
              :problem="(size) => sizeProblem(m, size)"
              @change="(size) => resize(m, size)"
              @reset="emit('resize', m.id, null)"
            />
            <button class="ghost small" :class="{ active: selected === m.id }" @click="selected = m.id">Pin</button>
          </li>
        </ul>
      </div>
    </div>
  </section>
</template>
