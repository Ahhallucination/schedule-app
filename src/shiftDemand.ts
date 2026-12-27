import type { Project, Shift } from './types';
import { dateISO, daysInMonth } from './utils';

export type DemandSync = 'matching' | 'all' | 'keep';

/** 更新班次默认人数时，可保留按日期单独调整的需求。 */
export function syncShiftDemand(project: Project, previous: Shift | undefined, next: Shift, scope: DemandSync) {
  const days = daysInMonth(project.year, project.month);
  for (let day = 1; day <= days; day++) {
    const iso = dateISO(project.year, project.month, day);
    const row = project.requirements[iso] ??= {};
    const maxRow = project.maxRequirements[iso] ??= {};
    if (next.demandMode === 'auto') continue;
    const existing = row[next.id];
    const existingMax = maxRow[next.id];
    const initialize = !previous || previous.demandMode === 'auto' || existing === undefined;
    const update = initialize || scope === 'all' ||
      (scope === 'matching' && existing === previous.defaultCount);
    if (update) row[next.id] = next.defaultCount;
    if (next.demandMode === 'range') {
      const min = row[next.id] ?? next.defaultCount;
      const updateMax = initialize || scope === 'all' ||
        (scope === 'matching' && (existingMax === undefined || existingMax === previous?.defaultMaxCount));
      maxRow[next.id] = Math.max(min, updateMax ? next.defaultMaxCount : existingMax ?? next.defaultMaxCount);
    }
  }
}
