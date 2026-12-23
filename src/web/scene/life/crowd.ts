// Draws people under any group: one mesh for those near the camera, one for the rest, one for the
// soft shadow under everybody and one of boxes for the things they push. The inside and the outside of
// the building share the material and the shapes.
import * as THREE from 'three';
import type { Shapes, Trash } from '../kit';
import { HAS, personGeometry, personMaterial } from './figure';
import type { Pose } from './gait';
import type { Person, Role } from './sim';

/** Nearer than this many metres the finer figure is used. */
const NEAR = 15;

const SKIN = ['#e3b79a', '#c99270', '#a57152', '#edcab0', '#7c523c', '#d7a582'];
const HAIR = ['#241c17', '#3d2d22', '#6a4c33', '#8a7a68', '#171412', '#4a352a'];
const GREY_HAIR = ['#a9a49d', '#c4c0b9', '#8f8b86'];
/** Muted everyday clothes: nothing near the status or zone colours. */
const TOPS = ['#7d6a5c', '#4b4a50', '#8a807a', '#6e4a48', '#57606a', '#a39684', '#4f4640', '#71606e', '#8c6a55', '#bdb6ad'];
const TROUSERS = ['#2f3138', '#3d3a38', '#4a4f5a', '#5a5048', '#262629'];
const BAGS = ['#4a372a', '#2c2c30', '#6b5a48'];

const packed = (hex: string) => parseInt(hex.slice(1), 16);
const pick = <T>(list: T[], n: number) => list[Math.floor(((Math.sin(n * 91.7) + 1) * 4721.3) % list.length)];

export interface Wear { paints: [number, number, number, number]; extra: [number, number, number, number] }

/** What decides somebody's looks. */
export type Dress = Pick<Person, 'id' | 'seed' | 'role' | 'female' | 'old'>;

/** Who wears what: the role can be told from the clothes. */
export function clothes(person: Dress): Wear {
  const k = person.id + person.seed;
  const skin = pick(SKIN, k);
  const gown = { top: '#b7aaa0', legs: skin, shoes: '#6d665f', coat: '#beb2a8', flags: HAS.coat };
  const everyday = {
    top: pick(TOPS, k + 1.7), legs: pick(TROUSERS, k + 5.3), shoes: '#2a2421',
    ...(person.seed % 1 < 0.35 ? { coat: pick(TOPS, k + 8.9), flags: HAS.coat } : {}),
  };
  const look: Record<Role, { top: string; legs: string; shoes: string; coat?: string; flags?: number; cap?: string }> = {
    doctor: { top: '#343b46', legs: '#2b2e35', shoes: '#1d1b1a', coat: '#eceae6', flags: HAS.coat | HAS.stethoscope | HAS.badge },
    nurse: { top: '#2b3a5c', legs: '#1c2233', shoes: '#c9c6c0', flags: HAS.tunic | HAS.badge },
    porter: { top: '#707d73', legs: '#47504a', shoes: '#232220', flags: HAS.badge },
    cleaner: { top: '#7d877c', legs: '#4d5650', shoes: '#232220' },
    clerk: { top: '#6a5f63', legs: '#34323a', shoes: '#2a2421', flags: HAS.badge },
    lab: { top: '#4a4c52', legs: '#303238', shoes: '#232220', coat: '#e4e2dd', flags: HAS.coat | HAS.badge },
    // Theatre clothes, with a cap in place of hair.
    surgeon: { top: '#6f8088', legs: '#62727a', shoes: '#c9c6c0', flags: HAS.tunic, cap: '#7b8d95' },
    'theatre-patient': gown,
    patient: gown,
    sitter: person.seed % 4 < 1.6 ? gown : everyday,
    visitor: everyday,
  };
  const c = look[person.role];
  let flags = c.flags ?? 0;
  if (!c.cap && person.female && person.seed % 2 < 1.3) flags |= HAS.longHair;
  if (person.role === 'visitor' && person.seed % 3 < 1.4) flags |= HAS.bag;
  return {
    paints: [packed(skin), packed(c.cap ?? pick(person.old ? GREY_HAIR : HAIR, k + 3.1)), packed(c.top), packed(c.legs)],
    extra: [packed(c.shoes), packed(c.coat ?? '#000000'), flags, packed(pick(BAGS, k + 2.2))],
  };
}

