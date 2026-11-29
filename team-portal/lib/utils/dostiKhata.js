import crypto from 'crypto';
import WalletTransaction from '@/lib/models/WalletTransaction';
import DostiLink from '@/lib/models/DostiLink';
import { monthLabel, isMonthKey } from '@/lib/utils/payoutMonths';

/**
 * DOSTI KHATA SYNC — each person's own payouts go into HIS OWN Dosti Khata tracker.
 *
 * Every person connects himself: Profile → Connectors → Dosti Khata → paste his own secret key
 * (made in Dosti Khata: More → Business payout). The key is checked with Dosti Khata before it is
 * saved, kept encrypted, and decides whose tracker a payout lands in. A payout or reverse is sent
 * only with the key of the wallet it came from; nobody who is not connected is ever sent, and no
 * other person's key is ever used (no default / fallback key).
 * (An older server-side link, DOSTI_KHATA_OWNER_ID + DOSTI_KHATA_KEY / DOSTI_KHATA_LINKS, still
 *  counts for that person until he connects or disconnects himself here.)
 *
 *   payout recorded (after approval)  -> POST /api/hook/payout          { id: bz_payout_<tx id>, ... }
 *   payout reversed (after approval)  -> POST /api/hook/payout/reverse  { id: same }
 *
 * Nothing here can stop or slow down a payout: the payout is saved first, then this is tried once
 * with a short wait. If Dosti Khata is asleep / down, the row stays "pending" (dkSync on the
 * payout row) and the portal's live check (app/api/live) sends it again later, with growing gaps.
 * Dosti Khata is idempotent (same id twice = "duplicate"), so sending again is always safe.
 */

const DEFAULT_URL = 'https://dosti-khata.onrender.com';
const NOW_WAIT_MS = 6000; // right after the payout: short, so the approval reply is not held up
const RETRY_WAIT_MS = 25000; // later retries: long enough for a sleeping Render server to wake
const RETRY_EVERY_MS = 60 * 1000; // live check: look for pending rows at most once a minute
const MAX_GAP_MS = 6 * 60 * 60 * 1000;
export const DK_KEY_RE = /^dk_[a-f0-9]{48}$/;

function baseUrl() {
  const url = String(process.env.DOSTI_KHATA_URL || DEFAULT_URL).trim().replace(/\/+$/, '');
  return /^https:\/\//i.test(url) ? url : ''; // never send a key over plain http
}

