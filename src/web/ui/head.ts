// The head of a Panel, where the "Show as table" toggle of its one chart goes.
import { createContext } from 'react';

export interface PanelHeadSlot {
  /** The empty box at the right of the title line; null until the panel is in the page. */
  node: HTMLElement | null;
  /** How many charts are shown in the panel. The toggle moves up only when there is one. */
  charts: number;
  /** A chart says it is there; the answer takes it away again. */
  join(): () => void;
}

/** Null where a toggle stays with its chart: outside a panel, in a drawer, a disclosure or a hidden tab part. */
export const PanelHead = createContext<PanelHeadSlot | null>(null);
