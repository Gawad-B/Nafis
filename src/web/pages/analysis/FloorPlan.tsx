// The building as a table: floors down (top floor first), the three wings across.
import type { DeptCode, Zone } from '../../../shared/types';
import { DEPT_NAMES } from '../../format';
import { ZoneBadge } from '../../ui';
import { floorName, slotName } from './helpers';

const FLOORS = [3, 2, 1, 0];
const WINGS = ['West wing', 'Middle wing', 'East wing'];

export function FloorPlan({ layout, zones, moved, movedWord = 'Moved from', caption }: {
  /** layout[slot] = department */
  layout: DeptCode[];
  zones: Map<DeptCode, Zone>;
  /** Departments to mark, each with its old slot. */
  moved?: Map<DeptCode, number>;
  movedWord?: string;
  caption: string;
}) {
  return (
    <div className="table-box">
      <table className="plan">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Floor</th>
            {WINGS.map((w) => <th key={w} scope="col">{w}</th>)}
          </tr>
        </thead>
        <tbody>
          {FLOORS.map((floor) => (
            <tr key={floor}>
              <th scope="row">{floorName(floor)}</th>
              {WINGS.map((_, wing) => {
                const slot = floor * 3 + wing;
                const dept = layout[slot];
                const zone = zones.get(dept);
                const from = moved?.get(dept);
                const classes = [zone && `zone-tint-${zone}`, from !== undefined && 'moved'].filter(Boolean).join(' ');
                return (
                  <td key={wing} className={classes} data-wing={WINGS[wing]}>
                    <strong>{DEPT_NAMES[dept]}</strong>
                    {zone && <div className="note"><ZoneBadge zone={zone} /> zone</div>}
                    {from !== undefined && <div className="note">{movedWord} {slotName(from).toLowerCase()}</div>}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
