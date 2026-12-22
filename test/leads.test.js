import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, addUser } from './helpers.js';
import { createApp } from '../server/app.js';
import { createMailer } from '../server/lib/mailer.js';

test('health check responds', async () => {
  const t = await startTestServer();
  const res = await t.request('/api/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true });
  await t.close();
});

test('enquiry form creates a lead and sends a thank-you email', async () => {
  const t = await startTestServer();
  const res = await t.request('/api/leads', {
    method: 'POST',
    body: { name: 'Test Person', email: 'test@mail.example', message: 'Hello' },
  });
  assert.equal(res.status, 201);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
  await t.close();
});

test('enquiry form rejects a missing email', async () => {
  const t = await startTestServer();
  const res = await t.request('/api/leads', { method: 'POST', body: { name: 'A', message: 'Hi' } });
  assert.equal(res.status, 400);
  await t.close();
});

test('admin can list leads', async () => {
  const t = await startTestServer();
  addUser(t.db, { id: 1, role: 'admin', team: 'sales' });
  await t.request('/api/leads', { method: 'POST', body: { name: 'A', email: 'a@mail.example', message: 'Hi' } });
  const res = await t.request('/api/leads', { userId: 1 });
  assert.equal(res.status, 200);
  assert.equal(res.body.length, 1);
  await t.close();
});

test('digest includes late-night leads between 00:00 and 05:30 IST', async () => {
  // Digest runs at 9:00 AM IST on 2026-12-22 and should cover all of 2026-12-21 IST.
  const t = await startTestServer({ clock: () => new Date('2026-12-22T09:00:00+05:30') });
  try {
    // 1:00 AM IST on 2026-12-21 is 19:30 UTC on 2026-12-20.
    t.db
      .prepare('INSERT INTO leads (name, email, message, team, created_at) VALUES (?, ?, ?, ?, ?)')
      .run('Night Owl', 'night@mail.example', 'Late enquiry', 'sales', '2026-12-20T19:30:00.000Z');

    const res = await t.request('/api/internal/digest', { method: 'POST' });
    assert.equal(res.status, 200);
    assert.equal(res.body.date, '2026-12-21');
    assert.equal(res.body.count, 1);
    assert.equal(res.body.leads[0].name, 'Night Owl');
  } finally {
    await t.close();
  }
});

test('leads today counter persists across app instances', async () => {
  const t = await startTestServer();
  let server2;
  try {
    const postRes = await t.request('/api/leads', {
      method: 'POST',
      body: { name: 'Counter Lead', email: 'counter@mail.example', message: 'Hello' },
    });
    assert.equal(postRes.status, 201);

    // Simulate another Lambda instance sharing the same database.
    const app2 = createApp({ db: t.db, mailer: createMailer(t.db, { delayMs: 5 }) });
    server2 = await new Promise((resolve) => {
      const s = app2.listen(0, () => resolve(s));
    });
    const res = await fetch(`http://127.0.0.1:${server2.address().port}/api/stats`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.leadsToday, 1);
  } finally {
    if (server2) await new Promise((resolve) => server2.close(resolve));
    await t.close();
  }
});
