import { NextResponse } from 'next/server';
import { getAuthSession } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/**
 * GET /api/rates/usdt-pkr — today's USDT → PKR rate from Binance P2P "Sell" (USDT/PKR), the way
 * the Binance app shows it: verified merchant ads, promoted ads left out. The rate is the middle
 * one of the top 3 prices, so one odd ad cannot move it. Display only: it never changes a
 * balance. Kept for 3 minutes so Binance is not asked on every screen.
 */
const HOSTS = ['https://p2p.binance.com', 'https://www.binance.com'];
const KEEP_MS = 3 * 60 * 1000;
const TOP = 3;
let cached = null; // { price, at, ads }

async function searchAds(host, publisherType) {
  const res = await fetch(`${host}/bapi/c2c/v2/friendly/c2c/adv/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      asset: 'USDT',
      fiat: 'PKR',
      tradeType: 'SELL',
      page: 1,
      rows: 10,
      payTypes: [],
      countries: [],
      publisherType,
      proMerchantAds: false,
      shieldMerchantAds: false,
      filterType: 'all',
      periods: [],
      additionalKycVerifyFilter: 0,
      classifies: ['mass', 'profession', 'fiat_trade'],
      tradedWith: false,
      followed: false,
    }),
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Binance ${res.status}`);
  const json = await res.json();
  return (json?.data || [])
    .filter((x) => !x?.privilegeType) // promoted ads are left out
    .map((x) => Number(x?.adv?.price))
    .filter((p) => Number.isFinite(p) && p > 0);
}

async function fromBinance(host) {
  let prices = await searchAds(host, 'merchant');
  if (prices.length === 0) prices = await searchAds(host, null); // no merchant ads: all ads
  if (prices.length === 0) throw new Error('Binance sent no prices');
  const top = prices.slice(0, TOP).sort((a, b) => a - b);
  return { price: top[Math.floor(top.length / 2)], ads: prices.length };
}

export async function GET(req) {
  const session = await getAuthSession(req);
  if (!session) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });

  if (cached && Date.now() - cached.at < KEEP_MS) return NextResponse.json({ ...cached, source: 'Binance P2P · Sell' });

  let lastError = null;
  for (const host of HOSTS) {
    try {
      const out = await fromBinance(host);
      cached = { price: out.price, at: Date.now(), ads: out.ads };
      return NextResponse.json({ ...cached, source: 'Binance P2P · Sell' });
    } catch (err) {
      lastError = err;
    }
  }
  console.error('USDT/PKR rate error:', lastError?.message || lastError);
  // an older rate is better than none, but say how old it is
  if (cached) return NextResponse.json({ ...cached, stale: true, source: 'Binance P2P · Sell' });
  return NextResponse.json({ message: 'The Binance rate could not be loaded right now' }, { status: 503 });
}
