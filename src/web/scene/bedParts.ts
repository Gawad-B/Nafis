// The shapes and materials of one bed and its patient. A bed is modelled standing on y = 0, centred on
// the origin, with its head towards -z (north), so placing it, turning it or rolling it is one matrix.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { BED_SIZE } from '../../core/building';
import { MAT } from './colours';
import type { Trash } from './kit';
import { surface } from './materials';
import type { TextureOf } from './textures';
import { merge, painted } from './vehicles';

// In the bed's own frame the length runs along z; it is turned to lie along the building when placed.
const W = BED_SIZE.d;
const L = BED_SIZE.w;
/** Top of the mattress. */
const TOP = 0.57;
/** Where the blanket begins, towards the head. */
const BLANKET_HEAD = -L / 2 + 0.56;

export const BED_PARTS = ['frame', 'linen', 'blanket', 'cover', 'skin', 'hair', 'gown', 'marker', 'halo'] as const;
export type BedPart = (typeof BED_PARTS)[number];

const box = (w: number, h: number, d: number, x: number, y: number, z: number) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);
const soft = (w: number, h: number, d: number, r: number, x: number, y: number, z: number) =>
  new RoundedBoxGeometry(w, h, d, 1, r).translate(x, y, z);
const ellipsoid = (sx: number, sy: number, sz: number, x: number, y: number, z: number, around = 12, down = 8) =>
  new THREE.SphereGeometry(0.5, around, down).scale(sx, sy, sz).translate(x, y, z);

function frame(trash: Trash): THREE.BufferGeometry {
  const metal = MAT.metal;
  const board = '#cdb99c';
  const parts = [
    painted(box(W, 0.1, L, 0, 0.35, 0), metal),
    painted(soft(W + 0.1, 0.56, 0.07, 0.03, 0, 0.66, -L / 2 - 0.05), board),
    painted(box(W + 0.1, 0.36, 0.06, 0, 0.56, L / 2 + 0.05), board),
  ];
  for (const x of [-1, 1]) {
    // A side rail on two short posts.
    // Round chrome tube, so its top catches the light and its underside does not.
    parts.push(painted(new THREE.CylinderGeometry(0.028, 0.028, L * 0.52, 8).rotateX(Math.PI / 2).translate(x * (W / 2 + 0.05), 0.72, -L * 0.14), '#eef4fb'));
    for (const z of [-L * 0.38, L * 0.1]) parts.push(painted(box(0.03, 0.34, 0.03, x * (W / 2 + 0.05), 0.54, z), '#a7b4c4'));
    for (const z of [-L / 2 + 0.14, L / 2 - 0.14]) {
      parts.push(painted(box(0.07, 0.2, 0.07, x * (W / 2 - 0.09), 0.22, z), MAT.frame));
      parts.push(painted(new THREE.CylinderGeometry(0.085, 0.085, 0.06, 7).rotateZ(Math.PI / 2).translate(x * (W / 2 - 0.09), 0.085, z), '#24272b'));
    }
  }
  // The bedside monitor on its pole.
  const mx = W / 2 + 0.24;
  const mz = -L / 2 + 0.24;
  parts.push(
    painted(box(0.04, 1.2, 0.04, mx, 0.6, mz), metal),
    painted(box(0.34, 0.27, 0.07, mx, 1.24, mz), '#33383e'),
    painted(box(0.29, 0.21, 0.012, mx, 1.24, mz + 0.04), '#5f9a85'),
  );
  return merge(trash, parts);
}

/** How high the covers lie over the body at (x, z). */
function drapeHeight(x: number, z: number): number {
  const t = (z - BLANKET_HEAD) / (L / 2 - BLANKET_HEAD);
  // Chest, then two legs, then the feet.
  const rise = t < 0.42 ? 0.17 : t < 0.86 ? 0.17 - (t - 0.42) * 0.14 : t < 0.95 ? 0.15 : 0.04;
  const half = 0.25 - 0.07 * t;
  let body = rise * Math.exp(-((x / half) ** 4));
  if (t > 0.5) body *= 1 - 0.4 * Math.exp(-((x / 0.045) ** 2));
  // The arms lie beside the body, under the cover.
  if (t < 0.45) body += 0.06 * Math.exp(-(((Math.abs(x) - 0.28) / 0.055) ** 2)) * Math.min(1, (0.45 - t) * 6);
  // Loose folds, running across and slantwise.
  const crease = 0.014 * Math.sin(x * 9 + z * 13) * Math.sin(z * 7 - x * 4) + 0.008 * Math.sin(x * 25 - z * 9);
  const hang = Math.min(0.2, Math.max(0, Math.abs(x) - (W / 2 - 0.07)) * 1.6);
  return TOP + 0.022 + body + crease - hang;
}

