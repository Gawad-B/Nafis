// Cars, ambulances, the bus and the people outside the building. An illustration, like the people inside.
// The driving is in sim.ts; this draws it: one instanced mesh per body shape (near and far), one for
// all wheels, and flat quads for the contact shadows and for the light the lamps throw on the ground.
import * as THREE from 'three';
import type { HospitalModel, HospitalResponse, LiveState } from '../../../shared/types';
import type { Shapes, Trash } from '../kit';
import { shadeMaterial } from '../kit';
import { Crowd, clothes } from '../life/crowd';
import type { Figure, Part, Wear } from '../life/crowd';
import { blankPose, poseOf } from '../life/gait';
import { sitePlaces } from '../site';
import { spot } from '../surroundings';
import { makeVehicles, makeWheel } from '../vehicles';
import type { VehicleKind, VehicleModel } from '../vehicles';
import { BEAM, beamTexture, headSpot, tailSpot } from './lamps';
import { Outside } from './outside';
import type { Vehicle } from './sim';
import { MOST } from './walkers';
import type { Stretcher, Walker } from './walkers';

export interface TrafficParts {
  model: HospitalModel;
  hospital: HospitalResponse;
  /** The group of the site, which is always shown. */
  parent: THREE.Group;
  shapes: Shapes;
  trash: Trash;
  /** The soft contact shadow the rest of the scene uses. */
  contact: THREE.Texture;
}

/** Room for this many of each body shape. */
const ROOM: Record<VehicleKind, number> = { sedan: 24, hatch: 24, suv: 24, taxi: 10, ambulance: 3, bus: 2 };
const VEHICLES = 40;
/** Nearer the camera than this, a vehicle gets its detailed body. */
const NEAR_M = 45;
/** Slow enough to be no flicker: blinks per second of the blue light. */
const BLINK_HZ = 1.1;

/** A stretcher on wheels, in its own frame: ahead, up, aside, size and colour. */
const STRETCHER: Part[] = [
  [0, 0.8, 0, 2.06, 0.05, 0.62, '#8d949b'],
  // Mattress, pillow and the rails at both sides.
  [0, 0.85, 0, 2, 0.12, 0.58, '#dcd8cf'], [-0.82, 0.97, 0, 0.32, 0.07, 0.44, '#efece5'],
  ...[-0.305, 0.305].map((x): Part => [0.1, 0.87, x, 1.1, 0.03, 0.02, '#b8bfc5']),
  ...[-0.8, 0.8].flatMap((z) => [-0.26, 0.26].flatMap((x): Part[] => [
    [z, 0.12, x, 0.05, 0.72, 0.05, '#8d949b'], [z, 0, x, 0.14, 0.14, 0.07, '#222426'],
  ])),
];
/** The most figures: those walking, and three to each stretcher. */
const FIGURES = MOST + 6;

interface Body { near: THREE.InstancedMesh; far: THREE.InstancedMesh; model: VehicleModel }

/** One material for every body: paint per vehicle, gloss per part, lamps that light up. */
function bodyMaterial(trash: Trash, grey: THREE.IUniform<number>): THREE.MeshStandardMaterial {
  const material = trash.keep(new THREE.MeshStandardMaterial({ vertexColors: true }));
  material.onBeforeCompile = (shader) => {
    shader.uniforms.grey = grey;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec3 surf; attribute float lamp; attribute vec3 state;
        varying vec3 vSurf; varying float vLamp; varying vec3 vState;`)
      .replace('#include <color_vertex>', `#include <color_vertex>
        #ifdef USE_INSTANCING_COLOR
          // Only painted parts take the vehicle's own colour.
          vColor.rgb = color.rgb * mix(vec3(1.0), instanceColor.rgb, surf.x);
        #endif
        vSurf = surf; vLamp = lamp; vState = state;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float grey;
        varying vec3 vSurf; varying float vLamp; varying vec3 vState;`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vSurf.y;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vSurf.z;')
      .replace('#include <emissivemap_fragment>', `
        if (vLamp > 4.5) totalEmissiveRadiance += diffuseColor.rgb * (0.15 + 0.9 * vState.x);
        else if (vLamp > 3.5) totalEmissiveRadiance += vec3(1.0, 0.6, 0.27) * 0.22 * vState.x;
        else if (vLamp > 2.5) totalEmissiveRadiance += vec3(0.05, 0.22, 1.0) * (0.05 + 1.7 * vState.z);
        else if (vLamp > 1.5) totalEmissiveRadiance += vec3(1.0, 0.06, 0.02) * (0.03 + 0.4 * vState.x + 1.1 * vState.y);
        else if (vLamp > 0.5) totalEmissiveRadiance += vec3(1.0, 0.86, 0.62) * (0.05 + 1.3 * vState.x);`)
      .replace('#include <tonemapping_fragment>', `
        gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(dot(gl_FragColor.rgb, vec3(0.21, 0.72, 0.07))), grey);
        #include <tonemapping_fragment>`);
  };
  return material;
}

