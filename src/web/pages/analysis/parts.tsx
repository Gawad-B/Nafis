import { ErrorNote, Loading } from '../../ui';
import { useOwnError } from '../core/parts';
import type { Remoted } from '../core/parts';
import './analysis.css';

/** Error and first-load states of one request. Data that already arrived stays on the page below this. */
export function Status({ data, error, loading, reload }: Remoted<unknown>) {
  const own = useOwnError({ error, loading, reload });
  if (own) return <ErrorNote message={data ? `${own} Showing the last data received.` : own} onRetry={reload} />;
  return data ? null : <Loading />;
}
