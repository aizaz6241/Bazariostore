'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  X,
  ChevronRight,
  ChevronLeft,
  Plug,
  BookOpenCheck,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Eye,
  EyeOff,
  ShieldCheck,
  RefreshCw,
  Unplug,
  KeyRound,
  Clock,
  Undo2,
} from 'lucide-react';

/**
 * Profile (tap the round letter in the top bar) → Connectors → Dosti Khata.
 * Each person connects only himself: paste the secret key from Dosti Khata → More → Business
 * payout. The key is checked with Dosti Khata first, then kept encrypted on the server.
 */

const api = async (method, body) => {
  const token = typeof window !== 'undefined' ? localStorage.getItem('portal_token') : '';
  const res = await fetch('/api/connectors/dosti-khata', {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    cache: 'no-store',
  });
  let data = {};
  try { data = await res.json(); } catch { data = {}; }
  if (!res.ok) throw new Error(data.message || 'Something went wrong. Please try again.');
  return data;
};

const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

function StatusPill({ connected }) {
  return connected ? (
    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" /> Connected
    </span>
  ) : (
    <span className="inline-flex items-center rounded-full bg-slate-100 border border-slate-200 px-2 py-0.5 text-[10px] font-bold text-slate-500">Not connected</span>
  );
}

function Msg({ msg }) {
  if (!msg?.text) return null;
  const ok = msg.type === 'success';
  return (
    <div className={`p-3 rounded-2xl text-xs flex items-start gap-2 ${ok ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-red-50 text-red-700 border border-red-200'}`}>
      {ok ? <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" /> : <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />}
      <span className="leading-relaxed">{msg.text}</span>
    </div>
  );
}

function DostiKhataPanel({ st, onState }) {
  const [key, setKey] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState({ text: '', type: '' });
  const [editing, setEditing] = useState(!st?.connected);
  useEffect(() => setEditing(!st?.connected), [st?.connected]);

  const run = async (what, fn) => {
    setBusy(what);
    setMsg({ text: '', type: '' });
    try {
      const r = await fn();
      onState(r);
      setMsg({ text: r.message, type: 'success' });
      return r;
    } catch (e) {
      setMsg({ text: e.message, type: 'error' });
      return null;
    } finally {
      setBusy('');
    }
  };
  const connect = async (e) => {
    e?.preventDefault?.();
    const r = await run('connect', () => api('POST', { key: key.trim() }));
    if (r) { setKey(''); setEditing(false); }
  };
  const test = () => run('test', () => api('POST', { action: 'test' }));
  const disconnect = () => {
    if (!window.confirm('Disconnect Dosti Khata? Your next payouts will not be added there.')) return;
    run('off', () => api('DELETE'));
  };
  const stats = st?.stats || { sent: 0, waiting: 0, failed: 0, recent: [] };

  return (
    <div className="space-y-4">
      {st?.connected && !editing && (
        <div className="rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50 to-teal-50 p-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-emerald-600 text-white flex items-center justify-center shadow-sm">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-bold text-slate-900">Connected</p>
              <p className="text-[11px] text-slate-600">
                Key ending <span className="font-mono font-semibold">…{st.hint}</span>
                {st.verifiedAt ? ` · checked ${fmtDate(st.verifiedAt)}` : st.viaServer ? ' · set up by admin' : ''}
              </p>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2 mt-4">
            {[
              ['Added', stats.sent, 'text-emerald-700'],
              ['Waiting', stats.waiting, 'text-amber-600'],
              ['Failed', stats.failed, 'text-red-600'],
            ].map(([l, n, c]) => (
              <div key={l} className="rounded-xl bg-white/80 border border-white px-2 py-2 text-center">
                <p className={`text-lg font-extrabold leading-none ${c}`}>{n}</p>
                <p className="text-[10px] font-semibold text-slate-500 mt-1">{l}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {st?.connected && !editing && stats.recent.length > 0 && (
        <div>
          <p className="text-[11px] font-bold uppercase tracking-wide text-slate-400 mb-2">Latest payouts</p>
          <div className="rounded-2xl border border-slate-200 divide-y divide-slate-100 overflow-hidden">
            {stats.recent.map((r) => (
              <div key={r.id} className="flex items-center justify-between px-3 py-2.5 bg-white">
                <div className="min-w-0">
                  <p className={`text-xs font-bold ${r.reversed ? 'text-slate-400 line-through' : 'text-slate-800'}`}>₮{r.amount.toLocaleString('en-US', { minimumFractionDigits: 2 })}</p>
                  <p className="text-[10px] text-slate-500 truncate">{r.forMonth || fmtDate(r.date)}{r.reversed ? ' · reversed' : ''}</p>
                </div>
                {r.state === 'sent' ? (
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700">{r.reversed ? <Undo2 className="w-3.5 h-3.5" /> : <CheckCircle2 className="w-3.5 h-3.5" />} Added</span>
                ) : r.state === 'waiting' ? (
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-600"><Clock className="w-3.5 h-3.5" /> Waiting</span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-red-600"><AlertCircle className="w-3.5 h-3.5" /> Failed</span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {editing && (
        <form onSubmit={connect} className="space-y-4">
          <ol className="space-y-2.5">
            {[
              'Open Dosti Khata → Accounts → add your Binance account (currency USDT).',
              'In Dosti Khata go to More → Business payout, choose Binance and tap "Secret key banao".',
              'Copy the key and paste it below.',
            ].map((t, i) => (
              <li key={i} className="flex gap-2.5 text-xs text-slate-600 leading-relaxed">
                <span className="w-5 h-5 shrink-0 rounded-full bg-slate-900 text-white text-[10px] font-bold flex items-center justify-center">{i + 1}</span>
                <span>{t}</span>
              </li>
            ))}
          </ol>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Your Dosti Khata secret key</label>
            <div className="relative">
              <input
                type={show ? 'text' : 'password'}
                value={key}
                onChange={(e) => setKey(e.target.value)}
                placeholder="dk_..."
                autoComplete="off"
                spellCheck={false}
                className="w-full pl-3 pr-10 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 font-mono"
              />
              <button type="button" onClick={() => setShow(!show)} className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-slate-400 hover:text-slate-700" aria-label={show ? 'Hide key' : 'Show key'}>
                {show ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>
          <button
            type="submit"
            disabled={!key.trim() || !!busy}
            className="w-full py-2.5 rounded-xl text-sm font-semibold bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white shadow-sm flex items-center justify-center gap-2"
          >
            {busy === 'connect' ? <><Loader2 className="w-4 h-4 animate-spin" /> Checking with Dosti Khata…</> : <><Plug className="w-4 h-4" /> Connect & verify</>}
          </button>
          {busy === 'connect' && <p className="text-[11px] text-slate-500 text-center">If Dosti Khata was asleep this can take up to a minute.</p>}
          {st?.connected && (
            <button type="button" onClick={() => { setEditing(false); setMsg({ text: '', type: '' }); }} className="w-full py-2 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100">
              Cancel
            </button>
          )}
        </form>
      )}

      <Msg msg={msg} />

      {st?.connected && !editing && (
        <div className="grid grid-cols-3 gap-2">
          <button type="button" onClick={test} disabled={!!busy || st.viaServer} title={st.viaServer ? 'Paste your key with "Change key" to manage it here' : ''}
            className="py-2 rounded-xl text-[11px] font-semibold border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-50 flex items-center justify-center gap-1">
            {busy === 'test' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />} Test
          </button>
          <button type="button" onClick={() => { setEditing(true); setMsg({ text: '', type: '' }); }} disabled={!!busy}
            className="py-2 rounded-xl text-[11px] font-semibold border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-50 flex items-center justify-center gap-1">
            <KeyRound className="w-3.5 h-3.5" /> Change key
          </button>
          <button type="button" onClick={disconnect} disabled={!!busy}
            className="py-2 rounded-xl text-[11px] font-semibold border border-red-200 text-red-600 hover:bg-red-50 disabled:opacity-50 flex items-center justify-center gap-1">
            {busy === 'off' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Unplug className="w-3.5 h-3.5" />} Disconnect
          </button>
        </div>
      )}

      <p className="text-[10.5px] leading-relaxed text-slate-400 flex items-start gap-1.5">
        <ShieldCheck className="w-3.5 h-3.5 shrink-0 mt-0.5" />
        Only your own payouts are added, from when you connect: each payout, and a reverse if one is taken back. Your key is stored encrypted and is never shown again.
      </p>
    </div>
  );
}

export default function ProfileModal({ user, onClose }) {
  const [view, setView] = useState('home'); // home | dosti
  const [st, setSt] = useState(null);
  const [loadErr, setLoadErr] = useState('');
  const load = useCallback(() => {
    setLoadErr('');
    api('GET').then(setSt).catch((e) => setLoadErr(e.message));
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[70] bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4" onClick={onClose}>
      <div className="bg-white rounded-t-3xl sm:rounded-3xl p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] w-full sm:max-w-md shadow-2xl border border-slate-200 animate-scale-up max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-5">
          {view === 'home' ? (
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-11 h-11 rounded-full bg-slate-900 text-white flex items-center justify-center font-bold text-base shrink-0">
                {user?.name?.charAt(0).toUpperCase() || 'U'}
              </div>
              <div className="min-w-0">
                <h3 className="font-bold text-slate-900 text-base truncate">{user?.name}</h3>
                <p className="text-[11px] text-slate-400 truncate">@{user?.username}</p>
              </div>
            </div>
          ) : (
            <button onClick={() => setView('home')} className="flex items-center gap-1 text-sm font-bold text-slate-900 -ml-1">
              <ChevronLeft className="w-5 h-5" /> Dosti Khata
            </button>
          )}
          <button onClick={onClose} className="p-1 rounded-lg text-slate-400 hover:text-slate-600" aria-label="Close">
            <X className="w-5 h-5" />
          </button>
        </div>

        {view === 'home' && (
          <>
            <p className="text-[11px] font-bold uppercase tracking-wide text-slate-400 mb-2 flex items-center gap-1.5"><Plug className="w-3.5 h-3.5" /> Connectors</p>
            <button
              type="button"
              onClick={() => setView('dosti')}
              className="w-full flex items-center gap-3 p-3.5 rounded-2xl border border-slate-200 hover:border-slate-300 hover:shadow-sm transition-all text-left group"
            >
              <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-emerald-600 to-teal-700 text-white flex items-center justify-center shadow-sm shrink-0">
                <BookOpenCheck className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <p className="text-sm font-bold text-slate-900">Dosti Khata</p>
                  {st && <StatusPill connected={st.connected} />}
                </div>
                <p className="text-[11px] text-slate-500 leading-snug">Expense tracker. Your payouts are added to it automatically.</p>
              </div>
              <ChevronRight className="w-4 h-4 text-slate-400 group-hover:translate-x-0.5 transition-transform" />
            </button>
            {loadErr && <div className="mt-3"><Msg msg={{ text: loadErr, type: 'error' }} /></div>}
          </>
        )}

        {view === 'dosti' && (st ? <DostiKhataPanel st={st} onState={(r) => setSt((o) => ({ ...o, ...r }))} /> : (
          <div className="py-10 flex justify-center">{loadErr ? <Msg msg={{ text: loadErr, type: 'error' }} /> : <Loader2 className="w-6 h-6 animate-spin text-slate-400" />}</div>
        ))}
      </div>
    </div>
  );
}
