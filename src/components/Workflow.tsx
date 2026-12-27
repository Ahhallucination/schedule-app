import React from 'react';
import type { PageId } from '../App';
import type { Project } from '../types';
import { Btn } from './ui';

const steps: { page: PageId; label: string }[] = [
  { page: 'employees', label: '员工' },
  { page: 'shifts', label: '班次' },
  { page: 'requirements', label: '人力需求' },
  { page: 'rules', label: '全局规则' },
  { page: 'schedule', label: '排班结果' },
];

export function Workflow({ page, project, navigate }: {
  page: PageId; project: Project; navigate: (page: PageId) => void;
}) {
  const index = steps.findIndex((s) => s.page === page);
  if (index < 0 || page === 'schedule') return null;
  const ready = [
    project.employees.some((e) => e.active),
    project.shifts.length > 0,
    project.shifts.some((s) => s.demandMode === 'auto') ||
      Object.values(project.requirements).some((row) => project.shifts.some((s) => s.demandMode !== 'auto' && (row[s.id] ?? 0) > 0)),
    true,
    !!project.schedule,
  ];
  const next = steps[index + 1];
  return (
    <div className="bg-white border-b border-slate-200 px-4 sm:px-6 py-2.5">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-xs text-slate-500 mr-1">排班流程</span>
        {steps.map((step, i) => (
          <button key={step.page} type="button" onClick={() => navigate(step.page)}
            aria-current={i === index ? 'step' : undefined}
            className={`rounded-lg px-2.5 py-1.5 text-xs font-medium ${i === index ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>
            <span className="mr-1">{ready[i] && i !== index ? '✓' : i + 1}</span>{step.label}
          </button>
        ))}
        <div className="flex-1" />
        {next && <Btn size="sm" onClick={() => navigate(next.page)}>下一步 · {next.label} →</Btn>}
      </div>
    </div>
  );
}
