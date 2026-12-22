# Incident Reports – Lead Desk

## 1. Late-night leads missing from the morning summary

**Reported problem:**

"Leads that come in late at night are missing from the next morning's summary."

**How I investigated it:

I checked the `digestWindow()` function in `server/lib/digest.js`. This function calculates the start and end time for the previous day's leads before fetching them from the database.

**Root cause:

I found that the start time was created without specifying a timezone:

```js
const start = new Date(`${ymd}T00:00:00`);
const end = new Date(`${ymd}T23:59:59.999+05:30`);
```

JavaScript uses the server's local timezone when a date string does not contain a timezone offset. In production, AWS Lambda uses UTC by default.

Because of this, the start time was treated as midnight UTC instead of midnight IST. As a result, leads received between midnight and 5:30 AM IST were missing from the summary.

**Fix:**

I added the IST timezone offset to the start time:

```js
const start = new Date(`${ymd}T00:00:00.000+05:30`);
```

This ensures that both the start and end times use the correct IST timezone.

**Testing:**

I added a test called `digest includes late-night leads between 00:00 and 05:30 IST` in `test/leads.test.js`.

The test creates a lead at 1:00 AM IST and checks whether it appears in the morning summary.

- Before the fix: Test failed (`0 !== 1`).
- After the fix: Test passed.

---

## 2. Leads today counter sometimes resets to zero

**Reported problem:**

"The Leads today counter sometimes drops back to zero on the live site. It works fine on the developer's laptop."

**How I investigated it:**

I checked the `GET /api/stats` and `POST /api/leads` routes in `server/app.js`. I also checked the production information in `README.md` to understand how the application runs on AWS Lambda.

Root cause:**

I found that the application was storing the counter in two variables:

```js
let leadsToday = 0;
let counterDay = clock().toDateString();
```

These variables store data in the server's memory.

This worked on my laptop because the Node.js process usually stays running. However, AWS Lambda can restart instances or create new instances to handle requests.

When that happens, the variables start from zero again. Different instances can also have different counter values.

**Fix:**

I removed the in-memory counter and changed `GET /api/stats` to calculate today's lead count directly from SQLite.

The API now uses a `COUNT(*)` query with the correct IST date range.

This way, the counter is calculated from the actual database records instead of depending on server memory.

**Testing:**

I added a test called `leads today counter persists across app instances`.

The test creates a lead using one application instance and checks the counter using another instance connected to the same database.

- Before the fix: Test failed (`0 !== 1`).
- After the fix: Test passed.

---

## 3. Leads list takes several seconds to load

**Reported problem:**

"The leads list takes several seconds to load now that we have a few hundred leads."

**How I investigated it:**

I checked the `GET /api/leads` route in `server/app.js` and noticed that it was running additional database queries inside the `leads.map()` function.

**Root cause:

The API first fetched all leads. After that, it ran separate queries for every lead to get the owner's name and count the notes.

For example, if there were 400 leads, the API could execute around 801 database queries.

This is known as the **N+1 query problem**. Since each database query takes time, these repeated calls made the leads list slow to load.

**Fix:**

I changed the SQL query to fetch the required information together.

- Used `LEFT JOIN users` to get the owner's name.
- Used a notes-count subquery to get the number of notes for each lead.
- Kept the existing team filtering and newest-first sorting.

This removed the need to execute separate queries for every lead.

**Testing:**

I added a test called `GET /api/leads avoids N+1 queries and returns owner_name and notes_count`.

The test checks that the API returns the correct owner names and notes counts without making unnecessary database queries.

- Before the fix: Test failed (`Expected at most 2 queries, got 17`).
- After the fix: Test passed.

---

## 4. Sales manager can see leads belonging to the Accounts team

**Reported problem:**

"A sales manager says she can see leads that belong to the Accounts team."

**How I investigated it:**

I checked `leadScope(user)` in `server/lib/access.js` and also reviewed the lead detail and notes routes in `server/app.js`.

**Root cause:

I found two issues.

First, the access-control logic treated managers and admins in the same way:

```js
if (user.role === 'admin' || user.role === 'manager') {
  return { where: '1 = 1', params: [] };
}
```

The condition `1 = 1` is always true, so managers could see leads from every team.

Second, the lead detail and add-note routes were checking only the lead ID without checking whether the logged-in user had permission to access that lead.

**Fix:**

