// The pure helpers behind the 3D scene: geometry, colours, pins and the tour.
import * as THREE from 'three';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { BED_SIZE, buildHospital } from '../src/core/building';
import { QUALITY_STEPS, Quality } from '../src/web/scene/quality';
import { LEVEL_COLOURS, aiLamp, bedLook, mix, toMode, waitingColour, waitingPressure } from '../src/web/scene/colours';
import {
  bedPosition, bedTurn, buildingBounds, coreGaps, declutter, floorY, placeLabels, touches, mixPose, posePosition, roomRect, tourPlan,
} from '../src/web/scene/geometry';
import type { Pose } from '../src/web/scene/geometry';
import { sinceIso, urgentIn, waitingFor } from '../src/web/scene/facts';
import {
  IDLE, allowedChoices, alongPath, byDepartment, bedsKey, listDiffers, withLive, floorCounts, movePath, moveRequest, needsReason,
  piecesOf, reduceMove, reasonOk, refusalWords, whyNot,
} from '../src/web/scene/moves';
import type { MoveState } from '../src/web/scene/moves';
import type { HospitalResponse, LiveState, MoveOptions, RequestView } from '../src/shared/types';
import { DEPT_RISK, zoneReport } from '../src/core/zones';
import { COUNTDOWN_S, START_MIN, confirmWords, endedShort, endedWords, firstLeft } from '../src/web/scene/reset';
import { RESTART_AFTER_MS } from '../src/server/live-hospital';
import { PLATE, buildInterior } from '../src/web/scene/interiors';
import { Trash, makeShapes } from '../src/web/scene/kit';
import { readFloor } from '../src/web/scene/life/obstacles';
import { MovesView } from '../src/web/scene/movesView';
import { makeOrder } from '../src/web/live';
import { api, setRun } from '../src/web/api';
import { LIVE_START_MIN } from '../src/etl/generate';
import { runName, roomsNow, zoneShares, zoneWords } from '../src/web/scene/zoneFacts';

const model = buildHospital();

describe('start again', () => {
  it('names the start the data really has', () => {
    expect(START_MIN).toBe(LIVE_START_MIN);
    expect(confirmWords()).toBe('Start again from Sunday 5 April 2026, 08:00? All moves and decisions since then are deleted. Saved simulation results stay.');
    const [end, ends] = ['2026-10-03T08:30:00', 'The patient data ends here (Saturday 3 October 2026, 08:30).'];
    expect(endedWords(end, null)).toBe(`${ends} Start again to see more.`);
    expect(endedWords(end, 14)).toBe(`${ends} The hospital starts again in 14 seconds.`);
    expect(endedWords(end, 1)).toBe(`${ends} The hospital starts again in 1 second.`);
    expect(endedWords(end, 0)).toBe(`${ends} Starting again...`);
    expect(endedShort(14)).toContain('14 s');
  });

  it('counts from 20 to 0, also when the clock of the browser is wrong', () => {
    expect(COUNTDOWN_S * 1000).toBe(RESTART_AFTER_MS);
    const at = 1_700_000_000_000;
    expect(firstLeft(at, at - 14_000)).toBe(14_000);
    // The start is under way.
    expect(firstLeft(at, at + 3000)).toBe(0);
    for (const wrong of [-3_600_000, -40_000, 40_000, 3_600_000]) expect(firstLeft(at, at + wrong)).toBe(20_000);
  });
});

describe('the mode in the address', () => {
  it('takes the four modes and nothing else', () => {
    expect(['beds', 'triage', 'waiting', 'zones', 'equipment'].map(toMode)).toEqual(['beds', 'triage', 'waiting', 'zones', 'equipment']);
    expect([null, undefined, '', 'Zones', 'toString'].map(toMode)).toEqual(['beds', 'beds', 'beds', 'beds', 'beds']);
  });
});

