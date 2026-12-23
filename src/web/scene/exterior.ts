// The building shell: facade, glazed stair cores and roof, one layer per floor so that the floors
// above a chosen one can lift away.
import * as THREE from 'three';
import type { DeptCode, HospitalModel, Room, Slot } from '../../shared/types';
import { MAT, hash01, mix } from './colours';
import { FLOOR_H, buildingBounds, coreGaps, floorCount, floorY } from './geometry';
import { Batch, setColour } from './kit';
import type { Shapes, Trash } from './kit';
import { surface, windowGlass } from './materials';
import type { SurfaceMaterial } from './materials';
import type { TextureOf } from './textures';
import type { PhotoName, Photos } from './photo';
import type { Foliage } from './foliage';
import { spot } from './surroundings';

const WALL_T = 0.35;

interface Style { wall: string; band: string; sill: number; head: number; pier: number; pierColour: string; fins: boolean; outset: number }

function styleFor(floor: number, floors: number): Style {
  // Ground: a dark stone plinth with tall shopfront glazing.
  if (floor === 0) return { wall: '#ffe2b8', band: '#f0e2c8', sill: 0.35, head: 3.4, pier: 0.7, pierColour: '#ffe2b8', fins: false, outset: 0.3 };
  // Top: a darker zinc attic with a continuous ribbon window.
  if (floor === floors - 1) return { wall: MAT.zinc, band: MAT.concrete, sill: 1.05, head: 3.15, pier: 0.16, pierColour: MAT.frame, fins: false, outset: 0 };
  // Middle: brick with stone bands and bronze sun fins.
  return { wall: '#cfc8cc', band: '#e8dfcc', sill: 0.95, head: 3.35, pier: 0.55, pierColour: '#cfc8cc', fins: true, outset: 0 };
}

export interface Layer {
  /** Moved up when the layer is lifted away. */
  group: THREE.Group;
  /** Flattened to nothing when this floor is cut open. */
  facade: THREE.Group;
  materials: THREE.Material[];
  wash: { mesh: THREE.InstancedMesh; dept: DeptCode[]; base: string[] } | null;
  windows: { mesh: THREE.InstancedMesh; room: number[]; seed: number[] } | null;
}

/** Its own set per layer, so each can fade by itself. `walls` picks the wall texture. */
function layerMaterials(trash: Trash, tex: TextureOf, photos: Photos, walls: PhotoName | 'metal') {
  const solid = surface(trash, {
    ...(walls === 'metal' ? { map: tex('metal'), name: 'metal' as const, bump: 2.2 } : { map: tex('paint'), name: 'paint' as const, photo: photos.get(walls) }),
    matte: true, gain: 1.3, lift: walls === 'facade' ? 0.16 : 0,
    ao: { strength: 0.2, foot: 0.7, every: FLOOR_H, eave: 0.22 },
  });
  const metal = surface(trash, { map: tex('metal'), name: 'metal', roughness: 0.4, metalness: 0.6 });
  const roof = surface(trash, { map: tex('paint'), name: 'paint', matte: true, photo: photos.get('roof'), photoColour: 0, mottle: 0.55 });
  const lit = windowGlass(trash);
  const glass = trash.keep(new THREE.MeshStandardMaterial({
    color: '#8ea6c8', emissive: '#4a3418', roughness: 0.05, metalness: 0.75, transparent: true, opacity: 0.34, depthWrite: false,
  }));
  return { solid, metal, roof, lit, glass };
}

/** The light inside each room: warmer and brighter where somebody is. */
function windowColour(seed: number, occupied: boolean | null, ground = false): string {
  // The shopfront-height glazing of the ground floor is always lit.
  if (ground) return mix('#ffd48c', '#ffeac0', hash01(seed + 5));
  // About one window in four is dark.
  const lit = occupied === null ? hash01(seed) > 0.25 : occupied ? hash01(seed) > 0.12 : hash01(seed) > 0.5;
  return lit ? mix('#f79433', '#ffe2b0', hash01(seed + 5)) : mix('#243250', '#3d4660', hash01(seed + 3));
}

