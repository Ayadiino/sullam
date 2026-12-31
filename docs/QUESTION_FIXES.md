# Question-bank fixes that need Firebase edits

The repo `data/` files are redacted (titles only); the live bank is in
Firebase and was not accessible for this audit. Nothing below was
edited in `data/`. Each row is a precise edit for the bank owner to
make in Firebase (admin), then re-export/redact so the seed titles
match.

**Do not just rename.** A suggested title is only correct if the
stored 10 items and their rank order actually follow that criterion.
Where they do not, re-derive/re-rank the items from one named source,
put the criterion + figure in each item's fact, and seed `validPool`
with the near-miss answers from the other plausible criterion so a
defensible guess is real-but-wrong instead of unrecognised. Rank 1
scores 30 and rank 2 scores 20, so an undefined order is not cosmetic.
`[source]` / `[year]` placeholders must be filled with the real source
used — do not publish a title naming a source the list was not built
from.

Run `node scripts/check-question-bank.mjs` on the seed, or pass a
Firebase export file to it, to re-check duplicates, categories,
difficulty, subjective/dual-criterion titles, answer collisions,
title leaks, single-script tech/games items and close validPool
entries.

## Arabic solo (`data/questions.json`)

| id | Current title | Problem | Suggested title |
|---|---|---|---|
| gen1 | أكثر 10 لغات تحدثاً في العالم | Native vs total speakers gives a different #1; phrasing should be «الأكثر تحدثاً بها» | أكثر 10 لغات من حيث مجموع المتحدثين في العالم |
| gen2 | 10 آلات موسيقية مشهورة في الشرق والعالم | "Famous" has no criterion; also filed under `gen` — there is no music category | 10 آلات موسيقية معروفة حول العالم (editorial list; add near-misses to validPool), or create a music category and move it |
| food1 | أشهر 10 أكلات شعبية عراقية وعربية | Subjective ranking; أكلات is dialect in otherwise MSA titles | أشهر 10 أطباق شعبية عراقية وعربية (editorial; validPool near-misses) |
| food2 | أشهر 10 أكلات عالمية يحبها الجميع | "Everyone loves them" is unverifiable | أشهر 10 أطباق عالمية (editorial; validPool near-misses) |
| ani_w1 | أسرع 10 حيوانات برية في العالم | برية reads as both "wild" and "land"; burst vs sustained speed unstated; scope differs from en6 | أسرع 10 حيوانات تعيش على اليابسة من حيث سرعة الركض القصوى — state in facts whether domestic animals (greyhound/horse) and ostrich count, and match en6 |
| ani_w2 | 10 من أضخم الحيوانات على كوكب الأرض | "10 OF the largest" + no metric (mass vs length vs height give different orders) | أثقل 10 حيوانات في العالم من حيث الوزن (only if the stored list is by mass; if by length, say من حيث الطول and re-rank) |
| geo1 | أكبر 10 دول في العالم من حيث المساحة | Total area vs land area flips Canada/China/US order | أكبر 10 دول في العالم من حيث المساحة الكلية (verify order incl. inland waters) |
| geo2 | أطول 10 أنهار مشهورة في العالم | "Famous" filter is undefined; Nile vs Amazon #1 is measurement-dependent | أطول 10 أنهار في العالم (note the length convention in the #1/#2 facts) |
| his1 | أشهر 10 حضارات تاريخية قديمة | Subjective; no criterion | 10 حضارات قديمة مؤثرة في التاريخ (editorial), or rebuild as أطول 10 حضارات قديمة استمراراً |
| sci1 | أخف 10 عناصر كيميائية في الجدول الدوري | "Lightest" = atomic mass or density? Different top-10 sets | أقل 10 عناصر كيميائية من حيث الكتلة الذرية |
| sci2 | 10 أجرام وكواكب معروفة في مجموعتنا الشمسية | Only 8 planets exist; أجرام/كواكب overlap; "معروفة" is not a metric, so Pluto/Moon/Ceres/Titan guesses are arbitrarily wrong | أكبر 10 أجرام في المجموعة الشمسية من حيث القطر (re-rank; Sun + planets + largest moons) |
| tec1 | أكثر 10 لغات برمجة انتشاراً | انتشاراً differs by TIOBE vs GitHub vs Stack Overflow; SQL/HTML/CSS inclusion unstated; time-sensitive | أكثر 10 لغات برمجة استخداماً حسب [المصدر] [السنة] |
| cin1 | أشهر 10 أفلام عالمية إيراداً وتقييماً | Two incompatible rankings (box office ≠ rating) in one title | أعلى 10 أفلام إيراداً عالمياً حتى [السنة] — or أعلى 10 أفلام تقييماً على [المصدر] حتى [السنة]; split if both are wanted |
| ani1 | أشهر 10 أنميات عالمياً في التاريخ | No metric/source/date; أنميات/عالمياً awkward; counting unit unstated (franchise vs series vs season vs film: Dragon Ball vs Dragon Ball Z) | أعلى 10 أعمال أنمي تقييماً على [المصدر] حتى [السنة] — count each franchise once, exclude films/seasons, and say so in facts |
| gam1 | أكثر 10 ألعاب فيديو شعبية ومبيعاً | Popularity ≠ sales (free-to-play most-played vs top unit sellers) | أكثر 10 ألعاب فيديو مبيعاً عبر التاريخ حتى [السنة] — or الأكثر لعباً شهرياً في [السنة]; split if both are wanted |

