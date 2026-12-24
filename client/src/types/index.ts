import type { Mismatch } from "../lib/syncPolicy";

export interface Student {
  id: number;
  admissionNumber?: string;
  admissionDate?: string;
  academicYear?: string;
  session?: string;
  name: string;
  nameEn: string;
  dateOfBirth?: string;
  birthRegistrationNumber?: string;
  gender?: string;
  religion?: string;
  studentPhoto?: string;
  roll: string;
  class: string;
  section?: string;
  dept: string;
  type: string;
  fee: number;
  due: number;
  // Computed by the server (FLOOR(due/fee), NULL-safe for fee=0) on every
  // GET /api/students response — see server/src/routes/students.js.
  monthsUnpaid?: number;
  admissionFee?: number;
  discount?: number;
  phone: string;
  blood: string;
  para: number;
  status: string;
  fatherName?: string;
  fatherMobile?: string;
  fatherOccupation?: string;
  motherName?: string;
  motherMobile?: string;
  motherOccupation?: string;
  guardianName?: string;
  guardianRelationship?: string;
  guardianMobile?: string;
  presentAddress?: string;
  permanentAddress?: string;
  district?: string;
  upazila?: string;
  postOffice?: string;
  village?: string;
  previousInstitution?: string;
  previousClass?: string;
  documents?: StudentDocuments;
  // docs/ATTENDANCE_DEVICE_SELFSERVICE_PLAN.md, Phase 2 — optional, set
  // once a student is enrolled on an attendance device (typed manually via
  // Phase 2B's form fields, or auto-filled by Phase 2C's scan-to-enroll
  // mode). Matches server/src/models/studentAdmission.js's TEXT_FIELDS.
  fingerprintId?: string;
  cardUid?: string;
  att?: string;
  // docs/SHIFT_SCHEDULE_PLAN.md, Phase 7 — populated only by
  // GET /api/attendance (not the general student record), same "present
  // only on the attendance list response" shape as `att` above.
  entryTime?: string;
  exitTime?: string;
  lateMinutes?: number | null;
  attendanceSummary?: {
    total: number;
    present: number;
    absent: number;
    late: number;
  };
}

export interface StudentDocuments {
  studentPhoto?: string;
  birthCertificate?: string;
  guardianNid?: string;
  previousCertificate?: string;
}

export interface Payment {
  id: number;
  studentId?: number;
  student: string;
  roll: string;
  category?: string;
  description?: string;
  amount: number;
  date: string;
  receipt: string;
  method: string;
  status: string;
  /** Only set when status is "Flagged" — why it needs Super Admin/Admin review (see payments.js). */
  flagReason?: string;
}

export interface IncomeEntry {
  id: number;
  category: string;
  amount: number;
  date: string;
  note: string;
  method: string;
  receipt: string;
  studentId?: number | null;
  student?: string;
  roll?: string;
  status: string;
}

export interface Expense {
  id: number;
  cat: string;
  amount: number;
  date: string;
  note: string;
}

export interface DeleteRequest {
  id: number;
  entityType: "income" | "expense" | "payment-delete" | "user-update" | "user-delete";
  entityId: number;
  label: string;
  amount: number;
  requestedByName: string;
  status: string;
  createdAt: string;
}

export interface BackupConfig {
  enabled: boolean;
  intervalHours: number;
  keepLocalCopies: number;
  keepDriveCopies: number;
  keepMonthlyDriveCopies?: number;
  destinations: string[];
  lastRunAt?: string;
  driveEncryptionEnabled?: boolean;
  // Server-maintained (routes/backup.js) — read-only here; PUT /backup/config
  // ignores whatever the client sends for these.
  lastBackupSizeBytes?: number;
  lastBackupTableCount?: number;
  lastBackupRowCount?: number;
  lastDriveStatus?: string;
  lastDriveError?: string;
  lastDrive2Status?: string;
  lastDrive2Error?: string;
  monitoringSince?: string;
  lastStaleAlertAt?: string;
}

export type BackupHealthLevel = "green" | "yellow" | "red";

// GET /api/backup/status — feeds the "ব্যাকআপ অবস্থা" card (BackupStatusCard.tsx).
export interface BackupStatus {
  level: BackupHealthLevel;
  reasons: { level: BackupHealthLevel; code: string; message: string }[];
  enabled: boolean;
  intervalHours: number;
  lastBackupAt: string;
  lastBackupSizeBytes: number;
  lastBackupTableCount: number;
  lastBackupRowCount: number;
  lastDriveStatus: string;
  lastDriveError: string;
  lastDrive2Status?: string;
  lastDrive2Error?: string;
  keepDriveCopies?: number;
  keepMonthlyDriveCopies?: number;
  drive: {
    configured: boolean;
    connected: boolean;
    accountEmail: string;
    lastUploadAt: string;
    lastUploadError: string;
  } | null;
  // Second Google account (optional extra off-site copy).
  drive2?: {
    configured: boolean;
    connected: boolean;
    accountEmail: string;
    lastUploadAt: string;
    lastUploadError: string;
  } | null;
  mirror: {
    configured: boolean;
    failedOver: boolean;
    consecutiveFailures: number;
    lastFailureAt: string;
    lastFailureReason: string;
  };
  lastDownload: { by: string; at: string; device: string } | null;
  staleAfterHours: number;
}

// "primary" = original connection, "secondary" = optional second Google account.
export type GoogleDriveSlot = "primary" | "secondary";

