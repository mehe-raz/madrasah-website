import { describe, it, expect } from "vitest";
import backupStatus from "../backupStatus.js";

const { evaluateBackupHealth, describeDevice, SERVER_MANAGED_CONFIG_KEYS } = backupStatus;

const HOUR = 60 * 60 * 1000;
const now = Date.parse("2026-12-12T00:00:00.000Z");
const ago = (hours) => new Date(now - hours * HOUR).toISOString();

const goodDrive = { configured: true, connected: true, lastUploadError: "" };
const goodMirror = { configured: true, failedOver: false, consecutiveFailures: 0, alertAfter: 3 };

describe("evaluateBackupHealth", () => {
  it("is green when backup is recent, enabled, Drive connected and mirror healthy", () => {
    const r = evaluateBackupHealth({
      config: { enabled: true, intervalHours: 24, lastRunAt: ago(5), lastDriveStatus: "uploaded" },
      drive: goodDrive,
      mirror: goodMirror,
      now,
    });
    expect(r.level).toBe("green");
    expect(r.reasons).toEqual([]);
  });

  it("is red when no backup has ever completed", () => {
    const r = evaluateBackupHealth({ config: { enabled: true }, drive: goodDrive, mirror: goodMirror, now });
    expect(r.level).toBe("red");
    expect(r.reasons[0].code).toBe("never_ran");
  });

  it("is red after more than 2 days without a backup", () => {
    const r = evaluateBackupHealth({
      config: { enabled: true, intervalHours: 24, lastRunAt: ago(49) },
      drive: goodDrive,
      mirror: goodMirror,
      now,
    });
    expect(r.level).toBe("red");
    expect(r.reasons[0].code).toBe("stale");
  });

  it("is yellow when slightly overdue", () => {
    const r = evaluateBackupHealth({
      config: { enabled: true, intervalHours: 24, lastRunAt: ago(40) },
      drive: goodDrive,
      mirror: goodMirror,
      now,
    });
    expect(r.level).toBe("yellow");
    expect(r.reasons[0].code).toBe("overdue");
  });

  it("is yellow when auto backup is off or Drive is disconnected", () => {
    const off = evaluateBackupHealth({
      config: { enabled: false, lastRunAt: ago(2) },
      drive: goodDrive,
      mirror: goodMirror,
      now,
    });
    expect(off.level).toBe("yellow");
    const disconnected = evaluateBackupHealth({
      config: { enabled: true, lastRunAt: ago(2) },
      drive: { configured: true, connected: false },
      mirror: goodMirror,
      now,
    });
    expect(disconnected.level).toBe("yellow");
  });

  it("is red when the last Drive upload failed or the mirror is failing", () => {
    const drive = evaluateBackupHealth({
      config: { enabled: true, lastRunAt: ago(2), lastDriveStatus: "failed" },
      drive: goodDrive,
      mirror: goodMirror,
      now,
    });
    expect(drive.level).toBe("red");
    const mirror = evaluateBackupHealth({
      config: { enabled: true, lastRunAt: ago(2) },
      drive: goodDrive,
      mirror: { ...goodMirror, consecutiveFailures: 3 },
      now,
    });
    expect(mirror.level).toBe("red");
  });

  it("ignores the mirror entirely when no backup database is configured", () => {
    const r = evaluateBackupHealth({
      config: { enabled: true, lastRunAt: ago(2) },
      drive: goodDrive,
      mirror: { configured: false, failedOver: false, consecutiveFailures: 9, alertAfter: 3 },
      now,
    });
    expect(r.level).toBe("green");
  });
});

describe("describeDevice", () => {
  it("labels common phones and desktops coarsely", () => {
    expect(describeDevice("Mozilla/5.0 (Linux; Android 14; SM-S918B) Chrome/126.0 Mobile Safari/537.36")).toBe("Android · Chrome");
    expect(describeDevice("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0 Edg/126.0")).toBe("Windows · Edge");
    expect(describeDevice("")).toBe("অজানা ডিভাইস");
  });
});

describe("SERVER_MANAGED_CONFIG_KEYS", () => {
  it("covers the fields the status card and stale alert rely on", () => {
    for (const key of ["lastRunAt", "lastBackupSizeBytes", "lastDriveStatus", "monitoringSince", "lastStaleAlertAt"]) {
      expect(SERVER_MANAGED_CONFIG_KEYS).toContain(key);
    }
  });
});

describe("second Google account", () => {
  const base = { enabled: true, intervalHours: 24, lastRunAt: ago(5), lastDriveStatus: "uploaded" };

  it("stays green when both accounts are connected and healthy", () => {
    const r = evaluateBackupHealth({
      config: { ...base, lastDrive2Status: "uploaded" },
      drive: goodDrive,
      drive2: { configured: true, connected: true, lastUploadError: "" },
      mirror: goodMirror,
      now,
    });
    expect(r.level).toBe("green");
  });

  it("is yellow when only the first account is connected", () => {
    const r = evaluateBackupHealth({
      config: base,
      drive: goodDrive,
      drive2: { configured: true, connected: false, lastUploadError: "" },
      mirror: goodMirror,
      now,
    });
    expect(r.level).toBe("yellow");
    expect(r.reasons.map((x) => x.code)).toContain("drive2_disconnected");
  });

  it("is red when the second account's last upload failed", () => {
    const r = evaluateBackupHealth({
      config: { ...base, lastDrive2Status: "failed" },
      drive: goodDrive,
      drive2: { configured: true, connected: true, lastUploadError: "" },
      mirror: goodMirror,
      now,
    });
    expect(r.level).toBe("red");
    expect(r.reasons[0].code).toBe("drive2_upload_failed");
  });

  it("does not nag about the second account while the first is not connected", () => {
    const r = evaluateBackupHealth({
      config: base,
      drive: { configured: true, connected: false, lastUploadError: "" },
      drive2: { configured: true, connected: false, lastUploadError: "" },
      mirror: goodMirror,
      now,
    });
    expect(r.reasons.map((x) => x.code)).not.toContain("drive2_disconnected");
  });

  it("keeps the second account's status fields server-managed", () => {
    for (const key of ["lastBackupHash2", "lastDrive2Status", "lastDrive2Error"]) {
      expect(SERVER_MANAGED_CONFIG_KEYS).toContain(key);
    }
  });
});
