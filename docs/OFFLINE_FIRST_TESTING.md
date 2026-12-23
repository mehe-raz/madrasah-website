# Offline-First: Testing & Staged Rollout (ভাগ ৬)

Covers the outbox/sync system built across Phases 1–5:
`client/src/lib/offlineDb.ts`, `offlineSync.ts`, `offlineCache.ts`,
`api.ts`'s `requestOrQueue()`, and the three screens wired into it —
Attendance (Phase 3), Student Admission (Phase 4), Fee Collection (Phase 5).

## 1. Simulating offline in DevTools

Chrome/Edge DevTools → **Network** tab → throttling dropdown → **Offline**.
(Turning off Wi-Fi also works but is slower to toggle mid-test.)

For each flow below: go offline, submit, confirm it queues instead of
failing outright, go back online, confirm it syncs.

### Attendance (upsert-safe — lowest risk)
1. Go offline. Mark attendance for a class, submit.
2. Confirm the UI shows a "pending sync" state (no hard error).
3. Go online. Within ~5s (poll interval) it should flush automatically —
   check `Attendance.tsx`'s pending indicator clears, and the record
   appears in the server's attendance list.
4. Re-submit the SAME date/class while online — should upsert cleanly
   (no duplicate row), since the route uses `ON CONFLICT`.

### Admission (temporary numbers, possible 409)
1. Go offline. Fill out a new admission, submit.
2. Confirm it shows in Students.tsx's "সিঙ্ক বাকি ভর্তি" panel with a
   temporary badge, not a real roll/admission number.
3. Go online, wait for sync. Confirm it gets a real number and moves into
   the normal student list.
4. **Duplicate case:** while still offline, submit the same admission
   twice (two clientRequestIds). On sync, confirm ONE succeeds and the
   other lands in "সিঙ্ক সমস্যা" (failed) with the server's 409 message —
   not silently dropped or double-created.

### Fee collection (highest risk — money)
1. Go offline. Collect a fee for a student with due > 0. Submit.
2. Confirm it shows in the "সিঙ্ক বাকি বেতন" panel as a provisional
   acknowledgment — **no printable receipt yet**, no receipt number shown.
3. Go online, wait for sync. Confirm a real receipt now exists in
   "পেমেন্ট ইতিহাস" and the student's due dropped correctly.
4. **Conflict case (the main thing Phase 5 exists for):** with a student
   whose due is fully paid off (due = 0), submit another payment for them
   while offline. On sync it should NOT silently succeed — confirm it
   shows up in the "পর্যালোচনা প্রয়োজন" panel (visible only to
   Admin/Super Admin) with status `Flagged`, and that:
   - it did **not** add to the income totals on the dashboard yet
   - "নিশ্চিত করুন" books it (income entry appears, due updates)
   - "বাতিল করুন" marks it `Voided` (nothing added, row kept for audit)
5. **Two-device race:** simulate two staff collecting the same student's
   fee offline at the same time (two browser profiles/tabs, both offline,
   both submit before either syncs). On reconnect, confirm exactly one
   processes normally and the second is flagged — not both silently
   accepted.

## 1b. App shell & update notice (MOBILE_APP_PLAN ধাপ ৩)

Needs a production build served over HTTPS/localhost (the SW registers only in PROD).

1. **First offline open:** load the app online once, log in, open DevTools →
   Application → Cache Storage: `madrasah-erp-shell-v2` must hold `/` and
   `/index.html`, and `madrasah-erp-assets-v2` the main `/assets/index-*.js`
   and `.css`. Then Network → Offline → reload: no white screen.
2. **Update notice:** deploy a new build (any change), keep the old tab open,
   switch away and back (or wait for the hourly check). A green bar
   "নতুন ভার্সন এসেছে — রিফ্রেশ করুন" should appear. Tap it: the page
   reloads on the new version and the bar is gone.
3. **After deploy, offline:** after step 2, go Offline and reload — still no
   white screen, and the new version loads.
4. **Cache cap:** `madrasah-erp-assets-v2` never exceeds ~120 entries.
5. **Unchanged:** `/api/*` never appears in Cache Storage; push
   notifications still arrive.

## 1c. Shared-phone logout (MOBILE_SECURITY_REPORT #১ #২)

