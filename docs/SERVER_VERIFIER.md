# Server-side answer verification — phased plan

Goal (Ayad, 2026-12-25): nobody should be able to see the answers.
Today every answer, alias, fact and validPool ships to the browser
(RTDB public read + static `data/*.json`), so a programmer can read them
and cheat slowly. This phase builds the replacement; answers are hidden
only after deploy + rules delta + static redaction cutover (below).
Nothing here is live yet: the client flag is empty/disabled.

## Architecture

Cloudflare Worker (`worker/`, separate from the site Worker) +
Durable Object per round (strongly consistent attempts/score) +
Durable Object per daily claim (window+uid).

Endpoints (JSON POST, CORS: live + preview origins of this site only):

- `POST /api/bank/titles` → question/daily titles, category, lang, total,
  ranks. No names/aliases/facts/validPool. Lets the enabled client render
  category counts without downloading answers.
- `POST /api/round/start {mode, lang, category?, excludeIds?, roomCode?, timerSecs?}`
  → `{roundId, question:{id,title,category,lang,total,ranks}, expiresAt, score, attemptsLeft, foundItems}`
- `POST /api/round/join {roundId}` (rooms: guest joins host's round)
- `POST /api/round/guess {roundId, guess}` →
  `{result: correct|close-wrong|unrecognized|already_found, rank?, name?, fact?, scoreDelta, score, found, attemptsLeft, questionDone}`
- `POST /api/round/hint {roundId}` → `{rank, firstLetter, fact, scoreDelta:-50, ...}`
- `POST /api/round/next {roundId}` (Golden Minute next question)
- `POST /api/round/finish {roundId, reveal}` → full items + HMAC-signed
  result token `{uid, mode, score, found, questionId, dailyWindowId, jti=roundId, finishedAt}`
- `POST /api/result/verify {token}` → verifies a signed result.
- `GET /api/health`

Modes: solo (guest allowed, IP-bound + rate-limited), daily (registered
only — anonymous and legacy `@sullam-guest.local` rejected; one claim per
8h Baghdad window per uid, repeat start resumes the same round, finished
claim returns `already_played`), speed/Golden Minute (60s server deadline,
continuous questions, difficulty level every 10 correct, hints capped 3
across the run), room (host starts, server picks the question, guests
join by roundId, per-player state, reveal locked until player done / all
done / timer expired).

Scoring parity with `js/app.js`: rank 1/2/3-10 = 30/20/10; room combo
`min(10,(combo-1)*2)` + speed `min(5,floor(secsLeft/18))` from the server
deadline; attempts 5; unrecognized free; hints −50, score ≥ 50, cap 3
(room 1). Matching is `js/validation.js` ported verbatim
(`worker/src/validation.js`): بركر counts, fragments don't.

Auth: Firebase ID token verified in-Worker (RS256 only, Google
securetoken JWKS with one refetch on unknown kid for rotation, aud/iss
pinned to `sullam-c9522`, token size cap 8KB); banned check via RTDB
with the verifier credential. Client sends a fresh token per call
(`SullamMultiplayer.getIdToken`), never persists it.
**email_verified policy (explicit):** registered = non-anonymous,
non-legacy-guest-pin, AND (Google provider OR `email_verified`).
Unverified email/password accounts can play solo/rooms but are not
registered for Daily/leaderboard-bearing modes — disposable-account
resistance. If Ayad wants unverified email to count, that is a product
decision to change in `worker/src/auth.js`, not a silent default.

Question bank: Worker reads RTDB `questions`/`daily` via REST as a
**dedicated verifier Auth user** (`VERIFIER_EMAIL`/`VERIFIER_PASSWORD`
secrets, Identity Toolkit sign-in, ID token cached ~50min) so admin
edits keep working with least privilege — rules grant that uid read on
`questions`/`daily` and `players/*/banned` only. `FIREBASE_DB_SECRET`
remains only as an interim fallback in code: **a database secret is
full-admin equivalent** (bypasses every rule, read/write the whole DB),
so if it is ever configured the Worker's blast radius is the entire
database; rotate it in the Firebase console as soon as the verifier
user works, and never set it again. Static
`data/*.json` from the site origin is a transition fallback (English pool
currently exists only as `data/questions-en.json`; import it into RTDB
before cutover or the Worker keeps fetching the static file server-side).
60s in-isolate cache.

Anti-abuse / oracle economics: crypto-random 128-bit roundIds with a
**uniform 404** for round-not-found vs not-owner (no enumeration),
server-counted attempts/score, **60 total guesses per player-round
including unrecognized** (per Golden run, not per question), 200ms
minimum guess interval, per-IP **and per-identity** round-start rate
limits, 2KB body cap + 120-char guess cap, strict JSON (malformed →
400, no stack/message leak), round expiry + DO alarm cleanup.
Question selection is server-side in every mode: solo accepts
category/lang only (`questionId` is never read), Daily is derived from
the server Baghdad window, Golden sequence is server-picked, room host
cannot pick/reroll. Signed result tokens are **single-use**: `jti`
bound to round+player, uid/mode/window in payload, `exp` ≤ 5min,
constant-time `subtle.verify`, consumption tracked in a per-jti
Durable Object — replayed verify is rejected. Architecture decision:
**separate `sullam-verifier` Worker** for Phase 1 isolation (own
deploy/secrets/rollback; CSP `connect-src` pinned to its exact origin).
Same-Worker `/api/*` on the site Worker would remove CORS/CSP surface
and one deploy, at the cost of coupling verifier secrets/DOs to the
site deploy; migration is mechanical later (move `worker/src` behind a
fetch handler) if Ayad prefers one Worker.

## Leakage analysis (challenging our own design)

- Titles/categories/lang/total are public by design (needed to play).
  A title like "Top 10 most spoken languages" reveals the topic, not the
  ranked answers.
- `validPool` never ships; but the unrecognized vs close-wrong distinction
  is an oracle: a script can probe dictionary words to learn which are
  "real" — it still costs an attempt for every real non-answer, and rate
  limits bound probing. This matches today's game feel; removing the
  distinction (every wrong guess costs an attempt) is a product decision
  for Ayad, not a silent change.
- Facts ship only for found items and hinted ranks (hint fact is today's
  behavior; it can narrow one answer for −50 — intended trade).
- Error messages carry no answer data; `already_found` confirms only what
  the player already found.
- Timing: guess latency does not depend on correctness in a usable way
  (same code path, network noise dominates).
- Daily question id/title are the same for everyone in a window by design;
  answers stay server-side, claim is server-enforced.
- Room question is server-picked; host cannot cherry-pick or reroll
  (rematch = new server round). Room *client* integration is Phase 2:
  host writes `verifierRoundId` into the RTDB room instead of
  `questionId`, guests call `/api/round/join`, guesses go to the Worker,
  `syncScore` remains display-only from server responses.
- Signed token proves the Worker computed the score; RTDB rules cannot
  verify HMAC, so leaderboard trust upgrades only when the Worker writes
  stats/leaderboards itself (Phase 2) and rules deny direct client writes.
  Until then `recordResult` remains client-written (caps already applied)
  and the token is stored client-side as proof for the migration.

## What remains public until cutover (honest exposure)

1. Static `data/questions.json`, `data/questions-en.json`, `data/daily.json`
   in the public repo and on the site — full answers.
2. RTDB `questions`/`daily` public read (current rules) — full answers.
3. Client flag disabled → current gameplay downloads answers as today.
Deploying the Worker alone hides nothing; all three cutover steps below
are required.

## Cutover checklist (in order, each verified on preview first)

1. Ayad approves creating the `sullam-verifier` Worker on his Cloudflare
   account (mhamadfaruq28@gmail.com), creating a dedicated verifier
   Auth user in Firebase (ayadmuayed1133@gmail.com), and setting secrets
   by name: `RESULT_SIGNING_SECRET` (long random), `VERIFIER_EMAIL`,
   `VERIFIER_PASSWORD`, plus the public `FIREBASE_API_KEY` var.
   `FIREBASE_DB_SECRET` only if the verifier user cannot be created yet
   (full-admin blast radius, rotate after). Values go into
   Cloudflare/Firebase consoles only, never chat/repo.
2. `cd worker && npx wrangler deploy` (see worker/README.md). Smoke test
   `/api/health`, titles, a guest solo round end-to-end.
3. Set `window.SULLAM_VERIFIER_URL` in `js/verifier-config.js` to the
   Worker origin on the preview branch (`_headers` connect-src is
   already pinned to `https://sullam-verifier.mhamadfaruq28.workers.dev`;
   update both together if the subdomain differs). Playtest solo /
   daily / golden / EN on preview. Rollback = empty the flag.
4. Import English questions into RTDB (admin) so the bank is RTDB-only;
   remove the static fallback in `worker/src/bank.js`.
5. Rules delta (separate Ayad approval; do not bundle with other rules
   changes): `questions` and `daily` become admin-write, **no public
   read**; `categories` stays public-read. Exact delta:
   ```json
   "questions": { ".read": "auth != null && (auth.uid === '__ADMIN_UID__' || auth.uid === '__VERIFIER_UID__')",
                  ".write": "auth != null && auth.uid === '__ADMIN_UID__'" },
   "daily":     { ".read": "auth != null && (auth.uid === '__ADMIN_UID__' || auth.uid === '__VERIFIER_UID__')",
                  ".write": "auth != null && auth.uid === '__ADMIN_UID__'" }
   ```
   plus `players/$uid/banned` readable by `__VERIFIER_UID__` for the ban
   check. (Admin panel reads with Ayad's admin auth — verify admin
   question list still loads in the simulator/preview before publishing
   rules. Only if the interim DB secret is used does the Worker bypass
   rules entirely — another reason to prefer the verifier user.)
6. Static redaction: `node scripts/redact-data.mjs data-redacted`, review,
   replace `data/questions.json|questions-en.json|daily.json` with the
   titles-only versions (or delete them once nothing fetches them).
   **Honesty:** the repo is public and git history retains the existing
   27 questions' answers (15 AR + 8 EN + 4 daily) permanently — anyone
   who already cloned/forked keeps them. Cutover hides answers from
   *future* players only for questions they have not seen; real secrecy
   for the existing bank requires rotating/expanding the question pool
   after cutover (new questions never published client-side). History
   rewrite does not recall existing clones.
   **Atomic cutover sequence:** deploy Worker → preview flag on +
   playtest → import EN to RTDB → publish rules delta → redact static
   data → live flag on, all in one sitting; any gap (flag on before
   rules/redaction) leaves answers readable via the old paths, and
   rules/redaction before the Worker works breaks the game. Verify
   after each step; rollback is flag-off only until rules publish,
   after which rollback must also restore rules + static data.
7. Phase 2: room client integration + Worker-written stats/leaderboards
   + rules denying direct client score writes. Only then is score
   forgery closed, not just answer visibility.

## Costs

Workers free tier: 100k requests/day; a round is ~10-20 requests, so
thousands of rounds/day fit. Durable Objects (SQLite) are included on
the free plan with request/storage limits far above this game's scale.
No KV, no paid Firebase plan needed. Watch: DO requests count per guess.

## Risks

- Worker/DO outage or free-quota exhaustion (100k req/day; a probing
  script can burn it — rate limits + guess caps slow this, they do not
  eliminate it) = verified modes unplayable. Client behavior when the
  verifier is enabled is **fail-closed**: titles/start/guess failures
  show an error toast and never silently fall back to client-side
  answers. Flag rollback restores client mode instantly (but re-exposes
  answers — emergency only, and impossible after rules+redaction
  without also restoring those).
- Bank cache 60s: admin edits appear within a minute.
- Guest IP binding: shared NAT (household/café) guests share a playerKey
  per round only if they somehow share a roundId — solo rounds are
  unguessable, so impact is negligible; IP change mid-round locks a guest
  round (registered play unaffected).
- Daily resume: abandoning and returning resumes the same round/state —
  intentional, prevents retry farming without punishing disconnects.

## v79 audit fixes (2026-12-26, preview branch)
- Worker fail-closed room binding/join membership, timer from RTDB, ban check
  fail-closed for room/daily/join, solo/daily reveal-farming gate, RTDB-only
  bank (static fallback removed), JWKS refetch throttle + fetch timeouts.
- Repo `database.rules.json` updated (room roster/roundId/online, finished
  status, verified-email leaderboard writes) — NOT live until published as a
  delta on the live rules export (repo file lacks verifier grant; never paste
  it wholesale). Client writes roster/roundId/online/status=finished, so
  publish the rules delta BEFORE or WITH the preview upload, else those
  writes are denied (game still plays; rematch/reveal degrade).
- Server-side result recording still deferred: recordResult is now
  transactional + cleanName + verified-only, but scores remain client-written
  within rules caps. Signed result token exists for a future verifier
  record endpoint (needs scoped verifier write grant in live rules).
