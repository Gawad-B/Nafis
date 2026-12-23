// Every surface texture, painted in code: nothing is downloaded. Each one is a small tileable image
// with three things in its three channels, so one lookup is enough in the shader:
//   red   = how light the surface is here (half = unchanged)
//   green = height, for a little relief under the light
//   blue  = how rough it is here (half = unchanged)
import * as THREE from 'three';
import { hash01 } from './colours';
import type { Trash } from './kit';

const SIZE = 256;

/** Random numbers looked up rather than computed: the textures are painted while the user waits. */
const RANDOM = Float32Array.from({ length: 65536 }, (_, i) => hash01(i));
const random = (i: number) => RANDOM[i & 65535];

/** Smooth noise that repeats every `px` by `py` cells, so the texture has no seam. u and v are 0..1. */
function noise(u: number, v: number, px: number, py: number, seed: number): number {
  const x = u * px;
  const y = v * py;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const at = (i: number, j: number) => random(seed + (i % px) + (j % py) * 977);
  const top = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * sx;
  const bottom = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * sx;
  return top + (bottom - top) * sy;
}

/** Three octaves, centred on zero (about -0.5..0.5). */
const fbm = (u: number, v: number, p: number, seed: number) =>
  noise(u, v, p, p, seed) * 0.57 + noise(u, v, p * 2, p * 2, seed + 31) * 0.29 + noise(u, v, p * 4, p * 4, seed + 67) * 0.14 - 0.5;

/** 1 on a joint line of width `w` at the start of each cell, else 0. */
const joint = (t: number, w: number) => (t - Math.floor(t) < w ? 1 : 0);

type Paint = (u: number, v: number, grain: number) => [light: number, height: number, rough: number];

function make(trash: Trash, paint: Paint): THREE.DataTexture {
  const data = new Uint8Array(SIZE * SIZE * 4);
  const byte = (x: number) => Math.max(0, Math.min(255, Math.round(x * 255)));
  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) {
      const [light, height, rough] = paint(i / SIZE, j / SIZE, random(i + j * 263) - 0.5);
      data.set([byte(light / 2), byte(height), byte(rough / 2), 255], (j * SIZE + i) * 4);
    }
  }
  const texture = trash.keep(new THREE.DataTexture(data, SIZE, SIZE));
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

/** The size in metres that one copy of each texture covers, across and up. */
export const TILE = {
  concrete: [3, 2.1], stone: [2.4, 0.9], paint: [2.4, 2.4], metal: [1.5, 1.5], gravel: [2.5, 2.5],
  asphalt: [7, 7], paving: [2.4, 2.4], grass: [11, 11], vinyl: [3, 3], wood: [1.4, 1.4], linen: [0.9, 0.9],
} as const;

export type SurfaceName = keyof typeof TILE;

