# Firebase RTDB rules — DEPLOYED 2026-12-25

`database.rules.json` in the repo root is the source of the rules now
**live** in the Firebase console. Timeline (Baghdad time, 2026-12-25):

- **19:12** — suggestions fix published: RTDB rules have no
  `numChildren()`, so the suggestion `items` cap became explicit
  index children `0`–`9` with `$other` denied (repo commit `a21ae69`).
- **19:37** — full hardened rules published from this file, with the
  real admin UID substituted **in the console copy only** (the repo
  keeps the `__ADMIN_UID__` placeholder; never commit the real UID),
  keeping the 19:12 suggestions fix.
- **19:42** — correction published for the live adaptations below.

Preview verification after deploy passed: guest entry, solo play,
challenge leaderboard tab loading, private room creation, and a test
suggestion submission was accepted.

Features this activated:

- **Daily claim-at-start** (`dailyClaims/...`): create-only claim when
  a Daily attempt starts; abandoning now uses the attempt.
- **Challenge leaderboard** (`leaderboardChallenge/...`): create-only
  per window per registered account, score ≤ 130.
- **Suggestions** including the `lang` field are accepted again.

## Live adaptations (repo synced to what is published)

The Rules simulator rejected parts of the original draft, so the live
rules — and now this repo copy — differ from the first draft:

- **No `numChildren()` anywhere.** RTDB rules do not provide it.
  Array-like caps use explicit index children instead: suggestion
  `items` and `dailyLock.slots` allow indices `0`–`9` only, with
  `$other` denied (slots values are `correct`/`hint`/`empty`).
- **Room capacity is NOT enforced by rules.** Counting room players
  needed `numChildren()`, which does not exist, so the creation-time
  player-count check and the join capacity check (6 public / 12
  private) were removed as unimplementable in rules. Capacity is
  **client-enforced only** until the server verifier exists. What
  rules still enforce: joining only while `status === 'lobby'`, own
  player node only, score/found/attempts delta limits, emote
  whitelist.
- **Room codes are 6–8 chars after `SL`.** The pattern was widened
  from `^SL[A-Z0-9]{6}$` to `^SL[A-Z0-9]{6,8}$` (rooms and
  matchmaking `roomCode`) because the app generates 8-char codes.
- **Room creation does not require a `players` child.** The app
  creates the room before writing the host's player entry, so
  creation requires only `hostUid === auth.uid` (and not banned);
  the host player entry then joins under the lobby-only rule.

## Before any future redeploy — mandatory steps

1. **Export the current live rules first** (Firebase console → Realtime
   Database → Rules → copy everything into a dated backup file). That copy
   is the rollback. Do not skip this.
2. Replace **every** occurrence of `__ADMIN_UID__` in
   `database.rules.json` with the real admin account UID (the UID the
   admin panel shows / the one already present in the current live rules).
   There are 16 occurrences; a missed one silently disables that admin
   path. Never commit the real UID back into the public repo — replace it
   only in the copy you paste into the console.
3. **Test in the Rules Simulator** (console → Realtime Database → Rules →
   Simulator) before publishing. These rules were written against the
   client code paths but were **not** run against an emulator. Minimum
   simulator checks:
   - Unauthenticated: read `questions`, `categories`, `daily` → allow.
     Read `players`, `rooms/SLXXXXXX`, `suggestions` → deny.
     Create `suggestions/<id>` with the exact client payload **including
     `lang: "ar"`** → allow (this is the field whose absence from the old
     rules rejected every suggestion). Same payload with
     `status: "approved"` → deny. Update/delete an existing suggestion
     unauthenticated → deny.
   - Guest (anonymous auth): claim `usernames/<key>` = own uid → allow;
     claim a taken key → deny; delete own claim → allow; delete another
     player's claim → deny. Write own `players/<uid>/name` → allow; write
     own `players/<uid>/banned` → deny; write another player's record →
     deny. Create room with self as `hostUid` (no `players` child yet,
     code `SL` + 6–8 chars) → allow; create room with someone else as
     host → deny; join a lobby room → allow; join a `playing` room as a
     new player → deny; write another player's room score → deny; change
     room `visibility`/`lang` after creation → deny; host sets
     `timerSecs: 45` → deny, `90` → allow.
   - Registered (Google/password): create
     `leaderboardChallenge/<window>/<own uid>` score 130 → allow; second
     write to the same path → deny; score 131 → deny; write under another
     uid → deny. Create `dailyClaims/<window>/<own uid>` → allow; repeat
     → deny. Guest attempting either → deny.
   - Stats: `players/<uid>/stats` update with games +1, totalScore +130,
     totalFound +10 → allow; totalScore +10000 in one write → deny;
     decreasing totalScore → deny. **Also test with a copy of a real
     existing stats object** (legacy `days` entries must have
     `games`/`score` children or the whole update is rejected).
   - Admin UID: read `players`, `suggestions`; PUT a question; PATCH
     suggestion status; DELETE a player, a username, a Golden entry;
     PUT `players/<uid>/banned` → all allow.
   - Banned user (set `players/<uid>/banned = true` in a test copy):
     room create/join, username claim, leaderboard and claim writes →
     deny.