/* ---- keeping the key safe (AES-256-GCM, server secret) ---- */
function secret() {
  const s = String(process.env.DOSTI_KHATA_ENC_KEY || process.env.JWT_SECRET || '').trim();
  if (s.length < 16) throw new Error('Server secret is not set');
  return crypto.createHash('sha256').update('dosti-khata-link:' + s).digest();
}
export function sealKey(key) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', secret(), iv);
  const data = Buffer.concat([c.update(String(key), 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
}
function openKey(sealed) {
  try {
    const [iv, tag, data] = String(sealed || '').split('.').map((x) => Buffer.from(x, 'base64'));
    const d = crypto.createDecipheriv('aes-256-gcm', secret(), iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(data), d.final()]).toString('utf8');
  } catch {
    return '';
  }
}
export const openSavedKey = openKey; // server only: re-check a saved key
export const hashKey = (key) => crypto.createHash('sha256').update(String(key)).digest('hex');

// Older server-side links (env), one per person
function envLinks() {
  const links = new Map();
  const add = (id, key) => {
    id = String(id || '').trim().toLowerCase();
    key = String(key || '').trim();
    if (/^[a-f0-9]{24}$/.test(id) && DK_KEY_RE.test(key)) links.set(id, key);
  };
  add(process.env.DOSTI_KHATA_OWNER_ID, process.env.DOSTI_KHATA_KEY);
  for (const part of String(process.env.DOSTI_KHATA_LINKS || '').split(/[;,\s]+/)) {
    const [id, key] = part.split('=');
    add(id, key);
  }
  return links;
}

/** This wallet's own key ('' = not connected). Never anyone else's. */
async function keyFor(userId) {
  if (!userId || !baseUrl()) return '';
  const id = String(userId).toLowerCase();
  try {
    const link = await DostiLink.findOne({ userId: id }).select('keyEnc off').lean();
    if (link) {
      if (link.off) return ''; // he disconnected himself: nothing is sent, not even by an older link
      const key = openKey(link.keyEnc);
      if (DK_KEY_RE.test(key)) return key;
    }
  } catch (e) {
    console.error('[dosti-khata] link read error:', e?.message || e);
  }
  return envLinks().get(id) || '';
}

/** Is there an older server-side link for this person? (shown as "connected" until he acts) */
export function hasServerLink(userId) {
  const key = envLinks().get(String(userId || '').toLowerCase());
  return key ? key.slice(-4) : '';
}

const hookId = (tx) => `bz_payout_${String(tx._id)}`;

/** Pakistan time with its offset, e.g. 2026-12-01T14:20:00+05:00 */
function pkTime(d) {
  const t = new Date(d || Date.now());
  if (Number.isNaN(t.getTime())) return undefined;
  return new Date(t.getTime() + 5 * 3600 * 1000).toISOString().slice(0, 19) + '+05:00';
}

function createBody(tx) {
  const amount = Math.round((Number(tx.amountUSDT) || Number(tx.amount) || 0) * 100) / 100;
  const forMonth = isMonthKey(tx.forMonth) ? tx.forMonth : '';
  return {
    id: hookId(tx),
    amount,
    currency: 'USDT',
    date: pkTime(tx.date || tx.createdAt),
    ...(forMonth ? { forMonth } : {}),
    note: forMonth ? `Bazario payout — ${monthLabel(forMonth)}` : 'Bazario payout',
    source: 'bazario',
  };
}

function reverseBody(tx) {
  return {
    id: hookId(tx),
    reason: String(tx.reverseReason || 'Payout reversed').slice(0, 200),
    date: pkTime(tx.reversedAt || Date.now()),
  };
}

async function call(key, method, path, body, waitMs) {
  const url = baseUrl();
  if (!url) return { status: 0, error: 'not configured' };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), waitMs);
  try {
    const res = await fetch(`${url}${path}`, {
      method,
      headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: ctrl.signal,
      cache: 'no-store',
    });
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    return { status: res.status, data };
  } catch (e) {
    return { status: 0, error: e?.name === 'AbortError' ? 'timeout' : String(e?.message || e) };
  } finally {
    clearTimeout(timer);
  }
}
const post = (key, path, body, waitMs) => call(key, 'POST', path, body, waitMs);

// 2xx = done. 408 / 429 / 5xx / no answer = try again later. Any other 4xx = a real problem
// (wrong key, access removed, bad data, same id with another amount): stop and tell the person.
const outcome = (status) => (status >= 200 && status < 300 ? 'done' : status === 0 || status === 408 || status === 429 || status >= 500 ? 'retry' : 'failed');

/** Plain words for what Dosti Khata answered (shown to the person; never contains the key) */
export function explainDosti(r) {
  const msg = String(r?.data?.error || r?.data?.message || '').toLowerCase();
  if (r?.status === 401) return 'This key is not valid (or a newer key was made). Copy your current key from Dosti Khata → More → Business payout.';
  if (r?.status === 403) return msg.includes('access') ? 'Dosti Khata has not given your account the Business payout option. Ask the Dosti Khata owner to give you access.' : 'Dosti Khata refused this request.';
  if (r?.status === 409 && msg.includes('account')) return 'In Dosti Khata, open More → Business payout and choose your Binance (USDT) account again.';
  if (r?.status === 409) return 'This payout was already added in Dosti Khata with a different amount.';
  if (r?.status === 400 && msg.includes('currency')) return 'Your Dosti Khata payout account must be a USDT account (for example Binance).';
  if (r?.status === 400) return 'Dosti Khata did not accept the payout details.';
  if (r?.status === 429) return 'Too many tries. Wait a minute and try again.';
  return 'Dosti Khata did not answer (it may be waking up). Try again in a minute.';
}