describe('zone labels', () => {
  it('names rooms while there are at most two kinds', () => {
    expect(runName(['office', 'office', 'meeting'])).toBe('Offices and meeting room');
    expect(runName(['reception'])).toBe('Reception');
    expect(runName(['lab', 'lab', 'lab'])).toBe('3 × laboratory');
    expect(runName(['ct', 'mri', 'control'])).toBe('Rooms');
    expect(runName(['xray', 'ultrasound', 'ultrasound'])).toBe('X-ray and ultrasound');
  });

  it('moves a label off a card and off another label, and keeps the more important one in place', () => {
    const label = (x: number, priority: number) => ({ x, y: 100, w: 100, h: 24, priority });
    const [a, b] = placeLabels([label(200, 1), label(200, 4)], [], 800, 600);
    expect(b).toEqual({ x: 200, y: 100 });
    expect(a!.y).not.toBe(100);
    const card = { x: 50, y: 100, w: 100, h: 200 };
    const [c] = placeLabels([label(90, 3)], [card], 800, 600);
    expect(c!.x - 50).toBeGreaterThanOrEqual(100);
    expect(placeLabels([label(400, 1)], [{ x: 400, y: 100, w: 800, h: 600 }], 800, 600)).toEqual([null]);
  });

  it('never moves a label off the rooms it names', () => {
    const room = [{ x: 370, y: 80 }, { x: 430, y: 80 }, { x: 430, y: 120 }, { x: 370, y: 120 }];
    const label = { x: 400, y: 100, w: 100, h: 24, priority: 1, over: room };
    expect(touches(label, room)).toBe(true);
    expect(touches({ ...label, x: 500 }, room)).toBe(false);
    // A card over the whole room: no place that still touches it, so no label.
    expect(placeLabels([label], [{ x: 400, y: 100, w: 90, h: 90 }], 800, 600)).toEqual([null]);
  });
});

describe('zones view', () => {
  const report = zoneReport(model, DEPT_RISK);
  const hospital: HospitalResponse = {
    name: 'Test', model, zones: [], roomZones: report.rooms, transitions: report.transitions,
  };

  it('shows the same floor shares as the zone report', () => {
    const shares = zoneShares(hospital);
    for (const a of report.area) {
      const key = a.label.toLowerCase() as keyof typeof shares;
      if (key in shares) expect(shares[key]).toBeCloseTo(a.share);
    }
  });

  it('says why a dynamic room is red', () => {
    const room = model.rooms.find((r) => r.code === 'ER-N4')!;
    const bed = model.beds.find((b) => b.roomId === room.id)!;
    const live = { beds: [{ bedId: bed.id, isolation: 'airborne' }] } as unknown as LiveState;
    const now = roomsNow(hospital, live).get(room.id)!;
    expect([now.zone, now.key]).toEqual(['red', 'dynamic']);
    expect(zoneWords(now)).toBe('Dynamic, now red: a patient needs airborne isolation');
    expect(zoneWords(roomsNow(hospital, null).get(room.id)!)).toContain('yellow now');
  });
});

describe('picture quality', () => {
  const run = (q: Quality, ms: number, frames: number) => {
    for (let i = 0; i < frames; i++) q.sample(ms);
  };
  it('keeps the full picture at a smooth rate, a rare long frame and all', () => {
    const q = new Quality();
    for (let i = 0; i < 50; i++) {
      run(q, 17, 40);
      q.sample(250);
    }
    expect(q.step).toBe(0);
  });
  it('steps down before 30 frames a second are lost: a slow median, or many long frames', () => {
    const median = new Quality();
    run(median, 25, 200);
    expect(median.step).toBe(1);
    const long = new Quality();
    for (let i = 0; i < 20; i++) {
      run(long, 17, 9);
      long.sample(50);
    }
    expect(long.step).toBeGreaterThan(0);
  });
  it('takes away people first, then corner shading, then sharpness', () => {
    for (let i = 1; i < QUALITY_STEPS.length; i++) {
      const [a, b] = [QUALITY_STEPS[i - 1], QUALITY_STEPS[i]];
      expect(Number(b.crowd) <= Number(a.crowd) && Number(b.ao) <= Number(a.ao) && b.ratio <= a.ratio).toBe(true);
    }
    expect(QUALITY_STEPS[1]).toEqual({ ...QUALITY_STEPS[0], crowd: false });
    expect(QUALITY_STEPS[2]).toEqual({ ...QUALITY_STEPS[1], ao: false });
  });
  it('steps down on a slow median, not back up after a moment, and stops at the last step', () => {
    const q = new Quality();
    run(q, 50, 20 + 40);
    expect(q.step).toBe(1);
    run(q, 8, 2000);
    expect(q.step).toBe(1);
    run(q, 80, 2000);
    expect(q.step).toBe(QUALITY_STEPS.length - 1);
  });
  it('takes one step back after twenty good seconds, twice at most, so that it cannot flicker', () => {
    const q = new Quality();
    run(q, 50, 60);
    expect(q.step).toBe(1);
    // 60 pictures a second: 15 s are not enough, 25 s are.
    run(q, 16.7, 900);
    expect(q.step).toBe(1);
    run(q, 16.7, 600);
    expect(q.step).toBe(0);
    /** Slow until the picture is made simpler once, then two good minutes. */
    const again = () => {
      while (!q.sample(50));
      run(q, 16.7, 7200);
    };
    again();
    expect(q.step, 'the second time').toBe(0);
    again();
    expect(q.step, 'never a third time').toBe(1);
  });
  it('stays where it is when the good stretch is uneven, below the rate of the screen, or broken off', () => {
    const uneven = new Quality();
    run(uneven, 50, 60);
    for (let i = 0; i < 300; i++) {
      run(uneven, 16.7, 9);
      uneven.sample(25);
    }
    expect(uneven.step).toBe(1);
    // A screen of 120 a second, of which every other picture is missed.
    const missed = new Quality();
    run(missed, 8.3, 600);
    run(missed, 50, 60);
    run(missed, 16.7, 6000);
    expect(missed.step).toBe(1);
    const broken = new Quality();
    run(broken, 50, 60);
    for (let i = 0; i < 5; i++) {
      run(broken, 16.7, 900);
      broken.reset();
    }
    expect(broken.step).toBe(1);
  });
  it('ignores the frames right after a shader compile', () => {
    const q = new Quality();
    q.reset();
    run(q, 100, 10);
    expect(q.step).toBe(0);
  });
});