I made two changes:

1. Updated `leadScope()` so managers can only access leads belonging to their own team.
2. Applied the team access check to `GET /api/leads/:id` and `POST /api/leads/:id/notes`.

Admins can still access all leads, while managers are restricted to their assigned teams.

**Testing:

I added a test called `sales manager only sees sales leads and cannot access accounts leads`.

The test checks that a Sales manager can see Sales leads but cannot view or add notes to an Accounts lead.

- Before the fix: Test failed (`2 !== 1`).
- After the fix: Test passed.

---

## 5. Notes on every lead appear empty after the latest migration

**Reported problem:**

"After the latest database migration, the notes on every lead show up empty."

**How I investigated it:**

I checked `server/migrations/003_notes_content.sql` and the `GET /api/leads/:id` route in `server/app.js`.

**Root cause:**

The migration added a new `content` column to the notes table:

```sql
ALTER TABLE notes ADD COLUMN content TEXT;
```

After that, it tried to copy the existing note text from `body` into `content`:

```sql
UPDATE notes SET content = body WHERE content IS NOT NULL;
```

The problem was the condition. Since the newly added `content` column contained `NULL` values for existing notes, the query updated zero rows.

The API was also fetching `notes.content AS text`. Because the content was still `NULL`, the notes appeared empty.

I also found that migration `003` had already been applied in production. Editing that migration would not solve the problem because the migration system skips migrations that have already run.

**Fix:**

I kept the existing migration unchanged and created a new migration:

`server/migrations/004_backfill_notes_content.sql`

It contains:

```sql
UPDATE notes SET content = body WHERE content IS NULL;
```

I also made two additional changes:

1. Updated `GET /api/leads/:id` to use `COALESCE(notes.content, notes.body) AS text`. This provides the old note text as a fallback if `content` is `NULL`.
2. Updated `server/seed.js` so newly seeded notes populate both `body` and `content`.

**Testing:

I added a test called `migration 004 backfills empty note content from body`.

The test creates a legacy note with `content = NULL`, runs the migration and checks whether the API returns the original note text.

- Before the fix: Test failed (`null !== 'Called the client'`).
- After the fix: Test passed.

---

## 6. Duplicate thank-you messages and duplicate leads

**Reported problem:**

"Some people get our thank-you message twice, and their lead shows up twice in the list."

**How I investigated it:**

I checked the enquiry form in `web/src/EnquiryForm.jsx`, the `POST /api/leads` route in `server/app.js`, and the `submission_id` column in `server/migrations/001_init.sql`.

**Root cause:**

I found three related issues.

1. The Send button was not disabled while a request was being processed. On a slow connection, users could click it more than once and send multiple requests with the same `submission_id`.
2. The database did not have a unique constraint on `submission_id`, so it allowed duplicate submissions.
3. The backend was sending the thank-you email before inserting the lead into the database. It also did not check whether the same submission had already been processed.

Because of these issues, two requests could create duplicate leads and send two thank-you emails.

**Fix:

I made the following changes:

1. Created a new migration called `server/migrations/005_unique_submission_id.sql`.

   ```sql
   CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_submission_id
   ON leads (submission_id)
   WHERE submission_id IS NOT NULL;
   ```

   This prevents duplicate non-null submission IDs while still allowing multiple `NULL` values.

2. Updated `POST /api/leads` to insert the lead before sending the thank-you email.
3. Added duplicate submission handling. If the same `submission_id` already exists, the API returns the existing lead ID without sending another email.
4. The thank-you email is now sent only when a new lead is successfully inserted.
5. Updated `web/src/EnquiryForm.jsx` to maintain a `submitting` state and disable the Send button while the request is in progress.

**Testing:**

I added a test called `duplicate submission_id creates only one lead and one thank-you email`.

The test sends two requests at the same time using `Promise.all()` with the same `submission_id`.

It checks that only one lead and one thank-you email are created.

- Before the fix: Test failed.
- After the fix: Test passed.
- All 10 tests passed.
- The frontend build also completed successfully.

---

## Final Summary

I investigated all six reported problems and fixed them in the existing Lead Desk application without rewriting the project.

For each problem, I identified the root cause, made the required code or database changes, and added a regression test to check that the issue was fixed.

I also kept the changes small and followed the existing project structure. All six issues are documented here so that the investigation and solutions can be reviewed easily.