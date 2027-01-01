import { describe, expect, test, vi } from 'vitest';
import { CameraController3D } from '../src/models/three3d/camera3d';
import { RenderScheduler3D } from '../src/models/three3d/drawing3d';
import { OccupancyGrid3D } from '../src/models/three3d/occupancyGrid3d';
import {
  DEFAULT_FLOOR_RECENTER_MARGIN_XZ,
  computeDefaultFloorWindow,
  shouldRecenterWindowXZ,
} from '../src/models/three3d/slidingWindow3d';
import type { FacePlacement3D } from '../src/models/three3d/types';

describe('drawing3dLifecycle primitives', () => {
  test('OccupancyGrid3D.resetInPlace recycles texture, shifts bounds, clears old faces, restores Y=0 floor, and writes new faces when dimensions match', () => {
    const initialFaces: FacePlacement3D[] = [
      { coord: { x: 1, y: 0, z: 2 }, channel: 'f0', occupancy: 1 },
      { coord: { x: 0, y: 0, z: 0 }, channel: 'floor', occupancy: 0 },
    ];
    const grid = new OccupancyGrid3D(
      'square3d',
      true,
      { x: -2, y: -1, z: -2 },
      { x: 2, y: 1, z: 2 },
      initialFaces
    );

    try {
      const texBefore = grid.getTexture();
      const versionBefore = texBefore.version;
      expect(grid.getFace({ x: 1, y: 0, z: 2 }, 'f0')).toBe(1);
      expect(grid.getFace({ x: 0, y: 0, z: 0 }, 'floor')).toBe(0);
      expect(grid.getFace({ x: 1, y: 0, z: 1 }, 'floor')).toBe(1);

      const shiftedFaces: FacePlacement3D[] = [
        { coord: { x: 11, y: 0, z: 12 }, channel: 'f1', occupancy: 2 },
        { coord: { x: 10, y: 0, z: 10 }, channel: 'floor', occupancy: 0 },
      ];
      const ok = grid.resetInPlace(
        { x: 8, y: -1, z: 8 },
        { x: 12, y: 1, z: 12 },
        shiftedFaces
      );

      expect(ok).toBe(true);
      expect(grid.getTexture()).toBe(texBefore);
      expect(texBefore.version).toBeGreaterThan(versionBefore);
      expect(grid.minX).toBe(8);
      expect(grid.minY).toBe(-1);
      expect(grid.minZ).toBe(8);

      // Old wall inside the reused buffer offset (local (3, 1, 4) -> now world (11, 0, 12)) must be cleared
      expect(grid.getFace({ x: 11, y: 0, z: 12 }, 'f0')).toBe(0);
      // Old hole at local (2, 1, 2) -> now world (10, 0, 10) happens to be a new hole,
      // while other Y=0 cells in the new window must have default floor restored
      expect(grid.getFace({ x: 9, y: 0, z: 9 }, 'floor')).toBe(1);
      expect(grid.getFace({ x: 10, y: 0, z: 10 }, 'floor')).toBe(0);
      expect(grid.getFace({ x: 11, y: 0, z: 12 }, 'f1')).toBe(2);
    } finally {
      grid.dispose();
    }
  });

  test('OccupancyGrid3D.resetInPlace returns false and leaves existing bounds and data untouched when dimensions differ', () => {
    const initialFaces: FacePlacement3D[] = [
      { coord: { x: 1, y: 1, z: 1 }, channel: 'f0', occupancy: 1 },
    ];
    const grid = new OccupancyGrid3D(
      'square3d',
      true,
      { x: -2, y: 0, z: -2 },
      { x: 2, y: 1, z: 2 },
      initialFaces
    );

    try {
      const texBefore = grid.getTexture();
      const versionBefore = texBefore.version;

      const ok = grid.resetInPlace(
        { x: -2, y: 0, z: -2 },
        { x: 2, y: 4, z: 2 },
        [{ coord: { x: 0, y: 3, z: 0 }, channel: 'f2', occupancy: 1 }]
      );

      expect(ok).toBe(false);
      expect(grid.minX).toBe(-2);
      expect(grid.minY).toBe(0);
      expect(grid.minZ).toBe(-2);
      expect(grid.getFace({ x: 1, y: 1, z: 1 }, 'f0')).toBe(1);
      expect(texBefore.version).toBe(versionBefore);
    } finally {
      grid.dispose();
    }
  });

  test('CameraController3D.setOnChange fires on all camera mutations and stops after setOnChange(null)', () => {
    const cam = new CameraController3D(16 / 9);
    const onChange = vi.fn();
    cam.setOnChange(onChange);

    cam.panOnXZ(10, -5);
    expect(onChange).toHaveBeenCalledTimes(1);

    cam.orbitBy(15, 5);
    expect(onChange).toHaveBeenCalledTimes(2);

    cam.zoomBy(1.1);
    expect(onChange).toHaveBeenCalledTimes(3);

    cam.setTarget(4, 0, -2);
    expect(onChange).toHaveBeenCalledTimes(4);

    cam.applyConfig({
      mode: 'diablo-ortho',
      fov: 32,
      pitchDeg: 45,
      yawDeg: 90,
      zoom: 20,
      target: { x: 0, y: 0, z: 0 },
    });
    expect(onChange).toHaveBeenCalledTimes(5);

    cam.setAspect(4 / 3);
    expect(onChange).toHaveBeenCalledTimes(6);

    cam.setOnChange(null);
    cam.panOnXZ(5, 5);
    cam.orbitBy(5, 0);
    cam.zoomBy(0.9);
    cam.setTarget(1, 0, 1);
    cam.setAspect(16 / 9);
    expect(onChange).toHaveBeenCalledTimes(6);
  });

  test('DEFAULT_FLOOR_RECENTER_MARGIN_XZ equals 24 and only triggers recentering beyond 12 cells from center', () => {
    expect(DEFAULT_FLOOR_RECENTER_MARGIN_XZ).toBe(24);

    const floorWindow = computeDefaultFloorWindow({ x: 0, y: 0, z: 0 });
    expect(
      shouldRecenterWindowXZ(floorWindow, { x: 7, y: 0, z: 0 }, DEFAULT_FLOOR_RECENTER_MARGIN_XZ)
    ).toBe(false);
    expect(
      shouldRecenterWindowXZ(floorWindow, { x: 12, y: 0, z: -12 }, DEFAULT_FLOOR_RECENTER_MARGIN_XZ)
    ).toBe(false);
    expect(
      shouldRecenterWindowXZ(floorWindow, { x: 13, y: 0, z: 0 }, DEFAULT_FLOOR_RECENTER_MARGIN_XZ)
    ).toBe(true);
    expect(
      shouldRecenterWindowXZ(floorWindow, { x: 0, y: 0, z: -13 }, DEFAULT_FLOOR_RECENTER_MARGIN_XZ)
    ).toBe(true);
  });
});

