// Runs schema.sql in a real Postgres (PGlite) with stand-ins for Supabase's
// roles and auth schema. npm install --no-save @electric-sql/pglite
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const schema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated;
  create schema auth; grant usage on schema auth, public to anon, authenticated;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  alter default privileges in schema public grant all on tables to anon, authenticated;
  insert into auth.users values ('${A}'), ('${B}');`);
await db.exec(schema);
await db.exec(schema);

function as(role, id, sql) {
  return db.transaction(async tx => {
    await tx.exec(`set local role ${role}; set local request.jwt.claim.sub = '${id ?? ''}';`);
    return (await tx.query(sql)).rows;
  });
}
const add = (at, owner = '') => `insert into public.sessions (${owner && 'user_id, '}at, count, target, seconds)
  values (${owner && `'${owner}', `}${at}, 8, 10, 12.3)`;

test('people see and change only their own records', async () => {
  await as('authenticated', A, add(1));
  await as('authenticated', B, add(2));
  assert.deepEqual((await as('authenticated', A, 'select at from public.sessions')).map(r => Number(r.at)), [1]);
  await assert.rejects(as('authenticated', A, add(3, B)), /row-level security/);
  await as('authenticated', A, 'delete from public.sessions');
  assert.equal((await as('authenticated', B, 'select at from public.sessions')).length, 1);
  await assert.rejects(as('authenticated', B, 'update public.sessions set count = 9'), /permission denied/);
  await assert.rejects(as('authenticated', B, 'truncate public.sessions'), /permission denied/);
});

test('without signing in nothing is reachable', async () => {
  await assert.rejects(as('anon', null, 'select * from public.sessions'), /permission denied/);
  await assert.rejects(as('anon', null, add(4)), /permission denied/);
  await assert.rejects(as('anon', null, 'select public.delete_account()'), /permission denied/);
});

test('impossible values are refused and repeats are ignored', async () => {
  await assert.rejects(as('authenticated', B, add(5).replace('8, 10', '0, 10')), /check constraint/);
  await as('authenticated', B, add(2) + ' on conflict do nothing');
  assert.equal((await as('authenticated', B, 'select at from public.sessions')).length, 1);
});

test('one account cannot fill the database', async () => {
  const many = n => `insert into public.sessions (at, count, target, seconds)
    select 1000 + g, 1, 1, 1 from generate_series(1, ${n}) g on conflict do nothing`;
  await assert.rejects(as('authenticated', B, many(20001)), /Too many records/);
});

test('deleting an account removes that person and their records only', async () => {
  await as('authenticated', A, add(6));
  await as('authenticated', A, 'select public.delete_account()');
  assert.deepEqual((await db.query('select id from auth.users')).rows, [{ id: B }]);
  assert.deepEqual((await db.query('select user_id from public.sessions')).rows, [{ user_id: B }]);
});
