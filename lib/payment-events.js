// Apply authenticated Razorpay webhooks atomically. The caller verifies the
// signature over the untouched request body before passing the parsed event.
function processPaymentEvent(db, addWallet, event) {
  const eventId = String(event.id || '');
  const eventType = String(event.event || '');
  const payload = event.payload || {};
  const payment = payload.payment && payload.payment.entity;
  const refund = payload.refund && payload.refund.entity;
  if (!eventId || (!payment && !refund)) return { invalid: true };

  return db.transaction(() => {
    let record = db.prepare('SELECT * FROM payment_events WHERE event_id=?').get(eventId);
    if (record && record.processed) return { duplicate: true };
    if (!record) {
      db.prepare(`INSERT INTO payment_events(event_id,razorpay_payment_id,razorpay_order_id,event_type)
        VALUES(?,?,?,?)`).run(
        eventId,
        String((payment && payment.id) || (refund && refund.payment_id) || ''),
        String((payment && payment.order_id) || ''),
        eventType
      );
    }

    let outcome = { ok: true };
    if (['payment.captured', 'order.paid'].includes(eventType)) {
      const oid = String((payment && payment.order_id) || '');
      const pid = String((payment && payment.id) || '');
      const pay = oid && db.prepare('SELECT * FROM payments WHERE razorpay_order_id=?').get(oid);
      if (!pay) return { ok: true, pending: true };

      const amount = Number(payment.amount);
      if (!pid || !Number.isSafeInteger(amount) || amount !== pay.amount * 100 ||
          payment.currency !== 'INR' || payment.status !== 'captured') {
        outcome = { ok: false, invalid: true };
      } else {
        const linked = db.prepare('SELECT id FROM payments WHERE razorpay_payment_id=?').get(pid);
        if (linked && linked.id !== pay.id) {
          outcome = { ok: false, invalid: true };
        } else if (pay.status === 'created') {
          const updated = db.prepare(`UPDATE payments SET status='paid', razorpay_payment_id=?,
            paid_at=COALESCE(paid_at,datetime('now'))
            WHERE id=? AND status='created' AND (razorpay_payment_id IS NULL OR razorpay_payment_id=?)`)
            .run(pid, pay.id, pid);
          if (updated.changes) addWallet(pay.user_id, { paid: pay.diamonds }, 'recharge', `Recharge ₹${pay.amount}`, pid);
        }
      }
    } else if (['payment.refunded', 'refund.processed'].includes(eventType)) {
      const pid = String((payment && payment.id) || (refund && refund.payment_id) || '');
      const pay = pid && db.prepare('SELECT * FROM payments WHERE razorpay_payment_id=?').get(pid);
      if (!pay) return { ok: true, pending: true };

      const refundAmount = Number((refund && refund.amount) ??
        (payment && payment.status === 'refunded' ? payment.amount_refunded : NaN));
      const currency = (refund && refund.currency) || (payment && payment.currency);
      if (!Number.isSafeInteger(refundAmount) || refundAmount !== pay.amount * 100 || currency !== 'INR') {
        outcome = { ok: false, invalid: true };
      } else if (pay.status === 'paid') {
        const updated = db.prepare("UPDATE payments SET status='refunded' WHERE id=? AND status='paid'").run(pay.id);
        if (updated.changes) {
          // Purchased Diamonds may already have been spent. Never create a
          // negative wallet balance; reverse only the remaining paid balance.
          const wallet = db.prepare('SELECT diamonds_paid FROM users WHERE id=?').get(pay.user_id);
          const debit = Math.min(Math.max(0, wallet ? wallet.diamonds_paid : 0), pay.diamonds);
          if (debit) addWallet(pay.user_id, { paid: -debit }, 'refund', `Refund ₹${pay.amount}`, pid);
        }
      }
    }

    db.prepare('UPDATE payment_events SET processed=1 WHERE event_id=?').run(eventId);
    return outcome;
  })();
}

module.exports = { processPaymentEvent };
