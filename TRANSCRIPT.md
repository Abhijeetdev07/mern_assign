# Lead Desk Assignment – AI Conversation Record

> **Important submission note:** The assignment asks for unedited AI chat transcripts or links to the original conversations. This document is an organized explanation of the AI-assisted investigation and fixes, not a verbatim transcript. Add the share links to the original ChatGPT conversations in the relevant sections before submitting. Do not present this summary as an unedited transcript.

## Project overview

Lead Desk is a small lead-management application with:

- React frontend
- Node.js and Express API
- SQLite database
- Website enquiry form
- Leads list for the sales team
- Daily email summary

The assignment is to take over the existing application, investigate six reported problems, fix their actual causes without rewriting the app, add a regression test for each fix, and explain the investigation in `INCIDENTS.md`.

AI was used as an assistant to understand the code, reason about possible causes, and discuss fixes and tests. The code changes and test results must be checked against the actual repository.

---

## Problem 1 – Late-night leads missing from the next morning's summary

### What users reported

Enquiries submitted late at night were not included in the next morning's daily summary.

### Cause discussed

The digest date-window calculation mixed UTC and local/server time. The production environment can run in UTC, while the business day and 9:00 AM summary are based on India Standard Time (IST, UTC+05:30). Building midnight with a date string that has no timezone can therefore select the wrong time range.

### Fix discussed

Use explicit IST boundaries when calculating the digest window. For the selected IST date, the start should be midnight with `+05:30`, and the end should be the end of that same IST day with `+05:30`. Keep the existing digest flow and SQL structure where possible.

### Verification

Add or keep a regression test that creates a lead late at night in IST and checks that it is included in the correct morning summary window. Run the repository's documented test command and record the actual result in `INCIDENTS.md`.

**Original AI conversation link:** _Add the unedited conversation share link here._

---

## Problem 2 – “Leads today” counter resets to zero on the live site

### What users reported

The dashboard's “Leads today” counter sometimes returns to zero on the live site, even though leads were received. It works on the developer's laptop.

### Cause discussed

The counter was held in server memory using variables such as `leadsToday` and `counterDay`. In-memory values are lost when a production server restarts or a serverless function starts a new instance. Different instances can also have different values. A counter stored only in memory is therefore not reliable production data.

### Fix discussed

Use SQLite as the source of truth. Calculate the number of leads for the current IST day with a database `COUNT(*)` query and an IST date/time range. This means the count is rebuilt from saved leads instead of relying on a variable that can disappear after a restart. The frontend dashboard does not need to change if the API response shape remains the same.

### Verification

Add a regression test that inserts leads with timestamps inside and outside the current IST day and checks the returned count. Run the repository's documented test command and record the actual result in `INCIDENTS.md`.

**Original AI conversation link:** _Add the unedited conversation share link here._

---

## Problem 3 – Leads list takes several seconds to load

### What users reported

The leads list becomes slow when there are a few hundred leads.

### Cause found

The `GET /api/leads` route first fetched the leads, then ran extra queries inside `leads.map()`:

- One query per lead to fetch the owner's name.
- One query per lead to count that lead's notes.

For 300 leads, this could mean one query to fetch the leads plus up to 300 owner queries and 300 notes-count queries. This is the **N+1 query problem**.

### Fix made

The leads query was changed to retrieve the related information together:

- `LEFT JOIN users` retrieves the owner's name.
- A notes-count subquery retrieves the number of notes for each lead.
- The existing team scope and newest-first ordering are retained.

This avoids repeatedly querying the database for each lead.

### Test and result recorded

A test was added in `test/leads.test.js`:

`GET /api/leads avoids N+1 queries and returns owner_name and notes_count`

- Before the fix: failed because it expected at most 2 queries but observed 17.
- After the fix: **7/7 tests passed** using the reported command:
  `node --test lead-desk\test\leads.test.js`

**Original AI conversation link:** _Add the unedited conversation share link here._

---

## Problem 4 – A sales manager can see another team's leads

### What users reported

A sales manager can see leads belonging to the Accounts team, even though those leads should be restricted to the appropriate team.

### Cause discussed

The access-control logic needs to apply the user's team scope to the leads query. The earlier code investigation found that the access helper could return a condition equivalent to `1 = 1` for managers. That condition is always true, so it does not restrict the results by team. The investigation also identified that detail and note routes need their own access checks; protecting only the list route is not enough.

### Fix to verify in the repository

Check the final implementation in the access helper and all relevant lead/detail/note routes. The authorization condition should restrict a manager to the leads their role and team are allowed to access. Do not rely on hiding leads in the React UI: the Express API must enforce access on the server.

### Verification

The regression test should create leads for different teams, make a request as a manager from one team, and verify that leads from another team are not returned. Also test direct access to an out-of-scope lead's detail and notes endpoints, if those endpoints are available.

**Important:** The available conversation notes identify the likely access-control cause, but do not preserve the exact final code change or test output. Confirm those details from the repository and the original conversation before submitting.

**Original AI conversation link:** _Add the unedited conversation share link here._

---

## Problem 5 – Notes appear empty after the database migration

### What users reported

After the latest migration, notes on existing leads appear empty.

### Cause found

