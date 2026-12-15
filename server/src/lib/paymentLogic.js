// ============================================================================
// lib/paymentLogic.js
// ============================================================================
// Pure, side-effect-free helpers pulled out of routes/payments.js so the
// "is this payment a conflict, and what should the resulting due/status be"
// logic can be unit tested without spinning up db.withTransaction. Behavior
// is unchanged from the inline version that used to live in payments.js —
// this is an extraction, not a rewrite (see BUSINESS_READINESS_ROADMAP.md
// Phase 5, part 1).
// ============================================================================

// Offline-first Phase 5 (client sync) note, carried over from payments.js:
// a queued payment can reach the server well after it was collected, so by
// sync time another payment for the same student may have already cleared
// the due to 0. Rather than guess which payment is "real" and silently
// double-book income, a payment against a student whose due is already <= 0
// is treated as a conflict that needs manual review (see
// POST /:id/resolve-flag in routes/payments.js).
function isPaymentConflict(currentDue) {
  return Number(currentDue || 0) <= 0;
}

// Given a due BEFORE this payment is applied (and assumed not a conflict —
// callers should check isPaymentConflict first), compute the due AFTER the
// payment and whether that clears the student's balance. Shared by both the
// normal payment path and the "confirm" branch of resolve-flag, which is
// exactly the same due-reduction math computed against the student's
// CURRENT due at confirmation time.
function computeDueAfterPayment(currentDue, payAmount) {
  const due = Number(currentDue || 0);
  const amount = Number(payAmount || 0);
  const newDue = Math.max(0, due - amount);
  const status = newDue === 0 || amount >= due ? "Completed" : "Partial";
  return { newDue, status };
}

// Full outcome for a brand-new payment: conflict check + due/status in one
// call, matching what POST / in routes/payments.js needs. `flagReason` is
// left to the caller (it's user-facing Bangla text that embeds the amount),
// this only returns whether a reason is needed.
function computePaymentOutcome(currentDue, payAmount) {
  const due = Number(currentDue || 0);
  if (isPaymentConflict(due)) {
    return { isConflict: true, newDue: due, status: "Flagged" };
  }
  const { newDue, status } = computeDueAfterPayment(due, payAmount);
  return { isConflict: false, newDue, status };
}

// A payment bigger than the student's CURRENT due (when due > 0). The due
// column is clamped at 0, so the excess would simply vanish from the books
// and a later delete/edit of that payment (which adds the FULL amount back to
// due) would leave the student owing MORE than before. Refusing it up front
// keeps every payment exactly reversible. (due <= 0 is handled separately as
// a conflict, see isPaymentConflict.)
function isOverpayment(currentDue, payAmount) {
  const due = Number(currentDue || 0);
  return due > 0 && Number(payAmount || 0) > due;
}

function overpaymentMessage(currentDue) {
  return `পরিমাণ বকেয়ার (৳${Number(currentDue || 0)}) চেয়ে বেশি হতে পারবে না। বকেয়া পর্যন্ত পরিমাণ দিন।`;
}

// Error carrying an HTTP status, thrown from inside db.withTransaction so the
// transaction rolls back, then turned into a normal JSON response by the route.
function httpError(status, message) {
  return Object.assign(new Error(message), { httpStatus: status });
}

// The collection day sent by a fee that was queued offline. Anything that is
// not a real day within the last 90 (wrong phone clock, crafted request) is
// booked as today instead — the money is never refused over its date.
const MAX_BACKDATE_DAYS = 90;

function queuedPaymentDate(requested, today) {
  if (typeof requested !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(requested)) return today;
  const time = Date.parse(`${requested}T00:00:00Z`);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== requested) return today;
  const ageDays = (Date.parse(`${today}T00:00:00Z`) - time) / 86_400_000;
  return ageDays >= 0 && ageDays <= MAX_BACKDATE_DAYS ? requested : today;
}

module.exports = {
  isPaymentConflict,
  computeDueAfterPayment,
  computePaymentOutcome,
  isOverpayment,
  overpaymentMessage,
  httpError,
  queuedPaymentDate,
};