/** The parts of the things people push, in the thing's frame: ahead, up, aside, size and colour. */
export type Part = [z: number, y: number, x: number, sz: number, sy: number, sx: number, colour: string];
export const PROPS: Partial<Record<Role, Part[]>> = {
  // A drip stand: foot, pole, hook and bag.
  patient: [[0, 0, 0.18, 0.3, 0.05, 0.3, '#8d949b'], [0, 0.05, 0.18, 0.025, 1.72, 0.025, '#b8bfc5'], [0, 1.75, 0.18, 0.02, 0.02, 0.2, '#b8bfc5'], [0, 1.52, 0.25, 0.05, 0.22, 0.11, '#dfe6e4']],
  // A cleaning cart with bins and a mop.
  cleaner: [[0, 0.12, 0, 0.4, 0.06, 0.6, '#59605c'], [0, 0.18, -0.15, 0.34, 0.55, 0.26, '#77807a'], [0, 0.18, 0.15, 0.3, 0.38, 0.24, '#9a938a'], [-0.18, 0.18, 0.28, 0.03, 0.82, 0.03, '#b8bfc5'], [-0.18, 1, 0, 0.03, 0.03, 0.58, '#b8bfc5'], [0.14, 0, 0.24, 0.1, 0.12, 0.06, '#222426'], [0.14, 0, -0.24, 0.1, 0.12, 0.06, '#222426'], [-0.14, 0, 0.24, 0.1, 0.12, 0.06, '#222426'], [-0.14, 0, -0.24, 0.1, 0.12, 0.06, '#222426']],
  // A wheelchair under its passenger.
  porter: [[0, 0.42, 0, 0.44, 0.06, 0.46, '#2e3238'], [-0.22, 0.48, 0, 0.06, 0.45, 0.44, '#2e3238'], [-0.06, 0.08, 0.26, 0.46, 0.46, 0.04, '#43474e'], [-0.06, 0.08, -0.26, 0.46, 0.46, 0.04, '#43474e'], [0, 0.28, 0.23, 0.42, 0.04, 0.04, '#9aa2a9'], [0, 0.28, -0.23, 0.42, 0.04, 0.04, '#9aa2a9'], [-0.29, 0.93, 0, 0.12, 0.03, 0.46, '#9aa2a9'], [0.33, 0.1, 0, 0.12, 0.03, 0.36, '#9aa2a9']],
};

/** Green-grey like the gowns; the little field left open, and its darker edge. */
const CLOTH = '#7b918a';
const FIELD = '#a9714f';
const EDGE = '#566a64';
/** A hospital blanket and the sheet turned down over its top. */
const BLANKET = '#8b98a3';
const SHEET = '#efece5';

/**
 * The drape over somebody lying on an operating table: a cloth that lies on the body from the upper
 * chest to the feet and hangs down both sides of the table, open over a small field on the belly. In
 * the patient's own frame: z from the middle of the table towards the feet, y from the floor. As a blanket on a
 * stretcher it is closed, narrower, and hangs only over the mattress.
 */
