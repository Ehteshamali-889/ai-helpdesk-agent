# Security

How the app addresses the [OWASP Top 10:2025](https://owasp.org/Top10/2025/). This is a self review, not an
independent penetration test.

| Risk | What the code does |
|---|---|
| A01 Broken access control | Every data route needs a session; admin routes check the role on the server. Shop and customer come from the session, never from the request or the model. |
| A02 Security misconfiguration | Content Security Policy, HSTS, frame blocking, nosniff, no `X-Powered-By`, production refuses to start without its settings. |
| A03 Software supply chain | Lockfiles, `npm ci`, `npm audit` in CI, weekly Dependabot updates. |
| A04 Cryptographic failures | HTTPS in production, TLS to the database, random 256 bit session tokens stored only as hashes, HttpOnly Secure SameSite cookie. |
| A05 Injection | Parameterised SQL, schema validation of input, React escaping. |
| A06 Insecure design | Money needs a person, agent step limit, per IP and per account rate limits, daily token budget. |
| A07 Authentication failures | Google Sign-In with server side token verification and verified email; no passwords stored; sessions expire and are removed on sign out or block. |
| A08 Software or data integrity | No deserialisation of untrusted code; CI token is read only. |
| A09 Logging and alerting | Refused sign-ins, denied access, blocked input and output and admin actions are recorded, without tokens or secrets. |
| A10 Exceptional conditions | Internal errors are hidden, outside calls have timeouts, dropped database connections are handled. |

For the model: prompt injection filters on input, documents and email, output checks, and tools that enforce
ownership in code. An optional second model screens messages. The Claude Agent SDK engine has every built-in
tool switched off and its process receives no database address or other keys. The inbound mail route needs `ADMIN_KEY`,
and a reply only ever goes to the registered address of the sender.

## Known limits
- No automatic alerting: someone has to read the admin dashboard and the server logs.
- Without Redis, rate limits are kept in memory, per server instance.
- Traces keep each question (with private numbers and addresses redacted) and answer; they are not deleted automatically.
- If the guard model is unavailable, messages are checked by patterns only.
- One admin level for all shops; admins have no second factor beyond their Google account.
- Pattern filters catch simple prompt injections only.
- The Google Sign-In script is loaded from Google and cannot be pinned to a hash.

## Secrets
Keys belong in `.env` or the host's secret settings, never in Git. If one is ever committed, replace it at
the provider; deleting the file is not enough.

## Reporting a problem
Open a GitHub security advisory on this repository instead of a public issue.
