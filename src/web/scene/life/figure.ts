// The body everybody is drawn with: grown-up proportions, a head one seventh and a half of the height,
// no face. One geometry, posed in the vertex shader from a few angles per person, so a whole floor of
// people is one draw call. Each vertex says which bone it rides on and which paint it takes.
import * as THREE from 'three';
import type { Trash } from '../kit';
import { ANKLE, HIP, SHIN, THIGH } from './gait';

// Bones.
const TORSO = 0;
const HEAD = 1;
const ARM = 2; // upper left, fore left, upper right, fore right: 2..5
const LEG = 6; // thigh left, shin left, thigh right, shin right: 6..9
const SKIRT = 10;
// Paints: colours 0..5 per person; the last three are only there for those who have them.
const SKIN = 0;
const HAIR = 1;
const TOP = 2;
const LEGS = 3;
const SHOES = 4;
const COAT = 5;
const STETHOSCOPE = 6;
const BAG = 7;
const LONG_HAIR = 8;
const BADGE = 9;
const TUNIC = 10;

const SHOULDER = 1.42;
const NECK = 1.5;
const ELBOW = SHOULDER - 0.29;
const WRIST = ELBOW - 0.26;
const HEAD_MID = 1.635;

/** One ring of a tube: height, half width, half depth, and how far it sits towards the front and aside. */
type Ring = [y: number, rx: number, rz: number, z?: number, x?: number];

class Body {
  private position: number[] = [];
  private normal: number[] = [];
  private info: number[] = [];
  private index: number[] = [];

  /** A tube through the rings (given from the bottom up), closed at both ends unless it is a sheet. */
  tube(bone: number, paint: number, sides: number, rings: Ring[], arc: [number, number] = [0, Math.PI * 2]) {
    const full = arc[1] - arc[0] > Math.PI * 1.99;
    const first = this.position.length / 3;
    const across = sides + 1;
    rings.forEach(([y, rx, rz, z = 0, x = 0], j) => {
      const below = rings[Math.max(0, j - 1)];
      const above = rings[Math.min(rings.length - 1, j + 1)];
      const rise = above[0] - below[0] || 1e-3;
      for (let i = 0; i <= sides; i++) {
        const a = arc[0] + ((arc[1] - arc[0]) * i) / sides;
        const nx = Math.sin(a) / Math.max(rx, 0.01);
        const nz = Math.cos(a) / Math.max(rz, 0.01);
        const flat = Math.hypot(nx, nz);
        // How fast the radius changes with height tilts the normal.
        const slope = -((above[1] + above[2]) - (below[1] + below[2])) / 2 / rise;
        const n = new THREE.Vector3(nx / flat, slope, nz / flat).normalize();
        this.position.push(x + Math.sin(a) * rx, y, z + Math.cos(a) * rz);
        this.normal.push(n.x, n.y, n.z);
        this.info.push(bone, paint);
      }
    });
    for (let j = 0; j < rings.length - 1; j++) {
      for (let i = 0; i < sides; i++) {
        const a = first + j * across + i;
        this.index.push(a, a + 1, a + across, a + 1, a + across + 1, a + across);
      }
    }
    if (!full) return;
    for (const [j, up] of [[0, -1], [rings.length - 1, 1]] as const) {
      const [y, , , z = 0, x = 0] = rings[j];
      const middle = this.position.length / 3;
      this.position.push(x, y, z);
      this.normal.push(0, up, 0);
      this.info.push(bone, paint);
      const row = first + j * across;
      for (let i = 0; i < sides; i++) this.index.push(middle, up > 0 ? row + i : row + i + 1, up > 0 ? row + i + 1 : row + i);
    }
  }

  build(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(this.normal, 3));
    geometry.setAttribute('info', new THREE.Float32BufferAttribute(this.info, 2));
    geometry.setIndex(this.index);
    return geometry;
  }
}