function drapeGeometry(blanket = false): THREE.BufferGeometry {
  // Along the body: where, and how high the cloth lies over the middle there.
  const rows: [z: number, high: number][] = [
    [-0.55, 1.17], [-0.5, 1.235], [-0.36, 1.26], [-0.2, 1.245], [-0.06, 1.25], [-0.02, 1.253], [0.02, 1.256], [0.17, 1.262],
    [0.21, 1.262], [0.38, 1.25], [0.55, 1.19], [0.7, 1.17], [0.85, 1.16], [0.97, 1.2], [1.06, 1.15], [1.12, 0.99], [1.14, 0.72],
  ];
  // Across: over the belly, down past the arms to the edge of the table, then hanging.
  const half: [x: number, y: (high: number) => number, hang: number][] = [
    [0.07, (h) => h, 0], [0.11, (h) => h - 0.005, 0], [0.19, (h) => h - 0.025, 0], [0.29, (h) => h - 0.08, 0],
    ...(blanket
      ? [[0.32, () => 1.01, 0.1], [0.35, () => 0.93, 0.4], [0.355, () => 0.82, 0.7]] as [number, () => number, number][]
      : [[0.39, () => 0.99, 0.2], [0.43, () => 0.82, 0.7], [0.45, () => 0.62, 1]] as [number, () => number, number][]),
  ];
  const across = [...[...half].reverse().map(([x, y, hang]) => [-x, y, hang] as const), ...half];
  const position: number[] = [];
  for (const [z, high] of rows) {
    for (const [x, y, hang] of across) {
      // The hanging part falls in folds.
      const fold = hang * Math.sin(z * 24 + (x > 0 ? 1 : 2.6));
      position.push(x + Math.sign(x) * fold * 0.018, Math.min(y(high), high) + hang * Math.sin(z * 15) * 0.02, z);
    }
  }
  const index: number[] = [];
  for (let j = 0; j < rows.length - 1; j++) {
    for (let i = 0; i < across.length - 1; i++) {
      const a = j * across.length + i;
      index.push(a, a + across.length, a + 1, a + 1, a + across.length, a + across.length + 1);
    }
  }
  const smooth = new THREE.BufferGeometry();
  smooth.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  smooth.setIndex(index);
  smooth.computeVertexNormals();
  // One colour to each patch of the cloth, so the open field has straight edges.
  const geometry = smooth.toNonIndexed();
  smooth.dispose();
  const points = geometry.getAttribute('position');
  const colour = new THREE.Color();
  const colours: number[] = [];
  for (let v = 0; v < points.count; v += 6) {
    let x = 0;
    let z = 0;
    for (let k = v; k < v + 6; k++) {
      x += points.getX(k) / 6;
      z += points.getZ(k) / 6;
    }
    const open = Math.abs(x) < 0.07 && z > 0.02 && z < 0.17;
    const edge = Math.abs(x) < 0.11 && z > -0.02 && z < 0.21;
    if (blanket) colour.set(z < -0.4 ? SHEET : BLANKET);
    else colour.set(open ? FIELD : edge ? EDGE : CLOTH);
    for (let k = 0; k < 6; k++) colours.push(colour.r, colour.g, colour.b);
  }
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3));
  return geometry;
}

/**
 * The soft dark patch under somebody's feet, darkest in the middle and gone before the edge of its
 * square. Close by it is faint; only far off, where a person is a few pixels, is it firmer.
 */
function footShadow(trash: Trash): THREE.MeshBasicMaterial {
  const material = new THREE.MeshBasicMaterial({ color: '#000000', transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  material.defines = { USE_UV: '' };
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `
      float away = smoothstep(22.0, 60.0, 1.0 / gl_FragCoord.w);
      diffuseColor.a *= (1.0 - smoothstep(0.1, 1.0, length(vUv * 2.0 - 1.0))) * mix(0.4, 0.68, away);`);
  };
  material.customProgramCacheKey = () => 'foot-shadow';
  return trash.keep(material);
}

