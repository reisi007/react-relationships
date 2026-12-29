import test from 'node:test';
import assert from 'node:assert/strict';
import { DurableEvaluationWorkflow, evaluationDueDate } from '../src/services/durableEvaluationWorkflow.ts';
import { buildContactUpdate } from '../src/services/contactUpdate.ts';
import { readEvaluationJournal } from '../src/services/evaluationJournal.ts';
import { SessionEvaluationWorkflow } from '../src/services/sessionEvaluationWorkflow.ts';

const id = 'ed3c721c-72a1-4d2a-9c42-62b0ceb19724';
const secondId = '20da534c-bd67-4f41-955c-20a0bd40cba5';
const operation = {
  contactId: 'people/mock', contactName: 'Mock', expectedEtag: 'v0',
  history: { timestamp: '2026-01-01', score: 60, tier: 2, sphere: 'PRIVAT', comment: 'synthetic' },
  taskComment: 'synthetic', months: 3,
};

function database(contactId = operation.contactId) {
  let version = 0;
  let remote = {
    id: contactId, etag: 'v0', sources: [{ type: 'CONTACT', id: 'm', etag: 'v0' }],
    firstName: 'Mock', lastName: '', email: '', userDefined: [{ key: 'other', value: 'preserve' }], evaluationHistory: [],
  };
  const tasks = [];
  let mutations = 0;
  let loseWrite;
  let losePost = false;
  const api = {
    async fetchContact() { return structuredClone(remote); },
    async updateContactHistory(contact, history, journal) {
      if (contact.sources[0].etag !== remote.sources[0].etag) throw new Error('failedPrecondition');
      const body = buildContactUpdate(contact.sources, contact.userDefined, history, journal);
      const etag = 'v' + ++version;
      remote = { ...remote, etag, sources: [{ type: 'CONTACT', id: 'm', etag }], userDefined: body.userDefined, evaluationHistory: structuredClone(history) };
      mutations++;
      if (loseWrite && loseWrite(journal)) { loseWrite = undefined; throw new Error('response lost'); }
      return structuredClone(remote);
    },
    async createFollowUpTask(_name, _contact, _comment, _months, operationId, dueAt) {
      const task = { id: 'task-' + (tasks.length + 1), operationId, dueAt };
      tasks.push(task);
      if (losePost) { losePost = false; throw new Error('response lost'); }
      return task.id;
    },
    async findTasksByMarker(operationId) { return tasks.filter(t => t.operationId === operationId).map(t => t.id); },
  };
  return {
    api, tasks, get remote() { return remote; }, get mutations() { return mutations; },
    loseWrite(predicate) { loseWrite = predicate; },
    losePost() { losePost = true; },
  };
}

test('two competing clients can reserve one contact and create only one task', async () => {
  const d = database();
  const a = new DurableEvaluationWorkflow(d.api, () => id);
  const b = new DurableEvaluationWorkflow(d.api, () => secondId);
  await Promise.all([a.start(operation), b.start(operation)]);
  assert.equal(d.tasks.length, 1);
  assert.equal(d.remote.evaluationHistory.length, 1);
  assert.equal(d.remote.userDefined.find(field => field.key === 'other').value, 'preserve');
  assert.equal(readEvaluationJournal(d.remote), null);
});

test('lost reservation response is safely resumable by a fresh client', async () => {
  const d = database();
  d.loseWrite(journal => JSON.parse(journal).phase === 'reserved');
  const a = new DurableEvaluationWorkflow(d.api, () => id);
  assert.equal(await a.start(operation), null);
  assert.equal(d.tasks.length, 0);
  assert.equal(readEvaluationJournal(d.remote).phase, 'reserved');
  const b = new DurableEvaluationWorkflow(d.api);
  assert.ok(await b.resumeSavedContact(operation.contactId));
  assert.equal(d.tasks.length, 1);
  assert.equal(d.remote.evaluationHistory[0].operationId, id);
});

test('two clients resuming a saved reservation compete on posting CAS', async () => {
  const d = database();
  d.loseWrite(journal => JSON.parse(journal).phase === 'reserved');
  await new DurableEvaluationWorkflow(d.api, () => id).start(operation);
  const a = new DurableEvaluationWorkflow(d.api), b = new DurableEvaluationWorkflow(d.api);
  await Promise.all([a.resumeSavedContact(operation.contactId), b.resumeSavedContact(operation.contactId)]);
  assert.equal(d.tasks.length, 1);
  assert.equal(d.remote.evaluationHistory.length, 1);
});

