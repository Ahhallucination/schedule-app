// 排班引擎类型定义（纯算法层，不依赖 UI / DOM）

/** 人力需求模式（与领域层 types.ts 的 DemandMode 对应） */
export type EDemandMode = 'fixed' | 'min' | 'range' | 'auto';
/** 夜班排布策略 */
export type ENightMode = 'spread' | 'consecutive' | 'targeted';

export interface EngEmployee {
  idx: number;
  id: string;
  name: string;
  targetWorkDays: number | null;
  targetTolerance: number;
  targetHard: boolean;
  /** 喜欢的班次（shift idx） */
  preferredShifts: Set<number>;
  /** 尽量不上的班次（shift idx） */
  avoidShifts: Set<number>;
  /** 尽量周末休息 */
  preferWeekendRest: boolean;
  /** 休假方式偏好：consecutive=连休优先（默认），spread=分散休息 */
  restStyle: 'consecutive' | 'spread';
}

export interface EngShift {
  idx: number;
  id: string;
  name: string;
  shortLabel: string;
  startMin: number;
  endMin: number;
  crossDay: boolean;
  /** 有效连续上限：Infinity=不限；1=不允许连续两天 */
  effMaxConsec: number;
  /** 公平权重 0.5 / 1 / 1.5 */
  fairnessWeight: number;
}

export type ERuleType =
  | 'mustRest' | 'mustWork' | 'mustShift' | 'forbidShift'
  | 'preferRest' | 'preferShift' | 'avoidShift';

export interface EngRule {
  type: ERuleType;
  /** 员工 idx */
  emp: number;
  /** 起始日 idx（含） */
  d0: number;
  /** 结束日 idx（含） */
  d1: number;
  /** 班次 idx，-1 = 无 */
  shift: number;
}

export interface Weights {
  fairnessShift: number;
  fairnessWork: number;
  fairnessWeekend: number;
  preference: number;
  avoidConsecutive: number;
}

export interface SolveInput {
  year: number;
  /** 0-11 */
  month: number;
  days: number;
  employees: EngEmployee[];
  shifts: EngShift[];
  /** demand[day][shift]：fixed=固定人数；min/range=最少人数；auto 模式忽略 */
  demand: number[][];
  /** 每个班次的人力需求模式 */
  demandMode: EDemandMode[];
  /** maxDemand[day][shift]：range 模式的最多人数 */
  maxDemand: number[][];
  /** 夜班标记：参与夜班排布策略的班次 */
  night: boolean[];
  /** 夜班排布策略 */
  nightMode: ENightMode;
  /** targeted 模式下每段连续夜班目标天数 */
  nightTarget: number;
  rules: EngRule[];
  /** lockedMask[emp][day]：锁定后不可被算法改变 */
  lockedMask: boolean[][];
  /** initial[emp][day]：锁定值 / 热启动来源；可为 null */
  initial: (number | null)[][] | null;
  weights: Weights;
  maxConsec: number;
  comfortConsec: number;
  minRestHours: number;
}

export interface Violation {
  emp: number; // -1 = 无特定员工
  day: number; // -1 = 无特定日期
  shift: number; // -1 = 无特定班次
  kind: string;
  message: string;
  hard: boolean;
}

export interface Conflict {
  message: string;
  suggestions: string[];
}

export interface Score {
  total: number;
  hardRate: number;
  demandRate: number;
  prefRate: number;
  fairness: number;
  workFairness: number;
  weekendFairness: number;
  /** 每个班次的公平度 */
  shiftFairness: number[];
  /** 每日/每班次人力分布均衡度（v1.2.0） */
  dailyFairness: number;
}

export interface EmpStat {
  wd: number;
  rest: number;
  shiftCnt: number[];
  weekend: number;
  maxRun: number;
  runs: number;
  targetDev: number;
  /** 夜班统计（仅统计标记为夜班的班次） */
  nights: number;
  /** 连续夜班段数量 */
  nightRuns: number;
  /** 最长连续夜班天数 */
  maxNightRun: number;
  /** 孤立（单日）夜班次数 */
  isolatedNights: number;
  /** 连续排布目标达成情况：null = 不适用（均衡分散模式或无夜班） */
  nightTargetMet: boolean | null;
}

export interface EvalResult {
  violations: Violation[];
  score: Score;
  /** filled[day][shift] */
  filled: number[][];
  demandTotal: number;
  shortageCount: number;
  extraCount: number;
  perEmp: EmpStat[];
  prefSatisfied: number;
  prefTotal: number;
  maxRun: { emp: number; len: number } | null;
}

export function dayLabel(input: SolveInput, d: number): string {
  return `${input.month + 1}月${d + 1}日`;
}

export function empName(input: SolveInput, e: number): string {
  return input.employees[e]?.name ?? '?';
}

export function shiftName(input: SolveInput, s: number): string {
  return input.shifts[s]?.name ?? '?';
}

/** 某天某班次的有效最少人数（auto 模式 = 0） */
export function effMin(input: SolveInput, d: number, s: number): number {
  return input.demandMode[s] === 'auto' ? 0 : input.demand[d][s];
}

/** 某天某班次的有效最多人数（fixed = 需求值；min/auto = Infinity；range = maxDemand） */
export function effMax(input: SolveInput, d: number, s: number): number {
  switch (input.demandMode[s]) {
    case 'fixed': return input.demand[d][s];
    case 'range': return Math.max(input.maxDemand[d]?.[s] ?? input.demand[d][s], input.demand[d][s]);
    default: return Infinity;
  }
}
