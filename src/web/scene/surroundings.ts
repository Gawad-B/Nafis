// What frames the hospital at dusk: a river behind it with the far bank's lights lying on the water,
// neighbouring brick and stone buildings with some windows lit, and the warm glow and pool of every
// street lamp. Simple shapes: they are only ever seen from a distance.
import * as THREE from 'three';
import { hash01, mix } from './colours';
import type { Bounds } from './geometry';
import { Batch } from './kit';
import type { Shapes, Trash } from './kit';
import { surface, windowGlass } from './materials';
import type { Photos } from './photo';
import { SKY_GLSL, skyUniforms } from './sky';
import type { TextureOf } from './textures';

export interface Lamp { x: number; z: number; height: number }

/** A round soft spot, for glows and pools. */
export function spot(trash: Trash): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const g = canvas.getContext('2d')!;
  const fade = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  fade.addColorStop(0, 'rgba(255,255,255,1)');
  fade.addColorStop(0.25, 'rgba(255,255,255,0.55)');
  fade.addColorStop(0.6, 'rgba(255,255,255,0.14)');
  fade.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = fade;
  g.fillRect(0, 0, 64, 64);
  return trash.keep(new THREE.CanvasTexture(canvas));
}

/** The river: a dark mirror of the sky, broken by ripples, with a long streak under each far light. */
function river(trash: Trash, sky: THREE.Texture, lights: number[], z0: number, z1: number, x0: number, x1: number): THREE.Mesh {
  const material = trash.keep(new THREE.ShaderMaterial({
    uniforms: { ...skyUniforms(sky), lights: { value: lights }, farZ: { value: z0 } },
    vertexShader: `
      varying vec3 vWorld;
      void main() {
        vec4 at = modelMatrix * vec4(position, 1.0);
        vWorld = at.xyz;
        gl_Position = projectionMatrix * viewMatrix * at;
      }`,
    fragmentShader: `${SKY_GLSL}
      uniform float lights[${lights.length}]; uniform float farZ;
      varying vec3 vWorld;
      void main() {
        vec3 ray = normalize(vWorld - cameraPosition);
        vec2 p = vWorld.xz;
        float ripple = sin(p.x * 0.31 + p.y * 0.83) * sin(p.x * 0.13 - p.y * 0.37);
        float away = vWorld.z - farZ;
        // Deep blue close by, lighter and then rosy towards the far side.
        float t = clamp(1.0 - away / 74.0, 0.0, 1.0);
        vec3 col = mix(vec3(0.012, 0.035, 0.1), vec3(0.09, 0.16, 0.32), smoothstep(0.0, 0.65, t));
        col = mix(col, vec3(0.34, 0.22, 0.25), smoothstep(0.55, 1.0, t));
        col = mix(col, dusk(reflect(ray, vec3(0.0, 1.0, 0.0))), 0.25);
        col *= 1.0 + 0.035 * ripple;
        // The town on the far bank, upside down in the water.
        float edge = 9.0 + 5.0 * sin(p.x * 0.21) * sin(p.x * 0.047 + 2.0) + 2.0 * sin(p.x * 0.9) + ripple * 1.5;
        col = mix(col, vec3(0.015, 0.025, 0.05), 0.82 * (1.0 - smoothstep(edge - 3.0, edge + 1.0, away)));
        float glow = 0.0;
        for (int i = 0; i < ${lights.length}; i++) {
          // Each its own width and reach, wavering and broken by the ripples.
          float dx = vWorld.x - lights[i] + ripple * 0.9 + 0.35 * sin(away * 0.9 + float(i) * 2.0);
          float wide = 0.5 + 1.6 * fract(float(i) * 0.61);
          glow += exp(-dx * dx * wide) * exp(-away * (0.045 + 0.07 * fract(float(i) * 0.37)))
            * (0.7 + 0.3 * sin(away * 2.3 + float(i) * 5.0));
        }
        col += vec3(0.75, 0.38, 0.13) * glow * (0.8 + 0.2 * ripple);
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }`,
  }));
  const water = new THREE.Mesh(trash.keep(new THREE.PlaneGeometry(x1 - x0, z1 - z0).rotateX(-Math.PI / 2)), material);
  water.position.set((x0 + x1) / 2, 0.02, (z0 + z1) / 2);
  return water;
}

