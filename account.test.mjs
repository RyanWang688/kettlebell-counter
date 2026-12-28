import test from 'node:test';
import assert from 'node:assert/strict';
import { Account, validConfig } from './account.mjs';
import { add, clear, merge, pending, signedOut, toRow, visible } from './records.mjs';

const set = (at, more) => ({ at, count: 8, target: 10, seconds: 12.34, ...more });
const ats = records => records.map(item => item.at);
const config = { url: 'https://demo.supabase.co', key: 'sb_publishable_demo' };

function memory() {
  const values = new Map();
  return { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, v), removeItem: k => values.delete(k) };
}

function locks() {
  let last = Promise.resolve();
  return { request: (name, work) => (last = last.catch(() => {}).then(work)) };
}

function harness(answer) {
  const calls = [];
  const clock = { now: 1e12 };
  const storage = memory();
  const fetch = async (url, options) => {
    const call = { path: url.slice(config.url.length), method: options.method, token: options.headers.authorization?.slice(7),
      body: options.body && JSON.parse(options.body), prefer: options.headers.prefer };
    calls.push(call);
    const [status, data] = await answer(call);
    return { ok: status < 400, status, text: async () => data === undefined ? '' : JSON.stringify(data) };
  };
  return { calls, clock, storage, account: new Account(config, { storage, fetch, locks: locks(), now: () => clock.now }) };
}
const login = (n, id = 'u1') => ({ access_token: 'a' + n, refresh_token: 'r' + n, expires_in: 3600, user: { id, email: 'a@example.com' } });

test('only a public key for a Supabase project is accepted', () => {
  assert.equal(validConfig({ url: '', key: '' }), false);
  assert.equal(validConfig(config), true);
  for (const key of ['sb_secret_x', 'eyJhbGciOi', '']) assert.throws(() => validConfig({ ...config, key }));
  for (const url of ['http://demo.supabase.co', 'https://demo.supabase.co.evil.com', '']) assert.throws(() => validConfig({ ...config, url }));
});

test('records made before signing in join the account, others stay hidden', () => {
  const all = [set(5), set(4, { owner: 'u2' }), set(3, { owner: 'u1', saved: true })];
  assert.deepEqual(ats(visible(all, undefined)), [5]);
  assert.deepEqual(ats(visible(all, 'u1')), [5, 3]);
  assert.deepEqual(ats(pending(all, 'u1')), [5]);
  const merged = merge(all, 'u1', [all[0]], [set(5), set(3)]);
  assert.deepEqual(ats(merged), [5, 4, 3]);
  assert.deepEqual(pending(merged, 'u1'), []);
  assert.deepEqual(ats(pending(merged, 'u2')), [4]);
});

test('a set finished during a sync is kept, one cleared elsewhere is not', () => {
  const during = [set(9, { owner: 'u1' }), set(8, { owner: 'u1', saved: true }), set(7, { owner: 'u1' })];
  assert.deepEqual(ats(merge(during, 'u1', [during[2]], [set(7)])), [9, 7]);
});

test('signing out and clearing never lose or expose other records', () => {
  const all = [set(4), set(3, { owner: 'u1', saved: true }), set(2, { owner: 'u1' }), set(1, { owner: 'u2' })];
  assert.deepEqual(ats(signedOut(all, 'u1')), [4, 2, 1]);
  assert.deepEqual(ats(clear(all, 'u1')), [1]);
  assert.deepEqual(ats(clear(all, undefined)), [3, 2, 1]);
});

test('limits drop old guest records but nothing that waits for upload', () => {
  let guest = [], member = [];
  for (let at = 1; at <= 150; at++) {
    guest = add(guest, set(at));
    member = add(member, set(at), 'u1');
  }
  assert.equal(guest.length, 30);
  assert.equal(guest[0].at, 150);
  assert.equal(member.length, 150);
});

test('a resumed set replaces its draft, online too', () => {
  const [item, ...rest] = add([set(1, { owner: 'u1', saved: true })], set(2), 'u1', 1);
  assert.deepEqual([item.at, item.replaces, rest.length], [2, 1, 0]);
});

test('values fit the database', () => {
  assert.deepEqual(toRow(set(1.4, { average: 1e9, paces: [40.4, NaN, ...Array(60).fill(39)], file: undefined })),
    { at: 1, count: 8, target: 10, seconds: 12.3, average: 1000, paces: [40, ...Array(39).fill(39)], file: false });
});

test('sign in, upload and download use the person’s token', async () => {
  const { account, calls } = harness(({ path, method }) =>
    path.includes('/verify') ? [200, login(1)] : method === 'GET' ? [200, [{ ...toRow(set(5)), seconds: '12.3' }]] : [201]);
  await account.signIn('a@example.com', '123456');
  await account.upload('u1', [set(5, { replaces: 4 })]);
  assert.deepEqual(await account.download('u1'), [{ at: 5, count: 8, target: 10, seconds: 12.3, file: false }]);
  assert.deepEqual(calls.slice(1).map(call => [call.method, call.token]), [['DELETE', 'a1'], ['POST', 'a1'], ['GET', 'a1']]);
  assert.equal(calls[2].body[0].user_id, 'u1');
  assert.match(calls[2].prefer, /ignore-duplicates/);
});

test('an expired token is renewed once, however many requests wait for it', async () => {
  const { account, calls, clock } = harness(({ path }) =>
    path.includes('/verify') ? [200, login(1)] : path.includes('refresh_token') ? [200, login(2)] : [200, []]);
  await account.signIn('a@example.com', '123456');
  clock.now += 3600e3;
  await Promise.all([account.download('u1'), account.download('u1'), account.download('u1')]);
  assert.equal(calls.filter(call => call.path.includes('refresh_token')).length, 1);
  assert.ok(calls.filter(call => call.method === 'GET').every(call => call.token === 'a2'));
});

test('no network keeps the session, a refused renewal ends it', async () => {
  let mode = 'login';
  const { account, clock } = harness(() => {
    if (mode === 'offline') throw new TypeError('Failed to fetch');
    return mode === 'refused' ? [400, { error_code: 'refresh_token_not_found' }] : [200, login(1)];
  });
  await account.signIn('a@example.com', '123456');
  clock.now += 3600e3;
  mode = 'offline';
  await assert.rejects(account.download('u1'), { code: 'offline' });
  assert.equal(account.user, 'u1');
  mode = 'refused';
  await assert.rejects(account.download('u1'), { code: 'signed_out' });
  assert.equal(account.user, undefined);
});

test('work begun for one person never continues as another', async () => {
  const { account } = harness(() => [200, login(1, 'u2')]);
  await account.signIn('a@example.com', '123456');
  await assert.rejects(account.upload('u1', [set(1)]), { code: 'signed_out' });
});

test('signing out works without a network', async () => {
  let online = true;
  const { account } = harness(() => { if (!online) throw new TypeError('x'); return [200, login(1)]; });
  await account.signIn('a@example.com', '123456');
  online = false;
  await account.signOut();
  assert.equal(account.user, undefined);
});