export interface GoogleDriveStatus {
  slot?: GoogleDriveSlot;
  configured: boolean;
  connected: boolean;
  accountEmail: string;
  folderLink: string;
  connectedAt: string;
  lastUploadAt: string;
  lastUploadError: string;
}

export interface IncomeSummary {
  total: number;
  count: number;
  byCategory: { cat: string; total: number }[];
}

export interface GoogleDriveFile {
  id: string;
  name: string;
  size: number;
  createdTime: string;
}

export interface Settings {
  name: string;
  address: string;
  phone: string;
  email: string;
  footer: string;
  currency: string;
  lang: string;
  theme: string;
  logo?: string;
  brandColor?: string;
  backupConfig?: string;
  // City/country the dashboard prayer-times widget looks up namaz timings
  // for (server/src/lib/prayerTimes.js). Optional: falls back to Dhaka,
  // Bangladesh server-side when unset.
  prayerCity?: string;
  prayerCountry?: string;
  // Optional GPS coordinates (decimal degrees, as strings — same text-column
  // convention as every other setting) captured via Settings > namaz >
  // "বর্তমান লোকেশন ব্যবহার করুন". When set, lib/prayerTimes.js prefers
  // these over prayerCity/prayerCountry for more precise timings.
  prayerLat?: string;
  prayerLng?: string;
}

// GET /api/public/prayer-times (server/src/lib/prayerTimes.js) — today's
// namaz timings plus Hijri/Bangla calendar date for the dashboard widget.
// "HH:mm" 24-hour time strings; unauthenticated + shared by every login's
// dashboard (Dashboard.tsx, GuardianDashboard.tsx).
export interface PrayerTimesData {
  city: string;
  country: string;
  // "coordinates" when the institution has captured a precise GPS location
  // in Settings; "city" when timings are resolved from the city name only.
  locationSource: "coordinates" | "city";
  date: {
    weekdayBn: string;
    bangla: { day: number; month: string; year: number };
    hijri: { day: number; month: string; year: number };
  };
  timings: {
    fajr: string | null;
    sunrise: string | null;
    dhuhr: string | null;
    asr: string | null;
    maghrib: string | null;
    isha: string | null;
  };
}

// GET /api/public/bd-locations (server/src/lib/bangladeshLocations.js) —
// all 64 Bangladesh districts and their upazilas, for the district→upazila
// picker in Settings > namaz. Static reference data, same for every
// institution.
export interface BangladeshLocationsData {
  districts: string[];
  upazilasByDistrict: Record<string, string[]>;
}

// The small, whitelisted subset of Settings that /api/public/settings
// exposes to logged-out visitors (see server/src/lib/publicSettings.js).
export interface PublicSettings {
  name: string;
  logo: string;
  address: string;
  phone: string;
  email: string;
  footer: string;
  brandColor: string;
  // docs/GENERAL_MODE_PLAN.md, Phase 7 — server/src/lib/publicSettings.js
  // resolves this from tenantContext (registry.institutions.institution_type),
  // falling back to "madrasah" when no tenant context exists (single-tenant
  // deployment). Used by Home.tsx to pick the right fallback institution
  // name when a tenant hasn't set one yet.
  institutionType: string;
}

// A single class/jamaat entry in the tenant's master list, managed by Super
// Admin from Settings and consumed by the admission form's class dropdown
// (both the authenticated Students module and the public admission-apply
// page). `en` is the stable data-layer slug stored on student records; `bn`
// is the display label. See server/src/lib/classOptions.js.
export interface ClassOption {
  bn: string;
  en: string;
  order: number;
}

// Hierarchical class/jamaat tree (বিভাগ -> গ্রুপ/নেসাব -> জামাত), replacing
// ClassOption's flat list — see server/src/lib/classTree.js for the exact
// shape/rules (leaf.en is what's stored on students.class). `leaf` is only
// true on selectable nodes (no children); non-leaf nodes exist purely to
// group the cascading dropdowns. `subjects` is only ever populated on leaf
// nodes — the classes/jamaats subjects are actually taught in.

// A single বিষয় (subject) taught within one leaf class/জামাত — see
// ClassTreeNode.subjects below. `en` is only unique within its own leaf's
// subject list, not across the whole tree (unlike a leaf's own `en`, which
// is a global data-label written to students.class).
export interface ClassTreeSubject {
  id: string;
  bn: string;
  en: string;
}

export interface ClassTreeNode {
  id: string;
  bn: string;
  en: string;
  leaf: boolean;
  children: ClassTreeNode[];
  subjects?: ClassTreeSubject[];
}

export interface SiteHighlight {
  icon: string;
  label: string;
}

// `image`/`imagePublicId` are optional so existing icon-only entries keep
// working untouched — the admin can attach a photo per card from the
// Website editor, and the public pages fall back to the plain icon card
// whenever no image was uploaded. Same url/publicId pattern as
// SiteGalleryItem below (Cloudinary secure_url + publicId for cleanup).
export interface SiteDepartment {
  icon: string;
  title: string;
  desc: string;
  image?: string;
  imagePublicId?: string;
}

export interface SiteClassItem {
  icon: string;
  title: string;
  desc: string;
  image?: string;
  imagePublicId?: string;
}

export interface SiteNotice {
  title: string;
  date: string; // ISO yyyy-mm-dd
  body: string;
}

export interface SiteAdmissionStep {
  icon: string;
  title: string;
  desc: string;
  image?: string;
  imagePublicId?: string;
}

