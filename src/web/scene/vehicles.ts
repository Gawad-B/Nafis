// The vehicles: a body lofted through cross sections, so that bonnet, window line, pillars, bumpers
// and wheel arches come out of one surface, plus lamps and mirrors. Each points along +x, stands on
// y = 0 and has its right side at +z. Wheels are one separate shape, so that they can turn and steer.
//
// Every vertex carries, besides its colour: `surf` (how much of the vehicle's own paint it takes,
// roughness, metalness) and `lamp` (0 none, 1 headlight, 2 tail light, 3 blue beacon, 4 lit window,
// 5 lit sign).
import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Trash } from './kit';

/** Gives every vertex of a part the same colour, so differently coloured parts can be one mesh. */
export function painted(geometry: THREE.BufferGeometry, hex: string): THREE.BufferGeometry {
  const colour = new THREE.Color(hex);
  const n = geometry.getAttribute('position').count;
  const data = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) data.set([colour.r, colour.g, colour.b], i * 3);
  geometry.setAttribute('color', new THREE.BufferAttribute(data, 3));
  return geometry;
}

/** Joins the parts into one geometry and lets the parts go. */
export function merge(trash: Trash, parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const flat = parts.map((p) => {
    if (!p.index) return p;
    const copy = p.toNonIndexed();
    p.dispose();
    return copy;
  });
  const merged = trash.keep(mergeGeometries(flat)!);
  for (const part of flat) part.dispose();
  return merged;
}


type Skin = [colour: string, paint: number, rough: number, metal: number];
const PAINT: Skin = ['#ffffff', 1, 0.3, 0.45];
const GLASS: Skin = ['#1a2430', 0, 0.05, 0.85];
const TRIM: Skin = ['#111215', 0, 0.9, 0];
const CHROME: Skin = ['#8f969e', 0, 0.3, 0.9];
const DARK: Skin = ['#07080a', 0, 0.95, 0];

const tone = new THREE.Color();

/** Fills the colour, surface and lamp attributes of a part. */
function skin(geometry: THREE.BufferGeometry, [hex, paint, rough, metal]: Skin, lamp = 0): THREE.BufferGeometry {
  const n = geometry.getAttribute('position').count;
  tone.set(hex);
  const colour = new Float32Array(n * 3);
  const surf = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    colour.set([tone.r, tone.g, tone.b], i * 3);
    surf.set([paint, rough, metal], i * 3);
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colour, 3));
  geometry.setAttribute('surf', new THREE.BufferAttribute(surf, 3));
  geometry.setAttribute('lamp', new THREE.BufferAttribute(new Float32Array(n).fill(lamp), 1));
  geometry.deleteAttribute('uv');
  return geometry;
}

const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, s: Skin, lamp = 0, tiltZ = 0) => {
  const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
  if (tiltZ) g.rotateZ(tiltZ);
  return skin(g.translate(x, y, z), s, lamp);
};

/** Straight lines through [x, value] points. */
type Line = [x: number, value: number][];
const along = (line: Line, x: number) => {
  if (x <= line[0][0]) return line[0][1];
  for (let i = 1; i < line.length; i++) {
    const [x1, v1] = line[i];
    if (x <= x1) {
      const [x0, v0] = line[i - 1];
      return v0 + ((v1 - v0) * (x - x0)) / (x1 - x0);
    }
  }
  return line[line.length - 1][1];
};

interface Shell {
  /** Underside, belt (the lower edge of the windows), greenhouse roof and half width, along x. */
  floor: Line; belt: Line; roof: Line; width: Line;
  /** Half width at the top of the windows. */
  roofWidth: number;
  /** Stretches of x that are glass in the sides; the sloping ones also across the top. */
  cab: [number, number][];
  screens: [number, number][];
  pillars: [number, number][];
  axles: number[];
  wheel: number;
  /** Beyond these x the lower body is a bumper. */
  bumpers: [number, number];
  crown: number;
  glass?: Skin;
  windowLamp?: number;
  /** Behind this x the sides stand upright, as on a van body or a bus. */
  upright?: number;
}