1. User A logs in, opens Students (online), then Offline → queue an attendance entry.
2. A taps logout: a confirm "১ টি এন্ট্রি এখনও সিঙ্ক হয়নি…" must appear. Cancel → still logged in. OK → logged out.
3. DevTools → Application → IndexedDB: `madrasah-offline-cache` is empty; `madrasah-offline` still holds A's entry (with `ownerKey`).
4. Go online, log in as user B: B's pending count is 0 and A's entry is NOT sent. Log in again as A → entry syncs.
5. Guardian app: after logout, DevTools → Application → Service Workers → Push shows no subscription; the server stops delivering to this device.

## 2. Trial rollout

1. Deploy with `VITE_OFFLINE_QUEUE_ENABLED` unset (defaults to on).
2. Have ONE trial staff member use the app normally, including at least
   one real offline moment (e.g. spotty mobile data), for a few days.
3. Check `audit_logs` for `payment.flagged` / `payment.flag-confirmed` /
   `payment.flag-voided` and the "সিঙ্ক সমস্যা" panels daily during the
   trial — these are exactly the cases that need a human to look normal.
4. Only after that period looks clean, roll out to all staff.

## 3. Rollback

If something looks wrong with the sync/flag mechanism itself during the
trial (not just an individual flagged payment, which is working as
intended):

1. Set `VITE_OFFLINE_QUEUE_ENABLED=false` in the client's environment and
   redeploy. This reverts attendance/admission/fee forms to the
   pre-Phase-3 behavior — they fail normally when offline, nothing queues
   — with no code change (see the kill-switch in `client/src/lib/api.ts`).
2. Any entries already sitting in a device's IndexedDB outbox stay there
   (harmless — `flushOutbox()` just never gets called with the flag off)
   until the flag is turned back on.
3. This does not touch already-synced data — `Flagged`/`Voided` payments
   already recorded stay exactly as they are and still need manual review
   via the "পর্যালোচনা প্রয়োজন" panel.

## 4. অফলাইনে সব পাতা + ক্যাশের সুরক্ষা (ধাপ ১ ও ২)

**কী বদলেছে**

1. **সব পাতা অফলাইনে খোলে।** আগে শুধু যে পাতা অনলাইনে একবার খোলা হয়েছিল সেটাই অফলাইনে খুলত (৫১টি lazy
   পাতার প্রতিটার জাভাস্ক্রিপ্ট আলাদা ফাইল)। এখন লগইনের ~৫ সেকেন্ড পর সার্ভিস-ওয়ার্কার পেছনে ওই ব্যবহারকারীর
   ধরনের সব পাতার ফাইল নামিয়ে রাখে:
   - **স্টাফ** ফোনে স্টাফ পাতা (`src/modules/**`, Login, ResetPassword); **অভিভাবক** ফোনে শুধু গার্ডিয়ান পোর্টাল
     (`src/pages/guardian/**`)। উভয় ক্ষেত্রে সাথে ওই পাতাগুলোর import-করা সব ফাইল, আর সব CSS ও ফন্ট।
   - পাবলিক ওয়েবসাইটের পাতা (About, Gallery…) ও কিয়স্ক নামানো হয় না।
   - ফাইলের তালিকা বিল্ডের সময় `dist/precache-manifest.json`-এ লেখা হয় (`client/vite.config.ts`-এর প্লাগইন +
     `client/build-tools/precacheManifest.ts`)। বিল্ডের শেষে লগে `[precache] staff N files (X KB raw), guardian …` ছাপে —
     **এটাই আসল ডাউনলোড-আকার, ডিপ্লয়ের আগে একবার দেখে নিন** (raw = কম্প্রেসের আগের মাপ; ফোনে সাধারণত এর ১/৩–১/৪ নামে)।
     `WARNING … fell back to "everything"` দেখালে পাতা চেনা যায়নি, সব নামাবে — কাজ করে, তবে বেশি ডাটা লাগে।
   - ফাইল আলাদা ক্যাশে (`madrasah-erp-precache-v1`) থাকে, তাই ১২০-এর সীমা এগুলো মুছতে পারে না; প্রতিবার **সম্পূর্ণ**
     ডাউনলোডের পর আগের ডিপ্লয়ের বাতিল ফাইল মুছে যায়। অর্ধেক ডাউনলোড হলে কিছুই মোছে না, পরেরবার বাকিটা নামে।
   - **ডাটা বাঁচাতে:** মোবাইল ডাটা-সেভার চালু বা 2G হলে নামায় না; অফলাইনে থাকলে ইন্টারনেট ফেরার অপেক্ষা করে; যে
     ফাইল আগেই আছে আবার নামায় না; নাম-হ্যাশ-ওয়ালা ফাইল (`/assets/…`) ক্যাশে থাকলে নেটওয়ার্কে যায়ই না। ২০ MB-র
     বেশি কোনো দল নামায় না (নিরাপত্তা-সীমা)।
