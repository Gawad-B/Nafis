// The soft light of a cut floor, worked out once when the scene is built, from the same boxes that are
// drawn: red says how open a spot is (walls and furniture shade what is beside and under them), green
// how much warm lamp light reaches it (lamps stay inside their own room). One picture per floor.
import * as THREE from 'three';
import type { Item, Trash } from './kit';

/** Pixels per metre. The shade is soft, so this is plenty. */
const RES = 6;
const MARGIN = 2;

export interface Lamp {
  /** The room the light stays in. */
  x0: number; z0: number; w: number; d: number;
  /** Where the lamp hangs, and how far it reaches, in metres. */
  x: number; z: number; reach: number;
}

export interface LightMap {
  texture: THREE.DataTexture;
  /** West edge, north edge, 1 / width and 1 / depth: world position to texture coordinate. */
  box: THREE.Vector4;
}

export function bakeLightMap(
  trash: Trash, bounds: { minX: number; maxX: number; minZ: number; maxZ: number }, floorTop: number,
  occluders: Item[], lamps: Lamp[],
): LightMap {
  const minX = bounds.minX - MARGIN;
  const minZ = bounds.minZ - MARGIN;
  const width = bounds.maxX - bounds.minX + MARGIN * 2;
  const depth = bounds.maxZ - bounds.minZ + MARGIN * 2;
  const w = Math.ceil(width * RES);
  const h = Math.ceil(depth * RES);
  const canvas = () => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    return g;
  };

  // Shade: every box standing near the floor, blurred twice (a broad soft pool and a tight contact).
  const open = canvas();
  open.fillStyle = '#fff';
  open.fillRect(0, 0, w, h);
  for (const [blur, grow, strength] of [[8, 0.35, 0.3], [2.5, 0.08, 0.34]]) {
    // All footprints first, then one blurred copy: a filter on every box would take seconds.
    const sharp = canvas();
    for (const it of occluders) {
      const foot = it.y - it.sy / 2 - floorTop;
      const tall = it.y + it.sy / 2 - floorTop;
      // Floors, ceiling-height things and flat markings cast nothing.
      if (foot > 0.7 || tall < 0.12 || it.sx > 40) continue;
      sharp.save();
      sharp.translate((it.x - minX) * RES, (it.z - minZ) * RES);
      sharp.rotate(-(it.ry ?? 0));
      sharp.fillStyle = `rgba(0,0,0,${strength * Math.min(1, tall / 0.9) * (1 - foot / 1.4)})`;
      const sx = (it.sx + grow * 2) * RES;
      const sz = (it.sz + grow * 2) * RES;
      sharp.fillRect(-sx / 2, -sz / 2, sx, sz);
      sharp.restore();
    }
    open.filter = `blur(${blur}px)`;
    open.drawImage(sharp.canvas, 0, 0);
  }

  const warm = canvas();
  warm.fillStyle = '#000';
  warm.fillRect(0, 0, w, h);
  warm.globalCompositeOperation = 'lighter';
  for (const lamp of lamps) {
    warm.save();
    warm.beginPath();
    warm.rect((lamp.x0 - minX) * RES, (lamp.z0 - minZ) * RES, lamp.w * RES, lamp.d * RES);
    warm.clip();
    const x = (lamp.x - minX) * RES;
    const z = (lamp.z - minZ) * RES;
    const pool = warm.createRadialGradient(x, z, 0, x, z, lamp.reach * RES);
    pool.addColorStop(0, 'rgba(255,255,255,0.95)');
    pool.addColorStop(0.4, 'rgba(255,255,255,0.5)');
    pool.addColorStop(1, 'rgba(255,255,255,0.02)');
    warm.fillStyle = pool;
    warm.fillRect((lamp.x0 - minX) * RES, (lamp.z0 - minZ) * RES, lamp.w * RES, lamp.d * RES);
    warm.restore();
  }

  const a = open.getImageData(0, 0, w, h).data;
  const b = warm.getImageData(0, 0, w, h).data;
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = a[i * 4];
    data[i * 4 + 1] = b[i * 4];
    data[i * 4 + 3] = 255;
  }
  const texture = trash.keep(new THREE.DataTexture(data, w, h));
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return { texture, box: new THREE.Vector4(minX, minZ, 1 / width, 1 / depth) };
}
