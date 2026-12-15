import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { Icons } from "../lib/icons";
import type { BackupHealthLevel, BackupStatus } from "../types";

// "ব্যাকআপ অবস্থা" card — answers "is my backup actually working?" at a
// glance (green / yellow / red) using GET /api/backup/status. Super Admin
// only (the endpoint enforces it too). `refreshKey` lets the parent reload it
// after a manual backup / download without remounting.

const LEVEL_LABEL: Record<BackupHealthLevel, string> = {
  green: "সব ঠিক আছে",
  yellow: "নজর দেওয়া দরকার",
  red: "সমস্যা আছে",
};

function formatSize(bytes: number): string {
  if (!bytes) return "-";
  const units = ["B", "KB", "MB", "GB"];
  let size = bytes;
  let i = 0;
  while (size >= 1024 && i < units.length - 1) {
    size /= 1024;
    i += 1;
  }
  return `${size.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function formatDate(iso: string): string {
  if (!iso) return "-";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "-" : d.toLocaleString();
}

function driveText(status: BackupStatus): { text: string; ok: boolean } {
  if (!status.drive) return { text: "জানা যায়নি", ok: false };
  if (!status.drive.configured) return { text: "সেটআপ করা নেই", ok: false };
  if (!status.drive.connected) return { text: "সংযুক্ত নেই", ok: false };
  if (status.lastDriveStatus === "failed" || status.drive.lastUploadError) {
    return { text: "সংযুক্ত — শেষ আপলোড ব্যর্থ", ok: false };
  }
  if (status.lastDriveStatus === "skipped") return { text: "সংযুক্ত — নতুন পরিবর্তন নেই, আপলোড লাগেনি", ok: true };
  return { text: `সংযুক্ত${status.drive.accountEmail ? ` (${status.drive.accountEmail})` : ""}`, ok: true };
}

function drive2Text(status: BackupStatus): { text: string; ok: boolean } | null {
  // Only shown once the first account is connected — otherwise the "Google Drive" row already says it.
  if (!status.drive?.connected || !status.drive2) return null;
  if (!status.drive2.connected) return { text: "সংযুক্ত নেই — একটাই অফ-সাইট কপি", ok: false };
  if (status.lastDrive2Status === "failed" || status.drive2.lastUploadError) {
    return { text: "সংযুক্ত — শেষ আপলোড ব্যর্থ", ok: false };
  }
  if (status.lastDrive2Status === "skipped") return { text: "সংযুক্ত — নতুন পরিবর্তন নেই, আপলোড লাগেনি", ok: true };
  return { text: `সংযুক্ত${status.drive2.accountEmail ? ` (${status.drive2.accountEmail})` : ""}`, ok: true };
}

function mirrorText(status: BackupStatus): { text: string; ok: boolean } {
  const m = status.mirror;
  if (!m.configured) return { text: "দ্বিতীয় ডাটাবেজ সেট করা নেই", ok: true };
  if (m.failedOver) return { text: "প্রাইমারি ডাউন — ব্যাকআপ ডাটাবেজে চলছে", ok: false };
  if (m.consecutiveFailures > 0) return { text: `${m.consecutiveFailures}টি লেখা ব্যর্থ`, ok: false };
  return { text: "ঠিক আছে", ok: true };
}

export function BackupStatusCard({ refreshKey = 0 }: { refreshKey?: number }) {
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .getBackupStatus()
      .then((s) => {
        if (cancelled) return;
        setStatus(s);
        setFailed(false);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  if (failed && !status) {
    return <p className="hint-text hint-text--error">ব্যাকআপ অবস্থা লোড করা যায়নি।</p>;
  }
  if (!status) return null;

  const drive = driveText(status);
  const drive2 = drive2Text(status);
  const mirror = mirrorText(status);
  const LevelIcon = status.level === "green" ? Icons.checkCircle : Icons.alertTriangle;

  return (
    <section className={`backup-status backup-status--${status.level}`} aria-label="ব্যাকআপ অবস্থা">
      <div className="backup-status__head">
        <LevelIcon size={18} aria-hidden="true" />
        <strong className="backup-status__title">ব্যাকআপ অবস্থা</strong>
        <span className={`backup-status__pill backup-status__pill--${status.level}`}>{LEVEL_LABEL[status.level]}</span>
      </div>

      {status.reasons.length > 0 && (
        <ul className="backup-status__reasons">
          {status.reasons.map((r) => (
            <li key={r.code} className={`backup-status__reason backup-status__reason--${r.level}`}>
              {r.message}
            </li>
          ))}
        </ul>
      )}

      <dl className="backup-status__grid">
        <div className="backup-status__item">
          <dt>শেষ সফল ব্যাকআপ</dt>
          <dd>{formatDate(status.lastBackupAt)}</dd>
        </div>
        <div className="backup-status__item">
          <dt>আকার</dt>
          <dd>{formatSize(status.lastBackupSizeBytes)}</dd>
        </div>
        <div className="backup-status__item">
          <dt>টেবিল / সারি</dt>
          <dd>
            {status.lastBackupTableCount ? `${status.lastBackupTableCount} টি / ${status.lastBackupRowCount.toLocaleString()} টি` : "-"}
          </dd>
        </div>
        <div className="backup-status__item">
          <dt>Google Drive</dt>
          <dd className={drive.ok ? "backup-status__ok" : "backup-status__bad"}>{drive.text}</dd>
        </div>
        {drive2 && (
          <div className="backup-status__item">
            <dt>দ্বিতীয় Google অ্যাকাউন্ট</dt>
            <dd className={drive2.ok ? "backup-status__ok" : "backup-status__bad"}>{drive2.text}</dd>
          </div>
        )}
        {status.keepDriveCopies ? (
          <div className="backup-status__item">
            <dt>Drive-এ রাখা কপি</dt>
            <dd>
              {status.keepDriveCopies}টি সাম্প্রতিক
              {status.keepMonthlyDriveCopies ? ` + ${status.keepMonthlyDriveCopies}টি মাসিক` : ""}
            </dd>
          </div>
        ) : null}
        <div className="backup-status__item">
          <dt>ডাটাবেজ মিরর</dt>
          <dd className={mirror.ok ? "backup-status__ok" : "backup-status__bad"}>{mirror.text}</dd>
        </div>
        <div className="backup-status__item">
          <dt>শেষ ডাউনলোড</dt>
          <dd>
            {status.lastDownload
              ? `${status.lastDownload.by || "অজানা"}, ${formatDate(status.lastDownload.at)}${status.lastDownload.device ? ` (${status.lastDownload.device})` : ""}`
              : "-"}
          </dd>
        </div>
      </dl>

      <p className="backup-status__note">
        ডাউনলোড লগে শুধু &quot;কে কখন ডাউনলোড শুরু করেছে&quot; জানা যায়; ফাইলটি ফোনে সেভ হয়েছে কি না সার্ভার দেখতে পারে না।{" "}
        {status.staleAfterHours} ঘণ্টার বেশি ব্যাকআপ না হলে আপনার ফোনে পুশ নোটিফিকেশন যাবে।
      </p>
    </section>
  );
}