export function buildSurroundings(
  bounds: Bounds, road: number, streetLamps: Lamp[], shapes: Shapes, trash: Trash, tex: TextureOf, photos: Photos,
): THREE.Group {
  const group = new THREE.Group();
  const cx = (bounds.minX + bounds.maxX) / 2;
  const near = bounds.minZ - 24;
  const far = near - 74;

  const brick = new Batch();
  const stone = new Batch();
  const roofs = new Batch();
  const trim = new Batch();
  const windows = new Batch();
  const bank = new Batch();
  const lamps = [...streetLamps];

  /** A building: walls, a dark roof with its plant, and rows of windows on all four sides. */
  const house = (x: number, z: number, w: number, d: number, h: number, seed: number) => {
    const walls = hash01(seed) > 0.45 ? brick : stone;
    const tint = walls === brick ? (hash01(seed + 9) > 0.5 ? '#9a9298' : '#b4a49c') : '#a9a49c';
    walls.box(x, 0, z, w, h, d, tint);
    roofs.box(x, h, z, w - 0.5, 0.15, d - 0.5, '#3e424c');
    // Some carry a set-back storey or a gable end, so the skyline is uneven.
    if (hash01(seed + 4) > 0.55) {
      walls.box(x + (hash01(seed + 6) - 0.5) * w * 0.3, h, z, w * 0.45, 2.6, d * 0.6, tint);
      roofs.box(x + (hash01(seed + 6) - 0.5) * w * 0.3, h + 2.6, z, w * 0.47, 0.15, d * 0.62, '#383b44');
    }
    if (hash01(seed + 8) > 0.5) trim.box(x + w * 0.3, h, z - d * 0.25, 1, 3.2, 0.8, '#6a5650');
    for (const [px, pz, sx, sz] of [[x, z - d / 2, w + 0.3, 0.3], [x, z + d / 2, w + 0.3, 0.3], [x - w / 2, z, 0.3, d], [x + w / 2, z, 0.3, d]]) {
      trim.box(px, h, pz, sx, 0.55, sz, '#8b8880');
    }
    for (let i = 0; i < 3; i++) {
      const k = seed * 7 + i;
      trim.box(x + (hash01(k) - 0.5) * (w - 4), h + 0.15, z + (hash01(k + 1) - 0.5) * (d - 4), 1.4 + hash01(k + 2) * 2, 0.7 + hash01(k + 3), 1.4, '#777d86');
    }
    const faces = [
      { along: w, at: (u: number) => [x - w / 2 + u, z + d / 2 + 0.03] as const, sx: 1, sz: 0 },
      { along: w, at: (u: number) => [x - w / 2 + u, z - d / 2 - 0.03] as const, sx: 1, sz: 0 },
      { along: d, at: (u: number) => [x + w / 2 + 0.03, z - d / 2 + u] as const, sx: 0, sz: 1 },
      { along: d, at: (u: number) => [x - w / 2 - 0.03, z - d / 2 + u] as const, sx: 0, sz: 1 },
    ];
    faces.forEach((face, f) => {
      for (let u = 1.7; u < face.along - 1; u += 2.6) {
        for (let y = 1.1; y < h - 1.6; y += 3.1) {
          const k = seed * 101 + f * 37 + Math.round(u * 3 + y * 17);
          const [px, pz] = face.at(u);
          const lit = hash01(k) > 0.62;
          windows.box(px, y, pz, face.sx ? 1.05 : 0.04, 1.6, face.sz ? 1.05 : 0.04,
            lit ? mix('#f79433', '#ffe0ac', hash01(k + 1)) : '#28344e');
          trim.box(px, y - 0.12, pz, face.sx ? 1.3 : 0.12, 0.12, face.sz ? 1.3 : 0.12, '#a29c91');
        }
      }
    });
  };

  // Across the road, low and at the sides, so they never stand in front of the hospital.
  house(bounds.minX - 46, road + 30, 26, 14, 9.5, 2);
  house(bounds.maxX + 44, road + 28, 30, 15, 11, 5);
  // Next door on either side.
  house(bounds.minX - 52, 6, 18, 30, 13, 8);
  house(bounds.minX - 78, -4, 22, 20, 10, 9);
  house(bounds.maxX + 48, -2, 20, 26, 12.5, 12);
  house(bounds.maxX + 76, 12, 18, 18, 9, 13);
  // The far bank: a row of the town along the water.
  let x = cx - 250;
  for (let i = 0; x < cx + 250; i++) {
    const w = 14 + hash01(i * 5) * 16;
    house(x + w / 2, far - 13 - hash01(i * 7) * 8, w, 12, 8 + hash01(i * 11) * 9, 30 + i);
    x += w + 1.5 + hash01(i * 13) * 6;
  }

  // Embankments with a rail and lamps on both sides of the water.
  const lights: number[] = [];
  for (const [z, out] of [[near, 1], [far, -1]] as const) {
    bank.box(cx, -0.6, z + out * 1.6, 700, 1.3, 3.2, '#8e877c');
    trim.box(cx, 1.55, z + out * 0.3, 700, 0.09, 0.09, '#4d525a');
    for (let px = cx - 200; px <= cx + 200; px += 3) trim.box(px, 0.7, z + out * 0.3, 0.07, 0.9, 0.07, '#4d525a');
    for (let px = cx - 171; px <= cx + 180; px += out > 0 ? 24 : 19) {
      lamps.push({ x: px, z: z + out * 1.8, height: 4.2 });
      trim.box(px, 0.6, z + out * 1.8, 0.12, 3.6, 0.12, '#3c4149');
      if (out < 0 && lights.length < 6 && px > cx - 100 && Math.round(px) % 2 === 0) lights.push(px);
      else if (out < 0 && lights.length < 6 && px > cx - 20) lights.push(px);
    }
  }
  group.add(river(trash, photos.sky, lights, far, near, cx - 350, cx + 350));

  const wall = (name: 'brick' | 'facade') => surface(trash, {
    map: tex('paint'), name: 'paint', matte: true, photo: photos.get(name), ao: { strength: 0.4, foot: 2.2 }, gain: 1.7,
  });
  brick.build(shapes.box, wall('brick'), group);
  stone.build(shapes.box, wall('facade'), group);
  roofs.build(shapes.box, surface(trash, { map: tex('paint'), name: 'paint', matte: true, photo: photos.get('roof'), photoColour: 0, mottle: 0.55 }), group);
  trim.build(shapes.box, trash.keep(new THREE.MeshLambertMaterial({})), group);
  bank.build(shapes.box, wall('facade'), group);
  windows.build(shapes.box, windowGlass(trash), group);

  // Every lamp: a bright spot at its head and a warm pool on the ground.
  const soft = spot(trash);
  const heads = trash.keep(new THREE.BufferGeometry());
  heads.setAttribute('position', new THREE.Float32BufferAttribute(lamps.flatMap((l) => [l.x, l.height, l.z]), 3));
  const glows = new THREE.Points(heads, trash.keep(new THREE.PointsMaterial({
    map: soft, color: '#ffc27a', size: 3.4, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  })));
  group.add(glows);
  const pools = new Batch();
  for (const l of lamps) pools.add({ x: l.x, y: 0.14, z: l.z, sx: l.height * 3.8, sy: 1, sz: l.height * 3, colour: '#b87a32' });
  const floor = pools.build(shapes.flat, trash.keep(new THREE.MeshBasicMaterial({
    map: soft, transparent: true, opacity: 0.36, depthWrite: false, blending: THREE.AdditiveBlending,
  })), group);
  if (floor) floor.renderOrder = 3;
  return group;
}
