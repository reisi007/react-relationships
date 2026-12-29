import test from 'node:test';
import assert from 'node:assert/strict';
import { PopupAuthorization } from '../src/services/popupAuthorization.ts';

const ok = { access_token: 'fake-token', token_type: 'Bearer', expires_in: 3600, scope: 'granted' };
function setup() {
  let now = 100;
  const popups = [];
  const timers = [];
  const auth = new PopupAuthorization({
    request(callback, failure) { popups.push({ callback, failure }); },
    grantsRequiredScopes(response) { return response.scope === 'granted'; },
  }, () => now, (run, delay) => {
    const timer = { run, delay, cancelled: false };
    timers.push(timer);
    return () => { timer.cancelled = true; };
  });
  return { auth, popups, timers, advance(amount) { now += amount; } };
}

test('only current popup can complete, and its callback is consumed exactly once', () => {
  const { auth, popups } = setup();
  auth.login();
  auth.login();
  popups[0].callback(ok);
  assert.equal(auth.peekToken(), null);
  popups[1].callback(ok);
  assert.equal(auth.peekToken(), 'fake-token');
  popups[1].callback({ ...ok, access_token: 'replay' });
  assert.equal(auth.peekToken(), 'fake-token');
});

test('logout invalidates an in-flight popup callback', () => {
  const { auth, popups } = setup();
  auth.login();
  auth.logout();
  popups[0].callback(ok);
  assert.equal(auth.peekToken(), null);
  assert.equal(auth.getSnapshot().authenticated, false);
});

test('missing permission, malformed expiration and non-bearer response fail closed', () => {
  for (const response of [{ ...ok, scope: 'partial' }, { ...ok, expires_in: 'invalid' }, { ...ok, token_type: 'other' }]) {
    const { auth, popups } = setup();
    auth.login();
    popups[0].callback(response);
    assert.equal(auth.peekToken(), null);
    assert.equal(auth.getSnapshot().status, 'error');
  }
});

test('provider error and timeout consume the popup without credentials', () => {
  const { auth, popups, timers } = setup();
  auth.login();
  popups[0].failure();
  popups[0].callback(ok);
  assert.equal(auth.peekToken(), null);
  auth.login();
  timers.at(-1).run();
  popups[1].callback(ok);
  assert.equal(auth.peekToken(), null);
});

test('expired authorization is not returned, and expiry callback clears session', () => {
  const { auth, popups, advance, timers } = setup();
  auth.login();
  popups[0].callback({ ...ok, expires_in: 1 });
  advance(1001);
  assert.equal(auth.peekToken(), null);
  timers.at(-1).run();
  assert.equal(auth.getSnapshot().authenticated, false);
});