/** Check a key with Dosti Khata without saving anything there ("test": true). */
export async function checkDostiKey(key, userId) {
  if (!DK_KEY_RE.test(String(key || ''))) return { ok: false, error: 'This does not look like a Dosti Khata key. It starts with dk_ and has 51 characters.' };
  if (!baseUrl()) return { ok: false, error: 'Dosti Khata address is not set on the server.' };
  await call('', 'GET', '/api/hook/health', null, 40000); // wake a sleeping server first
  let r = await post(key, '/api/hook/payout', { id: `bz_check_${String(userId)}`, amount: 1, currency: 'USDT', test: true }, 15000);
  if (r.status === 0 || r.status >= 500) r = await post(key, '/api/hook/payout', { id: `bz_check_${String(userId)}`, amount: 1, currency: 'USDT', test: true }, 15000);
  if (r.status === 200 && r.data?.status === 'test') return { ok: true };
  return { ok: false, status: r.status, error: explainDosti(r) };
}

async function alertPerson(tx, what, r) {
  try {
    const { sendPushToUser } = await import('@/lib/utils/push');
    const amt = (Number(tx.amountUSDT) || Number(tx.amount) || 0).toFixed(2);
    await sendPushToUser(String(tx.userId), { // only the person whose payout it is
      title: '⚠️ Dosti Khata: payout not added',
      body: `${what} of ₮${amt} was not added. ${explainDosti(r)}`,
      url: '/wallet',
      type: 'finance',
    });
  } catch (e) {
    console.error('[dosti-khata] alert push error:', e?.message || e);
  }
}

/** Send whatever is still pending for one payout row (create first, then reverse). */
async function syncRow(tx, waitMs) {
  const key = await keyFor(tx.userId); // ALWAYS the key of this payout's own wallet
  if (!key) return; // not connected (any more): send nothing, never with anyone else's key
  const s = tx.dkSync || {};
  const set = {};
  let retry = false;
  let lastError = '';

  const step = async (field, path, body, what) => {
    const r = await post(key, path, body, waitMs);
    const o = outcome(r.status);
    if (o === 'done') set[`dkSync.${field}`] = 'done';
    else if (o === 'retry') { retry = true; lastError = lastError || `${field}: ${r.status || r.error}`; }
    else {
      set[`dkSync.${field}`] = 'failed';
      lastError = `${field}: ${r.status} ${String(r.data?.error || r.data?.message || '').slice(0, 120)}`.trim();
      await alertPerson(tx, what, r);
    }
  };
  if (s.create === 'pending') await step('create', '/api/hook/payout', createBody(tx), 'Payout');
  // a reverse is sent even if the create is still waiting: Dosti Khata remembers it (tombstone)
  if (s.reverse === 'pending') await step('reverse', '/api/hook/payout/reverse', reverseBody(tx), 'Payout reverse');

  const attempts = (Number(s.attempts) || 0) + 1;
  set['dkSync.attempts'] = attempts;
  set['dkSync.lastAt'] = new Date();
  set['dkSync.lastError'] = lastError.slice(0, 200);
  if (retry) set['dkSync.nextAt'] = new Date(Date.now() + Math.min(30000 * 2 ** Math.min(attempts, 12), MAX_GAP_MS));
  await WalletTransaction.updateOne({ _id: tx._id }, { $set: set });
}

/** Called right after a payout is recorded. Sends only if that wallet is connected. Never throws. */
export async function dostiKhataPayoutRecorded(txId) {
  try {
    const t0 = await WalletTransaction.findById(txId).select('userId category type').lean();
    if (!t0 || t0.category !== 'payout_withdrawal' || t0.type !== 'debit') return;
    if (!(await keyFor(t0.userId))) return;
    const tx = await WalletTransaction.findOneAndUpdate(
      { _id: txId, category: 'payout_withdrawal', type: 'debit' },
      { $set: { 'dkSync.create': 'pending', 'dkSync.nextAt': new Date() } },
      { new: true }
    ).lean();
    if (tx) await syncRow(tx, NOW_WAIT_MS);
  } catch (e) {
    console.error('[dosti-khata] payout sync error:', e?.message || e);
  }
}