/** `near` has about 700 triangles; the other, for people far away, about a third of that. */
export function personGeometry(near: boolean): THREE.BufferGeometry {
  const b = new Body();
  const n = (close: number, far: number) => (near ? close : far);
  const some = (rings: Ring[]) => (near ? rings : rings.filter((_, i) => i % 2 === 0 || i === rings.length - 1));

  // Trunk: seat, waist, chest and shoulders that slope up into the collar.
  b.tube(TORSO, LEGS, n(14, 8), [[HIP - 0.1, 0.11, 0.08], [HIP - 0.02, 0.165, 0.115, -0.008], [HIP + 0.1, 0.145, 0.1]]);
  b.tube(TORSO, TOP, n(16, 9), some([
    [HIP + 0.07, 0.152, 0.106], [1.14, 0.14, 0.1], [1.26, 0.162, 0.116, 0.008], [1.35, 0.182, 0.112, 0.004], [1.41, 0.18, 0.1],
    [1.45, 0.15, 0.087], [1.475, 0.105, 0.072], [1.495, 0.064, 0.06],
  ]));
  // A coat over it, open at the front, down to the knees.
  const open: [number, number] = [0.42, Math.PI * 2 - 0.42];
  b.tube(TORSO, COAT, n(16, 9), some([
    [HIP + 0.02, 0.175, 0.126], [1.14, 0.157, 0.115], [1.27, 0.178, 0.132, 0.008], [1.36, 0.195, 0.126, 0.004], [1.42, 0.19, 0.112],
    [1.458, 0.158, 0.098], [1.483, 0.11, 0.081], [1.502, 0.07, 0.067],
  ]), open);
  // Its top turns in under the coat above, or a pinhole of what is underneath shows at the waist.
  b.tube(SKIRT, COAT, n(16, 9), [[0.56, 0.2, 0.162], [0.78, 0.19, 0.152], [HIP + 0.03, 0.175, 0.126], [HIP + 0.09, 0.156, 0.11]], open);
  // A name badge for those who work here, and the hem of a tunic over the hips.
  b.tube(TORSO, BADGE, 4, [[1.27, 0.028, 0.006, 0.128, 0.075], [1.335, 0.028, 0.006, 0.124, 0.075]]);
  b.tube(SKIRT, TUNIC, n(16, 9), [[HIP - 0.13, 0.198, 0.152], [HIP - 0.01, 0.192, 0.145], [HIP + 0.11, 0.164, 0.12]]);
  if (near) {
    // A stethoscope round the neck, its end resting on the chest.
    b.tube(TORSO, STETHOSCOPE, 12, [[1.475, 0.092, 0.09, 0.008], [1.497, 0.078, 0.078, 0.004]]);
    for (const x of [-0.075, 0.075]) b.tube(TORSO, STETHOSCOPE, 4, [[1.29, 0.009, 0.007, 0.132, x * 0.7], [1.47, 0.009, 0.007, 0.086, x]]);
  }
  // A neck that comes out of the collar, and a head narrower at the chin than at the crown.
  b.tube(HEAD, SKIN, n(12, 7), [[1.44, 0.056, 0.054], [1.49, 0.047, 0.047, 0.002], [NECK + 0.07, 0.044, 0.048, 0.006]]);
  b.tube(HEAD, SKIN, n(18, 9), some([
    [1.522, 0.03, 0.036, 0.024], [1.535, 0.049, 0.058, 0.021], [1.555, 0.064, 0.076, 0.015], [1.58, 0.073, 0.086, 0.009],
    [1.615, 0.08, 0.094, 0.004], [HEAD_MID + 0.02, 0.083, 0.099], [1.685, 0.081, 0.097, -0.002], [1.712, 0.072, 0.087, -0.005],
    [1.734, 0.056, 0.068, -0.007], [1.747, 0.033, 0.041, -0.008], [1.752, 0.008, 0.01, -0.008],
  ]));
  // Hair: round the back and the sides, over the crown down to the hairline, and for some a fall of it
  // down to the shoulders.
  b.tube(HEAD, HAIR, n(18, 9), some([
    [1.578, 0.07, 0.078, -0.022], [1.61, 0.085, 0.094, -0.012], [1.65, 0.089, 0.103, -0.006], [1.69, 0.087, 0.103, -0.004],
    // Up into the crown: two edges that only met left a slit the scalp showed through.
    [1.704, 0.079, 0.094, -0.005],
  ]), [1.15, Math.PI * 2 - 1.15]);
  b.tube(HEAD, HAIR, n(18, 9), some([
    [1.688, 0.085, 0.101, -0.004], [1.715, 0.077, 0.093, -0.006], [1.74, 0.059, 0.072, -0.008], [1.756, 0.035, 0.044, -0.009],
    [1.763, 0.008, 0.01, -0.009],
  ]));
  b.tube(HEAD, LONG_HAIR, n(14, 7), [[1.45, 0.095, 0.035, -0.082], [1.5, 0.104, 0.052, -0.07], [1.57, 0.097, 0.064, -0.055], [1.66, 0.088, 0.078, -0.038]]);

  for (const [side, arm, leg] of [[1, 0, 0], [-1, 2, 2]] as const) {
    const x = side * 0.198;
    // The top of each arm turns in under the slope of the shoulder.
    b.tube(ARM + arm, TOP, n(10, 6), some([
      [ELBOW - 0.01, 0.034, 0.036, 0, x], [1.24, 0.041, 0.044, 0, x], [1.34, 0.047, 0.052, 0, x], [1.39, 0.042, 0.05, 0, x * 0.96],
      [1.43, 0.016, 0.032, 0, x * 0.82],
    ]));
    b.tube(ARM + arm + 1, TOP, n(10, 6), [[WRIST, 0.026, 0.028, 0, x], [ELBOW - 0.1, 0.037, 0.039, 0, x], [ELBOW + 0.01, 0.035, 0.037, 0, x]]);
    b.tube(ARM + arm + 1, SKIN, n(8, 5), some([
      [WRIST - 0.14, 0.008, 0.016, 0.012, x], [WRIST - 0.09, 0.016, 0.038, 0.01, x], [WRIST - 0.02, 0.019, 0.033, 0, x], [WRIST + 0.01, 0.022, 0.025, 0, x],
    ]));
    // A sleeve of the coat over the upper and the lower arm.
    b.tube(ARM + arm, COAT, n(10, 6), some([
      [ELBOW - 0.01, 0.043, 0.045, 0, x], [1.26, 0.049, 0.053, 0, x], [1.34, 0.055, 0.06, 0, x], [1.4, 0.048, 0.056, 0, x * 0.95],
      [1.44, 0.018, 0.036, 0, x * 0.8],
    ]));
    b.tube(ARM + arm + 1, COAT, n(10, 6), [[WRIST + 0.025, 0.034, 0.036, 0, x], [ELBOW + 0.01, 0.044, 0.046, 0, x]]);

    const lx = side * 0.085;
    b.tube(LEG + leg, LEGS, n(10, 6), some([
      [HIP - THIGH - 0.015, 0.052, 0.056, 0, lx], [0.62, 0.062, 0.068, 0, lx], [0.78, 0.078, 0.086, -0.004, lx], [HIP + 0.02, 0.08, 0.094, -0.008, lx],
    ]));
    b.tube(LEG + leg + 1, LEGS, n(10, 6), some([
      [ANKLE + 0.01, 0.042, 0.045, 0, lx], [0.24, 0.043, 0.047, -0.006, lx], [0.38, 0.058, 0.064, -0.012, lx], [HIP - THIGH + 0.015, 0.051, 0.056, 0, lx],
    ]));
    b.tube(LEG + leg + 1, SHOES, n(8, 5), [[0, 0.052, 0.125, 0.045, lx], [0.045, 0.053, 0.122, 0.045, lx], [ANKLE + 0.025, 0.043, 0.062, 0, lx]]);
  }
  // A bag hanging by the left hip, its strap up to the shoulder.
  b.tube(TORSO, BAG, n(8, 5), [[0.82, 0.04, 0.11, -0.01, 0.215], [0.95, 0.055, 0.14, -0.01, 0.22], [1.03, 0.035, 0.11, -0.01, 0.215]]);
  if (near) b.tube(TORSO, BAG, 4, [[1.02, 0.008, 0.02, 0, 0.218], [1.46, 0.008, 0.02, 0, 0.14]]);
  return b.build();
}

