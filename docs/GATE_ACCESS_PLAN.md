# গেট অ্যাক্সেস ও ডিভাইস নিয়ন্ত্রণ প্ল্যান (ZKTeco + ম্যাগনেটিক লক)

ইউজার বললে "গেট ভাগ N কমপ্লিট করো": এই ফাইল ও `AGENTS.md` পড়ো, শুধু ভাগ N করো।
"শুরু করো" বা "যেখানে থেমেছিল সেখান থেকে" বললে: অবস্থা বোর্ডের প্রথম "বাকি/চলছে" ভাগ থেকে শুরু।
ইউজার "ধাপ N" বললে সেটা মোবাইল প্ল্যান (`docs/MOBILE_APP_PLAN.md`), এটা নয়।

## ০. সব কাজের সূচি (এক নজরে; এজেন্ট এই অংশ হালনাগাদ করবে না, শুধু নিচের বোর্ড)
| ট্র্যাকার | কাজ | কোথায় |
|---|---|---|
| মোবাইল অ্যাপ | ধাপ ১–৫ কোড শেষ; ধাপ ৬ আসল ফোনে পরীক্ষা, ধাপ ৭ APK বাকি | `docs/MOBILE_APP_PLAN.md` |
| হাজিরা ঠিকঠাক | বাংলাদেশ সময়, স্বয়ংক্রিয় অনুপস্থিত, দেরিতে পৌঁছানো/দুইবার আসা পাঞ্চ, অফলাইন queue — কোড শেষ | নিচে ধারা ২ |
| গেট নিয়ম (এই ফাইল) | ভাগ ১–৭ | নিচের বোর্ড |
| অন্যান্য বাকি | `docs/CURRENT_TASK.md`-এ "বাকি" ও "- [ ]" চিহ্নিত: শিফট ৯ম ধাপ যাচাই, নিজের SIM বাল্ক SMS শেষ ধাপ, প্ল্যাটফর্ম বিলিং (মাসিক রিমাইন্ডার, bKash sandbox), ফিঙ্গারপ্রিন্ট ডিভাইস আসল মেশিনে যাচাই, push-এর নতুন টেবিল পুরনো প্রতিষ্ঠানে চালানো | `docs/CURRENT_TASK.md` |

## অবস্থা বোর্ড (এজেন্ট শুধু এখানেই লিখবে)
| ভাগ | কাজ | অবস্থা | তারিখ | সংক্ষিপ্ত নোট |
|---|---|---|---|---|
| ১ | নিয়মের ভাণ্ডার + হিসাবের ফাংশন + টেস্ট + সেটিংস স্ক্রিন | সম্পন্ন | 2026-12-12 | কোড ও `gateRules` ২৩টি টেস্ট (এজেন্টের পরিবেশে) পাস; `npm run check` ইউজার চালাবে — ফেল করলে আগে সেটা ঠিক করবে। `gate_access`, `leave_passes`, `device_commands` তিনটি টেবিলই স্কিমায় যোগ। permission `gate` যোগ; `gatePass` ভাগ ৩-এ |
| ২ | "গেট চালু/বন্ধ" বাটন, স্বয়ংক্রিয় বন্ধ, লগ | সম্পন্ন | 2026-12-12 | `POST /api/gate/open`, `/close`, `GET /status`; scheduler প্রতি ৫ মিনিটে `autoCloseAt` পার হলে বন্ধ লিখে (`gateScheduler.js`); প্রতি বদল `recordAudit`; `GateRules.tsx`-এর উপরে বড় বাটন ও "বন্ধ থাকলেও যারা ঢুকতে পারবে" তালিকা; `gateRules` টেস্ট ২৯টি (এজেন্টের পরিবেশে) পাস; `npm run check` ইউজার চালাবে। মেশিনে পাঠানো ভাগ ৪-এ (UI-তে লেখা আছে) |
| ৩ | ছুটির পাস (শিক্ষক/Admin অনুমতি) | সম্পন্ন | 2026-12-12 | `/api/gate-passes` (GET/POST/DELETE), permission `gatePass` (Admin + Teacher; Teacher শুধু নিজের শ্রেণি); মেয়াদ ডিফল্ট ৩০, সর্বোচ্চ ১২০ মিনিট; এক ছাত্রের একটাই active পাস; মেয়াদ শেষে `expired` (লেজি + scheduler); অভিভাবককে SMS (ব্যর্থ হলে পাস থাকে); `Attendance.tsx`-এ "ছুটি দিন"/বাতিল; `gateRules` টেস্ট ৩৭টি (এজেন্টের পরিবেশে) পাস; `npm run check` ইউজার চালাবে |
| ৪ | মেশিনে নির্দেশ পাঠানোর queue + ZKTeco অনুবাদক ফাইল | সম্পন্ন (আসল মেশিনে যাচাই বাকি) | 2026-12-12 | `device_commands` queue (`lib/deviceCommands.js`), অনুবাদক `lib/zktecoCommands.js`, `/iclock/getrequest` ও `/iclock/devicecmd`, `lib/gateMachineSync.js` (গেট/পাস/রাতের রিসেট); `zktecoCommands` টেস্ট ১৩টি পাস। **নির্দেশের আসল রূপ অযাচাইকৃত অনুমান** — বিশেষ করে গ্রুপের time zone বদলের লাইন; ভাগ ৭-এ মেশিনে মিলাতে হবে। `npm run check` ইউজার চালাবে |
| ৫ | অবস্থা দেখানো (ডিভাইস পেজ, গেট পেজ) | সম্পন্ন | 2026-12-12 | `AttendanceDevices.tsx`-এ শেষ যোগাযোগ, সংযোগ অবস্থা, বাকি/ব্যর্থ নির্দেশ, নির্দেশ তালিকা, "ব্যর্থ আবার পাঠান" (Admin); গেট পেজে "মেশিনে পৌঁছেছে"/সংযোগ নেই চিহ্ন; `deviceStatus` টেস্ট ২টি (এজেন্টের পরিবেশে) পাস; `npm run check` ইউজার চালাবে |
| ৬ | মেশিন সেটিংসের বাংলা গাইড `docs/GATE_MACHINE_SETUP_GUIDE.md` | সম্পন্ন (মেশিনের মেনু অযাচাইকৃত) | 2026-12-12 | ১১ ধাপের গাইড; সফটওয়্যারের অংশ কোড দেখে মিলানো (✅), মেশিনের মেনুর নাম স্মৃতি-ভিত্তিক (⚠️) — আসল মডেল জানার পর ভাগ ৭-এ সংশোধন। কোড বদল নেই |
| ৭ | আসল মেশিনে পরীক্ষা ও `zktecoCommands.js` সমন্বয় (ইউজার মেশিন কেনার পর) | বাকি | | |

অবস্থা: বাকি / চলছে / সম্পন্ন। পরিকল্পনা নতুন করে লিখবে না। "চলছে" হলে নোটে লিখবে কোন ফাইল পর্যন্ত হয়েছে।
আগের ভাগ "বাকি" থাকলে ইউজারকে জানাবে (ভাগ ৫, ৬ ছাড়া অন্যগুলো ক্রমে করা ভালো)।

