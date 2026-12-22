overview read project files folders code and also read assignment.md file 

Here is an overview of assignment.md and the Lead Desk codebase in lead-desk/.

Assignment Summary (assignment.md)

  
Goal: Fix 6 reported bugs in Lead Desk (React + Express + SQLite) without rewriting the app.

  
Per problem:
  
  

  
Find the root cause and fix it.

  
Add a test in test/ that fails before the fix and passes after.

  
Document the investigation, cause, and fix in INCIDENTS.md.

  

  
Submission requirements: Public GitHub repo, INCIDENTS.md, TRANSCRIPT.md (unedited AI chat transcripts), regular commits (at least every 30 minutes), and all tests passing (npm test).

  
Project Structure

Backend (server/)


  
server/index.js — Entrypoint; opens SQLite DB, runs migrations, starts Express on port 4000.

  
server/db.js — openDb() (enables foreign_keys and WAL mode) and migrate() (tracks applied .sql files in schema_migrations).

  
server/app.js — Express routes: /api/health, /api/users, POST /api/leads, GET /api/stats, GET /api/leads, GET /api/leads/:id, POST /api/leads/:id/notes, POST /api/internal/digest.

  
server/lib/access.js — leadScope(user) SQL filter for admin, manager, and member.

  
server/lib/digest.js — digestWindow() and runDigest() for the 9:00 AM IST daily summary.

  
server/lib/mailer.js — Mock mailer writing to the outbox table with a 25ms delay.

  
server/seed.js — Seeds 5 users and 400 sample leads + notes.

  
server/migrations/ —
  
  

  
001_init.sql: users, leads (includes submission_id), outbox.

  
002_notes.sql: notes table with body column.

  
003_notes_content.sql: Adds content column to notes.

  

  

Frontend (web/src/)


  
web/src/App.jsx — Shell with user switcher (x-user-id header) and page navigation.

  
web/src/Dashboard.jsx — Polls /api/stats for leadsToday and triggers /api/internal/digest.

  
web/src/LeadList.jsx — Fetches and displays /api/leads.

  
web/src/LeadDetail.jsx — Fetches /api/leads/:id, lists notes, and posts new notes.

  
web/src/EnquiryForm.jsx — Public form; generates submission_id via crypto.randomUUID() and posts to /api/leads.

  
web/src/api.js — Fetch wrapper + formatIST().

  

Tests (test/)


  
test/helpers.js — startTestServer() (in-memory DB + random port) and addUser().

  
test/leads.test.js — 4 baseline tests using node:test.

#------------------------

