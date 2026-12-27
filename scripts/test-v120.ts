// v1.2.0 算法优化测试脚本：覆盖分布均衡、夜班人数上限、个人需求与规则满足
// 运行：node --import tsx scripts/test-v120.ts
import { solveSchedule } from '../src/engine/solve';
import { buildSolveInput, assignmentsToSchedule } from '../src/engine/input';
import { newShiftFor, sanitizeProject } from '../src/storage';
import { evaluateSchedule } from '../src/engine/evaluate';
import { buildModel } from '../src/engine/model';
import type { Project, Shift } from '../src/types';
import { defaultGlobalRules } from '../src/types';
import { daysInMonth, uid } from '../src/utils';

let pass = 0;
let fail = 0;
function ok(name: string, cond: boolean, detail = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${detail}`); }
}
function makeShift(p: Partial<Shift> & { name: string }): Shift {
  return {
    id: uid(), shortLabel: p.name.slice(0, 2), startTime: '08:00', endTime: '17:00', crossDay: false,
    demandMode: 'fixed', defaultCount: 1, defaultMaxCount: 2, allowConsecutive: true, maxConsecutiveDays: 0,
    fairnessWeight: 2, isNight: false, note: '', color: 0, ...p,
  } as Shift;
}
function makeEmp(name: string, targetWorkDays: number | null = null, opts: Partial<any> = {}) {
  return {
    id: uid(), name, employeeCode: '', skills: [], active: true,
    targetWorkDays, targetTolerance: opts.targetTolerance ?? 0, targetHard: opts.targetHard ?? false,
    preferences: { preferredShifts: [], avoidShifts: [], preferWeekendRest: false },
    ...opts,
  };
}
function makeProject(shifts: Shift[], emps: any[], rules: any[] = [], gr: any = {}): Project {
  const year = 2026, month = 10; // 2026-11，30 天
  const days = daysInMonth(year, month);
  const requirements: Record<string, Record<string, number>> = {};
  const maxRequirements: Record<string, Record<string, number>> = {};
  for (let d = 1; d <= days; d++) {
    const iso = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const row: Record<string, number> = {};
    const mx: Record<string, number> = {};
    for (const s of shifts) {
      if (s.demandMode !== 'auto') row[s.id] = s.defaultCount;
      if (s.demandMode === 'range') mx[s.id] = s.defaultMaxCount;
    }
    requirements[iso] = row;
    maxRequirements[iso] = mx;
  }
  return {
    id: uid(), name: '测试', year, month, createdAt: 0, updatedAt: 0,
    employees: emps, shifts, requirements, maxRequirements, rules,
    globalRules: { ...defaultGlobalRules(), ...gr },
    schedule: null, locks: {}, scheduleMeta: null, notes: '',
  };
}
const year = 2026, month = 10;
const iso = (d: number) => `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

function spread(arr: number[]): number {
  return Math.max(...arr) - Math.min(...arr);
}
function noNightToOtherDay(input: any, A: (number | null)[][]): boolean {
  for (let e = 0; e < A.length; e++) {
    for (let d = 0; d + 1 < A[e].length; d++) {
      const a = A[e][d];
      const b = A[e][d + 1];
      if (a === null || b === null) continue;
      if (input.night[a] && b !== a) return false;
    }
  }
  return true;
}
function restShape(row: (number | null)[]): { singles: number; pairedDays: number; restDays: number; adjPairs: number } {
  let singles = 0, pairedDays = 0, restDays = 0, adjPairs = 0;
  let i = 0;
  while (i < row.length) {
    if (row[i] !== null) { i++; continue; }
    const start = i;
    while (i < row.length && row[i] === null) i++;
    const len = i - start;
    restDays += len;
    if (len === 1) singles++;
    else pairedDays += len;
    adjPairs += len - 1;
  }
  return { singles, pairedDays, restDays, adjPairs };
}

async function run(project: Project, budget = 3000) {
  const built = buildSolveInput(project);
  const res = await solveSchedule(built.input, { mode: 'full', timeBudgetMs: budget });
  const ev = evaluateSchedule(built.input, buildModel(built.input), res.assignments);
  return { built, res, ev };
}

async function main() {
  // 测试 1：不设置每日人数 + 月度目标 24 天 → 每天总人数与各班次人数均匀
  console.log('\n测试1 自动排班：每日分布均衡');
  {
    const shifts = [
      makeShift({ name: '早班', demandMode: 'auto' }),
      makeShift({ name: '晚班', demandMode: 'auto', startTime: '16:00', endTime: '00:00' }),
      makeShift({ name: '夜班', demandMode: 'auto', startTime: '00:00', endTime: '08:00', crossDay: true, isNight: true }),
    ];
    const emps = Array.from({ length: 10 }, (_, i) => makeEmp(`员工${i + 1}`, 24));
    const { res, ev } = await run(makeProject(shifts, emps));
    const daily = ev.filled.map((f) => f.reduce((a, c) => a + c, 0));
    ok('无硬违反', res.violations.filter((v) => v.hard).length === 0, res.violations.filter((v) => v.hard).map((v) => v.message).join('|'));
    ok('所有员工达到目标 24 天', ev.perEmp.every((p) => p.wd === 24), ev.perEmp.map((p) => p.wd).join(','));
    ok('每日总人数极差 ≤ 2（不再出现 10 人与 0 人）', spread(daily) <= 2, daily.join(','));
    for (let s = 0; s < 3; s++) {
      const col = ev.filled.map((f) => f[s]);
      ok(`第 ${s + 1} 个班次逐日人数极差 ≤ 2`, spread(col) <= 2, col.join(','));
    }
    ok('每日分布均衡度 ≥ 0.90', ev.score.dailyFairness >= 0.90, `${ev.score.dailyFairness}`);
  }

  // 测试 2：最低人数模式（每班至少 2 人）→ 超出最低的人数均匀铺开
  console.log('\n测试2 最低人数：额外人力均匀分布');
  {
    const shifts = [
      makeShift({ name: '早班', demandMode: 'min', defaultCount: 2 }),
      makeShift({ name: '晚班', demandMode: 'min', defaultCount: 2, startTime: '16:00', endTime: '00:00' }),
      makeShift({ name: '夜班', demandMode: 'min', defaultCount: 2, startTime: '00:00', endTime: '08:00', crossDay: true, isNight: true }),
    ];
    const emps = Array.from({ length: 12 }, (_, i) => makeEmp(`员工${i + 1}`, 20));
    const { res, ev } = await run(makeProject(shifts, emps));
    const daily = ev.filled.map((f) => f.reduce((a, c) => a + c, 0));
    ok('无硬违反', res.violations.filter((v) => v.hard).length === 0, res.violations.filter((v) => v.hard).map((v) => v.message).join('|'));
    ok('每班每天不少于 2 人', ev.filled.every((f) => f.every((c) => c >= 2)));
    ok('每日总人数极差 ≤ 2', spread(daily) <= 2, daily.join(','));
    for (let s = 0; s < 3; s++) {
      const col = ev.filled.map((f) => f[s]);
      ok(`第 ${s + 1} 个班次逐日人数极差 ≤ 2`, spread(col) <= 2, col.join(','));
    }
    ok('员工出勤天数接近目标（±1）', ev.perEmp.every((p) => Math.abs(p.wd - 20) <= 1), ev.perEmp.map((p) => p.wd).join(','));
  }

  // 测试 3：每天恰好 1 人夜班（人数范围 1~1）+ 早 3 晚 4
  console.log('\n测试3 每天固定 1 人夜班（范围 1~1）');
  {
    const shifts = [
      makeShift({ name: '早班', demandMode: 'fixed', defaultCount: 3 }),
      makeShift({ name: '晚班', demandMode: 'fixed', defaultCount: 4, startTime: '16:00', endTime: '00:00' }),
      makeShift({ name: '夜班', demandMode: 'range', defaultCount: 1, defaultMaxCount: 1, startTime: '00:00', endTime: '08:00', crossDay: true, isNight: true }),
    ];
    const emps = Array.from({ length: 10 }, (_, i) => makeEmp(`员工${i + 1}`, 24));
    const { built, res, ev } = await run(makeProject(shifts, emps));
    ok('无硬违反', res.violations.filter((v) => v.hard).length === 0, res.violations.filter((v) => v.hard).map((v) => v.message).join('|'));
    ok('每天恰好 1 人夜班', ev.filled.every((f) => f[2] === 1), ev.filled.map((f) => f[2]).join(','));
    ok('每天总人数恰好 8 人', ev.filled.every((f) => f.reduce((a, c) => a + c, 0) === 8));
    const nights = ev.perEmp.map((p) => p.shiftCnt[2]);
    ok('夜班在员工间相对均衡（极差 ≤ 4）', spread(nights) <= 4, nights.join(','));
    ok('每名员工的夜班连成一段（无零散夜班）', ev.perEmp.every((p) => p.shiftCnt[2] === 0 || p.nightRuns <= 1), ev.perEmp.map((p) => `${p.shiftCnt[2]}次/${p.nightRuns}段`).join(','));
    ok('夜班后次日未直接转其他班次', noNightToOtherDay(built.input, res.assignments));
    ok('各班次分配公平度 ≥ 0.75', Math.min(...ev.score.shiftFairness) >= 0.75, ev.score.shiftFairness.map((x) => x.toFixed(2)).join(','));
  }

  // 测试 4：每天至多 1 人夜班（范围 0~1）
  console.log('\n测试4 每天至多 1 人夜班（范围 0~1）');
  {
    const shifts = [
      makeShift({ name: '早班', demandMode: 'fixed', defaultCount: 3 }),
      makeShift({ name: '晚班', demandMode: 'fixed', defaultCount: 4, startTime: '16:00', endTime: '00:00' }),
      makeShift({ name: '夜班', demandMode: 'range', defaultCount: 0, defaultMaxCount: 1, startTime: '00:00', endTime: '08:00', crossDay: true, isNight: true }),
    ];
    const emps = Array.from({ length: 10 }, (_, i) => makeEmp(`员工${i + 1}`, 22));
    const { built, res, ev } = await run(makeProject(shifts, emps));
    const totalNight = ev.filled.reduce((a, f) => a + f[2], 0);
    ok('无硬违反', res.violations.filter((v) => v.hard).length === 0, res.violations.filter((v) => v.hard).map((v) => v.message).join('|'));
    ok('每天夜班不超过 1 人', ev.filled.every((f) => f[2] <= 1), ev.filled.map((f) => f[2]).join(','));
    ok('额外 10 人次夜班分散到 10 个不同日期', totalNight === 10 && ev.filled.filter((f) => f[2] === 1).length === 10, `totalNight=${totalNight}, days=${ev.filled.filter((f) => f[2] === 1).length}`);
    ok('额外夜班在员工间较均衡（每人不超过 2 次）', ev.perEmp.every((p) => p.shiftCnt[2] <= 2), ev.perEmp.map((p) => p.shiftCnt[2]).join(','));
    ok('夜班后次日未直接转其他班次', noNightToOtherDay(built.input, res.assignments));
  }

  // 测试 5：员工个人偏好（尽量休息 / 偏好班次 / 回避班次）尽可能满足
  console.log('\n测试5 员工个人偏好满足');
  {
    const shifts = [
      makeShift({ name: '早班', demandMode: 'fixed', defaultCount: 3 }),
      makeShift({ name: '晚班', demandMode: 'fixed', defaultCount: 3, startTime: '16:00', endTime: '00:00' }),
      makeShift({ name: '夜班', demandMode: 'fixed', defaultCount: 1, startTime: '00:00', endTime: '08:00', crossDay: true, isNight: true }),
    ];
    const emps = Array.from({ length: 10 }, (_, i) => makeEmp(`员工${i + 1}`, 21));
    const shIds = shifts.map((s) => s.id);
    const rules: any[] = [];
    for (let i = 0; i < emps.length; i++) {
      for (let k = 0; k < 5; k++) {
        const d = (i * 3 + k * 5) % 28 + 1;
        rules.push({ id: uid(), employeeId: emps[i].id, type: 'preferRest', dateStart: iso(d), dateEnd: iso(d), note: '' });
      }
      const pd = (i * 2) % 28 + 1;
      rules.push({ id: uid(), employeeId: emps[i].id, type: 'preferShift', shiftId: shIds[i % 3], dateStart: iso(pd), dateEnd: iso(pd), note: '' });
      rules.push({ id: uid(), employeeId: emps[i].id, type: 'avoidShift', shiftId: shIds[(i + 1) % 3], dateStart: iso(1), dateEnd: iso(30), note: '' });
    }
    const { res, ev } = await run(makeProject(shifts, emps, rules));
    ok('无硬违反', res.violations.filter((v) => v.hard).length === 0, res.violations.filter((v) => v.hard).map((v) => v.message).join('|'));
    ok('偏好满足率 ≥ 92%', ev.score.prefRate >= 0.92, `${(ev.score.prefRate * 100).toFixed(1)}%（${ev.prefSatisfied}/${ev.prefTotal}）`);
    ok('综合评分 ≥ 94', ev.score.total >= 94, `${ev.score.total}`);
  }

  // 测试 6：随机硬性规则组合（可行场景）全部满足
  console.log('\n测试6 个人特殊硬规则');
  {
    const shifts = [
      makeShift({ name: '早班', demandMode: 'fixed', defaultCount: 2 }),
      makeShift({ name: '晚班', demandMode: 'fixed', defaultCount: 3, startTime: '16:00', endTime: '00:00' }),
      makeShift({ name: '夜班', demandMode: 'fixed', defaultCount: 1, startTime: '00:00', endTime: '08:00', crossDay: true, isNight: true }),
    ];
    const emps = Array.from({ length: 10 }, (_, i) => makeEmp(`员工${i + 1}`, 20));
    const shIds = shifts.map((s) => s.id);
    let seed = 1;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    const rules: any[] = [];
    for (const e of emps) {
      const used = new Set<number>();
      const pick = () => { let d: number; do { d = 1 + Math.floor(rnd() * 30); } while (used.has(d)); used.add(d); return d; };
      let d = pick(); rules.push({ id: uid(), employeeId: e.id, type: 'mustRest', dateStart: iso(d), dateEnd: iso(d), note: '' });
      d = pick(); rules.push({ id: uid(), employeeId: e.id, type: 'mustWork', dateStart: iso(d), dateEnd: iso(d), note: '' });
      d = pick();
      const msShift = shIds[Math.floor(rnd() * 3)];
      rules.push({ id: uid(), employeeId: e.id, type: 'mustShift', shiftId: msShift, dateStart: iso(d), dateEnd: iso(d), note: '' });
      const forbidShift = shIds.find((x) => x !== msShift)!;
      const fd = 1 + Math.floor(rnd() * 25);
      rules.push({ id: uid(), employeeId: e.id, type: 'forbidShift', shiftId: forbidShift, dateStart: iso(fd), dateEnd: iso(fd + 3), note: '' });
    }
    // 避免 forbid 与 mustShift 冲突：上面 forbid 已保证不是同一班次
    const { res, ev } = await run(makeProject(shifts, emps, rules));
    ok('无硬违反', res.violations.filter((v) => v.hard).length === 0, res.violations.filter((v) => v.hard).map((v) => v.message).join('|'));
    ok('每日人力需求全部满足', ev.filled.every((f) => f[0] === 2 && f[1] === 3 && f[2] === 1), ev.filled.map((f) => f.join('/')).join(' '));
    ok('综合评分 ≥ 95', ev.score.total >= 95, `${ev.score.total}`);
  }

  // 测试 7：锁定单元格后重新优化（reopt）不破坏锁定值
  console.log('\n测试7 锁定后重新优化');
  {
    const shifts = [
      makeShift({ name: '早班', demandMode: 'fixed', defaultCount: 3 }),
      makeShift({ name: '晚班', demandMode: 'fixed', defaultCount: 4, startTime: '16:00', endTime: '00:00' }),
      makeShift({ name: '夜班', demandMode: 'range', defaultCount: 1, defaultMaxCount: 1, startTime: '00:00', endTime: '08:00', crossDay: true, isNight: true }),
    ];
    const emps = Array.from({ length: 10 }, (_, i) => makeEmp(`员工${i + 1}`, 24));
    const p = makeProject(shifts, emps);
    const first = await run(p);
    p.schedule = assignmentsToSchedule(p, first.built, first.res.assignments);
    p.locks = {};
    p.locks[emps[0].id] = Array(30).fill(false);
    p.locks[emps[0].id][0] = true;
    p.locks[emps[0].id][1] = true;
    const lockedVals = p.schedule[emps[0].id].slice(0, 2);
    const b2 = buildSolveInput(p);
    const res2 = await solveSchedule(b2.input, { mode: 'reopt', timeBudgetMs: 3000 });
    const sched2 = assignmentsToSchedule(p, b2, res2.assignments);
    ok('锁定单元格保持不变', JSON.stringify(sched2[emps[0].id].slice(0, 2)) === JSON.stringify(lockedVals), `${JSON.stringify(lockedVals)} -> ${JSON.stringify(sched2[emps[0].id].slice(0, 2))}`);
    ok('重排后无硬违反', res2.violations.filter((v) => v.hard).length === 0, res2.violations.filter((v) => v.hard).map((v) => v.message).join('|'));
  }


  // 测试 8：连续夜班（每人 5 天夜班尽量连在一起）
  console.log('\n测试8 夜班连续成段与公平');
  {
    const shifts = [
      makeShift({ name: '早班', demandMode: 'fixed', defaultCount: 2 }),
      makeShift({ name: '晚班', demandMode: 'fixed', defaultCount: 2, startTime: '16:00', endTime: '00:00' }),
      makeShift({ name: '夜班', demandMode: 'fixed', defaultCount: 1, startTime: '00:00', endTime: '08:00', crossDay: true, isNight: true, maxConsecutiveDays: 7 }),
    ];
    const emps = Array.from({ length: 6 }, (_, i) => makeEmp(`员工${i + 1}`, 25));
    const { built, res, ev } = await run(makeProject(shifts, emps));
    ok('无硬违反', res.violations.filter((v) => v.hard).length === 0, res.violations.filter((v) => v.hard).map((v) => v.message).join('|'));
    ok('每人夜班约 5 天（极差 ≤ 2）', spread(ev.perEmp.map((p) => p.shiftCnt[2])) <= 2, ev.perEmp.map((p) => p.shiftCnt[2]).join(','));
    ok('每人的夜班连成一段', ev.perEmp.every((p) => p.shiftCnt[2] <= 1 || p.nightRuns === 1), ev.perEmp.map((p) => `${p.shiftCnt[2]}次/${p.nightRuns}段`).join(','));
    ok('最长连续夜班 ≥ 4 天', ev.perEmp.some((p) => p.maxNightRun >= 4), ev.perEmp.map((p) => p.maxNightRun).join(','));
    ok('夜班后次日未直接转其他班次', noNightToOtherDay(built.input, res.assignments));
  }

  // 测试 9：连休优先（双休）
  console.log('\n测试9 连休优先（双休）');
  {
    const shifts = [makeShift({ name: '白班', demandMode: 'auto' })];
    const emps = Array.from({ length: 10 }, (_, i) => makeEmp(`员工${i + 1}`, 22));
    const { res, ev } = await run(makeProject(shifts, emps));
    const shapes = res.assignments.map((row) => restShape(row));
    const totalRest = shapes.reduce((a, x) => a + x.restDays, 0);
    const totalPaired = shapes.reduce((a, x) => a + x.pairedDays, 0);
    const totalSingles = shapes.reduce((a, x) => a + x.singles, 0);
    ok('无硬违反', res.violations.filter((v) => v.hard).length === 0, res.violations.filter((v) => v.hard).map((v) => v.message).join('|'));
    ok('所有员工达到目标 22 天', ev.perEmp.every((p) => p.wd === 22), ev.perEmp.map((p) => p.wd).join(','));
    ok('休息日以连续双休为主（孤立单休 ≤ 4 天）', totalSingles <= 4, `单休 ${totalSingles} 天，连休 ${totalPaired}/${totalRest} 天`);
    ok('连休占比 ≥ 90%', totalPaired / Math.max(1, totalRest) >= 0.9, `${totalPaired}/${totalRest}`);
  }

  // 测试 10：分散休息偏好（上三休一 / 上四休一）
  console.log('\n测试10 分散休息偏好');
  {
    const shifts = [makeShift({ name: '白班', demandMode: 'auto' })];
    const emps = Array.from({ length: 10 }, (_, i) => makeEmp(`员工${i + 1}`, 22, {
      preferences: { preferredShifts: [], avoidShifts: [], preferWeekendRest: false, restStyle: 'spread' },
    }));
    const { res, ev } = await run(makeProject(shifts, emps));
    const shapes = res.assignments.map((row) => restShape(row));
    const totalAdj = shapes.reduce((a, x) => a + x.adjPairs, 0);
    ok('无硬违反', res.violations.filter((v) => v.hard).length === 0, res.violations.filter((v) => v.hard).map((v) => v.message).join('|'));
    ok('所有员工达到目标 22 天', ev.perEmp.every((p) => p.wd === 22), ev.perEmp.map((p) => p.wd).join(','));
    ok('休息日不连休（连续休息相邻对 ≤ 2）', totalAdj <= 2, `连续休息相邻对 ${totalAdj}`);
  }

  // 测试 11：新建班次默认“不设置人力需求” + 旧数据迁移默认值
  console.log('\n测试11 默认设置与数据迁移');
  {
    const p = makeProject([makeShift({ name: '白班', demandMode: 'fixed', defaultCount: 1 })], [makeEmp('张三', 22)]);
    ok('新建班次默认 demandMode=auto', newShiftFor(p).demandMode === 'auto');
    const raw = {
      id: uid(), name: '旧项目', year: 2026, month: 10,
      employees: [{ id: 'e1', name: '张三', employeeCode: '', skills: [], active: true, targetWorkDays: 22, targetTolerance: 0, targetHard: false, preferences: { preferredShifts: [], avoidShifts: [], preferWeekendRest: false } }],
      shifts: [{ id: 's1', name: '白班', shortLabel: '白', startTime: '08:00', endTime: '17:00', crossDay: false, defaultValue: 1, defaultCount: 8, allowConsecutive: true, maxConsecutiveDays: 0, fairnessWeight: 2, note: '', color: 0 }],
      requirements: { '2026-11-01': { s1: 8 } },
    };
    const migrated = sanitizeProject(raw)!;
    ok('旧项目员工默认休假方式=连休优先', migrated.employees[0].preferences.restStyle === 'consecutive');
    ok('旧项目夜班策略默认迁移为尽量连续', migrated.globalRules.nightMode === 'consecutive');
    ok('旧项目班次仍保留固定人数模式', migrated.shifts[0].demandMode === 'fixed');

    // 已手动选择过“均衡分散”的项目（algoVersion=2）不被再次迁移
    const kept = sanitizeProject({ ...raw, algoVersion: 2, globalRules: { ...defaultGlobalRules(), nightMode: 'spread' } })!;
    ok('用户手动选择的均衡分散保持不变', kept.globalRules.nightMode === 'spread');
  }

  console.log(`\n===== v1.2.0 测试完成：通过 ${pass}，失败 ${fail} =====`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