## প্রতি সেশনের নিয়ম
1. পড়বে শুধু `AGENTS.md`, এই ফাইল, আর ভাগে লেখা ফাইল। `docs/CURRENT_TASK.md` শুধু প্রথম ২০ লাইন।
2. protected path (`AGENTS.md` নিয়ম ৪) বদলাতে আগে ইউজারকে জানাবে: বিশেষ করে `server/sql/*` (স্কিমা), `server/src/config/roles.js` (নতুন permission key), `server/src/index.js`-এর security অংশ। এই প্ল্যান ওই বদল স্পষ্টভাবে চায় (ভাগ ১: স্কিমা ও permission; ভাগ ৪: `/iclock/getrequest`), তাই কাজ শেষে কী বদলাল ও কেন তা লিখে জানাবে।
3. CSP-তে inline script নিষিদ্ধ। JSX-এ `style={{}}` নিষিদ্ধ; `components/ui` বা `.ds-*` class।
4. নতুন npm dependency লাগলে আগে ইউজারকে জিজ্ঞেস।
5. `npm run check` পাস না করলে কাজ শেষ নয়। ইউজার চালাবে (CMD-তেই আছে); এজেন্ট চালাতে না পারলে সেটা স্পষ্ট বলবে।
6. **ফাইল সবসময় একসাথে:** প্রতি ভাগ শেষে দুটো zip দেবে, প্রজেক্ট-রুট থেকে সঠিক relative path-সহ।
   - `madrasah-website-full-gate-N.zip` — **পুরো প্রজেক্ট** (আগের সব কাজসহ, সর্বশেষ কপি)। নতুন এজেন্টকে এটাই দিলে সে অবস্থা বোর্ড পড়ে সর্বশেষ কাজ থেকে শুরু করবে।
   - `madrasah-update-gate-N.zip` — **ক্রমযোজিত পরিবর্তিত ফাইল** (আগের ভাগগুলোর পরিবর্তিত ফাইলসহ)। ইউজার এটাই `E:\` ড্রাইভে রাখে।
   - নিচের "ফাইল তালিকা" প্রতি ভাগে হালনাগাদ করবে।
7. সাথে **একটাই CMD** দেবে (ইউজারের পছন্দ): `E:\`-এর zip → `E:\madrasah-website`-এ overwrite → root, client, server-এ npm install → `npm run check` → পাস করলেই কাজ অনুযায়ী মেসেজে git add, commit, push। ব্যর্থ হলে থামবে, push নয়। নমুনা:
   `cd /d E:\madrasah-website && tar -xf E:\FILE.zip -C E:\madrasah-website && call npm install && cd client && call npm install && cd ..\server && call npm install && cd .. && call npm run check && git add <ফাইল/ফোল্ডার> && git commit -m "<বার্তা>" && git push`
8. ভাগ শেষে (বা লিমিট ফুরানোর আগে) অবস্থা বোর্ড, "ফাইল তালিকা" ও নিচের "হ্যান্ডঅফ নোট" হালনাগাদ করবে।
9. ইউজার বাংলায় লেখে; উত্তর বাংলায়, ছোট ও সহজ। মোবাইলে পড়ে, তাই আগে উত্তর, পরে ব্যাখ্যা।

## ১. লক্ষ্য (ইউজারের ভাষায় সারাংশ)
- গেটের লক ম্যাগনেটিক (বিদ্যুৎ গেলে খুলে যায়)। কার্ড/আঙুলে গেট খুলবে; পাঞ্চের ডেটা সফটওয়্যারে আসবে; অভিভাবককে SMS যাবে।
- **নিয়ম ১ (সময়সূচি):** ছাত্র-ছাত্রীর কার্ড/আঙুল শুধু Admin/Super Admin-এর ঠিক করা সময়ে কাজ করবে; আগে-পরে নয়।
- **নিয়ম ২ (সবসময় অনুমতি):** শিক্ষক, Admin, Super Admin ও Admin/Super Admin-এর নির্বাচিত কার্ড/আঙুল সবসময় ঢুকতে-বেরোতে পারবে।
- **নিয়ম ৩ (চালু না করা পর্যন্ত বন্ধ):** Admin/Super Admin দিনের গেট "চালু" না করা পর্যন্ত "সবসময় অনুমতি" তালিকার বাইরের কেউ ঢুকতে পারবে না।
- **নিয়ম ৪ (ছুটি):** ছাত্র-ছাত্রী সময়ের বাইরে বের হতে পারবে শুধু শিক্ষক (নিজের শ্রেণির), Admin বা Super Admin তাকে আলাদাভাবে অনুমতি দিলে, নির্দিষ্ট সময়ের জন্য।

## ২. আগে থেকে আছে (নতুন করে বানাবে না)
- ZKTeco ADMS endpoint `/iclock/*` (`server/src/routes/deviceIngest.js`), ডিভাইস নিবন্ধন (`attendance_devices`, `routes/attendanceDevices.js`), `lib/devicePunch.js`, `hardware-bridge/` (এখন `punchQueue.js` সহ)।
- বাংলাদেশ সময়: `server/src/lib/bdTime.js` (`bdDate`, `bdTime`, `bdMinutesOfDay`, `bdDayRange`, `punchTimeFromDevice`)। হাজিরার তারিখ/সময় কখনো সরাসরি `toISOString()` দিয়ে নয়।
- স্বয়ংক্রিয় অনুপস্থিত: `lib/autoAbsent.js` + `autoAbsentScheduler.js` (শিফট + fingerprint/card থাকলে, শিফটের ২০% পাঞ্চ করলে; `AUTO_ABSENT_AFTER_MINUTES` ডিফল্ট ৬০; `DISABLE_AUTO_ABSENT=true` বন্ধ করে)।
- পাঞ্চ: মেশিনের সময় নেওয়া হয় (ভুল ঘড়ি হলে সার্ভারের সময়); একই পাঞ্চ দুইবার এলে উপেক্ষা; entry = দিনের প্রথম, exit = শেষ পাঞ্চ; অজানা আঙুল/কার্ডে সার্ভারের সময় (enroll স্ক্রিনের জন্য)। ২ ঘণ্টার বেশি পুরনো পাঞ্চে SMS যায় না।
- শিফট (`shifts`, `class_shifts`), কিয়স্ক, SMS wallet/`sendGuardianSms`, `recordAudit`, `settings` টেবিল (key/value JSON), `teacherScope` (শিক্ষকের নিজের শ্রেণি)।
- Android APK প্রস্তুতি: `/platform` manifest, `server/well-known/assetlinks.json` রুট (ফাইলে এখন `[]`)।

## ৩. স্থির সিদ্ধান্ত (ইউজার ঠিক করেছে)
- মেশিন **ZKTeco**; পছন্দের মডেল F22 (Wi-Fi) বা F18 (LAN); ৫০০ আঙুল যথেষ্ট; ADMS/Push চালু থাকতে হবে; লক রিলে + exit বাটন + কার্ড (ID বা Mifare, ইউজার ঠিক করবে)।
- গেট কেচি গেট; **এখন একটাই মেশিন, গেটের ভেতরে** (বাইরের বাচ্চারা হাত ঢুকিয়ে পাঞ্চ দিতে পারে, তাই নাগালের নিরাপদ জায়গায়)। ভবিষ্যতে দুটো (বাইরেরটা ঢোকার, ভেতরেরটা বের হওয়ার)।
- একটা মেশিন ঢোকা-বেরোনো আলাদা চেনে না, তাই নিয়ম সময়-ভিত্তিক: ছাত্র-ছাত্রী শুধু ঢোকার ও ছুটির সময়ের জানালায়; মাঝের সময়ে শিক্ষক/Admin নিজে খুলে দেন, বা সফটওয়্যারের ছুটির পাস।
- লকের জন্য আলাদা ১২V পাওয়ার সাপ্লাই, ব্যাকআপ ব্যাটারি/UPS, ভেতরে exit বাটন (নাগালের বাইরে), জরুরি বের হওয়ার ব্যবস্থা। তার জোড়া টেকনিশিয়ান করবে।
- পেইড সার্ভিস নয়। ZKTeco-র পেইড সফটওয়্যার (ZKBio) ছাড়া চলবে।
- "গেট চালু" হবে **সফটওয়্যারের বাটনে** (ইউজার সম্মতি দিয়েছে ধরে এগোবে; না দিলে ভাগ ২ শুরুর আগে জিজ্ঞেস করবে)।
- নেট/সার্ভার বন্ধ থাকলে মেশিন শেষ পাঠানো অবস্থায় নিজে চলবে; শিক্ষক/Admin কখনো আটকা পড়বে না।

## ৪. আর্কিটেকচার
**মেশিন প্রতি স্ক্যানে নিজে সিদ্ধান্ত নেয়** (সার্ভারকে জিজ্ঞেস করে না)। তাই সফটওয়্যারের কাজ: (ক) নিয়ম ঠিক রাখা, (খ) নিয়মগুলো মেশিনের সেটিংয়ে পাঠানো, (গ) পাঞ্চ/লগ/SMS।

```
settings JSON + gate_access + leave_passes  →  lib/gateRules.js (খাঁটি ফাংশন, টেস্টযোগ্য)
                                              →  device_commands (queue)  →  zktecoCommands.js  →  মেশিন
```

**মেশিনের নিজস্ব সক্ষমতা (ম্যানুয়াল সেটআপ, একবার):** ৫০টা time zone (প্রতিটায় সাত দিন), গ্রুপ, ছুটির নিয়ম, "Unlock Combination" (ছাত্রী + শিক্ষক একসাথে স্ক্যান)। প্রস্তাবিত গ্রুপ:
- গ্রুপ ১ "সবসময়": time zone ২৪ ঘণ্টা (শিক্ষক, Admin, নির্বাচিত)।
- গ্রুপ ২ "ছাত্র": time zone = ঢোকা + ছুটির জানালা।
- গ্রুপ ৩ "বন্ধ": কোনো time zone নেই (গেট চালুর আগের অবস্থা)।
সফটওয়্যার ব্যক্তি বা গ্রুপ বদলায়; ৫০০ জনকে একে একে নয়, যতটা সম্ভব গ্রুপের time zone একবারে বদলাবে।

## ৫. ডেটা মডেল (ভাগ ১ থেকে; `server/sql/supabase_schema.sql`-এ `create ... if not exists`; পুরনো প্রতিষ্ঠানের জন্য ম্যানুয়াল SQL ধাপ ইউজারকে স্পষ্ট জানাবে)
- `settings` key `gateSchedule`: `{ "days": { "0": [{"from":"07:30","to":"08:30"},{"from":"13:00","to":"13:30"}], ... }, "holidays": ["YYYY-MM-DD"] }` (দিনের কী ০ = রবি … ৬ = শনি, JavaScript `getDay()` অনুযায়ী — ভাগ ১-এ এটাই ঠিক হয়েছে; সময় "HH:MM" বাংলাদেশ সময়, শেষ মিনিটসহ; `from` > `to` হলে জানালা মধ্যরাত পেরোয়)। Admin/Super Admin ঠিক করবে।
- `settings` key `gateState`: `{ "open": false, "since": ISO, "byUserId": n, "autoCloseAt": "HH:MM" }`।
- `gate_access` (`id`, `personType` 'student'|'staff', `personId`, `mode` 'always'|'scheduled'|'blocked', `updatedBy`, `updatedAt`; unique (`personType`,`personId`))। ডিফল্ট: staff = always, student = scheduled (সেটিংস key `gateStaffDefault` দিয়ে বদলানো যাবে)।
- `leave_passes` (`id`, `studentId`, `grantedByUserId`, `grantedByName`, `reason`, `validFrom`, `validUntil`, `status` 'active'|'used'|'expired'|'cancelled', `usedAt`, `createdAt`)।
- `device_commands` (`id`, `deviceId` → `attendance_devices`, `type`, `payload` text JSON, `status` 'pending'|'sent'|'done'|'failed', `attempts`, `createdAt`, `sentAt`, `doneAt`, `error`)।
- সব সময় বাংলাদেশ সময়ে (`bdTime.js`); টাইমস্ট্যাম্প ISO UTC, তারিখ `YYYY-MM-DD` বাংলাদেশের।
- নতুন permission key: `gate` (Super Admin, Admin: নিয়ম/চালু-বন্ধ/তালিকা) ও `gatePass` (Teacher + Admin + Super Admin: ছুটির পাস)। `server/src/config/roles.js` বদল protected; `npm run check` client কপি নিজে বানায়।

## ৬. ভাগগুলো

### ভাগ ১ — নিয়মের ভাণ্ডার ও হিসাব
- স্কিমা (৫ নং ধারা), `server/src/lib/gateRules.js`: খাঁটি ফাংশন `decideAccess({ person, mode, now, schedule, state, passes })` → `{ allowed, reason }` এবং `expectedRoster(...)`। এখানে কোনো db বা মেশিনের কোড নেই।
- `server/src/lib/__tests__/gateRules.test.js` (vitest): সময়ের জানালা, ছুটির দিন, always/blocked, গেট বন্ধ অবস্থা, মধ্যরাত পেরোনো জানালা, বাংলাদেশ সময়।
- `server/src/routes/gate.js` (`/api/gate`, permission `gate`): সূচি পড়া/লেখা (Zod `lib/*Schemas.js` প্যাটার্নে), ব্যক্তির mode বদল, `recordAudit`।
- ক্লায়েন্ট: Settings-এর কাছাকাছি "গেটের নিয়ম" স্ক্রিন (`client/src/modules/GateRules.tsx`, lazy route); `components/ui` ব্যবহার করবে।
- ফাইল (প্রত্যাশিত): `server/sql/supabase_schema.sql`, `server/src/config/roles.js`, `server/src/index.js` (শুধু route mount), `server/src/lib/gateRules.js`, `.../gateSchemas.js`, `server/src/routes/gate.js`, টেস্ট, `client/src/modules/GateRules.tsx`, route/menu ফাইল (`PROJECT_MAP.md` দেখে খুঁজবে)।

### ভাগ ২ — গেট চালু/বন্ধ
- `POST /api/gate/open` ও `/close` (permission `gate`); স্বয়ংক্রিয় বন্ধ সময় (`autoCloseAt`) পার হলে `autoAbsentScheduler.js`-এর মতো scheduler/lazy-trigger দিয়ে বন্ধ; প্রতি বদল `recordAudit`।
- ড্যাশবোর্ডে/গেট পেজে বড় "গেট চালু করুন" বাটন ও বর্তমান অবস্থা; বন্ধ অবস্থায় কারা ঢুকতে পারে (always তালিকা) দেখাবে।
- ভাগ ৪ না হওয়া পর্যন্ত এটা শুধু সফটওয়্যারের অবস্থা; মেশিনে প্রভাব ভাগ ৪-এ। এই সীমা UI-তে লিখে দেবে ("মেশিনে পাঠানো হয়নি")।

### ভাগ ৩ — ছুটির পাস
- `POST /api/gate/passes` (permission `gatePass`; শিক্ষক শুধু নিজের শ্রেণির ছাত্র — `lib/teacherScope.js` দিয়ে), `GET` তালিকা, `DELETE`/cancel। মেয়াদ ডিফল্ট ৩০ মিনিট, সর্বোচ্চ ২ ঘণ্টা (সেটিংসে বদলযোগ্য)।
- পাস দিলে: হাজিরায় ওই ছাত্রের `exitTime` বা নোট, অভিভাবককে SMS (`sendGuardianSms`, wallet থেকে; ব্যর্থ হলে পাস বাতিল নয়), `recordAudit`।
- মেয়াদ শেষে status `expired`; একবার ব্যবহৃত (ভাগ ৪-এর পর `used`) হলে আবার চলবে না।
- UI: শিক্ষক/Admin-এর হাজিরা পেজে প্রতি ছাত্রের পাশে "ছুটি দিন" বাটন (`client/src/modules/Attendance.tsx` ন্যূনতম পরিবর্তনে)।

### ভাগ ৪ — মেশিনে নির্দেশ পাঠানো (সবচেয়ে ঝুঁকিপূর্ণ; আসল মেশিন ছাড়া অনুমান-ভিত্তিক)
- `device_commands` queue; `lib/deviceCommands.js` (enqueue, claim, ack)।
- `/iclock/getrequest` (`routes/deviceIngest.js`): এখন কিছু ফেরত দেয় না; pending নির্দেশ **ZKTeco-র ভাষায়** ফেরত দেবে। এই ভাষা শুধু `server/src/lib/zktecoCommands.js` ফাইলে থাকবে, যাতে মেশিন কেনার পর একটা ফাইল বদলালেই চলে। নির্দেশের আসল রূপ ZKTeco-র Push প্রোটোকল ডকুমেন্ট ও মেশিনের raw লগ (`hardware-bridge/raw-requests.log`) থেকে যাচাই করতে হবে; অনুমান করে "জানা সত্য" হিসেবে লিখবে না।
- ম্যাপিং: গেট চালু → ছাত্র গ্রুপের time zone খোলা; ছুটির পাস → ওই ছাত্র সাময়িক গ্রুপ ১-এ, মেয়াদ শেষে ফেরত (revert নির্দেশও queue-তে); প্রতিদিন মধ্যরাতে সবাইকে ডিফল্টে ফেরানো (revert আটকে গেলে)। ব্যর্থ revert-এ লাল সতর্কতা।
- ADMS নির্দেশ না নিলে বিকল্প ১: মাদ্রাসার কম্পিউটারে `hardware-bridge` LAN-এ ZKTeco SDK/প্রোটোকলে নির্দেশ চালাবে (cloud থেকে `device_commands` টেনে)। বিকল্প ২: গেট চালুর জন্য আলাদা ওয়াই-ফাই রিলে (লকের বিদ্যুৎ সফটওয়্যার থেকে)। বিকল্প ৩: শুধু মেশিনের নিজস্ব সময়সূচি, সফটওয়্যার শুধু লগ/SMS। কোনটা নেওয়া হলো ভাগ ৭-এ নোট করবে।
- `zktecoCommands.js`-এর unit test (নির্দেশ তৈরির ফাংশন) থাকবে, মেশিনের সাথে মিলানো বাকি দেখাবে।

### ভাগ ৫ — অবস্থা দেখানো
- `AttendanceDevices.tsx`-এ প্রতি মেশিনের শেষ যোগাযোগ, বাকি/ব্যর্থ নির্দেশ, "আবার পাঠান" বাটন; গেট পেজে "মেশিনে পৌঁছেছে কি" চিহ্ন।

### ভাগ ৬ — মেশিন সেটিংয়ের বাংলা গাইড
- `docs/GATE_MACHINE_SETUP_GUIDE.md`: মেনুর ধাপে ধাপে (ADMS server ঠিকানা/পোর্ট, Comm Key, time zone, গ্রুপ, ছুটি, Unlock Combination, লক রিলে সময়, exit বাটন, ঘড়ি বাংলাদেশ সময়ে), সফটওয়্যারে ডিভাইস নিবন্ধন, fingerprint ID মেলানো, পরীক্ষার তালিকা, নিরাপত্তা সতর্কতা। মেশিনের আসল মেনুর নাম মডেলভেদে আলাদা — আসল মডেল জানার পর সংশোধন করবে।

### ভাগ ৭ — আসল মেশিনে পরীক্ষা (ইউজার মেশিন কেনার পর)
পরীক্ষার তালিকা (ফল এই ফাইলে লিখে রাখবে):
1. মেশিন সার্ভারে পাঞ্চ পাঠায়? সময় সঠিক (বাংলাদেশ)? একই পাঞ্চ দুইবার গেলে একবারই ধরা হয়?
2. নেট বন্ধ রেখে কয়েকটা পাঞ্চ → নেট এলে সঠিক সময়ে হাজিরা বসে?
3. `getrequest` দিয়ে কোন নির্দেশ মেশিন নেয়? (গ্রুপ/time zone বদল, দরজা খোলা)
4. নিয়ম ১–৪ আসল গেটে: সময়ের বাইরে ছাত্র আটকায়, শিক্ষক ঢোকে, ছুটির পাস কাজ করে, রাতে/ছুটিতে বন্ধ।
5. বিদ্যুৎ গেলে গেট খোলে কিনা, ভেতর থেকে exit বাটনে বের হওয়া যায় কিনা (নিরাপত্তা)।
6. অফলাইনে শিক্ষক/Admin আটকান না।

## ৭. ঝুঁকি ও সতর্কতা
- মেশিন কোনো কারণে নির্দেশ না নিলে ভাগ ৪-এর ফল আসবে না; নিয়ম ১–২ মেশিনের নিজস্ব সেটিংয়েই চলে।
- সফটওয়্যারে কাউকে নিষ্ক্রিয় বা মুছলে মেশিন থেকে নিজে মুছে যায় না; আলাদা নির্দেশ লাগবে (ভাগ ৪-এ ঐচ্ছিক; অন্তত ইউজারকে সতর্ক করবে)।
- ছুটির পাসের revert আটকে গেলে ছাত্র দীর্ঘক্ষণ সবসময়-অনুমতিতে থাকবে — মধ্যরাতের রিসেট ও সতর্কতা বাধ্যতামূলক।
- ম্যাগনেটিক লক বিদ্যুৎ গেলে খোলে: ব্যাটারি/UPS ও রাতের পাহারা ইউজারকে মনে করিয়ে দেবে।
- মেশিনের ঘড়ি বাংলাদেশ সময়ে না থাকলে সব সময়-ভিত্তিক নিয়ম ভুল হবে।
- আইনি/শিশু-নিরাপত্তা: ছাত্রীদের আঙুলের ডেটা মেশিনেই থাকে; সফটওয়্যারে শুধু ID রাখে, আঙুলের টেমপ্লেট কপি নয়।

## ৮. হ্যান্ডঅফ নোট (শেষ এজেন্ট প্রতি সেশনে এখানে লিখবে)

**২০২৬-১২-২৩ — দোকানে পরীক্ষার প্রস্তুতি (আসল মেশিনে যাচাই হয়নি):** (১) Comm Key না পাঠানো Push/ADMS মেশিন এখন নিবন্ধিত SN দিয়ে চেনা যায় (`deviceIngest.js`)। (২) সংযোগের পপআপে সার্ভারের আসল ঠিকানা আসে (`DEVICE_SERVER_HOST` বা Render-এর `RENDER_EXTERNAL_HOSTNAME`)। (৩) "দরজা খুলুন" বোতাম: `POST /api/attendance-devices/:id/unlock` → `AC_UNLOCK`; ৪৫ সেকেন্ডে না পৌঁছালে বাতিল, কখনো দ্বিতীয়বার পাঠানো হয় না।

**২০২৬-১২-২৩ — রিভিউতে পাওয়া ৪টি সমস্যা ঠিক করা হয়েছে (আসল মেশিনে যাচাই হয়নি, commit হয়নি):** ব্লক/অনুমতি এখন মেশিনে যায় (ব্লক = গ্রুপ ৩); পুরোনো পাঠানো-কিন্তু-উত্তরহীন নির্দেশ `superseded` হয়; ব্যর্থ খোলা/বন্ধ ৩০ মিনিট পর আবার যায়; অসংরক্ষিত ADMS পাঞ্চে `OK` যায় না; `hardware-bridge` প্রত্যাখ্যাত পাঞ্চ রেখে দেয় (`dist` নতুন করে build করতে হবে); অর্ধেক-সেভ হওয়া পাঞ্চ পুনরায় পাঠালে হাজিরা তৈরি হয়।
- 2026-12-11: প্ল্যান লেখা হয়েছে; কোনো ভাগের কোড শুরু হয়নি। আগের সেশনে শেষ হওয়া কাজ ধারা ২-এ। পরের কাজ: গেট ভাগ ১।
- 2026-12-12: **ভাগ ১ সম্পন্ন** (কোড লেখা; `npm run check` ইউজার চালাবে)। পরের কাজ: গেট ভাগ ২।
  - protected path বদল (কারণ: প্ল্যান চায়): `server/sql/supabase_schema.sql` (শুধু শেষে ৩টি `create table if not exists` + index), `server/src/config/roles.js` (Admin-এ `gate`, `ROUTE_PERMISSION`-এ `/api/gate`), `server/src/index.js` (শুধু `/api/gate` mount; security অংশ অক্ষত)।
  - **ভাগ ৩-এর জন্য সতর্কতা:** `rbacMiddleware` শুধু পথের প্রথম অংশ (`/api/gate`) দেখে, তাই `/api/gate/passes` Teacher পাবে না। ছুটির পাসের রুট আলাদা prefix-এ (যেমন `/api/gate-passes`, permission `gatePass`) মাউন্ট করবে।
  - `gateRules.decideAccess()` ক্রম: blocked → always → ছুটির পাস (শুধু scheduled ছাত্র) → ছুটির দিন → গেট বন্ধ → সময়ের জানালা। গেট "চালু" ধরা হয় শুধু একই বাংলাদেশ-দিনে চালু করলে এবং `autoCloseAt`-এর আগে (আগের দিনের open ফ্ল্যাগ = বন্ধ)। ভাগ ২-এ `gateState` লেখার সময় `since` অবশ্যই ISO দেবে।
  - পুরনো প্রতিষ্ঠানের (মাল্টি-টেন্যান্ট) স্কিমায় ম্যানুয়াল SQL লাগবে: `supabase_schema.sql`-এর শেষ অংশ ("ভাগ ১ — gate rule book" থেকে শেষ পর্যন্ত) প্ল্যাটফর্মের migration টুলে চালাতে হবে। সিঙ্গেল-ডিপ্লয়মেন্টে সার্ভার চালু হলেই `initSchema()` টেবিল বানায়।
- শেষ zip (ভাগ ১): `madrasah-website-full-gate-1.zip` ও `madrasah-update-gate-1.zip`।
- 2026-12-12: **ভাগ ২ সম্পন্ন** (কোড লেখা; `npm run check` ইউজার চালাবে — এজেন্টের পরিবেশে node_modules ছিল না, তাই lint/typecheck/build চালানো যায়নি; শুধু `gateRules` টেস্ট ও সব সার্ভার ফাইলের `node --check` চালানো হয়েছে)। পরের কাজ: গেট ভাগ ৩ (ছুটির পাস)।
  - protected path বদল: `server/src/index.js` — শুধু `startGateAutoCloseJob()` চালু করার ৩ লাইন (autoAbsent scheduler-এর পাশে); security/helmet/rate-limiter অক্ষত। স্কিমা/roles বদলায়নি (permission `gate` আগেই ছিল)।
  - নতুন ডিজাইন: `lib/gateRules.js`-এ খাঁটি ফাংশন `buildOpenState`, `buildClosedState`, `needsAutoClose`; DB-ওয়ালা অংশ `lib/gateState.js` (`readGateState`, `writeGateState`, `closeStaleGate` — compare-and-set, তাই একই মুহূর্তে হাতে চালু/বন্ধ করলে ওভাররাইট হয় না)। `isGateOpen()` আগে থেকেই fail-closed (আগের দিনের flag বা `autoCloseAt` পার হলে বন্ধ), scheduler শুধু রেকর্ড ঠিক করে ও `gate.auto_closed` audit লেখে।
  - `autoCloseAt` ঐচ্ছিক; দিলে এখনকার বাংলাদেশ সময়ের পরে হতে হবে। ইতিমধ্যে চালু থাকলে `/open` ৪০৯ দেয়। বন্ধ অবস্থায় `/close` কিছু বদলায় না, audit-ও লেখে না।
  - ছুটির দিনে গেট চালু করা যায়, কিন্তু ছাত্র আটকাবে (`decideAccess` ছুটি আগে দেখে) — UI-তে সতর্কতা আছে।
  - **ভাগ ৩-এ মনে রাখবে:** `/api/gate-passes` আলাদা prefix + permission `gatePass` (ভাগ ১-এর নোট)। **ভাগ ৪-এ:** গেট চালু/বন্ধ বদলালে `device_commands`-এ নির্দেশ queue হবে — `routes/gate.js`-এর `/open`, `/close` ও `lib/gateState.js`-এর `closeStaleGate` তিন জায়গায় hook বসাবে।
- শেষ zip (ভাগ ২): `madrasah-website-full-gate-2.zip` ও `madrasah-update-gate-2.zip`।
- 2026-12-12: **ভাগ ৩ সম্পন্ন** (কোড লেখা; `npm run check` ইউজার চালাবে — এজেন্টের পরিবেশে node_modules ছিল না, তাই lint/typecheck/build চালানো যায়নি; শুধু `gateRules` টেস্ট, `node --check` ও `scripts/sync-roles.js` চালানো হয়েছে)। পরের কাজ: গেট ভাগ ৪।
  - protected path বদল (কারণ: প্ল্যান চায়): `server/src/config/roles.js` — `gatePass` Admin ও Teacher-কে, `ROUTE_PERMISSION`-এ `/api/gate-passes`; `client/src/lib/roles.generated.ts` `sync-roles.js` দিয়ে জেনারেট (হাতে বদলানো হয়নি); `server/src/index.js` — শুধু `/api/gate-passes` mount (security অংশ অক্ষত)। স্কিমা বদলায়নি (`leave_passes` ভাগ ১-এই ছিল)।
  - **সিদ্ধান্ত (প্ল্যান থেকে ইচ্ছাকৃত ব্যতিক্রম):** প্ল্যানে "হাজিরায় `exitTime` বা নোট" ছিল; আমি হাজিরার সারিতে কিছু লিখিনি। কারণ পাস মানে বের হওয়ার অনুমতি, বের হওয়া নয় — আসল exit সময় মেশিনের পাঞ্চ থেকে আসবে (ভাগ ৪); `attendance` টেবিলে নোট কলামও নেই (স্কিমা বদল protected)। পাস আছে কিনা হাজিরা পেজে ব্যাজে দেখায়, আর audit log-এ `gate.pass.created` লেখা হয়। ইউজার চাইলে পরে exitTime লেখা যোগ করা যায়।
  - SMS: নতুন notification type বানানো হয়নি; বিদ্যমান `attendancePunch` toggle ব্যবহার (sms.js ও SMS settings স্ক্রিন অক্ষত)। অভিভাবকের নম্বর `students.phone`।
  - মেয়াদের সীমা `settings` key `gatePassSettings` ({ defaultMinutes, maxMinutes }) থেকে পড়ে; এর জন্য এখনো কোনো স্ক্রিন নেই — না থাকলে ৩০/১২০।
  - `used` স্ট্যাটাস সেট করার কাজ ভাগ ৪-এর (মেশিন ছাত্রকে ছাড়লে)। `decideAccess` ইতিমধ্যে শুধু `active` পাস মানে, তাই `used`/`cancelled`/`expired` চলবে না।
  - **ভাগ ৪-এ:** পাস তৈরি/বাতিল/মেয়াদ-শেষে `device_commands`-এ ছাত্রকে সাময়িক গ্রুপ ১-এ নেওয়া ও ফেরানোর নির্দেশ queue হবে — hook বসবে `routes/gatePasses.js`-এর POST ও DELETE এবং `lib/gatePasses.js`-এর `expireOldPasses`-এ।
- শেষ zip (ভাগ ৩): `madrasah-website-full-gate-3.zip` ও `madrasah-update-gate-3.zip`।
- 2026-12-12: **ভাগ ৪ সম্পন্ন (কোড; মেশিনে যাচাই হয়নি)** — `npm run check` ইউজার চালাবে (এজেন্টের পরিবেশে node_modules ছিল না; চালানো হয়েছে শুধু `gateRules` ৩৭ + `zktecoCommands` ১৩ টেস্ট, সব নতুন/বদলানো সার্ভার ফাইলে `node --check`, এবং stubbed db দিয়ে circular-require/queue-সংযোগের smoke test)। পরের কাজ: গেট ভাগ ৫।
  - protected path বদল (কারণ: প্ল্যান ভাগ ৪-এ `/iclock/getrequest` বদলাতে বলে): `server/src/routes/deviceIngest.js` — `getrequest` এখন নির্দেশ ফেরত দেয়, নতুন `POST /iclock/devicecmd` (ফলাফল গ্রহণ)। প্রমাণীকরণ আগের `/cdata` ATTLOG-এর মতোই (`authenticateIngestRequest`); ব্যর্থ হলে আগের মতো সাধারণ `OK`। `server/src/index.js` বদলায়নি; স্কিমাও না (`device_commands` ভাগ ১-এই ছিল)।
  - **মেশিনে একবার হাতে সেট করতে হবে (ভাগ ৬-এর গাইডে যাবে):** গ্রুপ ১ = সবসময়, ২ = ছাত্র-ছাত্রী, ৩ = বন্ধ; time zone ১ = ২৪ ঘণ্টা, ২ = ছাত্রের সময়ের জানালা (গেটের নিয়ম পাতার সময়সূচির মতো), ৩ = কখনো নয় (খালি)। গ্রুপ ১→TZ১, গ্রুপ ৩→TZ৩ স্থির। সব ছাত্র-ছাত্রীকে গ্রুপ ২-এ enroll করতে হবে; শিক্ষক/Admin গ্রুপ ১-এ। সংখ্যাগুলো `zktecoCommands.js`-এর `GROUP`/`TIMEZONE`-এ।
  - ম্যাপিং: গেট চালু → গ্রুপ ২-এর time zone ২; বন্ধ → ৩ (একটাই নির্দেশ, ৫০০ জনকে একে একে নয়)। ছুটির পাস → ওই ছাত্র গ্রুপ ১-এ; বাতিল/মেয়াদ শেষে গ্রুপ ২-এ ফেরত। শুধু যাদের `fingerprintId` (মেশিনের PIN) আছে তাদের জন্য নির্দেশ যায়; বাকিদের পাস শুধু সফটওয়্যারে থাকে।
  - **কী অযাচাইকৃত:** (১) `DATA UPDATE GROUP GroupId=…\tTimeZone1=…` — সম্পূর্ণ অনুমান, ডকুমেন্টেড কোনো ADMS নির্দেশ পাইনি; মেশিন ফেরালে প্ল্যানের বিকল্প ১/২/৩ (ভাগ ৪ বিবরণ)। (২) `DATA UPDATE USERINFO … Grp=` — ক্ষেত্রের নাম পরিচিত ধরন, কিন্তু আংশিক রেকর্ডে অন্য ক্ষেত্র মুছে যায় কিনা ফার্মওয়্যারভেদে আলাদা (আঙুলের টেমপ্লেট আলাদা টেবিল, ছোঁয়া হয় না)। (৩) `C:<id>:<cmd>` উত্তর ও `devicecmd`-এর `ID=&Return=&CMD=` ফরম্যাট — সাধারণভাবে জানা, তবু আসল লগে মিলাতে হবে। (৪) মেশিন `commkey` getrequest-এও পাঠায় কিনা অজানা (ATTLOG-এর মতো একই অনুমান; না পাঠালে নির্দেশ যাবে না)।
  - সুরক্ষা: নির্দেশ পাঠানোর সময় PIN শুধু ইংরেজি অক্ষর/সংখ্যা (≤২৪), নাম থেকে ট্যাব/নতুন লাইন ফেলা হয়; অজানা ধরন/ভুল payload সরাসরি `failed` হয়, নীরবে হারায় না। মেশিন সাড়া না দিলে ২ মিনিট পর পুনরায় পাঠায়, ৩ বারের পর `failed`।
  - স্ব-মেরামত: `gateScheduler.js`-এর ৫ মিনিটের sweep-এ `ensureGateState()` (মেশিনকে শেষ জানানো অবস্থা `gateMachineApplied` মিলিয়ে দেখে) ও `dailyReset()` (রাত ০০:০৫-এর পর দিনে একবার; গেট-অবস্থা জোর করে আবার পাঠায় এবং গত ৪৮ ঘণ্টায় গ্রুপ ১-এ নেওয়া অথচ চালু পাস নেই এমন সবাইকে ফেরত পাঠায়)। ব্যর্থ নির্দেশ থাকলে গেট স্ক্রিনে লাল সতর্কতা; ডিভাইস পেজে বিস্তারিত ভাগ ৫-এ।
  - ইচ্ছাকৃত সীমা: সফটওয়্যারে কাউকে নিষ্ক্রিয়/মুছলে মেশিন থেকে মুছে যায় না (§৭, ঐচ্ছিক ছিল — করা হয়নি)। দরজা খোলার (unlock) নির্দেশ বানাইনি — ম্যাপিংয়ে লাগেনি।
  - **ভাগ ৫-এ:** `device_commands` পড়ে ডিভাইস পেজে প্রতি মেশিনের বাকি/ব্যর্থ নির্দেশ ও "আবার পাঠান"; গেট পেজে `machine` (pending/failed) আগে থেকেই `GET /api/gate/status`-এ আছে। **নতুন মেশিন যোগ করলে** পরের sweep-এ `ensureGateState` শুধু তখনই পাঠায় যখন আগের অবস্থা বদলেছে; জোর করে পাঠাতে রাতের `dailyReset` বা গেট একবার চালু/বন্ধ করা লাগবে।
- শেষ zip (ভাগ ৪): `madrasah-website-full-gate-4.zip` ও `madrasah-update-gate-4.zip`।
- 2026-12-12: **ভাগ ৫ সম্পন্ন** (কোড; `npm run check` ইউজার চালাবে — এজেন্টের পরিবেশে node_modules ছিল না; চালানো হয়েছে `gateRules` ৩৭ + `zktecoCommands` ১৩ + `deviceStatus` ২ টেস্ট, সব সার্ভার ফাইলে `node --check`, stubbed db দিয়ে retry/stats-এর smoke test)। পরের কাজ: গেট ভাগ ৬ (বাংলা গাইড)।
  - protected path/স্কিমা বদল নেই। `routes/attendanceDevices.js` (permission `attendance`) বাড়ল: `GET /` এখন প্রতি ডিভাইসে `lastSeenAt`, `connection` (never/online/stale), `pendingCommands`, `failedCommands`, `lastError` দেয়; নতুন `GET /:id/commands` (শেষ ৩০টি) ও `POST /:id/commands/retry` (permission `gate` — শুধু Admin/Super Admin; কারণ এতে কে গেট পার হবে বদলাতে পারে)।
  - **"শেষ যোগাযোগ" কোথায় থাকে:** `attendance_devices`-এ কলাম নেই, স্কিমা বদল protected, তাই বিদ্যমান `settings` টেবিলে key `deviceSeen:<deviceId>` (`lib/deviceStatus.js`)। মেশিন `getrequest`, `devicecmd` বা ATTLOG পাঠালে লেখা হয়, প্রতি ডিভাইসে মিনিটে একবারের বেশি নয়। ৩ মিনিটের মধ্যে যোগাযোগ = "সংযুক্ত", তার পরে "সংযোগ নেই"। এটা "মেশিন সফটওয়্যারের সাথে কথা বলেছে" — মেশিনের দরজা বাস্তবে খুলেছে তার প্রমাণ নয়।
  - **"আবার পাঠান" হুবহু পুরনো নির্দেশ ফেরত পাঠায় না** (`lib/deviceCommandRetry.js`): ব্যর্থ গেট-time-zone নির্দেশ মুছে এখনকার গেট-অবস্থা জোর করে আবার পাঠায়; ব্যর্থ "গ্রুপ ১-এ নাও" নির্দেশের পাস আর চালু না থাকলে সেটা মুছে ছাত্রকে গ্রুপ ২-এ ফেরানোর নির্দেশ পাঠায়; বাকিগুলো (revert ইত্যাদি) যেমন ছিল আবার জমা হয়। কারণ পুরনো নির্দেশ হুবহু পাঠালে মেশিন ভুল অবস্থায় যেতে পারত। প্রতি retry-তে audit `attendanceDevice.commandsRetried`।
  - গেট পেজ: `GET /api/gate/status`-এর `machine`-এ এখন `devices`, `lastSeenAt`, `connection` (none/never/online/stale) আছে; কার্ডে "মেশিনে পৌঁছেছে" (সংযুক্ত + কোনো নির্দেশ বাকি/ব্যর্থ নেই), "সংযোগ নেই" সতর্কতা, "কোনো মেশিন নিবন্ধিত নেই" বার্তা।
  - **ভাগ ৬-এর গাইডে লিখতে হবে:** ডিভাইস পেজে "সংযুক্ত" না দেখালে কী দেখবে (ADMS server ঠিকানা/পোর্ট, Comm Key, মেশিনের তারিখ-সময়); ব্যর্থ নির্দেশ দেখলে কী করবে; মেশিনের গ্রুপ/time zone একবার হাতে সেট (ভাগ ৪-এর নোট)।
- শেষ zip (ভাগ ৫): `madrasah-website-full-gate-5.zip` ও `madrasah-update-gate-5.zip`।
- 2026-12-12: **ভাগ ৬ সম্পন্ন** — শুধু ডকুমেন্ট, কোড/স্কিমা/protected path কিছুই বদলায়নি (তাই `npm run check`-এ নতুন ঝুঁকি নেই)। নতুন ফাইল `docs/GATE_MACHINE_SETUP_GUIDE.md`। পরের কাজ: গেট ভাগ ৭ (ইউজার মেশিন কেনার পর)।
  - গাইডে ✅ = কোড দেখে মিলানো (ডিভাইস নিবন্ধন, ফিঙ্গারপ্রিন্ট আইডি মেলানো, গেট চালু/বন্ধ, ছুটির পাস, ব্যর্থ নির্দেশ আবার পাঠানো), ⚠️ = মেশিনের মেনু (স্মৃতি-ভিত্তিক; নেটওয়ার্ক/Cloud Server/Comm Key, Access Control, time zone, গ্রুপ, লক সেটিং, ঘড়ি)। মডেল ও ফার্মওয়্যারে মেনুর নাম আলাদা হতে পারে — ভাগ ৭-এ আসল মেশিন দেখে ⚠️ অংশ সংশোধন করবে এবং পরীক্ষার তালিকা (গাইডের ধারা ১১ ও এই ফাইলের ভাগ ৭) পূরণ করবে।
  - গাইডের সংখ্যা (গ্রুপ ১/২/৩, time zone ১/২/৩) `lib/zktecoCommands.js`-এর `GROUP`/`TIMEZONE`-এর সাথে মেলানো; সেখানে বদলালে গাইডেও বদলাবে।
  - **ভাগ ৭-এ সবচেয়ে বড় প্রশ্ন:** মেশিন কি `DATA UPDATE GROUP …` (গ্রুপের time zone বদল) নেয়? না নিলে প্ল্যান ভাগ ৪-এর বিকল্প ১/২/৩ থেকে একটা বেছে `zktecoCommands.js` ও গাইডের ধারা ০, ৪, ৮ বদলাবে। এছাড়াও: মেশিন Comm Key কীভাবে পাঠায়, HTTPS/domain সমর্থন করে কিনা, `Grp=` সহ আংশিক USERINFO-তে নাম/কার্ড মুছে যায় কিনা।
- শেষ zip: `madrasah-website-full-gate-6.zip` (পুরো প্রজেক্ট, ভাগ ১–৬ সব) ও `madrasah-update-gate-6.zip` (ক্রমযোজিত পরিবর্তিত ফাইল)।

## ফাইল তালিকা (ক্রমযোজিত; প্রতি ভাগে নতুন ফাইল যোগ করো)
প্রস্তুতি ও হাজিরা-ফিক্সের ফাইল (সব zip-এ থাকে):
- `AGENTS.md`, `.gitignore`
- `docs/GATE_ACCESS_PLAN.md`, `docs/MOBILE_APP_PLAN.md`, `docs/CURRENT_TASK.md`, `docs/PROJECT_MAP.md`
- `server/src/index.js`, `server/well-known/assetlinks.json`
- `server/public-platform/index.html`, `server/public-platform/manifest.webmanifest`, `server/public-platform/icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png`
- `server/src/lib/bdTime.js`, `autoAbsent.js`, `devicePunch.js`, `attendanceSchedule.js`, `guardianData.js`, `guardianReminders.js`, `opsSchemas.js`, `__tests__/attendanceTime.test.js`
- `server/src/autoAbsentScheduler.js`
- `server/src/routes/attendance.js`, `staffAttendance.js`, `deviceAttendance.js`, `deviceIngest.js`, `dashboard.js`
- `hardware-bridge/index.js`, `hardware-bridge/punchQueue.js`
- `client/src/modules/Attendance.tsx`, `StaffAttendance.tsx`, `client/src/pages/guardian/GuardianAttendance.tsx`

ভাগ ৬-এর নতুন/বদলানো ফাইল:
- `docs/GATE_MACHINE_SETUP_GUIDE.md` (নতুন), `docs/GATE_ACCESS_PLAN.md`

ভাগ ৫-এর নতুন/বদলানো ফাইল:
- `server/src/lib/deviceStatus.js` (নতুন), `server/src/lib/deviceCommandRetry.js` (নতুন), `server/src/lib/__tests__/deviceStatus.test.js` (নতুন), `server/src/lib/deviceCommands.js` (`machineQueueStats` বাড়ল), `server/src/routes/attendanceDevices.js`, `server/src/routes/deviceIngest.js` (শেষ যোগাযোগ লেখা), `server/src/routes/gate.js` (fallback আকৃতি)
- `client/src/modules/AttendanceDevices.tsx`, `client/src/modules/GateRules.tsx`, `client/src/lib/api.ts`, `client/src/types/index.ts`, `client/src/i18n/bn.ts`, `client/src/i18n/en.ts`
- `AGENTS.md`, `docs/GATE_ACCESS_PLAN.md`

ভাগ ৪-এর নতুন/বদলানো ফাইল:
- `server/src/lib/zktecoCommands.js` (নতুন), `server/src/lib/deviceCommands.js` (নতুন), `server/src/lib/gateMachineSync.js` (নতুন), `server/src/lib/__tests__/zktecoCommands.test.js` (নতুন)
- `server/src/routes/deviceIngest.js` (`getrequest`, `devicecmd`), `server/src/routes/gate.js` (open/close hook, `machine` stats), `server/src/routes/gatePasses.js` (পাস দিলে/বাতিলে hook), `server/src/lib/gatePasses.js` (expire → revert), `server/src/lib/gateState.js` (স্বয়ংক্রিয় বন্ধে hook), `server/src/gateScheduler.js` (ensure/dailyReset)
- `client/src/modules/GateRules.tsx`, `client/src/types/index.ts`, `client/src/i18n/bn.ts`, `client/src/i18n/en.ts`
- `AGENTS.md`, `docs/GATE_ACCESS_PLAN.md`

ভাগ ৩-এর নতুন/বদলানো ফাইল:
- `server/src/lib/gatePasses.js` (নতুন), `server/src/routes/gatePasses.js` (নতুন), `server/src/lib/gateRules.js` (`buildPassWindow` ইত্যাদি), `server/src/lib/gateSchemas.js` (`gatePassCreateSchema`), `server/src/gateScheduler.js` (পাস expire), `server/src/config/roles.js`, `server/src/index.js` (mount), `server/src/lib/__tests__/gateRules.test.js`
- `client/src/modules/Attendance.tsx`, `client/src/lib/api.ts`, `client/src/lib/permissions.ts`, `client/src/lib/roles.generated.ts` (জেনারেটেড), `client/src/types/index.ts`, `client/src/i18n/bn.ts`, `client/src/i18n/en.ts`
- `AGENTS.md`, `docs/GATE_ACCESS_PLAN.md`

ভাগ ২-এর নতুন/বদলানো ফাইল:
- `server/src/lib/gateRules.js` (open/close খাঁটি ফাংশন), `server/src/lib/gateSchemas.js` (`gateOpenSchema`), `server/src/lib/gateState.js` (নতুন), `server/src/gateScheduler.js` (নতুন), `server/src/routes/gate.js`, `server/src/index.js` (scheduler চালু), `server/src/lib/__tests__/gateRules.test.js`
- `client/src/modules/GateRules.tsx`, `client/src/lib/api.ts`, `client/src/types/index.ts`, `client/src/i18n/bn.ts`, `client/src/i18n/en.ts`, `client/src/index.css`
- `AGENTS.md` (reusable তালিকায় এক লাইন), `docs/GATE_ACCESS_PLAN.md`

ভাগ ১-এর নতুন/বদলানো ফাইল:
- `server/sql/supabase_schema.sql`, `server/src/config/roles.js`, `server/src/index.js` (mount)
- `server/src/lib/gateRules.js`, `server/src/lib/gateSchemas.js`, `server/src/routes/gate.js`, `server/src/lib/__tests__/gateRules.test.js`
- `client/src/modules/GateRules.tsx`, `client/src/App.tsx`, `client/src/components/Sidebar.tsx`, `client/src/components/ProtectedRoute.tsx`
- `client/src/lib/api.ts`, `client/src/lib/permissions.ts`, `client/src/lib/icons.ts`, `client/src/lib/roles.generated.ts` (জেনারেটেড), `client/src/types/index.ts`
- `client/src/i18n/bn.ts`, `client/src/i18n/en.ts`, `client/src/index.css`