test('lost posting CAS response does not trigger a retry POST or infer absence as safety', async () => {
  const d = database();
  d.loseWrite(journal => JSON.parse(journal).phase === 'posting');
  await new DurableEvaluationWorkflow(d.api, () => id).start(operation);
  assert.equal(d.tasks.length, 0);
  assert.equal(readEvaluationJournal(d.remote).phase, 'posting');
  const b = new DurableEvaluationWorkflow(d.api);
  assert.equal(await b.resumeSavedContact(operation.contactId), null);
  assert.equal(await b.resumeContact(), null);
  assert.equal(d.tasks.length, 0);
  assert.equal(b.getSnapshot().kind, 'durable-pending');
});

test('lost Tasks response is recovered via marker with no second POST after reload', async () => {
  const d = database();
  d.losePost();
  await new DurableEvaluationWorkflow(d.api, () => id).start(operation);
  assert.equal(d.tasks.length, 1);
  assert.equal(readEvaluationJournal(d.remote).phase, 'posting');
  const reloaded = new DurableEvaluationWorkflow(d.api);
  assert.ok(await reloaded.resumeSavedContact(operation.contactId));
  assert.equal(d.tasks.length, 1);
  assert.equal(d.remote.evaluationHistory[0].taskId, 'task-1');
  assert.equal(readEvaluationJournal(d.remote), null);
});

test('acknowledged task ID remains durable and can finalize when list marker is missing', async () => {
  const d = database();
  d.loseWrite(journal => JSON.parse(journal).phase === 'known');
  await new DurableEvaluationWorkflow(d.api, () => id).start(operation);
  assert.equal(readEvaluationJournal(d.remote).phase, 'known');
  assert.equal(d.tasks.length, 1);
  d.tasks.splice(0); // External deletion after the acknowledged ID was persisted.
  const reloaded = new DurableEvaluationWorkflow(d.api);
  assert.ok(await reloaded.resumeSavedContact(operation.contactId));
  assert.equal(d.remote.evaluationHistory[0].taskId, 'task-1');
  assert.equal(d.tasks.length, 0);
});

test('lost final response is recognized by a saved operation ID without another write', async () => {
  const d = database();
  d.loseWrite(journal => journal === null);
  assert.ok(await new DurableEvaluationWorkflow(d.api, () => id).start(operation));
  assert.equal(d.tasks.length, 1);
  assert.equal(d.remote.evaluationHistory.length, 1);
  const mutations = d.mutations;
  assert.ok(await new DurableEvaluationWorkflow(d.api).resumeSavedContact(operation.contactId));
  assert.equal(d.mutations, mutations);
});

test('missing or duplicate marker remains held, not a second POST', async () => {
  const d = database();
  d.losePost();
  await new DurableEvaluationWorkflow(d.api, () => id).start(operation);
  d.tasks.push({ id: 'duplicate', operationId: id });
  const a = new DurableEvaluationWorkflow(d.api);
  assert.equal(await a.resumeSavedContact(operation.contactId), null);
  assert.equal(d.tasks.length, 2);
  assert.equal(d.remote.evaluationHistory.length, 0);
  assert.equal(a.getSnapshot().kind, 'durable-pending');
});

test('a different account with the same resource ID cannot recover the original account journal', async () => {
  const a = database(), b = database();
  a.losePost();
  await new DurableEvaluationWorkflow(a.api, () => id).start(operation);
  assert.ok(await new DurableEvaluationWorkflow(b.api).resumeSavedContact(operation.contactId));
  assert.equal(b.tasks.length, 0);
  assert.equal(b.mutations, 0);
  assert.equal(readEvaluationJournal(a.remote).id, id);
});

test('stale UI cannot start another operation after completed concurrent evaluation', async () => {
  const d = database();
  await new DurableEvaluationWorkflow(d.api, () => id).start(operation);
  assert.equal(await new DurableEvaluationWorkflow(d.api, () => secondId).start(operation), null);
  assert.equal(d.tasks.length, 1);
  assert.equal(d.remote.evaluationHistory.length, 1);
});

