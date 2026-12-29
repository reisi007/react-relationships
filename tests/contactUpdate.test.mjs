import test from 'node:test';
import assert from 'node:assert/strict';
import { buildContactUpdate, HISTORY_KEY } from '../src/services/contactUpdate.ts';

test('contact update preserves unrelated fields and contact source metadata', () => {
  const contact = { type: 'CONTACT', id: 'mock', etag: 'etag' };
  const unrelated = { key: 'other', value: 'keep' };
  const history = [{ score: 50 }];
  const body = buildContactUpdate([contact, { type: 'PROFILE', id: 'other' }], [unrelated, { key: HISTORY_KEY, value: 'old' }], history);
  assert.deepEqual(body.metadata.sources, [contact]);
  assert.deepEqual(body.userDefined, [unrelated, { key: HISTORY_KEY, value: JSON.stringify(history) }]);
  assert.throws(() => buildContactUpdate([], [], []), /Missing contact source/);
});