export class TrafficView {
  private outside: Outside;
  private crowd: Crowd;
  private wear = new WeakMap<Walker, Wear>();
  private figure: Figure = { x: 0, z: 0, heading: 0, size: 1, width: 1, pose: blankPose(), wear: clothes({ id: 1, seed: 1, role: 'visitor', female: false, old: false }) };
  private bearer = clothes({ id: 3, seed: 2.4, role: 'porter', female: false, old: false });
  private carried = clothes({ id: 5, seed: 3, role: 'patient', female: true, old: true });
  private time = 0;
  private group = new THREE.Group();
  private bodies = {} as Record<VehicleKind, Body>;
  private wheels: THREE.InstancedMesh;
  private farWheels: THREE.InstancedMesh;
  private shadows: THREE.InstancedMesh;
  private heads: THREE.InstancedMesh;
  private tails: THREE.InstancedMesh;
  private blues: THREE.InstancedMesh;
  private grey = { value: 0 };
  private dummy = new THREE.Object3D();
  private colour = new THREE.Color();
  private clock = 0;

  constructor(readonly parts: TrafficParts) {
    const { trash, shapes, model } = parts;
    this.outside = new Outside(sitePlaces(model), new Set(model.beds.filter((b) => b.dept === 'ER').map((b) => b.id)));
    this.group.name = 'traffic';
    parts.parent.add(this.group);
    this.crowd = new Crowd(this.group, shapes, trash, parts.contact, FIGURES);

    const instanced = (geometry: THREE.BufferGeometry, material: THREE.Material, count: number) => {
      const mesh = new THREE.InstancedMesh(geometry, material, count);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.setColorAt(0, this.colour.set('#ffffff'));
      // Its instances move all over the site.
      mesh.frustumCulled = false;
      mesh.count = 0;
      this.group.add(mesh);
      return mesh;
    };
    const paint = bodyMaterial(trash, this.grey);
    for (const [kind, shape] of Object.entries(makeVehicles(trash)) as [VehicleKind, VehicleModel][]) {
      const make = (geometry: THREE.BufferGeometry) => {
        const state = new THREE.InstancedBufferAttribute(new Float32Array(ROOM[kind] * 3), 3);
        geometry.setAttribute('state', state.setUsage(THREE.DynamicDrawUsage));
        return instanced(geometry, paint, ROOM[kind]);
      };
      this.bodies[kind] = { near: make(shape.near), far: make(shape.far), model: shape };
    }
    const wheels = (detail: boolean) => {
      const geometry = makeWheel(trash, detail);
      geometry.setAttribute('state', new THREE.InstancedBufferAttribute(new Float32Array(VEHICLES * 4 * 3), 3));
      return instanced(geometry, paint, VEHICLES * 4);
    };
    this.wheels = wheels(true);
    this.farWheels = wheels(false);

    this.shadows = instanced(shapes.flat, shadeMaterial(trash, parts.contact, 0.55), VEHICLES);
    this.shadows.renderOrder = 2;
    const soft = spot(trash);
    const pool = (opacity: number, map: THREE.Texture = soft) => {
      const mesh = instanced(shapes.flat, trash.keep(new THREE.MeshBasicMaterial({
        map, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending,
      })), VEHICLES);
      mesh.renderOrder = 3;
      return mesh;
    };
    this.heads = pool(0.3, trash.keep(beamTexture()));
    this.tails = pool(0.4);
    this.blues = pool(0.8);
    // The lamps' own colours, or their light would be white until a view is chosen.
    this.setGrey(false);
    this.draw(true);
  }

