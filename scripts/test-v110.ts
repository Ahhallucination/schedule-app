// v1.1.0 引擎测试脚本：覆盖 12 个测试场景
// 运行：node --import tsx scripts/test-v110.ts
import { solveSchedule } from '../src/engine/solve';
import { buildSolveInput } from '../src/engine/input';
import { evaluateSchedule } from '../src/engine/evaluate';
import { buildModel } from '../src/engine/model';
import { checkFeasibility } from '../src/engine/feasibility';
import { sanitizeProject } from '../src/storage';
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

async function run(project: Project) {
  const built = buildSolveInput(project);
  return solveSchedule(built.input, { mode: 'full', timeBudgetMs: 3000 });
}
function evalOf(project: Project, assignments: (number | null)[][]) {
  const built = buildSolveInput(project);
  return { built, ev: evaluateSchedule(built.input, buildModel(built.input), assignments) };
}

async function main() {
  const year = 2026, month = 10;

  // 测试 1：固定人数（旧功能不受影响）
  console.log('\n测试1 固定人数');
  {
    const shifts = [
      makeShift({ name: '白班', demandMode: 'fixed', defaultCount: 6 }),
      makeShift({ name: '夜班', demandMode: 'fixed', defaultCount: 4, startTime: '00:00', endTime: '08:00', crossDay: true, isNight: true, maxConsecutiveDays: 3 }),
    ];
    const emps = Array.from({ length: 15 }, (_, i) => makeEmp(`员工${i + 1}`, 22));
    const p = makeProject(shifts, emps);
    const r = await run(p);
    const { ev } = evalOf(p, r.assignments);
    ok('白班每日固定 6 人', ev.filled.every((row) => row[0] === 6), `白班 ${ev.filled.map((x) => x[0]).join(',')}`);
    ok('夜班每日固定 4 人', ev.filled.every((row) => row[1] === 4), `夜班 ${ev.filled.map((x) => x[1]).join(',')}`);
    ok('无硬违反', r.violations.filter((v) => v.hard).length === 0, r.violations.filter((v) => v.hard).map((v) => v.message).join('|'));
  }

  // 测试 2：最低人数（夜班至少 2 人，不强制固定）
  console.log('\n测试2 最低人数');
  {
    const shifts = [
      makeShift({ name: '白班', demandMode: 'fixed', defaultCount: 6 }),
      makeShift({ name: '夜班', demandMode: 'min', defaultCount: 2, startTime: '00:00', endTime: '08:00', crossDay: true, isNight: true, maxConsecutiveDays: 3 }),
    ];
    const emps = Array.from({ length: 12 }, (_, i) => makeEmp(`员工${i + 1}`, 22));
    const p = makeProject(shifts, emps);
    const r = await run(p);
    const { ev } = evalOf(p, r.assignments);
    ok('夜班每日 >= 2 人', ev.filled.every((row) => row[1] >= 2), `夜班 ${ev.filled.map((x) => x[1]).join(',')}`);
    ok('夜班非固定（存在 >2 人的情况）', ev.filled.some((row) => row[1] > 2));
    ok('无硬违反', r.violations.filter((v) => v.hard).length === 0);
  }

  // 测试 3：人数范围（白班 5~8）
  console.log('\n测试3 人数范围');
  {
    const shifts = [
      makeShift({ name: '白班', demandMode: 'range', defaultCount: 5, defaultMaxCount: 8 }),
      makeShift({ name: '夜班', demandMode: 'fixed', defaultCount: 3, startTime: '00:00', endTime: '08:00', crossDay: true, isNight: true, maxConsecutiveDays: 3 }),
    ];
    const emps = Array.from({ length: 14 }, (_, i) => makeEmp(`员工${i + 1}`, 22));
    const p = makeProject(shifts, emps);
    const r = await run(p);
    const { ev } = evalOf(p, r.assignments);
    ok('白班每日在 5~8 人之间', ev.filled.every((row) => row[0] >= 5 && row[0] <= 8), `白班 ${ev.filled.map((x) => x[0]).join(',')}`);
    ok('无「超上限」硬违反', r.violations.filter((v) => v.hard && v.kind === 'overMax').length === 0);
  }

  // 测试 4：无人数需求（auto 模式，不出现虚假缺口）
  console.log('\n测试4 无人数需求');
  {
    const shifts = [
      makeShift({ name: '白班', demandMode: 'auto' }),
      makeShift({ name: '夜班', demandMode: 'auto', startTime: '00:00', endTime: '08:00', crossDay: true, isNight: true, maxConsecutiveDays: 3 }),
    ];
    const emps = Array.from({ length: 10 }, (_, i) => makeEmp(`员工${i + 1}`, 22));
    const p = makeProject(shifts, emps);
    const r = await run(p);
    const { built, ev } = evalOf(p, r.assignments);
    const feas = checkFeasibility(built.input, buildModel(built.input));
    ok('可行性检测无「需求为空」冲突', feas.conflicts.every((c) => !c.message.includes('人力需求为空')));
    ok('无人力缺口硬违反', r.violations.filter((v) => v.hard && v.kind === 'shortage').length === 0);
    ok('员工达到目标出勤天数附近', ev.perEmp.every((s) => Math.abs(s.wd - 22) <= 3), `出勤 ${ev.perEmp.map((s) => s.wd).join(',')}`);
    ok('排班非空（有安排）', r.assignments.some((row) => row.some((c) => c !== null)));
  }

  // 测试 5：旧项目兼容
  console.log('\n测试5 旧项目兼容');
  {
    const oldShifts = [
      { id: 's1', name: '白班', shortLabel: '白', startTime: '08:00', endTime: '17:00', crossDay: false, defaultCount: 8, allowConsecutive: true, maxConsecutiveDays: 0, fairnessWeight: 2, note: '', color: 0 },
    ];
    const raw = { id: 'old1', name: '旧项目', year: 2026, month: 10, employees: [makeEmp('张三', 22)], shifts: oldShifts, requirements: { '2026-11-01': { s1: 8 } } };
    const p = sanitizeProject(raw);
    ok('旧班次默认 demandMode=fixed', p!.shifts[0].demandMode === 'fixed');
    ok('旧班次默认 isNight=false', p!.shifts[0].isNight === false);
    ok('旧数据员工/需求保留', p!.employees.length === 1 && p!.requirements['2026-11-01'].s1 === 8);
    ok('nightMode 旧数据默认迁移为 consecutive', p!.globalRules.nightMode === 'consecutive');
    ok('员工休假方式默认 consecutive', p!.employees[0].preferences.restStyle === 'consecutive');
  }

  // 测试 6：夜班均衡分散
  console.log('\n测试6 夜班均衡分散');
  {
    const shifts = [
      makeShift({ name: '白班', demandMode: 'fixed', defaultCount: 6 }),
      makeShift({ name: '夜班', demandMode: 'fixed', defaultCount: 1, startTime: '00:00', endTime: '08:00', crossDay: true, isNight: true, maxConsecutiveDays: 3, fairnessWeight: 3 }),
    ];
    const emps = Array.from({ length: 11 }, (_, i) => makeEmp(`员工${i + 1}`, 20));
    const p = makeProject(shifts, emps, [], { nightMode: 'spread' });
    const r = await run(p);
    const { ev } = evalOf(p, r.assignments);
    const nightHolders = ev.perEmp.filter((s) => s.shiftCnt[1] > 0).length;
    ok('夜班由多人分担（公平）', nightHolders >= 5, `夜班分布 ${ev.perEmp.map((s) => s.shiftCnt[1]).join(',')}`);
    ok('无硬违反', r.violations.filter((v) => v.hard).length === 0);
  }

  // 测试 7：夜班尽量连续（多个夜班排成连续段而非相隔数天）
  console.log('\n测试7 夜班尽量连续');
  {
    const shifts = [
      makeShift({ name: '白班', demandMode: 'fixed', defaultCount: 2 }),
      makeShift({ name: '夜班', demandMode: 'fixed', defaultCount: 1, startTime: '00:00', endTime: '08:00', crossDay: true, isNight: true, maxConsecutiveDays: 4, fairnessWeight: 3 }),
    ];
    const emps = Array.from({ length: 5 }, (_, i) => makeEmp(`员工${i + 1}`, 20));
    const p = makeProject(shifts, emps, [], { nightMode: 'consecutive' });
    const r = await run(p);
    const { ev } = evalOf(p, r.assignments);
    ok('夜班需求每日满足（>=1）', ev.filled.every((row) => row[1] >= 1), `夜班 ${ev.filled.map((x) => x[1]).join(',')}`);
    const multiNight = ev.perEmp.filter((s) => s.shiftCnt[1] >= 3);
    ok('存在承担多个夜班的员工', multiNight.length > 0);
    if (multiNight.length > 0) {
      const avgIso = multiNight.reduce((a, s) => a + s.isolatedNights, 0) / multiNight.length;
      ok('多夜班员工平均孤立夜班 ≤ 1', avgIso <= 1, `平均孤立 ${avgIso.toFixed(2)}`);
      ok('形成连续夜班段（最长连夜 >= 2）', multiNight.some((s) => s.maxNightRun >= 2), `最长连夜 ${multiNight.map((s) => s.maxNightRun).join(',')}`);
    }
    ok('无硬违反', r.violations.filter((v) => v.hard).length === 0, r.violations.filter((v) => v.hard).map((v) => v.message).join('|'));
  }

  // 测试 8：指定连续夜班天数（目标 3 天）
  console.log('\n测试8 指定连续天数');
  {
    const shifts = [
      makeShift({ name: '白班', demandMode: 'fixed', defaultCount: 3 }),
      makeShift({ name: '夜班', demandMode: 'fixed', defaultCount: 1, startTime: '00:00', endTime: '08:00', crossDay: true, isNight: true, maxConsecutiveDays: 4, fairnessWeight: 3 }),
    ];
    const emps = Array.from({ length: 6 }, (_, i) => makeEmp(`员工${i + 1}`, 21));
    const p = makeProject(shifts, emps, [], { nightMode: 'targeted', nightTargetDays: 3 });
    const r = await run(p);
    const { ev } = evalOf(p, r.assignments);
    const multiNight = ev.perEmp.filter((s) => s.shiftCnt[1] >= 3);
    ok('存在 >= 3 天的连续夜班段', multiNight.some((s) => s.maxNightRun >= 3), `最长连夜 ${multiNight.map((s) => s.maxNightRun).join(',')}`);
    ok('无硬违反', r.violations.filter((v) => v.hard).length === 0, r.violations.filter((v) => v.hard).map((v) => v.message).join('|'));
  }

  // 测试 9：硬约束冲突（连续夜班目标 3 天，但第 2 天必须休息）
  console.log('\n测试9 硬约束冲突');
  {
    const shifts = [
      makeShift({ name: '白班', demandMode: 'fixed', defaultCount: 2 }),
      makeShift({ name: '夜班', demandMode: 'fixed', defaultCount: 1, startTime: '00:00', endTime: '08:00', crossDay: true, isNight: true, maxConsecutiveDays: 3, fairnessWeight: 3 }),
    ];
    const emps = Array.from({ length: 5 }, (_, i) => makeEmp(`员工${i + 1}`, 20));
    const iso = (d: number) => `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const rules = [{ id: uid(), employeeId: emps[0].id, type: 'mustRest', dateStart: iso(2), dateEnd: iso(2), note: '' }];
    const p = makeProject(shifts, emps, rules, { nightMode: 'targeted', nightTargetDays: 3 });
    const r = await run(p);
    const { built, ev } = evalOf(p, r.assignments);
    ok('无硬违反（mustRest 被遵守）', r.violations.filter((v) => v.hard).length === 0, r.violations.filter((v) => v.hard).map((v) => v.message).join('|'));
    const e0 = built.empIdx.get(emps[0].id)!;
    ok('员工1 第2日未排班（遵守硬约束）', r.assignments[e0][1] === null);
  }

  // 测试 10：公平性（夜班不长期集中少数人）
  console.log('\n测试10 公平性');
  {
    const shifts = [
      makeShift({ name: '白班', demandMode: 'fixed', defaultCount: 6 }),
      makeShift({ name: '夜班', demandMode: 'fixed', defaultCount: 2, startTime: '00:00', endTime: '08:00', crossDay: true, isNight: true, maxConsecutiveDays: 4, fairnessWeight: 3 }),
    ];
    const emps = Array.from({ length: 12 }, (_, i) => makeEmp(`员工${i + 1}`, 21));
    const p = makeProject(shifts, emps, [], { nightMode: 'consecutive' });
    const r = await run(p);
    const { ev } = evalOf(p, r.assignments);
    const counts = ev.perEmp.map((s) => s.shiftCnt[1]);
    const spread = Math.max(...counts) - Math.min(...counts);
    ok('夜班极差 <= 4', spread <= 4, `夜班分布 ${counts.join(',')} 极差 ${spread}`);
    ok('无硬违反', r.violations.filter((v) => v.hard).length === 0);
  }

  // 测试 11：人工调整（手动改夜班后规则即时更新）
  console.log('\n测试11 人工调整');
  {
    const shifts = [
      makeShift({ name: '白班', demandMode: 'fixed', defaultCount: 6 }),
      makeShift({ name: '夜班', demandMode: 'range', defaultCount: 2, defaultMaxCount: 3, startTime: '00:00', endTime: '08:00', crossDay: true, isNight: true, maxConsecutiveDays: 3 }),
    ];
    const emps = Array.from({ length: 12 }, (_, i) => makeEmp(`员工${i + 1}`, 21));
    const p = makeProject(shifts, emps);
    const r = await run(p);
    const { built } = evalOf(p, r.assignments);
    const model = buildModel(built.input);
    const A = r.assignments.map((row) => [...row]);
    // 把第一天所有夜班员工改为休息，制造低于最少人数的缺口
    for (let e = 0; e < A.length; e++) if (A[e][0] === 1) A[e][0] = null;
    const ev = evaluateSchedule(built.input, model, A);
    ok('修改后检测到夜班缺口硬违反', ev.violations.some((v) => v.hard && v.kind === 'shortage' && v.shift === 1), ev.violations.map((v) => v.message).join(' | '));
  }

  // 测试 12：数据导出（Excel 相关逻辑，engine 层验证统计完整性）
  console.log('\n测试12 数据导出（统计字段完整性）');
  {
    const shifts = [
      makeShift({ name: '白班', demandMode: 'fixed', defaultCount: 6 }),
      makeShift({ name: '夜班', demandMode: 'fixed', defaultCount: 2, startTime: '00:00', endTime: '08:00', crossDay: true, isNight: true, maxConsecutiveDays: 4, fairnessWeight: 3 }),
    ];
    const emps = Array.from({ length: 12 }, (_, i) => makeEmp(`员工${i + 1}`, 21));
    const p = makeProject(shifts, emps, [], { nightMode: 'consecutive' });
    const r = await run(p);
    const { ev } = evalOf(p, r.assignments);
    ok('员工统计含夜班字段', ev.perEmp.every((s) => typeof s.nights === 'number' && typeof s.maxNightRun === 'number' && typeof s.nightRuns === 'number'));
    ok('每日统计 filled 完整', ev.filled.length === daysInMonth(2026, 10) && ev.filled[0].length === 2);
    ok('评分字段完整', typeof ev.score.total === 'number' && typeof ev.score.hardRate === 'number');
  }

  console.log(`\n===== 测试完成：通过 ${pass}，失败 ${fail} =====`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
