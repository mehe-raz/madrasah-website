-- Kiosk pairing: one link works on one tablet (lib/kioskKey.js).
alter table attendance_devices add column if not exists "kioskNonce" text not null default '';
alter table attendance_devices add column if not exists "kioskTokenHash" text;
-- Server arrival time of a punch. Added without a default first so that old
-- rows stay empty instead of looking freshly scanned.
alter table attendance_logs add column if not exists "receivedAt" timestamptz;
alter table attendance_logs alter column "receivedAt" set default now();

-- Kiosk display options: hide roll/class, and show scans only between two
-- Bangladesh clock times (both empty = always).
alter table attendance_devices add column if not exists "kioskHideMeta" boolean not null default false;
alter table attendance_devices add column if not exists "kioskFrom" text not null default '';
alter table attendance_devices add column if not exists "kioskTo" text not null default '';