## English solo (`data/questions-en.json`)

| id | Current title | Problem | Suggested title |
|---|---|---|---|
| en1 | Top 10 most spoken languages in the world | Native vs total speakers | Top 10 languages by total speakers worldwide |
| en2 | Top 10 most popular foods in the world | Subjective, no criterion | 10 well-known foods from around the world (editorial; validPool near-misses) |
| en3 | Top 10 largest countries by area | Total vs land area (already category `geo` in v159 seed — verify the live record matches) | Top 10 largest countries by total area |
| en4 | Top 10 most popular sports in the world | Fans vs participants vs viewership vs revenue; only repo sport question | Top 10 sports by estimated global fans ([source], [year]) — or replace with an objective list (e.g. most FIFA World Cup titles) |
| en5 | Top 10 most used apps in the world | Monthly users vs downloads vs time spent; preinstalled/system apps inclusion unstated; expires silently | Top 10 apps by monthly active users worldwide ([year]) |
| en6 | Top 10 fastest land animals | Speed basis and domestic/ostrich scope unstated (already category `animals` in v159 seed — verify live) | Top 10 fastest land animals by maximum running speed (match ani_w1 scope/order source) |
| en7 | Top 10 most popular fruits | Subjective, no criterion | 10 well-known fruits from around the world (editorial; validPool near-misses) |
| en8 | Top 10 most visited cities in the world | No metric or year; ranking expires (already category `geo` in v159 seed — verify live) | Top 10 most visited cities by international arrivals in [year] ([source]) |

## Daily (`data/daily.json`)

| id | Current title | Problem | Suggested title |
|---|---|---|---|
| d1 | تحدي اليوم: 10 بهارات وتوابل أساسية في المطبخ | "Essential" is subjective; which kitchen? | تحدي اليوم: 10 بهارات وتوابل شائعة في المطبخ العراقي (only if that is the stored list; otherwise name the actual scope) |
| d2 | تحدي اليوم: 10 محافظات عراقية رئيسية | "Main" governorates: population? area? Iraq has more than 10 | تحدي اليوم: أكبر 10 محافظات عراقية من حيث عدد السكان (or من حيث المساحة — pick one and re-rank) |
| den1 | Top 10 most spoken languages in the world | Exact duplicate of en1 (solo) — Daily answers are learnable from solo play and it trips the duplicate-title invariant | Replace with a Daily-only topic absent from both solo pools, e.g. Top 10 countries by population in [year] |
| den2 | Top 10 largest countries by area | Exact duplicate of en3 (solo), same problem. Prefixing "Daily Challenge:" alone does not fix the leak | Replace with a Daily-only topic absent from both solo pools, e.g. Top 10 moons in the solar system by diameter |

## Bank-wide data edits (verify in Firebase; seed evidence only)