2. **ডাটা-ক্যাশের সীমা ও সুরক্ষা।** সর্বশেষ GET-উত্তরের ক্যাশ (`offlineCache.ts`) আগে অসীম বাড়ত।
   - সর্বোচ্চ **৫০০** এন্ট্রি; **৪৫ দিনের** বেশি রিফ্রেশ না হলে বাদ; একটা উত্তর **৬ MB**-র বেশি হলে ক্যাশ করা হয় না।
   - ফোনের জায়গা ৮০%-এর বেশি ভরে গেলে সীমা অর্ধেক (২৫০)। সবসময় পুরোনোটা আগে যায়।
   - প্রতি ২৫টি নতুন লেখায় আর অ্যাপ চালুর ~১০ সেকেন্ড পরে নিজে থেকে পরিষ্কার হয়। **আউটবক্স (জমা হাজিরা/ফি/ভর্তি) এতে
     একদম ছোঁয়া হয় না** — সেটা আলাদা ডাটাবেস।
   - `navigator.storage.persist()` চাওয়া হয়, যাতে Chrome জায়গা কমলে এই সাইটের IndexedDB (বিশেষ করে সিঙ্ক-না-হওয়া
     আউটবক্স) চুপচাপ মুছে না ফেলে। কোনো পপআপ আসে না; Chrome "না" বললেও অ্যাপ আগের মতোই চলে।

**স্বয়ংক্রিয় টেস্ট** (`npm run test:offline`, `npm run check`-এও আছে): বিল্ডের তালিকা কে কী পায় (৭টি), আসল `sw.js`
নকল Cache/fetch-এর ভেতরে চালিয়ে ডাউনলোড-মোছা-বাদ দেওয়ার নিয়ম (১২টি), ক্যাশ-সীমার নিয়ম ও ট্রিগারের শর্ত (১৩টি)।

**হাতে-পরীক্ষা (ফোনে বা Chrome-এ) — এগুলো এখনো করা হয়নি, ডিপ্লয়ের পর করতে হবে**

1. প্রোডাকশন বিল্ডে স্টাফ হিসেবে লগইন করুন, অনলাইনে ১ মিনিট বসে থাকুন (কোনো পাতা খুলবেন না)।
   DevTools → Application → Cache storage → `madrasah-erp-precache-v1`-এ `/assets/…` ফাইল জমা হয়েছে কিনা দেখুন।
2. এবার **এয়ারপ্লেন মোড** চালু করে এমন পাতা খুলুন যা আগে কখনো খোলেননি (যেমন Reports, Hifz, Results) — খুলতে হবে;
   তথ্যের জায়গায় "অফলাইন" দেখানো স্বাভাবিক (কখনো লোড হয়নি এমন ডাটা থাকে না), কিন্তু পাতা ভাঙা বা সাদা হবে না।
3. অনলাইনে ফিরে নতুন ডিপ্লয় করুন, ইউজার "রিফ্রেশ" দিন, ১ মিনিট পর `madrasah-erp-precache-v1`-এ পুরোনো হ্যাশের ফাইল
   আর নেই কিনা দেখুন।
4. ডাটা-সেভার চালু করে লগইন করুন → precache-এ কিছু জমা হয় না (প্রত্যাশিত)।
5. অভিভাবক হিসেবে লগইন করে দেখুন শুধু গার্ডিয়ান ফাইল জমা হচ্ছে (স্টাফ পাতার ফাইল নয়)।
6. DevTools → Application → Storage-এ "Persistent storage" অবস্থা দেখুন; `Application → IndexedDB → madrasah-offline-cache`
   এখন সংস্করণ 2, `get-cache`-এর `cachedAt` ইনডেক্স আছে।