describe('building geometry', () => {
  it('finds the two stair cores between the three wings', () => {
    expect(coreGaps(model).map((g) => [g.x, g.w])).toEqual([[30, 6], [66, 6]]);
  });

  it('keeps every room inside the building and every bed inside its room', () => {
    const b = buildingBounds(model);
    for (const bed of model.beds) {
      const room = roomRect(model, model.rooms.find((r) => r.id === bed.roomId)!);
      const p = bedPosition(model, bed);
      expect(p.x).toBeGreaterThan(room.x);
      expect(p.x).toBeLessThan(room.x + room.w);
      expect(p.z).toBeGreaterThan(room.z);
      expect(p.z).toBeLessThan(room.z + room.d);
      expect(room.x + room.w).toBeLessThanOrEqual(b.maxX);
      expect(p.floor).toBe(room.floor);
    }
  });

  it('follows the model when a department moves to another slot', () => {
    const moved = structuredClone(model);
    moved.departments.find((d) => d.code === 'ICU')!.slotId = 9;
    const room = moved.rooms.find((r) => r.dept === 'ICU')!;
    expect(roomRect(moved, room).floor).toBe(3);
  });
});

describe('camera poses', () => {
  const pose: Pose = { target: [0, 0, 0], azimuth: 3, elevation: 0, distance: 10 };

  it('places azimuth 0 to the south', () => {
    expect(posePosition({ ...pose, azimuth: 0 })).toEqual([0, 0, 10]);
  });

  it('turns the short way between two poses', () => {
    const half = mixPose(pose, { ...pose, azimuth: -3 }, 0.5);
    expect(Math.abs(half.azimuth)).toBeCloseTo(Math.PI, 5);
  });

  it('plans a tour of about forty seconds through every floor and one intensive care room', () => {
    const steps = tourPlan(model, 16 / 9);
    const seconds = steps.reduce((sum, s) => sum + s.ms, 0) / 1000;
    expect(seconds).toBeGreaterThan(35);
    expect(seconds).toBeLessThan(45);
    expect(new Set(steps.map((s) => s.floor))).toEqual(new Set([null, 0, 1, 2, 3]));
    expect(model.rooms.find((r) => r.id === steps.at(-1)!.room)!.type).toBe('icu');
  });
});

describe('pins', () => {
  const pin = (id: string, x: number, priority: number) => ({ id, x, y: 0, w: 80, h: 24, priority });

  it('drops the less important of two overlapping pins', () => {
    expect([...declutter([pin('a', 0, 1), pin('b', 40, 2), pin('c', 200, 1)])].sort()).toEqual(['b', 'c']);
  });
});

describe('triage in 3D', () => {
  it('has another colour for every level', () => {
    expect(new Set(Object.values(LEVEL_COLOURS)).size).toBe(5);
  });

  it('shows with the lamp whether the AI is off, silent, silenced by the watch or speaking', () => {
    const lamp = (ai: 0 | 1 | 2 | 3, silencedByWatch: string | null = null) => aiLamp({ ai, silencedByWatch });
    const all = [lamp(0), lamp(1), lamp(1, 'too many warnings'), lamp(2)];
    expect(new Set(all.map((l) => l.colour)).size).toBe(4);
    expect(lamp(1, 'too many warnings').words).toBe('Silenced by the watch');
    expect(lamp(3).words).not.toBe(lamp(2).words);
  });

  it('counts the patients on level 1 and 2 in the beds of a department', () => {
    const bed = (bedId: number, acuity: number | null, status = 'occupied') => ({ bedId, acuity, status });
    const live = { beds: [bed(1, 1), bed(2, 2), bed(3, 3), bed(4, 2), bed(5, null, 'cleaning')] } as unknown as LiveState;
    expect(urgentIn(new Set([1, 2, 3, 5]), live)).toBe(2);
    expect(urgentIn(new Set([1]), null)).toBe(0);
  });
});

