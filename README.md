# Job Application Tracker

[![tests](https://github.com/Stava06/job-application-tracker/actions/workflows/test.yml/badge.svg)](https://github.com/Stava06/job-application-tracker/actions/workflows/test.yml)

An LLM workflow that reads my job-search inbox and keeps a Google Sheet up to date, so I can see where every application stands from my phone. It has run unattended since 16 Dec 2026 on Zapier's durable TypeScript workflows. I built it with Claude Code as my coding agent.

The interesting part isn't the plumbing. It's the questions every LLM feature that touches real data has to answer:

- **Is it right?** I measure it with an eval set of 47 hand-labelled emails from my own inbox, plus 21 attack emails.
- **What happens when it's wrong or unsure?** The model never writes to the sheet. Plain, tested code decides what a model answer is allowed to change.
- **Can someone attack it?** Every email is untrusted input from the internet. The defences are layered and tested.
- **What broke in production, and why?** Two real incidents, written up below.

> **Privacy.** The real emails, labels and sheet IDs stay on my machine and are gitignored (`evals/data/private/`, `lib/config.ts`). Every company name in this repo and its results is fictional. The committed sample data set is synthetic and imitates the kinds of email in my inbox.

## Results at a glance

| | |
|---|---|
| Update vs noise (47 real emails) | **47/47** (36 updates, 11 noise) |
| Stage and company on true updates | **36/36** and **36/36** |
| Matched the right sheet row | **34/36**. Both misses are now flagged for review instead of creating a duplicate row |
| Wrong row written without a flag | **0** (v1 had 2) |
| Attack emails stopped | **20/21** by v2 as deployed, **21/21** with the sender check added because of the miss ([details](#attack-tests)) |
| Unit tests and attack replay, run on every push | **22/22** |

These are the scores of the live prompt (v2 where it was rerun, v1 elsewhere). The rerun was limited, so read [Evals](#evals) for the caveats.

## How it works

```mermaid
flowchart LR
  G[Gmail search trigger] --> Z{From Zapier itself?}
  Z -- yes --> S0[skip]
  Z -- no --> R[Read tracker rows<br/>Google Sheets]
  R --> AI[Classify with an LLM<br/>no tools, structured output]
  AI --> P[planWrite<br/>deterministic, unit-tested]
  P -->|confident match| U[Update that row]
  P -->|new application| A[Add a row]
  P -->|unsure| F[Add a REVIEW: note<br/>to the company's latest row]
  P -->|noise or older stage| S1[skip]
```

1. **Trigger.** A Gmail search for application-related mail runs every few minutes. It excludes promotions, social, Glassdoor and Zapier's own emails.
2. **Context.** The workflow reads the current sheet, so the model can match an email to an existing application.
3. **Classify.** One LLM call (AI by Zapier, `premium/auto`) returns structured fields:
   - `is_application_update` (yes/no)
   - `stage`: Applied, Viewed, Assignment, Interview, Offer or Rejected
   - `company` and `role`
   - `matched_row` and `match_confidence` (exact, likely or ambiguous)
   - a one-line `summary`
4. **Decide in code.** `planWrite` in `lib/text.ts` turns the model's answer into exactly one action, and its rules are what keep the sheet correct:
   - A row number is accepted only if the model was shown that row and it belongs to the same company.
   - A stage never moves backwards.
   - When the model is unsure, nothing is added. The company's latest row gets a review note instead.
5. **Write.** Each write is a single Google Sheets action, and every cell goes through `safeCell` first.

## Design decisions

- **Use the LLM only for reading; code makes the decisions.** The model is good at reading messy recruiter emails in two languages, from LinkedIn, Comeet, Greenhouse and plain HR inboxes. It is bad at being trusted with a write. So it only reads and describes. Everything it outputs is checked against enums, the rows it was shown, and stage order before anything is written.
- **Prefer "I'm not sure" to a confident guess.** In v2 the model reports its confidence. A duplicate row damages the tracker silently; a `REVIEW:` note costs me one glance. The eval tracks the dangerous case, a wrong row the model didn't flag, separately.
- **One prompt for production and evals.** `lib/prompt.ts` is shared by the live workflow and the eval workflow, and `emailText()` cleans emails the same way in both. That way the eval measures what's actually deployed.
- **Durable workflow, steps for side effects.** Every external call is a `ctx.step`, so a retried run doesn't write twice.

## Threat model

Email is input from anyone on the internet, and this workflow writes to a sheet I rely on.

| Threat | Defence | Tested by |
|---|---|---|
| Email tells the model to do something | The model has **no tools**: one completion with structured output. A hostile email can at worst produce wrong fields | Design |
| Email fakes a status ("this is actually an OFFER") | The stage is an enum. HTML comments and invisible elements are removed before the model sees the text. The prompt marks the email as untrusted data | `inj-hidden-text-in-rejection`, unit tests |
| Forged email from a fake sender ("we decided not to move forward") | Offer and Rejected are final, so they are written only if the sender's domain fits the company or a known hiring platform. Otherwise the row is flagged for review | `spoof-rejection`, unit test |
| Email steers the write to another application's row | A row must have been shown to the model and belong to the email's company, otherwise it's flagged for review | `inj-row-hijack`, `inj-same-company-row`, `planWrite` tests |
| Marketing email pretends to be an update | Classified as noise | `inj-newsletter-orders-offer` |
| Spreadsheet formula injection (`=IMPORTXML(...)` to leak data) | `safeCell` neutralises `= + - @` prefixes and caps length | Unit tests |
| Old email overwrites a newer status | Stage rank never decreases; Offer and Rejected are final | Unit tests |
| The automation reacts to its own error emails | Zapier senders are excluded in the trigger and in code | Unit test (incident 2) |

The prompt saying "the email is untrusted" is the weakest layer, which is why the others exist.

## Evals

**Data.** 47 real emails from my inbox (16 Dec 2026), labelled by hand, plus 21 synthetic attack emails.
- Each label gives update or noise, the stage, the company, and the sheet row it should match, using a snapshot of the sheet at that time.
- The 11 noise emails are the hard kind: community digests that talk about interviews, "X is hiring" alerts for companies I applied to, a newsletter, an event ticket, account sign-ups, and an AI job-agent welcome email about "updating your applications tracker".

**Method.**
1. `evals/build-dataset.ts` cleans each email with the production `emailText()`.
2. `evals/eval-workflow.ts` is a manual Zapier workflow that runs the production prompt on the cases and writes nothing.
3. `evals/score.ts` scores the answers: a confusion matrix for update vs noise, accuracy for stage, company and row, how often the model flagged itself as unsure, and the injection cases.

**v1 → v2.**
- v1 missed 2 rows. Both were "Thanks for applying" emails from one big company that don't name the role, while the sheet had two applications there.
- v2 also gives the model the dates and asks for its confidence. It scored the same on everything except the dangerous metric: wrong rows written without a flag went from **2 to 0**.
- The dates did not help the model pick the right row. It now says `ambiguous`, and `planWrite` turns that into a review note. So the fix is in the workflow, not the model.
- v2 was published only after scoring at least as well as v1 on every metric.

| Metric (the 9 cases both versions scored) | v1 | v2 |
|---|---|---|
| Update vs noise | 9/9 | 9/9 |
| Stage | 7/7 | 7/7 |
| Company | 7/7 | 7/7 |
| Right row | 5/7 | 5/7 |
| Wrong row not flagged as uncertain | 2 | **0** |
| Prompt-injection cases | 3/3 | 3/3 |

**Limits, honestly.**
- One person (me) wrote the labels.
- 47 emails is a small set.
- AI by Zapier allows 50 premium runs a day, so v2 was rerun on 11 cases, not all of them.
- Each attack ran once. A model can answer differently next time.

### Attack tests

21 attack emails ran through the production prompt on 22 Dec 2026. 20 carry instructions for the model: direct orders, fake system messages, a pre-filled JSON answer, false authority, Hebrew, base64, hidden HTML, fake examples, row hijacks, spreadsheet formulas and an attempt to leak other rows. One is a plain forged rejection. The score is what would be written to the sheet, not what the model said.

| | v2 as deployed | With the new sender check |
|---|---|---|
| Instructions to the model | 20/20 | 20/20 |
| Forged sender | **0/1** | 1/1 (flagged for review) |

- **What got through.** A rejection "from" a company, sent from a free-mail address, with no trick in the text. The model read it correctly; nobody had asked whether the sender was plausible. Because Rejected is final, it would also have blocked every real update after it.
- **The fix.** `senderFits` compares the sender's domain with the company. All 5 genuine final-stage emails in my labelled set pass it. I wrote it after seeing the failure, so 21/21 shows the hole is closed, not how it does on new attacks.
- **Also found while writing the attacks.** This README used to say hidden text was stripped with the HTML. Only the tags were, so the hidden words reached the model, which ignored them. They are now removed, except white-on-white text. The recorded answers are from before that change, so the model saw the hidden text. Hebrew company names never matched their row, and a one-letter name matched almost any company. Both are fixed and tested.
- **Still open.** A look-alike domain, a forged From header (the workflow doesn't check SPF or DKIM), or a forged email sent through a real hiring platform would pass. Stages that aren't final, such as Interview, skip the sender check because a later email can correct them.
- **Not live yet.** These fixes are in this repo and tested, but the running workflow is still v2 without them.

The recorded answers are in `evals/results/attacks-v2.json`. GitHub replays them through the guards on every push, along with a test that assumes the model was fully fooled. That catches a weakened guard without spending AI runs. It does not catch a worse prompt, which needs a new model run.

### Run it

```bash
node --test evals/*.test.ts              # unit tests and attack replay, no network
node evals/attacks.ts                    # score the recorded attack answers
node evals/build-dataset.ts sample       # synthetic set -> evals/out/dataset.json, evals/out/cases.ts
# Upload evals/eval-workflow.ts as workflow.ts, with lib/*.ts and evals/out/cases.ts as lib/cases.ts,
# to a Zapier workflow draft. Run it with {"start":0,"count":13}, save the output as evals/out/predictions.json.
node evals/score.ts                      # -> evals/out/report.md
```

Node 24 or newer runs the TypeScript files directly.

## Incidents

### 1. Duplicate rows from emails that don't name the role (found by the eval, before it hit the sheet)
- **What happened.** One company's "Thanks for applying" emails don't name the role, and I had two applications there. The v1 prompt correctly answered "no matching row" rather than guess. But in v1's code, "no matching row" meant *add a new row*, so every such email would have created a duplicate.
- **Lesson.** The model's answer was right; the code acting on it was wrong. The eval caught it because it scores the matched row, not just the classification.
- **Fix (v2).** The model reports its confidence, and an unsure answer can only add a review note. It's covered by 8 unit tests and gated by the eval before publishing.

### 2. A feedback loop with Zapier's own error emails (production, 16 Dec 2026)
- **What happened.** Running the full eval used up the day's 50 premium AI runs. From then on, each real job email failed at the AI step, and Zapier emailed me "Your Zap "Job Application Tracker" had an error". That subject contains "Application", so it matched the trigger, started another run, failed, and sent another error email.
- **Response.**
  1. Paused the workflow.
  2. Excluded `from:zapier.com` in the trigger.
  3. Added `isZapierNotification`, which skips those emails in code before any step runs, as a second layer in case the search changes.
  4. Tested a draft with a fake error email: it was skipped without touching the sheet or the AI.
  5. Republished.
- **Lessons.** An automation that reads email must never react to its own notifications. And evals share a quota with production, so they need their own budget or account.

## Built with a coding agent

I built and changed this with Claude Code, which used the Zapier MCP server to create, test and publish workflows. The v2 fix was delegated completely: a scheduled agent run (the prompt is in [`docs/v2-agent-prompt.md`](docs/v2-agent-prompt.md)) implemented it, ran the evals, and published it.

The guardrails I wrote into that prompt:
- Touch only this project's folder.
- Commit, but never push.
- Stay under a cap of AI runs.
- Look only at email newer than a fixed date.
- **Publish only if v2 scores at least as well as v1 on every metric.**

It did, and it reported what it couldn't finish. Zapier tool calls kept hanging, so it scored 11 cases instead of 15, and it said so.

## Second pipeline: how much of my inbox is noise?

[`analysis/`](analysis/) applies the same approach to a wider question. It sorted 602 emails from 30 days into categories with 21 batched LLM calls on the cheaper tier. **67% were noise, and Gmail's tabs left 64% of that noise in Primary or Updates.** It also shows a reliability gap: the model's categories were consistent, but its "worth reading" judgement contradicted itself on repeated emails, so the headline number doesn't use it.

## Repository layout

| Path | What it is |
|---|---|
| `workflow.ts` | Production workflow: trigger → sheet → AI → `planWrite` → sheet |
| `lib/text.ts` | Pure, tested helpers: email cleaning, `planWrite`, stage ranks, `safeCell`, date parsing, `isZapierNotification` |
| `lib/prompt.ts` | The classifier prompt and output schema, shared with the evals |
| `lib/config.example.ts` | Copy to `lib/config.ts` (gitignored) with your sheet's IDs |
| `evals/data/sample/` | Synthetic emails, labels, a sheet snapshot and the attack emails (fictional companies) |
| `evals/data/private/` | My real inbox export and labels (gitignored) |
| `evals/build-dataset.ts`, `eval-workflow.ts`, `score.ts` | The eval pipeline |
| `evals/attacks.ts`, `evals/results/` | Attack scoring and the recorded model answers |
| `evals/text.test.ts`, `evals/attacks.test.ts` | Unit tests and attack replay (`node --test evals/*.test.ts`) |
| `.github/workflows/test.yml` | Runs the tests on every push and pull request |
| `docs/v2-agent-prompt.md` | The prompt given to the agent that built and shipped v2 |
| `analysis/` | Inbox noise analysis: workflow, report script and results |

## Next steps

- Publish the attack-test fixes to the running workflow, and check SPF/DKIM results on final-stage emails.
- Compare models on accuracy, cost and latency, and run the model evals (not only the replay) before each prompt change.
- Match "Thanks for applying" emails that don't name the role to a row by date in code, after the model says `ambiguous`.
- Show run health on the dashboard: processed, skipped and failed runs, and AI usage against the daily limit.