const PAINTERS: Record<SurfaceName, Paint> = {
  // Precast panels: a joint round each, fine speckle and faint rain streaks.
  concrete: (u, v, g) => {
    const line = Math.max(joint(u, 0.008), joint(v, 0.012));
    const streak = (noise(u, v, 48, 3, 5) - 0.5) * noise(u, v, 6, 2, 9);
    return [1 + fbm(u, v, 5, 11) * 0.16 + g * 0.07 + streak * 0.2 - line * 0.28, 0.6 - line * 0.5 + g * 0.06, 1 + g * 0.1];
  },
  // Sawn stone in courses, each block a slightly different shade.
  stone: (u, v, g) => {
    const row = Math.floor(v * 2);
    const x = u * 2 + row * 0.5;
    const block = hash01(row * 7 + (Math.floor(x) % 2) * 13);
    const line = Math.max(joint(x, 0.012), joint(v * 2, 0.035));
    return [0.9 + block * 0.2 + fbm(u, v, 8, 3) * 0.3 + g * 0.1 - line * 0.3, 0.6 - line * 0.5 + fbm(u, v, 16, 4) * 0.2, 1 - block * 0.1];
  },
  paint: (u, v, g) => [1 + fbm(u, v, 4, 21) * 0.05 + g * 0.025, 0.5 + g * 0.03, 1 + g * 0.08],
  metal: (u, v, g) => {
    const brush = noise(u, v, 4, 128, 41) - 0.5;
    return [1 + brush * 0.12 + g * 0.04, 0.5 + brush * 0.04, 1 + brush * 0.5];
  },
  gravel: (u, v, g) => {
    const stone = noise(u, v, 90, 90, 51);
    return [0.7 + stone * 0.6 + fbm(u, v, 4, 53) * 0.3 + g * 0.2, stone, 1];
  },
  // Worn asphalt: aggregate, darker patched areas and a few cracks.
  asphalt: (u, v, g) => {
    const patch = fbm(u, v, 3, 61);
    const crack = Math.abs(fbm(u, v, 5, 63)) < 0.006 ? 1 : 0;
    return [1 + patch * 0.35 + g * 0.3 - crack * 0.3, 0.5 + g * 0.35, 1 - patch * 0.4];
  },
  paving: (u, v, g) => {
    const line = Math.max(joint(u * 4, 0.025), joint(v * 4, 0.025));
    const slab = hash01(Math.floor(u * 4) + Math.floor(v * 4) * 5);
    return [0.94 + slab * 0.12 + fbm(u, v, 8, 71) * 0.14 + g * 0.1 - line * 0.22, 0.6 - line * 0.5 + g * 0.08, 1];
  },
  grass: (u, v, g) => {
    const clump = fbm(u, v, 14, 81);
    return [1 + clump * 0.2 + fbm(u, v, 3, 83) * 0.12 + g * 0.14, 0.5 + clump * 0.3 + g * 0.2, 1];
  },
  // Sheet vinyl with welded seams and a soft, uneven sheen.
  vinyl: (u, v, g) => {
    const seam = joint(u * 2, 0.006);
    return [1 + fbm(u, v, 6, 91) * 0.13 + g * 0.11 - seam * 0.14, 0.5 - seam * 0.2, 1 + fbm(u, v, 3, 93) * 0.7];
  },
  wood: (u, v, g) => {
    const wave = noise(u, v, 3, 6, 101) * 0.6;
    const ring = noise((u + wave * 0.05) % 1, v, 2, 40, 103) - 0.5;
    const plank = joint(v * 6, 0.02);
    return [1 + ring * 0.35 + g * 0.06 - plank * 0.15, 0.5 + ring * 0.2 - plank * 0.3, 1 - ring * 0.3];
  },
  // Bed linen: a fine weave over soft creases.
  linen: (u, v, g) => {
    const fold = fbm((u + fbm(u, v, 3, 111) * 0.2 + 1) % 1, v, 4, 113);
    return [1 + fold * 0.22 + g * 0.08, 0.5 + fold * 0.9 + g * 0.05, 1];
  },
};

/** Paints a texture the first time it is asked for. */
export function makeTextures(trash: Trash): (name: SurfaceName) => THREE.DataTexture {
  const cache = new Map<SurfaceName, THREE.DataTexture>();
  return (name) => {
    let texture = cache.get(name);
    if (!texture) {
      texture = make(trash, PAINTERS[name]);
      cache.set(name, texture);
    }
    return texture;
  };
}
export type TextureOf = ReturnType<typeof makeTextures>;

/** Soft noise for the clouds. */
export function cloudTexture(trash: Trash): THREE.DataTexture {
  return make(trash, (u, v) => {
    const c = noise(u, v, 4, 4, 201) * 0.5 + noise(u, v, 8, 8, 203) * 0.26 + noise(u, v, 16, 16, 205) * 0.14 + noise(u, v, 32, 32, 207) * 0.1;
    return [c * 2, c, 1];
  });
}

/** A soft rounded rectangle, the contact shadow under furniture, beds and cars. */
export function shadowTexture(trash: Trash): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const g = canvas.getContext('2d')!;
  // Draw the shape far off the canvas and keep only its blurred shadow.
  g.shadowColor = 'rgba(0,0,0,1)';
  g.shadowBlur = 30;
  g.shadowOffsetX = 200;
  g.beginPath();
  g.roundRect(-200 + 24, 24, 80, 80, 14);
  g.fill();
  return trash.keep(new THREE.CanvasTexture(canvas));
}
