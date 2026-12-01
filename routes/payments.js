const router = require('express').Router();
const crypto = require('crypto');
const db = require('../db');
const { auth } = require('../middleware');
const { httpErr, getSettings, addWallet } = require('../lib');
const configured = () => !!(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
router.use(auth);

router.post('/create', async (req, res) => {
  if (req.user.is_guest) throw httpErr(403, 'Please create a free account (email + password) before recharging');
  if (!configured()) throw httpErr(503, 'Online payment is not set up yet (Razorpay test keys missing in .env)');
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
  if (!configured()) throw httpErr(503, 'Online payment is not configured');
  const { razorpay_order_id: oid, razorpay_payment_id: pid, razorpay_signature: sig } = req.body;
  const pay = db.prepare('SELECT * FROM payments WHERE razorpay_order_id=? AND user_id=?').get(String(oid || ''), req.user.id);
  if (!pay) throw httpErr(404, 'Payment record not found');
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
