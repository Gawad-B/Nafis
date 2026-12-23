// How a body is held: the joint angles for walking, standing, sitting and the other things people do.
// The walking foot that stands stays where it is on the floor. No three.js, so it can be tested.

export type Action = 'stand' | 'walk' | 'sit' | 'bend' | 'talk' | 'push' | 'type' | 'rub' | 'lie';

/** The body in its own size: metres of a person 1.75 m tall. */
export const HIP = 0.93;
export const THIGH = 0.43;
export const SHIN = 0.42;
export const ANKLE = 0.08;
/** One full left-and-right of walking: a step is half of it. */
export const STRIDE = 1.35;
/** The share of a stride each foot spends on the floor. */
export const STANCE = 0.55;
/** Height of the hip with a leg nearly straight under the body. */
const TALL = 0.922;

/** Angles in radians; a positive leg or arm angle swings it forward, a positive knee folds the shin back. */
export interface Pose {
  hip: number; lean: number; head: number; nod: number;
  legL: number; kneeL: number; legR: number; kneeR: number;
  armL: number; elbowL: number; armR: number; elbowR: number;
}

export const blankPose = (): Pose => ({
  hip: HIP, lean: 0, head: 0, nod: 0, legL: 0, kneeL: 0, legR: 0, kneeR: 0, armL: 0.04, elbowL: 0.12, armR: 0.04, elbowR: 0.12,
});

/**
 * Where a walking foot is, seen from the body: ahead of the hip (+) and above its standing height.
 * `k` shortens the steps: for those who push something, the ill and the old.
 */
export function footAt(phase: number, k = 1): { ahead: number; up: number } {
  const p = ((phase % 1) + 1) % 1;
  const stride = STRIDE * k;
  const reach = (stride * STANCE) / 2;
  // On the floor: it goes back exactly as fast as the body goes forward. At both ends of that the ankle
  // is a little raised (heel first, then onto the toes), which lets the leg stay straight.
  if (p < STANCE) {
    const ahead = reach - p * stride;
    const end = Math.max(0, (Math.abs(ahead) - reach * 0.45) / (reach * 0.55));
    return { ahead, up: 0.06 * k * end * end };
  }
  const t = (p - STANCE) / (1 - STANCE);
  return { ahead: -reach + 2 * reach * (t * t * (3 - 2 * t)), up: 0.06 * k + 0.035 * Math.sin(Math.PI * t) };
}

/** Hip and knee angles that put the ankle there. */
export function legTo(hip: number, ahead: number, up: number): { leg: number; knee: number } {
  const down = hip - ANKLE - up;
  const far = Math.min(Math.hypot(ahead, down), THIGH + SHIN - 1e-4);
  const bend = Math.acos(Math.max(-1, Math.min(1, (far * far - THIGH * THIGH - SHIN * SHIN) / (2 * THIGH * SHIN))));
  const leg = Math.atan2(ahead, down) + Math.atan2(SHIN * Math.sin(bend), THIGH + SHIN * Math.cos(bend));
  return { leg, knee: bend };
}

/** Writes the pose into `out`. `walked` is in strides, `time` in seconds, `seed` makes people differ. */
export function poseOf(action: Action, walked: number, time: number, seed: number, out: Pose, k = 1): Pose {
  Object.assign(out, blankPose());
  const t = time + seed * 7.3;
  const sway = Math.sin(t * 0.7) * 0.5 + Math.sin(t * 1.9 + seed) * 0.5;
  out.head = Math.sin(t * 0.31) * 0.25 + Math.sin(t * 0.83) * 0.12;
  out.hip = HIP - 0.012;
  if (action === 'walk' || action === 'push') {
    // As high as the legs that are on the floor allow, so the one that carries stays nearly straight.
    const feet = [footAt(walked, k), footAt(walked + 0.5, k)];
    const long = THIGH + SHIN - 0.004;
    out.hip = Math.min(TALL, ...[0, 1].filter((i) => ((((walked + i * 0.5) % 1) + 1) % 1) < STANCE)
      .map((i) => ANKLE + feet[i].up + Math.sqrt(long * long - feet[i].ahead * feet[i].ahead)));
    ({ leg: out.legL, knee: out.kneeL } = legTo(out.hip, feet[0].ahead, feet[0].up));
    ({ leg: out.legR, knee: out.kneeR } = legTo(out.hip, feet[1].ahead, feet[1].up));
    const swing = Math.cos(walked * Math.PI * 2) * 0.26 * k;
    out.armL = -swing;
    out.armR = swing;
    out.elbowL = 0.25 + Math.max(0, -swing) * 0.5;
    out.elbowR = 0.25 + Math.max(0, swing) * 0.5;
    out.lean = 0.05;
    out.head *= 0.4;
    if (action === 'push') {
      out.armL = out.armR = 0.55;
      out.elbowL = out.elbowR = 0.7;
      out.lean = 0.14;
    }
  } else if (action === 'sit' || action === 'type') {
    out.hip = 0.5;
    out.legL = out.legR = 1.52;
    out.kneeL = out.kneeR = 1.45;
    out.lean = -0.05 + 0.02 * sway;
    out.armL = out.armR = 0.32;
    out.elbowL = out.elbowR = 0.95;
    if (action === 'type') {
      out.lean = 0.12;
      out.armL = out.armR = 0.45;
      out.elbowL = 1.05 + 0.07 * Math.sin(t * 9);
      out.elbowR = 1.05 + 0.07 * Math.sin(t * 7.7);
      out.head *= 0.3;
      out.nod = 0.15;
    }
  } else if (action === 'rub') {
    // Hands together in front, working the gel in.
    out.armL = out.armR = 0.3;
    out.elbowL = 1.25 + 0.12 * Math.sin(t * 11);
    out.elbowR = 1.25 - 0.12 * Math.sin(t * 11);
    out.nod = 0.25;
    out.head *= 0.2;
  } else if (action === 'lie') {
    // On the back on a table, arms by the sides.
    out.hip = 1.07;
    out.lean = -Math.PI / 2;
    out.legL = out.legR = Math.PI / 2;
    out.armL = out.armR = Math.PI / 2;
    out.elbowL = out.elbowR = 0;
    out.head = 0;
  } else if (action === 'bend') {
    out.lean = 0.5 + 0.06 * sway;
    out.armL = 0.55 + 0.12 * Math.sin(t * 1.7);
    out.armR = 0.75 + 0.15 * Math.sin(t * 2.3);
    out.elbowL = 0.6;
    out.elbowR = 0.5;
    out.legL = out.legR = 0.08;
    out.kneeL = out.kneeR = 0.12;
    out.hip = HIP - 0.025;
    out.head *= 0.2;
    out.nod = 0.3;
  } else if (action === 'talk') {
    // One hand makes the point for a while, then rests.
    const turn = Math.max(0, Math.sin(t * 0.55));
    out.armR = 0.08 + turn * (0.35 + 0.12 * Math.sin(t * 3.1));
    out.elbowR = 0.15 + turn * (1.1 + 0.25 * Math.sin(t * 2.6));
    out.nod = 0.07 * Math.sin(t * 2.2);
    out.head *= 0.35;
    out.lean = 0.02 * sway;
  } else {
    // Weight shifting from one foot to the other.
    out.kneeL = Math.max(0, sway) * 0.14;
    out.legL = out.kneeL * 0.5;
    out.kneeR = Math.max(0, -sway) * 0.14;
    out.legR = out.kneeR * 0.5;
    out.lean = 0.015 * sway;
  }
  return out;
}