**ফিরিয়ে নেওয়া:** `sw.js`-এর `PRECACHE` ডাউনলোড বন্ধ করতে `offlinePrecache.ts`-এর `requestPrecache()`-কে
`activateOfflineOwner` থেকে সরান (বা শুরুতেই `return` দিন); SW-এর বাকি অংশ নিরাপদে অক্ষত থাকবে। ক্যাশ-সীমা বন্ধ করতে
`GET_CACHE_LIMITS` বাড়িয়ে দিন (`offlineCachePolicy.ts`)।

## 5. আগেভাগে ডাটা নামানো (ধাপ ৩)

**কী বদলেছে:** অ্যাপ আগে শুধু "যে পাতা খুলেছেন তার শেষ উত্তর" মনে রাখত। এখন লগইন/সেশন-ফেরার ~৮ সেকেন্ড পর, ইন্টারনেট
থাকলে, পেছনে চুপচাপ অফলাইন-সক্ষম পাতাগুলোর দরকারি তালিকা নামিয়ে রাখে — যাতে যে শিক্ষক আজ "হাজিরা" পাতা কখনো খোলেননি
তিনিও অফলাইনে আজকের হাজিরা নিতে পারেন। (কোড: `client/src/lib/offlinePrewarmPlan.ts` — কী নামাবে, বিশুদ্ধ যুক্তি;
`offlinePrewarm.ts` — আসল `api`-র সাথে জোড়া; `dhakaDate.ts` — বাংলাদেশ সময়ে "আজ/এই মাস"।)

**স্টাফ ফোন** (শুধু ব্যবহারকারীর রোল যা খুলতে পারে — সার্ভারও বাকিগুলো ফেরত দিত):

| অনুমতি | কী নামে | ক্যাশ-চাবি (স্ক্রিন যেটা চায় হুবহু সেটাই) |
|---|---|---|
| attendance | আজকের হাজিরা শিট (সব বিভাগ) | `/attendance?date=<আজ>&dept=All` |
| students | শিক্ষার্থী তালিকার ১ম পাতা (২৫ জন), শ্রেণির তালিকা | `/students?page=1&limit=25`, `/students/classes/list` |
| income (ফি) | বকেয়ার তালিকা, সক্রিয় শিক্ষার্থী (১০০), পেমেন্ট ১ম পাতা | `/students?status=Active&dueOnly=1&page=1&limit=25`, `/students?status=Active&page=1&limit=100`, `/payments?page=1&limit=25` |
| staffAttendance | আজকের স্টাফ হাজিরা | `/staff-attendance?date=<আজ>` |
| hifz | হিফজ শিক্ষার্থী | `/hifz` |
| dashboard | ড্যাশবোর্ড | `/dashboard` |

সেটিংস/শ্রেণি-অপশন/শ্রেণি-গাছ ইচ্ছে করে নেই: `AppSettingsContext` প্রতিবার অ্যাপ চালুতেই এগুলো আনে ও ক্যাশ করে।

**অভিভাবক ফোন:** সন্তানদের তালিকা, ড্যাশবোর্ড, ফিড, মেসেজ ও না-পড়া সংখ্যা, এবং **প্রতিটি সন্তানের** এই মাসের হাজিরা
ও ফলাফল।

**ইচ্ছে করে নামে না:** ছবি/ডকুমেন্ট, ইতিহাস/রিপোর্ট, অন্য মাস, ফিল্টার-করা সংস্করণ (বড় ও কম লাগে; পাতাটা একবার
অনলাইনে খুললেই ক্যাশ হয়)। তাই অফলাইনে অন্য বিভাগ ট্যাব বা অন্য তারিখ বেছে নিলে তা নামবে না যদি আগে না খোলা হয়ে থাকে।

**ভদ্র আচরণ:** একটার পর একটা (একসাথে অনেক নয়); ডাটা-সেভার/2G/অফলাইনে চলে না; ইন্টারনেট চলে গেলে, লগআউট
হলে, সেশন শেষ হলে (401) বা ৬০ সেকেন্ড পেরোলে থেমে যায়; ৪০৩ (প্ল্যান/রোল) পেলে ওটা বাদ দিয়ে বাকিগুলো চলে; প্রতি
ব্যবহারকারীর জন্য ৬ ঘণ্টায় একবারের বেশি নয় (আধা-থামা চলা পরের বার আবার চেষ্টা হয়)। সব উত্তর সাধারণ ক্যাশ-নিয়মের
ভেতরেই — ৫০০ এন্ট্রি/৪৫ দিন/৬ MB সীমা (ধারা ৪) এখানেও খাটে। আনুমানিক ডাউনলোড কয়েক শ KB (১০০ জন সক্রিয়
শিক্ষার্থী ধরলে ~১০০–২০০ KB); আসল মাপ ফোনে DevTools → Network-এ দেখুন।