describe('colours', () => {
  it('shows a boarding patient as waiting to move', () => {
    expect(bedLook({ status: 'occupied', boarding: true })).toBe('waiting');
    expect(bedLook({ status: 'cleaning', boarding: false })).toBe('cleaning');
    expect(bedLook(undefined)).toBe('available');
  });

  it('goes from neutral to red as the queue grows and waits lengthen', () => {
    expect(waitingPressure(0, 600)).toBe(0);
    expect(waitingPressure(1, 30)).toBeLessThan(waitingPressure(4, 30));
    expect(waitingPressure(2, 30)).toBeLessThan(waitingPressure(2, 240));
    expect(waitingPressure(9, 999)).toBe(1);
    expect(waitingColour(1)).toBe('#d63f3c');
    expect(mix('#000000', '#ffffff', 0.5)).toBe('#808080');
  });
});

const idOf = (code: string) => model.beds.find((b) => b.code === code)!.id;
const cost = (total: number) => ({ offUnit: total, aiir: 0, single: 0, distance: 0, total });
const options: MoveOptions = {
  caseId: 7, patientCode: 'P-00007', kind: 'request', requestId: 3, fromBedId: idOf('ER-S1-1') || 1, unit: 'MED',
  suggestedBedId: idOf('MED-N1-2'), why: null,
  beds: [
    { bedId: idOf('MED-N1-1'), reasons: [], cost: cost(1) },
    { bedId: idOf('MED-N1-2'), reasons: [], cost: cost(2) },
    { bedId: idOf('ICU-N1-1'), reasons: [], cost: cost(6) },
    { bedId: idOf('MED-N1-3'), reasons: ['bed_unavailable'], cost: null },
  ],
};
const run = (...events: Parameters<typeof reduceMove>[1][]) => events.reduce(reduceMove, IDLE as MoveState);