- **Empty advertised categories in the seed:** Arabic solo has no
  `sport` question; English solo has no `his`, `sci`, `cinema`,
  `anime` or `games` question. Either add questions or hide the
  category card per language. Verify against the live bank first —
  the seed may lag Firebase.
- **Difficulty/lang backfill:** all 15 Arabic solo and both Arabic
  Daily seed records have no `difficulty` and no explicit `lang`;
  English records have both. Backfill in Firebase so Golden ordering
  does not fall back to alias count.
- **Category taxonomy:** gen2 (instruments) sits in `gen` because
  there is no music category, while `food` (الأكلات, "dishes")
  contains spices (d1) and fruits (en7). Decide: add a music
  category, and/or rename food to الأطعمة. Do not create a second
  sport category under id `sports` — the existing id is `sport`.
- **Aliases to audit per item** (cannot be checked from the repo):
  Arabic tech/games answers need the other-script form
  (PUBG/ببجي, Python/بايثون, Minecraft/ماينكرافت — common pairs now
  fold in code, the rest still need aliases); sport person answers
  need surname aliases (صلاح for محمد صلاح, Messi for Lionel Messi);
  animal answers need qualified/generic aliases where both forms are
  natural (الفهد الصياد, الفيل الأفريقي, blue whale); film/anime
  answers need alternate/localized titles; official country names
  beyond the code synonyms (المملكة المتحدة, جمهورية مصر العربية,
  المملكة العربية السعودية, الإمارات العربية المتحدة now fold) need
  short-form aliases.
- **Same species, two names:** check no question contains two items
  that are one animal under two names (الفهد/الشيتا, النمر/الببر,
  وحيد القرن/الخرتيت, orca/killer whale, puma/cougar/mountain lion
  now canonically fold, so such a pair will collide and quarantine
  the question until one is removed).
- **Symbol answers:** prefer full names over short symbols whose case
  is identity (Co cobalt vs CO carbon monoxide, m/M, s/S) —
  canonicalisation lowercases, so symbol-only answers conflate.
- **Confusable validPool entries:** distinct words within edit
  distance of an answer (فلفل vs فلافل, شبابة vs ربابة, photon vs
  proton, ethane vs methane, North Korea vs South Korea, sequel
  numbers) belong in `validPool` as real-but-wrong. Code now blocks
  the known pairs from fuzzy-scoring, but the general mechanism only
  works if close validPool entries are allowed to stay (see deferred
  code items in the audit report: worker core drops them and admin
  rejects them — outside this change's file scope).
- **Ties:** duplicate ranks are rejected/renumbered, so a genuinely
  tied list cannot be represented; pick a criterion without ties in
  the top 10 or accept the editorial order and say so in facts.
- **Source/criterion preservation:** there is currently no served
  source/as-of field, so the criterion must live in the title and
  item facts until the schema preserves one (code change outside
  this scope).

## Already correct in the v159 seed (do not re-fix)

- en3/en8 are category `geo` and en6 is `animals` in the seed
  (earlier findings had them as `gen`); only the live equivalents
  need verifying.
- قص is deliberately distinct from شاورما and سباغيتي/معكرونة are
  deliberately distinct from باستا in canonicalisation; do not
  "fix" these into synonyms.

## Code follow-ups outside this change's file scope (do not publish without)

- `js/admin.js` has a third canonicalisation copy. It does **not** yet
  have the worker/client folds from this audit (ال exceptions, plural
  fold, synonyms, Roman numerals, numeric punctuation, generic-prefix
  narrowing), so admin collision/validPool checks will disagree with
  the game (e.g. admin: Republic of China = China, ألمانيا = مانيا,
  1.5 = 15) until it is synced and added to the parity vectors.
- Close `validPool` entries (intended confusables) are dropped by
  worker core and rejected by admin; both must allow them so the
  real-but-wrong override works generally, not only for the small
  built-in confusable list.
- Seen-history, question-id canonicalisation, local-fallback title
  leak/difficulty, hint article handling, wrong-guess copy, rank
  renumbering, missing-category warning and source/criterion schema
  preservation live in `js/app.js` / `worker/src/core.js` and were
  deferred to their owners in the audit report.
