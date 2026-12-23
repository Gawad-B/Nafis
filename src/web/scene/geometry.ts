// Pure geometry of the building: where things are in the world, camera poses, pins and the tour.
// Nothing here touches three.js, so it can be tested on its own.
import { bedHead } from '../../core/building';
import type { Bed, DeptCode, HospitalModel, Room, Slot } from '../../shared/types';

export const FLOOR_H = 4.2;
/** Height of the walls left standing on a floor that is cut open. */
export const CUT_H = 1.2;
export const CORRIDOR = { from: 9, to: 13 };

export const floorY = (floor: number) => floor * FLOOR_H;

export const slotOfDept = (model: HospitalModel, dept: DeptCode): Slot =>
  model.slots[model.departments.find((d) => d.code === dept)!.slotId];

export const floorCount = (model: HospitalModel) => Math.max(...model.slots.map((s) => s.floor)) + 1;

export interface Bounds { minX: number; maxX: number; minZ: number; maxZ: number; height: number }

export function buildingBounds(model: HospitalModel): Bounds {
  return {
    minX: Math.min(...model.slots.map((s) => s.x)),
    maxX: Math.max(...model.slots.map((s) => s.x + s.w)),
    minZ: Math.min(...model.slots.map((s) => s.z)),
    maxZ: Math.max(...model.slots.map((s) => s.z + s.d)),
    height: floorCount(model) * FLOOR_H,
  };
}

/** The gaps between neighbouring wings, where the stairs and lifts are. */
export function coreGaps(model: HospitalModel): { x: number; w: number; z: number; d: number }[] {
  const wings = [...new Map(model.slots.map((s) => [s.x, s])).values()].sort((a, b) => a.x - b.x);
  return wings.slice(1).flatMap((next, i) => {
    const prev = wings[i];
    const x = prev.x + prev.w;
    return next.x > x ? [{ x, w: next.x - x, z: next.z, d: next.d }] : [];
  });
}

export interface Rect { x: number; z: number; w: number; d: number; y: number; floor: number }

/** A room in world coordinates. */
export function roomRect(model: HospitalModel, room: Room): Rect {
  const slot = slotOfDept(model, room.dept);
  return { x: slot.x + room.x, z: slot.z + room.z, w: room.w, d: room.d, y: floorY(slot.floor), floor: slot.floor };
}

/** The turn about y that puts a bed's head against its side wall (the model faces its head north). */
export function bedTurn(model: HospitalModel, bed: Bed): number {
  return bedHead(bed, model.rooms.find((r) => r.id === bed.roomId)!) === 'W' ? Math.PI / 2 : -Math.PI / 2;
}

export function bedPosition(model: HospitalModel, bed: Bed): { x: number; y: number; z: number; floor: number } {
  const slot = slotOfDept(model, bed.dept);
  return { x: slot.x + bed.x, y: floorY(slot.floor), z: slot.z + bed.z, floor: slot.floor };
}

// ---------- Camera poses ----------

/** Azimuth 0 looks from the south (+z) side; positive turns towards the east. Angles in radians. */
export interface Pose { target: [number, number, number]; azimuth: number; elevation: number; distance: number }

export function posePosition(p: Pose, out: [number, number, number] = [0, 0, 0]): [number, number, number] {
  const flat = Math.cos(p.elevation) * p.distance;
  out[0] = p.target[0] + Math.sin(p.azimuth) * flat;
  out[1] = p.target[1] + Math.sin(p.elevation) * p.distance;
  out[2] = p.target[2] + Math.cos(p.azimuth) * flat;
  return out;
}

const lerp = (x: number, y: number, t: number) => x + (y - x) * t;

/** Turns the short way round. Writes into `out` when given, so a flight allocates nothing per frame. */
export function mixPose(a: Pose, b: Pose, t: number, out: Pose = { target: [0, 0, 0], azimuth: 0, elevation: 0, distance: 0 }): Pose {
  const turn = Math.atan2(Math.sin(b.azimuth - a.azimuth), Math.cos(b.azimuth - a.azimuth));
  for (let i = 0; i < 3; i++) out.target[i] = lerp(a.target[i], b.target[i], t);
  out.azimuth = a.azimuth + turn * t;
  out.elevation = lerp(a.elevation, b.elevation, t);
  out.distance = lerp(a.distance, b.distance, t);
  return out;
}

export const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

const deg = (d: number) => (d * Math.PI) / 180;