  setLive(live: LiveState): void {
    this.outside.setLive(live);
  }

  /** In the colour views vehicles and people outside are grey. */
  setGrey(grey: boolean): void {
    this.grey.value = grey ? 1 : 0;
    this.crowd.setGrey(grey ? 0.9 : 0);
    for (const [mesh, colour] of [[this.heads, '#ffe0ad'], [this.tails, '#ff2a14'], [this.blues, '#2f6dff']] as const) {
      (mesh.material as THREE.MeshBasicMaterial).color.set(grey ? '#777777' : colour);
    }
  }

  /** Plays on and redraws. `floor` is the open floor, null for the closed building. True while something moves. */
  step(dtMs: number, floor: number | null, camera: THREE.Camera, still: boolean): boolean {
    void floor;
    // With reduced motion only the parked vehicles stand there.
    if (!still) {
      const dt = dtMs / 1000;
      this.clock += dt;
      this.time += dt;
      this.outside.step(dt);
    }
    this.draw(still, camera);
    this.people(still, camera);
    return !still;
  }

  private groundAt(x: number, z: number): number {
    const { road, bankZ, zebras } = this.outside.sim.places;
    if (z < bankZ + 3 && z > bankZ - 2) return 0.7;
    if (z > road - 0.05 && z < road + 9) return 0.012;
    return Math.abs(x - zebras.loop.x) < 40 && z > zebras.loop.z0 && z < zebras.loop.z1 ? 0.072 : 0.052;
  }

  private people(still: boolean, camera?: THREE.Camera) {
    const { crowd, figure } = this;
    crowd.begin(camera);
    for (const w of this.outside.walkers.list) {
      let wear = this.wear.get(w);
      if (!wear) this.wear.set(w, (wear = clothes(w)));
      figure.x = w.x;
      figure.z = w.z;
      figure.heading = w.heading;
      figure.size = w.size;
      figure.width = 1;
      figure.wear = wear;
      figure.lying = false;
      // With reduced motion nobody is mid-stride, and nobody stands in the road.
      if (still && this.outside.sim.places.road < w.z && w.z < this.outside.sim.places.road + 9) continue;
      const action = still && w.action === 'walk' ? 'stand' : w.action;
      poseOf(action, w.walked, still ? 0 : this.time, w.seed, figure.pose);
      const sits = action === 'sit';
      // A bench is a little higher than the chairs inside.
      crowd.person(figure, this.groundAt(w.x, w.z) + (sits ? 0.05 : 0), w.fade);
    }
    if (!still) for (const s of this.outside.walkers.stretchers) this.stretcher(s);
    crowd.end();
  }

  private stretcher(s: Stretcher) {
    const { crowd, figure } = this;
    const sin = Math.sin(s.heading);
    const cos = Math.cos(s.heading);
    const y = this.groundAt(s.x, s.z);
    const door = this.outside.sim.places.erDoor.x;
    const moving = s.wait <= 0;
    figure.size = 1;
    figure.width = 1;
    figure.heading = s.heading;
    for (const along of [-1.3, 1.3]) {
      figure.x = s.x + sin * along;
      figure.z = s.z + cos * along;
      figure.wear = this.bearer;
      figure.lying = false;
      poseOf(moving ? 'push' : 'stand', s.walked, this.time, along + 2, figure.pose);
      // Through the doors and gone.
      if (figure.x < door) crowd.person(figure, y, 0);
    }
    figure.x = s.x;
    figure.z = s.z;
    if (s.x > door - 0.3) return;
    if (s.full) {
      figure.wear = this.carried;
      figure.lying = true;
      poseOf('lie', 0, this.time, 1, figure.pose);
      crowd.person(figure, y, 0);
      crowd.drape(s, y, true);
    }
    crowd.props(s, STRETCHER, y);
  }

