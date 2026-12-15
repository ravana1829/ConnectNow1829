const router = require('express').Router();
const crypto = require('crypto');
const express = require('express');
const db = require('../db');
const { auth } = require('../middleware');
const { httpErr, getSettings, addWallet } = require('../lib');
const { processPaymentEvent } = require('../lib/payment-events');

function paymentMode() {
  const key = process.env.RAZORPAY_KEY_ID || '';
  if (key.startsWith('rzp_live_')) return 'live-blocked';
  if (process.env.PAYMENTS_LIVE_ENABLED === 'true') return 'live-blocked';
  if (key.startsWith('rzp_test_') && process.env.RAZORPAY_KEY_SECRET) return 'test';
  return 'disabled';
}
const configured = () => paymentMode() === 'test';

// Razorpay sends signed webhooks before/without the browser callback.
router.post('/webhook', express.raw({ type: 'application/json', limit: '50kb' }), (req, res) => {
  if (!configured()) return res.status(503).json({ ok: false, error: 'Payment webhooks disabled' });
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret) return res.status(503).json({ ok: false, error: 'Webhook secret not configured' });
  const signature = String(req.headers['x-razorpay-signature'] || '');
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
  const expected = crypto.createHmac('sha256', secret).update(raw).digest('hex');
  const a = Buffer.from(expected), b = Buffer.from(signature);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(400).json({ ok: false });
  let event;
  try { event = JSON.parse(raw.toString('utf8')); } catch { return res.status(400).json({ ok: false }); }
  const result = processPaymentEvent(db, addWallet, event);
  if (result.invalid) return res.status(400).json({ ok: false });
  // Keep the event unprocessed so Razorpay retries if local order persistence
  // raced delivery; duplicate deliveries can resume pending events.
  if (result.pending) return res.status(503).json({ ok: false, pending: true });
  res.json({ ok: true });
});

router.use(express.json({ limit: '50kb' }));
router.use(auth);

router.post('/create', async (req, res) => {
  if (req.user.is_guest) throw httpErr(403, 'Please create a free account (email + password) before recharging');
  if (!configured()) throw httpErr(503, 'Online payment is disabled. Only Razorpay test keys are permitted unless an authorized human explicitly enables a future live launch.');
  const pack = getSettings().packs.find((p) => p.id === req.body.packId);
  if (!pack) throw httpErr(400, 'Invalid pack');
  const r = await fetch('https://api.razorpay.com/v1/orders', { method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString('base64') },
    body: JSON.stringify({ amount: pack.price * 100, currency: 'INR', receipt: `cn-${req.user.id}-${Date.now()}`.slice(0, 40) }) });
  const d = await r.json();
  if (!r.ok) throw httpErr(502, 'Payment gateway error: ' + ((d.error && d.error.description) || 'unknown'));
  db.prepare('INSERT INTO payments(user_id,pack_id,amount,diamonds,razorpay_order_id) VALUES(?,?,?,?,?)').run(req.user.id, pack.id, pack.price, pack.diamonds, d.id);
  res.json({ key_id: process.env.RAZORPAY_KEY_ID, razorpay_order_id: d.id, amount: d.amount, description: `${pack.name}: ${pack.diamonds} Diamonds` });
});

// Diamonds are added ONLY after the Razorpay signature is verified (and only once per payment).
router.post('/verify', (req, res) => {
  if (!configured()) throw httpErr(503, 'Online payment is disabled. Live payments require separate authorized human approval.');
  const { razorpay_order_id: oid, razorpay_payment_id: pid, razorpay_signature: sig } = req.body;
  const pay = db.prepare('SELECT * FROM payments WHERE razorpay_order_id=? AND user_id=?').get(String(oid || ''), req.user.id);
  if (!pay) throw httpErr(404, 'Payment record not found');
  if (String(pid || '').length < 3) throw httpErr(400, 'Invalid payment ID');
  const used = db.prepare('SELECT id,user_id FROM payments WHERE razorpay_payment_id=?').get(String(pid));
  if (used && used.id !== pay.id) throw httpErr(400, 'Payment ID is already linked to another order');
  const expected = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(`${oid}|${pid}`).digest('hex');
  const a = Buffer.from(expected), b = Buffer.from(String(sig || ''));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw httpErr(400, 'Payment verification failed');
  const done = db.transaction(() => {
    const r = db.prepare("UPDATE payments SET status='paid', razorpay_payment_id=?, paid_at=datetime('now') WHERE id=? AND status='created'").run(String(pid), pay.id);
    if (!r.changes) return false;
    addWallet(req.user.id, { paid: pay.diamonds }, 'recharge', `Recharge ₹${pay.amount}`, String(pid));
    return true;
  })();
  res.json({ ok: true, alreadyDone: !done, diamonds: pay.diamonds });
});
module.exports = router;
