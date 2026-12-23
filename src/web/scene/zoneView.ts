// The Zones colouring of the open floors: each room's floor filled in its zone colour with a line of the
// same colour along its wall tops, purple stripes on dynamic rooms, slate strips with an arrow where one
// passes from one zone to the next, and a written label for every run of rooms.
import * as THREE from 'three';
import type { HospitalModel, HospitalResponse, Room, TransitionZone } from '../../shared/types';
import { ZONE_COLOURS } from './colours';
import { floorY, placeLabels, roomRect, slotOfDept } from './geometry';
import type { Box, Point } from './geometry';
import { CUT_H } from './geometry';
import { PLATE } from './interiors';
import { placeAt, setColour } from './kit';
import type { Shapes, Trash } from './kit';
import { DYNAMIC_COLOUR, TRANSITION_COLOUR, ZONE_NAMES, runName } from './zoneFacts';
import type { RoomNow, ZoneKey } from './zoneFacts';

const FADE_MS = 600;
/** A room outside the chosen legend entry. */
const DIMMED = new THREE.Color('#333a44');

/** A flat colour seen as it is (no tone mapping), with optional diagonal stripes drawn in world metres. */
function fillMaterial(trash: Trash): THREE.MeshBasicMaterial {
  const material = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.74, depthWrite: false, toneMapped: false });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = `attribute float stripe;\nvarying float vStripe;\nvarying vec2 vMetres;\n${shader.vertexShader}`
      .replace('#include <project_vertex>', `#include <project_vertex>
        vStripe = stripe;
        vec4 at = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
        vMetres = at.xz;`);
    shader.fragmentShader = `varying float vStripe;\nvarying vec2 vMetres;\n${shader.fragmentShader}`
      .replace('#include <color_fragment>', `#include <color_fragment>
        float band = step(0.62, fract((vMetres.x + vMetres.y) / 1.3));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.19, 0.11, 0.58), band * vStripe);`);
  };
  material.customProgramCacheKey = () => 'zone-fill';
  return trash.keep(material);
}

interface FloorMeshes {
  group: THREE.Group;
  rooms: Room[];
  fill: THREE.InstancedMesh;
  /** Four lines per room, round its wall tops. */
  lines: THREE.InstancedMesh;
  passages: THREE.InstancedMesh;
  passageList: TransitionZone[];
  arrows: THREE.InstancedMesh;
}

/** `size`: width and depth in metres of the rooms or the passage the label names, centred on x, z. */
interface Label { el: HTMLSpanElement; floor: number; x: number; y: number; z: number; size: [number, number]; priority: number; w: number }

export class ZoneView {
  private floors: FloorMeshes[] = [];
  private labels: Label[] = [];
  private layer = document.createElement('div');
  private state = new Map<number, RoomNow>();
  private focus: ZoneKey | null = null;
  private colours = new Map<number, { now: THREE.Color; from: THREE.Color; to: THREE.Color; t: number }>();
  private moving = new Set<number>();
  private point = new THREE.Vector3();

