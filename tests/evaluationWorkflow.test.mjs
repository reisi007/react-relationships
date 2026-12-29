import test from 'node:test';
import assert from 'node:assert/strict';
import { EvaluationWorkflow } from '../src/services/evaluationWorkflow.ts';
import { buildContactUpdate, HISTORY_KEY } from '../src/services/contactUpdate.ts';

const oldHistory = { timestamp: '2026-01-01', score: 10, tier: 4, sphere: 'PRIVAT', comment: 'prior', taskId: 'old-task' };
const newHistory = { timestamp: '2026-02-01', score: 70, tier: 2, sphere: 'PRIVAT', comment: 'new' };
const operation = { contactId: 'people/mock', contactName: 'Mock', history: newHistory, taskComment: 'new', months: 3 };

function contact(etag = 'v1', fields = [{ key: 'other', value: 'original' }], history = [oldHistory]) {
  return {
    id: 'people/mock', etag, sources: [{ type: 'CONTACT', id: 'source', etag }],
    userDefined: [...fields, { key: HISTORY_KEY, value: JSON.stringify(history) }],
    firstName: 'Mock', lastName: '', email: '', evaluationHistory: history,
  };
}

test('etag conflict refetches then explicit retry preserves new unrelated fields and creates exactly one task', async () => {
  let remote = contact();
  let posts = 0, patches = 0, reads = 0;
  let sent;
  const concurrent = { ...oldHistory, taskId: 'concurrent-task', score: 30 };
  const workflow = new EvaluationWorkflow({
    async fetchContact() { reads++; return remote; },
    async createFollowUpTask() { posts++; return 'new-task'; },
    async updateContactHistory(fresh, history) {
      patches++;
      if (patches === 1) {
        remote = contact('v2', [{ key: 'other', value: 'changed concurrently' }], [concurrent, oldHistory]);
        throw new Error('failedPrecondition');
      }
      sent = buildContactUpdate(fresh.sources, fresh.userDefined, history);
      remote = contact('v3', [{ key: 'other', value: 'changed concurrently' }], history);
      return remote;
    },
  });
  assert.equal(await workflow.start(operation), null);
  assert.equal(workflow.getSnapshot().kind, 'retry-contact');
  assert.equal(workflow.getSnapshot().latest.etag, 'v2');
  assert.equal(posts, 1);
  assert.equal(reads, 2);
  assert.equal(patches, 1);
  assert.equal(await workflow.start(operation), null, 'a new evaluation cannot replay the pending task');
  const result = await workflow.resumeContact();
  assert.equal(posts, 1);
  assert.equal(reads, 3);
  assert.equal(patches, 2);
  assert.equal(sent.metadata.sources[0].etag, 'v2');
  assert.equal(sent.userDefined[0].value, 'changed concurrently');
  assert.deepEqual(result.evaluationHistory.map(entry => entry.taskId), ['new-task', 'concurrent-task', 'old-task']);
  assert.equal(workflow.getSnapshot().kind, 'idle');
});

test('lost PATCH response is reconciled by task ID without another write', async () => {
  let remote = contact(), posts = 0, patches = 0;
  const workflow = new EvaluationWorkflow({
    async fetchContact() { return remote; },
    async createFollowUpTask() { posts++; return 'new-task'; },
    async updateContactHistory(_fresh, history) {
      patches++;
      remote = contact('v2', [{ key: 'other', value: 'original' }], history);
      throw new Error('response lost');
    },
  });
  const result = await workflow.start(operation);
  assert.equal(result.evaluationHistory[0].taskId, 'new-task');
  assert.equal(posts, 1);
  assert.equal(patches, 1);
  assert.equal(workflow.getSnapshot().kind, 'idle');
});

test('uncertain Tasks POST is never retried in this page lifetime', async () => {
  let posts = 0, patches = 0;
  const workflow = new EvaluationWorkflow({
    async fetchContact() { return contact(); },
    async createFollowUpTask() { posts++; throw new Error('response lost'); },
    async updateContactHistory() { patches++; throw new Error('unexpected'); },
  });
  assert.equal(await workflow.start(operation), null);
  assert.equal(workflow.getSnapshot().kind, 'uncertain-task');
  assert.equal(await workflow.resumeContact(), null);
  assert.equal(await workflow.start(operation), null);
  assert.equal(posts, 1);
  assert.equal(patches, 0);
});

test('missing source before task creation fails closed', async () => {
  let posts = 0;
  const workflow = new EvaluationWorkflow({
    async fetchContact() { return { ...contact(), sources: [] }; },
    async createFollowUpTask() { posts++; return 'bad'; },
    async updateContactHistory() { throw new Error('unexpected'); },
  });
  assert.equal(await workflow.start(operation), null);
  assert.equal(workflow.getSnapshot().error, 'preflight');
  assert.equal(posts, 0);
});

test('failed contact refetch retains known task ID and allows explicit later retry', async () => {
  let reads = 0, posts = 0, patches = 0;
  const workflow = new EvaluationWorkflow({
    async fetchContact() {
      reads++;
      if (reads === 2 || reads === 3) throw new Error('offline');
      return contact();
    },
    async createFollowUpTask() { posts++; return 'new-task'; },
    async updateContactHistory(_fresh, history) {
      patches++;
      if (patches === 1) throw new Error('conflict');
      return contact('v2', [{ key: 'other', value: 'original' }], history);
    },
  });
  assert.equal(await workflow.start(operation), null);
  assert.equal(await workflow.resumeContact(), null);
  assert.equal(workflow.getSnapshot().kind, 'retry-contact');
  assert.equal(posts, 1);
  assert.equal((await workflow.resumeContact()).evaluationHistory[0].taskId, 'new-task');
  assert.equal(posts, 1);
  assert.equal(patches, 2);
});

test('concurrent submissions are ignored while the first operation runs', async () => {
  let posts = 0, release;
  const barrier = new Promise(resolve => { release = resolve; });
  const workflow = new EvaluationWorkflow({
    async fetchContact() { await barrier; return contact(); },
    async createFollowUpTask() { posts++; return 'new-task'; },
    async updateContactHistory(_fresh, history) { return contact('v2', [], history); },
  });
  const first = workflow.start(operation);
  assert.equal(await workflow.start(operation), null);
  release();
  assert.equal((await first).evaluationHistory[0].taskId, 'new-task');
  assert.equal(posts, 1);
});