**স্বয়ংক্রিয় টেস্ট** (`npm run test:offline`): কোন রোল কী পায়, স্ক্রিনের সাথে হুবহু একই আর্গুমেন্ট, অভিভাবকের প্রতিটি
সন্তান, ৪০৩ বাদ, 401/অফলাইন/লগআউট/সময়ে থামা, ৬ ঘণ্টার নিয়ম, বাংলাদেশ সময়ে "আজ" (৯টি)।

**হাতে-পরীক্ষা — এখনো করা হয়নি, ডিপ্লয়ের পর করতে হবে**

1. প্রোডাকশন বিল্ডে **শিক্ষক** হিসেবে লগইন করুন, কোনো পাতা না খুলে ~১ মিনিট অপেক্ষা করুন।
2. DevTools → Application → IndexedDB → `madrasah-offline-cache` (সংস্করণ ২) → `get-cache`-এ ওপরের চাবিগুলো (যেগুলো রোল
   পারে) আছে কিনা দেখুন।
3. এয়ারপ্লেন মোড চালু করে **হাজিরা** পাতা খুলুন (আগে কখনো খোলেননি) — আজকের শিট দেখাতে হবে, হাজিরা নিয়ে সেভ করলে
   "সিঙ্ক বাকি" দেখাতে হবে; ইন্টারনেট ফিরলে সিঙ্ক হবে।
4. **হিসাবরক্ষক** হিসেবে একই ভাবে ফি-পাতা (বকেয়া তালিকা, পেমেন্ট) অফলাইনে দেখুন।
5. **অভিভাবক** হিসেবে: একাধিক সন্তান থাকলে প্রত্যেকের হাজিরা ও ফলাফল অফলাইনে খোলে কিনা।
6. ৬ ঘণ্টার মধ্যে আবার লগইন করলে Network ট্যাবে এই অনুরোধগুলো আবার যায় না; `localStorage`-এ
   `madrasah:prewarm:staff:<id>` চিহ্ন আছে।
7. ডাটা-সেভার চালু রেখে লগইন করুন → কিছু নামে না (প্রত্যাশিত)।

**ফিরিয়ে নেওয়া:** `sessionCleanup.ts`-এর `requestPrewarm(key, role)` লাইনটি সরান; বাকি কিছু ভাঙবে না।

## 6. সিঙ্ক কেন্দ্র ও পুনঃচেষ্টা (অফলাইন ধাপ ১)

- সার্ভার 5xx/408/429, 401 ও CSRF সমস্যায় এন্ট্রি "বাকি" থাকে, নিজে আবার যায় (প্রতি মিনিটে, অ্যাপে ফিরলে, অনলাইন হলে)।
  অন্য 4xx হলে "ব্যর্থ"। `syncing` অবস্থায় আটকে থাকা এন্ট্রিও আবার যায়।
- ওপরের বারে "সিঙ্ক কেন্দ্র": সব বাকি ও ব্যর্থ এন্ট্রি, আবার চেষ্টা / বাদ দিন।

হাতে-পরীক্ষা (এখনো করা হয়নি):
1. অফলাইনে হাজিরা ও ফি জমা দিন → সিঙ্ক কেন্দ্রে দুটোই দেখা যায়।
2. সার্ভার বন্ধ রেখে নেটওয়ার্ক চালু করুন → "পাঠানো বাকি" থাকে; সার্ভার চালু হলে ~১ মিনিটে যায়।
3. একই ভর্তি দুবার অফলাইনে দিন → একটি "ব্যর্থ"; বাদ দিন কাজ করে।

## 7. আয় ও খরচ (অফলাইন ধাপ ২) — হাতে-পরীক্ষা এখনো করা হয়নি