interface Run {
  /** The wall runs along x or along z, at a fixed value of the other. */
  along: 'x' | 'z';
  fixed: number;
  /** -1 or 1: which way is outside. */
  out: -1 | 1;
  from: number; to: number;
  /** Window openings: start, end and the room behind (0 for a corridor). */
  bays: { a: number; b: number; room: number }[];
  dept: DeptCode;
}

interface Batches { wall: Batch; wallDept: DeptCode[]; wallBase: string[]; metal: Batch; glass: Batch; windowRoom: number[]; windowSeed: number[] }

function wallRun(run: Run, style: Style, out: Batches, ground: boolean) {
  const { along, fixed, out: dir } = run;
  // A box centred `depth` metres outward from the wall face, spanning a..b along the wall.
  const put = (batch: Batch, a: number, b: number, y: number, h: number, depth: number, t: number, colour: string) => {
    const mid = (a + b) / 2;
    const off = fixed + dir * depth;
    return along === 'x' ? batch.box(mid, y, off, b - a, h, t, colour) : batch.box(off, y, mid, t, h, b - a, colour);
  };
  const panel = (a: number, b: number, y: number, h: number, depth: number, t: number, colour: string) => {
    put(out.wall, a, b, y, h, depth, t, colour);
    out.wallDept.push(run.dept);
    out.wallBase.push(colour);
  };

  const face = style.outset - WALL_T / 2;
  panel(run.from, run.to, 0, style.sill, face, WALL_T, style.wall);
  panel(run.from, run.to, style.head, FLOOR_H - 0.3 - style.head, face, WALL_T, style.wall);
  // The floor band.
  panel(run.from, run.to, FLOOR_H - 0.3, 0.3, style.outset - 0.05, 0.6, style.band);

  // Wall between the windows.
  let cursor = run.from;
  for (const bay of [...run.bays, { a: run.to, b: run.to, room: 0 }]) {
    if (bay.a - cursor > 0.01) panel(cursor, bay.a, style.sill, style.head - style.sill, face, WALL_T, style.pierColour);
    cursor = bay.b;
  }

  run.bays.forEach((bay, i) => {
    const h = style.head - style.sill;
    const seed = bay.room * 13 + i * 3 + Math.round(run.from);
    put(out.glass, bay.a, bay.b, style.sill, h, -0.24, 0.06, windowColour(seed, null, ground));
    // The shadowed reveal under the head of the opening.
    put(out.metal, bay.a, bay.b, style.head - 0.09, 0.09, -0.19, 0.08, '#2a2e32');
    // The ground floor's glazing is marked with a minus: it is always lit, whoever is in.
    out.windowRoom.push(ground ? -bay.room : bay.room);
    out.windowSeed.push(seed);
    const cuts = Math.max(1, Math.round((bay.b - bay.a) / 1.3));
    for (let k = 0; k <= cuts; k++) {
      const at = bay.a + ((bay.b - bay.a) * k) / cuts;
      put(out.metal, at - 0.035, at + 0.035, style.sill, h, -0.17, 0.1, MAT.frame);
    }
    put(out.metal, bay.a, bay.b, style.head - 0.62, 0.06, -0.17, 0.1, MAT.frame);
    put(out.metal, bay.a, bay.b, style.sill - 0.05, 0.1, style.outset + 0.02, 0.18, MAT.metal);
  });

  if (style.fins) {
    const count = Math.floor((run.to - run.from) / 2);
    for (let k = 0; k <= count; k++) {
      const at = run.from + ((run.to - run.from) * k) / count;
      if (run.out === 1) put(out.metal, at - 0.06, at + 0.06, 0, FLOOR_H - 0.3, 0.34, 0.66, MAT.bronze);
    }
  }
}