/** Distance at which something `width` metres wide and `height` tall fills the view. */
export function fitDistance(width: number, height: number, fovDeg: number, aspect: number): number {
  const half = Math.tan(deg(fovDeg) / 2);
  return Math.max(width / 2 / (half * aspect), height / 2 / half);
}

export const FOV = 32;

export function homePose(b: Bounds, aspect: number): Pose {
  return {
    target: [(b.minX + b.maxX) / 2 - 2, 6, (b.minZ + b.maxZ) / 2 - 1],
    // A tall screen looks more along the building, so it takes less width.
    azimuth: deg(aspect < 1 ? -60 : -38),
    elevation: deg(aspect < 1 ? 30 : 25),
    // A narrow screen crops the ends of the site rather than shrinking the building to nothing.
    distance: Math.min(fitDistance(b.maxX - b.minX + 20, 56, FOV, aspect), aspect < 1 ? 300 : 260),
  };
}

export function floorPose(b: Bounds, floor: number, aspect: number): Pose {
  const narrow = aspect < 1;
  return {
    target: [(b.minX + b.maxX) / 2, floorY(floor), (b.minZ + b.maxZ) / 2 + 1],
    // On a tall screen look along the building, so its length runs down the screen.
    azimuth: deg(narrow ? -78 : -13),
    elevation: deg(narrow ? 62 : 50),
    distance: narrow ? fitDistance(46, 118, FOV, aspect) : fitDistance(b.maxX - b.minX + 30, 56, FOV, aspect),
  };
}

export function deptPose(slot: Slot, aspect: number): Pose {
  return {
    target: [slot.x + slot.w / 2, floorY(slot.floor), slot.z + slot.d / 2 + 1],
    azimuth: deg(-14),
    elevation: deg(52),
    distance: fitDistance(slot.w + 8, slot.d + 8, FOV, aspect),
  };
}

/**
 * Close on one room. With `headEnd` the view leans towards the outer wall, where the beds are.
 * `usable` is the share of the picture's height that no panel covers.
 */
export function roomPose(r: Rect, side: 'N' | 'S', aspect: number, headEnd = false, usable = 1): Pose {
  const lean = headEnd ? r.d * (side === 'N' ? -0.12 : 0.12) : 0;
  return {
    target: [r.x + r.w / 2, r.y + 0.6, r.z + r.d / 2 + lean],
    azimuth: deg(side === 'N' ? -18 : -24),
    elevation: deg(54),
    distance: Math.max(13, fitDistance(r.w + 3, (r.d * 0.85 + 2.5) / usable, FOV, aspect)),
  };
}

// ---------- Pins ----------

export interface PinBox { id: string; x: number; y: number; w: number; h: number; priority: number }

const byPriority = (a: PinBox, b: PinBox) => b.priority - a.priority;

/**
 * Keeps pins in order of priority and drops any that would cover one already kept. Sorts `pins` in
 * place and fills `kept`, so it can run every frame without allocating.
 */
export function declutter(pins: PinBox[], gap = 4, kept: Set<string> = new Set()): Set<string> {
  pins.sort(byPriority);
  kept.clear();
  for (let i = 0; i < pins.length; i++) {
    const pin = pins[i];
    let clash = false;
    for (let j = 0; j < i && !clash; j++) {
      const k = pins[j];
      clash = kept.has(k.id) && Math.abs(k.x - pin.x) < (k.w + pin.w) / 2 + gap && Math.abs(k.y - pin.y) < (k.h + pin.h) / 2 + gap;
    }
    if (!clash) kept.add(pin.id);
  }
  return kept;
}

export interface Box { x: number; y: number; w: number; h: number }
export interface Point { x: number; y: number }

/** True while a box (centre and size) and a convex outline share some area (separating axes). */
export function touches(box: Box, outline: Point[]): boolean {
  const corners: Point[] = [-1, 1].flatMap((i) => [-1, 1].map((j) => ({ x: box.x + (i * box.w) / 2, y: box.y + (j * box.h) / 2 })));
  const axes: Point[] = [{ x: 1, y: 0 }, { x: 0, y: 1 }];
  outline.forEach((a, i) => {
    const b = outline[(i + 1) % outline.length];
    axes.push({ x: a.y - b.y, y: b.x - a.x });
  });
  return axes.every((axis) => {
    const span = (points: Point[]) => {
      const at = points.map((p) => p.x * axis.x + p.y * axis.y);
      return [Math.min(...at), Math.max(...at)];
    };
    const [a0, a1] = span(corners);
    const [b0, b1] = span(outline);
    return a0 < b1 && b0 < a1;
  });
}