// One uploaded photo on the public Gallery page. `url` comes back from
// POST /api/uploads (Cloudinary secure_url) — the editor never lets the
// admin type an arbitrary URL by hand, only upload a file. `publicId` is
// kept alongside so a removed photo can also be deleted from Cloudinary
// storage, not just dropped from this list. Older entries saved before
// this field existed simply won't have it (optional).
// `category` groups photos for the filter tabs on the public Gallery page
// (free text, chosen from SiteContent.galleryCategories — falls back to
// "সাধারণ" when unset so older entries keep working). `homeSlot` opts a
// photo into one of the fixed homepage placements — "none" (default, most
// photos) means it only shows on the /gallery page.
export type SiteGalleryHomeSlot = "none" | "hero" | "strip" | "cta";

export interface SiteGalleryItem {
  url: string;
  caption: string;
  publicId?: string;
  category?: string;
  homeSlot?: SiteGalleryHomeSlot;
}

export interface SiteContent {
  badge: string;
  heroSubtitle: string;
  highlights: SiteHighlight[];
  departments: SiteDepartment[];
  classes: SiteClassItem[];
  notices: SiteNotice[];
  // About-page-only fields. Kept separate from heroSubtitle/highlights above
  // so the "এবাউট" page never shows Home-page content — it has its own copy.
  aboutIntro: string;
  aboutMission: string;
  // Public "গ্যালারি" page. Empty by default; admin uploads real campus
  // photos from the Website module. Same pattern as classes/notices above.
  gallery: SiteGalleryItem[];
  // Admin-defined tag list used for the category filter chips on the
  // public Gallery page (e.g. "অনুষ্ঠান", "শ্রেণিকক্ষ", "খেলাধুলা").
  // Photos not tagged with one of these fall under "সাধারণ".
  galleryCategories: string[];
  // Public "ভর্তি" (Admission) page hero + "কীভাবে কাজ করে" steps.
  admissionBadge: string;
  admissionTitle: string;
  admissionSubtitle: string;
  admissionSteps: SiteAdmissionStep[];
  // Public "গ্যালারি" page hero + intro section text.
  galleryHeroBadge: string;
  galleryHeroTitle: string;
  galleryHeroSubtitle: string;
  galleryIntroBadge: string;
  galleryIntroTitle: string;
  galleryIntroSubtitle: string;
}

// What the public "ভর্তি" (admission) form submits. Stored server-side in
// the `admissions` table for staff to review later — this is new inbound
// data, not something pulled from existing records.
export interface AdmissionApplicationInput {
  studentName: string;
  studentNameEn?: string;
  dateOfBirth?: string;
  gender?: string;
  className: string;
  guardianName: string;
  guardianPhone: string;
  presentAddress?: string;
  previousInstitution?: string;
  note?: string;
}

export interface AdmissionApplication extends AdmissionApplicationInput {
  id: number;
  status: string;
  createdAt: string;
}

export interface Notification {
  id: number;
  type: string;
  title: string;
  body: string;
  entityType: string;
  entityId: number | null;
  link: string;
  createdAt: string;
  read: boolean;
}

export interface AuthUser {
  id: number;
  name: string;
  email: string;
  role: string;
}

export interface User {
  id: number;
  name: string;
  email?: string;
  role: string;
  isProtected?: boolean;
  /** Second login code turned on (docs/TWO_FACTOR.md). */
  twoFactor?: boolean;
  // Only present on rows where role === "Teacher" — see
  // lib/teacherScope.js on the server for how this scopes their access.
  assignedClasses?: string[];
}

// docs/STAFF_ATTENDANCE_PLAN.md, Phase 5 — staff registry (separate from
// User above, which is a software login account). userId is the optional
// link to a User for staff who also have a login.
export interface Staff {
  id: number;
  name: string;
  phone: string;
  designation: string;
  class: string;
  joiningDate: string;
  photo: string;
  status: "Active" | "Inactive";
  userId: number | null;
  note: string;
  // docs/STAFF_ATTENDANCE_PLAN.md, Phase 7 — device-punch enrollment,
  // same optional shape as students.fingerprintId/cardUid.
  fingerprintId: string;
  cardUid: string;
  // docs/SHIFT_SCHEDULE_PLAN.md, Phase 3 — optional shift assignment used
  // by Phase 4's auto-late-detection (lib/attendanceSchedule.js's
  // resolveShiftForStaff). null = no shift assigned, late-detection skips
  // this staff member (server-side fallback, see plan §Phase 4).
  shiftId: number | null;
  createdAt: string;
}

export const STAFF_DESIGNATIONS = [
  "শিক্ষক",
  "হিসাবরক্ষক",
  "পিয়ন",
  "দারোয়ান",
  "আয়া",
  "অন্যান্য",
] as const;

// docs/SHIFT_SCHEDULE_PLAN.md, Phase 2 — shift master data
// (routes/shifts.js). class_shifts (Phase 3) maps a class to one of
// these by id; staff.shiftId (also Phase 3) does the same for staff.
export interface Shift {
  id: number;
  name: string;
  nameEn: string;
  startTime: string; // 'HH:MM', 24-hour
  endTime: string;
  graceMinutes: number;
  active: boolean;
  createdAt: string;
}

// docs/SHIFT_SCHEDULE_PLAN.md, Phase 3 — one row of class_shifts, the
// shape both GET and PUT /api/class-shifts use (routes/classShifts.js —
// PUT wraps an array of these in { assignments: [...] }).
export interface ClassShiftAssignment {
  class: string;
  shiftId: number;
}