/** What each person's flags add up to. */
export const HAS = { coat: 1, longHair: 2, bag: 4, stethoscope: 8, badge: 16, tunic: 32 };

const VERTEX = /* glsl */ `
attribute vec2 info;
attribute vec4 body;   // hip height, lean, head turn, nod
attribute vec4 legs;   // thigh and knee, left then right
attribute vec4 arms;   // arm and elbow, left then right
attribute vec4 paints; // skin, hair, top, legs: each a colour packed into one number
attribute vec4 extra;  // shoes, coat, flags, bag
varying vec3 vPaint;
varying vec3 vFacing;
varying vec3 vRest;
varying float vHigh;
attribute float fade;
varying float vFade;
varying float vFar;
varying float vEdge;

vec3 unpack(float c) {
  vec3 srgb = vec3(floor(c / 65536.0), mod(floor(c / 256.0), 256.0), mod(c, 256.0)) / 255.0;
  return srgb * srgb * (srgb * 0.3 + 0.7);
}
// Positive swings what hangs below the pivot towards the front.
mat3 swing(float a) {
  float c = cos(a), s = sin(a);
  return mat3(1.0, 0.0, 0.0, 0.0, c, s, 0.0, -s, c);
}
vec3 aim(vec3 p, float a) { return vec3(p.x, p.y * cos(a) + p.z * sin(a), -p.y * sin(a) + p.z * cos(a)); }
`;