  private put(mesh: THREE.InstancedMesh, x: number, y: number, z: number, sx: number, sy: number, sz: number, yaw: number, roll = 0) {
    const d = this.dummy;
    d.position.set(x, y, z);
    d.rotation.set(0, yaw, roll, 'YZX');
    d.scale.set(sx, sy, sz);
    d.updateMatrix();
    mesh.setMatrixAt(mesh.count++, d.matrix);
  }

  private draw(still: boolean, camera?: THREE.Camera) {
    for (const body of Object.values(this.bodies)) body.near.count = body.far.count = 0;
    this.wheels.count = this.farWheels.count = this.shadows.count = this.heads.count = this.tails.count = this.blues.count = 0;
    const road = this.outside.sim.places.road;
    // A slow swell and fade; steady when nothing may move.
    const blink = still ? 0.6 : Math.max(0, Math.sin(this.clock * Math.PI * 2 * BLINK_HZ)) ** 0.5;
    for (let i = 0; i < this.outside.sim.vehicles.length; i++) {
      const c = this.outside.sim.vehicles[i];
      if (still && c.path) continue;
      this.vehicle(c, c.z > road - 0.2 ? 0.012 : 0.062, blink, camera);
    }
    for (const body of Object.values(this.bodies)) {
      for (const mesh of [body.near, body.far]) {
        mesh.instanceMatrix.needsUpdate = true;
        mesh.instanceColor!.needsUpdate = true;
        mesh.geometry.getAttribute('state').needsUpdate = true;
      }
    }
    for (const mesh of [this.wheels, this.farWheels, this.shadows, this.heads, this.tails, this.blues]) mesh.instanceMatrix.needsUpdate = true;
  }

  private vehicle(c: Vehicle, ground: number, blink: number, camera?: THREE.Camera) {
    const body = this.bodies[c.kind];
    const { length, width, axles, track, wheel } = body.model;
    const near = camera !== undefined && Math.hypot(c.x - camera.position.x, camera.position.y, c.z - camera.position.z) < NEAR_M;
    const mesh = near ? body.near : body.far;
    if (mesh.count >= ROOM[c.kind] || this.shadows.count >= VEHICLES) return;
    const cos = Math.cos(c.a);
    const sin = Math.sin(c.a);
    const yaw = -c.a;
    const beacon = c.beacon ? blink : 0;
    const at = mesh.count;
    this.put(mesh, c.x, ground, c.z, 1, 1, 1, yaw);
    mesh.setColorAt(at, this.colour.set(c.paint));
    mesh.geometry.getAttribute('state').setXYZ(at, c.lights ? 1 : 0, c.lights && c.braking ? 1 : 0, beacon);

    for (let k = 0; k < 4; k++) {
      const front = k < 2;
      const lx = axles[front ? 0 : 1];
      const lz = k % 2 ? track : -track;
      // The wheel has one face, which on the left side is turned about to look outwards.
      const left = lz < 0;
      this.put(near ? this.wheels : this.farWheels, c.x + cos * lx - sin * lz, ground + wheel, c.z + sin * lx + cos * lz,
        wheel, wheel, wheel, yaw - (front ? c.steer : 0) + (left ? Math.PI : 0), left ? c.spin : -c.spin);
    }
    this.put(this.shadows, c.x, ground + 0.022, c.z, length * 1.25, 1, width * 1.55, yaw);
    if (c.lights) {
      const head = headSpot(c, length);
      this.put(this.heads, head.x, ground + 0.045, head.z, BEAM.length, 1, BEAM.width, yaw);
      const tail = tailSpot(c, length);
      const k = c.braking ? 1.45 : 1;
      this.put(this.tails, tail.x, ground + 0.05, tail.z, 2.4 * k, 1, 2.8 * k, yaw);
    }
    if (beacon > 0.05) this.put(this.blues, c.x, ground + 0.055, c.z, 13 * beacon, 1, 13 * beacon, yaw);
  }
}
