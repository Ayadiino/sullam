# sullam-verifier Worker

Server-side answer verification for sullam. Design, leakage analysis and
cutover: `docs/SERVER_VERIFIER.md`. Phase 1 + Phase 2 (rooms wired to the Worker, Golden finish fail-closed,
health bank-source surface) are built and unit-tested locally; **deployed to preview workers.dev**. Client flag (`js/verifier-config.js`) is empty.

## Layout

- `src/index.js` — HTTP endpoints, CORS, rate limits, `RoundDO`
  (round + daily-claim state).
- `src/core.js` — pure round logic (scoring parity with `js/app.js`),
  daily window/pick, signed results. Unit-tested, no network.
- `src/validation.js` — close-answer matching ported from
  `js/validation.js` (keep in sync until cutover removes the client copy).
- `src/bank.js` — RTDB-first question bank with static transition fallback.
- `src/auth.js` — Firebase ID-token verification (JWKS, aud/iss pinned).
- `test/core.test.mjs` — `node --test worker/test/core.test.mjs`

## Deploy (needs Ayad's approval + his Cloudflare account)

```sh
cd worker
npx wrangler login            # mhamadfaruq28@gmail.com (site account)
npx wrangler secret put RESULT_SIGNING_SECRET   # long random value
npx wrangler secret put VERIFIER_EMAIL          # dedicated verifier Auth user
npx wrangler secret put VERIFIER_PASSWORD
# set FIREBASE_API_KEY var in wrangler.toml (public web key)
# FIREBASE_DB_SECRET is interim fallback ONLY (full-admin equivalent);
# prefer the verifier user and rotate the secret if it was ever set.
npx wrangler deploy
curl https://sullam-verifier.<account>.workers.dev/api/health
```

Secrets by name only — values never go in chat, repo, or this file.
`FIREBASE_DB_URL` / `SITE_ORIGIN` are public vars in `wrangler.toml`.

Then, on the preview branch only: set `window.SULLAM_VERIFIER_URL` in
`js/verifier-config.js` (`_headers` connect-src is already pinned to
the exact verifier origin), playtest, and follow the cutover checklist in
`docs/SERVER_VERIFIER.md` (rules delta + static redaction are separate
approved steps).

## Rollback

Empty `SULLAM_VERIFIER_URL` → client returns to today's gameplay
immediately. Deleting the Worker is safe; round state is ephemeral.

## Workers Builds (GitHub) settings

If deploying via Cloudflare Workers Builds instead of local wrangler:

- Repository: `Ayadiino/sullam`, production branch for preview testing:
  `feature/multiplayer-gmail`
- Root directory: `worker`
- Build command: *(empty)*
- Deploy command: `npx wrangler deploy`
- `worker/package.json` pins `wrangler` as a devDependency so the
  default install works; secrets are set in the dashboard
  (Settings → Variables and Secrets), never in the repo.

`GET /api/health` reports `bankSource` (`rtdb`/`static`/`none`),
`verifierAuth` (boolean), and question counts — no secret values — so a
silent fallback to static files is visible immediately after deploy.
