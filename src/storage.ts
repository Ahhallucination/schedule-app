// 本地持久化：localStorage，自动保存 + 恢复
import type { DB, Project, Prefs } from './types';
import { defaultPrefs, defaultGlobalRules } from './types';
import { daysInMonth, dateISO, shiftCrossDay } from './utils';
import { uid } from './utils';

const KEY = 'schedkeeper.db.v1';

export function emptyDB(): DB {
  return { version: 1, projects: [], activeId: null, prefs: defaultPrefs() };
}

/** 形状校验与修复，避免脏数据导致崩溃；同时做 v1.1.0 字段迁移（旧项目保持原有语义） */
export function sanitizeProject(p: any): Project | null {
  if (!p || typeof p !== 'object') return null;
  const year = Number(p.year) || new Date().getFullYear();
  const month = Number(p.month);
  const baseRules = defaultGlobalRules();
  const proj: Project = {
    id: String(p.id || uid()),
    name: String(p.name || '未命名排班'),
    year,
    month: Number.isFinite(month) && month >= 0 && month <= 11 ? month : 0,
    createdAt: Number(p.createdAt) || Date.now(),
    updatedAt: Number(p.updatedAt) || Date.now(),
    employees: Array.isArray(p.employees) ? p.employees.map((e: any) => ({
      ...e,
      preferences: {
        preferredShifts: Array.isArray(e?.preferences?.preferredShifts) ? e.preferences.preferredShifts : [],
        avoidShifts: Array.isArray(e?.preferences?.avoidShifts) ? e.preferences.avoidShifts : [],
        preferWeekendRest: !!e?.preferences?.preferWeekendRest,
        restStyle: e?.preferences?.restStyle === 'spread' ? 'spread' : 'consecutive',
      },
    })) : [],
    // 班次迁移：旧班次没有 demandMode / defaultMaxCount / isNight —— 默认保持“固定人数”原有语义
    shifts: Array.isArray(p.shifts) ? p.shifts.map((s: any) => ({
      ...s,
      demandMode: (s && ['fixed', 'min', 'range', 'auto'].includes(s.demandMode)) ? s.demandMode : 'fixed',
      defaultMaxCount: Number(s?.defaultMaxCount ?? s?.defaultCount ?? 0) || 0,
      isNight: !!s?.isNight,
      crossDay: typeof s?.startTime === 'string' && typeof s?.endTime === 'string'
        ? shiftCrossDay(s.startTime, s.endTime) : !!s?.crossDay,
    })) : [],
    requirements: p.requirements && typeof p.requirements === 'object' ? p.requirements : {},
    maxRequirements: p.maxRequirements && typeof p.maxRequirements === 'object' ? p.maxRequirements : {},
    rules: Array.isArray(p.rules) ? p.rules : [],
    globalRules: (() => {
      const rawNight = (p.globalRules || {}).nightMode;
      const algoVer = Number(p.algoVersion) || 1;
      // v1.2.0 算法升级：旧项目若仍是早期默认的“均衡分散”，一次性迁移为“尽量连续”；
      // 迁移后用户再手动选择“均衡分散”会被 algoVersion=2 保留。
      let nightMode: 'spread' | 'consecutive' | 'targeted' =
        rawNight === 'spread' || rawNight === 'consecutive' || rawNight === 'targeted'
          ? rawNight
          : 'consecutive';
      if (algoVer < 2 && nightMode === 'spread') nightMode = 'consecutive';
      return {
        ...baseRules,
        ...(p.globalRules || {}),
        weights: { ...baseRules.weights, ...((p.globalRules || {}).weights || {}) },
        nightMode,
        nightTargetDays: Math.max(1, Math.min(10, Number((p.globalRules || {}).nightTargetDays) || 2)),
      };
    })(),
    algoVersion: 2,
    schedule: p.schedule && typeof p.schedule === 'object' ? p.schedule : null,
    locks: p.locks && typeof p.locks === 'object' ? p.locks : {},
    scheduleMeta: p.scheduleMeta || null,
    notes: String(p.notes || ''),
  };
  return proj;
}

export function loadDB(): DB {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return emptyDB();
    const data = JSON.parse(raw);
    const db: DB = {
      version: 1,
      projects: (Array.isArray(data.projects) ? data.projects : [])
        .map(sanitizeProject)
        .filter((p: Project | null): p is Project => p !== null),
      activeId: typeof data.activeId === 'string' ? data.activeId : null,
      prefs: { ...defaultPrefs(), ...(data.prefs || {}) } as Prefs,
    };
    if (db.activeId && !db.projects.some((p) => p.id === db.activeId)) db.activeId = null;
    return db;
  } catch {
    return emptyDB();
  }
}

export function saveDB(db: DB): { ok: boolean; error?: string } {
  try {
    localStorage.setItem(KEY, JSON.stringify(db));
    return { ok: true };
  } catch (e: any) {
    const msg =
      e && e.name === 'QuotaExceededError'
        ? '浏览器存储空间不足，无法保存。可删除不再使用的排班项目后重试。'
        : `保存失败：${e?.message || '未知错误'}`;
    return { ok: false, error: msg };
  }
}

export function estimateStorageKB(): number {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? Math.round((raw.length * 2) / 1024) : 0;
  } catch {
    return 0;
  }
}

export function clearAllData() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}

