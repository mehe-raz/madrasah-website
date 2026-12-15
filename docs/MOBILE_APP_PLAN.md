# মোবাইল অ্যাপ প্ল্যান (PWA → Android APK)

ইউজার বললে "ধাপ N কমপ্লিট করো": এই ফাইল ও `AGENTS.md` পড়ো, শুধু ধাপ N করো।

## অবস্থা বোর্ড (এজেন্ট শুধু এখানেই লিখবে)
| ধাপ | কাজ | অবস্থা | তারিখ | সংক্ষিপ্ত নোট |
|---|---|---|---|---|
| ১ | আইকন ও manifest | সম্পন্ন | 2026-12-11 | `npm run check` ও ফোনে install পরীক্ষা বাকি |
| ২ | Install বাটন | সম্পন্ন | 2026-12-11 | কোড শেষ; ফোনে install পরীক্ষা বাকি |
| ৩ | অফলাইন ও আপডেট | সম্পন্ন | 2026-12-11 | কোড শেষ; `npm run check` ও ফোনে deploy-পরবর্তী/অফলাইন পরীক্ষা বাকি |
| ৪ | গতি | সম্পন্ন | 2026-12-11 | কোড শেষ; `npm run check`, আগে/পরে chunk size ও Lighthouse ইউজারকে চালাতে হবে |
| ৫ | নিরাপত্তা | সম্পন্ন (#৩ বাদে) | 2026-12-11 | ফিক্স #১ #২ #৪ #৫ কোড শেষ; #৩ (JWT revoke, ডাটাবেস বদল) ইউজার বাদ দিয়েছে; `npm audit` ইউজারকে চালাতে হবে; `npm run check` ও ফোনে পরীক্ষা বাকি |
| ৬ | আসল ফোনে পরীক্ষা | বাকি | | |
| ৭ | Android APK | চলছে | 2026-12-13 | **Android Studio প্রজেক্ট তৈরি: `android/`** (TWA, Gradle, ম্যানিফেস্ট, আইকন, `assetlinks` স্ক্রিপ্ট, বাংলা README); তিন ধরনের অ্যাপ বানানো যায়: স্টাফ/অ্যাডমিন (ডিফল্ট), অভিভাবক (`PROFILE=guardian`), প্ল্যাটফর্ম (`PROFILE=platform`); অফলাইন = ওয়েব অ্যাপের নিজস্ব (সার্ভিস-ওয়ার্কার + outbox), প্ল্যাটফর্ম অ্যাপে নেই। এখনো কোনো Android SDK/ফোনে বিল্ড-চালানো হয়নি। বাকি: `android/app-config.properties`-এ আসল `SITE_URL`, Android Studio-তে sync+বিল্ড, ধাপ ৬ (আসল ফোনে পরীক্ষা), signing fingerprint বসানো (`server/well-known/assetlinks.json` এখনো `[]`) |

অবস্থা: বাকি / চলছে / সম্পন্ন। পরিকল্পনা নতুন করে লিখবে না। "চলছে" হলে নোটে লিখবে কোন ফাইল পর্যন্ত হয়েছে। আগের ধাপ "বাকি" থাকলে ইউজারকে জানাবে।

## স্থির সিদ্ধান্ত
- বর্তমান React 19 + Vite + Express + Postgres-ই থাকবে। React Native/Flutter-এ নতুন করে লেখা নয়।
- পেইড সার্ভিস নয়। নতুন dependency লাগলে আগে ইউজারকে জিজ্ঞেস।
- আগে থেকেই আছে, আবার বানাবে না: lazy routes, immutable asset cache, compression, helmet/CSP, CSRF, rate limit, RBAC, tenant isolation, web push, `lib/offline*.ts`, `OfflineStatusBar`, `lib/cloudinaryImage.ts`, `lib/imageCompress.ts`।

## প্রতি সেশনের নিয়ম
1. পড়বে শুধু `AGENTS.md`, এই ফাইল, আর ধাপে লেখা ফাইল। পুরো repo ঘোরা নয়।
2. `docs/CURRENT_TASK.md` খুব বড়; শুধু প্রথম ২০ লাইন।
3. CSP-তে inline script নিষিদ্ধ। JSX-এ `style={{}}` নিষিদ্ধ; `components/ui` বা `.ds-*` class।
4. protected path (`AGENTS.md`) বদলাতে আগে অনুমতি।
5. `npm run check` পাস না করলে কাজ শেষ নয়।
6. zip হবে **ক্রমযোজিত**: আগের সব ধাপের ফাইল + এই ধাপের ফাইল (নিচের "ফাইল তালিকা", বর্তমান প্রজেক্টের সর্বশেষ কপি, relative path সহ), যেমন `mobile-phase-1-3.zip`। সাথে একটি CMD: `E:\`-এর zip → `E:\madrasah-website`-এ overwrite → root, client, server-এ npm install → npm run check → পাস করলেই git add, commit, push।
7. শেষে (বা লিমিট ফুরানোর আগে) শুধু অবস্থা বোর্ড হালনাগাদ করবে। এই ফাইলও zip-এ থাকবে।

## ফাইল তালিকা (ক্রমযোজিত; প্রতি ধাপে নতুন ফাইল যোগ করো)
- `AGENTS.md`
- `docs/MOBILE_APP_PLAN.md`
- `client/index.html`
- `client/public/icon.svg`
- `client/public/icon-192.png`
- `client/public/icon-512.png`
- `client/public/icon-maskable-512.png`
- `client/public/apple-touch-icon.png`
- `client/public/manifest.webmanifest`
- `client/public/guardian-manifest.webmanifest`
- `client/public/install-capture.js`
- `client/src/components/InstallApp.tsx`
- `client/src/components/Topbar.tsx`
- `client/src/components/GuardianShell.tsx`
- `client/src/index.css`
- `client/public/sw.js`
- `client/src/main.tsx`
- `client/src/lib/swUpdate.ts`
- `client/src/components/OfflineStatusBar.tsx`
- `client/src/i18n/en.ts`
- `client/src/i18n/bn.ts`
- `docs/OFFLINE_FIRST_TESTING.md`
- `client/src/modules/Dashboard.tsx`
- `client/src/modules/DashboardCharts.tsx`
- `client/src/components/CameraFeed.tsx`
- `client/src/pages/Home.tsx`
- `client/src/pages/ClassesCourses.tsx`
- `client/src/pages/Admission.tsx`
- `client/src/pages/guardian/GuardianDashboard.tsx`
- `docs/MOBILE_SECURITY_REPORT.md`
- `client/src/lib/offlineSession.ts`
- `client/src/lib/sessionCleanup.ts`
- `client/src/lib/offlineCache.ts`
- `client/src/lib/offlineDb.ts`
- `client/src/lib/offlineSync.ts`
- `client/src/context/AuthContext.tsx`
- `client/src/context/GuardianAuthContext.tsx`
- `client/src/components/Layout.tsx`
- `server/src/routes/uploads.js`
- `server/src/lib/uploadValidation.js`
- `server/src/lib/__tests__/uploadValidation.test.js`
- `.gitignore`
- `docs/CURRENT_TASK.md`
- `docs/PROJECT_MAP.md`

## CMD টেমপ্লেট (শুধু ZIP, FILES, MESSAGE বদলাবে)
```
cd /d E:\madrasah-website && tar -xf E:\ZIP.zip -C E:\madrasah-website && call npm install && cd client && call npm install && cd ..\server && call npm install && cd .. && call npm run check && git add FILES && git commit -m "MESSAGE" && git push
```

## ধাপ ১: আইকন ও manifest — সম্পন্ন
PNG আইকন (192, 512, maskable, apple-touch), ভাঙা `icon.svg` ঠিক, guardian `scope` ঠিক।

## ধাপ ২: Install বাটন
- ফাইল: নতুন `client/src/components/InstallApp.tsx`, নতুন `client/public/install-capture.js`, `client/index.html`, `components/Topbar.tsx`, `components/GuardianShell.tsx`, `index.css`।
- কাজ: `beforeinstallprompt` React লোডের আগেই external script-এ ধরে রাখা; বাটন "অ্যাপ ইনস্টল করুন"; iPhone-এ "Share → Add to Home Screen" নির্দেশনা; standalone মোডে বা ইনস্টলের পর লুকানো।
- শেষ শর্ত: staff অ্যাপ `/`-এ, guardian অ্যাপ `/guardian`-এ খোলে।

## ধাপ ৩: অফলাইন ও আপডেট — সম্পন্ন (কোড)
করা হয়েছে: নতুন SW আর নিজে `skipWaiting()` করে না, অপেক্ষা করে; `lib/swUpdate.ts` সেটা ধরে `OfflineStatusBar`-এ "নতুন ভার্সন এসেছে — রিফ্রেশ করুন" নোটিশ দেখায় (staff `Layout` + guardian `GuardianShell` দুই জায়গায়); বাটনে চাপলে SW সক্রিয় হয়ে পেজ রিলোড। install-এ `/index.html` ও তার `/assets/*` precache; অনলাইন navigation-এ shell + asset হালনাগাদ; asset cache সর্বোচ্চ ১২০টি (shell-এর asset বাদ দিয়ে পুরনোগুলো আগে মোছে); `/assets/` হারানো chunk HTML হয়ে ফিরলে (server catch-all) সেটা আর cache হয় না। `/api/`, push, notificationclick অপরিবর্তিত। অতিরিক্ত ফাইল: `lib/swUpdate.ts` (নতুন), `i18n/en.ts`, `i18n/bn.ts` (২টি নতুন key)।
বাকি: `docs/OFFLINE_FIRST_TESTING.md` §৪-এর চেকলিস্ট ইউজারকে ফোনে চালাতে হবে। পুরনো বিবরণ:
- ফাইল: `client/public/sw.js`, `client/src/main.tsx`, `components/OfflineStatusBar.tsx`। আগে পড়ো `docs/OFFLINE_FIRST_TESTING.md`।
- কাজ: "নতুন ভার্সন এসেছে — রিফ্রেশ" নোটিশ; সফল navigation-এ cached shell হালনাগাদ; build-এর প্রধান asset precache না হলে প্রথম অফলাইন খোলা পরীক্ষা করে ঠিক করা; asset cache-এর সর্বোচ্চ সীমা।
- ধরবে না: `/api/` SW cache-এ যাবে না; push ও notificationclick কোড অপরিবর্তিত।
- শেষ শর্ত: ডিপ্লয়ের পর ও অফলাইনে সাদা স্ক্রিন নেই।

## ধাপ ৪: গতি — সম্পন্ন (কোড)
কোড পড়ে পাওয়া ও ঠিক করা ৪টি সমস্যা (এই সেশনে build/Lighthouse চালানো যায়নি, তাই সংখ্যা নেই — নিচে "মাপার নিয়ম"):
1. **Dashboard-এ recharts:** Dashboard-ই staff-এর প্রথম পেজ, আর `charts` chunk (recharts) আগে পেজের সাথেই লাগত। এখন চার্ট নতুন `modules/DashboardCharts.tsx`-এ (lazy) — কার্ড/পরিসংখ্যান আগে আঁকা হয়, চার্টের জায়গায় ফাঁকা বক্স (`min-height`) থাকে যাতে লাফ (CLS) না হয়।
2. **hls.js:** `CameraFeed.tsx` শুরুতেই `import Hls` করত, তাই Cameras পেজের chunk-এ ঢুকে থাকত। এখন `import("hls.js")` শুধু স্ট্রিম চালুর মুহূর্তে।
3. **Google Font:** `Noto Sans Bengali` ৫টি আলাদা weight (400;500;600;700;800) → একটি variable range `400..800`। কোডে ৯০০ weight বহু জায়গায় আছে; আগের মতোই ৮০০-তে নামে, চেহারা বদলায়নি।
4. **ছবি:** `Home.tsx` (কার্ড), `ClassesCourses.tsx`, `Admission.tsx` (16:9 কার্ড, `w_800`), `GuardianDashboard.tsx` (সন্তানের ছবি, `w_120`), `GuardianShell.tsx` (লোগো, `w_80`) — সবই `cloudinaryResize` দিয়ে। Cloudinary URL না হলে অপরিবর্তিত।
অপরিবর্তিত: `vite.config.ts`, `App.tsx` (lazy route আগে থেকেই সব), `sw.js`।
**মাপার নিয়ম (ইউজার):** (ক) আগের ভার্সনে `cd client && npm run build` — `charts-*.js`, `Dashboard-*.js`, `Cameras-*.js`, `index-*.js`-এর gzip সাইজ লিখে রাখো; একই কাজ নতুন ভার্সনে; (খ) Chrome DevTools → Lighthouse → Mobile, Dashboard ও Home-এ LCP/INP/CLS আগে-পরে; (গ) Network ট্যাবে ফন্ট request সংখ্যা। লক্ষ্য: LCP < 2.5s, INP < 200ms, CLS < 0.1।
**দেখে নেবে:** বাংলা লেখার চেহারা ফন্ট বদলের পর ঠিক আছে কিনা (বিশেষ করে মোটা/ভারী লেখা); ক্যামেরা পেজে স্ট্রিম চলে কিনা।
পুরনো বিবরণ:
- ফাইল: `client/vite.config.ts`, `client/index.html`, `client/src/App.tsx`, মাপে যে পেজ ধরা পড়ে।
- কাজ: আগে `npm run build`-এর chunk size ও Lighthouse mobile (ইউজার চালিয়ে দেবে) লিখে রাখা; তারপর সবচেয়ে বড় ৩টি সমস্যা: ভারী chunk (charts, hls.js শুধু দরকারে), Google Font weight কমানো বা self-host, ছবিতে `cloudinaryResize`।
- লক্ষ্য: LCP < 2.5s, INP < 200ms, CLS < 0.1। আগে/পরে সংখ্যা রিপোর্ট।

## ধাপ ৫: নিরাপত্তা — রিপোর্ট সম্পন্ন, ফিক্স বাকি
**ফিক্স #১ #২ #৪ #৫ সম্পন্ন (কোড, ইউজারের অনুমতিতে — `AuthContext`/`GuardianAuthContext` ছুঁয়েছে)।** **#৩ (JWT revoke) ইউজার সিদ্ধান্তে বাদ** — ডাটাবেস/protected path বদলাতে হবে; পরে চাইলে আলাদা করে। বাকি: `npm audit` (ইউজার চালাবে)। এরপর ধাপ ৬ (আসল ফোনে পরীক্ষা)।
ফলাফল `docs/MOBILE_SECURITY_REPORT.md`-এ। মূল ৩টি: (১) লগআউটের পর অফলাইন cache/outbox থেকে যায় ও পরের ইউজারের session-এ sync হতে পারে; (২) লগআউটে push subscription মোছা হয় না; (৫) `server/backups` git-এ যাওয়ার ঝুঁকি। ফিক্স শুরুর আগে ইউজারের অনুমতি/তালিকা লাগবে। `npm audit` ইউজার চালাবে।
মূল নির্দেশ (পুরনো):
- আগে শুধু রিপোর্ট; অনুমতি পেলে ফিক্স।
- `npm audit` (client, server)।
- logout (`context/AuthContext.tsx`, `GuardianAuthContext.tsx`)-এর পর `lib/offlineDb.ts`/`offlineCache.ts`-এর ডেটা ও push subscription থাকে কিনা (শেয়ার করা ফোন)।
- অন্য প্রতিষ্ঠানের ডেটা দেখা যায় কিনা, cookie flag, upload যাচাই, repo-তে secret।

## ধাপ ৬: আসল ফোনে পরীক্ষা (HTTPS-এ সাইট চালু থাকতে হবে)
- এজেন্ট বাংলা চেকলিস্ট দেবে, ইউজার চালাবে: কম দামের Android, iPhone, ধীর নেট।
- install, login, হাজিরা, ফি, push, অফলাইন → অনলাইন sync, আপডেট। পাওয়া বাগ ঠিক করা।

## ধাপ ৭: Android APK (ধাপ ৬ পাস করার পর)
- আগে জিজ্ঞেস: কোন প্রতিষ্ঠানের domain, staff নাকি guardian অ্যাপ, বিতরণ কীভাবে।
- **Android Studio প্রজেক্ট `android/` তৈরি হয়েছে** (Bubblewrap/PWABuilder-এর বদলে সরাসরি Gradle + Google-এর `androidbrowserhelper`; কাজ একই TWA)। ব্যবহার: `android/README.md`। (আগের ভাবনা:) Bubblewrap/PWABuilder দিয়ে TWA; `client/public/.well-known/assetlinks.json` যোগ ও সেটি সার্ভ হচ্ছে কিনা যাচাই (express.static dotfiles)।
- signing key git-এ নয়, দুই জায়গায় backup।
- বিতরণের আগে Android developer verification-এর বর্তমান নিয়ম ওয়েবে যাচাই।
