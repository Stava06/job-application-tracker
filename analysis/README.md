# How much of my inbox is noise?

A second LLM pipeline built on the same approach as the tracker. It sorts every email I received in 30 days into categories and measures how much of it I never needed.

**602 emails in 30 days (20 a day). Two-thirds of them (405, 67%) were noise:** job alerts, promotions, newsletters and social notifications. Only **3** were written to me by a person.

## Findings

- **I never open noise.** 97% of it was still unread, compared with 92% of all mail. A job search makes this worse: job alerts alone were 159 emails (26%), and I opened 1% of them.
- **Gmail's tabs don't catch most of it.** 258 noise emails (64%) landed in Primary or Updates, not in Promotions or Social. Gmail sends job alerts to Updates, next to real replies from employers.
- **It's easy to stop.** 97% of the noise carries an unsubscribe header. Two job platforms account for 186 emails (31% of all mail), and six other brands, mostly shops, for another 102.
- **What matters is buried under the noise.** The other third (197 emails) includes application updates, receipts, sign-in codes and government notices.

## Method

1. **Fetch** (`analysis/workflow.ts`, a manual Zapier workflow that writes nothing). It runs one Gmail search per day, and splits a day in half when it is busy. It keeps only light metadata: sender, subject, a 220-character preview, Gmail's labels, and whether there is an unsubscribe header. Invisible padding characters are stripped from previews.
2. **Classify** with AI by Zapier on the standard tier, in batches of 30. That was 21 calls for 602 emails, and it used none of the daily premium runs the tracker depends on.
   - Each email gets one of 10 categories, plus the model's yes/no on whether it was worth reading.
   - The prompt treats emails as untrusted data, the same as the tracker.
3. **Report** (`analysis/report.ts`). It produces the counts, how many were never opened, how the LLM's category compares with Gmail's own tab, and the biggest bulk senders.

The whole run took about 9 minutes.

## How reliable is it?

- **Categories: good.** I checked 40 random emails by hand; 38 were clearly right and 2 were debatable, both mailing lists that could be a promotion or a newsletter. The same sender and subject got the same category in 89% of repeats (66 of 74).
- **"Worth reading": not reliable.** It agreed with itself in only 84% of repeats. The same LinkedIn job alert was judged "yes" in one batch and "no" in another, and 67 of 159 job alerts were marked "yes". I report it but don't build on it. The headline number uses categories only.
- **Why the difference:** a category is a fact about the email, while "worth reading" is a judgement that depends on which other emails share the batch. Fixing it would take a clearer definition, or classifying one email at a time, at more cost.
- **Not covered:** the spam folder, and email I sent.

## Privacy

Real results stay on my machine in `analysis/out/`, which git ignores. Only aggregates are published.
- The report prints no subjects, previews or personal senders.
- With `--public` it names only job platforms. Every other bulk sender becomes "sender A (promotion)", so the report doesn't reveal which shops email me.

## Run it

```bash
# 1. Upload analysis/workflow.ts as workflow.ts to a manual Zapier workflow with a Gmail connection
#    aliased "gmail". Run the draft with {"endEpoch": <unix seconds>, "days": 30, "windowHours": 24, "batchSize": 30}.
# 2. Save the run's output as analysis/out/run.json, then:
node analysis/report.ts analysis/out/run.json --public   # -> analysis/out/report.md
```

## Results (30 days to 18 Dec 2026)

## By category
| Category | Emails | Share | Unread | Noise? |
|---|---|---|---|---|
| promotion | 169 | 28% | 94% | yes |
| job_alert | 159 | 26% | 99% | yes |
| notification | 62 | 10% | 85% |  |
| job_search | 52 | 9% | 73% |  |
| newsletter | 50 | 8% | 98% | yes |
| transactional | 47 | 8% | 87% |  |
| security | 33 | 5% | 91% |  |
| social | 27 | 4% | 96% | yes |
| personal | 3 | 0% | 67% |  |

## LLM category vs Gmail tab
| LLM \ Gmail | personal | updates | promotions | social | forums |
|---|---|---|---|---|---|
| promotion | 4 | 45 | 120 |  |  |
| job_alert | 7 | 152 |  |  |  |
| notification | 7 | 48 | 6 | 1 |  |
| job_search | 3 | 48 | 1 |  |  |
| newsletter | 3 | 32 | 15 |  |  |
| transactional | 4 | 43 |  |  |  |
| security | 3 | 30 |  |  |  |
| social |  | 15 |  | 12 |  |
| personal | 2 | 1 |  |  |  |

## Biggest bulk senders of noise
| Domain | Emails | Unread |
|---|---|---|
| linkedin.com | 146 | 99% |
| glassdoor.com | 40 | 100% |
| sender A (promotion) | 39 | 97% |
| sender B (promotion) | 17 | 94% |
| sender C (promotion) | 13 | 92% |
| sender D (promotion) | 13 | 92% |
| sender E (promotion) | 10 | 90% |
| sender F (promotion) | 10 | 100% |


## Next

- **Act on it:** a weekly workflow that lists the top unsubscribe candidates, never opened in 30 days with an unsubscribe header, and lets me approve each one.
- **Score the category step** on a hand-labelled set, the way the tracker is scored.
