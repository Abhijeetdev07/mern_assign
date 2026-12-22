# Incident Reports

## 1. Late-night leads missing from the morning summary

**Reported symptom:**  
"Leads that come in late at night are missing from the next morning's summary."

**How it was found:**  
Inspected `digestWindow()` in `server/lib/digest.js`, which computes the `start` and `end` timestamps for yesterday's IST window before querying `leads` by `created_at` (stored as UTC ISO-8601 strings).

**Root cause:**  
`start` was constructed without a timezone offset:
```js
const start = new Date(`${ymd}T00:00:00`);
const end = new Date(`${ymd}T23:59:59.999+05:30`);
```
JavaScript parses an ISO date-time string without an offset using the **process's local timezone**. Even though the API runs on AWS Lambda in `ap-south-1` (Mumbai), Lambda's Node.js runtime defaults to `UTC`. As a result, `start` evaluated to `00:00:00 UTC` (**05:30 AM IST**), excluding any lead created between **00:00 and 05:29:59 IST**.

**Fix:**  
Added the explicit `+05:30` offset to `start` in `server/lib/digest.js`:
```js
const start = new Date(`${ymd}T00:00:00.000+05:30`);
```

**Verification:**  
Added a test (`digest includes late-night leads between 00:00 and 05:30 IST`) in `test/leads.test.js` that inserts a lead at `2026-12-20T19:30:00.000Z` (`01:00 AM IST` on `2026-12-21`) and calls `POST /api/internal/digest` at `09:00 AM IST` on `2026-12-22`. Running with `TZ=UTC` failed before the fix (`0 !== 1`) and passes after the fix (`5/5` tests passing).

# ----------------------------------------------------------------------

## 2. "Leads today" counter drops back to zero on the live site

**Reported symptom:**  
"The Leads today counter sometimes drops back to zero on the live site. It works fine on the developer's laptop."

**How it was found:**  
Inspected `GET /api/stats` and `POST /api/leads` in `server/app.js` alongside the production notes in `README.md` explaining that AWS Lambda runs multiple copies of the API and shuts down idle copies.

**Root cause:**  
`leadsToday` and `counterDay` were stored as in-memory variables inside `createApp()` in `server/app.js`:
```js
let leadsToday = 0;
let counterDay = clock().toDateString();
```
On a laptop, one Node process stays alive so the counter persists. On AWS Lambda, each new or cold-started instance starts with `leadsToday = 0`, and requests can be routed to any instance, causing the dashboard counter to drop to `0`.

**Fix:**  
Removed the in-memory `leadsToday` / `counterDay` variables from `server/app.js` and updated `GET /api/stats` to query SQLite (`SELECT COUNT(*) AS count FROM leads WHERE created_at >= ? AND created_at <= ?`) using today's IST (`+05:30`) date range.

**Verification:**  
Added a test (`leads today counter persists across app instances`) in `test/leads.test.js` that submits a lead to one `createApp` instance and queries `GET /api/stats` on a second `createApp` instance sharing the same database. It failed before the fix (`0 !== 1`) and passes after (`6/6` tests passing).

# ----------------------------------------------------------------------

## 3. Leads list takes several seconds to load

**Reported symptom:**  
"The leads list takes several seconds to load now that we have a few hundred leads."

**How it was found:**  
Inspected `GET /api/leads` in `server/app.js` alongside the production note in `README.md` stating that every hosted SQLite query is a ~10 ms network round trip.

**Root cause:**  
`GET /api/leads` had an N+1 query pattern: it ran 1 query to load all leads, and then inside `leads.map(...)` executed up to 2 additional SQLite queries per lead (`SELECT name FROM users WHERE id = ?` and `SELECT COUNT(*) AS count FROM notes WHERE lead_id = ?`). With 400 leads, a single page load triggered ~800 sequential database round trips (~8 seconds).

**Fix:**  
Replaced the per-lead queries in `server/app.js` with a single SQL query using `LEFT JOIN users`, `LEFT JOIN notes`, and `GROUP BY leads.id` to return `owner_name` and `notes_count` in one round trip.

**Verification:**  
Added a test (`GET /api/leads avoids N+1 queries and returns owner_name and notes_count`) in `test/leads.test.js` that inserts 10 leads with owners and notes and counts `db.prepare()` calls during `GET /api/leads`. It failed before the fix (`17` queries) and passes after (`<= 2` queries, `7/7` tests passing).

# ----------------------------------------------------------------------


## 4. Sales manager can see Accounts team leads

**Reported symptom:**  
"A sales manager says she can see leads that belong to the Accounts team."

