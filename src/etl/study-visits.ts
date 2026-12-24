// The real visits on which the triage AI is trained and tested.
import type { StudyVisit } from '../core/triage/train';
import { readNhamcs } from './nhamcs';
import { factsOf, isCritical, readTriage } from './nhamcs-triage';

/** Adults who were alive on arrival. */
export function studyVisits(): StudyVisit[] {
  const extra = readTriage();
  return readNhamcs().flatMap((v, i) => {
    const t = extra[i];
    if (v.age < 16 || t.dead_on_arrival) return [];
    const nurse = v.triage !== null && v.triage >= 1 && v.triage <= 5 ? v.triage : null;
    return [{
      facts: factsOf(v, t), sex: v.sex, fold: t.fold, hospital: t.hospital, nurse,
      critical: isCritical(t.outcome), admitted: v.admitted,
    }];
  });
}
