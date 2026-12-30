import test from 'node:test';
import assert from 'node:assert/strict';
import { matchMovedCollaborators, resolveAssignmentRefs, saveTaskAssignments, combineAssignmentRefs, splitAssignmentRefs } from '../netlify/functions/utils/task-collaborators.mjs';
import { readLegacyAssignees } from '../components/taskCollaboratorPicker.js';

test('assignees use stable plan roster IDs and preserve previously saved unavailable assignments', () => {
    const roster = [
        { key: 'invite:joined', alias: 'user:account', status: 'joined' },
        { key: 'invite:pending', status: 'invited' },
        { key: 'invite:expired', status: 'expired' }
    ];
    assert.deepEqual(resolveAssignmentRefs(['user:account', 'invite:joined', 'invite:pending'], [], roster), ['invite:joined', 'invite:pending']);
    assert.deepEqual(resolveAssignmentRefs(['invite:joined'], ['invite:joined'], roster), ['invite:joined']);
    assert.equal(resolveAssignmentRefs(['invite:unrelated'], [], roster), null);
    assert.equal(resolveAssignmentRefs(['invite:expired'], [], roster), null);
    assert.deepEqual(resolveAssignmentRefs(['invite:expired'], ['invite:expired'], roster), ['invite:expired']);
    assert.deepEqual(readLegacyAssignees(' Jules, Morgan '), ['Jules', 'Morgan']);
});

test('moving matches joined collaborators and remaps pending invites to destination IDs', async () => {
    const source = [
        { key: 'invite:source-joined', userId: 'recJoined', label: 'Joined' },
        { key: 'invite:source-pending', label: 'Pending', email: 'pending@example.test', role: 'viewer' },
        { key: 'invite:missing', label: 'Missing', email: 'missing@example.test' }
    ];
    const destination = [
        { key: 'invite:destination-joined', userId: 'recJoined', status: 'joined' },
        { key: 'invite:destination-pending', email: 'pending@example.test', status: 'invited' },
        { key: 'invite:expired', email: 'missing@example.test', status: 'expired' }
    ];
    const plan = { fields: { Collaborators: ['recJoined'] } };
    const result = await matchMovedCollaborators(source.map(person => person.key), source, destination, plan, async () => ({ records: [] }));
    assert.deepEqual(result.keep, ['invite:destination-joined', 'invite:destination-pending']);
    assert.deepEqual(result.missing.map(({ label, email }) => [label, email]), [['Missing', 'missing@example.test']]);
});

test('private assignment storage writes stable IDs, and clearing removes only the chosen plan’s row', async () => {
    const writes = [];
    const database = { query: async (...args) => { writes.push(args); } };
    const shared = [];
    const people = { put: async (...args) => { shared.push(args.slice(0, 4)); } };
    await saveTaskAssignments('task', 'plan', ['invite:pending'], database, people);
    await saveTaskAssignments('task', 'plan', [], database, people);
    assert.deepEqual(shared, [['plan', 'assignments', 'task', { refs: ['invite:pending'] }], ['plan', 'assignments', 'task', { refs: [] }]]);
    assert.match(writes[0][0], /ON CONFLICT \(task_id, plan_id\)/);
    assert.deepEqual(writes[0][1], ['task', 'plan', ['invite:pending']]);
    assert.match(writes[1][0], /DELETE.*task_id = \$1 AND plan_id = \$2/);
    assert.deepEqual(writes[1][1], ['task', 'plan']);
});

test('plan members are stored on the shared task record while pending invitations stay with the invitations', () => {
    const roster = [
        { key: 'invite:joined', alias: 'user:recAccount1111111', userId: 'recAccount1111111', status: 'joined' },
        { key: 'invite:pending', status: 'invited' }
    ];
    const task = { fields: { Assignee: ['recAccount1111111', 'not-a-record'] } };
    assert.deepEqual(combineAssignmentRefs(task, ['user:recOldLegacy11111', 'invite:pending'], roster), ['invite:joined', 'invite:pending']);
    assert.deepEqual(splitAssignmentRefs(['invite:joined', 'invite:pending'], roster), { userIds: ['recAccount1111111'], pending: ['invite:pending'] });
});
