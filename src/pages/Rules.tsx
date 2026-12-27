import React from 'react';
import { useStore } from '../store';
import { Btn, Card, NumInput, Segmented, PageHeader } from '../components/ui';
import { NIGHT_MODE_INFO, type NightMode } from '../types';

export default function RulesPage({ onGoEmployees }: { onGoEmployees?: () => void }) {
  const { active, mutate } = useStore();
  const project = active!;
  const gr = project.globalRules;

  return (
    <div className="p-6 max-w-5xl mx-auto">
      <PageHeader title="排班规则" desc="硬约束必须满足，软约束按权重尽量满足。全部设置都会真实影响排班算法。" />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-5">
        {/* 全局硬规则 */}
        <Card className="p-5">
          <div className="text-sm font-semibold text-slate-700 mb-4">全局规则（硬约束）</div>
          <div className="space-y-3.5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-sm text-slate-600">连续工作最多</div>
                <div className="text-xs text-slate-400">超过则判定为规则违反</div>
              </div>
              <div className="flex items-center gap-2 text-sm text-slate-600">
                <NumInput className="!w-20 text-center" value={gr.maxConsecutiveWorkDays} min={1} max={31}
                  onChange={(v) => mutate((p) => { p.globalRules.maxConsecutiveWorkDays = v ?? 6; })} />
                天
              </div>
            </div>
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-sm text-slate-600">班次间至少休息</div>
                <div className="text-xs text-slate-400">按班次实际时间计算（含跨天）</div>
              </div>
              <div className="flex items-center gap-2 text-sm text-slate-600">
                <NumInput className="!w-20 text-center" value={gr.minRestHours} min={0} max={24}
                  onChange={(v) => mutate((p) => { p.globalRules.minRestHours = v ?? 12; })} />
                小时
              </div>
            </div>
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-sm text-slate-600">尽量避免连续超过（软）</div>
                <div className="text-xs text-slate-400">0 = 关闭；低于硬上限时先尽量控制</div>
              </div>
              <div className="flex items-center gap-2 text-sm text-slate-600">
                <NumInput className="!w-20 text-center" value={gr.comfortConsecutiveDays} min={0} max={31}
                  onChange={(v) => mutate((p) => { p.globalRules.comfortConsecutiveDays = v ?? 5; })} />
                天
              </div>
            </div>
            <div className="text-xs text-slate-400 bg-slate-50 rounded-lg px-3 py-2 leading-relaxed">
              各班次的连续限制（如连续夜班最多 3 天）在「班次管理」中按班次设置；
              员工的每月目标出勤与个人特殊要求（必须休息、指定班次、尽量不上某班等）在「员工管理」中按员工设置。
            </div>
          </div>
        </Card>

        {/* 软约束权重 */}
        <Card className="p-5">
          <div className="text-sm font-semibold text-slate-700 mb-4">软约束优先级（尽量满足）</div>
          <div className="space-y-3.5">
            {([
              ['fairnessShift', '班次分配公平（含夜班公平）', '每个人上的各类班次次数尽量接近'],
              ['fairnessWork', '出勤天数均衡', '总工作天数尽量接近目标且互相均衡'],
              ['fairnessWeekend', '周末班公平', '周末上班次数尽量均匀'],
              ['preference', '员工偏好', '偏好班次、偏好休息、尽量回避的班次'],
              ['avoidConsecutive', '避免连续工作', '尽量减少长连班（配合软连续上限）'],
            ] as const).map(([key, label, hint]) => (
              <div key={key} className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-sm text-slate-600">{label}</div>
                  <div className="text-xs text-slate-400">{hint}</div>
                </div>
                <Segmented
                  size="sm"
                  value={gr.weights[key]}
                  onChange={(v) => mutate((p) => { p.globalRules.weights[key] = v; })}
                  options={[1, 2, 3, 4, 5].map((n) => ({ value: n, label: ['1', '2', '3', '4', '5'][n - 1], title: `权重 ${n}` }))}
                />
              </div>
            ))}
          </div>
        </Card>
      </div>

      {/* 夜班排布策略（v1.1.0） */}
      <Card className="p-5 mb-5">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <div className="text-sm font-semibold text-slate-700">夜班排布策略</div>
            <div className="text-xs text-slate-400 mt-0.5">
              控制员工承担多个夜班时是「均衡分散」还是「尽量连续」。作用于「班次管理」中标记为夜班的班次。
              {project.shifts.filter((s) => s.isNight).length === 0 && (
                <span className="text-amber-500"> 当前还没有标记为夜班的班次，请先到「班次管理」勾选「标记为夜班」。</span>
              )}
            </div>
          </div>
        </div>
        <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-2">
          {(Object.keys(NIGHT_MODE_INFO) as NightMode[]).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => mutate((p) => { p.globalRules.nightMode = m; })}
              className={`text-left px-3 py-2.5 rounded-lg border transition-colors ${
                gr.nightMode === m ? 'border-indigo-400 bg-indigo-50 text-indigo-700' : 'border-slate-200 text-slate-600 hover:border-slate-300'
              }`}
            >
              <span className="text-sm font-medium block">{NIGHT_MODE_INFO[m].label}</span>
              <span className="text-xs text-slate-400 block mt-0.5 leading-snug">{NIGHT_MODE_INFO[m].desc}</span>
            </button>
          ))}
        </div>
        {gr.nightMode === 'targeted' && (
          <div className="mt-3 flex items-center gap-2 text-sm text-slate-600">
            每段连续夜班目标
            <NumInput className="!w-20 text-center" value={gr.nightTargetDays} min={2} max={7}
              onChange={(v) => mutate((p) => { p.globalRules.nightTargetDays = v ?? 2; })} />
            天
            <span className="text-xs text-slate-400">（软目标：硬约束不允许时会优先遵守硬约束，并在结果中说明未达成原因）</span>
          </div>
        )}
        {gr.nightMode !== 'spread' && (
          <div className="mt-3 text-xs text-slate-400 bg-slate-50 rounded-lg px-3 py-2 leading-relaxed">
            连续排布不会破坏「最大连续工作」「最大连续夜班」「班次间最短休息」等硬约束，也不会无故改变员工本月目标出勤天数，并尽量维持员工之间夜班总量的公平性。
          </div>
        )}
      </Card>

      {/* 个人特殊要求入口说明 */}
      <Card className="p-5 flex items-center justify-between gap-4 flex-wrap">
        <div>
          <div className="text-sm font-semibold text-slate-700">员工个人特殊要求</div>
          <div className="text-xs text-slate-400 mt-1 leading-relaxed">
            员工个人的必须休息、必须上班、指定班次、禁止班次及尽量休息 / 偏好班次 / 回避班次等要求，
            已移至「员工管理」：编辑对应员工即可设置。
            {project.rules.length > 0 && <span className="text-slate-500"> 当前共有 {project.rules.length} 条个人特殊要求。</span>}
          </div>
        </div>
        {onGoEmployees && <Btn onClick={onGoEmployees}>去员工管理设置</Btn>}
      </Card>
    </div>
  );
}
