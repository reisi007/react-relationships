import test from 'node:test';
import assert from 'node:assert/strict';
import { googleApi } from '../src/services/googleApi.ts';

test('evaluation API requests use only explicitly supplied session tokens', async () => {
  const calls = [];
  const previous = globalThis.fetch;
  const person = {
    resourceName: 'people/mock', etag: 'etag',
    metadata: { sources: [{ id: 'mock', type: 'CONTACT', etag: 'etag' }] },
    names: [{ givenName: 'Mock' }], userDefined: [{ key: 'other', value: 'retain' }],
  };
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), method: options.method ?? 'GET', bearer: options.headers.Authorization });
    return new Response(JSON.stringify(options.method === 'POST' ? { id: 'task' } : person));
  };
  try {
    const contact = await googleApi.fetchContact('people/mock', 'fake-original-token');
    assert.equal(await googleApi.createFollowUpTask('Mock', 'people/mock', '', 3, 'fake-original-token'), 'task');
    await googleApi.updateContactHistory(contact, [], 'fake-original-token');
    assert.deepEqual(calls.map(call => call.method), ['GET', 'POST', 'PATCH']);
    assert.ok(calls.every(call => call.bearer === 'Bearer fake-original-token'));
  } finally {
    globalThis.fetch = previous;
  }
});