test('reauthorization recovers only the new token account journal, not a local pending snapshot', async () => {
  const accountA = database(), accountB = database();
  let active = 'A-original';
  const coordinator = new SessionEvaluationWorkflow(() => active, () => () => {}, token => token.startsWith('A-') ? accountA.api : accountB.api, api => new DurableEvaluationWorkflow(api, () => id));
  accountA.losePost();
  await coordinator.start(operation, active);
  assert.equal(accountA.tasks.length, 1);
  active = 'B';
  assert.deepEqual(coordinator.getSnapshot(), { kind: 'blocked-session' });
  assert.equal(await coordinator.resumeSavedContact(operation.contactId, active), null);
  coordinator.releaseBlockedView(active);
  assert.ok(await coordinator.resumeSavedContact(operation.contactId, active));
  assert.equal(accountB.mutations, 0);
  assert.equal(accountB.tasks.length, 0);
  active = 'A-reauthorized';
  assert.ok(await coordinator.resumeSavedContact(operation.contactId, active));
  assert.equal(accountA.tasks.length, 1);
  assert.equal(accountA.remote.evaluationHistory[0].taskId, 'task-1');
});

test('positive posting update acknowledgement without a confirmed remote journal does not authorize POST', async () => {
  const d = database();
  const api = {
    ...d.api,
    async updateContactHistory(contact, history, journal) {
      if (journal && JSON.parse(journal).phase === 'posting') return contact;
      return d.api.updateContactHistory(contact, history, journal);
    },
  };
  assert.equal(await new DurableEvaluationWorkflow(api, () => id).start(operation), null);
  assert.equal(d.tasks.length, 0);
  assert.equal(readEvaluationJournal(d.remote).phase, 'reserved');
});

test('leave-pending releases only the local view; another contact can be evaluated and same contact never replays', async () => {
  const first = database(), second = database('people/other');
  const ids = [id, secondId];
  const api = {
    fetchContact(contactId) { return (contactId === operation.contactId ? first : second).api.fetchContact(); },
    createFollowUpTask(name, contactId, comment, months, operationId, dueAt) {
      return (contactId === operation.contactId ? first : second).api.createFollowUpTask(name, contactId, comment, months, operationId, dueAt);
    },
    updateContactHistory(contact, history, journal) {
      return (contact.id === operation.contactId ? first : second).api.updateContactHistory(contact, history, journal);
    },
    async findTasksByMarker(operationId) {
      return [...await first.api.findTasksByMarker(operationId), ...await second.api.findTasksByMarker(operationId)];
    },
  };
  first.losePost();
  const workflow = new DurableEvaluationWorkflow(api, () => ids.shift());
  await workflow.start(operation);
  // Hide the marker temporarily: safe hold, not a second POST.
  const posted = first.tasks.pop();
  assert.equal(await workflow.resumeContact(), null);
  const oldJournal = JSON.stringify(readEvaluationJournal(first.remote));
  const before = first.mutations;
  workflow.leavePending();
  assert.equal(first.mutations, before);
  assert.equal(JSON.stringify(readEvaluationJournal(first.remote)), oldJournal);
  assert.equal(workflow.getSnapshot().kind, 'idle');
  assert.equal(workflow.hasDeferredContact(operation.contactId), true);
  assert.ok(await workflow.start({ ...operation, contactId: 'people/other', contactName: 'Another contact' }));
  assert.equal(second.tasks.length, 1);
  assert.equal(workflow.hasDeferredContact(operation.contactId), true);
  assert.equal(await workflow.start(operation), null);
  assert.equal(workflow.getSnapshot().kind, 'durable-pending');
  workflow.leavePending();
  first.tasks.push(posted);
  assert.ok(await workflow.resumeSavedContact(operation.contactId));
  assert.equal(first.tasks.length, 1);
  assert.equal(workflow.hasDeferredContact(operation.contactId), false);
});

test('due date uses original timestamp across delayed reservation recovery and clamps month end', async () => {
  const d = database();
  const original = { ...operation, history: { ...operation.history, timestamp: '2026-01-31T23:59:59Z' } };
  d.loseWrite(journal => JSON.parse(journal).phase === 'reserved');
  await new DurableEvaluationWorkflow(d.api, () => id).start(original);
  assert.ok(await new DurableEvaluationWorkflow(d.api).resumeSavedContact(original.contactId));
  assert.equal(d.tasks[0].dueAt, '2026-04-30T00:00:00.000Z');
  assert.equal(evaluationDueDate('2024-08-31T00:00:00Z', 6), '2025-02-28T00:00:00.000Z');
});
