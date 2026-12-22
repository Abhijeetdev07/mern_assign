import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startTestServer, addUser } from './helpers.js';
import { openDb, migrate } from '../server/db.js';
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

test('GET /api/leads avoids N+1 queries and returns owner_name and notes_count', async () => {
  const t = await startTestServer();
  try {
    addUser(t.db, { id: 1, role: 'admin', team: 'sales' });

    for (let i = 0; i < 10; i++) {
      const result = t.db
        .prepare('INSERT INTO leads (name, email, message, team, owner_id) VALUES (?, ?, ?, ?, ?)')
        .run(`Lead ${i}`, `lead${i}@mail.example`, 'Hello', 'sales', i % 2 === 0 ? 1 : null);
      if (i % 2 === 0) {
        t.db
          .prepare('INSERT INTO notes (lead_id, author_id, body, content) VALUES (?, ?, ?, ?)')
          .run(result.lastInsertRowid, 1, 'Note 1', 'Note 1');
      }
    }

    // Count how many SQL statements are prepared during GET /api/leads.
    let queryCount = 0;
    const originalPrepare = t.db.prepare.bind(t.db);
    t.db.prepare = (sql) => {
      queryCount += 1;
      return originalPrepare(sql);
    };

    const res = await t.request('/api/leads', { userId: 1 });
    assert.equal(res.status, 200);
    assert.equal(res.body.length, 10);
    // 1 query for requireUser + 1 query for all leads (no per-lead N+1 queries).
    assert.ok(queryCount <= 2, `Expected at most 2 queries, got ${queryCount}`);

    const withOwner = res.body.find((l) => l.owner_id === 1);
    const withoutOwner = res.body.find((l) => l.owner_id === null);
    assert.equal(withOwner.owner_name, 'User 1');
    assert.equal(withOwner.notes_count, 1);
    assert.equal(withoutOwner.owner_name, null);
    assert.equal(withoutOwner.notes_count, 0);
  } finally {
    await t.close();
  }
});

test('sales manager only sees sales leads and cannot access accounts leads', async () => {
  const t = await startTestServer();
  try {
    addUser(t.db, { id: 2, role: 'manager', team: 'sales' });

    const salesRes = await t.request('/api/leads', {
      method: 'POST',
      body: { name: 'Sales Lead', email: 'sales@mail.example', message: 'Quote', team: 'sales' },
    });
    const accountsRes = await t.request('/api/leads', {
      method: 'POST',
      body: { name: 'Accounts Lead', email: 'acc@mail.example', message: 'Invoice', team: 'accounts' },
    });
    assert.equal(salesRes.status, 201);
    assert.equal(accountsRes.status, 201);

    const listRes = await t.request('/api/leads', { userId: 2 });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.length, 1);
    assert.equal(listRes.body[0].team, 'sales');

    const detailRes = await t.request(`/api/leads/${accountsRes.body.id}`, { userId: 2 });
    assert.equal(detailRes.status, 404);

    const noteRes = await t.request(`/api/leads/${accountsRes.body.id}/notes`, {
      method: 'POST',
      userId: 2,
      body: { text: 'Should not be allowed' },
    });
    assert.equal(noteRes.status, 404);
  } finally {
    await t.close();
  }
});

test('migration 004 backfills empty note content from body', async () => {
  const db = openDb(':memory:');
  // Simulate a production database where migrations 001 to 003 already ran.
  db.exec('CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  const preMigrations = ['001_init.sql', '002_notes.sql', '003_notes_content.sql'];
  for (const file of preMigrations) {
    db.exec(readFileSync(new URL(`../server/migrations/${file}`, import.meta.url), 'utf8'));
    db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(file, '2026-12-19T00:00:00.000Z');
  }

  addUser(db, { id: 1, role: 'admin', team: 'sales' });
  const lead = db
    .prepare('INSERT INTO leads (name, email, message, team) VALUES (?, ?, ?, ?)')
    .run('Note Lead', 'note@mail.example', 'Hello', 'sales');
  db.prepare('INSERT INTO notes (lead_id, author_id, body) VALUES (?, ?, ?)').run(
    lead.lastInsertRowid,
    1,
    'Called the client',
  );

  // Run pending migrations (should apply 004 and backfill content from body).
  migrate(db);

  const app = createApp({ db, mailer: createMailer(db, { delayMs: 5 }) });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/leads/${lead.lastInsertRowid}`, {
      headers: { 'x-user-id': '1' },
    });
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.notes.length, 1);
    assert.equal(body.notes[0].text, 'Called the client');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('duplicate submission_id creates only one lead and one thank-you email', async () => {
  const t = await startTestServer();
  try {
    const payload = {
      name: 'Double Tap',
      email: 'double@mail.example',
      message: 'Please call me',
      submission_id: 'sub-12345',
    };

    // Simulate a user tapping Send twice on a slow connection.
    const [res1, res2] = await Promise.all([
      t.request('/api/leads', { method: 'POST', body: payload }),
      t.request('/api/leads', { method: 'POST', body: payload }),
    ]);

    assert.ok(res1.status === 200 || res1.status === 201);
    assert.ok(res2.status === 200 || res2.status === 201);
    assert.equal(res1.body.id, res2.body.id);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
  } finally {
    await t.close();
  }
});