// Where a label may sit instead of over its anchor, as shares of its own width and height.
const SHIFTS: [number, number][] = [
  [0, 0], [0, -1.2], [0, 1.2], [-0.6, 0], [0.6, 0], [0, -2.4], [0, 2.4], [-0.6, -1.2], [0.6, 1.2], [0.6, -1.2], [-0.6, 1.2],
  [-1.1, 0], [1.1, 0], [0, -3.6], [0, 3.6], [-1.1, -2.4], [1.1, -2.4], [-1.1, 2.4], [1.1, 2.4],
];

/**
 * Places labels (centres), most important first, inside the view and clear of the cards over it and of
 * each other. A label is moved if it has to be, but only while it still touches what it names (`over`,
 * its outline on the screen); if there is no such place it is left out.
 */
export function placeLabels(
  labels: (Box & { priority: number; over?: Point[] })[], cards: Box[], width: number, height: number,
): ({ x: number; y: number } | null)[] {
  const taken = [...cards];
  const out: ({ x: number; y: number } | null)[] = labels.map(() => null);
  const order = labels.map((_, i) => i).sort((a, b) => labels[b].priority - labels[a].priority);
  const within = (v: number, size: number, max: number) => Math.min(max - size / 2 - 4, Math.max(size / 2 + 4, v));
  for (const i of order) {
    const label = labels[i];
    for (const [dx, dy] of SHIFTS) {
      const x = within(label.x + dx * label.w, label.w, width);
      const y = within(label.y + dy * label.h, label.h, height);
      if (taken.some((t) => Math.abs(t.x - x) < (t.w + label.w) / 2 + 4 && Math.abs(t.y - y) < (t.h + label.h) / 2 + 4)) continue;
      if (label.over && !touches({ x, y, w: label.w, h: label.h }, label.over)) continue;
      taken.push({ x, y, w: label.w, h: label.h });
      out[i] = { x, y };
      break;
    }
  }
  return out;
}

// ---------- The guided tour ----------

export interface TourStep { floor: number | null; pose: Pose; ms: number; caption: string; room?: number; zones?: boolean }

/** About forty seconds: outside, the entrance, each floor cut open, then one intensive care room. */
export function tourPlan(model: HospitalModel, aspect: number): TourStep[] {
  const b = buildingBounds(model);
  const home = homePose(b, aspect);
  const entrance = slotOfDept(model, 'OPD');
  const steps: TourStep[] = [
    { floor: null, ms: 3500, caption: 'The whole hospital', pose: home },
    { floor: null, ms: 4500, caption: 'The whole hospital', pose: { ...home, azimuth: deg(34), elevation: deg(18), distance: home.distance * 0.82 } },
    { floor: null, ms: 4500, caption: 'Main entrance', pose: { target: [entrance.x + entrance.w / 2, 3, b.maxZ + 3], azimuth: deg(18), elevation: deg(12), distance: 46 } },
  ];
  const names = ['Ground floor', 'First floor', 'Second floor', 'Third floor'];
  for (let floor = 0; floor < floorCount(model); floor++) {
    const pose = floorPose(b, floor, aspect);
    const caption = names[floor] ?? `Floor ${floor}`;
    steps.push({ floor, ms: 3200, caption, pose: { ...pose, azimuth: pose.azimuth - deg(9), distance: pose.distance * 0.92 } });
    steps.push({ floor, ms: 2800, caption, pose: { ...pose, azimuth: pose.azimuth + deg(11), distance: pose.distance * 0.78 } });
  }
  // One look at the zone colours, on the floor that has intensive care.
  const zoned = floorPose(b, 1, aspect);
  steps.push({ floor: 1, ms: 3000, zones: true, caption: 'Zones: green, yellow, red, dynamic and transition', pose: { ...zoned, distance: zoned.distance * 0.85 } });
  const icu = model.rooms.find((r) => r.type === 'icu');
  if (icu) {
    const rect = roomRect(model, icu);
    steps.push({ floor: rect.floor, ms: 4500, caption: `Intensive care, room ${icu.code}`, room: icu.id, pose: roomPose(rect, icu.side, aspect) });
  }
  return steps;
}
