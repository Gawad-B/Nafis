// Everything around the building: ground, road, parking, trees and hedges, street lamps, the main
// entrance, the ambulance bay and the signs. It never changes after it is built.
import * as THREE from 'three';
import type { HospitalModel } from '../../shared/types';
import { MAT, hash01 } from './colours';
import { LEAF_TINTS } from './foliage';
import type { Foliage } from './foliage';
import { buildingBounds, coreGaps, slotOfDept } from './geometry';
import { Batch, shadeMaterial } from './kit';
import type { Shapes, Trash } from './kit';
import { surface } from './materials';
import type { TextureOf } from './textures';
import type { Photos } from './photo';
import { spot } from './surroundings';
import type { Lamp } from './surroundings';
import { merge, painted } from './vehicles';

const GRASS = '#475a40';

/** Night tints for the woodland. */
const WOOD = ['#9ab0a4', '#849890', '#aabbaa', '#7c909a'];

/** A five metre lamp post whose arm curves out over the road, with a lantern under its hood. */
function lampPost(trash: Trash): THREE.BufferGeometry {
  const arm = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 3.9, 0), new THREE.Vector3(0, 4.75, 0.08), new THREE.Vector3(0, 5.05, 0.45), new THREE.Vector3(0, 4.95, 0.75),
  ]);
  return merge(trash, [
    painted(new THREE.CylinderGeometry(0.12, 0.15, 0.6, 8).translate(0, 0.3, 0), '#2c3036'),
    painted(new THREE.CylinderGeometry(0.055, 0.085, 3.4, 8).translate(0, 2.2, 0), '#2c3036'),
    painted(new THREE.TubeGeometry(arm, 10, 0.045, 5), '#2c3036'),
    painted(new THREE.ConeGeometry(0.24, 0.2, 10).translate(0, 4.92, 0.75), '#2c3036'),
    painted(new THREE.SphereGeometry(0.11, 8, 6).translate(0, 4.78, 0.75), '#fff0cc'),
  ]);
}

/** Text on a canvas, for the signs. */
function textTexture(trash: Trash, text: string, background: string, ink: string, width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const texture = trash.keep(new THREE.CanvasTexture(canvas));
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  const draw = () => {
    const g = canvas.getContext('2d')!;
    g.fillStyle = background;
    g.fillRect(0, 0, width, height);
    let size = height * 0.6;
    const font = () => `600 ${size}px 'Hanken Grotesk Variable', system-ui, sans-serif`;
    g.font = font();
    size *= Math.min(1, (width * 0.9) / g.measureText(text).width);
    g.font = font();
    g.fillStyle = ink;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, width / 2, height / 2 + size * 0.04);
    texture.needsUpdate = true;
  };
  draw();
  return { texture, draw };
}

export interface Area { x0: number; x1: number; z0: number; z1: number }

const area = (x0: number, x1: number, z0: number, z1: number): Area => ({ x0, x1, z0, z1 });
const around = (x: number, z: number, w: number, d = w): Area => area(x - w / 2, x + w / 2, z - d / 2, z + d / 2);

/**
 * Where everything outside stands. buildSite builds from these numbers, and the traffic drives by them.
 * The model has the emergency department at the west end and reception at the east end.
 */