describe('moving a patient', () => {
  const begin = { type: 'begin', caseId: 7 } as const;
  const loaded = { type: 'loaded', options } as const;

  it('goes from loading to choosing, confirming and sending, and sends once', () => {
    const picked = run(begin, loaded, { type: 'pick', bedId: idOf('MED-N1-1') });
    expect(picked.at).toBe('confirm');
    const sending = reduceMove(picked, { type: 'send' });
    expect(sending.at).toBe('sending');
    expect(reduceMove(sending, { type: 'send' })).toBe(sending);
    expect(reduceMove(sending, { type: 'cancel' })).toBe(sending);
    expect(reduceMove(sending, { type: 'refused' })).toMatchObject({ at: 'loading', caseId: 7 });
    expect(reduceMove(sending, { type: 'rejected', notice: 'No.' })).toMatchObject({ at: 'confirm', notice: 'No.' });
    expect(reduceMove(sending, { type: 'done' })).toBe(IDLE);
  });

  it('refuses a blocked bed and an answer about another patient', () => {
    expect(run(begin, loaded, { type: 'pick', bedId: idOf('MED-N1-3') }).at).toBe('choosing');
    expect(run(begin, { type: 'loaded', options: { ...options, caseId: 8 } }).at).toBe('loading');
    expect(run(loaded)).toBe(IDLE);
  });

  it('keeps a bed dropped on before the options arrived', () => {
    expect(run(begin, { type: 'pick', bedId: idOf('MED-N1-1') }, loaded)).toMatchObject({ at: 'confirm', bedId: idOf('MED-N1-1') });
    expect(run(begin, { type: 'pick', bedId: idOf('MED-N1-3') }, loaded).at).toBe('choosing');
  });

  it('offers the suggested bed first, then the cheapest, grouped by department', () => {
    const choices = allowedChoices(options, model);
    expect(choices.map((c) => c.code)).toEqual(['MED-N1-2', 'MED-N1-1', 'ICU-N1-1']);
    expect(byDepartment(choices).map((g) => g.dept)).toEqual(['MED', 'ICU']);
    expect(floorCounts(options, model, 4)).toEqual([0, 1, 2, 0]);
    expect(whyNot(['bed_unavailable'])).toBe('This bed is occupied or being cleaned.');
  });

  it('needs a written reason for every bed but the suggested one of a waiting patient', () => {
    const suggested = idOf('MED-N1-2');
    const other = idOf('MED-N1-1');
    expect(needsReason(options, suggested)).toBe(false);
    expect(moveRequest(options, suggested, '')).toEqual({ path: '/api/requests/3/decision', body: { action: 'accept', bedId: suggested } });
    expect(moveRequest(options, other, ' x ')).toBeNull();
    expect(moveRequest(options, other, 'x'.repeat(301))).toBeNull();
    expect(moveRequest(options, other, 'nearer')?.body).toEqual({ action: 'override', bedId: other, reason: 'nearer' });
    expect(moveRequest({ ...options, kind: 'transfer' }, suggested, 'nearer')).toEqual({
      path: '/api/patients/7/transfer', body: { bedId: suggested, reason: 'nearer' },
    });
    expect(moveRequest(options, idOf('MED-N1-3'), 'nearer')).toBeNull();
  });

  const live = (...taken: number[]) => ({
    beds: options.beds.map(({ bedId, reasons }) => ({
      bedId, status: reasons.includes('bed_unavailable') || taken.includes(bedId) ? 'occupied' : 'available', caseId: null, boarding: false,
    })).concat({ bedId: options.fromBedId!, status: 'occupied', caseId: 7 as never, boarding: true }),
  }) as unknown as LiveState;
  const [near, best] = [idOf('MED-N1-1'), idOf('MED-N1-2')];
  const card = run(begin, loaded, { type: 'pick', bedId: near });

  it('never offers or accepts a bed that somebody else has taken', () => {
    expect(withLive(options, live())).toBe(options);
    const now = withLive(options, live(near));
    expect(allowedChoices(now, model).map((c) => c.code)).toEqual(['MED-N1-2', 'ICU-N1-1']);
    expect(moveRequest(now, near, 'nearer')).toBeNull();
    // While choosing it goes from the list, and a tap or a drop on it says why.
    const choosing = run(begin, loaded, { type: 'live', live: live(near) }, { type: 'pick', bedId: near });
    expect(choosing).toMatchObject({ at: 'choosing', notice: 'This bed is occupied or being cleaned.' });
    // While confirming the card gives way.
    expect(reduceMove(card, { type: 'live', live: live(near) })).toMatchObject({ at: 'choosing', notice: 'That bed has just been taken.' });
    expect(reduceMove(card, { type: 'live', live: live(best) })).toMatchObject({ at: 'confirm', bedId: near, notice: null });
    expect(reduceMove(card, { type: 'live', live: live() })).toBe(card);
  });

  it('asks again only when a bed that matters has changed', () => {
    const key = bedsKey(options, live());
    const elsewhere = live();
    elsewhere.beds.push({ bedId: 9999, status: 'occupied', caseId: 8 } as never);
    elsewhere.nowMin = 5;
    expect(bedsKey(options, elsewhere)).toBe(key);
    expect(bedsKey(options, live(near))).not.toBe(key);
    const list = (bedId: number) => [{ id: 3, suggestion: { bedId } }] as unknown as RequestView[];
    expect(listDiffers(options, list(best))).toBe(false);
    expect(listDiffers(options, list(near))).toBe(true);
    expect(listDiffers(options, [])).toBe(true);
    expect(listDiffers({ ...options, kind: 'transfer' }, [])).toBe(false);
  });

  it('keeps the card while its bed is allowed, whatever the suggestion does', () => {
    const newer = { ...options, suggestedBedId: idOf('ICU-N1-1') };
    expect(reduceMove(card, { type: 'loaded', options: newer })).toMatchObject({ at: 'confirm', bedId: near, notice: null, options: newer });
    // The suggestion itself was being accepted: now it is an override, and the card says so.
    const accepting = run(begin, loaded, { type: 'pick', bedId: best });
    const override = reduceMove(accepting, { type: 'loaded', options: newer });
    expect(override).toMatchObject({ at: 'confirm', bedId: best, notice: expect.stringContaining('write a reason') });
    expect(needsReason(newer, best)).toBe(true);
    expect(reduceMove(override, { type: 'loaded', options })).toMatchObject({ at: 'confirm', notice: expect.stringContaining('no reason') });
    const full = { ...options, beds: options.beds.map((b) => (b.bedId === near ? { ...b, reasons: ['nurse_capacity' as const], cost: null } : b)) };
    expect(reduceMove(card, { type: 'loaded', options: full })).toMatchObject({ at: 'choosing', notice: expect.stringContaining('can no longer be used') });
  });

  it('closes the card when the patient has been moved, but not when a waiting patient gets a bay', () => {
    const elsewhere = { ...options, kind: 'transfer' as const, requestId: null, fromBedId: idOf('MED-S1-1') };
    expect(reduceMove(card, { type: 'loaded', options: elsewhere })).toMatchObject({ at: 'choosing', notice: `${options.patientCode} is no longer in that bed.` });
    expect(reduceMove(card, { type: 'loaded', options: { ...options, fromBedId: idOf('ER-N1-1') } }).at).toBe('confirm');
  });

  it('goes back to the same bed after a refusal, and leaves a move that is being sent alone', () => {
    const sending = reduceMove(card, { type: 'send' });
    expect(reduceMove(sending, loaded)).toBe(sending);
    expect(reduceMove(sending, { type: 'live', live: live(near) })).toBe(sending);
    const again = reduceMove(sending, { type: 'refused' });
    expect(reduceMove(again, { ...loaded, notice: 'No.' })).toMatchObject({ at: 'confirm', bedId: near, notice: 'No.' });
    expect(reduceMove(sending, { type: 'restarted' })).toBe(IDLE);
  });

  it('says why a bed is refused, wherever it was chosen', () => {
    const [blocked, bay] = [idOf('MED-N1-3'), idOf('ER-N4-1')];
    const why = 'This bed is occupied or being cleaned.';
    expect(run(begin, loaded, { type: 'pick', bedId: blocked })).toMatchObject({ at: 'choosing', notice: why });
    expect(run(begin, { type: 'pick', bedId: blocked }, loaded)).toMatchObject({ at: 'choosing', notice: why });
    expect(run(begin, loaded, { type: 'pick', bedId: bay })).toMatchObject({ at: 'choosing', notice: expect.stringContaining('department') });
    expect(reduceMove(card, { type: 'pick', bedId: blocked })).toMatchObject({ at: 'confirm', bedId: near, notice: 'The other bed is occupied or being cleaned.' });
  });

  it('repeats the words of the server without adding to them', () => {
    expect(refusalWords(403, 'No.')).toContain('Bed manager');
    expect(refusalWords(409, 'Not allowed.', ['needs_single'])).toMatch(/single room.* Nothing was changed\.$/);
    for (const text of ['The hospital was started again. Nothing was changed.', 'Not now. Nothing has changed.']) expect(refusalWords(409, text)).toBe(text);
    expect(refusalWords(0, 'Not known.')).toBe('Not known.');
  });

  it('rolls along the corridor, and to another floor by the lift', () => {
    const [same, ...rest] = movePath(model, idOf('MED-N1-1'), idOf('MED-S1-1'));
    expect(rest).toEqual([]);
    const at = { x: 0, z: 0, turn: 0 };
    const pieces = piecesOf(same);
    const from = bedPosition(model, model.beds[idOf('MED-N1-1') - 1]);
    const to = bedPosition(model, model.beds[idOf('MED-S1-1') - 1]);
    alongPath(pieces, 0, at);
    expect(at).toMatchObject({ x: from.x, z: from.z });
    // Feet first out of the old place, turning on the spot, and head first into the new one.
    expect(at.turn).toBeCloseTo(bedTurn(model, model.beds[idOf('MED-N1-1') - 1]));
    for (const p of pieces) expect(p.by === 0 || (p.dx === 0 && p.dz === 0)).toBe(true);
    alongPath(pieces, 1, at);
    expect(Math.cos(at.turn - bedTurn(model, model.beds[idOf('MED-S1-1') - 1]))).toBeCloseTo(1);
    expect(at.x).toBeCloseTo(to.x);
    expect(at.z).toBeCloseTo(to.z);
    const legs = movePath(model, idOf('MED-N1-1'), idOf('ICU-N1-1'));
    expect(legs.map((l) => [l.floor, l.intoLift, l.outOfLift])).toEqual([[2, true, false], [1, false, true]]);
    expect(legs[0].points.at(-1)).toEqual(legs[1].points[0]);
    expect(coreGaps(model).map((g) => g.x + g.w / 2)).toContain(legs[1].points[0][0]);
  });
});

