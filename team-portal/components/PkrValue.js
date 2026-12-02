'use client';

import { useEffect, useState } from 'react';

/**
 * "≈ Rs 1,23,456" under a USDT amount, at today's Binance P2P sell price (USDT → PKR).
 * One request is shared by every place on the screen and kept for 3 minutes.
 */
let shared = null; // { at, promise }
const KEEP_MS = 3 * 60 * 1000;

function loadRate() {
  if (shared && Date.now() - shared.at < KEEP_MS) return shared.promise;
  const promise = fetch('/api/rates/usdt-pkr', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)
    .then((json) => {
      if (!json || !(json.price > 0)) shared = null; // try again next time
      return json;
    });
  shared = { at: Date.now(), promise };
  return promise;
}

const rs = (n) => `Rs ${Math.round(Number(n) || 0).toLocaleString('en-PK')}`;
const time = (t) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

export default function PkrValue({ usdt, className = '' }) {
  const [rate, setRate] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    const get = () =>
      loadRate().then((json) => {
        if (!alive) return;
        if (json && json.price > 0) {
          setRate(json);
          setFailed(false);
        } else setFailed(true);
      });
    get();
    const timer = setInterval(get, KEEP_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  const value = Number(usdt) || 0;
  if (!rate) {
    return <p className={`text-[11px] opacity-70 ${className}`}>{failed ? 'PKR: Binance rate not available right now' : 'PKR: loading Binance rate…'}</p>;
  }
  return (
    <p className={`text-sm font-bold ${className}`}>
      ≈ {value < 0 ? '−' : ''}
      {rs(Math.abs(value) * rate.price)}
      <span className="text-[10px] font-medium opacity-70 ml-1.5">
        at Rs {rate.price.toFixed(2)} / USDT · Binance P2P sell · {time(rate.at)}
        {rate.stale ? ' (old rate)' : ''}
      </span>
    </p>
  );
}
