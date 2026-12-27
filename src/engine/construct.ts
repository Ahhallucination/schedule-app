// 确定性贪心构造：锁定/指定班次预置 → 按稀缺度排序填充 → 目标出勤修复
// v1.2.0：引入「目标分层 + 每日/每班次分布均衡」，构造阶段即按统一目标函数权衡
import type { Model } from './model';
import type { SolveInput } from './types';
import { effMax, effMin } from './types';
import {
  applyChange, dayBalanceCost, empCost, empHardParts, makeCostCtx, targetDeviation, UND,
  type AssignMat, type Cell, type CostCtx,
} from './cost';

export interface ConstructResult {
  A: AssignMat;
  ctx: CostCtx;
}

/** 单次赋值带来的目标增量（按字典序比较：显式硬规则 > 综合硬违反 > 固定超员 > 出勤目标 > 其余软成本） */
interface Delta {
  ex: number;
  hard: number;
  dsoft: number;
  target: number;
  soft: number;
}

function betterDelta(a: Delta, b: Delta): boolean {
  if (a.ex !== b.ex) return a.ex < b.ex;
  if (a.hard !== b.hard) return a.hard < b.hard;
  if (a.dsoft !== b.dsoft) return a.dsoft < b.dsoft;
  if (a.target !== b.target) return a.target < b.target;
  return a.soft < b.soft - 1e-9;
}

/** 单元格临时赋值并计算目标增量（随后还原） */
function evalSet(ctx: CostCtx, A: AssignMat, e: number, d: number, s: number | null): Delta {
  const input = ctx.input;
  const prev = A[e][d];
  const hp0 = empHardParts(ctx, A, e);
  const soft0 = empCost(ctx, A, e) + dayBalanceCost(ctx);
  const dh0 = ctx.demandHard;
  const ds0 = ctx.demandSoft;
  const target0 = targetDeviation(ctx, e);

  A[e][d] = s;
  applyChange(ctx, e, d, prev, s);

  const hp1 = empHardParts(ctx, A, e);
  const soft1 = empCost(ctx, A, e) + dayBalanceCost(ctx);
  const delta: Delta = {
    ex: hp1.explicit - hp0.explicit,
    hard: 3 * (ctx.demandHard - dh0) + (hp1.derived - hp0.derived),
    dsoft: ctx.demandSoft - ds0,
    target: targetDeviation(ctx, e) - target0,
    soft: soft1 - soft0,
  };

  // 同班次连续的轻微倾向（帮助减少班次间休息冲突，权重远小于均衡与偏好项）
  if (s !== null) {
    let bonus = input.shifts[s].crossDay ? 1 : 0.5;
    if (input.night[s] && input.nightMode !== 'spread') bonus = 2;
    if (d > 0 && A[e][d - 1] === s) delta.soft -= bonus;
    if (d + 1 < A[e].length && A[e][d + 1] === s) delta.soft -= bonus * 0.5;
  }

  A[e][d] = prev;
  applyChange(ctx, e, d, s, prev);
  return delta;
}

export type ConstructOrder = 'scarcity' | 'lateFirst';