describe('a written reason', () => {
  it('agrees with what the server accepts', () => {
    expect(reasonOk('a b')).toBe(false);
    expect(reasonOk('   ')).toBe(false);
    expect(reasonOk('سبب طبي')).toBe(true);
    expect(reasonOk('🚑')).toBe(false);
    expect(reasonOk('🚑🚑🚑')).toBe(true);
    expect(reasonOk('x'.repeat(300))).toBe(true);
    expect(reasonOk('x'.repeat(301))).toBe(false);
    // The server drops the invisible direction mark that Word puts into Arabic text.
    expect(reasonOk('غرفة\u200f (MED-3)')).toBe(true);
    expect(reasonOk('\u200e\u200f\u061c\v')).toBe(false);
    expect(reasonOk('🚑'.repeat(300))).toBe(true);
    expect(reasonOk('🚑'.repeat(301))).toBe(false);
    expect(reasonOk('half \ud83d pair')).toBe(false);
    expect(reasonOk('turned \u2067round')).toBe(false);
    expect(reasonOk('two\nlines')).toBe(true);
    expect(reasonOk('bell\u0007here')).toBe(false);
    expect(reasonOk('turned \u202eround')).toBe(false);
  });
});

describe('small readings of the live state', () => {
  it('counts the waiting room and the boarders for the emergency department', () => {
    const live = { ed: { waiting: 6, inBays: 20, hallway: 1, boarding: 8 }, departments: [{ code: 'MED', pending: 5 }] } as unknown as LiveState;
    expect(waitingFor('ER', live)).toBe(14);
    expect(waitingFor('MED', live)).toBe(5);
  });

  it('gives the same virtual time in every time zone', () => {
    const zone = process.env.TZ;
    for (const tz of ['UTC', 'Africa/Cairo']) {
      process.env.TZ = tz;
      expect(sinceIso('2026-04-05T09:40:00', 1000, 850)).toBe('2026-04-05T07:10:00');
      expect(sinceIso('2026-04-05T01:00:00.000Z', 1000, 880)).toBe('2026-04-04T23:00:00');
    }
    process.env.TZ = zone;
  });
});

