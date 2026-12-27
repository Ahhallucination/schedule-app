// 成本函数：软约束成本 + 硬约束违反计数（构造与局部搜索共用）
// v1.2.0 目标分层（严格字典序）：
//   1. 显式规则硬违反（指定休息/上班/班次/禁班、硬性出勤目标）
//   2. 综合硬违反（人力缺口/固定人数超员/超上限/连续工作/班次连续/休息间隔）
//   3. 软成本（固定人数超员、出勤目标偏差、每日/每班次分布均衡、夜班策略、公平性、员工偏好）
import type { Model } from './model';
import type { SolveInput } from './types';
import { effMax, effMin } from './types';
import { restGapMinutes } from './time';

/** 构造期的“未决定”哨兵 */
export const UND = -2;
export type Cell = number | null;
export type AssignMat = Cell[][];

/** 每日总人数均衡权重（按超出最低需求的“额外人力”计算方差） */
export const DAY_TOTAL_W = 40;
/** 每个班次逐日人数均衡权重 */
export const DAY_SHIFT_W = 25;
/** 连续工作日切换不同班次的软惩罚（鼓励连续同班次，休息日后再倒班） */
export const TRANSITION_W = 14;
/** 夜班人均总量均衡权重（只均衡员工之间的夜班次数，不惩罚夜班总量本身） */
export const NIGHT_BALANCE_W = 600;

export interface CostCtx {
  input: SolveInput;
  model: Model;
  /** 每员工工作天数 */
  wd: number[];
  /** 每员工各班次次数 */
  shiftCnt: number[][];
  /** 每员工周末工作天数 */
  wkCnt: number[];
  /** filled[day][shift] */
  filled: number[][];
  weekend: boolean[];

  /** baseMin[day][shift]：有效最低人数（auto = 0），均衡成本按「超过最低需求的部分」计算 */
  baseMin: number[][];
  /** 逐班次“额外人数”总和 / 平方和（跨天） */
  extraSumShift: number[];
  extraSqShift: number[];
  /** 逐日“额外人数”总和的平方和（跨天，跨班次） */
  extraSqDay: number;
  /** 每日额外人数总和（跨班次） */
  extraDayTotal: number[];
  /** 所有额外人次总和 */
  extraAssignedTotal: number;
  /** 人力硬违反：缺口人次 + range 超上限人次 */
  demandHard: number;
  /** 人力软成本：fixed 超员 */
  demandSoft: number;
  /** 全员夜班总人次 / 各员工夜班次数的平方和（用于夜班总量公平，不偏向少排夜班） */
  nightEmpTotal: number;
  nightEmpSq: number;
  /** 每位员工所有夜班合计，支持多个夜班班种 */
  nightCounts: number[];
  /** 是否有明确的夜班人力需求（非 auto 模式）；仅此时强约束夜班人均总量 */
  nightDemandExplicit: boolean;
}

/** 某天某班次的人数硬违反（缺口 / 超出上限，单位：人次） */
function slotHard(input: SolveInput, d: number, s: number, f: number): number {
  const mode = input.demandMode[s];
  if (mode === 'auto') return 0;
  const req = input.demand[d][s];
  let bad = 0;
  if (f < req) bad += req - f;
  if (mode === 'fixed' && f > req) bad += f - req;
  if (mode === 'range') {
    const max = Math.max(input.maxDemand[d]?.[s] ?? req, req);
    if (f > max) bad += f - max;
  }
  return bad;
}

/** 某天某班次的人数软成本（仅固定人数模式的超员：固定人数语义必须严格，超员重罚） */
function slotSoft(_input: SolveInput, _d: number, _s: number, _f: number): number {
  // 固定人数的超员已计入硬约束，不能为满足出勤目标而静默超员。
  return 0;
}

