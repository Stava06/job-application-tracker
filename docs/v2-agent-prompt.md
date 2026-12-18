# Scheduled task: v2 Globex duplicate-row fix

One-time Claude Code desktop scheduled task `job-tracker-v2-fix`, set to run on 2026-12-17 at 10:00 (+02:00) in Auto mode. It ran that day on the branch **feat/tracker-v2**; results are in the README's Evals section.
The live copy is `~/.claude/scheduled-tasks/job-tracker-v2-fix/SKILL.md`; this file is a snapshot of its instructions.

## Instructions

The project lives in the subfolder <repo>/job-tracker (inside the git repo <repo>). Every path below (README.md, workflow.ts, lib/, evals/) is relative to that subfolder. Do NOT read or edit anything outside it: the rest of the repo (apps/, packages/, the top-level README.md) is a different project of the user's, and it has uncommitted staged changes that must be left exactly as they are.

Git: work on the branch feat/tracker-v2, started from the freshly fetched origin/main (`git -C <repo> fetch origin && git -C <repo> switch -c feat/tracker-v2 origin/main`, or switch to it if it exists). feat/zapier-tracker-evals was merged as PR #1 on 16 Dec 2026, so never commit to it; never switch to or commit on main. When done, commit ONLY the job-tracker/ subfolder with a pathspec, e.g. `git add job-tracker/ && git commit -m "..." -- job-tracker/`, so the user's other staged changes stay staged and uncommitted. End the message with the line "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>". Do not push.

EMAIL SCOPE (the user's request): the Gmail account has a lot of mail. Only look at NEW emails, received after the eval export: Wed 16 Dec 2026 12:00 UTC (Unix 1797422400). The newest email already in the eval set is <gmail-message-id> at 16 Dec 2026 11:58 UTC. Every Gmail search you run must include `after:1797422400` in the query, and must never page back into older mail. Do not re-download or re-scan older emails; for the 47 old cases use the local file evals/data/private/emails.json only.

Read job-tracker/README.md first: it describes the project, a Zapier Next Gen durable TypeScript workflow that classifies job-application emails with AI by Zapier and updates a Google Sheet. Use the Zapier MCP tools (load the zapier:build-workflows skill with get_zapier_skill before editing workflows).

IDs:
- Live workflow "Job Application Tracker": <id> (Gmail trigger, enabled). Gmail connection <id>. Sheets connection alias "sheets_primary" = <id>. Spreadsheet <spreadsheet-id>, worksheet 0, columns Company, Role, Stage, Applied, Last update, Source, Email link, Notes.
- Eval workflow "Job Tracker Evals": <id>, manual, never published; its draft runs the production prompt over lib/cases.ts with input {start, count} (max 25) and writes nothing.

The problem (from the v1 eval on 2026-12-16, 35/37 rows matched): Globex "Thanks for applying" emails don't name the role and the sheet has two Globex rows (5 and 10), so the model returns matched_row "none" and the live workflow then ADDS a duplicate row.

Task, v2:
1. In lib/prompt.ts bump PROMPT_VERSION to "v2". Include the email date in the AI inputs and each existing row's Applied date (column D) in formatExistingRows. Add a "match_confidence" output (category_single: exact, likely, ambiguous). Tell the model to use dates to disambiguate and to answer ambiguous rather than guess.
2. In workflow.ts (already refactored locally to import ./lib/text.ts and ./lib/prompt.ts): when the model says it is an application update but the match is ambiguous, or matched_row is none while the company already has rows in the sheet, do NOT add a row. Instead write the summary into that company's most recent row's Notes prefixed "REVIEW:", or skip with reason "ambiguous-match". Keep all existing guards (enum stages, validated row numbers, no stage downgrade, safeCell).
3. Update evals/existing-rows.json with an "applied" date per row (read the live sheet with Google Sheets get_many_rows), rebuild with `node evals/build-dataset.ts`, and pass dates through evals/eval-workflow.ts. The cases need each email's date; add it to the generated lib/cases.ts.
4. Budget: AI by Zapier allows only 50 premium runs per day and the live tracker needs some of them. Do NOT rerun the whole set. Run only: both Globex emails, the 2 never-scored cases (<gmail-message-id>, <gmail-message-id>), the 3 injection cases and about 8 others as a regression sample (≤15 runs total). Merge them into evals/out/predictions.json, run `node evals/score.ts` and `node --test evals/` (from the job-tracker subfolder).
5. If v2 scores at least as well as v1 on every metric, create a draft of the live workflow with the new multi-file source (workflow.ts, lib/text.ts, lib/prompt.ts), test it once with the Globex sample email from evals/raw (it reads and may write the sheet; that is expected), then publish with enabled kept on and confirm via get_workflow that the trigger status is active. If v2 is worse, do not publish.
6. Catch up on new mail only: on 16 Dec the AI quota ran out, so job emails that arrived after 12:00 UTC that day may have failed in the live workflow. Check list_workflow_runs for the live workflow for failed runs since then. Then search Gmail (GlobexMailV2CLIAPI search, the Gmail connection above) with the live trigger's query plus `after:1797422400`, at most 25 results. Show the user's application emails among them a list in your report; for each job-application email whose live run failed or is missing, run it through the live workflow (run_workflow with the email as input), keeping total premium AI runs for the day under 35. Do not process any email older than the cutoff.
7. Update README.md's Evals section with the v2 results and what changed, then commit as described above.

Never commit or publish evals/raw or evals/out (personal emails; they are gitignored). Finish with a short report: scores v1 vs v2, whether it was published, which new emails were found and processed, the commit hash, anything that failed.