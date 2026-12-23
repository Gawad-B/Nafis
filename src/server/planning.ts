// Risk zones and department layout.
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { layoutCost, optimiseLayout, slotDistances } from '../core/layout';
import { zoneReport } from '../core/zones';
import type { DeptCode, FlowRow, HospitalModel, LayoutMethod, LayoutReport, RiskFactor } from '../shared/types';
import { integer, object } from './http';
import type { LiveHospital } from './live-hospital';

type Db = Pick<Pool, 'query'>;

export async function loadScores(db: Db): Promise<Record<DeptCode, Record<RiskFactor, number>>> {
  const { rows } = await db.query<{ dept: DeptCode; factor: RiskFactor; score: number }>(
    'SELECT dept, factor, score FROM ops.department_risk',
  );
  const scores = {} as Record<DeptCode, Record<RiskFactor, number>>;
  for (const r of rows) (scores[r.dept] ??= {} as Record<RiskFactor, number>)[r.factor] = r.score;
  return scores;
}

async function loadLayout(db: Db, model: HospitalModel): Promise<LayoutReport> {
  const departments = await db.query<{ code: DeptCode }>('SELECT code FROM ops.department ORDER BY slot_id');
  const flows = await db.query<FlowRow>('SELECT a, b, trips FROM ops.department_flow ORDER BY a, b');
  const layout = departments.rows.map((d) => d.code);
  const distances = slotDistances(model);
  return { current: { layout, cost: layoutCost(layout, flows.rows, distances) }, flows: flows.rows, distances };
}

export function planningRoutes(app: FastifyInstance, hospital: LiveHospital, db: Db): void {
  app.get('/api/zones', async () => zoneReport(hospital.model, await loadScores(db)));
  app.get('/api/layout', () => loadLayout(db, hospital.model));

  // Computes a proposal and changes nothing, so a viewer may ask too.
  app.post<{ Body: { method: LayoutMethod; seed: number } }>(
    '/api/layout/optimise',
    {
      schema: {
        body: object(
          { method: { type: 'string', enum: ['local_search', 'annealing', 'genetic'] }, seed: integer(0) },
          ['method', 'seed'],
        ),
      },
    },
    async (request) => {
      const { current, flows, distances } = await loadLayout(db, hospital.model);
      // The search stops after a fixed number of evaluations. Emergency and reception stay on the ground floor.
      const fixed = (['ER', 'OPD'] as const).map((dept) => ({ dept, slots: [0, 1, 2] }));
      const started = performance.now();
      const result = optimiseLayout({ ...request.body, start: current.layout, flows, distances, fixed });
      return { ...result, ms: Math.round(performance.now() - started) };
    },
  );
}