export function sitePlaces(model: HospitalModel) {
  const b = buildingBounds(model);
  const reception = slotOfDept(model, 'OPD');
  const er = slotOfDept(model, 'ER');
  const west = er.x + er.w / 2 < (b.minX + b.maxX) / 2;
  const edge = west ? b.minX : b.maxX;
  const ax = (d: number) => edge + (west ? -d : d);
  const ex = reception.x + 10;
  const front = reception.z + reception.d;
  const road = b.maxZ + 30;
  const lotX0 = b.minX + 4;
  const lotX1 = ex - 28;

  /** The one-way drop-off loop: in by the east leg, past the doors, out by the west leg. */
  const loop = { z0: front + 10, z1: front + 16, west: [ex - 24, ex - 18], east: [ex + 18, ex + 24] };
  /** The drive along the front, which is the aisle of the car park. */
  const drive = area(lotX0 - 8, lotX1 + 4, front + 9.6, front + 15);
  const stalls = { z0: front + 15, z1: front + 20, x: [] as number[], width: 2.8 };
  for (let x = lotX0; x + 2.8 <= lotX1; x += 2.8) stalls.x.push(x + 1.4);
  /** The ambulance's way from the road, and its bays beside the emergency end. */
  const approach = area(Math.min(ax(5), ax(12)), Math.max(ax(5), ax(12)), b.maxZ + 2, road);
  // Its south end is wide, for the swing in and out of the ambulance.
  const bay = area(Math.min(ax(0), ax(17)), Math.max(ax(0), ax(17)), b.minZ + 1, b.maxZ + 7);
  /** Where the standing ambulance is and where one that comes in backs to. */
  const bayZ = 7.7;
  const errandZ = 12;
  /** Where kerb and pavement are opened for a driveway, with its flared mouth. */
  const mouths = [
    area(approach.x0 - 4, approach.x1 + 2.5, road - 3, road),
    area(loop.west[0] - 2.5, loop.west[1] + 1, road - 3, road),
    area(loop.east[0] - 1, loop.east[1] + 2.5, road - 3, road),
  ];
  const clearOfMouths = (x: number) => mouths.every((m) => x < m.x0 - 0.6 || x > m.x1 + 0.6);

  /** Street lamps: x, z and height. */
  const lamps: { x: number; z: number; height: number }[] = [];
  const lamp = (x: number, z: number, height = 4.6) => lamps.push({ x, z, height });
  for (const x of [ex - 16, ex + 16]) lamp(x, front + 9);
  lamp(ax(16), 1);
  lamp(ax(16), b.maxZ + 9);
  for (const x of [lotX0 - 1, (lotX0 + lotX1) / 2, lotX1 + 1]) lamp(x, stalls.z1 + 0.3, 5.2);
  for (let x = b.minX - 80; x <= b.maxX + 90; x += 18) {
    if (clearOfMouths(x)) lamp(x, road - 1, 6);
    lamp(x + 9, road + 10, 6);
  }

  /** Planted squares of the forecourt. */
  const gardens = { z: front + 23.7, depth: 6.2, x: [] as number[] };
  for (let x = lotX0 + 3; x + 3 <= lotX1; x += 9) gardens.x.push(x);

  const busStop = { x: 30, z: road - 1.9 };
  const posts = {
    canopy: [-6.6, 6.6].map((dx) => ({ x: ex + dx, z: front + 6.6 })),
    ambulance: [4, 18].map((z) => ({ x: ax(10), z })),
  };
  const planters = [-9.5, 9.5].map((dx) => ({ x: ex + dx, z: front + 5.4 }));
  const monument = { x: ex + 30, z: road - 5 };

  /** Everything a vehicle must not touch. */
  const obstacles: Area[] = [
    ...lamps.map((l) => around(l.x, l.z, 0.34)),
    ...[...posts.canopy, ...posts.ambulance].map((p) => around(p.x, p.z, 0.32)),
    ...planters.map((p) => around(p.x, p.z, 2.4)),
    ...gardens.x.flatMap((x) => [around(x, gardens.z, 5.8, gardens.depth), around(x + 4.6, gardens.z, 0.6, 2.2)]),
    around(monument.x, monument.z, 12.4, 1),
    around(busStop.x, busStop.z, 4, 1.4),
  ];
  // The north kerb, between the driveways.
  const kerbs: Area[] = [];
  let from = -500;
  for (const m of [...mouths].sort((p, q) => p.x0 - q.x0)) {
    kerbs.push(area(from, m.x0, road, road + 0.12));
    from = m.x1;
  }
  kerbs.push(area(from, 600, road, road + 0.12));
  obstacles.push(...kerbs, area(-500, 600, road + 8.88, road + 9));

  /** Where wheels may go. */
  const drivable: Area[] = [
    area(-500, 600, road, road + 9), approach, bay, drive,
    area(loop.west[0], loop.east[1], loop.z0, loop.z1),
    area(loop.west[0], loop.west[1], loop.z0, road), area(loop.east[0], loop.east[1], loop.z0, road),
    area(drive.x0 + 6, drive.x1, stalls.z0, stalls.z1), ...mouths,
  ];

  /** The two zebra crossings on the way to the main doors. */
  const zebras = {
    road: { x: ex, z0: road + 0.1, z1: road + 9, half: 1.6 },
    loop: { x: ex - 4.4, z0: drive.z0, z1: loop.z1, half: 1.1 },
  };
  /** Where the stretcher goes in, and the walk along the river behind the hospital. */
  const erDoor = { x: ax(0.3), z: errandZ };
  const bankZ = b.minZ - 24 + 1.1;

  return {
    zebras, erDoor, bankZ,
    ex, front, road, loop, drive, stalls, approach, bay, bayZ, errandZ, mouths, lamps, gardens, posts, planters, monument, busStop,
    obstacles, kerbs, drivable,
    /** Middle of the two lanes: westbound is the northern one (traffic keeps to the right). */
    lanes: { west: road + 2.25, east: road + 6.75 },
    /** Far ends of the road, where vehicles come into and leave the picture. */
    ends: { west: -320, east: 420 },
  };
}
export type SitePlaces = ReturnType<typeof sitePlaces>;

