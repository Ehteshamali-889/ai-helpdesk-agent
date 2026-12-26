# Rules for AI coding tools in this repo
- Plain JavaScript (ESM), Node 22+. Keep it small and readable; comments explain why.
- Permissions are checked in code, never only in a prompt. Money actions need human approval.
- shop and customerId come from the server, never from model output.
- Every change keeps 100% test coverage (`npm run test:all`). Tests never call real models.
- After changing a prompt, model or retrieval setting run `npm run eval` and compare.
- Never read or commit `.env`, `env.yaml` or key files.
