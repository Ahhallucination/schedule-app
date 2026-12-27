import assert from 'node:assert/strict';
import { createProject, emptyDB } from '../src/storage';
import { buildSolveInput } from '../src/engine/input';
import { solveSchedule } from '../src/engine/solve';
import { buildModel } from '../src/engine/model';
import { checkFeasibility } from '../src/engine/feasibility';
import { evaluateSchedule } from '../src/engine/evaluate';
import { dateISO } from '../src/utils';
import type { Employee, Project, Shift } from '../src/types';

function setup(n: number, target: number, modes: ('auto' | 'min' | 'fixed' | 'range')[], counts: number[]): Project {
  const p = createProject(emptyDB(), { name: '回归测试', year: 2027, month: 3, useTemplate: true });
  p.shifts = p.shifts.map((s, i): Shift => ({
    ...s, demandMode: modes[i], defaultCount: counts[i], defaultMaxCount: counts[i],
    startTime: ['08:00', '16:00', '00:00'][i], endTime: ['16:00', '00:00', '08:00'][i],
    crossDay: i === 1, isNight: i === 2,
  }));
  p.employees = Array.from({ length: n }, (_, i): Employee => ({
    id: 'e' + i, name: '员工' + i, employeeCode: '', skills: [], active: true,
    targetWorkDays: target, targetTolerance: 0, targetHard: true,
    preferences: { preferredShifts: [], avoidShifts: [], preferWeekendRest: false, restStyle: 'consecutive' },
  }));
  for (let d = 1; d <= 30; d++) {
    p.requirements[dateISO(2027, 3, d)] = Object.fromEntries(p.shifts.map((s) => [s.id, s.defaultCount]));
    p.maxRequirements[dateISO(2027, 3, d)] = Object.fromEntries(p.shifts.map((s) => [s.id, s.defaultMaxCount]));
  }
  return p;
}

async function main() {
  const auto = setup(10, 24, ['auto', 'auto', 'auto'], [0, 0, 0]);
  auto.rules = [
    { id: 'r1', employeeId: 'e0', type: 'mustRest', dateStart: '2027-03-28', dateEnd: '2027-05-02', note: '' },
    { id: 'r2', employeeId: 'e1', type: 'mustShift', shiftId: auto.shifts[0].id, dateStart: '2027-04-03', dateEnd: '2027-04-03', note: '' },
    { id: 'r3', employeeId: 'e2', type: 'forbidShift', shiftId: auto.shifts[2].id, dateStart: '2027-04-05', dateEnd: '2027-04-08', note: '' },
  ];
  const ai = buildSolveInput(auto).input;
  const am = buildModel(ai);
  assert.ok(am.hardRestAt[0].every(Boolean), '跨越整月的规则应裁剪到本月');
  // 用独立项目验证可行出勤目标，跨整月休息本身会与 24 天目标冲突。
  auto.rules[0].dateEnd = '2027-04-01';
  const input = buildSolveInput(auto).input;
  assert.equal(checkFeasibility(input, buildModel(input)).conflicts.length, 0, '自动人数不应被当成零容量');
  const ar = await solveSchedule(input, { timeBudgetMs: 5000 });
  assert.equal(ar.status, 'ok', JSON.stringify(ar.conflicts));
  assert.ok(ar.evalResult!.perEmp.every((e) => e.wd === 24));
  const daily = ar.evalResult!.filled.map((r) => r.reduce((a, b) => a + b, 0));
  assert.ok(Math.max(...daily) - Math.min(...daily) <= 2, '自动模式每日人数波动 ' + daily.join(','));

  const min = setup(10, 24, ['min', 'min', 'range'], [3, 3, 1]);
  min.shifts[2].defaultMaxCount = 1;
  const mi = buildSolveInput(min).input;
  assert.equal(checkFeasibility(mi, buildModel(mi)).conflicts.length, 0, '最低人数并非总人数上限');
  const mr = await solveSchedule(mi, { timeBudgetMs: 3000 });
  assert.equal(mr.status, 'ok', JSON.stringify(mr.violations.filter((v) => v.hard)));
  assert.ok(mr.evalResult!.filled.every((r) => r[0] >= 3 && r[1] >= 3 && r[2] === 1));

  // 固定人数超员应明确报冲突，即使手动排班或目标天数要求更多。
  const fixed = setup(2, 0, ['fixed', 'fixed', 'fixed'], [1, 0, 0]);
  const fi = buildSolveInput(fixed).input;
  const over = Array.from({ length: 2 }, () => Array<number | null>(30).fill(null));
  over[0][0] = 0; over[1][0] = 0;
  assert.ok(evaluateSchedule(fi, buildModel(fi), over).violations.some((v) => v.kind === 'extra' && v.hard));

  const night = setup(6, 25, ['fixed', 'fixed', 'range'], [2, 2, 1]);
  const ni = buildSolveInput(night).input;
  const nr = await solveSchedule(ni, { timeBudgetMs: 3000 });
  assert.equal(nr.status, 'ok', JSON.stringify(nr.violations.filter((v) => v.hard)));
  assert.ok(nr.evalResult!.perEmp.every((e) => e.nights === 5), '夜班次数 ' + nr.evalResult!.perEmp.map((e) => e.nights).join(','));
  const runs = nr.evalResult!.perEmp.map((e) => e.nightRuns);
  assert.ok(runs.reduce((a, b) => a + b, 0) <= 9, '夜班尽量连排，避免零碎');
  for (const row of nr.assignments) for (let d = 1; d < row.length; d++) {
    assert.ok(row[d - 1] !== 2 || row[d] === null || row[d] === 2, '夜班后不能直接转其他班');
  }
  console.log('v1.3.2 回归测试通过', { dailyRange: [Math.min(...daily), Math.max(...daily)], nightRuns: runs });
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