export function makeCostCtx(input: SolveInput, model: Model): CostCtx {
  const E = input.employees.length;
  const D = input.days;
  const S = input.shifts.length;
  const weekend: boolean[] = [];
  for (let d = 0; d < D; d++) {
    const w = new Date(input.year, input.month, d + 1).getDay();
    weekend.push(w === 0 || w === 6);
  }

  const baseMin: number[][] = Array.from({ length: D }, (_, d) =>
    Array.from({ length: S }, (_, s) => effMin(input, d, s))
  );
  // 初始状态：filled 全 0，额外人数 = -baseMin
  const extraSumShift = Array(S).fill(0);
  const extraSqShift = Array(S).fill(0);
  const extraDayTotal = Array(D).fill(0);
  let extraSqDay = 0;
  let extraAssignedTotal = 0;
  let demandHard = 0;
  let demandSoft = 0;
  for (let d = 0; d < D; d++) {
    let sum = 0;
    for (let s = 0; s < S; s++) {
      const b = baseMin[d][s];
      extraSumShift[s] -= b;
      extraSqShift[s] += b * b;
      sum -= b;
      demandHard += slotHard(input, d, s, 0);
      demandSoft += slotSoft(input, d, s, 0);
    }
    extraDayTotal[d] = sum;
    extraSqDay += sum * sum;
    extraAssignedTotal += sum;
  }

  return {
    input, model, weekend,
    wd: Array(E).fill(0),
    shiftCnt: Array.from({ length: E }, () => Array(S).fill(0)),
    wkCnt: Array(E).fill(0),
    filled: Array.from({ length: D }, () => Array(S).fill(0)),
    baseMin,
    extraSumShift, extraSqShift, extraDayTotal, extraSqDay, extraAssignedTotal,
    demandHard, demandSoft,
    nightEmpTotal: 0, nightEmpSq: 0, nightCounts: Array(E).fill(0),
    nightDemandExplicit: input.shifts.some((_, s) => input.night[s] && input.demandMode[s] !== 'auto'),
  };
}

export function isWorked(v: Cell): boolean {
  return v !== null && v !== UND;
}

/** 向某天某班次增减一个人，同时维护 filled、需求成本与分布均衡计数器 */
function adjustSlot(ctx: CostCtx, d: number, s: number, delta: 1 | -1) {
  const { input } = ctx;
  const before = ctx.filled[d][s];
  const after = before + delta;
  const hardBefore = slotHard(input, d, s, before);
  const hardAfter = slotHard(input, d, s, after);
  const softBefore = slotSoft(input, d, s, before);
  const softAfter = slotSoft(input, d, s, after);
  ctx.demandHard += hardAfter - hardBefore;
  ctx.demandSoft += softAfter - softBefore;
  ctx.filled[d][s] = after;

  const base = ctx.baseMin[d][s];
  const xBefore = before - base;
  const xAfter = after - base;
  ctx.extraSumShift[s] += delta;
  ctx.extraSqShift[s] += xAfter * xAfter - xBefore * xBefore;

  const dayBefore = ctx.extraDayTotal[d];
  const dayAfter = dayBefore + delta;
  ctx.extraSqDay += dayAfter * dayAfter - dayBefore * dayBefore;
  ctx.extraDayTotal[d] = dayAfter;
  ctx.extraAssignedTotal += delta;
}

/** 应用一次单元格变化，维护增量计数器 */
export function applyChange(ctx: CostCtx, e: number, d: number, prev: Cell, next: Cell) {
  if (prev === next) return;
  if (isWorked(prev)) {
    const s = prev as number;
    adjustSlot(ctx, d, s, -1);
    ctx.wd[e]--;
    if (ctx.input.night[s]) {
      const oldC = ctx.nightCounts[e];
      const newC = --ctx.nightCounts[e];
      ctx.nightEmpTotal--;
      ctx.nightEmpSq += newC * newC - oldC * oldC;
    }
    ctx.shiftCnt[e][s]--;
    if (ctx.weekend[d]) ctx.wkCnt[e]--;
  }
  if (isWorked(next)) {
    const s = next as number;
    adjustSlot(ctx, d, s, 1);
    ctx.wd[e]++;
    if (ctx.input.night[s]) {
      const oldC = ctx.nightCounts[e];
      const newC = ++ctx.nightCounts[e];
      ctx.nightEmpTotal++;
      ctx.nightEmpSq += newC * newC - oldC * oldC;
    }
    ctx.shiftCnt[e][s]++;
    if (ctx.weekend[d]) ctx.wkCnt[e]++;
  }
}

