import assert from 'node:assert/strict';
import { createProject, emptyDB } from '../src/storage';
import { syncShiftDemand } from '../src/shiftDemand';
import { dateISO } from '../src/utils';

const project = createProject(emptyDB(), { name: '测试', year: 2027, month: 1, useTemplate: true });
const original = { ...project.shifts[0], demandMode: 'range' as const, defaultCount: 2, defaultMaxCount: 4 };
project.shifts[0] = original;
const initial = { ...original, demandMode: 'auto' as const };
syncShiftDemand(project, initial, original, 'matching');
const first = dateISO(2027, 1, 1);
const second = dateISO(2027, 1, 2);
assert.equal(project.requirements[first][original.id], 2);
assert.equal(project.maxRequirements[first][original.id], 4);

project.requirements[second][original.id] = 3;
project.maxRequirements[second][original.id] = 7;
const next = { ...original, defaultCount: 3, defaultMaxCount: 5 };
syncShiftDemand(project, original, next, 'matching');
assert.equal(project.requirements[first][original.id], 3);
assert.equal(project.maxRequirements[first][original.id], 5);
assert.equal(project.requirements[second][original.id], 3);
assert.equal(project.maxRequirements[second][original.id], 7);

syncShiftDemand(project, next, { ...next, defaultCount: 1, defaultMaxCount: 2 }, 'keep');
assert.equal(project.maxRequirements[second][original.id], 7);
syncShiftDemand(project, next, { ...next, defaultCount: 1, defaultMaxCount: 2 }, 'all');
assert.equal(project.requirements[second][original.id], 1);
assert.equal(project.maxRequirements[second][original.id], 2);
console.log('人数同步测试通过');