const POSE = /* glsl */ `
  float bone = info.x;
  float paint = info.y;
  float flags = extra.z;
  float has = paint < 4.5 ? 1.0
    : paint < 5.5 ? mod(flags, 2.0)
    : paint < 6.5 ? mod(floor(flags / 8.0), 2.0)
    : paint < 7.5 ? mod(floor(flags / 4.0), 2.0)
    : paint < 8.5 ? mod(floor(flags / 2.0), 2.0)
    : paint < 9.5 ? mod(floor(flags / 16.0), 2.0)
    : mod(floor(flags / 32.0), 2.0);
  vec3 p = position;
  vec3 nn = normal;
  float hip = body.x;
  vec3 pelvis = vec3(0.0, hip, 0.0);
  float lean = body.y;
  #define UPPER(q) (pelvis + aim((q) - vec3(0.0, ${HIP}, 0.0), -lean))
  if (bone < 0.5) {
    p = UPPER(position);
    nn = aim(nn, -lean);
  } else if (bone < 1.5) {
    vec3 neck = vec3(0.0, ${NECK}, 0.0);
    float c = cos(body.z), s = sin(body.z);
    mat3 turn = mat3(c, 0.0, -s, 0.0, 1.0, 0.0, s, 0.0, c);
    p = UPPER(neck + aim(turn * (position - neck), -body.w));
    nn = aim(aim(turn * nn, -body.w), -lean);
  } else if (bone < 5.5) {
    bool left = bone < 3.5;
    float upper = left ? arms.x : arms.z;
    float fore = upper + (left ? arms.y : arms.w);
    float x = position.x > 0.0 ? 0.198 : -0.198;
    vec3 shoulder = vec3(x, ${SHOULDER}, 0.0);
    vec3 elbow = vec3(x, ${ELBOW}, 0.0);
    vec3 at = UPPER(shoulder);
    if (mod(bone, 2.0) < 0.5) {
      p = at + aim(position - shoulder, upper);
      nn = aim(nn, upper);
    } else {
      p = at + aim(elbow - shoulder, upper) + aim(position - elbow, fore);
      nn = aim(nn, fore);
    }
  } else if (bone < 9.5) {
    bool left = bone < 7.5;
    float thigh = left ? legs.x : legs.z;
    float shin = thigh - (left ? legs.y : legs.w);
    float x = position.x > 0.0 ? 0.085 : -0.085;
    vec3 top = vec3(x, ${HIP}, 0.0);
    vec3 knee = vec3(x, ${HIP - THIGH}, 0.0);
    if (mod(bone, 2.0) < 0.5) {
      p = vec3(x, hip, 0.0) + aim(position - top, thigh);
      nn = aim(nn, thigh);
    } else {
      // The shoe stays flat on the floor while the shin leans.
      vec3 ankle = vec3(x, ${HIP - THIGH - SHIN}, 0.0);
      vec3 foot = vec3(x, hip, 0.0) + aim(knee - top, thigh) + aim(ankle - knee, shin);
      if (paint > 3.5) { p = foot + (position - ankle); }
      else { p = vec3(x, hip, 0.0) + aim(knee - top, thigh) + aim(position - knee, shin); nn = aim(nn, shin); }
    }
  } else {
    // A coat's or tunic's skirt. Sitting, it lies along the thighs. Otherwise its front is pushed out by the
    // leg that is forward and its back by the leg behind, without lifting, so that no thigh comes through.
    float below = max(0.0, ${HIP} - position.y);
    if (min(legs.x, legs.z) > 1.0) {
      float a = legs.x * clamp(below / 0.15, 0.0, 1.0);
      p = pelvis + aim(position - vec3(0.0, ${HIP}, 0.0), a);
      nn = aim(nn, a);
    } else {
      float front = sin(max(0.0, max(legs.x, legs.z)));
      float back = sin(min(0.0, min(legs.x, legs.z)));
      p = pelvis + position - vec3(0.0, ${HIP}, 0.0);
      p.z += mix(back, front, smoothstep(-0.11, 0.11, position.z)) * below * 1.05 + lean * (position.y - ${HIP});
    }
  }
  if (has < 0.5) p = pelvis;
  vPaint = unpack(paint < 0.5 ? paints.x : paint < 1.5 ? paints.y : paint < 2.5 ? paints.z : paint < 3.5 ? paints.w
    : paint < 4.5 ? extra.x : paint < 5.5 ? extra.y : paint < 6.5 ? 2105376.0 : paint < 7.5 ? extra.w : paint < 8.5 ? paints.y : paint < 9.5 ? 14211782.0 : paints.z);
  vRest = position;
  vHigh = p.y;
  vFacing = mat3(instanceMatrix) * nn;
  transformed = p;
  vFade = fade;
  // Far off, a person is a few pixels: a light edge sets them off from the floor.
  vec4 stands = modelMatrix * instanceMatrix * vec4(0.0, 1.0, 0.0, 1.0);
  vFar = smoothstep(28.0, 70.0, distance(stands.xyz, cameraPosition));
  vec3 eye = normalize(cameraPosition - (modelMatrix * instanceMatrix * vec4(p, 1.0)).xyz);
  vEdge = 1.0 - abs(dot(normalize(vFacing), eye));
`;

