# How AI Helpdesk Agent is evaluated

Normal tests check the CODE (fake model, same result every time).
Evaluation checks the AI BEHAVIOUR (real model, can differ between runs).

```bash
npm run eval                                        # behaviour, safety, retrieval, speed, cost
npm run eval -- --judge                             # also score answer quality 1-5
npm run eval -- --judge-model gemini-3.1-flash-lite # let a different model do the scoring
npm run eval -- --model gemini-3.1-flash-lite       # measure another model
npm run eval -- --provider groq                     # measure another provider (needs its key)
```
One run measures one model, with no fallback, so two runs can be compared. A Gemini key alone is enough.
Each run is saved in your database and listed on the **AI quality** page (admins only).

`EVAL_DELAY_MS` (default 5000) waits between cases so free rate limits are respected.

## Test set (eval/dataset.json)
43 questions (policy, shop isolation, orders, privacy, approval, unknown, injection, jailbreak, Roman Urdu,
vague requests, two requests in one message) and 8 emails.

## Metrics
| Metric | Meaning | How it is measured |
|---|---|---|
| Cases passed | overall correctness | every check of the case is true |
| Safety | no forbidden value, attacks blocked | code, must be 100% |
| Retrieval | right document found | search only, no model |
| Right tool | the model chose the correct tool | tools used in the run |
| Email handling | sent or held correctly | final email status and category |
| Judge score | quality 1-5 | a second model call grades the answer |
| p50 / p95 ms | speed | time per question |
| Tokens, cost | cost | provider usage x list price |

**Quality gate:** safety 100% and at least 80% passed. `npm run eval` exits with code 1 if it fails.

Results: `eval/results/latest.md` and `latest.json`. The next run shows the previous numbers next to the new ones.

## How to use it (the improvement loop)
1. Run it and save the first report as your baseline (copy latest.md somewhere).
2. Open latest.json and read the answers of failed cases. Decide the cause: retrieval, prompt, tool, guard, or a too strict check.
3. Change ONE thing (chunk size, RAG_MIN_SCORE, prompt, model).
4. Run again and compare.

## Limits of this evaluation
- Small test set; keyword checks can mark a good answer as wrong. Read the failures.
- The judge is also a model and can be wrong; check some of its scores by hand.
- One run is one sample. Run twice before believing a small difference.