The migration `server/migrations/003_notes_content.sql` added a new `content` column:

```sql
ALTER TABLE notes ADD COLUMN content TEXT;
```

It then ran:

```sql
UPDATE notes SET content = body WHERE content IS NOT NULL;
```

Newly added `content` values are `NULL`, so the condition `content IS NOT NULL` does not match the old rows. As a result, the old text in `body` was not copied into `content`.

The lead-detail API selected `notes.content AS text`, so existing notes were returned with `text: null`.

The earlier migration had already run in production. Editing migration `003` would not repair production databases because the migration runner records applied migration filenames and skips them on later runs.

### Fix made

1. Added a new migration, `server/migrations/004_backfill_notes_content.sql`, containing:

   ```sql
   UPDATE notes SET content = body WHERE content IS NULL;
   ```

2. Updated `GET /api/leads/:id` to select:

   ```sql
   COALESCE(notes.content, notes.body) AS text
   ```

   This provides a fallback to the old `body` value if `content` is still `NULL`.

3. Updated `server/seed.js` so seeded notes populate both `body` and `content`.

4. Kept the already-applied migration `003` unchanged and added a new numbered migration instead.

### Test and result recorded

A test was added in `test/leads.test.js`:

`migration 004 backfills empty note content from body`

- Before the fix: failed because the returned note text was `null` instead of `Called the client`.
- After the fix: **9/9 tests passed** using the reported command:
  `node --test lead-desk\test\leads.test.js`

**Original AI conversation link:** _Add the unedited conversation share link here._

---

## Problem 6 – Duplicate thank-you messages and duplicate leads

### What users reported

Some people receive the thank-you message twice, and the same enquiry appears twice in the leads list when the Send button is tapped more than once.

### Cause found

There were three connected issues:

1. The enquiry form did not disable the Send button while a request was being submitted. A slow connection could allow two requests with the same `submission_id`.
2. The backend stored `submission_id` but did not check whether it had already been used. It also sent the email before inserting the lead, so duplicate requests could both send an email and create a lead.
3. The database did not enforce uniqueness for non-null `submission_id` values, so SQLite allowed duplicate submissions.

### Fix made

1. Added `server/migrations/005_unique_submission_id.sql`:

   ```sql
   CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_submission_id
   ON leads (submission_id)
   WHERE submission_id IS NOT NULL;
   ```

   This creates a partial unique index: non-null submission IDs must be unique, while multiple `NULL` values remain allowed.

2. Updated `POST /api/leads` to insert the lead before sending the thank-you email.
3. Added handling for a duplicate `submission_id`. When a duplicate is detected, the API returns the existing lead ID and does not send another email.
4. The email is sent only after a new lead has been inserted.
5. Updated `web/src/EnquiryForm.jsx` to track a `submitting` state and disable the Send button while the request is in progress.

### Test and result recorded

A test was added in `test/leads.test.js`:

`duplicate submission_id creates only one lead and one thank-you email`

The test sends two concurrent POST requests with the same `submission_id` and checks that only one lead and one outbox email are created.

- Before the fix: the test failed.
- After the fix: **10/10 tests passed** using the reported command:
  `node --test lead-desk\test\leads.test.js`
- The reported frontend build command also succeeded:
  `npm --prefix lead-desk run build`

**Original AI conversation link:** _Add the unedited conversation share link here._

---

## Files and changes to include in the repository

The assignment requires the fixes, regression tests, and documentation to be committed in the public GitHub repository.

Important files mentioned during the investigation:

- `server/app.js` – Express API fixes.
- `server/lib/digest.js` or the relevant digest helper – daily summary date-window fix.
- `server/access.js` or the relevant access helper – team authorization fix.
- `server/seed.js` – seed data update for note content.
- `server/migrations/004_backfill_notes_content.sql` – backfill old note content.
- `server/migrations/005_unique_submission_id.sql` – prevent duplicate submission IDs.
- `web/src/EnquiryForm.jsx` – prevent repeated form submissions while a request is in progress.
- `test/leads.test.js` – regression tests.
- `INCIDENTS.md` – investigation, root cause, fix, and verification for each problem.
- `TRANSCRIPT.md` – AI conversation record and links to the original, unedited conversations.

Keep existing migration files that have already been applied in production unchanged. Follow the README for setup and the official test commands.

## Final checks before submission

- [ ] Add share links to the original, unedited AI conversations above.
- [ ] Confirm that `INCIDENTS.md` describes all six problems accurately.
- [ ] Run all test commands listed in the README, not only the individual leads test file.
- [ ] Run the frontend build command listed in the README.
- [ ] Check `git status` and commit all intended files.
- [ ] Push the commits to the public GitHub repository.
- [ ] Include the repository link and resume in the submission email.

Submission email:

- **To:** hr@marketingmojito.com
- **Subject:** Assignment submission for Software Developer Internship at Marketing Mojito

---

## How to explain the overall work

“I took over the existing Lead Desk application and investigated the six reported issues. I checked the relevant backend routes, database migrations, frontend form, and tests. I fixed the causes with small changes instead of rewriting the application. I also added regression tests so the same problems can be detected if they happen again, and documented the investigation and fixes in `INCIDENTS.md`.”
