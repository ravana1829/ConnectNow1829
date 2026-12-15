const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { processPaymentEvent } = require('../lib/payment-events');

function createDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE users(id INTEGER PRIMARY KEY, diamonds_paid INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE payments(
      id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, amount INTEGER NOT NULL, diamonds INTEGER NOT NULL,
      razorpay_order_id TEXT UNIQUE, razorpay_payment_id TEXT UNIQUE, status TEXT NOT NULL DEFAULT 'created', paid_at TEXT
    );
    CREATE TABLE payment_events(
      id INTEGER PRIMARY KEY, event_id TEXT UNIQUE, razorpay_payment_id TEXT, razorpay_order_id TEXT,
      event_type TEXT NOT NULL, received_at TEXT NOT NULL DEFAULT (datetime('now')), processed INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE wallet_tx(user_id INTEGER, amount INTEGER, kind TEXT, ref TEXT);
  `);
  db.transaction = (fn) => (...args) => {
    db.exec('BEGIN');
    try { const result = fn(...args); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  const addWallet = (userId, { paid = 0 }, kind, reason, ref) => {
    db.prepare('UPDATE users SET diamonds_paid=diamonds_paid+? WHERE id=?').run(paid, userId);
    db.prepare('INSERT INTO wallet_tx(user_id,amount,kind,ref) VALUES(?,?,?,?)').run(userId, paid, kind, ref);
  };
  return { db, addWallet };
}

function capturedEvent(id = 'evt_capture_1', overrides = {}) {
  return {
    id,
    event: 'payment.captured',
    payload: { payment: { entity: {
      id: 'pay_abc123', order_id: 'order_abc123', amount: 3000, currency: 'INR', status: 'captured',
      ...overrides
    } } }
  };
}

function run() {
  const { db, addWallet } = createDb();
  try {
    db.prepare('INSERT INTO users(id) VALUES(1)').run();
    db.prepare("INSERT INTO payments(user_id,amount,diamonds,razorpay_order_id) VALUES(1,30,100,'order_abc123')").run();

    assert.deepEqual(processPaymentEvent(db, addWallet, capturedEvent()), { ok: true });
    assert.deepEqual(processPaymentEvent(db, addWallet, capturedEvent()), { duplicate: true });
    assert.deepEqual(processPaymentEvent(db, addWallet, capturedEvent('evt_capture_2')), { ok: true });
    assert.equal(db.prepare('SELECT diamonds_paid FROM users WHERE id=1').get().diamonds_paid, 100);
    assert.equal(db.prepare('SELECT COUNT(*) count FROM wallet_tx').get().count, 1);
    assert.equal(db.prepare("SELECT status FROM payments WHERE razorpay_order_id='order_abc123'").get().status, 'paid');

    db.prepare("INSERT INTO payments(user_id,amount,diamonds,razorpay_order_id) VALUES(1,30,100,'order_bad_amount')").run();
    const invalid = processPaymentEvent(db, addWallet, {
      ...capturedEvent('evt_bad_amount'),
      payload: { payment: { entity: { ...capturedEvent().payload.payment.entity, order_id: 'order_bad_amount', amount: 2999 } } }
    });
    assert.equal(invalid.invalid, true);
    assert.equal(db.prepare("SELECT status FROM payments WHERE razorpay_order_id='order_bad_amount'").get().status, 'created');
    assert.equal(db.prepare('SELECT diamonds_paid FROM users WHERE id=1').get().diamonds_paid, 100);

    const refund = (id) => ({
      id,
      event: 'payment.refunded',
      payload: { payment: { entity: {
        id: 'pay_abc123', order_id: 'order_abc123', amount: 3000, amount_refunded: 3000, currency: 'INR', status: 'refunded'
      } } }
    });
    assert.deepEqual(processPaymentEvent(db, addWallet, refund('evt_refund_1')), { ok: true });
    assert.deepEqual(processPaymentEvent(db, addWallet, refund('evt_refund_2')), { ok: true });
    assert.equal(db.prepare('SELECT diamonds_paid FROM users WHERE id=1').get().diamonds_paid, 0);
    assert.equal(db.prepare('SELECT COUNT(*) count FROM wallet_tx WHERE kind=?').get('refund').count, 1);

    const retry = capturedEvent('evt_retry_pending');
    retry.payload.payment.entity.order_id = 'order_created_later';
    retry.payload.payment.entity.id = 'pay_retry123';
    assert.equal(processPaymentEvent(db, addWallet, retry).pending, true);
    db.prepare("INSERT INTO payments(user_id,amount,diamonds,razorpay_order_id) VALUES(1,30,100,'order_created_later')").run();
    assert.deepEqual(processPaymentEvent(db, addWallet, retry), { ok: true });
    assert.equal(db.prepare("SELECT status FROM payments WHERE razorpay_order_id='order_created_later'").get().status, 'paid');

    console.log('✅ Payment webhook regression tests: capture idempotency, amount validation, refund idempotency, and retry');
  } finally {
    db.close();
  }
}

module.exports = run;
