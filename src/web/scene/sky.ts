// The evening sky at blue hour: deep blue overhead, a last warm glow where the sun went down, and the
// clouds of a photographed sunset, cooled. Two ranges of dark hills close off the ground.
import * as THREE from 'three';
import { hash01 } from './colours';
import type { Trash } from './kit';

/** The colour far things fade into. */
export const HAZE = '#5a6c96';
/** Where the sun is in the photographed sky: just set, a little south of west. */
export const SUN_DIR = new THREE.Vector3(-0.87, 0.24, 0.46).normalize();

/** The sky's colour in a direction; the river uses it too, for its reflection. */
export const SKY_GLSL = `
  uniform sampler2D skyMap; uniform vec3 sunDir;
  vec3 dusk(vec3 dir) {
    float h = max(dir.y, 0.0);
    float near = max(dot(normalize(dir.xz), normalize(sunDir.xz)), 0.0);
    vec3 low = mix(vec3(0.095, 0.14, 0.27), vec3(0.62, 0.3, 0.17), pow(near, 2.0));
    vec3 col = mix(low, vec3(0.085, 0.16, 0.36), smoothstep(0.0, 0.2, h));
    col = mix(col, vec3(0.018, 0.045, 0.14), smoothstep(0.15, 0.75, h));
    vec2 uv = vec2(atan(dir.z, dir.x) / 6.2831853 + 0.5, asin(clamp(h, 0.0, 1.0)) / 3.1415927 + 0.5);
    // Only the shape of the clouds is taken from the photograph. No mips, so no seam where u wraps.
    vec3 shot = textureLod(skyMap, uv, 0.0).rgb;
    float cloud = smoothstep(0.12, 0.7, dot(shot, vec3(0.333)));
    vec3 lit = mix(vec3(0.17, 0.2, 0.34), vec3(0.75, 0.38, 0.22), pow(near, 1.5) * (1.0 - smoothstep(0.02, 0.4, h)));
    return mix(col, lit, cloud * 0.6 * smoothstep(0.0, 0.06, h));
  }`;

export function skyUniforms(map: THREE.Texture) {
  return { skyMap: { value: map }, sunDir: { value: SUN_DIR } };
}

export function buildSky(trash: Trash, map: THREE.Texture): THREE.Mesh {
  const material = trash.keep(new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: skyUniforms(map),
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        // On the far plane, so it is only shaded where nothing else was drawn.
        gl_Position.z = gl_Position.w * 0.99999;
      }`,
    fragmentShader: `${SKY_GLSL}
      varying vec3 vDir;
      void main() {
        gl_FragColor = vec4(dusk(normalize(vDir)), 1.0);
        #include <colorspace_fragment>
      }`,
  }));
  const sky = new THREE.Mesh(trash.keep(new THREE.SphereGeometry(900, 32, 16)), material);
  // After the opaque scene.
  sky.renderOrder = 100;
  return sky;
}

/** Two rings of low hills, the further one paler, so the land ends in haze and not in an edge. */
export function buildHills(trash: Trash, cx: number, cz: number): THREE.Mesh {
  const positions: number[] = [];
  const colours: number[] = [];
  const index: number[] = [];
  const haze = new THREE.Color(HAZE);
  const rings = [
    { radius: 560, height: 36, colour: new THREE.Color('#202c48').lerp(haze, 0.45), seed: 3 },
    { radius: 430, height: 16, colour: new THREE.Color('#111a26').lerp(haze, 0.2), seed: 91 },
  ];
  const steps = 160;
  for (const ring of rings) {
    const base = positions.length / 3;
    const foot = ring.colour.clone().lerp(haze, 0.3);
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const wobble = Math.sin(a * 5 + ring.seed) * 0.22 + Math.sin(a * 13 + ring.seed * 2) * 0.12 + hash01(ring.seed + (i % steps)) * 0.07;
      const x = cx + Math.cos(a) * ring.radius;
      const z = cz + Math.sin(a) * ring.radius;
      positions.push(x, -4, z, x, ring.height * (0.62 + wobble), z);
      colours.push(foot.r, foot.g, foot.b, ring.colour.r, ring.colour.g, ring.colour.b);
      if (i < steps) {
        const k = base + i * 2;
        index.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
      }
    }
  }
  const geometry = trash.keep(new THREE.BufferGeometry());
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3));
  geometry.setIndex(index);
  const material = trash.keep(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, fog: false, toneMapped: false }));
  return new THREE.Mesh(geometry, material);
}