/**
 * 每日 / 每班次人力分布均衡成本：对「超出最低需求的额外人力」跨天求方差。
 * - auto 模式：baseMin = 0，所有人次都参与均衡 → 每天总人数、各班组人数都尽量均匀
 * - min / range 模式：最低需求之外多排的人次均匀铺开到各天，避免某天 7~8 人、次日 3~4 人
 * - fixed 模式：需求本身固定，方差为常量；超员同样会被摊匀（同时有超员软惩罚）
 */
export function dayBalanceCost(ctx: CostCtx): number {
  const D = ctx.input.days;
  if (D <= 1) return 0;
  let spreadDay = ctx.extraSqDay - (ctx.extraAssignedTotal * ctx.extraAssignedTotal) / D;
  if (spreadDay < 0) spreadDay = 0;
  let cost = DAY_TOTAL_W * spreadDay;
  const S = ctx.input.shifts.length;
  for (let s = 0; s < S; s++) {
    const sum = ctx.extraSumShift[s];
    let spread = ctx.extraSqShift[s] - (sum * sum) / D;
    if (spread < 0) spread = 0;
    cost += DAY_SHIFT_W * spread;
  }
  // 夜班总量公平：员工之间夜班次数方差（与夜班总量无关，不会导致少排夜班）
  if (ctx.input.nightMode !== 'spread' && ctx.nightDemandExplicit && ctx.nightEmpTotal > 0) {
    const E = ctx.input.employees.length;
    if (E > 1) {
      const nv = ctx.nightEmpSq - (ctx.nightEmpTotal * ctx.nightEmpTotal) / E;
      if (nv > 0) cost += NIGHT_BALANCE_W * nv;
    }
  }
  return cost;
}

/** 固定夜班需求下的个人夜班次数差异，优先减少可避免的集中。 */
export function nightImbalance(ctx: CostCtx): number {
  const n = ctx.input.employees.length;
  if (!ctx.nightDemandExplicit || n < 2) return 0;
  return Math.max(0, ctx.nightEmpSq - ctx.nightEmpTotal * ctx.nightEmpTotal / n);
}

/** 软性出勤目标偏差，优先于一般均衡与偏好。 */
export function targetDeviation(ctx: CostCtx, e: number): number {
  const emp = ctx.input.employees[e];
  if (emp.targetHard || emp.targetWorkDays == null) return 0;
  return Math.max(0, Math.abs(ctx.wd[e] - emp.targetWorkDays) - emp.targetTolerance);
}

/** 员工出勤目标偏差（软性目标；硬性目标的越界计入 empHardParts.explicit） */
export function empTargetDev(ctx: CostCtx, e: number): number {
  const emp = ctx.input.employees[e];
  if (emp.targetWorkDays == null || emp.targetHard) return 0;
  return 8 * Math.abs(ctx.wd[e] - emp.targetWorkDays);
}

/** 休息日分布模式成本：连休优先 vs 分散休息（如 上三休一 / 上四休一） */
export function restPatternCost(ctx: CostCtx, A: AssignMat, e: number): number {
  const input = ctx.input;
  const D = input.days;
  const style = input.employees[e].restStyle;
  const row = A[e];
  let cost = 0;

  if (style === 'spread') {
    // 分散休息：惩罚连续休息，并让工作段大致保持在 3~4 天
    let d = 0;
    while (d < D) {
      if (!isWorked(row[d])) {
        let len = 0;
        while (d < D && !isWorked(row[d])) { len++; d++; }
        if (len > 1) cost += 16 * (len - 1);
      } else {
        const start = d;
        let len = 0;
        while (d < D && isWorked(row[d])) { len++; d++; }
        let p = 0;
        if (len < 3) p += (3 - len) * 4;
        else if (len > 4) p += (len - 4) * 4;
        if (start === 0 || start + len === D) p *= 0.5;
        cost += p;
      }
    }
  } else {
    // 连休优先：优先形成 2 天左右的连续休息，惩罚孤立单休与过长连休
    let d = 0;
    while (d < D) {
      if (isWorked(row[d])) { d++; continue; }
      const start = d;
      while (d < D && !isWorked(row[d])) d++;
      const len = d - start;
      if (len === 1) {
        cost += 42;
      } else if (len >= 3) {
        cost += 10 * (len - 2);
      }
    }
  }
  return cost;
}