4. Publish, then immediately test on the **preview** site: guest entry
   with a fresh username, guest sign-out and reusing the same username,
   a suggestion submission, Daily start/finish (registered), challenge
   leaderboard tab, private room create/join/start, public matchmaking,
   admin login + players tab + question save. If anything legitimate is
   denied, roll back by re-publishing the exported old rules and fix the
   draft — do not loosen rules live under pressure.

## What Ayad approved when these rules were published

- Questions/categories/daily stay public-read; only the admin UID can
  write them.
- Suggestions: anyone can **create** one (the form sends no auth token
  today), with a strict field whitelist **including `lang`**; only admin
  can read, approve/reject, or delete. Spam is still possible (no App
  Check / rate limit in rules) — that needs a later step.
- Players: each account reads/writes only its own record, field by field.
  `banned` is admin-only and banned accounts are denied room, username,
  leaderboard and claim writes. `email` must match the auth token.
  `usernameKey` must point at a username claim the account actually owns.
  Avatar choice is validated against the points threshold. Stats can
  only grow, in bounded steps (games +1, score +600, found +60 per
  write) — this slows forged results, it does not prove play.
- Usernames: create-only for your own uid, delete only your own claim,
  reserved names blocked. This is what makes guest sign-out release and
  rename release safe.
- Rooms: no listing/enumeration of `rooms`; you must know the code
  (`SL` + 6–8 chars). Creation requires `hostUid === auth.uid`; the
  host player entry is written after creation. Host, visibility and
  language are immutable after creation (host migration only when the
  old host has left). Timer must be 60/90/120. Joining only in the
  lobby. Room capacity (6 public / 12 private) is client-enforced
  only — rules cannot count players (no `numChildren()`), so a
  modified client could overfill a lobby until the server verifier
  exists. Players write only their own room node, with
  score/found/attempts delta limits and an emote whitelist.
- Matchmaking: an entry must reference your own public lobby room.
  Signed-in users can still read the queue (the client needs it to find
  a match), so waiting public room codes are enumerable until matching
  moves server-side.
- Leaderboards: Golden/daily/weekly entries are own-uid, registered-only,
  bounded deltas. Challenge board is create-only per 8-hour window,
  score ≤ 130. Daily claims are create-only per window, registered-only.
- Legacy `leaderboard/` and `users/` nodes are explicitly closed.

## Known limitations (honest list)

- Answers still ship to the browser; a programmer can cheat solo/Daily/
  room scores. Rules bound the damage per write; real anti-cheat needs a
  server verifier (e.g. Cloudflare Worker) holding the answers.
- Rules cannot compute the Baghdad date/window from `now`, so a claim or
  challenge entry for a *different* window string is not rejected by
  date — it is still create-only per window per account, and timestamps
  must be server-fresh, but window correctness is client-asserted.
- Suggestions are unauthenticated creates: field-validated, but spammable.
  Next step would be sending the auth token from the client and binding
  `authorUid` (the field is already whitelisted) plus App Check.
- Matchmaking queue is readable by signed-in users (see above).
- No cooldown between result writes in rules; repeated bounded writes can
  still inflate stats slowly. A server verifier is the real fix.
- Room capacity is client-enforced only (see Live adaptations): rules
  cannot count room players, so lobby size limits do not bind a
  modified client until the server verifier exists.
