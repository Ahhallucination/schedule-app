import React, { useState } from 'react';
import { Badge, Btn, Field, NumInput, Sel, TextInput } from './ui';
import { RULE_TYPE_INFO, type RuleType, type Shift, type SpecialRule } from '../types';
import { dateISO, uid } from '../utils';

/**
 * 员工个人特殊要求编辑器（内嵌在员工编辑弹窗中）
 * 日期级 / 班次级规则：必须休息、必须上班、指定班次、禁止班次、尽量休息/班次/回避
 */
export function SpecialRulesEditor({
  employeeId, rules, onChange, shifts, days, year, month,
}: {
  employeeId: string;
  rules: SpecialRule[];
  onChange: (rules: SpecialRule[]) => void;
  shifts: Shift[];
  days: number;
  year: number;
  month: number;
}) {
  const [adding, setAdding] = useState(false);
  const [type, setType] = useState<RuleType>('mustRest');
  const [dateStart, setDateStart] = useState(1);
  const [dateEnd, setDateEnd] = useState(1);
  const [shiftId, setShiftId] = useState(shifts[0]?.id || '');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');

  const info = RULE_TYPE_INFO[type];
  const effShiftId = shiftId || shifts[0]?.id || '';

  const resetForm = () => {
    setType('mustRest');
    setDateStart(1);
    setDateEnd(1);
    setShiftId(shifts[0]?.id || '');
    setNote('');
    setError('');
  };

  const addRule = () => {
    const end = info.allowRange ? dateEnd : dateStart;
    if (end < dateStart) {
      setError('结束日期不能早于开始日期');
      return;
    }
    const s = Math.max(1, Math.min(days, dateStart));
    const e = Math.max(1, Math.min(days, end));
    if (rules.some((r) => r.type === type && r.dateStart === dateISO(year, month, s) &&
      r.dateEnd === dateISO(year, month, e) && r.shiftId === (info.needShift ? effShiftId : undefined))) {
      setError('相同要求已存在');
      return;
    }
    if (info.needShift && !effShiftId) {
      setError('请先在「班次管理」创建班次后再设置与班次相关的要求');
      return;
    }
    const rule: SpecialRule = {
      id: uid(),
      employeeId,
      type,
      dateStart: dateISO(year, month, s),
      dateEnd: dateISO(year, month, e),
      shiftId: info.needShift ? effShiftId : undefined,
      note: note.trim(),
    };
    onChange([...rules, rule]);
    resetForm();
    setAdding(false);
  };

  const fmtDay = (iso: string) => {
    const [, mm, dd] = iso.split('-');
    return `${Number(mm)}月${Number(dd)}日`;
  };

  return (
    <div className="rounded-xl border border-slate-200 p-3.5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-sm font-medium text-slate-700">指定日期的特殊要求</div>
          <div className="text-xs text-slate-400 mt-0.5">
            仅作用于所选日期。长期班次偏好请在上方设置，保存员工后生效。
          </div>
        </div>
        <Btn size="sm" onClick={() => { setAdding((v) => !v); setError(''); if (!adding) resetForm(); }}>
          {adding ? '收起' : '+ 添加要求'}
        </Btn>
      </div>

      {adding && (
        <div className="mt-3 rounded-lg bg-slate-50 p-3 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Field label="要求类型">
              <Sel value={type} onChange={(v) => { setType(v as RuleType); setError(''); }}>
                {(Object.keys(RULE_TYPE_INFO) as RuleType[]).map((t) => (
                  <option key={t} value={t}>
                    {RULE_TYPE_INFO[t].label}（{RULE_TYPE_INFO[t].hard ? '必须' : '尽量'}）
                  </option>
                ))}
              </Sel>
            </Field>
            {info.needShift ? (
              <Field label="班次">
                <Sel value={effShiftId} onChange={setShiftId}>
                  {shifts.length === 0 && <option value="">请先创建班次</option>}
                  {shifts.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </Sel>
              </Field>
            ) : <div />}
          </div>
          <div className="text-xs text-slate-400 leading-relaxed">{info.desc}</div>
          <div className="grid grid-cols-2 gap-3">
            <Field label={info.allowRange ? '开始日期（日号）' : '日期（日号）'}>
              <NumInput value={dateStart} min={1} max={days} onChange={(v) => setDateStart(v ?? 1)} />
            </Field>
            {info.allowRange && (
              <Field label="结束日期（日号）">
                <NumInput value={dateEnd} min={1} max={days} onChange={(v) => setDateEnd(v ?? 1)} />
              </Field>
            )}
          </div>
          <Field label="备注（可选）">
            <TextInput value={note} onChange={(e) => setNote(e.target.value)} placeholder="如：家中有事" />
          </Field>
          {error && <div className="text-xs text-rose-500">{error}</div>}
          <div className="flex items-center justify-between gap-2">
            <div className="text-[11px] text-slate-400">
              {month + 1}月{info.allowRange ? Math.min(dateStart, dateEnd) : dateStart}日
              {info.allowRange && dateStart !== dateEnd ? ` ~ ${month + 1}月${Math.max(dateStart, dateEnd)}日` : ''}
              {info.needShift ? ` · ${shifts.find((s) => s.id === effShiftId)?.name || '—'}` : ''}
            </div>
            <div className="flex gap-2">
              <Btn size="sm" onClick={() => { setAdding(false); setError(''); }}>取消</Btn>
              <Btn size="sm" variant="primary" onClick={addRule}>添加此要求</Btn>
            </div>
          </div>
        </div>
      )}

      {rules.length === 0 ? (
        <div className="text-xs text-slate-400 mt-3 py-3 text-center bg-slate-50/70 rounded-lg">
          暂无特殊要求。例如：某天必须休息、某天指定上早班、本月尽量不上夜班。
        </div>
      ) : (
        <div className="mt-3 space-y-1.5">
          {rules.map((r) => {
            const rInfo = RULE_TYPE_INFO[r.type];
            return (
              <div key={r.id} className="flex items-center gap-2 text-xs bg-white border border-slate-100 rounded-lg px-2.5 py-2">
                <Badge tone={rInfo.hard ? 'rose' : 'indigo'}>{rInfo.hard ? '必须' : '尽量'}</Badge>
                <span className="font-medium text-slate-700 shrink-0">{rInfo.label}</span>
                <span className="text-slate-500 shrink-0">
                  {fmtDay(r.dateStart)}{r.dateEnd !== r.dateStart ? `~${fmtDay(r.dateEnd)}` : ''}
                </span>
                {rInfo.needShift && (
                  <span className="text-slate-500 shrink-0">
                    {shifts.find((s) => s.id === r.shiftId)?.name || '（班次已删除）'}
                  </span>
                )}
                {r.note && <span className="text-slate-400 truncate flex-1" title={r.note}>{r.note}</span>}
                <button
                  type="button"
                  onClick={() => onChange(rules.filter((x) => x.id !== r.id))}
                  className="ml-auto text-slate-400 hover:text-rose-500 shrink-0"
                  title="删除此要求"
                >
                  删除
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
