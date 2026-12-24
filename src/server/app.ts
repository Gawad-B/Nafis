// Puts the server together. It does not listen, so tests can call it without a port.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyError, type FastifyInstance, type FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import type { StudyInput } from '../core/triage/study';
import { loadStudyInput } from '../db/load';
import { tx } from '../db/pool';
import type { ApiError } from '../shared/types';
import { analyticsRoutes, type Refresh } from './analytics';
import { experimentRoutes, type Experiments } from './experiments';
import { HttpError, object, SECURITY_HEADERS } from './http';
import type { LiveHospital } from './live-hospital';
import { planningRoutes } from './planning';
import { practiceRoutes } from './practice';
import { recordRoutes } from './records';
import { liveRoutes } from './routes-live';
import { triageRoutes } from './triage';
import { triageAnalysisRoutes } from './triage-analysis';
import { studyRoutes } from './triage-study';

export interface AppDeps {
  db: Pick<Pool, 'query'>;
  hospital: LiveHospital;
  refresh: Refresh;
  experiments: Experiments;
  /** What a triage study starts from; the database unless a test says otherwise. */
  studyInput?: () => Promise<StudyInput>;
  /** The built web app; left out of the server when the folder does not exist. */
  webDir?: string;
}

const WEB_DIR = fileURLToPath(new URL('../../dist/web', import.meta.url));

// Another website can point its own name at 127.0.0.1; the browser then still sends that name.
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

const localOrigin = (origin: string): boolean => {
  try {
    return ['localhost', '127.0.0.1'].includes(new URL(origin).hostname);
  } catch {
    return false;
  }
};

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  // removeAdditional off: unknown keys are refused, not silently dropped.
  const app = Fastify({ ajv: { customOptions: { removeAdditional: false } } });

  // A route that takes no query parameters accepts none.
  app.addHook('onRoute', (route) => {
    if (route.url.startsWith('/api/')) route.schema = { querystring: object({}), ...route.schema };
  });
  app.addHook('onRequest', async (request) => {
    const { host, origin } = request.headers;
    if (!LOCAL_HOST.test(host ?? '')) throw new HttpError(403, 'This server only answers on this computer.');
    // Another website must not be able to change the hospital through the user's browser.
    if (request.method !== 'GET' && request.method !== 'HEAD' && origin !== undefined && !localOrigin(origin)) {
      throw new HttpError(403, 'Changes are only accepted from this computer.');
    }
  });
  // A post without a body may still say that it is JSON, as the website's do.
  const parseJson = app.getDefaultJsonParser('error', 'error');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, text: string, done) => {
    if (text === '') done(null, undefined);
    else parseJson(request, text, done);
  });

  // Validation turns the text of an address into numbers, but it would do the same to a body: "8", [8] and true would all
  // pass as a bed number. A body that it had to change is refused.
  const sent = new WeakMap<FastifyRequest, string>();
  const asText = (body: unknown): string => {
    try {
      return JSON.stringify(body);
    } catch {
      throw new HttpError(400, 'The request is nested too deeply.');
    }
  };
  app.addHook('preValidation', async (request) => {
    if (request.body !== undefined) sent.set(request, asText(request.body));
  });
  app.addHook('preHandler', async (request) => {
    if (request.body !== undefined && sent.get(request) !== asText(request.body)) {
      throw new HttpError(400, 'A value in the request has the wrong type.');
    }
  });
  app.addHook('onSend', async (_request, reply) => {
    reply.headers(SECURITY_HEADERS);
  });

  app.setErrorHandler((error: FastifyError | HttpError, _request, reply) => {
    const send = (status: number, body: ApiError) => reply.code(status).send(body);
    if (error instanceof HttpError) {
      return send(error.status, { error: error.message, ...(error.reasons ? { reasons: error.reasons } : {}) });
    }
    // Schema messages name the field and the rule; they hold nothing internal.
    if (error.validation) return send(400, { error: error.message });
    if (error.statusCode && error.statusCode < 500) return send(error.statusCode, { error: 'The request is not valid.' });
    console.error(error);
    return send(500, { error: 'Something went wrong on the server.' });
  });
  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: 'Not found.' } satisfies ApiError));

  liveRoutes(app, deps.hospital, deps.db);
  recordRoutes(app, deps.hospital, deps.db);
  analyticsRoutes(app, deps.hospital, deps.db, deps.refresh);
  planningRoutes(app, deps.hospital, deps.db);
  triageRoutes(app, deps.hospital, deps.db);
  triageAnalysisRoutes(app, deps.hospital, deps.db);
  practiceRoutes(app, deps.db);
  studyRoutes(app, deps.db, deps.studyInput ?? (() => tx(loadStudyInput)));
  experimentRoutes(app, deps.experiments, deps.db);

  const webDir = deps.webDir ?? WEB_DIR;
  if (existsSync(webDir)) await app.register(fastifyStatic, { root: webDir });

  return app;
}
