import { NextResponse } from 'next/server';
import { getAuthSession } from '@/lib/auth';
import DostiLink from '@/lib/models/DostiLink';
import { DK_KEY_RE, checkDostiKey, sealKey, openSavedKey, hashKey, hasServerLink, dostiStats, resendFailed } from '@/lib/utils/dostiKhata';

export const dynamic = 'force-dynamic';
export const maxDuration = 60; // a sleeping Dosti Khata server can take ~50 s to wake up

/**
 * Profile → Connectors → Dosti Khata (every person, only for himself)
 *   GET     status: connected?, key ending, when verified, what happened to his payouts
 *   POST    { key }          check the key with Dosti Khata ("test", nothing saved there), then connect
 *           { action:'test' } check the saved key again
 *   DELETE  disconnect (nothing is sent for him any more)
 * The key is stored encrypted and never sent back; only its last 4 characters.
 */

// a few tries per person (each try calls Dosti Khata)
function tooMany(id) {
  const m = (globalThis.__dkConnectTries ||= new Map());
  const now = Date.now();
  const t = m.get(id);
  if (!t || now - t.at > 10 * 60 * 1000) { m.set(id, { n: 1, at: now }); return false; }
  t.n += 1;
  return t.n > 10;
}

async function status(userId) {
  const link = await DostiLink.findOne({ userId }).select('-keyEnc -keyHash').lean();
  const serverHint = !link ? hasServerLink(userId) : '';
  const connected = Boolean((link && !link.off && link.hint) || serverHint);
  return {
    connected,
    hint: link && !link.off ? link.hint : serverHint,
    connectedAt: link && !link.off ? link.connectedAt : null,
    verifiedAt: link && !link.off ? link.verifiedAt : null,
    viaServer: Boolean(serverHint),
    stats: await dostiStats(userId),
  };
}

export async function GET(req) {
  try {
    const session = await getAuthSession(req);
    if (!session) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    return NextResponse.json(await status(session._id), { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('Dosti Khata status error:', err?.message || err);
    return NextResponse.json({ message: 'Could not load the connection' }, { status: 500 });
  }
}

export async function POST(req) {
  try {
    const session = await getAuthSession(req);
    if (!session) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    const userId = session._id;
    if (tooMany(String(userId))) return NextResponse.json({ message: 'Too many tries. Wait 10 minutes and try again.' }, { status: 429 });
    const body = await req.json().catch(() => ({}));

    // Check the saved key again
    if (body?.action === 'test') {
      const link = await DostiLink.findOne({ userId }).lean();
      if (!link || link.off || !link.keyEnc) return NextResponse.json({ message: 'Connect first: paste your key.' }, { status: 400 });
      const key = openSavedKey(link.keyEnc);
      if (!DK_KEY_RE.test(key)) return NextResponse.json({ message: 'The saved key could not be read. Paste your key again.' }, { status: 400 });
      const check = await checkDostiKey(key, userId);
      if (!check.ok) return NextResponse.json({ message: check.error }, { status: 400 });
      await DostiLink.updateOne({ userId }, { $set: { verifiedAt: new Date() } });
      return NextResponse.json({ message: 'Connection works ✓', ...(await status(userId)) });
    }

    const key = String(body?.key || '').trim();
    if (!DK_KEY_RE.test(key)) {
      return NextResponse.json({ message: 'This does not look like a Dosti Khata key. It starts with dk_ and has 51 characters. Copy it again from Dosti Khata → More → Business payout.' }, { status: 400 });
    }
    const keyHash = hashKey(key);
    const taken = await DostiLink.findOne({ keyHash, userId: { $ne: userId } }).select('_id').lean();
    if (taken) return NextResponse.json({ message: 'This key is already connected to another account. Make your own key in your own Dosti Khata.' }, { status: 409 });

    const check = await checkDostiKey(key, userId);
    if (!check.ok) return NextResponse.json({ message: check.error }, { status: 400 });

    const now = new Date();
    await DostiLink.updateOne(
      { userId },
      { $set: { keyEnc: sealKey(key), keyHash, hint: key.slice(-4), off: false, connectedAt: now, verifiedAt: now } },
      { upsert: true }
    );
    await resendFailed(userId); // payouts that failed only because of an old / wrong key go again
    return NextResponse.json({ message: 'Connected ✓ Your next payouts will be added to Dosti Khata automatically.', ...(await status(userId)) });
  } catch (err) {
    if (err?.code === 11000) return NextResponse.json({ message: 'This key is already connected to another account.' }, { status: 409 });
    console.error('Dosti Khata connect error:', err?.message || err);
    return NextResponse.json({ message: 'Could not connect. Please try again.' }, { status: 500 });
  }
}

export async function DELETE(req) {
  try {
    const session = await getAuthSession(req);
    if (!session) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    // keep a small "off" record: an older server-side link for him is switched off too
    await DostiLink.updateOne(
      { userId: session._id },
      { $set: { keyEnc: '', hint: '', off: true, connectedAt: null, verifiedAt: null }, $unset: { keyHash: 1 } },
      { upsert: true }
    );
    return NextResponse.json({ message: 'Disconnected. Payouts are no longer sent to Dosti Khata.', ...(await status(session._id)) });
  } catch (err) {
    console.error('Dosti Khata disconnect error:', err?.message || err);
    return NextResponse.json({ message: 'Could not disconnect. Please try again.' }, { status: 500 });
  }
}