export function constructSchedule(input: SolveInput, model: Model, order: ConstructOrder = 'scarcity'): ConstructResult {
  const E = input.employees.length;
  const D = input.days;
  const S = input.shifts.length;
  const A: AssignMat = Array.from({ length: E }, () => Array(D).fill(UND) as Cell[]);
  const ctx = makeCostCtx(input, model);

  const assign = (e: number, d: number, v: number | null) => {
    const prev = A[e][d];
    A[e][d] = v;
    applyChange(ctx, e, d, prev, v);
  };

  // 1. 锁定单元格（用户明确固定，优先级最高）
  if (input.initial) {
    for (const emp of input.employees) {
      for (let d = 0; d < D; d++) {
        if (input.lockedMask[emp.idx]?.[d]) {
          assign(emp.idx, d, input.initial[emp.idx][d]);
        }
      }
    }
  }

  // 2. 硬性休息日
  for (const emp of input.employees) {
    for (let d = 0; d < D; d++) {
      if (model.hardRestAt[emp.idx][d] && A[emp.idx][d] === UND) assign(emp.idx, d, null);
    }
  }

  // 3. 指定班次日
  for (const emp of input.employees) {
    for (let d = 0; d < D; d++) {
      const ms = model.mustShiftAt[emp.idx][d];
      if (ms >= 0 && A[emp.idx][d] === UND) assign(emp.idx, d, ms);
    }
  }

  // 3b. 夜班连续策略：在正式填槽前，先把有固定/最低需求的夜班按“公平连续段”预排。
  //     例如每天 1 人夜班、10 名员工、30 天 → 每人一段连续 3 天夜班；
  //     每天 1 人夜班、6 名员工、30 天 → 每人一段连续 5 天夜班。
  if (input.nightMode !== 'spread') {
    const nightShifts: number[] = [];
    for (let s = 0; s < S; s++) if (input.night[s]) nightShifts.push(s);
    for (const s of nightShifts) {
      // 仅在需求均匀且大于 0 时预排（非均匀需求仍交给通用优化器处理）
      let req = -1;
      let uniform = true;
      for (let d = 0; d < D; d++) {
        const need = effMin(input, d, s) - ctx.filled[d][s];
        if (d === 0) req = need;
        else if (need !== req) { uniform = false; break; }
      }
      if (!uniform || req <= 0) continue;
      if (req > E) continue;
      const totalNeeded = req * D;

      // 员工已承担的夜班次数（用于公平分配夜班段）
      const nightCount = (e: number): number => {
        let c = 0;
        for (let si = 0; si < S; si++) if (input.night[si]) c += ctx.shiftCnt[e][si];
        return c;
      };
      const canPlaceBlock = (e: number, a: number, b: number, shift: number, strictAvoid: boolean): boolean => {
        if (input.lockedMask[e]) {
          for (let d = a; d <= b; d++) if (input.lockedMask[e][d]) return false;
        }
        for (let d = a; d <= b; d++) {
          if (A[e][d] !== UND) return false;
          if (!model.allowed[e][d][shift]) return false;
          if (strictAvoid && model.avoidAt[e][d][shift]) return false;
        }
        return true;
      };

      if (totalNeeded < E) {
        // 夜班总量不足每人 1 次：逐日选择夜班次数最少且可用的员工
        for (let d = 0; d < D; d++) {
          let filled = ctx.filled[d][s];
          while (filled < effMin(input, d, s)) {
            const cands = input.employees
              .map((emp) => emp.idx)
              .filter((e) => canPlaceBlock(e, d, d, s, true))
              .sort((x, y) => nightCount(x) - nightCount(y) || x - y);
            if (cands.length === 0) break;
            assign(cands[0], d, s);
            filled++;
          }
        }
        continue;
      }

      // 把 E 名员工均分成 req 条“夜班通道”，每条通道把整月均匀切成若干连续段，
      // 总段数恰好 = E，每个员工承担一段，夜班总量与连续长度都尽量公平。
      const blocks: { a: number; b: number }[] = [];
      const base = Math.floor(E / req);
      const rem = E % req;
      for (let lane = 0; lane < req; lane++) {
        const m = base + (lane < rem ? 1 : 0);
        if (m <= 0) continue;
        for (let i = 0; i < m; i++) {
          const a = Math.floor((i * D) / m);
          const b = Math.floor(((i + 1) * D) / m) - 1;
          if (a <= b) blocks.push({ a, b });
        }
      }
      blocks.sort((x, y) => x.a - y.a || x.b - y.b);
      for (const blk of blocks) {
        let chosen = -1;
        for (const strictAvoid of [true, false]) {
          const cands = input.employees
            .map((emp) => emp.idx)
            .filter((e) => canPlaceBlock(e, blk.a, blk.b, s, strictAvoid))
            .sort((x, y) => nightCount(x) - nightCount(y) || x - y);
          if (cands.length > 0) { chosen = cands[0]; break; }
        }
        if (chosen < 0) continue; // 该段暂无人可排，留给后续通用填充/优化处理
        for (let d = blk.a; d <= blk.b; d++) assign(chosen, d, s);
      }
    }
  }

  // 3c. 夜班「最多人数」范围 + 其余班次固定人数：把少量必须的额外夜班预先公平分散
  //     例如 早3/晚4 固定、夜班 0~1、员工目标 22 天 → 多出的 10 人次夜班分散到 10 天、由 10 人各承担 1 次
  if (input.nightMode !== 'spread') {
    for (let s = 0; s < S; s++) {
      if (!input.night[s] || input.demandMode[s] !== 'range') continue;
      let reqConst = effMin(input, 0, s);
      let maxConst = effMax(input, 0, s);
      let okUniform = Number.isFinite(maxConst) && maxConst > 0;
      for (let d = 0; d < D && okUniform; d++) {
        if (effMin(input, d, s) !== reqConst || effMax(input, d, s) !== maxConst) okUniform = false;
      }
      if (!okUniform || reqConst !== 0) continue;
      // 其余班次必须全部是固定人数模式，才能确定额外夜班需求量
      let othersAllFixed = true;
      let fixedOtherTotal = 0;
      for (let si = 0; si < S; si++) {
        if (si === s) continue;
        if (input.demandMode[si] !== 'fixed') { othersAllFixed = false; break; }
        for (let d = 0; d < D; d++) fixedOtherTotal += input.demand[d][si];
      }
      if (!othersAllFixed) continue;
      let targetTotal = 0;
      for (const emp of input.employees) {
        if (emp.targetWorkDays != null) targetTotal += emp.targetWorkDays;
      }
      const extraNeeded = Math.min(targetTotal - fixedOtherTotal, D * maxConst);
      if (extraNeeded <= 0) continue;

      // 以尽量均匀的间隔选择日期，并优先选夜班次数最少的员工（每天最多 maxConst 人）
      const nightCount = (e: number): number => {
        let c = 0;
        for (let si = 0; si < S; si++) if (input.night[si]) c += ctx.shiftCnt[e][si];
        return c;
      };
      const dayLoad = ctx.filled.map((row) => row[s]);
      for (let i = 0; i < extraNeeded; i++) {
        const wantDay = Math.min(D - 1, Math.floor((i * D) / extraNeeded));
        // 从期望日期向两侧找当天还有容量的日期
        let day = -1;
        for (let off = 0; off < D && day < 0; off++) {
          for (const cand of [wantDay + off, wantDay - off]) {
            if (cand >= 0 && cand < D && dayLoad[cand] < maxConst) { day = cand; break; }
          }
        }
        if (day < 0) break;
        const cands = input.employees
          .map((emp) => emp.idx)
          .filter((e) => A[e][day] === UND && !input.lockedMask[e]?.[day] && model.allowed[e][day][s] && !model.avoidAt[e][day][s])
          .sort((x, y) => nightCount(x) - nightCount(y) || x - y);
        if (cands.length === 0) continue;
        assign(cands[0], day, s);
        dayLoad[day]++;
      }
    }
  }

  // 4. 主填充：按稀缺度排序，逐格挑选目标增量最优的候选
  const slots: { d: number; s: number; need: number }[] = [];
  for (let d = 0; d < D; d++) {
    for (let s = 0; s < S; s++) {
      const need = effMin(input, d, s) - ctx.filled[d][s];
      if (need > 0) slots.push({ d, s, need });
    }
  }
  if (order === 'lateFirst') {
    // 晚结束的班次（如夜班）先填：利于形成夜班连班块，避免夜班→白班的休息冲突
    const lateness = input.shifts.map((s) => (s.crossDay ? s.endMin + 1440 : s.endMin));
    slots.sort((a, b) => a.d - b.d || lateness[b.s] - lateness[a.s] || a.s - b.s);
  } else {
    slots.sort((a, b) => {
      const sa = model.pools[a.d][a.s] - a.need;
      const sb = model.pools[b.d][b.s] - b.need;
      return a.d - b.d || sa - sb || a.s - b.s;
    });
  }

  for (const slot of slots) {
    const { d, s } = slot;
    while (ctx.filled[d][s] < effMin(input, d, s)) {
      let bestE = -1;
      let bestDelta: Delta | null = null;
      for (const emp of input.employees) {
        const e = emp.idx;
        if (A[e][d] !== UND) continue;
        if (input.lockedMask[e]?.[d]) continue;
        if (!model.allowed[e][d][s]) continue;
        const delta = evalSet(ctx, A, e, d, s);
        if (bestDelta === null || betterDelta(delta, bestDelta)) {
          bestDelta = delta;
          bestE = e;
        }
      }
      if (bestE < 0) break; // 无人可排（可行性检测会给出原因）
      assign(bestE, d, s);
    }
  }

  // 5. 必须上班日兜底
  for (const emp of input.employees) {
    for (let d = 0; d < D; d++) {
      if (!model.mustWorkAt[emp.idx][d]) continue;
      if (A[emp.idx][d] !== UND) continue;
      if (input.lockedMask[emp.idx]?.[d]) continue;
      let bestS = -1;
      let bestDelta: Delta | null = null;
      for (let s = 0; s < S; s++) {
        if (!model.allowed[emp.idx][d][s]) continue;
        const delta = evalSet(ctx, A, emp.idx, d, s);
        if (bestDelta === null || betterDelta(delta, bestDelta)) {
          bestDelta = delta;
          bestS = s;
        }
      }
      if (bestS >= 0) assign(emp.idx, d, bestS);
    }
  }

  // 剩余未决定单元格视为休息，后续目标补排只能在休息日上进行
  for (const emp of input.employees) {
    for (let d = 0; d < D; d++) {
      if (A[emp.idx][d] === UND) assign(emp.idx, d, null);
    }
  }

  /** 为某员工在休息日中挑一个最优的补班位置；soft 模式要求不破坏更高优先级目标 */
  const pickBestAdd = (e: number, soft: boolean): { d: number; s: number; delta: Delta } | null => {
    let bestD = -1;
    let bestS = -1;
    let bestDelta: Delta | null = null;
    for (let d = 0; d < D; d++) {
      if (A[e][d] !== null) continue;
      if (input.lockedMask[e]?.[d]) continue;
      for (let s = 0; s < S; s++) {
        if (!model.allowed[e][d][s]) continue;
        if (ctx.filled[d][s] >= effMax(input, d, s)) continue; // 固定人数与范围均遵守上限
        const delta = evalSet(ctx, A, e, d, s);
        if (soft && (delta.ex > 0 || delta.hard > 0 || delta.dsoft > 0)) continue;
        if (bestDelta === null || betterDelta(delta, bestDelta)) {
          bestDelta = delta;
          bestD = d;
          bestS = s;
        }
      }
    }
    if (bestD < 0 || !bestDelta) return null;
    return { d: bestD, s: bestS, delta: bestDelta };
  };

  // 6. 硬性出勤目标修复：不足则补排
  const hardMin: { e: number; min: number }[] = [];
  for (const emp of input.employees) {
    if (emp.targetHard && emp.targetWorkDays != null) {
      const min = Math.max(0, emp.targetWorkDays - emp.targetTolerance);
      if (min > 0) hardMin.push({ e: emp.idx, min });
    }
  }
  hardMin.sort((a, b) => b.min - a.min || a.e - b.e);
  for (const { e, min } of hardMin) {
    while (ctx.wd[e] < min) {
      const pick = pickBestAdd(e, false);
      if (!pick) break;
      assign(e, pick.d, pick.s);
    }
  }

  // 6b. 软性出勤目标补排：按目标出勤天数继续安排剩余日期
  const softGoal: { e: number; goal: number }[] = [];
  for (const emp of input.employees) {
    if (emp.targetWorkDays == null) continue;
    if (emp.targetHard) continue;
    if (ctx.wd[emp.idx] < emp.targetWorkDays) softGoal.push({ e: emp.idx, goal: emp.targetWorkDays });
  }
  softGoal.sort((a, b) => b.goal - a.goal || a.e - b.e);
  for (const { e, goal } of softGoal) {
    while (ctx.wd[e] < goal) {
      const pick = pickBestAdd(e, true);
      if (!pick) break;
      assign(e, pick.d, pick.s);
    }
  }

  // 7. 其余未决定单元格 = 休息
  for (const emp of input.employees) {
    for (let d = 0; d < D; d++) {
      if (A[emp.idx][d] === UND) assign(emp.idx, d, null);
    }
  }

  return { A, ctx };
}
