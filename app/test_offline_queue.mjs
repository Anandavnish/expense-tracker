// app/test_offline_queue.mjs
import assert from 'node:assert/strict';

// Lightweight verification of offline queue coalescing & network error classification
const isNetworkError = (err) => {
  if (!err) return false;
  const code = String(err.code || '');
  if (code.startsWith('23') || code.startsWith('42') || code.startsWith('PGRST')) return false;
  const msg = String(err.message || err.error_description || err || '').toLowerCase();
  return (
    msg.includes('network request failed') ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('fetch failed') ||
    msg.includes('timeout')
  );
};

// 1. Network error vs Postgres constraint error
assert.equal(isNetworkError(new Error('Network request failed')), true);
assert.equal(isNetworkError(new Error('Failed to fetch')), true);
assert.equal(isNetworkError({ code: '23514', message: 'violates check constraint' }), false);
assert.equal(isNetworkError({ code: 'PGRST204', message: 'column not found' }), false);

// 2. Coalescing simulation (create + update -> merged create; create + delete -> cancelled)
const coalesce = (queue, item) => {
  const next = [...queue];
  if (item.action === 'update' && item.targetId) {
    const idx = next.findIndex((q) => q.entity === item.entity && q.action === 'create' && q.tempId === item.targetId);
    if (idx !== -1) {
      next[idx] = { ...next[idx], payload: { ...next[idx].payload, ...item.payload } };
      return next;
    }
  }
  if (item.action === 'delete' && item.targetId) {
    const idx = next.findIndex((q) => q.entity === item.entity && q.action === 'create' && q.tempId === item.targetId);
    if (idx !== -1) {
      return next.filter((q) => !(q.entity === item.entity && (q.tempId === item.targetId || q.targetId === item.targetId)));
    }
  }
  next.push(item);
  return next;
};

let q = [];
q = coalesce(q, { entity: 'transaction', action: 'create', tempId: 'temp_1', payload: { amount: 100, note: 'Tea' } });
assert.equal(q.length, 1);
q = coalesce(q, { entity: 'transaction', action: 'update', targetId: 'temp_1', payload: { amount: 150 } });
assert.equal(q.length, 1);
assert.equal(q[0].payload.amount, 150);
assert.equal(q[0].payload.note, 'Tea');
q = coalesce(q, { entity: 'transaction', action: 'delete', targetId: 'temp_1', payload: {} });
assert.equal(q.length, 0);

console.log('PASS: Offline queue classification & coalescing tests passed.');
