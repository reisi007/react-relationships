import test from 'node:test';
import assert from 'node:assert/strict';
import { googleApi } from '../src/services/googleApi.ts';
import { marker } from '../src/services/evaluationJournal.ts';

test('marker reconciliation pages over task lists and completed/hidden tasks, no mutation', async () => {
  const operationId = '20da534c-bd67-4f41-955c-20a0bd40cba5';
  const previous = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, options) => {
    const url = new URL(input);
    calls.push(url.pathname + '?' + url.searchParams.toString());
    assert.equal(options.headers.Authorization, 'Bearer synthetic');
    assert.equal(options.method, undefined);
    const page = url.searchParams.get('pageToken');
    if (url.pathname.endsWith('/@me/lists')) return new Response(JSON.stringify(page ? { items: [{ id: 'list-2' }] } : { items: [{ id: 'list-1' }], nextPageToken: 'lists-page-2' }));
    assert.equal(url.searchParams.get('showHidden'), 'true');
    assert.equal(url.searchParams.get('showCompleted'), 'true');
    if (url.pathname.includes('list-1')) return new Response(JSON.stringify({ items: [] }));
    return new Response(JSON.stringify(page ? { items: [{ id: 'matching', notes: 'notes\n' + marker(operationId) }] } : { items: [{ id: 'other', notes: 'unrelated' }], nextPageToken: 'tasks-page-2' }));
  };
  try {
    assert.deepEqual(await googleApi.findTasksByMarker(operationId, 'synthetic'), ['matching']);
    assert.equal(calls.length, 5);
  } finally { globalThis.fetch = previous; }
});

test('marker is appended to task notes on the single POST', async () => {
  const operationId = '20da534c-bd67-4f41-955c-20a0bd40cba5';
  const previous = globalThis.fetch;
  globalThis.fetch = async (_url, options) => {
    assert.equal(options.method, 'POST');
    assert.ok(JSON.parse(options.body).notes.split('\n').includes(marker(operationId)));
    assert.equal(JSON.parse(options.body).due, '2026-04-30T00:00:00.000Z');
    return new Response(JSON.stringify({ id: 'synthetic-task' }));
  };
  try {
    assert.equal(await googleApi.createFollowUpTask('Mock', 'people/mock', '', 3, 'synthetic', operationId, '2026-04-30T00:00:00.000Z'), 'synthetic-task');
  } finally { globalThis.fetch = previous; }
});

test('contacts discovery follows pagination and checks active session before each page', async () => {
  const previous = globalThis.fetch;
  let calls = 0, checks = 0;
  globalThis.fetch = async (_url, options) => {
    calls++;
    assert.equal(options.headers.Authorization, 'Bearer synthetic');
    return new Response(JSON.stringify({ connections: [], nextPageToken: 'next' }));
  };
  try {
    await assert.rejects(googleApi.fetchContacts('synthetic', () => { if (++checks > 1) throw new Error('changed'); }), /changed/);
    assert.equal(calls, 1);
    assert.equal(checks, 2);
  } finally { globalThis.fetch = previous; }
});