/** Called right after a payout is reversed. Never throws. */
export async function dostiKhataPayoutReversed(txId) {
  try {
    // only a payout that was ever sent (or is waiting to be sent) needs a reverse
    const tx = await WalletTransaction.findOneAndUpdate(
      { _id: txId, category: 'payout_withdrawal', reversed: true, 'dkSync.create': { $in: ['pending', 'done', 'failed'] } },
      { $set: { 'dkSync.reverse': 'pending', 'dkSync.nextAt': new Date() } },
      { new: true }
    ).lean();
    if (tx) await syncRow(tx, NOW_WAIT_MS);
  } catch (e) {
    console.error('[dosti-khata] reverse sync error:', e?.message || e);
  }
}

/** Live check: send again what is still pending (at most once a minute, a few rows). */
export async function retryDostiKhata() {
  try {
    if (!baseUrl()) return;
    const st = (globalThis.__dkRetry ||= { at: 0 });
    if (Date.now() - st.at < RETRY_EVERY_MS) return;
    st.at = Date.now();
    const rows = await WalletTransaction.find({
      category: 'payout_withdrawal',
      'dkSync.nextAt': { $lte: new Date() },
      $or: [{ 'dkSync.create': 'pending' }, { 'dkSync.reverse': 'pending' }],
    })
      .sort({ 'dkSync.nextAt': 1 })
      .limit(5)
      .lean();
    for (const tx of rows) await syncRow(tx, RETRY_WAIT_MS);
  } catch (e) {
    console.error('[dosti-khata] retry error:', e?.message || e);
  }
}

/**
 * After (re)connecting: payouts made while connected that could not go (wrong / old key) are
 * sent again with the new key. Older payouts from before the person ever connected are not.
 */
export async function resendFailed(userId) {
  try {
    await WalletTransaction.updateMany(
      { userId, category: 'payout_withdrawal', 'dkSync.create': 'failed', 'dkSync.lastError': /^create: 40[13]/ },
      { $set: { 'dkSync.create': 'pending', 'dkSync.nextAt': new Date() } }
    );
    await WalletTransaction.updateMany(
      { userId, category: 'payout_withdrawal', 'dkSync.reverse': 'failed', 'dkSync.lastError': /^reverse: 40[13]/ },
      { $set: { 'dkSync.reverse': 'pending', 'dkSync.nextAt': new Date() } }
    );
    if (globalThis.__dkRetry) globalThis.__dkRetry.at = 0; // next live check sends them
  } catch (e) {
    console.error('[dosti-khata] resend error:', e?.message || e);
  }
}

/** What happened to this person's payouts in Dosti Khata (for the Connectors screen). */
export async function dostiStats(userId) {
  const rows = await WalletTransaction.find({ userId, category: 'payout_withdrawal', 'dkSync.create': { $exists: true } })
    .select('amountUSDT amount forMonth date reversed dkSync')
    .sort({ date: -1 })
    .limit(200)
    .lean();
  const n = { sent: 0, waiting: 0, failed: 0 };
  for (const r of rows) {
    const s = r.dkSync || {};
    if (s.create === 'failed' || s.reverse === 'failed') n.failed++;
    else if (s.create === 'pending' || s.reverse === 'pending') n.waiting++;
    else n.sent++;
  }
  const recent = rows.slice(0, 5).map((r) => {
    const s = r.dkSync || {};
    const state = s.create === 'failed' || s.reverse === 'failed' ? 'failed' : s.create === 'pending' || s.reverse === 'pending' ? 'waiting' : 'sent';
    return {
      id: String(r._id),
      amount: Math.round((Number(r.amountUSDT) || Number(r.amount) || 0) * 100) / 100,
      forMonth: isMonthKey(r.forMonth) ? monthLabel(r.forMonth) : '',
      date: r.date,
      reversed: r.reversed === true,
      state,
    };
  });
  return { ...n, recent };
}
