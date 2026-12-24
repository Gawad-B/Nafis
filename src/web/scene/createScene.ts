// The hospital scene, free of any framework: give it a container and the building, get back a small
// handle. It renders only when something moves.
import { Post } from './post';
import { Quality } from './quality';
import * as THREE from 'three';
import type { DeptCode, HospitalResponse, LiveState } from '../../shared/types';
import { makeBedKit } from './bedParts';
import { BedsView } from './beds';
import { CameraRig } from './camera';
import { ZONE_COLOURS, waitingColour, waitingPressure } from './colours';
import { waitingFor } from './facts';
import type { Mode } from './colours';
import { buildLayers, lightWindows, tintWindows, washFacade } from './exterior';
import {
  FLOOR_H, buildingBounds, deptPose, easeInOut, floorCount, floorPose, floorY, homePose, roomPose,
  roomRect, slotOfDept, tourPlan,
} from './geometry';
import type { Pose, TourStep } from './geometry';
import { PLATE, buildInterior, paintFloors } from './interiors';
import { makeFoliage } from './foliage';
import { PeopleView } from './life/people';
import { TrafficView } from './traffic/traffic';
import { movePath } from './moves';
import { Trash, makeShapes } from './kit';
import { MovesView } from './movesView';
import { makePhotos } from './photo';
import { buildSurroundings } from './surroundings';
import type { Targets } from './movesView';
import { Highlight, pickAt, pickTransition } from './picking';
import type { Pick } from './picking';
import { buildSite } from './site';
import { roomsNow } from './zoneFacts';
import type { ZoneKey } from './zoneFacts';
import { TriageLamp } from './triageView';
import { ZoneView } from './zoneView';
import { HAZE, SUN_DIR, buildHills, buildSky } from './sky';
import { makeTextures, shadowTexture } from './textures';

const LIFT_M = 16;
const EXPOSURE = 1.32;
/** Under this share of full resolution the picture gets too soft to be worth the speed. */
const MIN_PIXEL_RATIO = 0.7;
const LAYER_MS = 700;
/** Milliseconds between two slices of preparing the floors' people: most of the time stays free. */
const PREPARE_EVERY = 16;

export interface PinPosition { dept: DeptCode; x: number; y: number; visible: boolean }

export interface Stats { calls: number; triangles: number; frames: number; pixelRatio: number; readyMs: number }

/** Where a bed stands on the screen, so that a label or card can be put next to it. */
export interface Mark { x: number; y: number; visible: boolean }
export interface Marks { suggested: Mark; target: Mark }

export interface SceneCallbacks {
  /** The scene changed floor itself (picking, the tour, or a focus call). */
  onFloor(floor: number | null): void;
  onPick(pick: Pick | null): void;
  onHover(hover: { roomId: number; bedId: number | null; x: number; y: number } | null): void;
  onMarks(marks: Marks): void;
  /** Whether a press on this bed may drag it away. */
  canDrag(bedId: number): boolean;
  onDrag(event: { type: 'start'; bedId: number } | { type: 'drop'; bedId: number | null } | { type: 'cancel' }): void;
  onPins(pins: PinPosition[]): void;
  /** Caption of the running tour, or null when it is over. */
  onTour(caption: string | null): void;
  onStats?(stats: Stats): void;
  /** The first picture is there. */
  onReady?(): void;
  onContextLost?(): void;
}

export interface SceneOptions {
  /** Jump instead of flying and easing (reduced motion, screenshots). */
  instant: boolean;
}

export interface SceneData {
  /** Longest open bed request per department, in minutes. */
  longestWait: Partial<Record<DeptCode, number>>;
  /** Beds whose patient is on a ventilator or monitor; only used in equipment mode. */
  flagged: Set<number>;
}

export type HospitalScene = ReturnType<typeof createHospitalScene>;