/** A smooth line through the same points that never swings past them. */
const curved = (points: Line, x: number) => {
  // Two points at one x would give a slope of nothing over nothing.
  const line = points.filter((p, i) => i === 0 || p[0] - points[i - 1][0] > 1e-6);
  const last = line.length - 1;
  if (x <= line[0][0]) return line[0][1];
  if (x >= line[last][0]) return line[last][1];
  let i = 0;
  while (x > line[i + 1][0]) i++;
  const rise = (j: number) => (line[j + 1][1] - line[j][1]) / (line[j + 1][0] - line[j][0]);
  const slope = (j: number) => {
    if (j === 0) return rise(0);
    if (j === last) return rise(last - 1);
    const a = rise(j - 1);
    const b = rise(j);
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  };
  const [x0, v0] = line[i];
  const [x1, v1] = line[i + 1];
  const h = x1 - x0;
  const t = (x - x0) / h;
  const u = t - 1;
  return (1 + 2 * t) * u * u * v0 + t * t * (3 - 2 * t) * v1 + h * t * u * (u * slope(i) + t * slope(i + 1));
};

/** How finely each stretch of a ring is divided, from the underside to the middle of the top. */
const FINE = [1, 1, 2, 2, 1, 2, 2, 3];
/** The points of a ring that are kept far away. */
const COARSE = [0, 1, 3, 4, 6, 8];

/** What a patch of the nose (facing 1) or tail (-1) is made of: a height on the ring and a share of its width. */
type Face = (facing: number, t: number, f: number) => [Skin, number];
/** How far the middle of a car's nose and tail stands out past its corners. */
const BOW = 0.07;
/** Heights and shares of the width where the patches of a car's ends change. */
const FACE_ROWS = [0, 1, 2, 2.5, 3, 3.5, 4, 4.5, 5, 6, 7, 8];
const FACE_COLUMNS = [-1, -0.86, -0.5, -0.42, 0, 0.42, 0.5, 0.86, 1];