1. অফলাইনে একটি আয় ও একটি খরচ দিন → "অফলাইনে সংরক্ষিত", সিঙ্ক কেন্দ্রে দুটোই দেখা যায়।
2. পরদিন অনলাইনে আসুন → তালিকায় একবারই ওঠে, তারিখ এন্ট্রি দেওয়ার দিনের।
3. আয় পাতার "ছাত্র ফি" ট্যাব অফলাইনে → ফিস পাতায় যেতে বলে, কিছু জমা হয় না।

## 8. রেজাল্ট ও হিফজ (অফলাইন ধাপ ৩) — হাতে-পরীক্ষা এখনো করা হয়নি

1. অনলাইনে লগইন করে ~১ মিনিট থাকুন, তারপর অফলাইনে রেজাল্ট পাতায় যেকোনো শ্রেণি বেছে নম্বর দিন → সিঙ্ক কেন্দ্রে দেখা যায়।
2. হিফজ পাতায় পারা কয়েকবার বাড়ান ও সবক দিন → পারার একটিই এন্ট্রি; পাতা রিফ্রেশ করলেও নতুন পারা দেখায়।
3. অনলাইনে আসুন → রেজাল্ট তালিকা, পারা ও সবকের তারিখ ঠিক আছে কিনা দেখুন।


## 9. অফলাইন ধাপ ৪ — সম্পাদনা, ক্লাস পোস্ট, ডাটার বয়স (হাতে-পরীক্ষা, এখনো করা হয়নি)

1. **ছাত্র সম্পাদনা:** অনলাইনে ছাত্রের তালিকা ও একজনের পাতা একবার খুলুন → অফলাইন → ওই ছাত্রের ফোন নম্বর বদলে সেভ।
   হলুদ বার্তা আসবে, সিঙ্ক কেন্দ্রে "ছাত্রের তথ্য বদল" দেখাবে। অনলাইনে ফিরলে সার্ভারে বদলাবে।
2. **সংঘাত:** দুই ব্রাউজার প্রোফাইল। দুটোতেই একই ছাত্র খুলুন। B অফলাইনে নম্বর বদলে সেভ করুক; A অনলাইনে অন্য নম্বর সেভ
   করুক। B অনলাইনে এলে সিঙ্ক কেন্দ্রে "সংঘাত" দেখাবে, সার্ভারে A-এর নম্বরই থাকবে। "আমারটা রাখুন" → B-র নম্বর বসবে।
   "বাদ দিন" → A-এর থাকবে।
3. **ভিন্ন ঘর = সংঘাত নয়:** A নাম বদলাক, B ফোন বদলাক → দুটোই সার্ভারে থাকবে।
4. **দুবার অফলাইন বদল:** একই ছাত্রের নম্বর দুবার বদলান (অফলাইনে) → সিঙ্ক কেন্দ্রে একটাই এন্ট্রি, নিজের সাথে সংঘাত হয় না।
5. **স্টাফ:** অফলাইনে নতুন স্টাফ যোগ, একজনের পদবি বদল, সক্রিয়/নিষ্ক্রিয় বদল — সবই সিঙ্ক কেন্দ্রে; অনলাইনে ফিরলে সার্ভারে।
   একই ফিঙ্গারপ্রিন্ট আইডি দুজনকে দিলে দ্বিতীয়টা "ব্যর্থ" (409) হবে।
6. **ক্লাস পোস্ট:** অফলাইনে নোটিশ লিখে পাঠান → "অফলাইনে সংরক্ষিত" বার্তা; অনলাইনে ফিরলে পোস্ট হয় (অভিভাবক ফিডে আসে), একবারই।
7. **ডাটার বয়স:** অনলাইনে কিছু পাতা খুলে অফলাইনে সেই পাতাগুলো আবার খুলুন → উপরের বারে "এখানকার তথ্য … আগে নামানো" আসবে।
   অনলাইনে ফিরলে লেখাটা চলে যাবে।

## 10. পুরো কাজ অফলাইনে (২০২৬-১২-২৩)

ধারা ৪ ও ৫-এর তালিকা/সীমার সাথে অমিল হলে এটাই সর্বশেষ।

- **বেতন আদায়:** আয় → শিক্ষার্থী বেতন এখন `/payments`-এ যায় (আগে `/income`), তাই অফলাইনে জমা থাকে। ফোনে জমা বেতন বকেয়া থেকে বাদ দিয়ে দেখায়।
  বকেয়া আগেই ০ হলে টাকা "Flagged" হয়; আয় পাতার ওপরে অ্যাডমিন নিশ্চিত/বাতিল করেন (`FlaggedPayments.tsx`)।