/** 常见三班模板（用户可自由修改/删除，程序不写死任何班次逻辑） */
export function defaultShiftTemplates() {
  const mk = (name: string, shortLabel: string, start: string, end: string, note: string) => ({
    id: uid(),
    name,
    shortLabel,
    startTime: start,
    endTime: end,
    crossDay: end <= start,
    demandMode: 'auto' as const,
    defaultCount: 1,
    defaultMaxCount: 1,
    allowConsecutive: true,
    maxConsecutiveDays: 0,
    fairnessWeight: 2 as const,
    isNight: false,
    note,
    color: 0,
  });
  return [
    { ...mk('白班', '白', '08:00', '17:00', '日班'), color: 0 },
    { ...mk('中班', '中', '16:00', '00:00', '傍晚至午夜，跨天'), color: 1 },
    { ...mk('夜班', '夜', '00:00', '08:00', '凌晨班；已标记为夜班（默认最多连续 7 天，可按需调整）', ), color: 2, maxConsecutiveDays: 7, isNight: true },
  ];
}

export interface CreateProjectOpts {
  name: string;
  year: number;
  month: number;
  useTemplate: boolean;
  copyFromId?: string | null;
}

export function createProject(db: DB, opts: CreateProjectOpts): Project {
  const days = daysInMonth(opts.year, opts.month);
  let employees = [] as Project['employees'];
  let shifts = [] as Project['shifts'];
  let rules = [] as Project['rules'];
  let globalRules = defaultGlobalRules();

  if (opts.copyFromId) {
    const src = db.projects.find((p) => p.id === opts.copyFromId);
    if (src) {
      employees = structuredClone(src.employees);
      shifts = structuredClone(src.shifts);
      rules = structuredClone(src.rules);
      globalRules = structuredClone(src.globalRules);
    }
  } else if (opts.useTemplate) {
    shifts = defaultShiftTemplates() as Project['shifts'];
  }

  const requirements: Record<string, Record<string, number>> = {};
  const maxRequirements: Record<string, Record<string, number>> = {};
  for (let d = 0; d < days; d++) {
    const iso = dateISO(opts.year, opts.month, d + 1);
    const row: Record<string, number> = {};
    const maxRow: Record<string, number> = {};
    for (const s of shifts) {
      if (s.demandMode !== 'auto') row[s.id] = s.defaultCount;
      if (s.demandMode === 'range') maxRow[s.id] = Math.max(s.defaultMaxCount, s.defaultCount);
    }
    requirements[iso] = row;
    maxRequirements[iso] = maxRow;
  }

  const project: Project = {
    id: uid(),
    name: opts.name,
    year: opts.year,
    month: opts.month,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    employees,
    shifts,
    requirements,
    maxRequirements,
    rules,
    globalRules,
    schedule: null,
    locks: {},
    scheduleMeta: null,
    notes: '',
  };
  return project;
}

export function newShiftFor(project: Project): Project['shifts'][number] {
  return {
    id: uid(),
    name: '',
    shortLabel: '',
    startTime: '08:00',
    endTime: '17:00',
    crossDay: false,
    demandMode: 'auto',
    defaultCount: 1,
    defaultMaxCount: 2,
    allowConsecutive: true,
    maxConsecutiveDays: 0,
    fairnessWeight: 2,
    isNight: false,
    note: '',
    color: project.shifts.length % 10,
  };
}

/** 新增班次后，为所有日期补齐该班次的默认需求 */
export function prefillShiftRequirements(project: Project, shiftId: string, count: number, maxCount?: number) {
  const days = daysInMonth(project.year, project.month);
  const shift = project.shifts.find((s) => s.id === shiftId);
  for (let d = 0; d < days; d++) {
    const iso = dateISO(project.year, project.month, d + 1);
    if (!project.requirements[iso]) project.requirements[iso] = {};
    if (!project.maxRequirements[iso]) project.maxRequirements[iso] = {};
    if (project.requirements[iso][shiftId] === undefined && shift?.demandMode !== 'auto') {
      project.requirements[iso][shiftId] = count;
    }
    if (project.maxRequirements[iso][shiftId] === undefined && shift?.demandMode === 'range') {
      project.maxRequirements[iso][shiftId] = Math.max(maxCount ?? count, count);
    }
  }
}

/** 班次切换为 range 模式时，为缺失的日期补齐默认最多人数 */
export function ensureMaxRequirements(project: Project, shiftId: string) {
  const shift = project.shifts.find((s) => s.id === shiftId);
  if (!shift) return;
  const days = daysInMonth(project.year, project.month);
  for (let d = 0; d < days; d++) {
    const iso = dateISO(project.year, project.month, d + 1);
    if (!project.maxRequirements[iso]) project.maxRequirements[iso] = {};
    const minV = project.requirements[iso]?.[shiftId] ?? shift.defaultCount;
    if (project.maxRequirements[iso][shiftId] === undefined) {
      project.maxRequirements[iso][shiftId] = Math.max(shift.defaultMaxCount, minV);
    }
  }
}

/** 删除班次时清理需求、规则与排班引用 */
export function removeShiftEverywhere(project: Project, shiftId: string) {
  project.shifts = project.shifts.filter((s) => s.id !== shiftId);
  for (const iso of Object.keys(project.requirements)) {
    delete project.requirements[iso][shiftId];
  }
  for (const iso of Object.keys(project.maxRequirements)) {
    delete project.maxRequirements[iso][shiftId];
  }
  project.rules = project.rules.filter((r) => r.shiftId !== shiftId);
  for (const emp of project.employees) {
    emp.preferences.preferredShifts = emp.preferences.preferredShifts.filter((id) => id !== shiftId);
    emp.preferences.avoidShifts = emp.preferences.avoidShifts.filter((id) => id !== shiftId);
  }
  if (project.schedule) {
    for (const empId of Object.keys(project.schedule)) {
      project.schedule[empId] = project.schedule[empId].map((v) => (v === shiftId ? null : v));
    }
  }
}