  constructor(
    private model: HospitalModel, hospital: HospitalResponse, parents: THREE.Group[], shapes: Shapes, trash: Trash,
    container: HTMLElement,
  ) {
    const fill = fillMaterial(trash);
    const lines = trash.keep(new THREE.MeshBasicMaterial({ toneMapped: false }));
    // A chevron lying flat, pointing towards +z.
    const chevron = new THREE.Shape();
    chevron.moveTo(-0.5, -0.1);
    chevron.lineTo(0, 0.4);
    chevron.lineTo(0.5, -0.1);
    chevron.lineTo(0.5, -0.45);
    chevron.lineTo(0, 0.05);
    chevron.lineTo(-0.5, -0.45);
    const arrow = trash.keep(new THREE.ShapeGeometry(chevron).rotateX(Math.PI / 2));
    const white = trash.keep(new THREE.MeshBasicMaterial({ color: '#ffffff', side: THREE.DoubleSide, toneMapped: false }));

    parents.forEach((parent, floor) => {
      const rooms = model.rooms.filter((r) => roomRect(model, r).floor === floor);
      const passageList = hospital.transitions.filter((t) => slotOfDept(model, t.dept).floor === floor);
      const flat = trash.keep(shapes.box.clone());
      flat.setAttribute('stripe', new THREE.InstancedBufferAttribute(new Float32Array(rooms.length), 1));
      const plain = trash.keep(shapes.box.clone());
      plain.setAttribute('stripe', new THREE.InstancedBufferAttribute(new Float32Array(passageList.length), 1));
      const meshes: FloorMeshes = {
        group: new THREE.Group(),
        rooms,
        passageList,
        fill: new THREE.InstancedMesh(flat, fill, rooms.length),
        lines: new THREE.InstancedMesh(shapes.box, lines, rooms.length * 4),
        passages: new THREE.InstancedMesh(plain, fill, passageList.length),
        arrows: new THREE.InstancedMesh(arrow, white, passageList.length),
      };
      const y = floorY(floor) + PLATE;
      const dummy = new THREE.Object3D();
      const put = (mesh: THREE.InstancedMesh, i: number, x: number, h: number, z: number, sx: number, sy: number, sz: number) => {
        dummy.position.set(x, h, z);
        dummy.scale.set(sx, sy, sz);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      };
      rooms.forEach((room, i) => {
        const r = roomRect(model, room);
        const cx = r.x + r.w / 2;
        const cz = r.z + r.d / 2;
        put(meshes.fill, i, cx, y + 0.02, cz, r.w - 0.22, 0.012, r.d - 0.16);
        const top = y + CUT_H + 0.03;
        put(meshes.lines, i * 4, cx, top, r.z + 0.14, r.w - 0.22, 0.04, 0.11);
        put(meshes.lines, i * 4 + 1, cx, top, r.z + r.d - 0.14, r.w - 0.22, 0.04, 0.11);
        put(meshes.lines, i * 4 + 2, r.x + 0.14, top, cz, 0.11, 0.04, r.d - 0.22);
        put(meshes.lines, i * 4 + 3, r.x + r.w - 0.14, top, cz, 0.11, 0.04, r.d - 0.22);
        this.colours.set(room.id, { now: new THREE.Color(), from: new THREE.Color(), to: new THREE.Color(), t: 1 });
      });
      passageList.forEach((t, i) => {
        const slot = slotOfDept(model, t.dept);
        const cx = slot.x + t.x + t.w / 2;
        const cz = slot.z + t.z + t.d / 2;
        put(meshes.passages, i, cx, y + 0.04, cz, t.w - 0.14, 0.012, t.d - 0.1);
        setColour(meshes.passages, i, TRANSITION_COLOUR);
        // The arrow points the way from the cleaner-rule side to the stricter one.
        const room = model.rooms.find((r) => r.id === t.roomId);
        const turn = room ? (room.side === 'N' ? Math.PI : 0) : t.x === 0 ? Math.PI / 2 : -Math.PI / 2;
        placeAt(meshes.arrows, i, cx, y + 0.06, cz, 1, turn);
      });
      for (const mesh of [meshes.fill, meshes.lines, meshes.passages, meshes.arrows]) {
        mesh.instanceMatrix.needsUpdate = true;
        mesh.computeBoundingSphere();
        meshes.group.add(mesh);
      }
      meshes.group.visible = false;
      parent.add(meshes.group);
      this.floors.push(meshes);
    });

    this.layer.className = 'hv-zone-labels';
    this.layer.setAttribute('aria-hidden', 'true');
    this.layer.hidden = true;
    container.appendChild(this.layer);
  }

  get shown(): boolean {
    return !this.layer.hidden;
  }

  show(on: boolean) {
    this.layer.hidden = !on;
    for (const floor of this.floors) floor.group.visible = on;
  }

  /** New zones from the live beds. `instant` skips the fade (first state, reduced motion). */
  update(state: Map<number, RoomNow>, instant: boolean) {
    const key = (s: Map<number, RoomNow>) => [...s.values()].map((r) => r.zone).join();
    const same = this.state.size > 0 && key(state) === key(this.state);
    this.state = state;
    if (same) return;
    this.paint(instant);
    this.writeLabels();
  }

  setFocus(focus: ZoneKey | null) {
    this.focus = focus;
    this.paint(true);
    this.writeLabels();
  }

  private paint(instant: boolean) {
    for (const floor of this.floors) {
      const stripe = floor.fill.geometry.getAttribute('stripe') as THREE.BufferAttribute;
      floor.rooms.forEach((room, i) => {
        const now = this.state.get(room.id);
        const colour = this.colours.get(room.id)!;
        if (!now) return;
        const dim = this.focus !== null && this.focus !== now.key;
        const to = new THREE.Color(ZONE_COLOURS[now.zone]);
        if (dim) to.lerp(DIMMED, 0.85);
        stripe.setX(i, now.room.dynamic && !dim ? 1 : 0);
        for (let side = 0; side < 4; side++) {
          setColour(floor.lines, i * 4 + side, dim ? '#4a515b' : now.room.dynamic ? DYNAMIC_COLOUR : ZONE_COLOURS[now.zone]);
        }
        if (instant) {
          colour.now.copy(to);
          colour.to.copy(to);
          colour.t = 1;
        } else if (!to.equals(colour.to)) {
          colour.from.copy(colour.now);
          colour.to.copy(to);
          colour.t = 0;
          this.moving.add(room.id);
        }
        setColour(floor.fill, i, colour.now);
      });
      stripe.needsUpdate = true;
      const passagesDim = this.focus !== null && this.focus !== 'transition';
      floor.passageList.forEach((_, i) => setColour(floor.passages, i, passagesDim ? '#333a44' : TRANSITION_COLOUR));
      floor.arrows.visible = !passagesDim;
    }
  }

