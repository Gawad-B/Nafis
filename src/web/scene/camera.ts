// Orbit controls with limits, and eased flights between poses.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { FOV, easeInOut, mixPose, posePosition } from './geometry';
import type { Bounds, Pose } from './geometry';

export class CameraRig {
  readonly camera = new THREE.PerspectiveCamera(FOV, 1, 1, 2200);
  readonly controls: OrbitControls;
  private flight: { from: Pose; to: Pose; t: number; ms: number; done?: () => void } | null = null;
  private bounds: Bounds;
  // Reused every frame of a flight.
  private between: Pose = { target: [0, 0, 0], azimuth: 0, elevation: 0, distance: 0 };
  private at: [number, number, number] = [0, 0, 0];
  /** True while the whole building stands, so the camera must stay outside it. */
  solid = true;

  constructor(element: HTMLElement, bounds: Bounds, onChange: () => void) {
    this.bounds = bounds;
    const c = new OrbitControls(this.camera, element);
    c.enableDamping = true;
    c.dampingFactor = 0.09;
    c.minDistance = 9;
    c.maxDistance = 320;
    // Never under the ground, never straight down the axis.
    c.minPolarAngle = 0.12;
    c.maxPolarAngle = Math.PI * 0.475;
    c.screenSpacePanning = false;
    c.zoomSpeed = 0.9;
    c.addEventListener('change', onChange);
    this.controls = c;
  }

  get flying(): boolean {
    return this.flight !== null;
  }

  pose(): Pose {
    const offset = this.camera.position.clone().sub(this.controls.target);
    const distance = offset.length();
    return {
      target: this.controls.target.toArray(),
      azimuth: Math.atan2(offset.x, offset.z),
      elevation: Math.asin(offset.y / distance),
      distance,
    };
  }

  jump(pose: Pose) {
    this.flight = null;
    this.apply(pose);
    this.controls.update();
  }

  fly(to: Pose, ms: number, done?: () => void) {
    this.flight = { from: this.pose(), to, t: 0, ms, done };
    this.controls.enabled = true;
  }

  stop() {
    this.flight = null;
  }

  /** Returns true while the camera is still moving. */
  step(dtMs: number): boolean {
    const f = this.flight;
    if (f) {
      f.t = Math.min(1, f.t + dtMs / f.ms);
      this.apply(mixPose(f.from, f.to, easeInOut(f.t), this.between));
      if (f.t >= 1) {
        this.flight = null;
        this.controls.update();
        f.done?.();
      }
      return true;
    }
    const moved = this.controls.update();
    this.keepOut();
    return moved;
  }

  dispose() {
    this.controls.dispose();
  }

  private apply(pose: Pose) {
    this.controls.target.set(...pose.target);
    this.camera.position.set(...posePosition(pose, this.at));
    this.camera.lookAt(this.controls.target);
  }

  private keepOut() {
    const t = this.controls.target;
    const b = this.bounds;
    // The point being looked at stays on the site and above ground.
    t.x = THREE.MathUtils.clamp(t.x, b.minX - 20, b.maxX + 20);
    t.y = THREE.MathUtils.clamp(t.y, 0, b.height);
    t.z = THREE.MathUtils.clamp(t.z, b.minZ - 15, b.maxZ + 30);
    const p = this.camera.position;
    p.y = Math.max(p.y, 1.6);
    const margin = 4;
    const inside = this.solid && p.y < b.height + margin &&
      p.x > b.minX - margin && p.x < b.maxX + margin && p.z > b.minZ - margin && p.z < b.maxZ + margin;
    // Zoomed into the walls: rise above the roof instead.
    if (inside) p.y = b.height + margin;
  }
}