describe('the states that arrive', () => {
  const state = (run: string, nowMin: number, speed = 10) => ({ run, nowMin, speed }) as LiveState;

  it('are shown unless something newer is on show', () => {
    const order = makeOrder();
    const slow = order.mark();
    expect(order.take(state('a', 100))).toEqual({ restarted: null });
    expect(order.take(state('a', 110))).toEqual({ restarted: null });
    // An answer that was on its way while the stream went on.
    expect(order.take(state('a', 100), slow)).toBeNull();
    expect(order.take(state('a', 110, 1), slow)).toBeNull();
    expect(order.take(state('a', 120), slow)).toEqual({ restarted: null });
    // While the clock stands still the answer to a write is the news.
    expect(order.take(state('a', 120, 60), order.mark())).toEqual({ restarted: null });
    expect(order.take(state('a', 120, 30))).toEqual({ restarted: null });
  });

  it('begin another run once, and never go back to an older one', () => {
    const order = makeOrder();
    order.take(state('a', START_MIN + 500));
    const old = order.mark();
    expect(order.take(state('b', START_MIN), old)).toEqual({ restarted: 'The hospital started again.' });
    expect(order.take(state('b', START_MIN + 10))).toEqual({ restarted: null });
    expect(order.take(state('a', START_MIN + 510), old)).toBeNull();
    expect(order.take(state('a', START_MIN + 510))).toBeNull();
    expect(order.take(state('c', START_MIN + 10))).toEqual({ restarted: 'The hospital was loaded again.' });
    order.take(state('d', START_MIN));
    expect(order.take(state('e', START_MIN))).toEqual({ restarted: 'The hospital started again.' });
  });
});

describe('the run a write belongs to', () => {
  it('is the one the person chose in, not the one that has begun since', async () => {
    const sent: (string | undefined)[] = [];
    vi.stubGlobal('fetch', async (_path: string, init: { headers: Record<string, string> }) => {
      sent.push(init.headers['x-run']);
      return new Response('{}');
    });
    try {
      setRun('second');
      await api.post('/api/clock', {});
      await api.post('/api/requests/1/decision', {}, true, 'first');
      expect(sent).toEqual(['second', 'first']);
    } finally {
      setRun(undefined);
      vi.unstubAllGlobals();
    }
  });
});