- **সব ছাত্রের লেখার তথ্য** (ছবি/ডকুমেন্ট ছাড়া) ২০০ জনের পাতায় নামে (`rosterTask`)। অফলাইনে যেকোনো পাতা, খোঁজা, শ্রেণি-ফিল্টার ও একজনের ফাইল
  `offlineFallback.ts` সেখান থেকে বানায়। `students` অনুমতি লাগে; ২ ঘণ্টা পরপর এবং বেতন/ভর্তির ৫ সেকেন্ড পরে হালনাগাদ হয়।
- **মেয়াদ নেই:** `isEssential()`-এর তালিকাগুলো ৪৫ দিন/৫০০ সীমায় মোছে না। লগআউট করলে মোছে (ইচ্ছাকৃত)।
- **নতুন দিনের হাজিরা:** শেষ নামানো শিটের নাম নিয়ে ফাঁকা শিট। পুরোনো দিনের শিট ফোনে না থাকলে ফাঁকা না দেখিয়ে বার্তা দেয়।
- **সার্ভার বন্ধ (502/503/504)** বা ২৫ সেকেন্ডে সাড়া না দিলে সেভ আউটবক্সে যায়; পাতা ১২ সেকেন্ড পর জমা কপি দেখায়।
- **একই অনুরোধ একসঙ্গে দুবার:** `idempotency.js` চলমান অনুরোধের দ্বিতীয়টিকে 503 দেয়, পরে প্রথমটির উত্তরই ফেরত দেয়।
- **প্রথম লগইন:** সেশন ও শ্রেণি-তালিকা সঙ্গে সঙ্গে নামে, তাই পরের খোলাই অফলাইনে হতে পারে।

### ১০ক. আয়/খরচ বদলানো-মোছা, পুরোনো মাস ও রিপোর্ট

- **বদলানো ও মোছা:** `updateIncomeOrQueue`/`deleteIncomeOrQueue` (খরচেও একই; খরচ সম্পাদনা নতুন, `PATCH /expenses/:id`)। আগের মান `_base`-এ যায়;
  অন্য কেউ এর মধ্যে বদলে থাকলে 409, সিঙ্ক কেন্দ্রে মানুষ ঠিক করে। আগেই মোছা থাকলে (404) মোছা হয়ে গেছে ধরা হয়।
  না-পাঠানো সম্পাদনার পর মুছলে সম্পাদনাটি বাদ যায়। তালিকায় এন্ট্রির পাশে "পাঠানো বাকি" চিহ্ন থাকে (`useQueuedChanges`)।
- **পুরো আয়/খরচের খাতা** ৫০০ করে পাতায় নামে (সর্বোচ্চ নতুন ৩০,০০০ এন্ট্রি)। `offlineLedger.ts` সেখান থেকে যেকোনো পাতা, ক্যাটাগরি, তারিখ ও মোট বানায়।
  গোনা না মিললে (নামার মাঝপথে বন্ধ) অসম্পূর্ণ তালিকা না দেখিয়ে বার্তা দেয়।
- **হাজিরা ও দেরির রিপোর্ট:** এই মাস ও আগের মাস প্রতিবার, তার আগের ১০ মাস সপ্তাহে একবার। পুরোনো দিনের হাজিরা শিটও এখান থেকে (`reports` অনুমতি লাগে)।
- **জানা সীমা:** না-পাঠানো এন্ট্রি বা বদল রিপোর্ট ও মোটে ধরা হয় না, পাঠানোর পরে ধরা হয়। না-পাঠানো নতুন এন্ট্রি বদলাতে সিঙ্ক কেন্দ্র থেকে বাদ দিয়ে আবার দিতে হয়।
  কল লিস্টের "কল করা হয়েছে" চিহ্ন অনলাইনে দিতে হয়। বেতনের আয় অফলাইনে বদলালে ছাত্রের বকেয়া সিঙ্কের পরে বদলায়।

এখনো ইন্টারনেট লাগে: প্রথম লগইন, অনুমোদন, SMS, গেট, ব্যাকআপ, চূড়ান্ত রসিদ।
