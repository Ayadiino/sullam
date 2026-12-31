# Remaining after v2.0 publish — prepared package

Live: sullam.xyz v2.0 (internal ?v=166). Client published before
Phase A/B, so rules+verifier must follow promptly; old-tab note in
INFRASTRUCTURE.md applies in reverse: do Phase A, deploy verifier,
verify live, then Phase B.

## 1. Firebase rules delta (browser/console, ayadmuayed1133@gmail.com, sullam-c9522)
- Export fresh live rules first (dated backup = rollback + delta base).
- NEVER paste repo database.rules.json verbatim: it has 60 __ADMIN_UID__
  + 21 __VERIFIER_UID__ placeholders; substitute real UIDs in console copy only, zero left.
- Phase A (additive): rate-limit grants (suggestion single-read + verifier
  create + authorUid validate exception; usernames verifier parent read +
  .indexOn [".value"] + verifier create; usernameOwner + deletedUids nodes),
  verifier bannedUids read, appliedJtis marker allowance. Full text docs/FIREBASE_RULES.md.
- Phase B (after verifier+client verified): remove client creates Worker owns
  (suggestions/usernames creates, dailyClaims admin-delete only, client score writes).
  Delta a fresh export again. Rollback = Phase A.

## 2. Verifier deploy (Cloudflare mhamadfaruq28@gmail.com)
- From worker/: npx wrangler deploy --config wrangler.toml
- keep_vars=true + FIREBASE_API_KEY in [vars] prevents key wipe.
- Verify /api/health ok:true service sullam-verifier; degraded:true = bank warnings.
- Confirm FIREBASE_DB_SECRET unset; RESULT_SIGNING_SECRET >=32 chars.
- No new DO class/migration; rate state in ROUNDS keyed rate:*/username-claim:*.

## 3. Question data fixes (Firebase admin edits, docs/QUESTION_FIXES.md)
27 records: 15 Arabic solo, 8 English solo, 4 Daily (den1/den2 exact duplicates
of en1/en3 — replace), plus bank-wide: empty categories per language,
difficulty/lang backfill, aliases, mixed-script الدodo, en2_e09 dead question,
C++/C# aliases. Do not rename without checking stored items follow criterion;
fill [source]/[year] with real source. Re-check: node scripts/check-question-bank.mjs <export>

## 4. Config files not uploaded
.assetsignore (364 lines) + .gitignore (229 lines) grants failed file_unavailable;
old versions remain on branch. Upload via GitHub editor paste or codespace.
wrangler.jsonc already fixed with previews:{} (db3958c).
After upload verify must-404 list + must-200 list in INFRASTRUCTURE.md publish gate,
especially /.git/config, /database.rules.json, /robots.txt, /sitemap.xml.

## Verification done locally
check-publish ok (?v=166), placeholders 60/21 counted, worker tests 137/137 (prior round).
Not done: live rules export/delta, verifier deploy, data edits — need browser/console.