/** Windows along one face: each room gets bays of about four metres. */
function roomBays(rooms: Room[], slot: Slot, pier: number) {
  return rooms.flatMap((room) => {
    const n = Math.max(1, Math.round(room.w / 4));
    return Array.from({ length: n }, (_, i) => ({
      a: slot.x + room.x + (room.w * i) / n + pier / 2,
      b: slot.x + room.x + (room.w * (i + 1)) / n - pier / 2,
      room: room.id,
    }));
  });
}

function facadeRuns(model: HospitalModel, slot: Slot, dept: DeptCode, style: Style): Run[] {
  const rooms = model.rooms.filter((r) => r.dept === dept).sort((a, b) => a.x - b.x);
  const runs: Run[] = (['N', 'S'] as const).map((side) => ({
    along: 'x', fixed: side === 'N' ? slot.z : slot.z + slot.d, out: side === 'N' ? -1 : 1,
    from: slot.x, to: slot.x + slot.w, dept,
    bays: roomBays(rooms.filter((r) => r.side === side), slot, style.pier),
  }));
  const endBays = [[2, 7], [9.8, 12.2], [15, 20]].map(([a, b]) => ({ a: slot.z + a, b: slot.z + b, room: 0 }));
  for (const [fixed, out] of [[slot.x, -1], [slot.x + slot.w, 1]] as const) {
    runs.push({ along: 'z', fixed, out, from: slot.z, to: slot.z + slot.d, bays: endBays, dept });
  }
  return runs;
}

/** The glazed stair and lift towers between the wings. */
function coreFacade(model: HospitalModel, solid: Batch, metal: Batch, glass: Batch) {
  for (const g of coreGaps(model)) {
    const z0 = g.z + 1.2;
    const z1 = g.z + g.d - 1.2;
    const cx = g.x + g.w / 2;
    for (const z of [z0, z1]) {
      glass.box(cx, 0, z, g.w - 0.7, FLOOR_H - 0.16, 0.06, '#ffffff');
      for (let k = 0; k <= 4; k++) metal.box(g.x + 0.35 + ((g.w - 0.7) * k) / 4, 0, z, 0.09, FLOOR_H, 0.16, MAT.frame);
      metal.box(cx, FLOOR_H - 0.16, z, g.w - 0.5, 0.16, 0.26, MAT.metal);
      metal.box(cx, 2.1, z, g.w - 0.7, 0.05, 0.1, MAT.frame);
    }
    solid.box(cx, -0.06, g.z + g.d / 2, g.w - 0.7, 0.2, z1 - z0 - 0.3, MAT.concreteShade);
    // Two flights of stairs behind the south glass.
    const slope = Math.atan2(FLOOR_H / 2, 3);
    const run = Math.hypot(FLOOR_H / 2, 3);
    solid.add({ x: g.x + 2.1, y: FLOOR_H * 0.25, z: z1 - 2.2, sx: run, sy: 0.22, sz: 1.4, colour: MAT.concrete, rz: slope });
    solid.add({ x: g.x + 3.9, y: FLOOR_H * 0.75, z: z1 - 3.7, sx: run, sy: 0.22, sz: 1.4, colour: MAT.concrete, rz: -slope });
    solid.box(g.x + g.w - 1.1, FLOOR_H / 2 - 0.1, z1 - 3, 1.3, 0.2, 3, MAT.concrete);
    // The lift shaft behind the north glass, and the wall at the back of the landing.
    solid.box(cx, 0, z0 + 3.6, g.w - 2.4, FLOOR_H - 0.3, 3.4, MAT.zinc);
    solid.box(cx, 0, g.z + g.d / 2 + 0.4, g.w - 1, FLOOR_H - 0.3, 0.2, '#d9c9ab');
  }
}