describe('RenderScheduler3D', () => {
  function createFakeRaf() {
    let nextId = 1;
    const queue = new Map<number, () => void>();
    const scheduleFrame = vi.fn((cb: () => void) => {
      const id = nextId++;
      queue.set(id, cb);
      return id;
    });
    const cancelFrame = vi.fn((id: number) => {
      queue.delete(id);
    });
    const flushOne = () => {
      const next = queue.entries().next();
      if (next.done) return false;
      const [id, cb] = next.value;
      queue.delete(id);
      cb();
      return true;
    };
    return { queue, scheduleFrame, cancelFrame, flushOne };
  }

  test('schedules zero rAF callbacks before first requestRender()', () => {
    const raf = createFakeRaf();
    const onFrame = vi.fn();
    const scheduler = new RenderScheduler3D({
      onFrame,
      hasPendingWork: () => false,
      scheduleFrame: raf.scheduleFrame,
      cancelFrame: raf.cancelFrame,
    });

    expect(scheduler.state).toBe('idle');
    expect(scheduler.renderedFrames).toBe(0);
    expect(raf.scheduleFrame).not.toHaveBeenCalled();
    expect(onFrame).not.toHaveBeenCalled();
  });

  test('coalesces multiple requestRender() calls in the same tick into 1 rAF callback', () => {
    const raf = createFakeRaf();
    const onFrame = vi.fn();
    const scheduler = new RenderScheduler3D({
      onFrame,
      hasPendingWork: () => false,
      scheduleFrame: raf.scheduleFrame,
      cancelFrame: raf.cancelFrame,
    });

    scheduler.requestRender();
    scheduler.requestRender();
    scheduler.requestRender();

    expect(scheduler.state).toBe('active');
    expect(raf.scheduleFrame).toHaveBeenCalledTimes(1);
    expect(raf.queue.size).toBe(1);

    expect(raf.flushOne()).toBe(true);
    expect(onFrame).toHaveBeenCalledTimes(1);
    expect(scheduler.renderedFrames).toBe(1);
    expect(scheduler.state).toBe('idle');
    expect(raf.queue.size).toBe(0);
  });

  test('keeps scheduling across consecutive frames while hasPendingWork() is true, then goes idle', () => {
    const raf = createFakeRaf();
    let remainingWork = 3;
    const onFrame = vi.fn(() => {
      if (remainingWork > 0) {
        remainingWork--;
      }
    });
    const scheduler = new RenderScheduler3D({
      onFrame,
      hasPendingWork: () => remainingWork > 0,
      scheduleFrame: raf.scheduleFrame,
      cancelFrame: raf.cancelFrame,
    });

    scheduler.requestRender();
    expect(scheduler.state).toBe('active');

    // Frame 1: remaining 3 -> 2 (reschedules)
    expect(raf.flushOne()).toBe(true);
    expect(scheduler.state).toBe('active');
    expect(scheduler.renderedFrames).toBe(1);
    expect(raf.queue.size).toBe(1);

    // Frame 2: remaining 2 -> 1 (reschedules)
    expect(raf.flushOne()).toBe(true);
    expect(scheduler.state).toBe('active');
    expect(scheduler.renderedFrames).toBe(2);
    expect(raf.queue.size).toBe(1);

    // Frame 3: remaining 1 -> 0 (transitions to idle)
    expect(raf.flushOne()).toBe(true);
    expect(scheduler.state).toBe('idle');
    expect(scheduler.renderedFrames).toBe(3);
    expect(raf.queue.size).toBe(0);
    expect(raf.scheduleFrame).toHaveBeenCalledTimes(3);
  });

  test('dispose() cancels any queued rAF and ignores subsequent requestRender() calls', () => {
    const raf = createFakeRaf();
    const onFrame = vi.fn();
    const scheduler = new RenderScheduler3D({
      onFrame,
      hasPendingWork: () => true,
      scheduleFrame: raf.scheduleFrame,
      cancelFrame: raf.cancelFrame,
    });

    scheduler.requestRender();
    expect(raf.scheduleFrame).toHaveBeenCalledTimes(1);
    expect(raf.queue.size).toBe(1);

    scheduler.dispose();
    expect(raf.cancelFrame).toHaveBeenCalledTimes(1);
    expect(raf.queue.size).toBe(0);
    expect(scheduler.state).toBe('idle');

    scheduler.requestRender();
    expect(raf.scheduleFrame).toHaveBeenCalledTimes(1);
    expect(raf.flushOne()).toBe(false);
    expect(onFrame).not.toHaveBeenCalled();
  });

  test('handles requestRender() and dispose() invoked re-entrantly from onFrame()', () => {
    const raf = createFakeRaf();
    let triggerRequeue = true;
    const scheduler = new RenderScheduler3D({
      onFrame: () => {
        if (triggerRequeue) {
          triggerRequeue = false;
          scheduler.requestRender();
        } else {
          scheduler.dispose();
        }
      },
      hasPendingWork: () => true,
      scheduleFrame: raf.scheduleFrame,
      cancelFrame: raf.cancelFrame,
    });

    scheduler.requestRender();
    expect(raf.flushOne()).toBe(true);
    expect(raf.scheduleFrame).toHaveBeenCalledTimes(2);
    expect(scheduler.state).toBe('active');

    expect(raf.flushOne()).toBe(true);
    expect(scheduler.state).toBe('idle');
    expect(raf.queue.size).toBe(0);
    expect(raf.scheduleFrame).toHaveBeenCalledTimes(2);
  });

  test('cancelPending() cancels queued rAF and resets to idle without disposing future requestRender()', () => {
    const raf = createFakeRaf();
    const onFrame = vi.fn();
    const scheduler = new RenderScheduler3D({
      onFrame,
      hasPendingWork: () => false,
      scheduleFrame: raf.scheduleFrame,
      cancelFrame: raf.cancelFrame,
    });

    scheduler.requestRender();
    expect(scheduler.state).toBe('active');
    expect(raf.queue.size).toBe(1);

    scheduler.cancelPending();
    expect(raf.cancelFrame).toHaveBeenCalledTimes(1);
    expect(raf.queue.size).toBe(0);
    expect(scheduler.state).toBe('idle');
    expect(raf.flushOne()).toBe(false);
    expect(onFrame).not.toHaveBeenCalled();

    // Unlike dispose(), cancelPending() allows future requestRender() calls to run normally
    scheduler.requestRender();
    expect(scheduler.state).toBe('active');
    expect(raf.scheduleFrame).toHaveBeenCalledTimes(2);
    expect(raf.flushOne()).toBe(true);
    expect(onFrame).toHaveBeenCalledTimes(1);
    expect(scheduler.renderedFrames).toBe(1);
    expect(scheduler.state).toBe('idle');
  });
});
