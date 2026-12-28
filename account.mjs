import { accountLimit, fromRow, toRow, valid } from './records.mjs';

const sessionKey = 'swing-account-v1';

export class AccountError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}

export function validConfig({ url, key } = {}) {
  if (!url && !key) return false;
  // A secret key in a public page would hand over the whole database.
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url) || !/^sb_publishable_[\w-]+$/.test(key)) {
    throw new Error('cloud.mjs needs https://<project>.supabase.co and its sb_publishable_ key');
  }
  return true;
}

// Sign-in by emailed code, and the signed-in person's records, over Supabase's
// HTTP interface. The session is read from storage each time, so that every
// tab agrees on who is signed in.
export class Account {
  constructor({ url, key }, { storage = globalThis.localStorage, fetch = globalThis.fetch.bind(globalThis),
    locks = globalThis.navigator?.locks, now = Date.now } = {}) {
    Object.assign(this, { url, key, storage, fetch, locks, now });
  }

  get session() {
    try {
      const value = JSON.parse(this.storage.getItem(sessionKey));
      return value?.id && value.refresh ? value : null;
    } catch { return null; }
  }

  get user() { return this.session?.id; }
  get email() { return this.session?.email; }

  async send(path, { method = 'POST', body, token, prefer } = {}) {
    let response;
    try {
      response = await this.fetch(this.url + path, {
        method, signal: AbortSignal.timeout?.(15000), cache: 'no-store',
        headers: {
          apikey: this.key, 'content-type': 'application/json',
          ...(token && { authorization: 'Bearer ' + token }), ...(prefer && { prefer })
        },
        body: body && JSON.stringify(body)
      });
    } catch { throw new AccountError('offline'); }
    const text = await response.text().catch(() => '');
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch {}
    if (!response.ok) {
      const code = response.status === 429 ? 'too_many' : response.status >= 500 ? 'offline'
        : data?.error_code ?? data?.code ?? 'failed';
      throw new AccountError(String(code), response.status);
    }
    return data;
  }

  keep(data) {
    if (!data?.access_token || !data.refresh_token || !data.user?.id) throw new AccountError('failed');
    this.storage.setItem(sessionKey, JSON.stringify({
      access: data.access_token, refresh: data.refresh_token, id: data.user.id, email: data.user.email,
      until: this.now() + (data.expires_in ?? 3600) * 1000
    }));
  }

  requestCode(email) { return this.send('/auth/v1/otp', { body: { email, create_user: true } }); }

  async signIn(email, code) {
    this.keep(await this.send('/auth/v1/verify', { body: { type: 'email', email, token: code } }));
  }

  // A refresh token works once, so only one tab may use it.
  async token(user, rejected) {
    const renew = async () => {
      const session = this.session;
      if (!session || session.id !== user) throw new AccountError('signed_out');
      if (session.access !== rejected && session.until - this.now() > 60000) return session.access;
      try {
        this.keep(await this.send('/auth/v1/token?grant_type=refresh_token', { body: { refresh_token: session.refresh } }));
      } catch (error) {
        if (![400, 401, 403].includes(error.status)) throw error;
        if (this.session?.refresh === session.refresh) this.forget();
        throw new AccountError('signed_out');
      }
      return this.session.access;
    };
    return this.locks ? this.locks.request('swing-account', renew) : renew();
  }

  async call(user, path, options) {
    const token = await this.token(user);
    try {
      return await this.send(path, { ...options, token });
    } catch (error) {
      if (error.status !== 401) throw error;
      return this.send(path, { ...options, token: await this.token(user, token) });
    }
  }

  async upload(user, items) {
    for (const { replaces } of items) {
      if (replaces) await this.call(user, `/rest/v1/sessions?user_id=eq.${user}&at=eq.${replaces}`, { method: 'DELETE' });
    }
    if (!items.length) return;
    await this.call(user, '/rest/v1/sessions?on_conflict=user_id,at', {
      body: items.map(item => ({ ...toRow(item), user_id: user })), prefer: 'resolution=ignore-duplicates,return=minimal'
    });
  }

  async download(user) {
    const rows = await this.call(user, `/rest/v1/sessions?select=at,count,target,seconds,average,paces,file` +
      `&user_id=eq.${user}&order=at.desc&limit=${accountLimit}`, { method: 'GET' });
    if (!Array.isArray(rows)) throw new AccountError('failed');
    return rows.map(fromRow).filter(valid);
  }

  clearRecords(user) { return this.call(user, `/rest/v1/sessions?user_id=eq.${user}`, { method: 'DELETE' }); }

  forget() { this.storage.removeItem(sessionKey); }

  // This device forgets the session even when the server cannot be reached.
  async signOut() {
    const session = this.session;
    this.forget();
    if (session) await this.send('/auth/v1/logout?scope=local', { token: session.access }).catch(() => {});
  }

  async remove(user) {
    await this.call(user, '/rest/v1/rpc/delete_account', { body: {} });
    this.forget();
  }
}