  /** Returns true while a room is still changing colour. */
  step(dtMs: number): boolean {
    for (const id of this.moving) {
      const c = this.colours.get(id)!;
      c.t = Math.min(1, c.t + dtMs / FADE_MS);
      c.now.lerpColors(c.from, c.to, c.t);
      for (const floor of this.floors) {
        const i = floor.rooms.findIndex((r) => r.id === id);
        if (i >= 0) setColour(floor.fill, i, c.now);
      }
      if (c.t >= 1) this.moving.delete(id);
    }
    return this.moving.size > 0;
  }

  /** One label per run of neighbouring rooms in the same zone, one per passage kind and side. */
  private writeLabels() {
    this.layer.textContent = '';
    this.labels = [];
    const add = (text: string, dot: string, floor: number, x: number, y: number, z: number, size: [number, number], priority: number) => {
      const el = document.createElement('span');
      el.className = 'hv-zone-label';
      const mark = document.createElement('i');
      mark.style.background = dot;
      el.append(mark, text);
      this.layer.appendChild(el);
      this.labels.push({ el, floor, x, y, z, size, priority, w: 0 });
    };
    this.floors.forEach((meshes, floor) => {
      const y = floorY(floor) + PLATE + CUT_H;
      const kind = (room: Room) => {
        const now = this.state.get(room.id)!;
        return `${room.dept}${room.side}${now.zone}${now.room.dynamic}`;
      };
      let run: Room[] = [];
      const flush = () => {
        if (run.length === 0) return;
        const now = this.state.get(run[0].id)!;
        if (this.focus === null || this.focus === now.key) {
          const first = roomRect(this.model, run[0]);
          const width = run.reduce((sum, r) => sum + r.w, 0);
          const words = now.room.dynamic ? `dynamic, now ${now.zone}` : `${ZONE_NAMES[now.zone].toLowerCase()} zone`;
          // When space is short: a room that is red now, then the green areas, then the rest by size.
          const rank = now.because ? 4 : now.zone === 'green' ? 3 : 1;
          add(`${runName(run.map((r) => r.type))}, ${words}`, now.room.dynamic ? DYNAMIC_COLOUR : ZONE_COLOURS[now.zone],
            floor, first.x + width / 2, y, first.z + first.d / 2, [width, first.d], rank + (width * first.d) / 1e4);
        }
        run = [];
      };
      for (const room of meshes.rooms) {
        if (!this.state.has(room.id)) continue;
        if (run.length && kind(run[run.length - 1]) !== kind(room)) flush();
        run.push(room);
      }
      flush();
      // The passages are many and alike: one label for each kind on a floor is enough.
      if (this.focus === null || this.focus === 'transition') {
        for (const type of ['screening', 'anteroom'] as const) {
          const t = meshes.passageList.find((p) => p.kind === type);
          if (!t) continue;
          const slot = slotOfDept(this.model, t.dept);
          add(type === 'screening' ? 'Transition: screening' : 'Transition: anteroom', TRANSITION_COLOUR,
            floor, slot.x + t.x + t.w / 2, y - 0.8, slot.z + t.z + t.d / 2, [t.w, t.d], 2);
        }
      }
    });
  }

  /** The cards over the picture, in the picture's own pixels. */
  private cards(): Box[] {
    const view = this.layer.getBoundingClientRect();
    const over = this.layer.parentElement?.parentElement?.querySelectorAll('[data-obstacle], .hv-panel') ?? [];
    return [...over].map((o) => {
      const r = o.getBoundingClientRect();
      return { x: r.left - view.left + r.width / 2, y: r.top - view.top + r.height / 2, w: r.width, h: r.height };
    });
  }

  private toScreen(camera: THREE.Camera, width: number, height: number, x: number, y: number, z: number): Point {
    this.point.set(x, y, z).project(camera);
    return { x: ((this.point.x + 1) / 2) * width, y: ((1 - this.point.y) / 2) * height };
  }

  /** Puts the labels over their rooms, clear of the cards and of each other. */
  place(camera: THREE.Camera, width: number, height: number, floor: number | null) {
    if (this.layer.hidden) return;
    const wanted: (Box & { priority: number; over: Point[]; label: Label })[] = [];
    for (const label of this.labels) {
      label.el.style.visibility = 'hidden';
      this.point.set(label.x, label.y, label.z).project(camera);
      if (label.floor !== floor || this.point.z >= 1 || Math.abs(this.point.x) >= 1 || Math.abs(this.point.y) >= 1) continue;
      // Measured once; a label of a hidden layer has no width yet.
      label.w ||= label.el.offsetWidth;
      const [w, d] = label.size;
      const over = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) =>
        this.toScreen(camera, width, height, label.x + (i * w) / 2, label.y, label.z + (j * d) / 2));
      wanted.push({
        ...this.toScreen(camera, width, height, label.x, label.y, label.z), w: label.w || 180, h: 24,
        priority: label.priority, over, label,
      });
    }
    placeLabels(wanted, this.cards(), width, height).forEach((at, i) => {
      if (!at) return;
      const { el } = wanted[i].label;
      el.style.visibility = 'visible';
      el.style.transform = `translate(-50%, -50%) translate(${Math.round(at.x)}px, ${Math.round(at.y)}px)`;
    });
  }

  dispose() {
    this.layer.remove();
  }
}