/** 倒班衔接成本：相邻工作日换班次（没有休息日间隔）时扣分 */
export function transitionCost(ctx: CostCtx, A: AssignMat, e: number): number {
  const D = ctx.input.days;
  let cost = 0;
  for (let d = 1; d < D; d++) {
    const a = A[e][d - 1];
    const b = A[e][d];
    if (isWorked(a) && isWorked(b) && a !== b) cost += TRANSITION_W;
  }
  return cost;
}

/** 员工软约束成本（越小越好；不含出勤目标与硬约束） */
export function empCost(ctx: CostCtx, A: AssignMat, e: number): number {
  const { input, model } = ctx;
  const D = input.days;
  const emp = input.employees[e];
  const w = input.weights;
  let cost = 0;

  // 出勤目标偏差（软性目标，权重高于普通均衡/偏好项）
  if (emp.targetWorkDays != null && !emp.targetHard) {
    cost += 120 * Math.abs(ctx.wd[e] - emp.targetWorkDays);
  }

  // 班次分配公平（含夜班公平）：Σ cnt²
  const wFS = w.fairnessShift / 3;
  for (let s = 0; s < input.shifts.length; s++) {
    const c = ctx.shiftCnt[e][s];
    if (c > 0) cost += wFS * input.shifts[s].fairnessWeight * c * c * 0.5;
  }
  // 出勤均衡
  cost += (w.fairnessWork / 3) * 0.5 * ctx.wd[e] * ctx.wd[e];
  // 周末公平
  cost += (w.fairnessWeekend / 3) * ctx.wkCnt[e] * ctx.wkCnt[e];

  // 员工偏好
  const wP = w.preference / 3;
  if (wP > 0) {
    for (let d = 0; d < D; d++) {
      const v = A[e][d];
      if (model.preferRestAt[e][d] && isWorked(v)) cost += 60 * wP;
      if (isWorked(v)) {
        const s = v as number;
        if (model.avoidAt[e][d][s]) cost += 72 * wP;
        if (model.preferShiftAt[e][d] >= 0 && s !== model.preferShiftAt[e][d]) cost += 40 * wP;
        if (emp.preferredShifts.size > 0 && !emp.preferredShifts.has(s)) cost += 10 * wP;
        if (emp.preferWeekendRest && ctx.weekend[d]) cost += 30 * wP;
      } else if (model.preferShiftAt[e][d] >= 0 && v === null) {
        cost += 20 * wP;
      }
    }
  }

  // 休息日分布（连休 / 分散）与倒班衔接
  cost += restPatternCost(ctx, A, e);
  cost += transitionCost(ctx, A, e);

  // 夜班排布策略（软目标）
  cost += nightGroupCost(ctx, A, e);

  // 尽量避免连续工作（软）
  const comfort = input.comfortConsec;
  if (comfort > 0 && w.avoidConsecutive > 0) {
    const wC = w.avoidConsecutive / 3;
    let run = 0;
    for (let d = 0; d < D; d++) {
      if (isWorked(A[e][d])) run++;
      else {
        if (run > comfort) cost += wC * 2 * (run - comfort);
        run = 0;
      }
    }
    if (run > comfort) cost += wC * 2 * (run - comfort);
  }

  return cost;
}