**How it was found:**  
Inspected `leadScope(user)` in `server/lib/access.js` and the lead detail/note routes in `server/app.js`.

**Root cause:**  
1. In `server/lib/access.js`, `manager` was grouped with `admin` (`if (user.role === 'admin' || user.role === 'manager') return { where: '1 = 1', params: [] }`), giving managers unrestricted access to every team's leads instead of scoping them to `leads.team = ?`.
2. In `server/app.js`, `GET /api/leads/:id` and `POST /api/leads/:id/notes` queried `leads` by `id` without applying `leadScope(req.user)`.

**Fix:**  
1. Separated `manager` from `admin` in `server/lib/access.js` so `manager` returns `{ where: 'leads.team = ?', params: [user.team] }`.
2. Applied `leadScope(req.user)` to `GET /api/leads/:id` and `POST /api/leads/:id/notes` in `server/app.js`.

**Verification:**  
Added a test (`sales manager only sees sales leads and cannot access accounts leads`) in `test/leads.test.js` verifying that a `sales` manager only receives `sales` leads from `GET /api/leads` and gets `404` when requesting or posting a note to an `accounts` lead by ID. It failed before the fix (`2 !== 1`) and passes after (`8/8` tests passing).

## 5. Notes on every lead show up empty after the latest migration

**Reported symptom:**  
"After the latest database migration, the notes on every lead show up empty."

**How it was found:**  
Inspected `server/migrations/003_notes_content.sql` and `GET /api/leads/:id` in `server/app.js`.

**Root cause:**  
`server/migrations/003_notes_content.sql` added the `content` column (defaulting to `NULL` for all existing rows) and then ran:
```sql
UPDATE notes SET content = body WHERE content IS NOT NULL;
```
Because `content` was `NULL` on every existing row, the `WHERE content IS NOT NULL` condition matched 0 rows. `GET /api/leads/:id` then selected `notes.content AS text`, returning `null` for all existing notes. Since `003` has already been applied in production, `schema_migrations` prevents it from running again.

**Fix:**  
1. Added a new migration `server/migrations/004_backfill_notes_content.sql` (`UPDATE notes SET content = body WHERE content IS NULL;`) without modifying `003_notes_content.sql`.
2. Updated `GET /api/leads/:id` in `server/app.js` to select `COALESCE(notes.content, notes.body) AS text` as a fallback.
3. Updated `server/seed.js` to populate both `body` and `content` when seeding sample notes.

**Verification:**  
Added a test (`migration 004 backfills empty note content from body`) in `test/leads.test.js` that simulates a database with migrations `001`–`003` already applied and a note with `content = NULL`, runs `migrate(db)`, and verifies `GET /api/leads/:id` returns the note text. It failed before the fix (`null !== 'Called the client'`) and passes after (`9/9` tests passing).

## 6. Duplicate thank-you messages and duplicate leads on double-tap

**Reported symptom:**  
"Some people get our thank-you message twice, and their lead shows up twice in the list."

**How it was found:**  
Inspected `EnquiryForm.jsx`, `POST /api/leads` in `server/app.js`, and `leads.submission_id` in `server/migrations/001_init.sql`.

**Root cause:**  
1. `EnquiryForm.jsx` generated a `submission_id` per form submission, but did not disable the Send button while the request was in flight—allowing mobile users on slow connections to trigger concurrent `POST /api/leads` requests with the same `submission_id`.
2. `leads.submission_id` had no `UNIQUE` index in SQLite.
3. `POST /api/leads` ignored `submission_id` for deduplication and called `await mailer.send(...)` before inserting into `leads`, so concurrent requests both sent thank-you emails and inserted duplicate rows.

**Fix:**  
1. Added migration `server/migrations/005_unique_submission_id.sql` to create a partial unique index `idx_leads_submission_id` on `leads (submission_id) WHERE submission_id IS NOT NULL`.
2. Updated `POST /api/leads` in `server/app.js` to insert the lead first, catch `UNIQUE` constraint errors for duplicate `submission_id` values and return the existing lead's `id` without sending another email, and only call `mailer.send()` when a new lead row is inserted.
3. Updated `web/src/EnquiryForm.jsx` to track `submitting` state and disable the Send button while submitting.

**Verification:**  
Added a test (`duplicate submission_id creates only one lead and one thank-you email`) in `test/leads.test.js` that sends two concurrent `POST /api/leads` requests with the same `submission_id` via `Promise.all`. It failed before the fix (`1 !== 2`) and passes after (`10/10` tests passing).
