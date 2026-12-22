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