Where the 6 Reported Problems Live in the Code
Late-night leads missing from morning summary: In server/lib/digest.js, start uses new Date(\${ymd}T00:00:00`)without+05:30(relying on server local timezone, which differs from IST on non-IST machines/tests), whileendhas+05:30. Also worth checkingymd` calculation around IST midnight.
"Leads today" counter drops to zero on live site: In server/app.js, leadsToday and counterDay are stored in in-memory variables instead of querying SQLite. On AWS Lambda with multiple instances and cold starts/shutdowns, each instance has its own counter that resets to 0.
Leads list takes several seconds to load (N+1 queries): In server/app.js, GET /api/leads fetches all matching leads and then runs 2 extra queries per lead (users for owner_name and COUNT(*) FROM notes) inside .map(). With 400 leads and ~10 ms per hosted SQLite round trip, that's ~800+ sequential round trips.
Sales manager can see Accounts team leads: In server/lib/access.js, leadScope(user) returns { where: '1 = 1', params: [] } for both admin and manager, instead of scoping manager to leads.team = ?. (Also check GET /api/leads/:id and POST /api/leads/:id/notes in server/app.js which currently don't check leadScope at all.)
Notes show up empty after latest migration: In server/migrations/003_notes_content.sql, the backfill query says UPDATE notes SET content = body WHERE content IS NOT NULL; instead of WHERE content IS NULL—so existing notes have content = NULL, and GET /api/leads/:id selects notes.content AS text. (Note: README says 001–003 already ran in production and must not be edited, so a new 004_*.sql migration is needed.)
Duplicate thank-you emails and duplicate leads on double-tap: In server/app.js, POST /api/leads accepts submission_id from EnquiryForm.jsx, but never checks for or enforces uniqueness on submission_id, and sends the email before inserting the lead. Also, EnquiryForm.jsx doesn't disable the Send button while submitting.

Let me know if you'd like to start fixing these one by one (with tests and INCIDENTS.md updates)!



# ----------------------------------------------------------

Late-night leads missing from morning summary:

server/lib/digest.js

"Leads today" counter drops to zero on the live site:

server/app.js

Leads list takes several seconds to load:

server/app.js

Sales manager can see Accounts team leads:

server/lib/access.js
server/app.js

Notes on every lead show up empty after the latest migration:

server/migrations/003_notes_content.sql (fix requires a new migration file in server/migrations/)

Duplicate thank-you messages and duplicate leads on double-tap:

server/app.js
server/migrations/001_init.sql (unique index should be added via a new migration in server/migrations/)
web/src/EnquiryForm.jsx


# -------------------------------------------------------

# problem 1 

Problem 1: Late-night leads missing from morning summary

File: server/lib/digest.js

What's the problem

In digestWindow(), start is constructed without a timezone offset, while end has +05:30:

js
const start = new Date(`${ymd}T00:00:00`);
const end = new Date(`${ymd}T23:59:59.999+05:30`);
JavaScript parses ${ymd}T00:00:00 in the process's local timezone, not IST.
Even though Lambda runs in the Mumbai region (ap-south-1), the Lambda Node.js runtime defaults to UTC (TZ=UTC).
So start becomes 00:00:00 UTC, which is 05:30 AM IST.
Any lead that arrives late at night between 12:00 AM and 5:29 AM IST has a created_at before 00:00:00 UTC and is excluded from the summary.
What to fix
Add the +05:30 offset to start in server/lib/digest.js:
js
const start = new Date(`${ymd}T00:00:00.000+05:30`);
Add a test in test/leads.test.js using startTestServer({ clock }) with a lead created between 00:00 and 05:30 IST (e.g. 01:00 IST / 19:30 UTC the previous UTC day) and POST /api/internal/digest at 09:00 IST, verifying that the lead is included regardless of the host timezone.
Document the root cause and fix in INCIDENTS.md.




# problem 2 

now for proceed with problem 2 
now just tell me whats the problem and whats to fix just tell me 
Problem 2: "Leads today" counter drops to zero on the live site

File: server/app.js (and lines 50–60)

What's the problem

leadsToday and counterDay are stored in in-memory variables inside createApp():

js
let leadsToday = 0;
let counterDay = clock().toDateString();

  
On a developer's laptop, a single Node process stays running, so the in-memory counter works.

  
On AWS Lambda in production, multiple copies of the API run at the same time and idle copies are shut down (cold starts). A new or different Lambda instance starts with leadsToday = 0, so GET /api/stats drops back to 0.

  
What to fix

  
Remove the in-memory leadsToday / counterDay state in server/app.js.

  
In GET /api/stats, query the shared SQLite leads table (SELECT COUNT(*) AS count FROM leads WHERE created_at >= ? AND created_at <= ?) for today's IST day range (using clock() with +05:30 offset).

  
Add a test in test/leads.test.js that creates a lead in one createApp instance and reads GET /api/stats from a fresh createApp instance sharing the same db (simulating a Lambda cold start / second instance).

  
Document the root cause and fix in INCIDENTS.md.


# problem 3 


Problem 3: Leads list takes several seconds to load

File: server/app.js

What's the problem

GET /api/leads has an N+1 query problem. It runs 1 query to fetch all leads, and then inside leads.map(...) runs 2 extra SQL queries for every single lead:

SELECT name FROM users WHERE id = ? (to get owner_name)
SELECT COUNT(*) AS count FROM notes WHERE lead_id = ? (to get notes_count)

With 400 leads, that is up to 801 sequential queries per page load. Because the hosted SQLite database takes ~10 ms per network round trip, 800+ round trips take ~8 seconds.

What to fix
Replace the leads.map(...) per-row queries in server/app.js with a single SQL query using LEFT JOIN and GROUP BY:
sql
SELECT
  leads.*,
  users.name AS owner_name,
  COUNT(notes.id) AS notes_count
FROM leads
LEFT JOIN users ON users.id = leads.owner_id
LEFT JOIN notes ON notes.lead_id = leads.id
WHERE ${scope.where}
GROUP BY leads.id
ORDER BY leads.created_at DESC
Add a test in test/leads.test.js that seeds multiple leads with owners and notes, counts how many times db.prepare() is called during GET /api/leads, and asserts it executes a constant number of queries (instead of scaling with the number of leads) while still returning the right owner_name and notes_count.
Document the root cause and fix in INCIDENTS.md.


# problem 4

now for proceed with problem 4
now just tell me whats the problem and whats to fix just tell me
Problem 4: Sales manager can see Accounts team leads

Files: server/lib/access.js and server/app.js

What's the problem

  
In server/lib/access.js, manager is grouped with admin:
  
js
if (user.role === 'admin' || user.role === 'manager') return { where: '1 = 1', params: [] };

  Because 1 = 1 matches every row, a manager sees leads from all teams instead of only their own team (leads.team = ?).

  
In server/app.js, GET /api/leads/:id and POST /api/leads/:id/notes only check WHERE id = ? without applying leadScope(req.user), so a manager or member could also view or add notes to another team's lead directly by ID.

  
What to fix

  
In server/lib/access.js, handle admin and manager separately:
  
  

  
admin: { where: '1 = 1', params: [] }

  
manager: { where: 'leads.team = ?', params: [user.team] }

  

  
In server/app.js, apply leadScope(req.user) to GET /api/leads/:id and POST /api/leads/:id/notes (WHERE leads.id = ? AND (${scope.where})).

  
Add a test in test/leads.test.js verifying that a sales manager only sees sales leads (not accounts leads) in GET /api/leads and gets 404 when trying to access an accounts lead by ID.

  
Document the root cause and fix in INCIDENTS.md.


# problem 5 



now for proceed with problem 5
now just tell me whats the problem and whats to fix just tell me
Problem 5: Notes on every lead show up empty after the latest migration

Files: server/migrations/003_notes_content.sql, server/app.js, and server/seed.js

What's the problem

  
In server/migrations/003_notes_content.sql:
  
sql
ALTER TABLE notes ADD COLUMN content TEXT;
UPDATE notes SET content = body WHERE content IS NOT NULL;

  ALTER TABLE leaves content as NULL on all existing rows, and the UPDATE checks WHERE content IS NOT NULL instead of WHERE content IS NULL—so no rows were ever copied from body to content.

  
GET /api/leads/:id in server/app.js selects notes.content AS text, so every existing note returns text: null and renders empty.

  
Because migrations 001–003 have already run in production (README.md), editing 003_notes_content.sql will not re-run in production.

  
What to fix

  
Add a new migration server/migrations/004_backfill_notes_content.sql (without editing 003_notes_content.sql):
  
sql
UPDATE notes SET content = body WHERE content IS NULL;

  

  
Update GET /api/leads/:id in server/app.js to select COALESCE(notes.content, notes.body) AS text as a safe fallback, and update server/seed.js so seeded notes also populate content.

  
Add a test in test/leads.test.js that inserts a legacy note with content = NULL (as left by 003), runs migrate(db), and verifies GET /api/leads/:id returns the note text.

  
Document the root cause and fix in INCIDENTS.md.

  

 #  Problem 6

 Problem 6: Duplicate thank-you messages and duplicate leads on double-tap

Files: server/app.js, server/migrations/001_init.sql (new migration needed), and web/src/EnquiryForm.jsx

What's the problem
Frontend (web/src/EnquiryForm.jsx): The Send button is not disabled while the request is in flight, so tapping Send twice on a slow connection fires two concurrent POST /api/leads requests with the same submission_id.
Backend (server/app.js): POST /api/leads stores submission_id but never checks for duplicates, and it calls await mailer.send(...) before inserting into leads—so both requests send a thank-you email and insert a lead.
Database (server/migrations/001_init.sql): leads.submission_id has no UNIQUE index, so SQLite allows duplicate submission_id values.
What to fix
Add a new migration server/migrations/005_unique_submission_id.sql creating a partial unique index on submission_id (for non-null values):
sql
CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_submission_id
ON leads (submission_id)
WHERE submission_id IS NOT NULL;
Update POST /api/leads in server/app.js:
Insert into leads first (inside a try/catch for UNIQUE constraint failed on submission_id).
If a duplicate submission_id is caught, return the existing lead's id (res.status(200).json({ id: existing.id })) without sending another email.
Only call await mailer.send(...) after a new lead row is inserted.
Update web/src/EnquiryForm.jsx to track submitting state and disable the Send button while submitting.
Add a test in test/leads.test.js sending two concurrent POST /api/leads requests with the same submission_id (Promise.all), verifying only 1 lead and 1 outbox email are created.
Document the root cause and fix in INCIDENTS.md.





# test run output  
pass

PS D:\mern_ass\lead-desk> node --test test/leads.test.js
(node:10064) ExperimentalWarning: SQLite is an experimental feature and might change at any time
(Use `node --trace-warnings ...` to show where the warning was created)
✔ health check responds (36.7123ms)
✔ enquiry form creates a lead and sends a thank-you email (52.2005ms)
✔ enquiry form rejects a missing email (10.089ms)
✔ admin can list leads (22.4836ms)
✔ digest includes late-night leads between 00:00 and 05:30 IST (19.844ms)
✔ leads today counter persists across app instances (17.1316ms)
✔ GET /api/leads avoids N+1 queries and returns owner_name and notes_count (7.9727ms)
✔ sales manager only sees sales leads and cannot access accounts leads (50.0155ms)
✔ migration 004 backfills empty note content from body (8.2538ms)
✔ duplicate submission_id creates only one lead and one thank-you email (30.6298ms)
ℹ tests 10
ℹ suites 0
ℹ pass 10
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 488.0843
PS D:\mern_ass\lead-desk> 