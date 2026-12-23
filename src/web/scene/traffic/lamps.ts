// Where the light of a vehicle's lamps lies on the ground, and what the headlight beam looks like.
// No scene needed, so it can be tested.
import * as THREE from 'three';

/** How far the headlight beam reaches from the nose, and how wide it is at its far end. */
export const BEAM = { length: 16, width: 6 };

interface Heading { x: number; z: number; a: number }

/** The middle of the headlight beam: it starts just ahead of the nose. */
export function headSpot(c: Heading, length: number): { x: number; z: number } {
  const ahead = length / 2 + 0.3 + BEAM.length / 2;
  return { x: c.x + Math.cos(c.a) * ahead, z: c.z + Math.sin(c.a) * ahead };
}

/** The middle of the red glow on the ground behind the tail. */
export function tailSpot(c: Heading, length: number): { x: number; z: number } {
  const behind = length / 2 + 0.7;
  return { x: c.x - Math.cos(c.a) * behind, z: c.z - Math.sin(c.a) * behind };
}

/**
 * A soft beam: narrow at the lamps (u = 0), widening, and fading to nothing well before the edges of
 * its square.
 */
export function beamTexture(): THREE.DataTexture {
  const w = 64;
  const h = 32;
  const data = new Uint8Array(w * h * 4).fill(255);
  const ramp = (t: number) => Math.min(1, Math.max(0, t));
  for (let j = 0; j < h; j++) {
    const across = Math.abs((j + 0.5) / h - 0.5) * 2;
    for (let i = 0; i < w; i++) {
      const u = (i + 0.5) / w;
      const spread = 0.38 + 0.5 * u;
      const side = ramp(1 - (across / spread) ** 2) ** 1.5;
      const far = ramp(u / 0.16) * (1 - u) ** 1.7;
      data[(j * w + i) * 4 + 3] = Math.round(255 * Math.min(1, side * far * 1.5));
    }
  }
  const texture = new THREE.DataTexture(data, w, h);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
