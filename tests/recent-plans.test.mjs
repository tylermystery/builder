import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupPlansByRecency } from '../utils/recentPlans.js';
import { priorityRank, taskPriority } from '../utils/taskPriority.js';

test('plans to move to are listed by last opened, then last edited, with archived ones last', () => {
    const plans = [
        { id: 'old', name: 'Old', activeAt: '2026-01-01T00:00:00Z' },
        { id: 'opened-first', name: 'A' },
        { id: 'edited', name: 'Edited', activeAt: '2026-12-01T00:00:00Z' },
        { id: 'opened-last', name: 'Z' },
        { id: 'archived', name: 'Gone', activeAt: '2026-12-20T00:00:00Z', archived: true }
    ];
    const groups = groupPlansByRecency(plans, ['opened-last', 'archived', 'missing', 'opened-first']);
    const ids = list => list.map(plan => plan.id);
    assert.deepEqual(ids(groups.recent), ['opened-last', 'opened-first']);
    assert.deepEqual(ids(groups.other), ['edited', 'old']);
    assert.deepEqual(ids(groups.archived), ['archived']);
});

test('priority sorts high first and low last, with tasks nobody prioritized just before', () => {
    const task = Priority => ({ fields: { Priority } });
    const sorted = [task(undefined), task('low'), task('High'), task('medium'), task('someday')].sort((a, b) => priorityRank(a) - priorityRank(b));
    assert.deepEqual(sorted.map(item => taskPriority(item)?.id || null), ['high', 'medium', null, null, 'low']);
});