/**
 * 夜班排布策略软成本：
 * - spread（均衡分散）：不加成本，由班次公平项驱动
 * - consecutive（尽量连续，默认）：尽量把同一员工的夜班连成一段，减少孤立夜班与被拆成多段
 * - targeted（指定连续天数）：在连续基础上，惩罚连续段长度偏离目标天数
 * 仅当员工夜班总数 >= 2 时才计成本（只上 1 次夜班属正常安排）。
 */
export function nightGroupCost(ctx: CostCtx, A: AssignMat, e: number): number {
  const { input } = ctx;
  if (input.nightMode === 'spread') return 0;
  const S = input.shifts.length;
  let hasNight = false;
  for (let s = 0; s < S; s++) if (input.night[s]) { hasNight = true; break; }
  if (!hasNight) return 0;

  const D = input.days;
  let total = 0;
  for (let s = 0; s < S; s++) if (input.night[s]) total += ctx.shiftCnt[e][s];
  const wN = Math.max(0.5, input.weights.fairnessShift) / 3;
  if (total < 2) return 0;

  const runs: number[] = [];
  let run = 0;
  for (let d = 0; d < D; d++) {
    const v = A[e][d];
    if (isWorked(v) && input.night[v as number]) run++;
    else if (run > 0) { runs.push(run); run = 0; }
  }
  if (run > 0) runs.push(run);

  let cost = 0;
  if (input.nightMode === 'targeted') {
    for (const len of runs) {
      if (len === 1) cost += 16 * wN; // 孤立夜班
      else {
        const dev = Math.abs(len - input.nightTarget);
        if (dev > 0) cost += 5 * wN * dev;
      }
    }
    if (runs.length > 1) cost += (runs.length - 1) * 12 * wN;
  } else {
    // 尽量连续：孤立夜班重罚 + 每多一个夜班段（被休息/其他班次拆开）重罚
    for (const len of runs) if (len === 1) cost += 24 * wN;
    if (runs.length > 1) cost += (runs.length - 1) * 55 * wN;
  }
  return cost;
}

export interface HardParts {
  /** 显式规则硬违反：指定休息/上班/班次/禁班 + 硬性出勤目标越界 */
  explicit: number;
  /** 派生硬违反：连续工作上限 / 同班次连续上限 / 班次间最短休息 */
  derived: number;
}

/** 员工硬约束违反拆分（0,0 = 完全满足） */
export function empHardParts(ctx: CostCtx, A: AssignMat, e: number): HardParts {
  const { input, model } = ctx;
  const D = input.days;
  let explicit = 0;
  let derived = 0;

  // 日期级显式硬规则
  for (let d = 0; d < D; d++) {
    const v = A[e][d];
    if (v === UND) continue;
    if (model.hardRestAt[e][d] && isWorked(v)) explicit++;
    if (model.mustWorkAt[e][d] && !isWorked(v)) explicit++;
    const ms = model.mustShiftAt[e][d];
    if (ms >= 0 && v !== ms) explicit++;
    if (isWorked(v) && model.forbidAt[e][d][v as number]) explicit++;
  }

  // 硬性出勤目标范围
  const emp = input.employees[e];
  if (emp.targetHard && emp.targetWorkDays != null) {
    const lo = Math.max(0, emp.targetWorkDays - emp.targetTolerance);
    const hi = emp.targetWorkDays + emp.targetTolerance;
    if (ctx.wd[e] < lo) explicit += lo - ctx.wd[e];
    else if (ctx.wd[e] > hi) explicit += ctx.wd[e] - hi;
  }

  // 连续工作上限 / 同班次连续上限
  let run = 0;
  let sRun = 0;
  let sRunShift = -1;
  const checkRun = (len: number, shift: number) => {
    const eff = input.shifts[shift]?.effMaxConsec ?? Infinity;
    if (Number.isFinite(eff) && len > eff) derived += len - eff;
  };
  for (let d = 0; d < D; d++) {
    const v = A[e][d];
    if (isWorked(v)) {
      run++;
      const s = v as number;
      if (s === sRunShift) sRun++;
      else {
        if (sRunShift >= 0) checkRun(sRun, sRunShift);
        sRunShift = s;
        sRun = 1;
      }
    } else if (v === UND) {
      // 未决定：不打断当前统计，不计违反
      continue;
    } else {
      if (sRunShift >= 0) checkRun(sRun, sRunShift);
      sRunShift = -1;
      sRun = 0;
      if (run > input.maxConsec) derived += run - input.maxConsec;
      run = 0;
    }
  }
  if (sRunShift >= 0) checkRun(sRun, sRunShift);
  if (run > input.maxConsec) derived += run - input.maxConsec;

  // 班次间休息时间（按实际时间计算，跨天也考虑）
  const minRest = input.minRestHours * 60;
  if (minRest > 0) {
    let prevD = -1;
    for (let d = 0; d < D; d++) {
      if (!isWorked(A[e][d])) continue;
      if (prevD >= 0) {
        const gap = restGapMinutes(input.shifts[A[e][prevD] as number], prevD, input.shifts[A[e][d] as number], d);
        if (gap < minRest) derived++;
      }
      prevD = d;
    }
  }

  // 夜班后次日必须休息或继续同一夜班（禁止夜班 → 白班/其他班次直接连上）
  for (let d = 0; d + 1 < D; d++) {
    const a = A[e][d];
    const b = A[e][d + 1];
    if (isWorked(a) && isWorked(b)) {
      const sa = a as number;
      if (input.night[sa] && b !== sa) derived++;
    }
  }

  return { explicit, derived };
}

