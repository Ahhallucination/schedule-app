// 局部搜索优化：确定性、时间预算可控、支持取消、不冻结界面
// v1.2.0 全面重写：
//   - 统一目标分层（显式规则 > 综合硬约束 > 固定超员 > 出勤目标 > 均衡/公平/偏好）
//   - 扩大邻域：任意单格改班/休息、工作平移、同日调班、同日互换、跨日互换
//   - 严格字典序接受 + 迭代局部搜索（ILS，固定种子确定性扰动）
import type { Model } from './model';
import type { SolveInput } from './types';
import { effMax, effMin } from './types';
import { restGapMinutes } from './time';
import {
  applyChange, dayBalanceCost, empCost, empHardParts, isWorked, makeCostCtx, targetDeviation, nightImbalance,
  type AssignMat, type CostCtx,
} from './cost';

export interface ImproveOpts {
  onProgress?: (pct: number, msg: string) => void;
  isCancelled?: () => boolean;
  /** 总时间预算（毫秒） */
  timeBudgetMs: number;
  /** 进度区间 */
  progressFrom: number;
  progressTo: number;
}

export interface ImproveResult {
  iterations: number;
  cancelled: boolean;
  ctx: CostCtx;
}

interface Change { e: number; d: number; v: number | null }

/** 目标向量（严格字典序比较） */
interface Vec {
  /** 显式规则硬违反 */
  ex: number;
  /** 综合硬违反：人力缺口/超上限 + 连续/休息等派生违反 */
  hard: number;
  /** 固定人数超员软成本 */
  dsoft: number;
  target: number;
  night: number;
  /** 其余软成本：出勤目标 + 每日/每班次均衡 + 夜班策略 + 公平性 + 偏好 + 连休/舒适度 */
  soft: number;
}