// docs/STAFF_ATTENDANCE_PLAN.md, Phase 6 — daily staff attendance response
// shape, mirrors AttendanceResponse (students) below with a "staff" row
// per active staff member.
export interface StaffAttendanceRow {
  id: number;
  name: string;
  designation: string;
  class: string;
  att: string;
  // docs/SHIFT_SCHEDULE_PLAN.md, Phase 7 — same shape as Student's
  // entryTime/exitTime/lateMinutes above, staff-side.
  entryTime?: string;
  exitTime?: string;
  lateMinutes?: number | null;
}

export interface StaffAttendanceResponse {
  date: string;
  staff: StaffAttendanceRow[];
}

export const USER_ROLES = [
  "Super Admin",
  "Admin",
  "Accountant",
  "Teacher",
  "Hostel Manager",
] as const;

export const INCOME_CATEGORIES = [
  "Student Fee",
  "Donation",
  "Zakat",
  "Sadaqah",
  "Government Grant",
  "Event Income",
  "Other",
] as const;

export interface PaginatedResult<T> {
  items: T[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface AuditLog {
  id: number;
  action: string;
  actorId: number | null;
  actorName: string;
  actorRole: string;
  entityType: string;
  entityId: number | null;
  label: string;
  details: string;
  createdAt: string;
}

export interface AuditLogMeta {
  actions: string[];
  entityTypes: string[];
}

export interface DashboardData {
  stats: {
    total: number;
    residential: number;
    monthlyIncome: number;
    totalDue: number;
    dueCount: number;
    monthlyExpense: number;
    attendance: string;
    attendancePct: string;
    // "রিস্ক জোন" — active students with an estimated 2+ months unpaid
    // (see server/src/routes/dashboard.js, docs/RISK_ZONE_PLAN.md Phase 1).
    riskCount: number;
    riskTotalDue: number;
  };
  incomeData: { month: string; income: number; expense: number }[];
  incomeByCategory?: { category: string; total: number }[];
  attendanceData: { day: string; present: number; absent: number; late: number }[];
  deptData: { name: string; value: number }[];
  logs: { id: number; action: string; user: string; time: string; icon: string }[];
}

export interface AttendanceResponse {
  date: string;
  dept?: string;
  students: Student[];
}

export interface ResultSubjectMark {
  name: string;
  marks: number;
  fullMarks: number;
  // Only present on a "result sheet" response (GET /results/:id/sheet, or
  // the guardian results endpoint) — not on the plain list endpoints, since
  // computing these requires ranking against the whole class/exam/year
  // group. See attachRanksAndSubjectGpa in server/src/lib/results.js.
  gpa?: string;
  grade?: string;
  meritPosition?: number | null;
}

// A management-side result record (one exam, one student). Returned by
// /api/results (auth-only) — includes the "published" flag so staff can
// see draft vs live state.
export interface StudentResult {
  id: number;
  studentId: number;
  examName: string;
  year: string;
  class: string;
  roll: string;
  studentName: string;
  subjects: ResultSubjectMark[];
  totalMarks: number;
  obtainedMarks: number;
  gpa: string;
  grade: string;
  published: number;
  // Overall মেধাস্থান (merit position) within the same class/exam/year
  // group — only present on a "result sheet" response, see
  // ResultSubjectMark.meritPosition above.
  meritPosition?: number | null;
}

export interface ResultStudentOption {
  id: number;
  name: string;
  roll: string;
  class: string;
}

// Roster row for প্রবেশপত্র (admit card) generation — GET
// /results/admit-card-students?class=... — same narrow "results"-scoped
// shape as ResultStudentOption above, plus the two fields the admit card
// prints that the marks-entry screen doesn't need (admissionNumber/
// fatherName). See AdmitCards.tsx.
export interface AdmitCardStudent {
  id: number;
  name: string;
  roll: string;
  class: string;
  admissionNumber: string | null;
  fatherName: string | null;
}

// Roster row for পরীক্ষার খাতার প্রথম পেইজ (exam-cover-sheet) generation —
// GET /results/exam-cover-students?class=... — same narrow "results"-scoped
// shape as AdmitCardStudent above, plus `section` (শাখা), which the cover
// sheet prints and admit cards don't. See ExamCoverSheets.tsx.
export interface ExamCoverStudent {
  id: number;
  name: string;
  roll: string;
  class: string;
  section: string | null;
  admissionNumber: string | null;
}

// Response of POST /results/subject-batch (bulk per-subject marks entry for
// a whole class) — docs/CURRENT_TASK.md Part 3. `updated` mirrors the
// per-student rows that were upserted; `skipped` lists studentIds that had
// no matching student record and were left out (batch still succeeds for
// the rest).
export interface ResultSubjectBatchResponse {
  updated: StudentResult[];
  skipped: number[];
  conflicts?: Mismatch[];
}

// What the public Result Lookup page receives — same shape minus
// studentId/id/published, since those are internal-only.
export interface PublicResult {
  name: string;
  roll: string;
  class: string;
  examName: string;
  year: string;
  subjects: ResultSubjectMark[];
  totalMarks: number;
  obtainedMarks: number;
  gpa: string;
  grade: string;
}

// ---------------------------------------------------------------------------
// Guardian Portal (Step 5) — separate session from AuthUser (staff), see
// context/GuardianAuthContext.tsx and /api/guardian-auth on the server.
// ---------------------------------------------------------------------------
export interface GuardianUser {
  id: number;
  name: string;
  mobile: string | null;
  email: string | null;
  role: "Guardian";
}

export interface GuardianChild {
  id: number;
  name: string;
  roll: string;
  class: string;
  section?: string;
  dept: string;
  studentPhoto?: string;
  fee: number;
  due: number;
}

export interface GuardianDashboardChild extends GuardianChild {
  todayAttendance: string | null;
}

export interface GuardianDashboardData {
  children: GuardianDashboardChild[];
  unreadCount: number;
}

export interface GuardianAttendanceRecord {
  date: string;
  status: string;
}

export interface GuardianAttendanceResponse {
  month: string;
  records: GuardianAttendanceRecord[];
  summary: { month: string; total: number; present: number; absent: number; late: number };
}

// One notice/assignment/message posted by a Teacher to a whole class — see
// server/src/lib/classPosts.js. `read` only appears on the guardian feed
// (GET /guardian-auth/feed), not the staff-side listing.
export interface ClassPostAttachment {
  url: string;
  name: string;
  mime: string;
  size: number;
}

export interface ClassPost {
  id: number;
  type: "notice" | "assignment" | "message";
  class: string;
  teacherId: number | null;
  title: string;
  body: string;
  attachments: ClassPostAttachment[];
  createdAt: string;
  read?: boolean;
  // Multi-target audience (ad-hoc, docs/CURRENT_TASK.md) — Admin/Super Admin
  // only; a plain Teacher post just has targetClasses: [class] and every
  // other field at its default. See server/src/lib/classPosts.js.
  targetClasses: string[];
  allClasses: boolean;
  publicSite: boolean;
  guardianStudentIds: number[];
}

// Guardian Reminder Messenger (ad-hoc, docs/CURRENT_TASK.md) —
// server/src/routes/guardianReminders.js (admin side) +
// server/src/routes/guardianAuth.js (guardian read side). targetType/
// scheduleTime/intervalDays/selectedStudentIds cover the conditional
// (feeDue/lateArrival/attendanceMissing/selectedStudents) reminders —
// see docs/CONDITIONAL_REMINDERS_PLAN.md.
export interface GuardianReminder {
  id: number;
  title: string;
  body: string;
  targetType: "all" | "class" | "student" | "feeDue" | "lateArrival" | "attendanceMissing" | "selectedStudents";
  targetClass: string | null;
  targetStudentId: number | null;
  scheduleType: "once" | "daily" | "specificDate";
  scheduleDate: string | null;
  /** 'HH:MM', 24hr — only consulted for feeDue/lateArrival/attendanceMissing. */
  scheduleTime: string | null;
  /** Only consulted when scheduleType='daily'; defaults to 1 ("every day"). */
  intervalDays: number;
  /** targetType='selectedStudents' only — array of students.id. */
  selectedStudentIds: number[] | null;
  active: boolean;
  createdAt: string;
  lastSentAt: string | null;
}

export interface GuardianMessage {
  id: number;
  reminderId: number | null;
  title: string;
  body: string;
  createdAt: string;
  read: boolean;
}

// "SMS সেবা" settings page — server/src/routes/sms.js (BUSINESS_READINESS_
// ROADMAP.md Phase 8D). `type` distinguishes a wallet credit ("topup", from
// an approved manual top-up request) from a wallet debit ("deduct", from
// smsSender.js actually sending an SMS). `status` matters only for "topup"
// rows — a "deduct" row is always "confirmed" the moment it's written.
export interface SmsTransaction {
  id: number;
  type: "topup" | "deduct";
  amountTaka: number;
  smsCount: number | null;
  reference: string;
  status: "pending" | "confirmed" | "rejected";
  createdAt: string;
}

export interface SmsNotificationPrefs {
  feeDueReminder: boolean;
  resultPublished: boolean;
  paymentReceived: boolean;
  attendancePunch: boolean;
}

export interface SmsWallet {
  balanceTaka: number;
  updatedAt: string | null;
  transactions: SmsTransaction[];
  notificationPrefs: SmsNotificationPrefs;
  /** Empty string if the platform operator hasn't set SMS_TOPUP_BKASH_NUMBER yet. */
  topupBkashNumber: string;
}

// Own-phone/SIM bulk SMS gateway — manual contact list
// (docs/OWN_SIM_BULK_SMS_GATEWAY_PLAN.md, Phase 5) — server/src/routes/
// smsContacts.js. Deliberately unrelated to students/guardians (design
// decision #2 in the plan doc) — a standalone, manually-maintained list.
export interface SmsContact {
  id: number;
  name: string;
  phone: string;
  groupName: string | null;
  createdAt: string;
}

// bKash self-connect settings — server/src/routes/paymentGateway.js
// (BUSINESS_READINESS_ROADMAP.md Phase 8E). Credentials themselves never
// come back from the server after being saved — only connection status.
export interface PaymentGatewayStatus {
  connected: boolean;
  provider: "bkash";
  lastCheckedAt: string | null;
  lastError: string | null;
  /** false if the server has no GATEWAY_CREDENTIAL_KEY set — connect attempts will fail with a clear message. */
  configured: boolean;
}

// Own-phone/SIM bulk SMS gateway (docs/OWN_SIM_BULK_SMS_GATEWAY_PLAN.md,
// Phase 4) — server/src/routes/ownSmsGateway.js. Same shape as
// PaymentGatewayStatus above (SMSGate credentials never come back after
// being saved, only connection status) but a separate, unrelated system —
// no money involved, just an institution's own phone acting as an SMS relay.
export interface OwnSmsGatewayStatus {
  connected: boolean;
  provider: "smsgate";
  lastCheckedAt: string | null;
  lastError: string | null;
  /** false if the server has no GATEWAY_CREDENTIAL_KEY set — connect attempts will fail with a clear message. */
  configured: boolean;
}

// Own-phone/SIM bulk SMS — broadcast-send response
// (docs/OWN_SIM_BULK_SMS_GATEWAY_PLAN.md, Phase 6) — server/src/routes/
// sms.js's POST /broadcast (Phase 3 backend, already returns this shape).
export interface SmsBroadcastResult {
  total: number;
  sent: number;
  failed: number;
}

// ad-hoc, docs/CURRENT_TASK.md — class/student picker for the own-phone
// broadcast compose tab (routes/sms.js's GET /students-for-broadcast).
export interface SmsBroadcastStudent {
  id: number;
  name: string;
  roll: string;
  phone: string;
}

// bKash create→execute checkout (Phase 8F) — shared shape for both the
// guardian fee-payment flow (routes/guardianAuth.js) and the admin SMS
// wallet gateway top-up (routes/sms.js's /topup-via-gateway/*).
export interface BkashCheckoutStart {
  bkashURL: string;
  paymentID: string;
}

// Institution self-service platform-subscription billing (ad-hoc,
// docs/CURRENT_TASK.md) — reverse money direction from PaymentGatewayStatus
// above (institution -> platform, via routes/institutionBilling.js), not
// guardian -> institution. Only meaningful in multi-tenant deployments.
export interface InstitutionBillingStatus {
  plan: string | null;
  billingModel: string | null;
  priceAmount: number | null;
  status: string | null;
  subscriptionEndsAt: string | null;
  trialEndsAt: string | null;
  /** true only if the PLATFORM operator's own bKash account is connected — not this institution's own gateway. */
  platformGatewayConnected: boolean;
}

// Attendance device kiosk (docs/ATTENDANCE_DEVICE_PLAN.md, Phase 4) — same
// shape server/src/routes/deviceAttendance.js's GET /device/latest-punch/:id
// sends (toStudentPayload()/the inline SELECT there), just typed client-side.
export interface KioskPunchStudent {
  name: string;
  class: string;
  section?: string;
  roll: string;
  photo?: string;
  // docs/SHIFT_SCHEDULE_PLAN.md, Phase 7 (kiosk, optional/nice-to-have) —
  // today's already-computed attendance status ('উপস্থিত'/'দেরিতে'), if a
  // shift is assigned; undefined when no shift resolved (same "skip,
  // don't guess" fallback as computeEntryStatus/lateMinutesFor elsewhere).
  status?: string;
}

// docs/STAFF_ATTENDANCE_PLAN.md, Phase 7 — staff counterpart to
// KioskPunchStudent above.
export interface KioskPunchStaff {
  name: string;
  designation: string;
  class: string;
  // docs/SHIFT_SCHEDULE_PLAN.md, Phase 7 (kiosk) — same as
  // KioskPunchStudent.status above.
  status?: string;
}

export interface KioskPunch {
  punchAt: string;
  // false for an unmatched fingerprint/card scan (added 2026-08-12, see
  // deviceAttendance.js's POST /punch) — student/staff are both null in
  // that case, not omitted, so callers can't forget to check this before
  // reading them.
  matched: boolean;
  // "student" | "staff" | null (null only when matched is false).
  type: "student" | "staff" | null;
  student: KioskPunchStudent | null;
  staff: KioskPunchStaff | null;
}

export interface KioskLatestPunchResponse {
  punch: KioskPunch | null;
}

// Attendance device management (docs/ATTENDANCE_DEVICE_SELFSERVICE_PLAN.md,
// Phase 1) — admin-facing CRUD for attendance_devices, distinct from the
// device's own public-facing punch/latest-punch API above. Matches
// server/src/routes/attendanceDevices.js's response shapes.
// docs/ATTENDANCE_DEVICE_CENTRALIZED_INGESTION_PLAN.md, Phase 1 — which
// kind of device this is; drives what connection instructions get shown
// (Phase 3) and, for push_adms, means no local hardware-bridge program is
// needed at all.
export type AttendanceDeviceProtocol = "push_adms" | "key_reader" | "pull_sdk";

export interface AttendanceDevice {
  kioskHideMeta?: boolean;
  kioskFrom?: string;
  kioskTo?: string;
  id: number;
  deviceId: string;
  name: string | null;
  location: string | null;
  active: boolean;
  protocol: AttendanceDeviceProtocol;
  /** Only being tried: punches make no attendance and no SMS. */
  testMode?: boolean;
  createdAt: string;
  // docs/GATE_ACCESS_PLAN.md, ভাগ ৫ — only on GET /attendance-devices.
  lastSeenAt?: string | null;
  connection?: DeviceConnection;
  pendingCommands?: number;
  failedCommands?: number;
  lastError?: string | null;
}

export type DeviceConnection = "never" | "online" | "stale";

// Trying a machine (docs/MACHINE_SHOP_TEST.md)
export interface NearbyMachines {
  machines: { serial: string; why: "UNKNOWN" | "OFF" | "KEY"; at: string }[];
  serverHost: string | null;
}

/** Machines tried before buying: server/src/lib/machineTests.js. */
export type MachineTestGrade = "BEST" | "HTTP" | "DIRECT" | "CHECK" | "NONE";
type MachineAnswer = "yes" | "no" | "unknown";

export interface MachineTest {
  id: number;
  serial: string;
  model: string;
  shop: string;
  price: number | null;
  note: string;
  createdAt: string;
  grade: MachineTestGrade;
  facts: {
    connected?: boolean;
    live?: boolean;
    clockOk?: boolean;
    internet?: MachineAnswer;
    ip?: MachineAnswer;
    url?: MachineAnswer;
    finger?: MachineAnswer;
    door?: MachineAnswer;
    mostPeople?: number;
    mostFingers?: number;
    mostPunches?: number;
  };
}

export interface MachineRecent {
  lastSeenAt: string | null;
  connection: DeviceConnection;
  punches: { id: number; punchAt: string; receivedAt: string | null; identifier: string | null; name: string | null }[];
}

export interface DeviceCommandRow {
  id: number;
  type: string;
  status: "pending" | "sent" | "done" | "failed" | "superseded";
  attempts: number;
  createdAt: string;
  sentAt: string | null;
  doneAt: string | null;
  error: string | null;
}

// Only ever returned once — at creation, POST / — never by GET /, same
// "shown once" contract as the server route.
export interface AttendanceDeviceCreateResponse extends AttendanceDevice {
  secretKey: string;
  serverHost?: string | null;
}

// POST /:id/regenerate-secret returns a smaller shape than create (no
// name/location/active/createdAt) — matches attendanceDevices.js exactly.
export interface AttendanceDeviceSecretResponse {
  id: number;
  deviceId: string;
  secretKey: string;
  serverHost?: string | null;
}

// GET /:id/latest-scan (docs/ATTENDANCE_DEVICE_SELFSERVICE_PLAN.md, Phase
// 2C) — staff-only, raw-identifier variant of KioskLatestPunchResponse
// above. Both fields null when the device has no punch history yet.
export interface AttendanceDeviceLatestScanResponse {
  punchAt: string | null;
  identifier: string | null;
}

// ── CCTV Integration (docs/CCTV_INTEGRATION_PLAN.md, Phase 6) ────────────────
//
// CameraBridge — the local machine (mini-PC / Raspberry Pi) running
// Frigate + MediaMTX. One bridge per institution. secretKey excluded from
// GET list; only returned at creation or explicit regen — same "shown once"
// contract as AttendanceDeviceCreateResponse above.
export interface CameraBridge {
  id: number;
  deviceId: string;
  name: string;
  location: string;
  tunnelUrl: string;
  active: boolean;
  createdAt: string;
}

// POST /bridges and POST /bridges/:id/regen-key both return secretKey once.
export interface CameraBridgeCreateResponse extends CameraBridge {
  secretKey: string;
}

export interface CameraBridgeRegenResponse {
  id: number;
  deviceId: string;
  secretKey: string;
}


// CameraEvent — one row from camera_events (Phase 8 timeline).
// cameraName/cameraLocation come from the LEFT JOIN in the events route.
export interface CameraEvent {
  id: number;
  cameraId: number;
  cameraName: string | null;
  cameraLocation: string | null;
  type: "motion" | "human" | "vehicle";
  detectedAt: string;
  clipPath: string | null;
  acknowledged: boolean;
  createdAt: string;
}

// Camera — "bridge": an RTSP source on the institution's own computer;
// "imou": straight from the Imou cloud (docs/CAMERA_GUIDE.md).
export type CameraSource = "bridge" | "imou";
export type CameraQuality = "hd" | "sd";
export type CameraDirection = "left" | "right" | "up" | "down";

export interface Camera {
  id: number;
  name: string;
  location: string;
  source: CameraSource;
  bridgeDeviceId: string | null;
  streamPath: string;
  imouDeviceId: string;
  imouChannelId: string;
  active: boolean;
  createdAt: string;
}

/** A siren alarm of an Imou camera. days: "0,1,5" (0 = Sunday), "" = once. */
export interface CameraAlarm {
  id: number;
  cameraId: number;
  name: string;
  atTime: string;
  days: string;
  seconds: number;
  /** "" = the siren, a ready sound (lib/alarmSounds.ts), or "s12" = AlarmSound 12 */
  sound: string;
  /** voice: the camera's loudspeaker, but the Windows program speaks through it */
  playOn: "camera" | "cloud" | "computer" | "both" | "voice";
  /** cloud only: the siren for so many seconds before the sound (0 = not), and both so many times. */
  sirenFirst: number;
  rounds: number;
  /** What the Windows program collects afterwards (docs/CLASS_ATTENTION.md), for how long, on which camera. */
  collect: "" | "late" | "study" | "both";
  collectMinutes: number;
  collectCameraId: number | null;
  skipHolidays: boolean;
  pauseFrom: string;
  pauseTo: string;
  active: boolean;
  lastRunKey: string;
  lastError: string;
  /** It rang, but not with the sound that was asked for. */
  lastNote: string;
}

export interface AlarmSound {
  id: number;
  name: string;
  seconds: number;
}

export type CameraAlarmInput = Omit<CameraAlarm, "id" | "days" | "lastRunKey" | "lastError" | "lastNote"> & { days: number[] };

export interface ImouAccount {
  connected: boolean;
  appId: string;
}

/** This month's use of Imou's free video and requests, counted by our server. */
export interface ImouUsage {
  usedBytes: number;
  freeBytes: number;
  usedRequests: number;
  freeRequests: number;
  resetsOn: string;
}

export interface ImouDevice {
  deviceId: string;
  channelId: string;
  name: string;
  model: string;
  online: boolean;
}

// docs/GATE_ACCESS_PLAN.md, ভাগ ১ — gate rule book (routes/gate.js).
// Day keys "0".."6" follow JavaScript's getDay(): 0 = Sunday … 6 = Saturday.
export type GateMode = "always" | "scheduled" | "blocked";

export interface GateWindow {
  from: string; // 'HH:MM', Bangladesh time
  to: string; // 'HH:MM'; earlier than `from` means the window crosses midnight
}

export interface GateSchedule {
  days: Record<string, GateWindow[]>;
  holidays: string[]; // 'YYYY-MM-DD'
}

export interface GateState {
  open: boolean;
  since: string | null;
  byUserId: number | null;
  autoCloseAt: string | null;
}

export interface GateRules {
  schedule: GateSchedule;
  staffDefault: "always" | "scheduled";
  state: GateState;
}

// ভাগ ২ — GET /api/gate/status (routes/gate.js)
export interface GateStatus {
  state: GateState;
  /** Open RIGHT NOW (a stale flag from an earlier day or past autoCloseAt counts as closed). */
  isOpen: boolean;
  todayHoliday: boolean;
  todayWindows: GateWindow[];
  nowBd: string; // 'HH:MM', Bangladesh time
  /** ভাগ ৪ — machine command queue (device_commands). */
  machine: {
    pending: number;
    failed: number;
    lastFailed: { type: string; error: string | null; doneAt: string | null } | null;
    devices: number;
    lastSeenAt: string | null;
    connection: DeviceConnection | "none";
  };
  alwaysAllowed: {
    staff: { id: number; name: string; designation: string }[];
    students: { id: number; name: string; class: string | null; roll: string | null }[];
  };
}

// ভাগ ৩ — leave passes (routes/gatePasses.js)
export interface GateLeavePass {
  id: number;
  studentId: number;
  grantedByUserId: number | null;
  grantedByName: string;
  reason: string;
  validFrom: string; // ISO UTC
  validUntil: string; // ISO UTC
  status: "active" | "expired" | "used" | "cancelled";
  usedAt: string | null;
  createdAt: string;
  studentName?: string;
  studentRoll?: string;
  studentClass?: string;
  /** Only on the create response. */
  smsSent?: boolean;
}

export interface GateAccessRow {
  id: number;
  personType: "student" | "staff";
  personId: number;
  mode: GateMode;
  updatedAt: string;
  name: string | null;
  class: string | null;
  roll: string | null;
  designation: string | null;
}

// docs/COMPANY_BACKUP_PLAN.md, ধাপ ৪-খ — রিসাইকেল বিন (server: routes/recycleBin.js).
export type RecycleBinEntityType =
  | "student"
  | "user"
  | "expense"
  | "result"
  | "income"
  | "payment"
  | "sms_contact"
  | "class_post"
  | "guardian_reminder";

export interface RecycleBinItem {
  id: number;
  entityType: RecycleBinEntityType;
  entityId: number;
  label: string;
  amount: number;
  /** child rows saved with it, e.g. { attendance: 12 } */
  summary: Record<string, number>;
  deletedBy: number | null;
  deletedByName: string;
  deletedByRole: string;
  deletedAt: string;
  purgeAfter: string;
  daysLeft: number;
}

export interface RecycleBinList {
  retentionDays: number;
  items: RecycleBinItem[];
}

export interface RecycleBinRestoreResult {
  ok: boolean;
  entityType: RecycleBinEntityType;
  entityId: number;
  label: string;
  /** child tables whose rows could not all be put back: { table: count } */
  skipped: Record<string, number>;
}

// প্রতিষ্ঠান → প্ল্যাটফর্ম সুপার অ্যাডমিন বার্তা (server: routes/support.js).
export type SupportCategory = "data" | "billing" | "technical" | "other";
export type SupportStatus = "open" | "answered" | "closed";

export interface SupportThread {
  id: number;
  subject: string;
  category: SupportCategory;
  status: SupportStatus;
  createdByName: string;
  createdByRole: string;
  createdAt: string;
  lastMessageAt: string;
  /** platform replies this institution has not opened yet */
  institutionUnread: number;
  /** only in the list: a short preview of the latest message */
  lastBody?: string;
}

export interface SupportMessage {
  id: number;
  sender: "institution" | "platform";
  senderName: string;
  body: string;
  createdAt: string;
}

export interface SupportThreadDetail {
  thread: SupportThread;
  messages: SupportMessage[];
}

// শিক্ষাবর্ষের ক্লাস প্রমোশন (server: routes/promotion.js, lib/promotion.js).
export interface PromotionClassRow {
  en: string;
  bn: string;
  bnPath: string;
  count: number;
  suggestedNext: string | null;
}

export interface PromotionTarget {
  en: string;
  bn: string;
  bnPath: string;
}

export interface PromotionRunSummary {
  at: string;
  by: { id: number | null; name: string };
  academicYear: string;
  counts: { promoted: number; graduated: number; stayed: number };
}

export interface PromotionPreview {
  academicYear: string;
  classes: PromotionClassRow[];
  targets: PromotionTarget[];
  unknownClasses: { class: string; count: number }[];
  lastRun: PromotionRunSummary | null;
}

export interface PromotionClassStudent {
  id: number;
  name: string;
  roll: string;
}
