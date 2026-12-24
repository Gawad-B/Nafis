// Routes of the running hospital: the building, live state, its stream, the clock and bed decisions.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { HOSPITAL_NAME } from '../core/building';
import { zoneReport } from '../core/zones';
import type { ClockBody, DecisionBody, HospitalResponse, MoveOptions, RequestView, Role, TransferBody } from '../shared/types';
import { HttpError, idParams, integer, object, SECURITY_HEADERS } from './http';
import type { LiveHospital } from './live-hospital';
import { loadScores } from './planning';

export const SPEEDS = [1, 10, 30, 60];

const clockBody = object({
  running: { type: 'boolean' },
  speed: { type: 'integer', enum: SPEEDS },
  mode: { type: 'string', enum: ['auto', 'manual'] },
  policy: { type: 'string', enum: ['fcfs', 'priority', 'optimiser'] },
});
// writtenReason checks what a reason holds and how long it is, after it has cleaned it.
const reason = { type: 'string' };
const decisionBody = object(
  { action: { type: 'string', enum: ['accept', 'override'] }, bedId: integer(1), reason }, ['action', 'bedId'],
);
const transferBody = object({ bedId: integer(1), reason }, ['bedId', 'reason']);

const ROLE_NAMES: Record<Role, string> = {
  viewer: 'viewer', triage_nurse: 'triage nurse', bed_manager: 'bed manager', clinical_lead: 'clinical lead',
};
/** Lets these demo roles pass, and always the clinical lead, who is the senior of them all. */
export const only = (...roles: Role[]) => {
  const allowed = [...new Set<Role>([...roles, 'clinical_lead'])];
  const names = allowed.map((r) => `the ${ROLE_NAMES[r]}`);
  const last = names.pop();
  const who = names.length === 0 ? last : `${names.join(', ')} or ${last}`;
  return async (request: { headers: Record<string, unknown> }): Promise<void> => {
    if (!allowed.some((r) => r === request.headers['x-role'])) throw new HttpError(403, `Only ${who} can do this.`);
  };
};
/** A demo role, not a login: it only stops a viewer from changing things by accident. */
export const bedManager = only('bed_manager');
export const roleOf = ({ headers }: Pick<FastifyRequest, 'headers'>) => headers['x-role'] as Exclude<Role, 'viewer'>;

/** The run of the hospital that the sender had on screen. Without it the present one is meant. */
export const runOf = ({ headers }: Pick<FastifyRequest, 'headers'>): string | undefined => headers['x-run']?.toString();

export function liveRoutes(app: FastifyInstance, hospital: LiveHospital, db: Pick<Pool, 'query'>): void {
  app.get('/api/hospital', async (): Promise<HospitalResponse> => {
    const report = zoneReport(hospital.model, await loadScores(db));
    return {
      name: HOSPITAL_NAME, model: hospital.model,
      zones: report.rows.map((r) => ({ dept: r.dept, score: r.total, zone: r.zone })),
      roomZones: report.rooms, transitions: report.transitions,
    };
  });

  app.get('/api/live', async () => hospital.state());

  // Everybody at work may stop the clock to think; how beds are given out is for whoever runs the beds.
  app.post<{ Body: ClockBody }>(
    '/api/clock', { onRequest: only('triage_nurse', 'bed_manager'), schema: { body: clockBody } },
    async (request) => {
      if (request.body.mode !== undefined || request.body.policy !== undefined) await bedManager(request);
      return hospital.clock(request.body, runOf(request), roleOf(request));
    },
  );

  // Takes no body; the empty object that a JSON client may send is fine too.
  app.post<{ Body: unknown }>('/api/reset', { onRequest: bedManager }, async (request) => {
    if (JSON.stringify(request.body ?? {}) !== '{}') throw new HttpError(400, 'Starting again takes no settings.');
    return hospital.reset(runOf(request), roleOf(request));
  });

  app.get('/api/requests', async (): Promise<RequestView[]> => {
    const queued = await hospital.requests();
    const { rows } = await db.query<{ id: number; code: string; age: number; diagnosis: string | null }>(
      `SELECT v.id, p.code, p.age, v.diagnosis
       FROM ops.ed_visit v JOIN ops.patient p ON p.id = v.patient_id WHERE v.id = ANY($1::int[])`,
      [queued.map((q) => q.caseId)],
    );
    const patients = new Map(rows.map((r) => [r.id, r]));
    return queued.map((q) => {
      const p = patients.get(q.caseId)!;
      return { ...q, patientCode: p.code, age: p.age, diagnosis: p.diagnosis };
    });
  });

  app.post<{ Params: { id: number }; Body: DecisionBody }>(
    '/api/requests/:id/decision',
    { onRequest: bedManager, schema: { params: idParams, body: decisionBody } },
    (request) => hospital.decide(request.params.id, request.body, runOf(request), roleOf(request)),
  );

  app.get<{ Params: { id: number } }>(
    '/api/patients/:id/moves', { schema: { params: idParams } },
    async (request): Promise<MoveOptions> => {
      const options = await hospital.moves(request.params.id);
      const { rows: [patient] } = await db.query<{ code: string }>(
        'SELECT p.code FROM ops.ed_visit v JOIN ops.patient p ON p.id = v.patient_id WHERE v.id = $1', [request.params.id],
      );
      return { ...options, patientCode: patient.code };
    },
  );

  app.post<{ Params: { id: number }; Body: TransferBody }>(
    '/api/patients/:id/transfer',
    { onRequest: bedManager, schema: { params: idParams, body: transferBody } },
    (request) => hospital.transfer(request.params.id, request.body, runOf(request), roleOf(request)),
  );

  stream(app, hospital);
}

// Server-sent events: the current state at once, then changes at most once a second.
function stream(app: FastifyInstance, hospital: LiveHospital): void {
  const open = new Set<() => void>();

  app.get('/api/stream', (_request, reply) => {
    reply.hijack(); // the response stays open, so it is written by hand
    const res = reply.raw;
    res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });

    let lastSent = 0;
    let pending: ReturnType<typeof setTimeout> | undefined;
    const send = (): void => {
      pending = undefined;
      lastSent = Date.now();
      res.write(`event: live\ndata: ${JSON.stringify(hospital.state())}\n\n`);
    };
    const changed = (): void => {
      if (pending) return; // the waiting send will carry the newest state
      const wait = lastSent + 1000 - Date.now();
      if (wait <= 0) send();
      else pending = setTimeout(send, wait);
    };
    send();
    const unsubscribe = hospital.onChange(changed);
    // A comment line keeps proxies and the browser from closing a quiet connection.
    const heartbeat = setInterval(() => res.write(': ping\n\n'), 15_000);

    const close = (): void => {
      unsubscribe();
      clearInterval(heartbeat);
      clearTimeout(pending);
      open.delete(close);
      res.end();
    };
    open.add(close);
    res.on('close', close);
  });

  // Open streams would otherwise keep the server from closing.
  app.addHook('preClose', async () => {
    for (const close of [...open]) close();
  });
}