export function buildLayers(
  model: HospitalModel, shapes: Shapes, trash: Trash, tex: TextureOf, photos: Photos, foliage: Foliage,
): Layer[] {
  const floors = floorCount(model);
  const layers: Layer[] = [];

  for (let floor = 0; floor < floors; floor++) {
    const mats = layerMaterials(trash, tex, photos, floor === 0 ? 'facade' : floor === floors - 1 ? 'metal' : 'brick');
    const group = new THREE.Group();
    const facade = new THREE.Group();
    facade.position.y = floorY(floor);
    group.add(facade);
    const style = styleFor(floor, floors);
    const b: Batches = { wall: new Batch(), wallDept: [], wallBase: [], metal: new Batch(), glass: new Batch(), windowRoom: [], windowSeed: [] };
    for (const dept of model.departments) {
      const slot = model.slots[dept.slotId];
      if (slot.floor !== floor) continue;
      for (const run of facadeRuns(model, slot, dept.code, style)) wallRun(run, style, b, floor === 0);
    }
    const glass = new Batch();
    // The stair cores share the wall batch, after the panels that a colour mode repaints.
    coreFacade(model, b.wall, b.metal, glass);

    const wall = b.wall.build(shapes.box, mats.solid, facade);
    const metal = b.metal.build(shapes.box, mats.metal, facade);
    const windows = b.glass.build(shapes.box, mats.lit, facade);
    glass.build(shapes.box, mats.glass, facade);
    for (const mesh of [wall, metal]) if (mesh) mesh.castShadow = mesh.receiveShadow = true;
    layers.push({
      group,
      facade,
      materials: Object.values(mats),
      wash: wall && { mesh: wall, dept: b.wallDept, base: b.wallBase },
      windows: windows && { mesh: windows, room: b.windowRoom, seed: b.windowSeed },
    });
  }

  layers.push(buildRoof(model, shapes, trash, tex, photos, foliage));
  return layers;
}

/** Decking, planters, a pergola and strings of small lamps. */
function terrace(slot: Slot, y: number, solid: Batch, deck: Batch, shrubs: Batch, bulbs: number[]) {
  const x0 = slot.x + 1.2;
  const x1 = slot.x + slot.w - 1.2;
  const z0 = slot.z + 1.2;
  const z1 = slot.z + slot.d - 1.2;
  deck.box((x0 + x1) / 2, y + 0.2, (z0 + z1) / 2, x1 - x0, 0.08, z1 - z0, '#e6d2b4');
  const planter = (x: number, z: number, sx: number, sz: number) => {
    solid.box(x, y + 0.28, z, sx, 0.55, sz, MAT.stone);
    const n = Math.max(2, Math.round(Math.max(sx, sz) / 0.6));
    for (let i = 0; i < n; i++) {
      const u = (i + 0.5) / n - 0.5;
      const k = hash01(x * 3 + z + i);
      shrubs.add({
        x: x + (sx > sz ? u * sx : 0), y: y + 0.75, z: z + (sx > sz ? (k - 0.5) * 0.4 : u * sz),
        sx: 0.8, sy: 0.55 + k * 0.7, sz: 0.8, colour: i % 3 ? '#eef5e2' : '#fff2d8', ry: i * 2.3,
      });
    }
  };
  for (let x = x0 + 2.6; x < x1 - 1; x += 5.4) {
    planter(x, z0 + 0.7, 4, 1.1);
    planter(x, z1 - 0.7, 4, 1.1);
  }
  planter(x0 + 0.7, (z0 + z1) / 2, 1.1, z1 - z0 - 4);
  planter((x0 + x1) / 2 - 1, (z0 + z1) / 2, 7, 1.6);
  // A pergola with benches under it.
  const px = x1 - 4.5;
  for (const dx of [-3, 3]) for (const dz of [-3, 3]) solid.box(px + dx, y + 0.28, (z0 + z1) / 2 + dz, 0.16, 2.5, 0.16, MAT.bronze);
  for (let dz = -3; dz <= 3; dz += 1) solid.box(px, y + 2.78, (z0 + z1) / 2 + dz, 6.4, 0.08, 0.14, MAT.bronze);
  for (const dz of [-1.6, 1.6]) solid.box(px, y + 0.28, (z0 + z1) / 2 + dz, 3.4, 0.42, 0.7, '#c9a678');
  for (let x = x0; x <= x1; x += 1.3) {
    const sag = Math.sin(((x - x0) % 7.8 / 7.8) * Math.PI) * 0.35;
    for (const z of [z0 + 2.6, z1 - 2.6]) bulbs.push(x, y + 2.7 - sag, z);
  }
}

