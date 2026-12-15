# মোবাইল অ্যাপ — নিরাপত্তা রিপোর্ট (MOBILE_APP_PLAN ধাপ ৫)

তারিখ: 2026-12-11। ধরন: **শুধু রিপোর্ট — কোনো কোড বদলানো হয়নি।** ফিক্স ইউজারের অনুমতি পেলে হবে
(প্ল্যানের নিয়ম; এবং নিচের #১–#৩-এর কিছু ফাইল `AGENTS.md`-এর protected path-এর কাছাকাছি)।
পদ্ধতি: কোড পড়া (`client/src/lib/*`, `context/*Auth*`, `server/src/routes/auth.js`, `guardianAuth.js`,
`middleware/auth.js`, `routes/uploads.js`, `index.js`), repo-তে secret খোঁজা। কোনো সার্ভার/ব্রাউজারে চালিয়ে
পরীক্ষা করা হয়নি। **`npm audit` চালানো যায়নি** (সেশনে নেটওয়ার্ক বন্ধ) — নিচে #৭ দেখো।

## অবস্থা (হালনাগাদ)
- **#১ ঠিক করা হয়েছে** (কোড; ইউজারের অনুমতিতে) — নিচে "ফিক্সের বিবরণ"।
- **#২ ঠিক করা হয়েছে** (শুধু client; সার্ভার বদলায়নি, কারণ `DELETE …/push/subscribe` আগে থেকেই ছিল)।
- **#৪ ঠিক করা হয়েছে** — `lib/uploadValidation.js` (নতুন) ফাইলের আসল bytes দেখে JPEG/PNG/GIF/WebP/PDF ছাড়া সব ফেরত দেয়; SVG আর নেই; ঘোষিত MIME মিলতে হবে। `routes/uploads.js`-এ যুক্ত; টেস্ট `lib/__tests__/uploadValidation.test.js`। **প্রভাব:** লোগো/ছবিতে SVG আর আপলোড হবে না — PNG/JPG/WebP দিতে হবে।
- **#৫ ঠিক করা হয়েছে** — `.gitignore`-এ `server/backups/`; ডেমো backup ৩টি, খালি `tar` ও `hardware-bridge/cd` প্রজেক্ট থেকে সরানো। `deploy_cctv6.bat` রেখেছি (ইউজারের নিজের স্ক্রিপ্ট)।
- **#৩ বাদ** (ইউজারের সিদ্ধান্ত — ডাটাবেস বদলাতে হবে)। #৭ (`npm audit`) ইউজারকে চালাতে হবে।

## সারসংক্ষেপ
| # | সমস্যা | মাত্রা | protected path? |
|---|---|---|---|
| ১ | লগআউটের পর অফলাইন cache ও outbox থেকে যায়; পরের ইউজারের session-এ outbox sync হয় | **উচ্চ** (শেয়ার করা ফোনে) | না (client `lib/` + Auth context-এর logout অংশ) |
| ২ | লগআউটে push subscription মোছা হয় না | মধ্যম | না (client); server বদলালে `guardianAuth.js` |
| ৩ | JWT ৭ দিন, সার্ভার-পক্ষে বাতিল (revoke) করার উপায় নেই | মধ্যম | **হ্যাঁ** (`middleware/auth.js`, SQL) |
| ৪ | আপলোডে শুধু data-URL-এর MIME লেখা যাচাই; ফাইলের আসল ধরন নয় | নিম্ন–মধ্যম | না (`routes/uploads.js`) |
| ৫ | `server/backups/*.json` git-এ যাওয়ার ঝুঁকি; স্ট্রে ফাইল | নিম্ন–মধ্যম | না |
| ৬ | production-এ ডিফল্ট secret আটকানো আছে (ঠিক আছে) | তথ্য | — |
| ৭ | `npm audit` বাকি | অজানা | — |

## #১ লগআউটের পর অফলাইন ডেটা থেকে যায় (উচ্চ)
**প্রমাণ:**
- `client/src/lib/offlineCache.ts`: প্রতিটি সফল GET-এর উত্তর IndexedDB `madrasah-offline-cache`-এ রাখে, key = শুধু `path`
  (ইউজার/প্রতিষ্ঠান কিছু নেই)। মোছার কোনো ফাংশন ফাইলে নেই।
- `client/src/lib/api.ts:139` — নেটওয়ার্ক ব্যর্থ হলে `getCachedGetResponse(path)` সরাসরি ফেরত দেয়।
- `client/src/lib/offlineDb.ts`: outbox (`madrasah-offline`) তে অসিঙ্ক ফি/ভর্তি/হাজিরা থাকে; `clear` নেই।
- `AuthContext.tsx:52` ও `GuardianAuthContext.tsx:46`: logout শুধু `api.logout()` + `setUser(null)`।
- `client/src/lib/offlineSync.ts`: `flushOutbox()` চলে যে-ই লগইন থাকুক, তার cookie দিয়ে (`credentials: "include"`)।

**ঝুঁকি:** (ক) একই ফোনে ইউজার A লগআউট, ইউজার B লগইন → অফলাইন হলে B-কে A-এর cache-করা তালিকা/ড্যাশবোর্ড
(যেসব path B নিজে আগে খোলেনি) দেখাতে পারে। (খ) A-র অসিঙ্ক পেমেন্ট/ভর্তি B-র নামে সার্ভারে যেতে পারে
(ভুল ইউজারের audit trail, ভুল রোল/অনুমতিতে ফলাফল)। অভিভাবক অ্যাপেও একই cache আছে (GET cache অভিভাবকের
ফলাফল/ফি রাখে)।

**প্রস্তাবিত ফিক্স:**
1. `offlineCache.ts`-এ `clearGetCache()`; logout-এ (staff ও guardian দুই context) এবং নতুন লগইনে ডাকা।
2. outbox-এ প্রতিটি entry-তে `userId` + `institutionCode` সংরক্ষণ; `flushOutbox()` শুধু বর্তমান ইউজারের entry পাঠাবে।
   আর লগআউটের সময় `pendingCount > 0` হলে সতর্কবার্তা ("অসিঙ্ক এন্ট্রি আছে — আগে অনলাইনে সিঙ্ক করুন")।
3. `offlineDb.ts`-এর schema বদলালে `DB_VERSION` বাড়াতে হবে (পুরনো entry-র জন্য migration/ফেলে দেওয়ার সিদ্ধান্ত লাগবে)।

## #২ লগআউটে push subscription মোছা হয় না (মধ্যম)
**প্রমাণ:** `api.ts:841` ও `:1307`-এ `unsubscribePush` আছে, কিন্তু কোনো `.tsx`/`.ts` থেকে ডাকা হয় না।
সার্ভারের logout (`routes/auth.js:185`, `guardianAuth.js:337`) শুধু cookie মোছে।
**ঝুঁকি:** শেয়ার করা ফোনে অভিভাবক A লগআউট করার পরও A-র সন্তানের নোটিফিকেশন (ফি, ফলাফল) ওই ফোনে আসতে থাকে।
**প্রস্তাবিত ফিক্স:** logout-এর আগে `registration.pushManager.getSubscription()` → `api.(guardian.)unsubscribePush(endpoint)` →
`subscription.unsubscribe()` (best-effort, ব্যর্থ হলেও logout চলবে)। শুধু client বদলালেই চলে।

## #৩ JWT ৭ দিন, revoke নেই (মধ্যম)
**প্রমাণ:** `middleware/auth.js:35` `expiresIn: "7d"`; `tokenVersion`/`passwordChangedAt` জাতীয় কিছু `server/src`-এ নেই।
cookie `httpOnly` ও `secure` (production) ঠিক আছে, কিন্তু চুরি হওয়া/হারানো ফোনের token লগআউট বা পাসওয়ার্ড বদলের পরও ৭ দিন চলে।
APK/PWA হলে ফোন হারানোর সম্ভাবনা বাড়ে। **প্রস্তাব:** ইউজার টেবিলে `token_version` (SQL migration — protected) ও token-এ সেটা বাঁধা;
পাসওয়ার্ড বদল/"সব ডিভাইস থেকে লগআউট"-এ বাড়ানো। সিদ্ধান্ত ও অনুমতি ছাড়া করা হবে না।

## #৪ আপলোড যাচাই (নিম্ন–মধ্যম)
**প্রমাণ:** `routes/uploads.js` — `info.mime.startsWith("image/")` বা `application/pdf`; MIME আসে ক্লায়েন্টের পাঠানো `data:` প্রিফিক্স থেকে।
`image/svg+xml` ঢোকে; ফাইলের আসল bytes যাচাই হয় না। `express.json` সীমা ৬ MB, ফাইলের সীমা ১ MB (ঠিক আছে)।
ফাইল Cloudinary-তে যায় (অ্যাপের origin-এ নয়), তাই সরাসরি XSS ঝুঁকি কম।
**প্রস্তাব:** MIME allowlist (`jpeg, png, webp, gif, pdf`), SVG বাদ, magic-bytes যাচাই।

## #৫ repo hygiene (নিম্ন–মধ্যম)
- `server/backups/*.json` (৩টি) zip-এ আছে। বিষয়বস্তু ডেমো (৯ জন নকল ছাত্র, `users` ফাঁকা, কোনো secret নেই), কিন্তু
  `.gitignore`-এ `server/backups` নেই (শুধু `.dockerignore`-এ আছে)। সার্ভার আসল backup এই ফোল্ডারেই লেখে (`routes/backup.js:83`) —
  তাই আসল ছাত্রদের তথ্য `git add -A`-এ commit হয়ে যেতে পারে। **প্রস্তাব:** `.gitignore`-এ `server/backups/` যোগ ও ট্র্যাক হয়ে থাকলে `git rm --cached`।
- খালি স্ট্রে ফাইল: `tar`, `hardware-bridge/cd` (ভুল কমান্ডের ফল); পুরনো `deploy_cctv6.bat` (এখন অপ্রয়োজনীয়)। মুছে ফেলা নিরাপদ।
- **secret স্ক্যান:** AWS/GitHub/Stripe/private-key/ডাটাবেস-URL ধরনের প্যাটার্ন খোঁজা হয়েছে — আসল secret পাওয়া যায়নি
  (শুধু `.env.example`, ডক ও টেস্ট কনফিগে placeholder)। `frigate-config/config.yml`-এ `rtsp://username:password@…` placeholder।

## #৬ যা ঠিক আছে (যাচাই করা)
- auth/guardian/CSRF cookie: `httpOnly` (CSRF বাদে — ডিজাইনে), `secure` ও `SameSite=None` production-এ, CSRF double-submit আছে।
- production-এ `JWT_SECRET` ≥ ৩২ অক্ষর না হলে সার্ভার চালুই হয় না (`validateAuthConfig()`, `index.js:57`)।
  ডিফল্ট স্ট্রিং শুধু dev-এর জন্য।
- token প্রতিষ্ঠান-বাঁধা (`institutionCode`) — এক প্রতিষ্ঠানের token অন্যটিতে চলে না।
- service worker `/api/` কখনও cache করে না (ধাপ ৩-এও অপরিবর্তিত); push/notificationclick অক্ষত।
- CORS allowlist, rate limit (আপলোডে ৩০/মিনিট) আছে।

## #৭ `npm audit` — ইউজারকে চালাতে হবে
এই সেশনে npm registry-তে পৌঁছানো যায়নি, তাই দুর্বলতার তালিকা নেই। নিজের পিসিতে:
```
cd E:\madrasah-website\client && npm audit
cd E:\madrasah-website\server && npm audit
cd E:\madrasah-website && npm audit
```
ফলাফল (শুধু `high`/`critical` লাইন) এজেন্টকে দিলে সে বিশ্লেষণ করবে। `npm audit fix --force` নিজে চালাবে না (major আপগ্রেড ভাঙতে পারে)।

## পরের ধাপ (ইউজার সিদ্ধান্ত নেবে)
প্রস্তাবিত অগ্রাধিকার: #১ → #২ → #৫ → #৪ → #৩। ইউজার বললে "ধাপ ৫-এর ফিক্স করো: #১, #২" ধরনের নির্দিষ্ট তালিকা দিয়ে।

## ফিক্সের বিবরণ (#১ ও #২)
নতুন: `client/src/lib/offlineSession.ts` (বর্তমান মালিক + cache মালিক-চিহ্ন), `client/src/lib/sessionCleanup.ts` (লগইন/লগআউট সহায়ক)।
বদলানো: `offlineCache.ts` (`clearGetCache`), `offlineDb.ts` (`ownerKey`; শুধু নিজের entry দেখা যায়), `offlineSync.ts` (মালিক ছাড়া flush নয়),
`AuthContext.tsx`, `GuardianAuthContext.tsx`, `Layout.tsx`, `GuardianShell.tsx`, `i18n/en.ts`, `i18n/bn.ts`।
আচরণ:
1. **অফলাইন cache:** মালিক (`staff:<id>`/`guardian:<id>`) বদলালে বা লগআউটে মুছে যায়; একই ইউজার রিলোড করলে cache থাকে (অফলাইনে খোলা চলে)।
2. **outbox:** প্রতিটি entry-তে মালিক বসে; অন্য ইউজার দেখতেও পায় না, পাঠাতেও পারে না। লগআউটে মোছা হয় না (অসিঙ্ক কাজ হারাবে না) — মালিক আবার লগইন করলে অনলাইনে সিঙ্ক হয়।
   **পুরনো entry** (এই আপডেটের আগে জমা, মালিক-চিহ্ন নেই) আগের মতোই যে-কেউ লগইন করলে পাঠাতে পারে — একবারের সীমাবদ্ধতা।
3. **লগআউট সতর্কতা:** লগআউটের আগে একবার flush চেষ্টা; তারপরও অসিঙ্ক থাকলে `confirm` ("N টি এন্ট্রি … তবুও লগআউট?")। "না" দিলে লগইন থাকে।
4. **push:** লগআউটের আগে (cookie থাকতে) সার্ভারে subscription মুছে, তারপর ব্রাউজারে `unsubscribe()`; ব্যর্থ হলেও লগআউট চলে। পরের লগইনে `*PushSetup` নতুন subscription বানায়।
5. **সীমাবদ্ধতা:** মালিক বদলের সময় cache মোছা ও `/auth/me` cache লেখার একটা ক্ষুদ্র race আছে — প্রথম লোডে অফলাইন-লগইন cache একবার হারাতে পারে; পরের অনলাইন লোডে আবার তৈরি হয়।