export interface Site {
  group: THREE.Group;
  /** The entrance canopy, doors and sign, which would hide or cross the rooms in the ground floor view. */
  canopy: THREE.Group;
  /** Where the street lamps stand and where the road runs, for the surroundings. */
  lamps: Lamp[];
  road: number;
  redrawSigns(): void;
}

export function buildSite(
  model: HospitalModel, name: string, shapes: Shapes, trash: Trash, tex: TextureOf, foliage: Foliage, shadow: THREE.Texture,
  photos: Photos,
): Site {
  const group = new THREE.Group();
  const b = buildingBounds(model);
  const cx = (b.minX + b.maxX) / 2;
  const places = sitePlaces(model);

  // Flat ground, one batch per surface.
  const grass = new Batch();
  const asphalt = new Batch();
  const paving = new Batch();
  const paint = new Batch();
  // Things standing on it.
  const concrete = new Batch();
  const metal = new Batch();
  const posts = new Batch();
  const standards = new Batch();
  const trees = new Batch();
  const hearts = new Batch();
  const hedges = new Batch();
  const shade = new Batch();
  const shelterGlass = new Batch();
  const lanterns = new Batch();
  /** Knee-high lights, which throw only a small pool. */
  const low: { x: number; z: number }[] = [];
  const lampHeads: Lamp[] = [];
  const canopy = new THREE.Group();
  const canopySolid = new Batch();
  const canopyMetal = new Batch();
  const doors = new Batch();
  const canopyDoors = new Batch();
  group.add(canopy);

  const slab = (batch: Batch, x0: number, x1: number, z0: number, z1: number, top: number, colour: string) =>
    batch.box((x0 + x1) / 2, top - 0.5, (z0 + z1) / 2, x1 - x0, 0.5, z1 - z0, colour);
  const shadow2d = (x: number, y: number, z: number, sx: number, sz: number, turn = 0) =>
    shade.box(x, y, z, sx, 0, sz, '#ffffff', turn);

  // Grass stops at the river and starts again on the far bank.
  slab(grass, -700, 800, b.minZ - 24, 700, -0.06, GRASS);
  slab(grass, -700, 800, -700, b.minZ - 98, -0.06, GRASS);
  // Paving round the building.
  slab(paving, b.minX - 3, b.maxX + 5, b.minZ - 6, b.maxZ + 9, 0, '#c9c6c0');
  slab(paving, b.minX - 1.5, b.maxX + 1.5, b.minZ - 1.5, b.maxZ + 1.5, 0.02, '#ddd9d2');
  // Main road, with lane lines, kerbs and pavements.
  const { road, ex, front, loop, drive, stalls, gardens } = places;
  slab(asphalt, -500, 600, road, road + 9, 0.01, '#776a5e');
  for (const z of [road - 1.8, road + 9]) slab(paving, -500, 600, z, z + 1.8, 0.06, '#d0ccc4');
  for (const k of places.kerbs) slab(concrete, k.x0, k.x1, k.z0, k.z1, 0.11, '#b9b5ac');
  slab(concrete, -500, 600, road + 8.88, road + 9, 0.11, '#b9b5ac');
  // The driveways cross the pavement.
  for (const m of places.mouths) slab(asphalt, m.x0, m.x1, m.z0, m.z1, 0.068, '#706459');
  for (let x = -318; x < 414; x += 6) slab(paint, x, x + 3, road + 4.43, road + 4.57, 0.02, '#d9d5c8');
  for (const z of [road + 0.3, road + 8.6]) slab(paint, -320, 420, z, z + 0.1, 0.02, '#c9c5b8');

  // The building stands in its own soft shadow, which ties it to the ground.
  for (const s of model.slots.filter((slot) => slot.floor === 0)) shadow2d(s.x + s.w / 2, 0.03, s.z + s.d / 2, s.w + 4.2, s.d + 4.2);
  for (const g of coreGaps(model)) shadow2d(g.x + g.w / 2, 0.035, g.z + g.d / 2, g.w + 2, g.d + 1);

  const tree = (x: number, z: number, size = 1) => {
    const k = hash01(x * 3.1 + z * 7.7);
    const s = size * (6 + k * 3);
    // Each its own height, girth and turn.
    trees.add({
      x, y: -0.1, z, sx: s * (1.05 + hash01(x - z) * 0.3), sy: s, sz: s * 1.15, ry: k * 6,
      colour: LEAF_TINTS[Math.floor(hash01(x * 5 + z) * LEAF_TINTS.length)],
    });
    // A second, lower set of cards fills the crown out.
    trees.add({ x, y: -0.1, z, sx: s * 1.2, sy: s * 0.86, sz: s * 1.2, ry: k * 6 + 0.52, colour: '#dfe8d2' });
    hearts.add({ x, y: s * 0.7 - 0.1, z, sx: s * 0.42, sy: s * 0.28, sz: s * 0.42, ry: k * 9, colour: '#ffffff' });
    shadow2d(x, 0.012, z, s * 0.6, s * 0.6);
  };

  const hedge = (x: number, z: number, length: number, height: number) => {
    for (let at = -length / 2 + 0.5; at < length / 2; at += 0.62) {
      const k = hash01(x + at * 7);
      hedges.add({ x: x + at, y: 0.25, z: z + (k - 0.5) * 0.3, sx: height * 1.05, sy: height * (0.85 + k * 0.4), sz: height * 1.05, ry: k * 6, colour: '#f2f6e8' });
    }
    shadow2d(x, 0.09, z, length + 0.8, 1.8);
  };

  for (const l of places.lamps) {
    standards.add({ x: l.x, y: 0, z: l.z, sx: 1, sy: l.height / 5, sz: 1, colour: '#ffffff' });
    lampHeads.push({ x: l.x, z: l.z + 0.7, height: l.height - 0.25 });
    shadow2d(l.x, 0.09, l.z, 0.9, 0.9);
  }

  // ---------- Main entrance, on the south face of reception ----------
  slab(paving, ex - 5, ex + 5, front, road - 1.8, 0.05, '#e2ded6');
  // Zebra stripes, along the traffic, where that path goes over a road.
  for (const [c, y] of [[places.zebras.road, 0.016], [places.zebras.loop, 0.074]] as const) {
    for (let z = c.z0 + 0.35; z + 0.5 < c.z1; z += 1) slab(paint, c.x - c.half, c.x + c.half, z, z + 0.5, y, '#d8d4c8');
  }
  canopySolid.box(ex, 3.55, front + 3.6, 15, 0.45, 7.4, MAT.concrete);
  canopyMetal.box(ex, 4, front + 3.6, 15.3, 0.12, 7.7, MAT.zinc);
  canopySolid.box(ex, 3.49, front + 3.6, 13.4, 0.07, 6, '#cdb996');
  for (const p of places.posts.canopy) canopyMetal.box(p.x, 0, p.z, 0.26, 3.6, 0.26, MAT.metal);
  canopyDoors.box(ex, 0.05, front + 0.34, 6, 2.9, 0.12, '#f2e3c6');
  for (const dx of [-3, -1.5, 0, 1.5, 3]) canopyMetal.box(ex + dx, 0, front + 0.42, 0.1, 3, 0.12, MAT.frame);
  canopyMetal.box(ex, 2.95, front + 0.42, 6.2, 0.14, 0.14, MAT.frame);
  for (const planter of places.planters) {
    const dx = planter.x - ex;
    concrete.box(ex + dx, 0, front + 5.4, 2.4, 0.6, 2.4, MAT.stone);
    for (const off of [-0.55, 0, 0.55]) hedges.add({ x: ex + dx + off, y: 0.55, z: front + 5.4 - off * 0.6, sx: 1.2, sy: 1.15, sz: 1.2, ry: off * 4, colour: '#e6eedc' });
    shadow2d(ex + dx, 0.08, front + 5.4, 3.4, 3.4);
  }
  // Drop-off loop.
  slab(asphalt, loop.west[0], loop.east[1], loop.z0, loop.z1, 0.06, '#706459');
  for (const [x0, x1] of [loop.west, loop.east]) slab(asphalt, x0, x1, loop.z0, road, 0.055, '#706459');

  // ---------- Ambulance bay at the emergency end ----------
  const er = slotOfDept(model, 'ER');
  const west = er.x + er.w / 2 < cx;
  const side = west ? -1 : 1;
  const edge = west ? b.minX : b.maxX;
  const ax = (d: number) => edge + side * d;
  const span = (d0: number, d1: number) => [Math.min(ax(d0), ax(d1)), Math.max(ax(d0), ax(d1))] as const;
  slab(asphalt, ...span(0, 17), places.bay.z0, places.bay.z1, 0.07, '#7a6d60');
  slab(asphalt, ...span(5, 12), places.approach.z0, road, 0.065, '#706459');
  concrete.box(ax(5.2), 3.9, 11, 10.4, 0.4, 15, MAT.concrete);
  concrete.box(ax(10.45), 3.85, 11, 0.16, 0.55, 15.2, '#a4453d');
  shadow2d(ax(5.2), 0.09, 11, 13, 17);
  for (const p of places.posts.ambulance) posts.box(p.x, 0, p.z, 0.3, 3.9, 0.3, MAT.metal);
  doors.box(ax(0.14), 0.05, 11, 0.14, 2.8, 4.4, '#e7d9bd');
  for (const z of [5.5, 9.8, 14.1]) slab(paint, ...span(1.6, 9.4), z, z + 0.14, 0.085, '#d8b94a');

  // ---------- Forecourt, car park and bus stop ----------
  const lotX0 = b.minX + 4;
  const lotX1 = ex - 28;
  // The drive along the front, marked in red at its kerb, is the aisle of the car park.
  slab(paving, drive.x0, drive.x1, b.maxZ + 9, drive.z0, 0.04, '#d6d0c6');
  slab(asphalt, drive.x0, drive.x1, drive.z0, drive.z1, 0.05, '#706459');
  slab(paint, drive.x0, drive.x1, drive.z0 + 0.05, drive.z0 + 0.25, 0.06, '#a8463c');
  slab(asphalt, lotX0 - 2, lotX1 + 2, stalls.z0, stalls.z1, 0.05, '#6c6056');
  for (let i = 0; i <= stalls.x.length; i++) {
    const x = stalls.x[0] - stalls.width / 2 + i * stalls.width;
    slab(paint, x - 0.05, x + 0.05, stalls.z0 + 0.3, stalls.z1 - 0.2, 0.06, '#cfccc0');
  }
  // Planted squares with a tree or a bench, and low lights between them.
  const gardenZ = gardens.z;
  const depth = gardens.depth;
  slab(paving, lotX0 - 2, lotX1 + 2, stalls.z1, road - 1.8, 0.045, '#d6d0c6');
  gardens.x.forEach((x, square) => {
    slab(concrete, x - 2.9, x + 2.9, gardenZ - depth / 2, gardenZ + depth / 2, 0.3, '#a9a398');
    slab(grass, x - 2.65, x + 2.65, gardenZ - depth / 2 + 0.25, gardenZ + depth / 2 - 0.25, 0.34, GRASS);
    tree(x + hash01(square) - 0.5, gardenZ, 0.62);
    for (const dx of [-1.8, 1.8]) hedge(x + dx, gardenZ + depth / 2 - 0.9, 1.6, 0.75);
    hedge(x, gardenZ - depth / 2 + 0.9, 4.2, 0.6);
    // A bench on the paving between this square and the next.
    concrete.box(x + 4.5, 0.42, gardenZ, 0.6, 0.1, 2.2, '#8a6a4c');
    concrete.box(x + 4.75, 0.5, gardenZ, 0.1, 0.55, 2.2, '#8a6a4c');
    for (const dz of [-0.9, 0.9]) metal.box(x + 4.5, 0, gardenZ + dz, 0.5, 0.42, 0.1, MAT.metal);
    shadow2d(x + 4.5, 0.06, gardenZ, 1.6, 3);
    for (const dz of [-depth / 2 + 0.4, depth / 2 - 0.4]) {
      posts.box(x + 3.6, 0, gardenZ + dz, 0.16, 0.75, 0.16, '#3c4149');
      lanterns.box(x + 3.6, 0.75, gardenZ + dz, 0.2, 0.16, 0.2, '#ffd9a0');
      low.push({ x: x + 3.6, z: gardenZ + dz });
    }
  });
  // The bus stop: a shelter on the pavement with a lit sign post, open towards the road.
  const { busStop } = places;
  for (const dx of [-1.9, 1.9]) {
    for (const dz of [-0.6, 0.55]) metal.box(busStop.x + dx, 0, busStop.z + dz, 0.09, 2.45, 0.09, MAT.metal);
    shelterGlass.box(busStop.x + dx, 0.35, busStop.z - 0.15, 0.04, 1.9, 0.9, '#ffffff');
  }
  shelterGlass.box(busStop.x, 0.35, busStop.z - 0.6, 3.7, 1.9, 0.04, '#ffffff');
  metal.box(busStop.x, 2.45, busStop.z, 4.1, 0.1, 1.5, '#5a626b');
  lanterns.box(busStop.x, 2.41, busStop.z - 0.3, 2.6, 0.04, 0.12, '#ffe2b4');
  concrete.box(busStop.x, 0.45, busStop.z - 0.32, 2.8, 0.07, 0.38, '#8a6a4c');
  for (const dx of [-1.2, 1.2]) metal.box(busStop.x + dx, 0, busStop.z - 0.32, 0.07, 0.45, 0.3, MAT.metal);
  metal.box(busStop.x - 2.9, 0, busStop.z + 0.6, 0.08, 2.9, 0.08, MAT.metal);
  low.push({ x: busStop.x, z: busStop.z });
  shadow2d(busStop.x, 0.075, busStop.z, 5, 2);

  // ---------- Signs ----------
  const signs: (() => void)[] = [];
  const sign = (text: string, background: string, ink: string, w: number, h: number, x: number, y: number, z: number, ry = 0) => {
    const t = textTexture(trash, text, background, ink, Math.round(w * 64), Math.round(h * 64));
    signs.push(t.draw);
    const mesh = new THREE.Mesh(
      trash.keep(new THREE.PlaneGeometry(w, h)),
      trash.keep(new THREE.MeshBasicMaterial({ map: t.texture })),
    );
    mesh.position.set(x, y, z);
    mesh.rotation.y = ry;
    group.add(mesh);
    return mesh;
  };
  for (const side of [0, Math.PI]) sign('Bus stop', '#2f5d8a', '#ffffff', 1.1, 0.5, places.busStop.x - 2.9, 2.7, places.busStop.z + 0.6 + (side ? -0.05 : 0.05), side);
  // Over the entrance.
  canopyMetal.box(ex, 4.12, front + 7.2, 14, 1.45, 0.3, '#3b424a');
  canopy.add(sign(name, '#3b424a', '#f4f2ec', 13.6, 1.25, ex, 4.85, front + 7.37));
  // A monument sign by the road.
  const mx = places.monument.x;
  concrete.box(mx, 0, road - 5, 12.4, 0.35, 1, MAT.stone);
  concrete.box(mx, 0.35, road - 5, 11.6, 2.1, 0.5, '#4a525a');
  sign(name, '#3b424a', '#f4f2ec', 11.2, 1.3, mx, 1.55, road - 4.73);
  shadow2d(mx, 0.08, road - 5, 14, 2.4);
  sign('Emergency', '#a4453d', '#ffffff', 7, 1.1, ax(10.55), 4.8, 11, west ? -Math.PI / 2 : Math.PI / 2);

  // ---------- Planting and street lamps ----------
  // Along the road only well past the building's east end: nearer, they would stand in front of it.
  for (let x = b.maxX + 14; x <= b.maxX + 75; x += 12) {
    tree(x + hash01(x) * 3, road - 6);
    tree(x + 5, road + 16 + hash01(x + 1) * 5, 1.1);
  }
  for (let x = b.minX + 3; x < b.maxX; x += 13) tree(x, b.minZ - 14 - hash01(x) * 4, 0.85);
  for (let i = 0; i < 140; i++) {
    const x = cx + (hash01(i * 5) - 0.5) * 300;
    const z = (hash01(i * 5 + 1) - 0.5) * 230;
    const inSite = x > b.minX - 24 && x < b.maxX + 14 && z > b.minZ - 12 && z < road + 14;
    // Nothing south of the road, where the trees would sit under the controls.
    if (!inSite && z < road - 4 && z > b.minZ - 20) tree(x, z, 1.1);
  }
  // Garden beds along the south front.
  for (let x = b.minX + 3; x < b.maxX - 2; x += 5) {
    if (Math.abs(x - ex) < 11) continue;
    concrete.box(x, 0, b.maxZ + 3.2, 3.5, 0.3, 1.2, MAT.stone);
    hedge(x, b.maxZ + 3.2, 3.3, 0.85);
  }
  // Woodland: a dense belt behind the town on the far bank, and clumps out to the hills.
  const clumpAt = (x: number, z: number, s: number, i: number) => {
    const colour = WOOD[i % WOOD.length];
    // Wide and sunk, so that neighbours join into one dark outline.
    trees.add({ x, y: -s * 0.32, z, sx: s * 1.9, sy: s * 1.3, sz: s * 1.9, colour, ry: i * 1.7 });
    hearts.add({ x, y: s * 0.56, z, sx: s * 1.05, sy: s * 0.55, sz: s * 0.9, colour: '#c8d8e0', ry: i });
  };
  for (let i = 0; i < 260; i++) clumpAt(cx - 300 + i * 2.35 + hash01(i * 7) * 3, b.minZ - 128 - hash01(i * 9) * 26, 7 + hash01(i * 11) * 6, i);
  for (let i = 0; i < 90; i++) clumpAt(cx - 270 + i * 6 + hash01(i * 17) * 4, b.minZ - 101 - hash01(i * 19) * 3, 3.5 + hash01(i * 23) * 2.5, i + 1);
  for (let i = 0; i < 420; i++) {
    const clump = Math.floor(i / 6);
    const a = hash01(clump * 11 + 2) * Math.PI * 2;
    const r = 130 + hash01(clump * 11 + 3) * 240;
    const x = cx + Math.cos(a) * r + (hash01(i * 3) - 0.5) * 18;
    const z = Math.sin(a) * r + (hash01(i * 3 + 1) - 0.5) * 18;
    if ((z > road - 8 && z < road + 18) || (z < b.minZ - 20 && z > b.minZ - 105)) continue;
    clumpAt(x, z, 7 + hash01(i * 11 + 4) * 5, i);
  }

  // ---------- Meshes ----------
  const foot = { strength: 0.32, foot: 0.6 };
  const mats = {
    grass: surface(trash, { map: tex('paint'), name: 'paint', matte: true, photo: photos.get('grass'), photoColour: 0.12, mottle: 0.5 }),
    asphalt: surface(trash, { map: tex('paint'), name: 'paint', matte: true, photo: photos.get('asphalt'), gain: 2.6, photoColour: 0.25 }),
    paving: surface(trash, { map: tex('paint'), name: 'paint', matte: true, photo: photos.get('paving'), gain: 1.5 }),
    paint: surface(trash, { map: tex('paint'), name: 'paint', matte: true }),
    concrete: surface(trash, { map: tex('concrete'), name: 'concrete', matte: true, bump: 2, ao: foot }),
    metal: surface(trash, { map: tex('metal'), name: 'metal', roughness: 0.4, metalness: 0.6, ao: foot }),
    trunk: trash.keep(new THREE.MeshLambertMaterial({})),
    post: trash.keep(new THREE.MeshLambertMaterial({ vertexColors: true })),
    shelter: trash.keep(new THREE.MeshStandardMaterial({ color: '#8fa9bd', roughness: 0.06, metalness: 0.6, transparent: true, opacity: 0.32, depthWrite: false })),
    doors: trash.keep(new THREE.MeshStandardMaterial({ color: '#6b7781', roughness: 0.08, metalness: 0.55, emissive: '#d8933f', emissiveIntensity: 0.9 })),
  };
  for (const [batch, material] of [[grass, mats.grass], [asphalt, mats.asphalt], [paving, mats.paving], [paint, mats.paint]] as const) {
    const mesh = batch.build(shapes.box, material, group);
    // The ground is drawn after what stands on it, so hidden pixels are not shaded.
    if (mesh) {
      mesh.receiveShadow = true;
      mesh.renderOrder = 1;
    }
  }
  const casters = [
    concrete.build(shapes.box, mats.concrete, group),
    metal.build(shapes.box, mats.metal, group),
    posts.build(shapes.cyl, mats.trunk, group),
    standards.build(lampPost(trash), mats.post, group),
    hedges.build(foliage.bush.geometry, foliage.bush.material, group),
    trees.build(foliage.tree.geometry, foliage.tree.material, group),
    hearts.build(foliage.core.geometry, foliage.core.material, group),
  ];
  for (const mesh of casters) if (mesh) mesh.castShadow = mesh.receiveShadow = true;
  doors.build(shapes.box, mats.doors, group);
  canopyDoors.build(shapes.box, mats.doors, canopy);
  for (const mesh of [canopySolid.build(shapes.box, mats.concrete, canopy), canopyMetal.build(shapes.box, mats.metal, canopy)]) {
    if (mesh) mesh.castShadow = mesh.receiveShadow = true;
  }
  shelterGlass.build(shapes.box, mats.shelter, group);

  // The light of the ground floor lies on the paving all along the front.
  const spill = new Batch();
  for (let x = b.minX + 2; x < b.maxX; x += 3.6) spill.add({ x, y: 0.13, z: b.maxZ + 1.6, sx: 6, sy: 1, sz: 6.5, colour: '#e09a48' });
  spill.add({ x: ex, y: 0.15, z: front + 5, sx: 22, sy: 1, sz: 16, colour: '#e8a454' });
  for (const l of low) spill.add({ x: l.x, y: 0.37, z: l.z, sx: 3.2, sy: 1, sz: 3.2, colour: '#ffb865' });
  lanterns.build(shapes.box, trash.keep(new THREE.MeshBasicMaterial({ toneMapped: false })), group);
  const warm = spill.build(shapes.flat, trash.keep(new THREE.MeshBasicMaterial({
    map: spot(trash), transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending,
  })), group);
  if (warm) warm.renderOrder = 3;

  const dark = shade.build(shapes.flat, shadeMaterial(trash, shadow, 0.42), group);
  if (dark) dark.renderOrder = 2;

  return { group, canopy, lamps: lampHeads, road, redrawSigns: () => signs.forEach((draw) => draw()) };
}