/** 兼容旧接口：返回员工硬违反总量（显式 + 派生） */
export function empHardViol(ctx: CostCtx, A: AssignMat, e: number): number {
  const p = empHardParts(ctx, A, e);
  return p.explicit + p.derived;
}

/** 某天某班次的人力需求成本（兼容旧接口：仅统计需求侧成本） */
export function demandSlotCost(ctx: CostCtx, d: number, s: number): number {
  const f = ctx.filled[d][s];
  return 1000 * slotHard(ctx.input, d, s, f) + slotSoft(ctx.input, d, s, f);
}

export function totalDemandCost(ctx: CostCtx): number {
  return 1000 * ctx.demandHard + ctx.demandSoft;
}

/** 综合成本（调试 / 整体比较用） */
export function totalCost(ctx: CostCtx, A: AssignMat): number {
  let c = totalDemandCost(ctx) + dayBalanceCost(ctx);
  for (let e = 0; e < ctx.input.employees.length; e++) {
    c += empCost(ctx, A, e) + 1000 * empHardViol(ctx, A, e);
  }
  return c;
}

/** 与局部搜索一致的字典序目标，用于比较不同构造起点。 */
export interface ScheduleObjective { ex: number; hard: number; dsoft: number; target: number; night: number; soft: number }
export function scheduleObjective(ctx: CostCtx, A: AssignMat): ScheduleObjective {
  let ex = 0, derived = 0, target = 0, soft = dayBalanceCost(ctx);
  for (let e = 0; e < ctx.input.employees.length; e++) {
    const hp = empHardParts(ctx, A, e);
    ex += hp.explicit;
    derived += hp.derived;
    soft += empCost(ctx, A, e);
    target += targetDeviation(ctx, e);
  }
  return { ex, hard: 3 * ctx.demandHard + derived, dsoft: ctx.demandSoft, target, night: nightImbalance(ctx), soft };
}
export function betterObjective(a: ScheduleObjective, b: ScheduleObjective): boolean {
  if (a.ex !== b.ex) return a.ex < b.ex;
  if (a.hard !== b.hard) return a.hard < b.hard;
  if (a.dsoft !== b.dsoft) return a.dsoft < b.dsoft;
  if (a.target !== b.target) return a.target < b.target;
  if (Math.abs(a.night - b.night) > 1e-7) return a.night < b.night;
  return a.soft < b.soft - 1e-7;
}
