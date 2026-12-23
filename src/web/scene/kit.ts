// Building blocks for the scene. Everything repeated is collected into a Batch and drawn as one
// InstancedMesh, which is what keeps the draw calls low.
import * as THREE from 'three';

/** Remembers every geometry, material and texture, so one call can free them all. */
export class Trash {
  private items = new Set<{ dispose(): void }>();

  keep<T extends { dispose(): void }>(item: T): T {
    this.items.add(item);
    return item;
  }

  empty() {
    for (const item of this.items) item.dispose();
    this.items.clear();
  }
}

/** The unit shapes. Each instance stretches one of these to size. */
export function makeShapes(trash: Trash) {
  return {
    box: trash.keep(new THREE.BoxGeometry(1, 1, 1)),
    bevel: trash.keep(bevelBox()),
    cyl: trash.keep(new THREE.CylinderGeometry(0.5, 0.5, 1, 18)),
    ring: trash.keep(new THREE.TorusGeometry(0.36, 0.14, 8, 24)),
    /** A flat square lying on the ground, for decals. */
    flat: trash.keep(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)),
  };
}
export type Shapes = ReturnType<typeof makeShapes>;

export interface Item {
  x: number; y: number; z: number;
  sx: number; sy: number; sz: number;
  colour: string;
  ry?: number; rx?: number; rz?: number;
}

const dummy = new THREE.Object3D();
const colour = new THREE.Color();

export function place(mesh: THREE.InstancedMesh, i: number, it: Omit<Item, 'colour'>) {
  dummy.position.set(it.x, it.y, it.z);
  dummy.rotation.set(it.rx ?? 0, it.ry ?? 0, it.rz ?? 0);
  dummy.scale.set(it.sx, it.sy, it.sz);
  dummy.updateMatrix();
  mesh.setMatrixAt(i, dummy.matrix);
}

/** Like place(), for the render loop: nothing is allocated. Turns about y only. */
export function placeAt(mesh: THREE.InstancedMesh, i: number, x: number, y: number, z: number, scale: number, turn = 0) {
  dummy.position.set(x, y, z);
  dummy.rotation.set(0, turn, 0);
  dummy.scale.setScalar(scale);
  dummy.updateMatrix();
  mesh.setMatrixAt(i, dummy.matrix);
}

export class Batch {
  readonly items: Item[] = [];

  /** Returns the instance index, so the caller can recolour it later. */
  add(item: Item): number {
    this.items.push(item);
    return this.items.length - 1;
  }

  /** A box given by its lowest corner height and its centre in x and z. */
  box(x: number, y: number, z: number, sx: number, sy: number, sz: number, colourHex: string, ry = 0): number {
    return this.add({ x, y: y + sy / 2, z, sx, sy, sz, colour: colourHex, ry });
  }

  build(geometry: THREE.BufferGeometry, material: THREE.Material, parent: THREE.Object3D): THREE.InstancedMesh | null {
    if (this.items.length === 0) return null;
    const mesh = new THREE.InstancedMesh(geometry, material, this.items.length);
    this.items.forEach((it, i) => {
      place(mesh, i, it);
      mesh.setColorAt(i, colour.set(it.colour));
    });
    mesh.computeBoundingSphere();
    parent.add(mesh);
    return mesh;
  }
}

export function setColour(mesh: THREE.InstancedMesh, i: number, value: THREE.Color | string) {
  mesh.setColorAt(i, typeof value === 'string' ? colour.set(value) : value);
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
}

/**
 * A box whose edges can be rounded in the shader (see `bevel` in materials.ts). Every face has its own
 * four corners; thin strips and corner triangles join them, and they open up when the corners move in.
 * 44 triangles.
 */
export function bevelBox(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const index: number[] = [];
  const ids = new Map<string, number>();
  const sides = [-1, 1];
  // One vertex per face per corner, keyed by the corner and the face's axis.
  const vertex = (c: number[], axis: number) => {
    const key = `${c.join()}:${axis}`;
    let id = ids.get(key);
    if (id === undefined) {
      id = ids.size;
      ids.set(key, id);
      positions.push(c[0] / 2, c[1] / 2, c[2] / 2);
      normals.push(...[0, 1, 2].map((k) => (k === axis ? c[k] : 0)));
    }
    return id;
  };
  // Winding is checked on the opened shape, where no triangle is flat.
  const opened = (id: number, out: THREE.Vector3) => {
    const at = (k: number) => {
      const p = positions[id * 3 + k];
      return p - Math.sign(p) * 0.1 * (1 - Math.abs(normals[id * 3 + k]));
    };
    return out.set(at(0), at(1), at(2));
  };
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const middle = new THREE.Vector3();
  const triangle = (i: number, j: number, k: number) => {
    opened(i, a);
    opened(j, b);
    opened(k, c);
    middle.copy(a).add(b).add(c);
    const facesOut = b.sub(a).cross(c.sub(a)).dot(middle) > 0;
    index.push(i, facesOut ? j : k, facesOut ? k : j);
  };
  const quad = (p: number, q: number, r: number, t: number) => {
    triangle(p, q, r);
    triangle(p, r, t);
  };
  const point = (axis: number, side: number, u: number, v: number) => {
    const out = [0, 0, 0];
    out[axis] = side;
    out[(axis + 1) % 3] = u;
    out[(axis + 2) % 3] = v;
    return out;
  };
  for (let axis = 0; axis < 3; axis++) {
    for (const side of sides) {
      const at = (u: number, v: number) => vertex(point(axis, side, u, v), axis);
      quad(at(-1, -1), at(1, -1), at(1, 1), at(-1, 1));
    }
    // The four edges running along this axis.
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    for (const su of sides) {
      for (const sv of sides) {
        const end = (t: number) => point(axis, t, su, sv);
        quad(vertex(end(-1), u), vertex(end(1), u), vertex(end(1), v), vertex(end(-1), v));
      }
    }
  }
  for (const x of sides) {
    for (const y of sides) {
      for (const z of sides) triangle(vertex([x, y, z], 0), vertex([x, y, z], 1), vertex([x, y, z], 2));
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setIndex(index);
  return geometry;
}

/** A darkening patch laid on a floor or the ground: contact shadow. Never writes depth. */
export function shadeMaterial(trash: Trash, map: THREE.Texture, opacity: number): THREE.MeshBasicMaterial {
  return trash.keep(new THREE.MeshBasicMaterial({
    map,
    transparent: true,
    opacity,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  }));
}