/** A sheet lying over the body from z0 to z1, hanging a little over the sides of the mattress. */
function drape(z0: number, z1: number, across: number, along: number, lift: number): THREE.BufferGeometry {
  const sheet = new THREE.PlaneGeometry(W + 0.14, z1 - z0, across, along).rotateX(-Math.PI / 2).translate(0, 0, (z0 + z1) / 2);
  const at = sheet.getAttribute('position');
  for (let i = 0; i < at.count; i++) at.setY(i, drapeHeight(at.getX(i), at.getZ(i)) + lift);
  sheet.computeVertexNormals();
  return sheet;
}

export interface BedKit {
  geometry: Record<BedPart, THREE.BufferGeometry>;
  material: Record<BedPart, THREE.Material>;
}

export function makeBedKit(trash: Trash, tex: TextureOf): BedKit {
  const zHead = -L / 2 + 0.3;
  const geometry: Record<BedPart, THREE.BufferGeometry> = {
    frame: frame(trash),
    linen: merge(trash, [
      soft(W - 0.02, 0.17, L - 0.04, 0.06, 0, TOP - 0.085, 0),
      soft(0.66, 0.11, 0.36, 0.055, 0, TOP + 0.045, -L / 2 + 0.25),
    ]),
    blanket: trash.keep(drape(BLANKET_HEAD, L / 2 + 0.01, 14, 13, 0)),
    cover: trash.keep(soft(W + 0.05, 0.1, 0.6, 0.045, 0, TOP + 0.045, L / 2 - 0.37)),
    skin: merge(trash, [
      ellipsoid(0.19, 0.19, 0.23, 0, TOP + 0.16, zHead),
      ellipsoid(0.1, 0.09, 0.14, 0, TOP + 0.12, zHead + 0.12, 8, 6),
    ]),
    hair: trash.keep(
      new THREE.SphereGeometry(0.5, 12, 5, 0, Math.PI * 2, 0, Math.PI * 0.56)
        .rotateX(-Math.PI / 2)
        .scale(0.208, 0.21, 0.248)
        .translate(0, TOP + 0.158, zHead - 0.008),
    ),
    gown: merge(trash, [
      painted(ellipsoid(0.48, 0.17, 0.32, 0, TOP + 0.07, BLANKET_HEAD - 0.03), '#b7ccd6'),
      // The white sheet turned down over the top of the blanket.
      painted(drape(BLANKET_HEAD - 0.01, BLANKET_HEAD + 0.24, 14, 2, 0.022), '#f3f1ec'),
    ]),
    // A strip of the status colour along the top of the footboard, no wider than the board itself.
    marker: trash.keep(box(0.36, 0.035, 0.064, 0, 0.757, L / 2 + 0.05)),
    halo: trash.keep(box(W + 0.7, 0.05, L + 0.55, 0, 0.03, 0)),
  };
  const cloth = () => {
    const m = surface(trash, { map: tex('linen'), name: 'linen', matte: true, bump: 6, indoor: 'plain' });
    m.side = THREE.DoubleSide;
    return m;
  };
  // A status colour is shown as it is: no tone mapping and no warm tint.
  const status = cloth();
  status.toneMapped = false;
  const skin = surface(trash, { map: tex('paint'), name: 'paint', indoor: 'plain' });
  const vertex = surface(trash, { map: tex('paint'), name: 'paint', indoor: 'plain', vertexColors: true });
  vertex.side = THREE.DoubleSide;
  const material: Record<BedPart, THREE.Material> = {
    frame: surface(trash, { map: tex('metal'), name: 'metal', indoor: 'plain', vertexColors: true }),
    linen: surface(trash, { map: tex('linen'), name: 'linen', bump: 2, indoor: 'plain' }),
    blanket: status,
    cover: status,
    skin,
    hair: skin,
    gown: vertex,
    marker: trash.keep(new THREE.MeshBasicMaterial({ toneMapped: false })),
    halo: trash.keep(new THREE.MeshBasicMaterial({ color: '#2f9e8f', toneMapped: false })),
  };
  return { geometry, material };
}