/** The boxes' and the drapes' material turns grey with the people. */
function clothMaterial(trash: Trash, grey: { value: number }): THREE.MeshLambertMaterial {
  const material = new THREE.MeshLambertMaterial({ emissive: '#1c1d1c', vertexColors: true, side: THREE.DoubleSide });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uGrey = grey;
    shader.fragmentShader = `uniform float uGrey;\n${shader.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(dot(diffuseColor.rgb, vec3(0.21, 0.72, 0.07))), uGrey);`)}`;
  };
  material.customProgramCacheKey = () => 'drape';
  return trash.keep(material);
}

/** One person to draw, where their feet are. */
export interface Figure {
  x: number;
  z: number;
  heading: number;
  size: number;
  width: number;
  pose: Pose;
  wear: Wear;
  /** Lying down: no shadow of their own. */
  lying?: boolean;
}

const ATTRIBUTES = ['body', 'legs', 'arms', 'paints', 'extra', 'fade'] as const;
const SIZE: Record<(typeof ATTRIBUTES)[number], number> = { body: 4, legs: 4, arms: 4, paints: 4, extra: 4, fade: 1 };

interface Figures {
  mesh: THREE.InstancedMesh;
  data: Record<(typeof ATTRIBUTES)[number], THREE.InstancedBufferAttribute>;
  count: number;
}

interface Shared {
  grey: { value: number };
  near: THREE.BufferGeometry;
  far: THREE.BufferGeometry;
  material: THREE.Material;
  shadow: THREE.Material;
  paint: THREE.Material;
  drape: THREE.BufferGeometry;
  blanket: THREE.BufferGeometry;
  cloth: THREE.Material;
}

const made = new WeakMap<Trash, Shared>();

/** One set per scene, built for whoever asks first. */
function sharedBy(trash: Trash): Shared {
  let shared = made.get(trash);
  if (!shared) {
    const grey = { value: 0 };
    shared = {
      grey,
      material: personMaterial(trash, grey),
      near: trash.keep(personGeometry(true)),
      far: trash.keep(personGeometry(false)),
      shadow: footShadow(trash),
      paint: trash.keep(new THREE.MeshLambertMaterial({ emissive: '#2a2622' })),
      drape: trash.keep(drapeGeometry()),
      blanket: trash.keep(drapeGeometry(true)),
      cloth: clothMaterial(trash, grey),
    };
    made.set(trash, shared);
  }
  return shared;
}

export class Crowd {
  private shared: Shared;
  private near: Figures;
  private far: Figures;
  private shadow: THREE.InstancedMesh;
  /** Drip stands, carts, wheelchairs and drapes: boxes placed by their owners. */
  private boxes: THREE.InstancedMesh;
  private drapes: THREE.InstancedMesh;
  private blankets: THREE.InstancedMesh;
  private pieces = 0;
  private shades = 0;
  /** False when the machine is slow: everybody is drawn with the simple figure. */
  fine = true;
  private eye = new THREE.Vector3();
  private dummy = new THREE.Object3D();
  private colour = new THREE.Color();
  private dull = new THREE.Color();

  /** `places` is the most people this crowd can show. */
  constructor(parent: THREE.Object3D, shapes: Shapes, trash: Trash, _contact: THREE.Texture, private places: number) {
    this.shared = sharedBy(trash);
    this.shadow = new THREE.InstancedMesh(shapes.flat, this.shared.shadow, places);
    this.boxes = new THREE.InstancedMesh(shapes.box, this.shared.paint, Math.ceil(places * 2.5));
    this.drapes = new THREE.InstancedMesh(this.shared.drape, this.shared.cloth, 8);
    this.blankets = new THREE.InstancedMesh(this.shared.blanket, this.shared.cloth, 4);
    for (const mesh of [this.shadow, this.boxes, this.drapes, this.blankets]) {
      mesh.frustumCulled = false;
      mesh.count = 0;
      parent.add(mesh);
    }
    const figures = (geometry: THREE.BufferGeometry): Figures => {
      const own = trash.keep(geometry.clone());
      const data = Object.fromEntries(ATTRIBUTES.map((name) => {
        const attribute = new THREE.InstancedBufferAttribute(new Float32Array(places * SIZE[name]), SIZE[name]);
        attribute.setUsage(THREE.DynamicDrawUsage);
        own.setAttribute(name, attribute);
        return [name, attribute];
      })) as Figures['data'];
      const mesh = new THREE.InstancedMesh(own, this.shared.material, places);
      mesh.frustumCulled = false;
      mesh.count = 0;
      parent.add(mesh);
      return { mesh, data, count: 0 };
    };
    this.near = figures(this.shared.near);
    this.far = figures(this.shared.far);
  }

  /** 0 in colour, towards 1 grey. Everybody in the scene turns grey together. */
  setGrey(grey: number) {
    this.shared.grey.value = grey;
  }

  /** Starts a new picture. */
  begin(camera?: THREE.Camera) {
    if (camera) this.eye.copy(camera.position);
    this.near.count = this.far.count = this.pieces = this.shades = this.drapes.count = this.blankets.count = 0;
  }

  /** `y` is the height of the feet; `fade` goes from 0, there, to 1, out of sight. */
  person(figure: Figure, y: number, fade: number) {
    if (fade >= 1 || this.near.count + this.far.count >= this.places) return;
    const { dummy } = this;
    const distance = Math.hypot(this.eye.x - figure.x, this.eye.y - y, this.eye.z - figure.z);
    const set = this.fine && distance < NEAR ? this.near : this.far;
    const at = set.count++;
    dummy.position.set(figure.x, y, figure.z);
    dummy.rotation.set(0, figure.heading, 0);
    dummy.scale.set(figure.size * figure.width, figure.size, figure.size * (0.5 + figure.width / 2));
    dummy.updateMatrix();
    set.mesh.setMatrixAt(at, dummy.matrix);
    const p = figure.pose;
    const { wear } = figure;
    set.data.body.setXYZW(at, p.hip, p.lean, p.head, p.nod);
    set.data.legs.setXYZW(at, p.legL, p.kneeL, p.legR, p.kneeR);
    set.data.arms.setXYZW(at, p.armL, p.elbowL, p.armR, p.elbowR);
    set.data.paints.setXYZW(at, ...wear.paints);
    set.data.extra.setXYZW(at, ...wear.extra);
    set.data.fade.setX(at, fade);
    if (fade >= 0.5 || figure.lying) return;
    // The soft shadow spreads towards the legs of whoever sits.
    const sits = p.hip < 0.7;
    const forward = sits ? 0.2 : 0;
    dummy.position.set(figure.x + Math.sin(figure.heading) * forward, y + 0.004, figure.z + Math.cos(figure.heading) * forward);
    dummy.scale.set(0.82, 1, sits ? 1.05 : 0.82);
    dummy.updateMatrix();
    this.shadow.setMatrixAt(this.shades++, dummy.matrix);
  }

  /** The boxes of something pushed or laid over somebody, in the owner's frame. */
  props(owner: { x: number; z: number; heading: number }, parts: Part[], y: number) {
    const { dummy, colour } = this;
    const grey = this.shared.grey.value;
    const sin = Math.sin(owner.heading);
    const cos = Math.cos(owner.heading);
    for (const [pz, py, px, sz, sy, sx, paint] of parts) {
      if (this.pieces >= this.boxes.instanceMatrix.count) return;
      dummy.position.set(owner.x + sin * pz + cos * px, y + py + sy / 2, owner.z + cos * pz - sin * px);
      dummy.rotation.set(0, owner.heading, 0);
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      this.boxes.setMatrixAt(this.pieces, dummy.matrix);
      colour.set(paint);
      if (grey) colour.lerp(this.dull.setScalar((colour.r + colour.g + colour.b) / 3), grey);
      this.boxes.setColorAt(this.pieces++, colour);
    }
  }

  /** A cloth over somebody lying on a table, whose own size is 1, or a blanket over somebody on a stretcher. */
  drape(owner: { x: number; z: number; heading: number }, y: number, blanket = false) {
    const mesh = blanket ? this.blankets : this.drapes;
    if (mesh.count >= mesh.instanceMatrix.count) return;
    this.dummy.position.set(owner.x, y, owner.z);
    this.dummy.rotation.set(0, owner.heading, 0);
    this.dummy.scale.set(1, 1, 1);
    this.dummy.updateMatrix();
    mesh.setMatrixAt(mesh.count++, this.dummy.matrix);
  }

  /** Shows nobody until the next picture. */
  hide() {
    this.begin();
    this.end();
  }

  /** Sends the picture to the card. */
  end() {
    for (const set of [this.near, this.far]) {
      set.mesh.count = set.count;
      set.mesh.instanceMatrix.needsUpdate = true;
      for (const name of ATTRIBUTES) set.data[name].needsUpdate = true;
    }
    this.boxes.count = this.pieces;
    this.boxes.instanceMatrix.needsUpdate = true;
    if (this.boxes.instanceColor) this.boxes.instanceColor.needsUpdate = true;
    this.drapes.instanceMatrix.needsUpdate = this.blankets.instanceMatrix.needsUpdate = true;
    this.shadow.count = this.shades;
    this.shadow.instanceMatrix.needsUpdate = true;
  }
}
