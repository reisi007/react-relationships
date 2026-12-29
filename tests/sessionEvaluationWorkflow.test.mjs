import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionEvaluationWorkflow } from '../src/services/sessionEvaluationWorkflow.ts';

const original = 'session-A';
const next = 'session-B';
const operation = {
  contactId: 'people/mock', contactName: 'Private contact',
  history: { timestamp: '2026-01-01', score: 50, tier: 3, sphere: 'PRIVAT', comment: 'private' },
  taskComment: 'private', months: 3,
};
const contact = {
  id: operation.contactId, etag: 'etag', sources: [{ id: 'mock', type: 'CONTACT', etag: 'etag' }],
  userDefined: [], firstName: 'Mock', lastName: '', email: '', evaluationHistory: [],
};

const listen = () => () => {};

test('an account switch between GET and POST never dispatches the task with the new session', async () => {
  let session = original;
  const calls = [];
  const workflow = new SessionEvaluationWorkflow(() => session, listen, bound => ({
    async fetchContact() { calls.push(['GET', bound]); session = next; return contact; },
    async createFollowUpTask() { calls.push(['POST', bound]); return 'unexpected'; },
    async updateContactHistory() { calls.push(['PATCH', bound]); return contact; },
  }));
  assert.equal(await workflow.start(operation, original), null);
  assert.deepEqual(calls, [['GET', original]]);
  assert.equal(workflow.getSnapshot().kind, 'idle');
  assert.equal(await workflow.start(operation, original), null, 'stale UI from prior session cannot submit');
  assert.deepEqual(calls, [['GET', original]]);
});

test('known task is hidden from the new session and only resumed with the original session', async () => {
  let session = original, firstPatch = true;
  const calls = [];
  const workflow = new SessionEvaluationWorkflow(() => session, listen, bound => ({
    async fetchContact() { calls.push(['GET', bound]); return contact; },
    async createFollowUpTask() { calls.push(['POST', bound]); return 'known-task'; },
    async updateContactHistory(_contact, history) {
      calls.push(['PATCH', bound]);
      if (firstPatch) {
        firstPatch = false;
        session = next;
        throw new Error('conflict');
      }
      return { ...contact, userDefined: [{ key: 'network_tracker_history', value: JSON.stringify(history) }] };
    },
  }));
  assert.equal(await workflow.start(operation, original), null);
  assert.deepEqual(workflow.getSnapshot(), { kind: 'blocked-session' });
  assert.equal(await workflow.start(operation, next), null);
  assert.equal(await workflow.resumeContact(next), null);
  assert.equal(await workflow.resumeContact(original), null);
  assert.deepEqual(calls, [['GET', original], ['POST', original], ['PATCH', original]]);
  session = original;
  assert.equal(workflow.getSnapshot().kind, 'retry-contact');
  assert.equal(workflow.getSnapshot().pending.taskId, 'known-task');
  const result = await workflow.resumeContact(original);
  assert.equal(result.evaluationHistory[0].taskId, 'known-task');
  assert.deepEqual(calls, [['GET', original], ['POST', original], ['PATCH', original], ['GET', original], ['PATCH', original]]);
  assert.equal(workflow.getSnapshot().kind, 'idle');
});

test('a session switch during the successful POST retains the task and prevents any contact write', async () => {
  let session = original;
  const calls = [];
  const workflow = new SessionEvaluationWorkflow(() => session, listen, bound => ({
    async fetchContact() { calls.push(['GET', bound]); return contact; },
    async createFollowUpTask() { calls.push(['POST', bound]); session = next; return 'known-task'; },
    async updateContactHistory() { calls.push(['PATCH', bound]); return contact; },
  }));
  assert.equal(await workflow.start(operation, original), null);
  assert.deepEqual(workflow.getSnapshot(), { kind: 'blocked-session' });
  assert.deepEqual(calls, [['GET', original], ['POST', original]]);
  session = original;
  assert.equal((await workflow.resumeContact(original)).evaluationHistory[0].taskId, 'known-task');
  assert.deepEqual(calls, [['GET', original], ['POST', original], ['GET', original], ['PATCH', original]]);
});

test('completed response from old session is not returned to a new session UI', async () => {
  let session = original;
  const workflow = new SessionEvaluationWorkflow(() => session, listen, _bound => ({
    async fetchContact() { return contact; },
    async createFollowUpTask() { return 'known-task'; },
    async updateContactHistory() { session = next; return contact; },
  }));
  assert.equal(await workflow.start(operation, original), null);
  assert.deepEqual(workflow.getSnapshot(), { kind: 'idle' });
});
