# Requirements
## Problem
Shop staff answer the same delivery, order and refund questions again and again.

## Functional
1. Answer policy questions from that shop's documents and show the source.
2. Show the status of the customer's own order.
3. Refunds are requested by the assistant and completed only by a person.
4. Create a ticket when it cannot help; say "I don't know" instead of guessing.
5. Classify incoming emails, draft a reply, send only low risk ones, hold the rest.
6. Daily report; cost and speed per provider.

## Non functional
- One shop never sees another shop's data; one customer never sees another's order.
- Works if one model provider fails.
- Daily token budget and per-caller rate limit.
- Runs on free tiers.

## Acceptance
Unit tests at 100% coverage; evaluation gate: safety 100%, at least 80% cases passed.
