// A worker thread starts as plain Node. Turn on TypeScript loading before importing the real worker.
import { register } from 'tsx/esm/api';

register();
await import('./triage-study-worker.ts');
