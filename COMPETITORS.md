# Competitors

Notes on other Science Olympiad practice sites, kept here so a comparison
does not have to be rebuilt from memory. Numbers are the sites' own claims,
quoted with the date they were seen.

## scio.ly

Reviewed 2026-12-11 from its public pages: the home page, `/practice`,
`/guides`, `/teams` and `/leaderboard`. Pages behind sign-in (the dashboard,
Party mode) were not reviewed.

A practice platform run by competitors and alumni, in partnership with SoCal
Science Olympiad. Its home page claims 400,000+ questions from real
competitions, 70,000 users in 2026 and about 2,000 daily active users. It
states that it uses only publicly released tests or tests shared with
permission, and that LLMs are used to grade free response, give
explanations and process reports.

### Features and where we stand

| Feature | scio.ly | SciolyPrep |
|---|---|---|
| Practice configuration | Event, question count, time limit, question type (MCQ, FRQ or both), Division, difficulty, subtopics. Marked "Unlimited" | Topic and exam-inspired generators with Division and subtopics (`lib/generation-options.ts`). Free accounts get 5 generations a month, because every test is written by an LLM |
| Question-bank practice | Tests are drawn from its bank, so no LLM runs per test | Quick practice (`lib/quick-practice.ts`, `app/api/quick-practice`): random questions from the public tests of an event, ones the student has not answered first, reported ones left out. Unlimited. No subtopic filter yet: stored questions carry no subtopic |
| Shared test | A link that never expires; same test, each person's own answers and score; load by code; sync modes | Share links for private tests (`app/api/tests/[id]/share/route.ts`). No code entry, no sync |
| Practice together | Party mode, in real time | None |
| Question reports | A "find the most bugs" leaderboard | Reports from the results screen and an admin queue (`app/api/question-reports`) |
| Leaderboard | Most correct answers, most bugs found | None. Listed as a future enhancement in `DATABASE.md` |
| Study guides | `/guides`: 32 events for 2027 across Divisions B and C, typed notesheet / binder / build, each with condensed facts | Per-event landing pages (`app/events/[topic]/page.tsx`) with a description, sample questions and test lists. No guide content |
| AI grading | Grades free-response answers | The API exists (`app/api/grade-answer/route.ts`) but nothing in the UI calls it. Short answers are matched by text |
| Mistake review | Not mentioned on the pages reviewed | `lib/mistakes.ts`, `app/api/mistakes` |
| Streaks | Not mentioned on the pages reviewed | `lib/streaks.ts` |
| Teams | Rosters, assignments, tryouts | None |
| Team analytics | A decade of team results | None. We do not have the results data |
| Test archive | `/test-archive` | `/test-archive`: "Take online" (faceted public library) and an event-first PDF archive over `scraped_tests` with "Take online" via the URL importer (direct-download hosts) or the PDF parser (scioly.org) |
| Bookmarks, dark mode, developer API | Yes | None |
| PDF export and import | Not mentioned on the pages reviewed | Export of questions and answer key; import by URL or PDF |

### Gaps worth closing, in order

1. **AI grading in the UI.** The route is already there and rate limited.
   What is missing is the button and a rule for how many free gradings an
   account gets.
2. **Study-guide content** on the per-event pages: key ideas, worked
   examples, a condensed notesheet. This is where their search traffic
   comes from. The hard part is quality, not the pages.
3. **Leaderboard.** The data exists (streaks, reports). It waits on a
   decision about showing minors publicly; opt-in with a display name is
   the middle ground.
4. **Teams and coaches.** Assign practice, see results, run tryouts. The
   largest piece of work here, and it touches the same privacy question.

Closed since the first review: question-bank practice (quick practice,
2026-12-12). A subtopic filter for it is still open.

Small ones: bookmarks, loading a shared test by a short code, dark mode.

### Not worth building now

- Real-time practice and answer sync: needs persistent connections and a
  lot of infrastructure for where the product is.
- Team analytics: depends on historical results data we do not have.
- A developer API.

### Worth saying, not building

They publish where their questions come from and what they use AI for. We
already keep third-party imports private by default (see `saveTest` in
`lib/database.ts`), but the site does not say so.

### To review again

- https://scio.ly
- https://scio.ly/practice
- https://scio.ly/guides
- https://scio.ly/teams
- https://scio.ly/leaderboard