function betterVec(a: Vec, b: Vec): boolean {
  if (a.ex !== b.ex) return a.ex < b.ex;
  if (a.hard !== b.hard) return a.hard < b.hard;
  if (a.dsoft !== b.dsoft) return a.dsoft < b.dsoft;
  if (a.target !== b.target) return a.target < b.target;
  if (Math.abs(a.night - b.night) > 1e-7) return a.night < b.night;
  return a.soft < b.soft - 1e-7;
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

export async function improveSchedule(
  input: SolveInput,
  model: Model,
  A: AssignMat,
  opts: ImproveOpts
): Promise<ImproveResult> {
  const E = input.employees.length;
  const D = input.days;
  const S = input.shifts.length;

  let ctx: CostCtx = makeCostCtx(input, model);
  let cur: Vec = { ex: 0, hard: 0, dsoft: 0, target: 0, night: 0, soft: 0 };
  let iterations = 0;
  let userCancelled = false;

  const start = Date.now();
  const deadline = start + Math.max(200, opts.timeBudgetMs);
  let protectDeadline = Infinity;
  const isLocked = (e: number, d: number) => !!input.lockedMask[e]?.[d];
  /** d 的相邻日期中是否有休息日（用于连休/分散休息优化的候选筛选） */
  const restAdj = (e: number, d: number): boolean =>
    (d > 0 && A[e][d - 1] === null) || (d + 1 < D && A[e][d + 1] === null);

  /** 时间 / 取消检查：仅用户取消返回 true 并标记 cancelled；时间耗尽只停止 */
  const stopProbe = (): boolean => {
    if (opts.isCancelled?.()) { userCancelled = true; return true; }
    return Date.now() > Math.min(deadline, protectDeadline);
  };
  let checks = 0;
  const yielding = async () => {
    checks++;
    const pct = Math.min(opts.progressTo, opts.progressFrom + (opts.progressTo - opts.progressFrom) * Math.min(1, (Date.now() - start) / Math.max(1, opts.timeBudgetMs)));
    opts.onProgress?.(pct, '正在优化排班均匀度、公平性与个人需求…');
    await tick();
  };

  /** 将 A 载入 ctx 并重新计算当前目标向量 */
  const rebuild = () => {
    ctx = makeCostCtx(input, model);
    for (let e = 0; e < E; e++) {
      for (let d = 0; d < D; d++) applyChange(ctx, e, d, null, A[e][d]);
    }
    recomputeVec();
  };

  // 初始计数器
  for (let e = 0; e < E; e++) {
    for (let d = 0; d < D; d++) applyChange(ctx, e, d, null, A[e][d]);
  }

  function recomputeVec() {
    let ex = 0;
    let derived = 0;
    let target = 0;
    let soft = 0;
    for (let e = 0; e < E; e++) {
      const hp = empHardParts(ctx, A, e);
      ex += hp.explicit;
      derived += hp.derived;
      target += targetDeviation(ctx, e);
      soft += empCost(ctx, A, e);
    }
    cur = {
      ex,
      hard: 3 * ctx.demandHard + derived,
      dsoft: ctx.demandSoft,
      target,
      night: nightImbalance(ctx),
      soft: soft + dayBalanceCost(ctx),
    };
  }
  recomputeVec();

  // 已均分且覆盖固定需求的夜班先保留，优先修复其余班次的休息与出勤。
  const nightCounts = ctx.nightCounts;
  let protectNights = ctx.nightDemandExplicit && input.nightMode !== 'spread' &&
    nightCounts.length > 0 && Math.max(...nightCounts) - Math.min(...nightCounts) <= 1 &&
    input.shifts.some((_, s) => input.night[s] && input.demandMode[s] !== 'auto') &&
    input.shifts.every((_, s) => !input.night[s] || input.demandMode[s] === 'auto' ||
      ctx.filled.every((row, d) => row[s] === effMin(input, d, s)));

  if (protectNights) protectDeadline = start + Math.max(200, opts.timeBudgetMs * 0.35);

  const attempt = (changes: Change[]): boolean => {
    if (protectNights && changes.some(({ e, d, v }) => {
      const old = A[e][d];
      return old !== v && ((old !== null && input.night[old]) || (v !== null && input.night[v]));
    })) return false;
    const emps: number[] = [];
    for (const c of changes) if (!emps.includes(c.e)) emps.push(c.e);
    let oldEx = 0;
    let oldDerived = 0;
    let oldSoft = 0;
    let oldTarget = 0;
    for (const e of emps) {
      const hp = empHardParts(ctx, A, e);
      oldEx += hp.explicit;
      oldDerived += hp.derived;
      oldSoft += empCost(ctx, A, e);
      oldTarget += targetDeviation(ctx, e);
    }
    const oldDay = dayBalanceCost(ctx);
    const oldDemandHard = ctx.demandHard;
    const prevs = changes.map((c) => A[c.e][c.d]);
    for (let i = 0; i < changes.length; i++) {
      const c = changes[i];
      applyChange(ctx, c.e, c.d, prevs[i], c.v);
      A[c.e][c.d] = c.v;
    }
    let newEx = 0;
    let newDerived = 0;
    let newSoft = 0;
    let newTarget = 0;
    for (const e of emps) {
      const hp = empHardParts(ctx, A, e);
      newEx += hp.explicit;
      newDerived += hp.derived;
      newSoft += empCost(ctx, A, e);
      newTarget += targetDeviation(ctx, e);
    }
    const newDay = dayBalanceCost(ctx);
    const cand: Vec = {
      ex: cur.ex - oldEx + newEx,
      hard: cur.hard - oldDerived + newDerived + 3 * (ctx.demandHard - oldDemandHard),
      dsoft: ctx.demandSoft,
      target: cur.target - oldTarget + newTarget,
      night: nightImbalance(ctx),
      soft: cur.soft - oldSoft + newSoft - oldDay + newDay,
    };
    if (betterVec(cand, cur)) {
      cur = cand;
      iterations++;
      for (const e of emps) hardCache[e] = -1;
      return true;
    }
    // 回滚
    for (let i = changes.length - 1; i >= 0; i--) {
      const c = changes[i];
      applyChange(ctx, c.e, c.d, c.v, prevs[i]);
      A[c.e][c.d] = prevs[i];
    }
    return false;
  };

  // 员工硬违反缓存（-1 未计算，0 无，1 有），随接受移动失效
  const hardCache = new Int8Array(E).fill(-1);
  const hasHard = (e: number): boolean => {
    if (hardCache[e] < 0) {
      const hp = empHardParts(ctx, A, e);
      hardCache[e] = hp.explicit > 0 || hp.derived > 0 ? 1 : 0;
    }
    return hardCache[e] === 1;
  };
  const clearHardCache = () => hardCache.fill(-1);

  const isBetterCell = (e: number, d: number, v: number | null): boolean => attempt([{ e, d, v }]);

  /** 优先修复倒班休息冲突。必要时同时交换两天的班次，保持双方出勤和每日人数。 */
  const repairTransitions = (): boolean => {
    let improved = false;
    for (let e = 0; e < E; e++) {
      if (empHardParts(ctx, A, e).derived === 0) continue;
      let prev = -1;
      const badDays = new Set<number>();
      for (let d = 0; d < D; d++) {
        const s = A[e][d];
        if (s === null) continue;
        if (prev >= 0) {
          const before = A[e][prev] as number;
          const short = restGapMinutes(input.shifts[before], prev, input.shifts[s], d) < input.minRestHours * 60;
          const nightTurn = d === prev + 1 && input.night[before] && before !== s;
          if (short || nightTurn) { badDays.add(prev); badDays.add(d); }
        }
        prev = d;
      }
      for (const d of badDays) {
        if (isLocked(e, d)) continue;
        for (let other = 0; other < E; other++) {
          if ((++checks & 255) === 0 && stopProbe()) return improved;
          const x = A[e][d], y = A[other][d];
          if (other === e || x === null || y === null || x === y || isLocked(other, d)) continue;
          if (!model.allowed[e][d][y] || !model.allowed[other][d][x]) continue;
          if (attempt([{ e, d, v: y }, { e: other, d, v: x }])) { improved = true; continue; }
          for (let d2 = 0; d2 < D; d2++) {
            if ((++checks & 255) === 0 && stopProbe()) return improved;
            if (d2 === d || isLocked(e, d2) || isLocked(other, d2)) continue;
            const a = A[e][d2], b = A[other][d2];
            if (a === null || b === null || a === b || !model.allowed[e][d2][b] || !model.allowed[other][d2][a]) continue;
            if (attempt([{ e, d, v: y }, { e: other, d, v: x },
              { e, d: d2, v: b }, { e: other, d: d2, v: a }])) {
              improved = true;
              break;
            }
          }
        }
      }
    }
    return improved;
  };

  /** 邻域1：任意单格调整（上班↔休息、同日改班次） */
  const moveSingleCell = (): boolean => {
    let improved = false;
    for (let e = 0; e < E; e++) {
      for (let d = 0; d < D; d++) {
        if (isLocked(e, d)) continue;
        if ((++checks & 255) === 0 && stopProbe()) return improved;
        const s = A[e][d];
        if (s !== null) {
          // 取消当天安排（指定班次/必须上班日不主动取消；由高优先级规则保护）
          if (model.mustShiftAt[e][d] < 0 && !model.mustWorkAt[e][d]) {
            if (isBetterCell(e, d, null)) improved = true;
          }
          for (let s2 = 0; s2 < S; s2++) {
            if (s2 === A[e][d]) continue;
            if (!model.allowed[e][d][s2]) continue;
            if (!model.allowed[e][d][s as number]) continue; // 当前班次本就非法（锁定等）时不改
            if (isBetterCell(e, d, s2)) improved = true;
          }
        } else {
          if (model.hardRestAt[e][d]) continue;
          for (let s2 = 0; s2 < S; s2++) {
            if (!model.allowed[e][d][s2]) continue;
            if (isBetterCell(e, d, s2)) improved = true;
          }
        }
      }
    }
    return improved;
  };

  /** 邻域1b：同班次连块改班（把员工连续几天的工作段整体改成另一个班次）
   *  用于一次性形成连续夜班段/调整班次结构，避免单格改班中途产生休息不足等硬违反 */
  const moveShiftBlock = (): boolean => {
    let improved = false;
    for (let e = 0; e < E; e++) {
      if ((++checks & 31) === 0 && stopProbe()) return improved;
      let a = 0;
      while (a < D) {
        if (isLocked(e, a)) { a++; continue; }
        const s1 = A[e][a];
        if (s1 === null) { a++; continue; }
        let runEnd = a + 1;
        while (runEnd < D && A[e][runEnd] === s1 && !isLocked(e, runEnd)) runEnd++;
        let changed = false;
        for (let len = 2; len <= 8 && a + len <= runEnd && !changed; len++) {
          for (let s2 = 0; s2 < S && !changed; s2++) {
            if (s2 === s1) continue;
            let ok = true;
            for (let d = a; d < a + len; d++) {
              if (!model.allowed[e][d][s2]) { ok = false; break; }
            }
            if (!ok) continue;
            const changes: Change[] = [];
            for (let d = a; d < a + len; d++) changes.push({ e, d, v: s2 });
            if (attempt(changes)) {
              improved = true;
              changed = true;
              a += len;
            }
          }
        }
        if (!changed) a++;
      }
    }
    return improved;
  };

  /** 邻域2：同一员工把某天的工作平移到另一个休息日（保持班次与出勤天数不变） */
  const moveRelocate = (): boolean => {
    let improved = false;
    for (let e = 0; e < E; e++) {
      if ((++checks & 63) === 0 && stopProbe()) return improved;
      const emp = input.employees[e];
      const anyHard = hasHard(e);
      for (let d1 = 0; d1 < D; d1++) {
        const s = A[e][d1];
        if (s === null || isLocked(e, d1)) continue;
        const avoidHere = model.avoidAt[e][d1][s];
        const prefRestHere = model.preferRestAt[e][d1];
        const wkPref = emp.preferWeekendRest && ctx.weekend[d1];
        const nightFlex = input.night[s] && input.nightMode !== 'spread';
        const total1 = ctx.extraDayTotal[d1];
        const extra1 = ctx.filled[d1][s] - ctx.baseMin[d1][s];
        const restAdj1 = restAdj(e, d1);
        const restStyle = emp.restStyle;
        for (let d2 = 0; d2 < D; d2++) {
          if (d2 === d1 || A[e][d2] !== null || isLocked(e, d2)) continue;
          if (!model.allowed[e][d2][s]) continue;
          const prefShiftThere = model.preferShiftAt[e][d2] === s;
          const wkMoveBetter = wkPref && !ctx.weekend[d2];
          const balanceBetter = total1 > ctx.extraDayTotal[d2] || extra1 > (ctx.filled[d2][s] - ctx.baseMin[d2][s]);
          const restTrigger = restAdj1 || restAdj(e, d2) || (restStyle === 'spread' && !restAdj1);
          if (!(anyHard || avoidHere || prefRestHere || prefShiftThere || wkMoveBetter || nightFlex || balanceBetter || restTrigger)) continue;
          if (attempt([{ e, d: d1, v: null }, { e, d: d2, v: s }])) improved = true;
        }
      }
    }
    return improved;
  };

  /** 邻域3：同日把某人的班次转给当天休息的另一名员工（人数不变） */
  const moveTransfer = (): boolean => {
    let improved = false;
    for (let d = 0; d < D; d++) {
      if ((++checks & 63) === 0 && stopProbe()) return improved;
      for (let s = 0; s < S; s++) {
        const holders: number[] = [];
        const resters: number[] = [];
        for (let e = 0; e < E; e++) {
          if (A[e][d] === s) holders.push(e);
          else if (A[e][d] === null) resters.push(e);
        }
        if (holders.length === 0 || resters.length === 0) continue;
        for (const e1 of holders) {
          if (isLocked(e1, d)) continue;
          const emp1 = input.employees[e1];
          const pref1 = model.preferRestAt[e1][d] || model.avoidAt[e1][d][s]
            || (emp1.preferWeekendRest && ctx.weekend[d]);
          for (const e2 of resters) {
            if (isLocked(e2, d) || !model.allowed[e2][d][s]) continue;
            const emp2 = input.employees[e2];
            const pref2 = model.preferShiftAt[e2][d] === s
              || (emp2.preferredShifts.size > 0 && emp2.preferredShifts.has(s));
            const target2Under = emp2.targetWorkDays != null && ctx.wd[e2] < emp2.targetWorkDays;
            const target1Over = emp1.targetWorkDays != null && ctx.wd[e1] > emp1.targetWorkDays;
            const restTrig = restAdj(e1, d) || restAdj(e2, d)
              || (emp1.restStyle === 'spread' && !restAdj(e1, d));
            const trigger = hasHard(e1) || hasHard(e2) || pref1 || pref2
              || target1Over || target2Under
              || ctx.wd[e1] > ctx.wd[e2]
              || ctx.shiftCnt[e1][s] > ctx.shiftCnt[e2][s]
              || (ctx.weekend[d] && ctx.wkCnt[e1] > ctx.wkCnt[e2])
              || restTrig;
            if (!trigger) continue;
            if (attempt([{ e: e1, d, v: null }, { e: e2, d, v: s }])) {
              improved = true;
              break;
            }
          }
        }
      }
    }
    return improved;
  };

  /** 邻域4：同日两人互换班次 */
  const moveSwapShift = (): boolean => {
    let improved = false;
    for (let d = 0; d < D; d++) {
      if ((++checks & 63) === 0 && stopProbe()) return improved;
      for (let e1 = 0; e1 < E; e1++) {
        const s1 = A[e1][d];
        if (s1 === null || isLocked(e1, d)) continue;
        const emp1 = input.employees[e1];
        for (let e2 = e1 + 1; e2 < E; e2++) {
          const s2 = A[e2][d];
          if (s2 === null || s2 === s1 || isLocked(e2, d)) continue;
          if (!model.allowed[e1][d][s2] || !model.allowed[e2][d][s1]) continue;
          if (!model.allowed[e1][d][s1] || !model.allowed[e2][d][s2]) continue;
          const emp2 = input.employees[e2];
          const prefTrigger =
            model.preferShiftAt[e1][d] === s2 || model.preferShiftAt[e2][d] === s1
            || model.avoidAt[e1][d][s1] || model.avoidAt[e2][d][s2]
            || (emp1.preferredShifts.size > 0 && emp1.preferredShifts.has(s2) && !emp1.preferredShifts.has(s1))
            || (emp2.preferredShifts.size > 0 && emp2.preferredShifts.has(s1) && !emp2.preferredShifts.has(s2));
          const countTrigger =
            ctx.shiftCnt[e1][s1] > ctx.shiftCnt[e1][s2]
            || ctx.shiftCnt[e2][s2] > ctx.shiftCnt[e2][s1];
          if (!(hasHard(e1) || hasHard(e2) || prefTrigger || countTrigger)) continue;
          if (attempt([{ e: e1, d, v: s2 }, { e: e2, d, v: s1 }])) {
            improved = true;
          }
        }
      }
    }
    return improved;
  };

  /** 邻域4b：夜班段置换 —— 把夜班偏多员工的连续夜班段与夜班偏少员工同窗口的工作日互换
   *  每天的人数与班次构成完全不变，但能快速把夜班公平地重排成连续段（解决局部搜索难以跨越的块状调整） */
  const moveNightSegmentSwap = (): boolean => {
    if (input.nightMode === 'spread') return false;
    const nightShifts: number[] = [];
    for (let si = 0; si < S; si++) if (input.night[si]) nightShifts.push(si);
    if (nightShifts.length === 0) return false;
    const isNightVal = (v: number | null): boolean => v !== null && input.night[v];
    const nightCount = (e: number): number => {
      let c = 0;
      for (const si of nightShifts) c += ctx.shiftCnt[e][si];
      return c;
    };
    let improved = false;
    for (let e1 = 0; e1 < E; e1++) {
      if ((++checks & 31) === 0 && stopProbe()) return improved;
      for (let e2 = e1 + 1; e2 < E; e2++) {
        const n1 = nightCount(e1);
        const n2 = nightCount(e2);
        if (Math.abs(n1 - n2) < 2) continue;
        const hi = n1 > n2 ? e1 : e2;
        const lo = n1 > n2 ? e2 : e1;
        for (let a = 0; a < D; a++) {
          if (isLocked(hi, a) || isLocked(lo, a)) continue;
          if (!isNightVal(A[hi][a]) || !isWorked(A[lo][a]) || isNightVal(A[lo][a])) continue;
          // 长度 2~6 的连续窗口
          for (let len = 2; len <= 6 && a + len <= D; len++) {
            let ok = true;
            for (let d = a; d < a + len; d++) {
              if (d === a) continue; // 起始日已检查
              if (isLocked(hi, d) || isLocked(lo, d)) { ok = false; break; }
              if (!isNightVal(A[hi][d]) || !isWorked(A[lo][d]) || isNightVal(A[lo][d])) { ok = false; break; }
            }
            if (!ok) break; // 更长窗口也不可能全部满足
            // 检查互换后班次允许
            let allowedOk = true;
            for (let d = a; d < a + len; d++) {
              const sh = A[hi][d] as number;
              const sl = A[lo][d] as number;
              if (!model.allowed[lo][d][sh] || !model.allowed[hi][d][sl]) { allowedOk = false; break; }
            }
            if (!allowedOk) continue;
            const changes: Change[] = [];
            for (let d = a; d < a + len; d++) {
              changes.push({ e: hi, d, v: A[lo][d] });
              changes.push({ e: lo, d, v: A[hi][d] });
            }
            if (attempt(changes)) improved = true;
          }
        }
      }
    }
    return improved;
  };

  /** 连续窗口交换：允许窗口内夹有休息日，保持每日班次人数和双方出勤天数。
   * 可一次调整多天夜班，避免单格交换难以合并夜班段。
   */
  const moveNightWindowSwap = (): boolean => {
    if (input.nightMode === 'spread') return false;
    let improved = false;
    const night = (v: number | null) => v !== null && !!input.night[v];
    for (let e1 = 0; e1 < E; e1++) {
      for (let e2 = e1 + 1; e2 < E; e2++) {
        for (let a = 0; a < D; a++) {
          if ((++checks & 255) === 0 && stopProbe()) return improved;
          if (night(A[e1][a]) === night(A[e2][a])) continue;
          let workDelta = 0;
          let nightDiff = 0;
          const changes: Change[] = [];
          for (let d = a; d < Math.min(D, a + 7); d++) {
            if (isLocked(e1, d) || isLocked(e2, d)) break;
            const x = A[e1][d], y = A[e2][d];
            if ((y !== null && !model.allowed[e1][d][y]) ||
                (x !== null && !model.allowed[e2][d][x])) break;
            workDelta += Number(x !== null) - Number(y !== null);
            nightDiff += Number(night(x)) - Number(night(y));
            if (x !== y) changes.push({ e: e1, d, v: y }, { e: e2, d, v: x });
            if (d > a && workDelta === 0 && nightDiff !== 0 && attempt(changes)) {
              improved = true;
              break;
            }
          }
        }
      }
    }
    return improved;
  };

  /** 邻域5：跨日互换（e1 上 d1、休 d2；e2 上 d2、休 d1 → 两人交换工作日；每天人数与班次不变） */
  const moveCrossSwap = (): boolean => {
    let improved = false;
    for (let e1 = 0; e1 < E; e1++) {
      if ((++checks & 15) === 0 && stopProbe()) return improved;
      const emp1 = input.employees[e1];
      for (let e2 = e1 + 1; e2 < E; e2++) {
        const emp2 = input.employees[e2];
        for (let d1 = 0; d1 < D; d1++) {
          const s1 = A[e1][d1];
          if (s1 === null || isLocked(e1, d1)) continue;
          if (A[e2][d1] !== null || isLocked(e2, d1) || !model.allowed[e2][d1][s1]) continue;
          for (let d2 = 0; d2 < D; d2++) {
            if ((++checks & 1023) === 0 && stopProbe()) return improved;
            if (d2 === d1) continue;
            const s2 = A[e2][d2];
            if (s2 === null || isLocked(e2, d2)) continue;
            if (A[e1][d2] !== null || isLocked(e1, d2) || !model.allowed[e1][d2][s2]) continue;
            // 偏好 / 周末 / 硬违反触发
            const wkTrigger = ctx.weekend[d1] !== ctx.weekend[d2]
              && (ctx.weekend[d1] ? ctx.wkCnt[e1] > ctx.wkCnt[e2] : ctx.wkCnt[e2] > ctx.wkCnt[e1]);
            const prefTrigger =
              model.preferRestAt[e1][d1] || model.preferRestAt[e2][d2]
              || model.preferShiftAt[e1][d2] === s2 || model.preferShiftAt[e2][d1] === s1
              || model.avoidAt[e1][d1][s1] || model.avoidAt[e2][d2][s2]
              || (emp1.preferWeekendRest && ctx.weekend[d1] && !ctx.weekend[d2])
              || (emp2.preferWeekendRest && ctx.weekend[d2] && !ctx.weekend[d1]);
            const countTrigger = s1 !== s2
              && (ctx.shiftCnt[e1][s1] > ctx.shiftCnt[e1][s2]
                || ctx.shiftCnt[e2][s2] > ctx.shiftCnt[e2][s1]);
            const spreadStyle = emp1.restStyle === 'spread' || emp2.restStyle === 'spread';
            const restTrig = spreadStyle
              ? (restAdj(e1, d1) || restAdj(e1, d2) || restAdj(e2, d1) || restAdj(e2, d2))
              : (restAdj(e1, d1) || restAdj(e2, d2) || restAdj(e1, d2) || restAdj(e2, d1));
            if (!(hasHard(e1) || hasHard(e2) || wkTrigger || prefTrigger || countTrigger || restTrig)) continue;
            if (attempt([
              { e: e1, d: d1, v: null },
              { e: e2, d: d1, v: s1 },
              { e: e2, d: d2, v: null },
              { e: e1, d: d2, v: s2 },
            ])) {
              improved = true;
            }
          }
        }
      }
    }
    return improved;
  };

  /** 执行若干轮完整邻域下降 */
  let lastYieldAt = Date.now();
  const maybePause = async () => {
    if (Date.now() - lastYieldAt > 35) {
      await yielding();
      lastYieldAt = Date.now();
    }
  };
  const descend = async (maxPasses: number, allowYield: boolean): Promise<void> => {
    for (let pass = 0; pass < maxPasses; pass++) {
      if (stopProbe()) break;
      let improved = false;
      if (repairTransitions()) improved = true;
      if (stopProbe()) break;
      if (moveSingleCell()) improved = true;
      if (stopProbe()) break;
      if (allowYield) await maybePause();
      if (moveShiftBlock()) improved = true;
      if (stopProbe()) break;
      if (allowYield) await maybePause();
      if (moveRelocate()) improved = true;
      if (stopProbe()) break;
      if (allowYield) await maybePause();
      if (moveTransfer()) improved = true;
      if (stopProbe()) break;
      if (allowYield) await maybePause();
      if (moveSwapShift()) improved = true;
      if (stopProbe()) break;
      if (allowYield) await maybePause();
      if (moveNightSegmentSwap()) improved = true;
      if (stopProbe()) break;
      if (allowYield) await maybePause();
      if (moveNightWindowSwap()) improved = true;
      if (stopProbe()) break;
      if (allowYield) await maybePause();
      if (moveCrossSwap()) improved = true;
      if (!improved) break;
      if (allowYield) await maybePause();
    }
    if (allowYield) {
      opts.onProgress?.(Math.min(opts.progressTo - 1, opts.progressFrom + (opts.progressTo - opts.progressFrom) * 0.5), '正在优化排班均匀度、公平性与个人需求…');
    }
  };

  // ==== 阶段 1：确定性下降 ====
  await descend(40, true);
  if (protectNights) {
    protectNights = false;
    protectDeadline = Infinity;
    if (!stopProbe()) await descend(20, true);
  }
  if (userCancelled) {
    return { iterations, cancelled: true, ctx };
  }
  opts.onProgress?.(opts.progressFrom + (opts.progressTo - opts.progressFrom) * 0.6, '正在进行深度优化…');
  await tick();

  // ==== 阶段 2：迭代局部搜索（固定种子，确定性） ====
  if (Date.now() < deadline) {
    const bestA: AssignMat = A.map((row) => [...row]);
    let bestVec: Vec = { ...cur };
    // 固定种子 LCG（仅用于扰动，不依赖系统随机）
    let seed = 0x9e3779b1;
    const rand = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const restoreBest = () => {
      for (let e = 0; e < E; e++) {
        for (let d = 0; d < D; d++) A[e][d] = bestA[e][d];
      }
      rebuild();
      clearHardCache();
    };
    const kick = () => {
      const times = 2 + Math.floor(rand() * 3); // 2~4 次随机结构化扰动
      for (let t = 0; t < times; t++) {
        const kind = Math.floor(rand() * 4);
        if (kind === 0) {
          // 随机平移一个工作日（保持出勤天数与班次）
          const e = Math.floor(rand() * E);
          const d1 = Math.floor(rand() * D);
          const s1 = A[e][d1];
          if (s1 === null || isLocked(e, d1)) continue;
          const restDays: number[] = [];
          for (let d2 = 0; d2 < D; d2++) {
            if (d2 !== d1 && A[e][d2] === null && !isLocked(e, d2) && model.allowed[e][d2][s1]) restDays.push(d2);
          }
          if (restDays.length === 0) continue;
          const d2 = restDays[Math.floor(rand() * restDays.length)];
          applyChange(ctx, e, d1, s1, null);
          A[e][d1] = null;
          applyChange(ctx, e, d2, null, s1);
          A[e][d2] = s1;
        } else if (kind === 1) {
          // 随机跨日互换两名员工的工作日（保持每日人数与各自出勤天数）
          const e1 = Math.floor(rand() * E);
          const e2 = Math.floor(rand() * E);
          if (e1 === e2) continue;
          const d1 = Math.floor(rand() * D);
          const d2 = Math.floor(rand() * D);
          if (d1 === d2) continue;
          const s1 = A[e1][d1];
          const s2 = A[e2][d2];
          if (!isWorked(s1) || !isWorked(s2)) continue;
          if (isLocked(e1, d1) || isLocked(e2, d2) || isLocked(e2, d1) || isLocked(e1, d2)) continue;
          if (A[e2][d1] !== null || A[e1][d2] !== null) continue;
          if (!model.allowed[e2][d1][s1 as number] || !model.allowed[e1][d2][s2 as number]) continue;
          applyChange(ctx, e1, d1, s1, null); A[e1][d1] = null;
          applyChange(ctx, e2, d1, null, s1); A[e2][d1] = s1;
          applyChange(ctx, e2, d2, s2, null); A[e2][d2] = null;
          applyChange(ctx, e1, d2, null, s2); A[e1][d2] = s2;
        } else if (kind === 2) {
          // 随机同日调班（把某人的班次转给当天休息的人）
          const d = Math.floor(rand() * D);
          const e1 = Math.floor(rand() * E);
          const s1 = A[e1][d];
          if (!isWorked(s1) || isLocked(e1, d)) continue;
          const resters: number[] = [];
          for (let e2 = 0; e2 < E; e2++) {
            if (e2 !== e1 && A[e2][d] === null && !isLocked(e2, d) && model.allowed[e2][d][s1 as number]) resters.push(e2);
          }
          if (resters.length === 0) continue;
          const e2 = resters[Math.floor(rand() * resters.length)];
          applyChange(ctx, e1, d, s1, null); A[e1][d] = null;
          applyChange(ctx, e2, d, null, s1); A[e2][d] = s1;
        } else {
          // 随机单格改班/改休
          const e = Math.floor(rand() * E);
          const d = Math.floor(rand() * D);
          if (isLocked(e, d)) continue;
          const cur = A[e][d];
          if (cur !== null && (model.mustShiftAt[e][d] >= 0 || model.mustWorkAt[e][d])) continue;
          const vals: (number | null)[] = [];
          if (model.mustShiftAt[e][d] < 0 && !model.mustWorkAt[e][d] && !model.hardRestAt[e][d]) vals.push(null);
          for (let s = 0; s < S; s++) if (model.allowed[e][d][s]) vals.push(s);
          if (vals.length === 0) continue;
          const v = vals[Math.floor(rand() * vals.length)];
          if (v === cur) continue;
          applyChange(ctx, e, d, cur, v);
          A[e][d] = v;
        }
      }
      recomputeVec();
      clearHardCache();
    };

    let ilsIter = 0;
    const maxIls = 400;
    while (ilsIter < maxIls && Date.now() < deadline && !userCancelled) {
      ilsIter++;
      restoreBest();
      kick();
      await descend(10, true);
      if (userCancelled || Date.now() > deadline) break;
      if (betterVec(cur, bestVec)) {
        bestVec = { ...cur };
        for (let e = 0; e < E; e++) for (let d = 0; d < D; d++) bestA[e][d] = A[e][d];
      }
      if ((ilsIter & 7) === 0) {
        opts.onProgress?.(
          opts.progressFrom + (opts.progressTo - opts.progressFrom) * Math.min(0.99, 0.6 + 0.4 * (ilsIter / maxIls)),
          '正在进行深度优化…'
        );
        await tick();
      }
    }
    restoreBest();
    opts.onProgress?.(opts.progressTo - 1, '优化完成');
  }

  return { iterations, cancelled: userCancelled, ctx };
}