/** The body: rings of points from the middle of the underside round one side to the middle of the top. */
function shell(c: Shell, detail: boolean, face?: Face): THREE.BufferGeometry[] {
  const lines = [c.floor, c.belt, c.roof, c.width];
  const cuts = new Set<number>(lines.flatMap((l) => l.map((p) => p[0])));
  for (const [a, b] of [...c.cab, ...c.screens, ...c.pillars]) cuts.add(a).add(b);
  cuts.add(c.bumpers[0]).add(c.bumpers[1]);
  const arch = c.wheel + 0.07;
  const curve = detail ? 6 : 2;
  for (const axle of c.axles) {
    for (let i = 0; i <= curve; i++) cuts.add(axle - arch * Math.cos((Math.PI * i) / curve));
  }
  const first = c.belt[0][0];
  const last = c.belt[c.belt.length - 1][0];
  if (detail) cuts.add(first + 0.04).add(last - 0.04);
  const apart = detail ? 0.075 : 0.2;
  const xs = [...cuts].filter((x) => x >= first && x <= last).sort((p, q) => p - q)
    .reduce((kept: number[], x) => {
      const before = kept[kept.length - 1];
      if (before === undefined || x - before > (x > last - 0.1 || x < first + 0.1 ? 0.03 : apart)) kept.push(x);
      else if (x === last) kept[kept.length - 1] = x;
      return kept;
    }, []);
  const within = (spans: [number, number][], x: number) => spans.some(([a, b]) => x > a && x < b);
  const value = detail ? curved : along;

  // The nine points that give the ring its shape.
  const corners = (x: number): [number, number][] => {
    let low = value(c.floor, x);
    for (const axle of c.axles) {
      const d = Math.abs(x - axle);
      if (d < arch) low = Math.max(low, c.wheel + Math.sqrt(arch * arch - d * d));
    }
    const belt = value(c.belt, x);
    // Outside the greenhouse the top lies on the belt, so that bonnet and boot fall with the sides.
    const under = x >= c.roof[0][0] && x <= c.roof[c.roof.length - 1][0];
    const roof = Math.max(belt + 0.05, under ? value(c.roof, x) : belt);
    const w = value(c.width, x);
    // How far the greenhouse has risen: none on bonnet and boot, so the top closes over flat.
    const up = Math.min(1, (roof - belt) / 0.4);
    const upright = x < (c.upright ?? -Infinity);
    const sill = upright ? w * 0.995 : w * 0.9;
    const top = upright ? w * 0.975 : w * 0.82 + (Math.min(c.roofWidth, w * 0.86) - w * 0.82) * up;
    // Never under the window line, or bonnet and boot would have a ledge along their edges.
    const eave = Math.max(belt + 0.042, roof - 0.055);
    const mid = Math.max(low + 0.14, (low + belt) / 2);
    return [
      [low, 0], [low, w * 0.88], [Math.min(low + 0.13, mid - 0.01), w * 0.975], [mid, w], [belt, upright ? w : w * 0.955],
      [belt + 0.035, sill], [eave, top + 0.02], [Math.max(roof, eave + 0.012), top - 0.07], [Math.max(roof, eave) + c.crown, 0],
    ];
  };
  // Where the ring's points are: with `detail` rounded between its corners.
  const places = detail ? FINE.flatMap((n, k) => Array.from({ length: n }, (_, i) => k + i / n)).concat(8) : COARSE;
  const ring = (x: number): [number, number][] => {
    const p = corners(x);
    if (!detail) return places.map((k) => p[k]);
    const spline = new THREE.CatmullRomCurve3(
      [[p[1][0], -p[1][1]], ...p, [p[7][0], -p[7][1]]].map(([y, z]) => new THREE.Vector3(0, y, z)), false, 'centripetal');
    const at = new THREE.Vector3();
    // The flat sides of a van or a bus stay flat, or what is fixed on them would sink into them.
    const flat = x < (c.upright ?? -Infinity);
    return places.map((t) => {
      if (Number.isInteger(t)) return p[t];
      const k = Math.floor(t);
      if (flat && k >= 2 && k <= 5) return [p[k][0] + (p[k + 1][0] - p[k][0]) * (t - k), p[k][1] + (p[k + 1][1] - p[k][1]) * (t - k)];
      spline.getPoint((t + 1) / (spline.points.length - 1), at);
      return [at.y, at.z];
    });
  };

  const glass = c.glass ?? GLASS;
  const groups = new Map<string, { skin: Skin; lamp: number; at: number[] }>();
  const put = (s: Skin, lamp: number, ...points: number[][]) => {
    const key = `${s.join()}:${lamp}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { skin: s, lamp, at: [] }));
    for (const p of points) g.at.push(...p);
  };

  const rings = xs.map(ring);
  for (let i = 0; i + 1 < xs.length; i++) {
    const x0 = xs[i];
    const x1 = xs[i + 1];
    const x = (x0 + x1) / 2;
    const cab = within(c.cab, x);
    const screen = within(c.screens, x);
    const pillar = within(c.pillars, x);
    const bumper = x < c.bumpers[0] || x > c.bumpers[1];
    for (let j = 0; j + 1 < places.length; j++) {
      // Which stretch of the ring this is; far away one face stands for two of them.
      const k = detail ? Math.floor(places[j]) : [0, 2, 3, 5, 7][j];
      let s = PAINT;
      let lamp = 0;
      if (k === 0) s = DARK;
      else if (k === 1 || (k === 2 && bumper)) s = TRIM;
      else if (k === 4 && (cab || screen)) s = TRIM;
      else if (k === 5 && pillar) s = TRIM;
      else if (k === 5 && (cab || screen)) {
        s = glass;
        lamp = c.windowLamp ?? 0;
      } else if (k === 7 && screen) s = GLASS;
      for (const side of [1, -1]) {
        const at = (station: number, p: number) => {
          const [y, z] = rings[station][p];
          return [xs[station], y, z * side];
        };
        const [a, b, d, e] = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
        if (side > 0) put(s, lamp, a, b, d, a, d, e);
        else put(s, lamp, a, d, b, a, e, d);
      }
    }
  }
  // Nose and tail.
  for (const [station, facing] of [[0, -1], [xs.length - 1, 1]]) {
    const end = rings[station];
    if (face && detail) {
      // A grid bowed forward in the middle, so that lamps and grille are part of the surface.
      const point = (t: number, f: number) => {
        let j = 0;
        while (j + 2 < places.length && places[j + 1] < t) j++;
        const share = (t - places[j]) / (places[j + 1] - places[j]);
        const y = end[j][0] + (end[j + 1][0] - end[j][0]) * share;
        const z = end[j][1] + (end[j + 1][1] - end[j][1]) * share;
        return [xs[station] + facing * BOW * (1 - f * f), y, z * f];
      };
      const rows = [...new Set([...FACE_ROWS, ...places.filter((t) => t > 4)])].sort((p, q) => p - q);
      for (let r = 0; r + 1 < rows.length; r++) {
        for (let k = 0; k + 1 < FACE_COLUMNS.length; k++) {
          const [f0, f1, t0, t1] = [FACE_COLUMNS[k], FACE_COLUMNS[k + 1], rows[r], rows[r + 1]];
          const [a, b, d, e] = [point(t0, f0), point(t0, f1), point(t1, f1), point(t1, f0)];
          const [s, lamp] = face(facing, (t0 + t1) / 2, Math.abs(f0 + f1) / 2);
          if (facing > 0) put(s, lamp, a, e, d, a, d, b);
          else put(s, lamp, a, b, d, a, d, e);
        }
      }
      continue;
    }
    const outline = [
      ...end.map(([y, z]) => [xs[station], y, z]),
      ...end.slice(1, -1).reverse().map(([y, z]) => [xs[station], y, -z]),
    ];
    const [belt, mid] = [corners(xs[station])[4][0], corners(xs[station])[3][0]];
    const middle = [xs[station], belt - 0.15, 0];
    for (let i = 0; i < outline.length; i++) {
      const p = outline[i];
      const q = outline[(i + 1) % outline.length];
      const low = (p[1] + q[1]) / 2 < mid - 0.02;
      if (facing > 0) put(low ? TRIM : PAINT, 0, middle, q, p);
      else put(low ? TRIM : PAINT, 0, middle, p, q);
    }
  }
  return [...groups.values()].map((g) => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(g.at, 3));
    geometry.computeVertexNormals();
    return skin(geometry, g.skin, g.lamp);
  });
}

/** Joins the parts and smooths the normals where the surface turns gently. */
function body(trash: Trash, parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const whole = mergeGeometries(parts)!;
  for (const part of parts) part.dispose();
  const smooth = toCreasedNormals(whole, (50 * Math.PI) / 180);
  if (smooth !== whole) whole.dispose();
  return trash.keep(smooth);
}

const HEADLAMP: Skin = ['#b9c4ce', 0, 0.08, 0.6];
const TAILLAMP: Skin = ['#6e1512', 0, 0.2, 0.2];
const PLATE: Skin = ['#cfd3d6', 0, 0.4, 0.1];

/** Lamps, number plates and grille on nose and tail of a van or a bus; far away the lamps alone. */
function ends(nose: number, tail: number, noseY: number, tailY: number, half: number, detail: boolean): THREE.BufferGeometry[] {
  const lampZ = half - 0.19;
  const lamps = [-lampZ, lampZ].flatMap((z) => [
    box(nose - 0.015, noseY, z, 0.05, 0.085, 0.3, HEADLAMP, 1),
    box(tail + 0.015, tailY, z, 0.05, 0.13, 0.3, TAILLAMP, 2),
  ]);
  if (!detail) return lamps;
  return [
    ...lamps,
    ...[-lampZ, lampZ].map((z) => box(nose - 0.03, noseY, z, 0.07, 0.135, 0.37, TRIM)),
    box(nose - 0.01, noseY - 0.06, 0, 0.05, 0.17, half * 0.85, DARK),
    box(nose + 0.012, noseY - 0.01, 0, 0.012, 0.022, half * 0.8, CHROME),
    box(nose - 0.005, noseY - 0.24, 0, 0.05, 0.11, 0.42, PLATE),
    box(tail + 0.005, tailY - 0.2, 0, 0.05, 0.11, 0.42, PLATE),
  ];
}

/** A car's ends: a lamp in a dark surround on each corner, a grille between them at the front. */
const carFace: Face = (facing, t, f) => {
  const lamp = t > 3 && t < 4 && f > 0.5 && f < 0.86;
  if (lamp) return facing > 0 ? [HEADLAMP, 1] : [TAILLAMP, 2];
  if (f > 0.42 && t > 2.5 && t < 4.5) return [TRIM, 0];
  if (facing > 0 && f < 0.42 && t > 2 && t < 4) return [DARK, 0];
  return [t < 2.5 ? TRIM : PAINT, 0];
};

/** Mirrors: a rounded housing with its glass to the back, on a short arm from the foot of the window. */
const mirrors = (x: number, y: number, half: number) => [-1, 1].flatMap((side) => {
  const housing = new THREE.SphereGeometry(1, 8, 5).toNonIndexed();
  const at = housing.getAttribute('position');
  // Flat behind, where the glass is.
  for (let i = 0; i < at.count; i++) if (at.getX(i) < -0.45) at.setX(i, -0.45);
  housing.scale(0.085, 0.068, 0.11).computeVertexNormals();
  const pane = new THREE.CircleGeometry(1, 8).toNonIndexed().rotateY(-Math.PI / 2).scale(1, 0.052, 0.088);
  const z = side * (half + 0.085);
  return [
    skin(housing.translate(x, y, z), PAINT),
    skin(pane.translate(x - 0.041, y, z), GLASS),
    // The arm reaches in to the body, which is narrower up here than at its widest.
    box(x + 0.01, y - 0.055, side * (half - 0.055), 0.07, 0.035, 0.25, TRIM),
  ];
});

/** Door handles. */
const handles = (xs: number[], y: number, half: number) =>
  xs.flatMap((x) => [-1, 1].map((side) => box(x, y, side * (half - 0.004), 0.17, 0.03, 0.02, CHROME)));

/** The dark wheel wells, or one would look through the arches to the other side. */
const wells = (axles: number[], wheel: number, half: number) =>
  axles.map((x) => box(x, wheel + 0.12, 0, (wheel + 0.07) * 1.9, wheel * 1.6, (half - 0.3) * 2, DARK));

export interface VehicleModel {
  near: THREE.BufferGeometry;
  far: THREE.BufferGeometry;
  length: number;
  width: number;
  /** Distance from the middle to the front and rear axle, half the track and the wheel's radius. */
  axles: [front: number, rear: number];
  track: number;
  wheel: number;
}

export type VehicleKind = 'sedan' | 'hatch' | 'suv' | 'taxi' | 'ambulance' | 'bus';

function car(trash: Trash, kind: 'sedan' | 'hatch' | 'suv' | 'taxi'): VehicleModel {
  const suv = kind === 'suv';
  const hatch = kind === 'hatch';
  const length = hatch ? 4.1 : suv ? 4.6 : 4.5;
  const width = suv ? 1.92 : hatch ? 1.78 : 1.82;
  const half = width / 2;
  const nose = length / 2;
  const tail = -nose;
  const wheel = suv ? 0.37 : 0.33;
  const axles = [nose - 0.82, tail + (hatch ? 0.66 : 0.86)];
  const belt = suv ? 1.12 : 0.96;
  const top = suv ? 1.74 : hatch ? 1.5 : 1.44;
  // The greenhouse: foot of the rear window, rear and front end of the roof, foot of the windscreen.
  const [g0, g1, g2, g3] = suv
    ? [tail + 0.08, tail + 0.5, 0.42, 1.12] : hatch
    ? [tail + 0.12, tail + 0.75, 0.3, 1.08] : [-1.55, -0.92, 0.3, 1.15];
  const c: Shell = {
    floor: [[tail, 0.44], [tail + 0.25, 0.27], [nose - 0.3, 0.25], [nose, 0.36]],
    belt: [
      [tail, belt - 0.16], [tail + 0.12, belt + 0.02], [g0, belt + 0.05], [g3, belt], [nose - 0.45, belt - 0.12],
      [nose - 0.16, belt - 0.19], [nose - 0.05, belt - 0.26], [nose, belt - 0.36],
    ],
    roof: [
      [g0, belt], [(g0 + g1) / 2, (belt + top) / 2 + 0.07], [g1, top - 0.04], [-0.3, top + 0.02], [g2, top - 0.05],
      [(g2 + g3) / 2 + 0.04, (belt + top) / 2 + 0.02], [g3, belt],
    ],
    width: [[tail, half - 0.2], [tail + 0.12, half - 0.08], [tail + 0.55, half], [nose - 0.6, half], [nose - 0.22, half - 0.07], [nose - 0.07, half - 0.15], [nose, half - 0.27]],
    roofWidth: half - 0.26,
    cab: [[g1, g2]],
    screens: [[g0, g1], [g2, g3]],
    pillars: suv || hatch ? [[-0.33, -0.21], [g1, g1 + 0.2]] : [[-0.33, -0.21]],
    axles, wheel,
    bumpers: [tail + 0.34, nose - 0.34],
    crown: 0.035,
  };
  const extra = (detail: boolean) => [
    ...wells(axles, wheel, half),
    ...(detail
      ? [
        ...mirrors(g3 - 0.12, belt + 0.11, half), ...handles([-0.62, 0.42], belt - 0.09, half),
        box(nose + BOW, belt - 0.57, 0, 0.02, 0.1, 0.42, PLATE),
        box(tail - BOW, belt - 0.32, 0, 0.02, 0.11, 0.42, PLATE),
      ]
      : [-1, 1].flatMap((side) => [
        box(nose - 0.01, belt - 0.31, side * (half - 0.41), 0.04, 0.09, 0.2, HEADLAMP, 1),
        box(tail + 0.01, belt - 0.12, side * (half - 0.36), 0.04, 0.12, 0.22, TAILLAMP, 2),
      ])),
    ...(kind === 'taxi'
      ? [box(-0.3, top + 0.1, 0, 0.3, 0.05, 0.62, TRIM), box(-0.3, top + 0.19, 0, 0.22, 0.14, 0.52, ['#efe2bd', 0, 0.4, 0], 5),
        ...(detail ? [-1, 1].map((side) => box(-0.1, belt - 0.2, side * (half - 0.001), 1.5, 0.09, 0.012, TRIM)) : [])]
      : []),
  ];
  return {
    near: body(trash, [...shell(c, true, carFace), ...extra(true)]),
    far: body(trash, [...shell(c, false), ...extra(false)]),
    length, width, wheel, axles: [axles[0], axles[1]], track: half - 0.17,
  };
}

/** A van cab with a box body behind it, with the stripe, the crosses and the blue lights. */
function ambulance(trash: Trash): VehicleModel {
  const wheel = 0.38;
  const axles = [1.75, -1.45];
  const c: Shell = {
    floor: [[-2.7, 0.52], [-2.4, 0.42], [2.4, 0.4], [2.7, 0.52]],
    belt: [[-2.7, 1.3], [0.85, 1.3], [2.15, 1.34], [2.55, 1.1], [2.7, 0.8]],
    roof: [[-2.7, 2.55], [-2.62, 2.66], [0.8, 2.66], [0.92, 2.2], [1.6, 2.14], [2.2, 1.36]],
    width: [[-2.7, 1.06], [-2.55, 1.13], [0.85, 1.13], [0.95, 1.04], [2.2, 1.02], [2.55, 0.96], [2.7, 0.8]],
    roofWidth: 0.98,
    cab: [[1.05, 1.6]],
    screens: [[1.6, 2.2]],
    pillars: [],
    axles, wheel,
    bumpers: [-2.45, 2.4],
    crown: 0.05,
    upright: 0.9,
  };
  const red: Skin = ['#a4342c', 0, 0.4, 0.1];
  const extra = (detail: boolean) => [
    ...wells(axles, wheel, 1.13),
    ...ends(2.7, -2.7, 0.72, 0.95, 0.95, detail),
    ...[-1, 1].flatMap((side) => [
      box(-0.9, 1.34, side * 1.128, 3.5, 0.2, 0.02, red),
      box(1.72, 1.22, side * 1.022, 1.5, 0.16, 0.02, red),
      box(-0.9, 1.95, side * 1.128, 0.19, 0.6, 0.015, red),
      box(-0.9, 1.95, side * 1.129, 0.6, 0.19, 0.015, red),
      ...(detail ? [-2.3, 0.45].map((x) => box(x, 2.5, side * 1.12, 0.26, 0.12, 0.04, ['#274f93', 0, 0.2, 0.2], 3)) : []),
    ]),
    // Rear doors with their windows, and the light bar over the cab.
    ...(detail ? [box(-2.71, 1.55, 0, 0.02, 1.85, 0.03, TRIM), box(1.25, 2.24, 0, 0.3, 0.06, 1.5, TRIM)] : []),
    box(-2.715, 2.0, -0.42, 0.02, 0.45, 0.55, GLASS), box(-2.715, 2.0, 0.42, 0.02, 0.45, 0.55, GLASS),
    box(1.25, 2.33, -0.5, 0.26, 0.13, 0.46, ['#2d5fb8', 0, 0.2, 0.2], 3),
    box(1.25, 2.33, 0.5, 0.26, 0.13, 0.46, ['#2d5fb8', 0, 0.2, 0.2], 3),
    ...(detail ? [box(2.705, 0.92, 0, 0.02, 0.08, 0.5, ['#2d5fb8', 0, 0.2, 0.2], 3)] : []),
    ...(detail ? [...mirrors(2.05, 1.5, 1.04), ...handles([1.15], 1.18, 1.04)] : []),
  ];
  return {
    near: body(trash, [...shell(c, true), ...extra(true)]),
    far: body(trash, [...shell(c, false), ...extra(false)]),
    length: 5.4, width: 2.26, wheel, axles: [axles[0], axles[1]], track: 0.96,
  };
}

/** A town bus with its windows lit. */
function bus(trash: Trash): VehicleModel {
  const wheel = 0.48;
  const axles = [3.6, -3];
  const posts: [number, number][] = [-3.9, -2.55, -1.2, 0.15, 1.5, 2.85, 4.2].map((x) => [x, x + 0.13]);
  const c: Shell = {
    floor: [[-5.5, 0.55], [-5.2, 0.38], [5.3, 0.38], [5.5, 0.5]],
    belt: [[-5.5, 1.25], [-5.3, 1.35], [5.3, 1.35], [5.5, 1.25]],
    roof: [[-5.5, 2.75], [-5.25, 3], [5.1, 3], [5.5, 2.7]],
    width: [[-5.5, 1.1], [-5.25, 1.25], [5.2, 1.25], [5.5, 1.1]],
    roofWidth: 1.2,
    cab: [[-5.1, 5.3]],
    screens: [],
    pillars: posts,
    axles, wheel,
    bumpers: [-5.2, 5.2],
    crown: 0.08,
    glass: ['#2b2a2a', 0, 0.08, 0.6],
    windowLamp: 4,
    upright: Infinity,
  };
  const extra = (detail: boolean) => [
    ...wells(axles, wheel, 1.25),
    ...ends(5.5, -5.5, 0.82, 1.0, 1.02, detail),
    box(5.5, 1.85, 0, 0.03, 1.35, 1.95, GLASS),
    box(5.51, 2.67, 0, 0.03, 0.22, 1.5, ['#d08a2c', 0, 0.5, 0], 5),
    box(-5.5, 2.05, 0, 0.03, 0.8, 1.9, GLASS),
    // Two doors on the side of the pavement.
    ...[4.55, -0.55].flatMap((x) => [
      box(x, 1.45, 1.254, 1.05, 2.15, 0.02, TRIM),
      box(x - 0.25, 1.55, 1.266, 0.42, 1.8, 0.012, ['#4d4435', 0, 0.08, 0.5], 4),
      box(x + 0.25, 1.55, 1.266, 0.42, 1.8, 0.012, ['#4d4435', 0, 0.08, 0.5], 4),
    ]),
    // The people in their seats, soft dark shapes against the lit windows.
    ...(detail ? [-4.55, -3.4, -2.9, -2.05, -0.75, 0.7, 1.95, 2.5, 3.35] : []).flatMap((x, i) => [-1, 1].flatMap((side) => {
      const flat = (r: number, sx: number, sy: number, y: number, dx: number, arc = Math.PI * 2) => {
        const g = new THREE.CircleGeometry(r, 9, 0, arc).toNonIndexed().scale(sx, sy, 1);
        if (side < 0) g.rotateY(Math.PI);
        return skin(g.translate(x + dx, y, side * 1.251), ['#54422e', 0, 0.9, 0]);
      };
      // Shoulders, and above them a head.
      return [flat(0.27, 1, 1, 1.385, 0, Math.PI), ...(i % 4 === 2 ? [] : [flat(0.11, 1, 1.15, 1.72 + (i % 3) * 0.03, 0.03)])];
    })),
    box(-1, 3.15, 0, 3.2, 0.24, 1.6, ['#b9bec3', 0, 0.6, 0.2]),
    ...[-1, 1].map((side) => box(0, 0.98, side * 1.252, 10.4, 0.09, 0.012, ['#c8ccd0', 0, 0.3, 0.6])),
    ...(detail ? mirrors(5.35, 2.2, 1.2) : []),
  ];
  return {
    near: body(trash, [...shell(c, true), ...extra(true)]),
    far: body(trash, [...shell(c, false), ...extra(false)]),
    length: 11, width: 2.5, wheel, axles: [axles[0], axles[1]], track: 1.08,
  };
}

export function makeVehicles(trash: Trash): Record<VehicleKind, VehicleModel> {
  return {
    sedan: car(trash, 'sedan'), hatch: car(trash, 'hatch'), suv: car(trash, 'suv'), taxi: car(trash, 'taxi'),
    ambulance: ambulance(trash), bus: bus(trash),
  };
}

/**
 * One wheel of radius 1 with its face towards +z: tyre, rim and five spokes, so that its turning is
 * seen. Far away just the tyre and the bright rim.
 */
export function makeWheel(trash: Trash, detail = true): THREE.BufferGeometry {
  const rubber: Skin = ['#111214', 0, 0.9, 0];
  const rim: Skin = ['#a8adb3', 0, 0.35, 0.85];
  const flat = (g: THREE.BufferGeometry) => (g.index ? g.toNonIndexed() : g);
  const face = (g: THREE.BufferGeometry, z: number) => flat(g).translate(0, 0, z);
  const round = detail ? 14 : 8;
  const parts = [
    skin(flat(new THREE.CylinderGeometry(1, 1, 0.6, round, 1, true).rotateX(Math.PI / 2)), rubber),
    ...(detail
      ? [
        skin(face(new THREE.RingGeometry(0.66, 1, round), 0.3), rubber),
        skin(face(new THREE.CircleGeometry(0.66, round), 0.22), ['#26282c', 0, 0.6, 0.5]),
        skin(face(new THREE.RingGeometry(0.56, 0.67, round), 0.305), rim),
        skin(face(new THREE.CircleGeometry(0.17, 8), 0.31), rim),
        ...[0, 1, 2, 3, 4].map((i) =>
          skin(face(new THREE.PlaneGeometry(0.13, 0.46).translate(0, 0.37, 0).rotateZ((i * Math.PI * 2) / 5), 0.302), rim)),
      ]
      : [skin(face(new THREE.CircleGeometry(1, 8), 0.3), rubber), skin(face(new THREE.CircleGeometry(0.6, 6), 0.31), rim)]),
  ];
  return body(trash, parts);
}