function buildRoof(model: HospitalModel, shapes: Shapes, trash: Trash, tex: TextureOf, photos: Photos, foliage: Foliage): Layer {
  const mats = layerMaterials(trash, tex, photos, 'facade');
  const group = new THREE.Group();
  const facade = new THREE.Group();
  group.add(facade);
  const solid = new Batch();
  const metal = new Batch();
  const fans = new Batch();
  const rings = new Batch();
  const gravel = new Batch();
  const deck = new Batch();
  const shrubs = new Batch();
  const bulbs: number[] = [];
  const floors = floorCount(model);
  const y = floorY(floors);
  const top = model.slots.filter((s) => s.floor === floors - 1).sort((a, c) => a.x - c.x);

  top.forEach((slot, i) => {
    const cx = slot.x + slot.w / 2;
    const cz = slot.z + slot.d / 2;
    gravel.box(cx, y - 0.05, cz, slot.w + 0.3, 0.25, slot.d + 0.3, '#474b54');
    // A parapet with a light coping.
    for (const [px, pz, sx, sz] of [
      [cx, slot.z, slot.w + 0.6, 0.35], [cx, slot.z + slot.d, slot.w + 0.6, 0.35],
      [slot.x, cz, 0.35, slot.d], [slot.x + slot.w, cz, 0.35, slot.d],
    ]) {
      solid.box(px, y, pz, sx, 0.8, sz, MAT.zinc);
      solid.box(px, y + 0.8, pz, sx + 0.14, 0.1, sz + 0.14, MAT.concrete);
    }
    if (i === Math.floor(top.length / 2)) {
      // Helipad.
      solid.box(cx, y + 0.2, cz, 4, 0.5, 4, MAT.frame);
      fans.add({ x: cx, y: y + 1.0, z: cz, sx: 19, sy: 0.35, sz: 19, colour: '#5a5e63' });
      rings.add({ x: cx, y: y + 1.2, z: cz, sx: 16, sy: 16, sz: 0.3, colour: '#e9e4d8', rx: Math.PI / 2 });
      for (const dx of [-1.7, 1.7]) solid.box(cx + dx, y + 1.17, cz, 0.8, 0.05, 6, '#f4f0e6');
      solid.box(cx, y + 1.17, cz, 2.8, 0.05, 0.8, '#f4f0e6');
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2;
        metal.box(cx + Math.cos(a) * 9.2, y + 1.17, cz + Math.sin(a) * 9.2, 0.22, 0.12, 0.22, k % 2 ? '#9fb8a6' : '#c9b48c');
      }
    } else if (i === top.length - 1) {
      terrace(slot, y, solid, deck, shrubs, bulbs);
    } else {
      // Air handling units, fans and ducts.
      for (const [dx, dz, w] of [[-9, -5, 7], [2, -5, 5], [-6, 4.5, 5.5]] as const) {
        const ux = cx + dx * (i ? -1 : 1);
        solid.box(ux, y + 0.2, cz + dz, w, 1.5, 3.2, MAT.metal);
        solid.box(ux, y + 1.7, cz + dz, w + 0.1, 0.1, 3.3, MAT.concreteShade);
        for (let k = 0; k < Math.floor(w / 2); k++) {
          fans.add({ x: ux - w / 2 + 1.1 + k * 2, y: y + 1.86, z: cz + dz, sx: 1.5, sy: 0.14, sz: 1.5, colour: MAT.frame });
        }
      }
      metal.box(cx - 2 * (i ? -1 : 1), y + 0.55, cz - 5, 6, 0.6, 0.7, MAT.metal);
      metal.box(cx - 7 * (i ? -1 : 1), y + 0.55, cz, 0.7, 0.6, 6, MAT.metal);
      // Rooflights over the wards.
      for (let k = 0; k < 4; k++) {
        const x = cx + 4 + (k % 2) * 4;
        const z = cz + 2 + Math.floor(k / 2) * 3.6;
        solid.box(x, y + 0.2, z, 2.6, 0.25, 2.2, MAT.concrete);
        metal.box(x, y + 0.45, z, 2.2, 0.05, 1.8, '#8fa6b8');
      }
    }
  });
  const gaps = coreGaps(model);
  for (const g of gaps) {
    solid.box(g.x + g.w / 2, y, g.z + g.d / 2, g.w - 0.4, 2.2, g.d - 9, MAT.zinc);
    solid.box(g.x + g.w / 2, y + 2.2, g.z + g.d / 2, g.w - 0.1, 0.16, g.d - 8.7, MAT.concrete);
    gravel.box(g.x + g.w / 2, y - 0.05, g.z + g.d / 2, g.w, 0.2, g.d - 2.4, MAT.roof);
  }
  // Keep the roof plane above the building even if no core exists.
  const b = buildingBounds(model);
  metal.box(b.minX + 3, y, b.minZ + 3, 0.12, 4, 0.12, MAT.metal);
  metal.box(b.minX + 3, y + 4, b.minZ + 3, 0.25, 0.25, 0.25, '#b9554a');

  solid.build(shapes.box, mats.solid, facade);
  metal.build(shapes.box, mats.metal, facade);
  fans.build(shapes.cyl, mats.solid, facade);
  rings.build(trash.keep(new THREE.TorusGeometry(0.47, 0.025, 6, 48)), mats.solid, facade);
  gravel.build(shapes.box, mats.roof, facade);
  const boards = surface(trash, { map: tex('paint'), name: 'paint', matte: true, photo: photos.get('laminate'), gain: 1.3 });
  deck.build(shapes.box, boards, facade);
  shrubs.build(foliage.bush.geometry, foliage.bush.material, facade);
  const strings = trash.keep(new THREE.BufferGeometry());
  strings.setAttribute('position', new THREE.Float32BufferAttribute(bulbs, 3));
  const lights = trash.keep(new THREE.PointsMaterial({
    map: spot(trash), color: '#ffc478', size: 1.1, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  facade.add(new THREE.Points(strings, lights));
  for (const mesh of facade.children) {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
  }
  return { group, facade, materials: [...Object.values(mats), boards, lights], wash: null, windows: null };
}

/** Rooms with beds light up when somebody is in them; other rooms keep their fixed pattern. */
export function lightWindows(layers: Layer[], occupied: Map<number, boolean>) {
  for (const layer of layers) {
    if (!layer.windows) continue;
    const { mesh, room, seed } = layer.windows;
    room.forEach((id, i) => setColour(mesh, i, windowColour(seed[i], occupied.get(id) ?? null, id < 0)));
  }
}

/** In the Zones view each room's windows show its zone colour; windows of no room are left dim. */
export function tintWindows(layers: Layer[], colour: (roomId: number) => string | null) {
  for (const layer of layers) {
    if (!layer.windows) continue;
    const { mesh, room } = layer.windows;
    room.forEach((id, i) => setColour(mesh, i, colour(Math.abs(id)) ?? '#2a3442'));
  }
}

/** Tints the wall panels by department, or restores them when `tint` returns null. */
export function washFacade(layers: Layer[], tint: (dept: DeptCode) => string | null) {
  for (const layer of layers) {
    if (!layer.wash) continue;
    const { mesh, dept, base } = layer.wash;
    // While walls carry a data colour, the brick keeps only its grain.
    const solid = layer.materials[0] as SurfaceMaterial;
    if (solid.userData.photoColour) solid.userData.photoColour.value = dept.some((code) => tint(code)) ? 0.15 : 1;
    dept.forEach((code, i) => {
      const colour = tint(code);
      setColour(mesh, i, colour ? mix(base[i], colour, 0.6) : base[i]);
    });
  }
}
