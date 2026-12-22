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