export function createHospitalScene(
  container: HTMLElement,
  hospital: HospitalResponse,
  callbacks: SceneCallbacks,
  options: SceneOptions,
) {
  const started = performance.now();
  const { model } = hospital;
  const bounds = buildingBounds(model);
  const floors = floorCount(model);

  // Throws when WebGL is missing; the caller shows a message.
  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
  /** Full resolution; a machine that proves too slow draws fewer pixels from then on. */
  const sharp = Math.min(window.devicePixelRatio || 1, 1.5);
  let pixelRatio = sharp;
  renderer.setPixelRatio(pixelRatio);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = EXPOSURE;
  const canvas = renderer.domElement;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', `3D view of ${hospital.name}. Use the floor buttons and the department list to explore it.`);
  canvas.tabIndex = 0;
  container.appendChild(canvas);

  const scene = new THREE.Scene();
  const trash = new Trash();
  const shapes = makeShapes(trash);
  scene.fog = new THREE.Fog(HAZE, 170, 720);
  const tex = makeTextures(trash);
  const contact = shadowTexture(trash);
  const photos = makePhotos(trash);
  const sky = buildSky(trash, photos.sky);
  const foliage = makeFoliage(trash, photos);
  scene.add(sky);

  // Reflections in glass and metal come from the photographed sky, once it has arrived.
  const pmrem = new THREE.PMREMGenerator(renderer);
  let environment: THREE.WebGLRenderTarget | null = null;

  // Blue light from the whole sky and the last warm light from the west. Indoor surfaces light
  // themselves (materials.ts), so nothing has to change when a floor is opened.
  const hemi = new THREE.HemisphereLight('#b4bfdc', '#8a7866', 3.6);
  const sun = new THREE.DirectionalLight('#ffa66a', 1.7);
  const centre = new THREE.Vector3((bounds.minX + bounds.maxX) / 2, 0, (bounds.minZ + bounds.maxZ) / 2);
  sun.position.copy(centre).addScaledVector(SUN_DIR, 150);
  sun.target.position.copy(centre);
  scene.add(hemi, sun, sun.target);

  const site = buildSite(model, hospital.name, shapes, trash, tex, foliage, contact, photos);
  scene.add(buildSurroundings(bounds, site.road, site.lamps, shapes, trash, tex, photos));
  const layers = buildLayers(model, shapes, trash, tex, photos, foliage);
  scene.add(site.group, buildHills(trash, centre.x, centre.z), ...layers.map((l) => l.group));
  const interiors = Array.from({ length: floors }, (_, floor) => buildInterior(model, floor, shapes, trash, tex, foliage, contact, photos, hospital.transitions));
  scene.add(...interiors.map((i) => i.group));
  const lamp = TriageLamp.in(model, trash);
  if (lamp) interiors[lamp.floor].group.add(lamp.group);
  // Before the beds are added: the people read what stands on each floor from its meshes.
  const people = new PeopleView(model, hospital, interiors.map((i) => i.group), shapes, trash, contact);
  // Cars and the people outside, on the site, which is always shown.
  const outdoors = new THREE.Group();
  site.group.add(outdoors);
  /** The switch "People and traffic". */
  let livingOn = true;
  const traffic = new TrafficView({ model, hospital, parent: outdoors, shapes, trash, contact });
  const beds = new BedsView(model, interiors.map((i) => i.group), makeBedKit(trash, tex));

  const hover = new Highlight(scene, trash, '#ffffff', 0.05);
  const selected = new Highlight(scene, trash, '#3ff0d8', 0.09);

  const moves = new MovesView(model, beds, interiors.map((i) => i.group), scene, trash, tex);

  const rig = new CameraRig(canvas, bounds, () => invalidate());
  const zones = new ZoneView(model, hospital, interiors.map((i) => i.group), shapes, trash, container);
  let zoneState = roomsNow(hospital, null);
  zones.update(zoneState, true);

  // ---------- State ----------
  let floor: number | null = null;
  let mode: Mode = 'beds';
  /** What the visitor chose; the tour shows the zones for a moment whatever that is. */
  let chosen: Mode = 'beds';
  const occupied = new Map<number, boolean>();
  let live: LiveState | null = null;
  let data: SceneData = { longestWait: {}, flagged: new Set() };
  let lit = '';
  let zoneFocus: ZoneKey | null = null;
  let atHome = true;
  /** Pixels covered by the overlay at the left, right and bottom. */
  let inset = { left: 0, right: 0, bottom: 0 };
  let size = { w: 1, h: 1 };
  /** How far each layer is lifted away (0..1) and cut open (0..1). */
  const lift = layers.map(() => 0);
  const cut = layers.map(() => 0);
  let tour: { steps: TourStep[]; index: number; timer?: ReturnType<typeof setTimeout> } | null = null;

  const aspect = () => Math.max(0.35, (size.w - inset.left - inset.right) / size.h);
  /** Two views look through the closed building at every bed at once. */
  const seesThrough = () => mode === 'equipment' || mode === 'triage';
  const xray = () => seesThrough() && floor === null;
  const ringBeds = () => beds.setRings(mode === 'equipment' ? data.flagged : null, mode === 'triage' ? new Set(live?.triage?.raised) : null);

  // ---------- Render loop ----------
  let raf = 0;
  let last = 0;
  let frames = 0;
  const stats: Stats = { calls: 0, triangles: 0, frames: 0, pixelRatio, readyMs: 0 };
  let disposed = false;
  /** False while the shaders compile: nothing is drawn yet, so nothing blocks on them. */
  let compiled = false;

  function invalidate() {
    if (!raf && compiled && !disposed && !document.hidden) raf = requestAnimationFrame(frame);
  }

  /** Gets the floors' people ready bit by bit in the gaps between pictures, before anybody asks. */
  let preparing = 0;
  function prepare() {
    if (preparing || disposed) return;
    preparing = window.setTimeout(() => {
      preparing = 0;
      if (people.prepare()) prepare();
    }, PREPARE_EVERY);
  }

  const quality = new Quality();
  const post = new Post(renderer, trash);
  const draw = () => post.render(scene, rig.camera, quality.level.ao);
  function applyQuality() {
    people.setFull(quality.level.crowd);
    pixelRatio = Math.max(MIN_PIXEL_RATIO, sharp * quality.level.ratio);
    renderer.setPixelRatio(pixelRatio);
  }

  /**
   * The walls and roofs turn see-through when a floor is opened, which takes other shaders. Turns them so and
   * gives back how to undo it.
   */
  function seeThrough(): () => void {
    const faded = layers.flatMap((l) => l.materials).filter((m) => !m.transparent);
    const turn = (transparent: boolean) => {
      for (const material of faded) {
        material.transparent = transparent;
        material.needsUpdate = true;
      }
    };
    turn(true);
    return () => turn(false);
  }

  /**
   * Compiles every shader the scene will ever need while there is still no picture. Later it would stop
   * the page for more than half a second in a browser that cannot compile beside the drawing.
   */
  async function compileAll() {
    const cool = moves.warmUp();
    await renderer.compileAsync(scene, rig.camera);
    cool();
    if (disposed) return;
    const back = seeThrough();
    await renderer.compileAsync(scene, rig.camera);
    back();
  }

  /**
   * Draws everything once, floors and all, just before the first picture and in the same frame, so it
   * is never seen. Buffers, textures and shadow shaders are then on the card before they are needed.
   */
  function warm() {
    for (const interior of interiors) interior.group.visible = true;
    draw();
    const back = seeThrough();
    draw();
    back();
    applyLayers();
  }

  function frame(now: number) {
    raf = 0;
    const continuing = last > 0;
    const dt = continuing ? Math.min(64, now - last) : 16;
    const moving = rig.step(dt);
    const easing = beds.step(dt);
    const layering = stepLayers(dt);
    const fading = zones.step(dt);
    const rolling = moves.step(dt, floor);
    if (!rolling && !drag) people.setClear([]);
    rig.camera.updateMatrixWorld();
    sky.position.copy(rig.camera.position);
    // With reduced motion everybody stands or sits still.
    const living = people.step(continuing ? dt : 0, floor, rig.camera, options.instant);
    // Outside goes on when the building is closed too.
    const outside = livingOn && traffic.step(continuing ? dt : 0, floor, rig.camera, options.instant);
    const busy = moving || easing || layering || rolling || fading || living || outside;
    // The time of the first picture says nothing: everything was made ready in it.
    if (continuing && frames > 1 && quality.sample(now - last)) applyQuality();
    if (frames === 0) warm();
    const look = people.watch(floor);
    if (look) {
      atHome = false;
      // Nearer than the view can be turned by hand, for the development page's pictures.
      rig.controls.minDistance = Math.min(rig.controls.minDistance, look.distance);
      rig.jump(look);
      people.step(0, floor, rig.camera, true);
      traffic.step(0, floor, rig.camera, options.instant);
    }
    draw();
    frames += 1;
    if (frames === 1) callbacks.onReady?.();
    emitPins();
    emitMarks();
    zones.place(rig.camera, size.w, size.h, floor);
    if (callbacks.onStats) {
      stats.calls = renderer.info.render.calls;
      stats.triangles = renderer.info.render.triangles;
      stats.frames = frames;
      stats.pixelRatio = pixelRatio;
      stats.readyMs ||= Math.round(performance.now() - started);
      callbacks.onStats(stats);
    }
    if (busy) {
      last = now;
      invalidate();
    } else {
      last = 0;
    }
  }

  // ---------- Floors lifting and cutting ----------
  function applyLayers() {
    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i];
      const up = easeInOut(lift[i]);
      const open = easeInOut(cut[i]);
      layer.group.position.y = up * LIFT_M;
      const alpha = (1 - up) * (xray() ? 0.13 : 1);
      layer.group.visible = alpha > 0.01;
      for (const material of layer.materials) {
        // Glass is see-through to begin with.
        const base = (material.userData.opacity ??= material.opacity) as number;
        const transparent = alpha < 1 || base < 1;
        if (material.transparent !== transparent) {
          material.transparent = transparent;
          material.depthWrite = !transparent;
          material.needsUpdate = true;
        }
        material.opacity = base * alpha;
      }
      layer.facade.scale.y = Math.max(0.001, 1 - open);
      layer.facade.visible = open < 0.999;
    }
    for (let i = 0; i < interiors.length; i++) {
      interiors[i].group.visible = xray() || (cut[i] > 0.02 && lift[i] < 0.02);
    }
    site.canopy.visible = cut[0] < 0.5;
  }

  function approach(values: number[], i: number, goal: number, step: number): boolean {
    if (values[i] === goal) return false;
    values[i] = goal > values[i] ? Math.min(goal, values[i] + step) : Math.max(goal, values[i] - step);
    return true;
  }

  function stepLayers(dt: number): boolean {
    let moving = false;
    const step = options.instant ? 1 : dt / LAYER_MS;
    for (let i = 0; i < layers.length; i++) {
      const lifted = approach(lift, i, floor !== null && i > floor ? 1 : 0, step);
      const opened = approach(cut, i, floor === i ? 1 : 0, step);
      moving ||= lifted || opened;
    }
    if (moving) {
      applyLayers();
    }
    return moving;
  }

  // ---------- Pins ----------
  const point = new THREE.Vector3();
  const pins: PinPosition[] = model.departments.map((d) => ({ dept: d.code, x: 0, y: 0, visible: false }));
  const pinSlots = model.departments.map((d) => slotOfDept(model, d.code));
  function emitPins() {
    const camera = rig.camera;
    for (let i = 0; i < pins.length; i++) {
      const slot = pinSlots[i];
      let visible = floor === null || slot.floor === floor;
      if (floor === null) {
        const face = slot.z + slot.d + 0.6;
        point.set(slot.x + slot.w / 2, floorY(slot.floor) + 2.3, face);
        // The pin sits on the south front, so it is hidden from behind the building.
        visible &&= camera.position.z > face || camera.position.y > bounds.height + 40;
      } else {
        point.set(slot.x + slot.w / 2, floorY(slot.floor) + 3.4, slot.z + 11);
      }
      point.project(camera);
      pins[i].x = ((point.x + 1) / 2) * size.w;
      pins[i].y = ((1 - point.y) / 2) * size.h;
      // On an open floor in the Zones view the rooms carry their own labels.
      visible &&= !(mode === 'zones' && floor !== null);
      pins[i].visible = visible && point.z < 1 && Math.abs(point.x) < 1.05 && Math.abs(point.y) < 1.05;
    }
    callbacks.onPins(pins);
  }

  // ---------- Marks: where the suggested bed and the chosen bed are on the screen ----------
  const marks: Marks = { suggested: { x: 0, y: 0, visible: false }, target: { x: 0, y: 0, visible: false } };
  let markIds = { suggested: null as number | null, target: null as number | null };
  function project(id: number | null, out: Mark) {
    const place = id === null ? undefined : beds.places.get(id);
    out.visible = false;
    if (!place || floor !== place.floor) return;
    point.set(place.x, place.y + 1.25, place.z).project(rig.camera);
    out.x = ((point.x + 1) / 2) * size.w;
    out.y = ((1 - point.y) / 2) * size.h;
    out.visible = point.z < 1 && Math.abs(point.x) < 1 && Math.abs(point.y) < 1;
  }
  function emitMarks() {
    project(markIds.suggested, marks.suggested);
    project(markIds.target, marks.target);
    callbacks.onMarks(marks);
  }

  // ---------- Colour modes ----------
  function tintFor(dept: DeptCode): string | null {
    if (mode === 'waiting') {
      const pending = waitingFor(dept, live);
      return waitingColour(waitingPressure(pending, data.longestWait[dept] ?? 0));
    }
    return null;
  }

  let painted = '';
  function repaint() {
    const key = model.departments.map((d) => tintFor(d.code)).join() + mode
      + (mode === 'zones' ? [...zoneState.values()].map((r) => r.zone).join() + zoneFocus : '');
    if (key === painted) return;
    // Windows carry the zone colour of their room; afterwards they light by who is in again.
    if (mode === 'zones') {
      tintWindows(layers, (roomId) => {
        const now = zoneState.get(roomId);
        return now && (zoneFocus === null || zoneFocus === now.key) ? ZONE_COLOURS[now.zone] : null;
      });
    } else if (painted.includes('zones')) lightWindows(layers, occupied);
    painted = key;
    washFacade(layers, tintFor);
    interiors.forEach((i) => paintFloors(i, tintFor));
    invalidate();
  }

  function applyMode() {
    const equipment = mode === 'equipment';
    const zoned = mode === 'zones';
    const triage = mode === 'triage';
    // Everything but the zone colours steps back: the scene is exposed lower and the furniture greyed.
    renderer.toneMappingExposure = zoned ? EXPOSURE * 0.72 : EXPOSURE;
    zones.show(zoned);
    people.setGrey(mode !== 'beds');
    traffic.setGrey(mode !== 'beds');
    beds.setGrey(zoned);
    for (const interior of interiors) {
      // The equipment stands out against a greyed hospital.
      for (const material of interior.plain) material.color.setScalar(equipment || triage ? 0.62 : zoned ? 0.7 : 1);
      interior.equipment.color.set(equipment ? '#4fd8c0' : zoned || triage ? '#8c8c8c' : '#ffffff');
    }
    ringBeds();
    repaint();
    applyDetail();
    applyLayers();
    invalidate();
  }

  function useMode(next: Mode) {
    if (next === mode) return;
    mode = next;
    applyMode();
  }

  /** Looking through the whole building, the small parts of the beds are not worth drawing. */
  function applyDetail() {
    beds.setDetail(!xray());
  }

  // ---------- Moving about ----------
  function go(pose: Pose, ms: number, done?: () => void) {
    atHome = false;
    if (options.instant) {
      rig.jump(pose);
      done?.();
    } else {
      rig.fly(pose, ms, done);
    }
    invalidate();
  }

  function changeFloor(next: number | null) {
    const value = next === null ? null : Math.max(0, Math.min(floors - 1, next));
    hover.hide();
    callbacks.onHover(null);
    if (value !== floor) {
      floor = value;
      rig.solid = value === null;
      selected.hide();
      if (seesThrough()) applyDetail();
      if (options.instant) {
        layers.forEach((_, i) => {
          lift[i] = floor !== null && i > floor ? 1 : 0;
          cut[i] = floor === i ? 1 : 0;
        });
          applyLayers();
      }
      callbacks.onFloor(floor);
    }
    applyLayers();
    invalidate();
  }

  function stopTour() {
    if (!tour) return;
    clearTimeout(tour.timer);
    tour = null;
    rig.stop();
    selected.hide();
    useMode(chosen);
    callbacks.onTour(null);
    invalidate();
  }

  function tourStep() {
    if (!tour) return;
    const step = tour.steps[tour.index];
    if (!step) {
      stopTour();
      home();
      return;
    }
    changeFloor(step.floor);
    useMode(step.zones ? 'zones' : chosen);
    const room = model.rooms.find((r) => r.id === step.room);
    if (room) selected.show(roomRect(model, room), 1.3);
    callbacks.onTour(step.caption);
    const next = () => {
      if (!tour) return;
      tour.index += 1;
      tourStep();
    };
    if (options.instant) {
      go(step.pose, 0);
      tour.timer = setTimeout(next, step.ms);
    } else {
      go(step.pose, step.ms, next);
    }
  }

  function setFloor(next: number | null) {
    stopTour();
    changeFloor(next);
    if (floor === null) go(homePose(bounds, aspect()), 1100, () => { atHome = true; });
    else go(floorPose(bounds, floor, aspect()), 1100);
    if (floor === null) atHome = true;
  }

  function focusDepartment(code: DeptCode) {
    stopTour();
    const slot = slotOfDept(model, code);
    changeFloor(slot.floor);
    go(deptPose(slot, aspect()), 1200);
  }

  function focusRoom(roomId: number) {
    stopTour();
    const room = model.rooms.find((r) => r.id === roomId);
    if (!room) return;
    const rect = roomRect(model, room);
    changeFloor(rect.floor);
    selected.show(rect, 1.3);
    const headEnd = model.beds.some((b) => b.roomId === roomId);
    // A sheet over the lower part of a phone screen leaves only a band for the room.
    const usable = inset.bottom ? Math.max(0.3, 1 - (inset.bottom + 110) / size.h) : 1;
    go(roomPose(rect, room.side, aspect(), headEnd, usable), 1200);
  }

  function select(roomId: number | null) {
    const room = model.rooms.find((r) => r.id === roomId);
    if (room && floor !== null) selected.show(roomRect(model, room), 1.3);
    else selected.hide();
    invalidate();
  }

  function home() {
    setFloor(null);
  }

  // ---------- Pointer ----------
  let down: { x: number; y: number } | null = null;
  let clickTimer: ReturnType<typeof setTimeout> | undefined;
  const ndc = new THREE.Vector2();
  const aim = (e: MouseEvent) => {
    const box = canvas.getBoundingClientRect();
    return ndc.set(((e.clientX - box.left) / box.width) * 2 - 1, 1 - ((e.clientY - box.top) / box.height) * 2);
  };
  const pick = (e: MouseEvent): Pick | null => {
    if (mode === 'zones' && floor !== null) {
      const t = pickTransition(model, hospital.transitions, rig.camera, aim(e), floor);
      // A screening point lies in the corridor and belongs to no room.
      if (t) return { roomId: t.roomId ?? -1, bedId: null, transition: t.code };
    }
    return pickAt(model, rig.camera, aim(e), floor);
  };
  const interrupt = () => {
    atHome = false;
    stopTour();
    rig.stop();
    invalidate();
  };
  const onDown = (e: PointerEvent) => {
    interrupt();
    down = { x: e.clientX, y: e.clientY };
  };
  const onMove = (e: PointerEvent) => {
    if (e.buttons || e.pointerType === 'touch') return;
    const found = pick(e);
    const room = found && model.rooms.find((r) => r.id === found.roomId);
    canvas.style.cursor = room ? 'pointer' : 'grab';
    if (room) {
      hover.show(roomRect(model, room), floor === null ? FLOOR_H - 0.2 : 1.3);
      const box = canvas.getBoundingClientRect();
      callbacks.onHover({ roomId: room.id, bedId: found.bedId, x: e.clientX - box.left, y: e.clientY - box.top });
    } else {
      hover.hide();
      callbacks.onHover(null);
    }
    invalidate();
  };
  const onLeave = () => {
    hover.hide();
    callbacks.onHover(null);
    invalidate();
  };
  const onUp = (e: PointerEvent) => {
    const start = down;
    down = null;
    if (!start || e.button !== 0 || Math.hypot(e.clientX - start.x, e.clientY - start.y) > 6) return;
    const found = pick(e);
    clearTimeout(clickTimer);
    // Wait a moment: a double click means "go home", not "open".
    clickTimer = setTimeout(() => callbacks.onPick(found), 220);
  };
  const onDouble = () => {
    clearTimeout(clickTimer);
    callbacks.onPick(null);
    home();
  };
  const onLost = (e: Event) => {
    e.preventDefault();
    callbacks.onContextLost?.();
  };
  const onVisible = () => {
    quality.reset();
    invalidate();
  };
  // ---------- Dragging a bed ----------
  // Listened for on the way down to the canvas, so that a press on a draggable bed never turns the camera.
  let drag: { bedId: number; pointer: number; x: number; y: number; started: boolean } | null = null;
  const ray = new THREE.Raycaster();
  const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const spot = new THREE.Vector3();
  const endDrag = () => {
    const held = drag;
    drag = null;
    if (held && canvas.hasPointerCapture(held.pointer)) canvas.releasePointerCapture(held.pointer);
    moves.drop();
    invalidate();
    return held;
  };
  const onGrab = (e: PointerEvent) => {
    if (e.target !== canvas || drag || e.button !== 0 || !e.isPrimary || floor === null) return;
    const found = pick(e);
    if (!found || found.bedId === null || !callbacks.canDrag(found.bedId)) return;
    e.stopPropagation();
    interrupt();
    drag = { bedId: found.bedId, pointer: e.pointerId, x: e.clientX, y: e.clientY, started: false };
    canvas.setPointerCapture(e.pointerId);
    canvas.focus({ preventScroll: true });
  };
  const onDragMove = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.pointer) return;
    e.stopPropagation();
    if (!drag.started) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) <= 6) return;
      drag.started = true;
      moves.lift(drag.bedId);
      callbacks.onDrag({ type: 'start', bedId: drag.bedId });
      canvas.style.cursor = 'grabbing';
    }
    ground.constant = -(floorY(floor ?? 0) + PLATE + 0.35);
    ray.setFromCamera(aim(e), rig.camera);
    if (ray.ray.intersectPlane(ground, spot)) {
      moves.dragTo(spot.x, spot.z);
      if (floor !== null) people.setClear([{ floor, x0: spot.x, z0: spot.z, x1: spot.x, z1: spot.z }]);
    }
    const found = pick(e);
    const box = canvas.getBoundingClientRect();
    callbacks.onHover(found && { roomId: found.roomId, bedId: found.bedId, x: e.clientX - box.left, y: e.clientY - box.top });
    invalidate();
  };
  const onRelease = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.pointer) return;
    e.stopPropagation();
    const found = pick(e);
    const held = endDrag()!;
    canvas.style.cursor = 'grab';
    callbacks.onHover(null);
    // A press without a drag is an ordinary click.
    if (!held.started) callbacks.onPick(found);
    else callbacks.onDrag({ type: 'drop', bedId: found?.bedId ?? null });
  };
  const cancelDrag = () => {
    const held = endDrag();
    if (held?.started) callbacks.onDrag({ type: 'cancel' });
  };
  container.addEventListener('pointerdown', onGrab, true);
  container.addEventListener('pointermove', onDragMove, true);
  container.addEventListener('pointerup', onRelease, true);
  container.addEventListener('pointercancel', cancelDrag, true);
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerleave', onLeave);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('dblclick', onDouble);
  canvas.addEventListener('wheel', interrupt, { passive: true });
  canvas.addEventListener('webglcontextlost', onLost);
  document.addEventListener('visibilitychange', onVisible);

  // ---------- Size ----------
  function resize() {
    renderer.setPixelRatio(pixelRatio);
    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    size = { w, h };
    renderer.setSize(w, h);
    rig.camera.aspect = w / h;
    // With the side panel open, the picture is centred in the space that is left.
    if (inset.left || inset.bottom) rig.camera.setViewOffset(w, h, (inset.right - inset.left) / 2, inset.bottom / 2, w, h);
    else rig.camera.clearViewOffset();
    rig.camera.updateProjectionMatrix();
    if (atHome && !rig.flying && !tour) rig.jump(homePose(bounds, aspect()));
    invalidate();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(container);

  applyLayers();
  resize();
  const first = homePose(bounds, aspect());
  if (options.instant) {
    rig.jump(first);
  } else {
    // The opening flight: down from high and far to the home view.
    rig.jump({ ...first, azimuth: first.azimuth - 0.9, elevation: first.elevation + 0.35, distance: first.distance * 1.45 });
    rig.fly(first, 3200);
  }
  // The driver compiles the shaders side by side; the first frame follows.
  void photos.ready.then(() => {
    if (disposed) return;
    environment = pmrem.fromEquirectangular(photos.sky);
    scene.environment = environment.texture;
    scene.environmentIntensity = 0.9;
    void compileAll().finally(() => {
      compiled = true;
      invalidate();
    });
  });
  void document.fonts.ready.then(() => {
    if (disposed) return;
    site.redrawSigns();
    invalidate();
  });

  /** The next state is a new day: it is shown as it is, with no easing and nothing still rolling. */
  let restarted = false;

  return {
    /** The switch "People and traffic": off takes away the people inside and everything moving outside. */
    setLiving(on: boolean) {
      livingOn = on;
      people.setShown(on);
      outdoors.visible = on;
      invalidate();
    },
    restart() {
      stopTour();
      moves.finish();
      cancelDrag();
      restarted = true;
    },
    setLive(next: LiveState) {
      const instant = options.instant || live === null || restarted || next.nowMin < live.nowMin;
      restarted = false;
      live = next;
      beds.setLive(next.beds, instant);
      if (mode === 'triage') ringBeds();
      lamp?.setLive(next);
      people.setLive(next);
      traffic.setLive(next);
      prepare();
      occupied.clear();
      const status = new Map(next.beds.map((b) => [b.bedId, b.status]));
      for (const bed of model.beds) {
        occupied.set(bed.roomId, occupied.get(bed.roomId) === true || status.get(bed.id) === 'occupied');
      }
      const key = [...occupied.values()].join();
      if (key !== lit) {
        lit = key;
        lightWindows(layers, occupied);
        // The Zones view colours the windows itself, and must do so again.
        painted = '';
      }
      zoneState = roomsNow(hospital, next);
      zones.update(zoneState, instant);
      repaint();
      invalidate();
    },
    setData(next: SceneData) {
      data = next;
      if (mode === 'equipment') ringBeds();
      repaint();
      invalidate();
    },
    setMode(next: Mode) {
      chosen = next;
      useMode(next);
    },
    /** Keeps one legend entry bright and dims the rest; null shows all. */
    setZoneFocus(focus: ZoneKey | null) {
      if (focus === zoneFocus) return;
      zoneFocus = focus;
      zones.setFocus(focus);
      repaint();
      invalidate();
    },
    setFloor,
    setTargets(targets: Targets | null) {
      moves.setTargets(targets);
      markIds.suggested = targets?.suggested ?? null;
      invalidate();
    },
    setTarget(bedId: number | null) {
      markIds.target = bedId;
      invalidate();
    },
    /** Rolls the bed to its new place. Call before the new state is set. */
    roll(from: number, to: number) {
      // The rolling bed has the right of way.
      people.setClear(movePath(model, from, to).flatMap((leg) => leg.points.slice(1).map(([x, z], i) =>
        ({ floor: leg.floor, x0: leg.points[i][0], z0: leg.points[i][1], x1: x, z1: z }))));
      moves.roll(from, to, () => {
        invalidate();
      });
      if (options.instant) moves.finish();
      invalidate();
    },
    cancelDrag,
    focusDepartment,
    focusRoom,
    select,
    home,
    startTour() {
      stopTour();
      callbacks.onPick(null);
      tour = { steps: tourPlan(model, aspect()), index: 0 };
      tourStep();
    },
    stopTour,
    setInset(left: number, right: number, bottom: number) {
      if (left === inset.left && right === inset.right && bottom === inset.bottom) return;
      inset = { left, right, bottom };
      resize();
    },
    resize,
    dispose() {
      disposed = true;
      cancelAnimationFrame(raf);
      clearTimeout(preparing);
      clearTimeout(clickTimer);
      clearTimeout(tour?.timer);
      observer.disconnect();
      container.removeEventListener('pointerdown', onGrab, true);
      container.removeEventListener('pointermove', onDragMove, true);
      container.removeEventListener('pointerup', onRelease, true);
      container.removeEventListener('pointercancel', cancelDrag, true);
      moves.dispose();
      zones.dispose();
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('dblclick', onDouble);
      canvas.removeEventListener('wheel', interrupt);
      canvas.removeEventListener('webglcontextlost', onLost);
      document.removeEventListener('visibilitychange', onVisible);
      rig.dispose();
      scene.traverse((o) => {
        if (o instanceof THREE.InstancedMesh) o.dispose();
      });
      trash.empty();
      environment?.dispose();
      pmrem.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