/** `grey` 0..1: in the colour views people step back to grey. */
export function personMaterial(trash: Trash, grey: { value: number }): THREE.MeshBasicMaterial {
  const material = new THREE.MeshBasicMaterial();
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uGrey = grey;
    shader.vertexShader = VERTEX + shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>\n${POSE}`);
    shader.fragmentShader = `uniform float uGrey;
varying vec3 vPaint;
varying vec3 vFacing;
varying vec3 vRest;
varying float vHigh;
varying float vFade;
varying float vFar;
varying float vEdge;
` + shader.fragmentShader.replace('#include <color_fragment>', `
      if (fract(dot(gl_FragCoord.xy, vec2(0.75487766, 0.56984029))) < vFade) discard;
      vec3 n = normalize(vFacing);
      // The same soft key light and warm lamp light as the rooms have.
      float shade = 0.46 + 0.6 * max(dot(n, vec3(0.34, 0.86, 0.38)), 0.0) + 0.12 * max(dot(n, vec3(-0.6, 0.2, 0.75)), 0.0);
      // Folds in cloth and locks in hair, and less light near the floor.
      float fold = sin(vRest.y * 31.0 + sin(vRest.x * 47.0) * 2.0) * sin(vRest.x * 38.0 + vRest.z * 29.0 + vRest.y * 9.0);
      diffuseColor.rgb = vPaint * shade * (1.0 + 0.09 * fold) * mix(0.72, 1.0, smoothstep(0.0, 1.25, vHigh)) * vec3(1.02, 0.95, 0.87);
      diffuseColor.rgb += vFar * (0.35 * vEdge * vEdge * vec3(1.0, 0.93, 0.82) + diffuseColor.rgb * 0.12);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(dot(diffuseColor.rgb, vec3(0.21, 0.72, 0.07))) * 0.8, uGrey);`);
  };
  material.customProgramCacheKey = () => 'person';
  return trash.keep(material);
}
