// Training records on this device. A record belongs to nobody until someone
// signs in: { at, count, target, seconds, average, paces, file, owner, saved }.
// owner: the account it belongs to. saved: the account's copy is stored online.
const guestLimit = 30;
export const accountLimit = 100;
const unsavedLimit = 1000;

export function valid(item) {
  return Boolean(item) && Number.isInteger(item.count) && item.count > 0 && Number.isFinite(item.seconds) &&
    Number.isInteger(item.target) && Number.isFinite(item.at);
}

// Signed in: your own records plus those made before signing in.
export const visible = (records, user) => records.filter(item => !item.owner || item.owner === user);
export const pending = (records, user) => visible(records, user).filter(item => !item.saved);

function trim(records) {
  const seen = new Map();
  return [...records].sort((a, b) => b.at - a.at).filter(item => {
    const n = (seen.get(item.owner) ?? 0) + 1;
    seen.set(item.owner, n);
    // Never drop what is not online yet.
    return n <= (!item.owner ? guestLimit : item.saved ? accountLimit : unsavedLimit);
  });
}

export function add(records, item, user, replacedAt) {
  const replaced = visible(records, user).find(saved => saved.at === replacedAt);
  const next = { ...item };
  if (user) next.owner = user;
  if (replaced?.saved) next.replaces = replaced.at;
  return trim([next, ...records.filter(saved => saved !== replaced)]);
}

export const clear = (records, user) => records.filter(item => item.owner && item.owner !== user);

// After signing out, only records that are not online yet stay behind, hidden.
export const signedOut = (records, user) => records.filter(item => item.owner !== user || !item.saved);

// The account's copy decides, so records cleared on another device go here too.
export function merge(records, user, uploaded, online) {
  const sent = new Set(uploaded.map(item => item.at));
  const kept = records.filter(item => !(item.owner === user && item.saved) &&
    !(sent.has(item.at) && (!item.owner || item.owner === user)));
  return trim([...kept, ...online.map(item => ({ ...item, owner: user, saved: true }))]);
}

const within = (value, low, high) => Math.min(high, Math.max(low, Math.round(value)));

export function toRow(item) {
  return {
    at: Math.round(item.at), count: within(item.count, 1, 100000), target: within(item.target, 1, 100000),
    seconds: Math.min(1e7, Math.max(0, Math.round(item.seconds * 10) / 10)),
    average: Number.isFinite(item.average) ? within(item.average, 0, 1000) : null,
    paces: Array.isArray(item.paces) ? item.paces.filter(Number.isFinite).slice(0, 40).map(pace => within(pace, 0, 1000)) : null,
    file: Boolean(item.file)
  };
}

export function fromRow({ at, count, target, seconds, average, paces, file }) {
  const item = { at: Number(at), count, target, seconds: Number(seconds), file };
  if (average != null) item.average = average;
  if (paces) item.paces = paces;
  return item;
}