describe('furniture', () => {
  interface Block { x0: number; x1: number; z0: number; z1: number; floor: number }
  const blocks: Block[] = [];
  const onFloor = [0, 1, 2, 3].map((): Block[] => []);
  let trash: Trash;

  // The furniture as it is really built; only the pictures (canvas and photos) are stand-ins.
  beforeAll(() => {
    const context: object = new Proxy({}, {
      get: (_, key) => (key === 'getImageData'
        ? (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }) : () => context),
      set: () => true,
    });
    vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => context }) });
    trash = new Trash();
    const photo = { diffuse: new THREE.Texture(), normal: new THREE.Texture(), tile: new THREE.Vector2(1, 1), mean: new THREE.Vector3(1, 1, 1) };
    const plant = new THREE.BoxGeometry(0.6, 1.1, 0.6).translate(0, 0.55, 0);
    for (const floor of [0, 1, 2, 3]) {
      const { group } = buildInterior(
        model, floor, makeShapes(trash), trash, () => new THREE.DataTexture(),
        { plant: { geometry: plant, material: new THREE.MeshBasicMaterial() } } as never,
        new THREE.Texture(), { get: () => photo } as never, zoneReport(model, DEPT_RISK).transitions,
      );
      for (const r of readFloor(group, floorY(floor) + PLATE).obstacles) blocks.push({ ...r, floor });
      onFloor[floor] = blocks.filter((b) => b.floor === floor);
    }
    vi.unstubAllGlobals();
  });

  /** The corners of a bed that stands at x, z with this turn about y. Its head is in the direction it faces at turn 0. */
  const corners = (x: number, z: number, turn: number) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
    const [along, across] = [(a * BED_SIZE.w) / 2, (b * BED_SIZE.d) / 2];
    return [x + across * Math.cos(turn) + along * Math.sin(turn), z - across * Math.sin(turn) + along * Math.cos(turn)];
  });
  /** How deep a turned bed and an upright block overlap: the smallest push that parts them. */
  const depth = (bed: number[][], b: Block, turn: number) => {
    const block = [[b.x0, b.z0], [b.x1, b.z0], [b.x1, b.z1], [b.x0, b.z1]];
    const span = (points: number[][], ax: number, az: number) => {
      const on = points.map(([x, z]) => x * ax + z * az);
      return [Math.min(...on), Math.max(...on)];
    };
    return Math.min(...[[1, 0], [0, 1], [Math.cos(turn), -Math.sin(turn)], [Math.sin(turn), Math.cos(turn)]].map(([ax, az]) => {
      const [a0, a1] = span(bed, ax, az);
      const [b0, b1] = span(block, ax, az);
      return Math.min(a1, b1) - Math.max(a0, b0);
    }));
  };
  /** The hose of a ventilator lies over the bed on purpose. */
  const hose = ({ x0, x1, z0, z1 }: Block) => Math.abs(x1 - x0 - 0.05) < 0.01 && Math.abs(z1 - z0 - 0.75) < 0.01;
  /** What a bed standing here cuts into, by more than the 3 cm that rounding may give. */
  const hitsOf = (x: number, z: number, turn: number, floor: number) => {
    const bed = corners(x, z, turn);
    // Nothing further than this from the middle of the bed can touch it, and that is nearly everything.
    const near = 1.3;
    return onFloor[floor].filter((b) => b.x0 < x + near && b.x1 > x - near && b.z0 < z + near && b.z1 > z - near
      && depth(bed, b, turn) > 0.03 && !hose(b))
      .map((b) => `floor ${floor}: x ${b.x0.toFixed(2)} to ${b.x1.toFixed(2)}, z ${b.z0.toFixed(2)} to ${b.z1.toFixed(2)}`);
  };

  it('stands clear of every bed', () => {
    const hits = model.beds.flatMap((bed) => {
      const p = bedPosition(model, bed);
      return hitsOf(p.x, p.z, bedTurn(model, bed), p.floor).map((hit) => `${bed.code}, ${hit}`);
    });
    expect(hits).toEqual([]);
  });

  it('leaves the way free for a bed that rolls out of its room or into it', () => {
    const hits = new Set<string>();
    const looked = new Set<string>();
    const places = new Map(model.beds.map((bed) => {
      const p = bedPosition(model, bed);
      return [bed.id, { ...p, y: p.y + PLATE, turn: bedTurn(model, bed) }];
    }));
    const group = new THREE.Group();
    const beds = { places, copy: () => ({ group, dispose() {} }), hide() {}, setDimmed() {} };
    const view = new MovesView(model, beds as never, [0, 1, 2, 3].map(() => new THREE.Group()), new THREE.Scene(), trash, () => new THREE.DataTexture());
    const ward = model.beds.find((b) => b.code === 'MED-N3-1')!;
    const roll = (from: number, to: number) => {
      let rolling = true;
      view.roll(from, to, () => { rolling = false; });
      for (const { floor } of movePath(model, from, to)) {
        for (let i = 0; i < 400 && rolling && view.step(16, floor); i++) {
          // Most ways share the corridor and the ward: what was looked at within 2 cm needs no second look.
          const spot = [floor, group.position.x * 50, group.position.z * 50, group.rotation.y * 50].map(Math.round).join();
          if (looked.has(spot)) continue;
          looked.add(spot);
          for (const hit of hitsOf(group.position.x, group.position.z, group.rotation.y, floor)) hits.add(hit);
        }
      }
      expect(rolling).toBe(false);
    };
    for (const bed of model.beds) {
      if (bed.id === ward.id) continue;
      roll(bed.id, ward.id);
      if (bed.dept !== 'ER') roll(ward.id, bed.id);
    }
    expect([...hits]).toEqual([]);
  }, 60_000);

  it('keeps the wash basin out of the glass partition of an anteroom', () => {
    const size = (b: Block, sx: number, sz: number) => Math.abs(b.x1 - b.x0 - sx) < 0.01 && Math.abs(b.z1 - b.z0 - sz) < 0.01;
    const basins = blocks.filter((b) => size(b, 0.3, 0.5));
    const panes = blocks.filter((b) => Math.abs(b.z1 - b.z0 - 0.04) < 0.005 && b.x1 - b.x0 > 0.5);
    expect(basins.length).toBeGreaterThan(50);
    expect(panes.length).toBeGreaterThanOrEqual(2 * 28);
    const cut = panes.filter((p) => basins.some((b) => b.floor === p.floor && p.x0 < b.x1 && b.x0 < p.x1 && p.z0 < b.z1 && b.z0 < p.z1));
    expect(cut).toEqual([]);
  });
});
