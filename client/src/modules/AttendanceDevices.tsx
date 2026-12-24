// docs/ATTENDANCE_DEVICE_SELFSERVICE_PLAN.md, Phase 1B — admin-facing
// device management UI. Wires the four endpoints already exposed by
// server/src/routes/attendanceDevices.js (Phase 2 of
// docs/ATTENDANCE_DEVICE_PLAN.md) via api.attendanceDevices (Phase 1A).
// No new backend code — this file is purely the missing frontend.
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Badge } from "../components/Badge";
import { SkeletonCardList } from "../components/Skeleton";
import { Button, Card, Field, Input, Select } from "../components/ui";
import { useLanguage } from "../context/AppSettingsContext";
import { KioskOptions } from "../components/KioskOptions";
import { MachineLive } from "../components/MachineLive";
import { MachineTests } from "../components/MachineTests";
import { MachineTry } from "../components/MachineTry";
import { useAuth } from "../context/AuthContext";
import { api } from "../lib/api";
import { forgetMachineSerial, machineSerial } from "../lib/machineApp";
import { canAccess } from "../lib/permissions";
import { C } from "../theme/colors";
import type {
  AttendanceDevice,
  AttendanceDeviceCreateResponse,
  AttendanceDeviceProtocol,
  AttendanceDeviceSecretResponse,
  DeviceCommandRow,
  DeviceConnection,
} from "../types";

// "13 Dec, 02:15 pm" in Bangladesh time, for the last-contact / command times.
function bdDateTime(iso: string) {
  return new Date(iso).toLocaleString("en-GB", {
    timeZone: "Asia/Dhaka",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const CONNECTION_COLOR: Record<DeviceConnection, string> = { never: C.slate, online: C.emerald, stale: C.amber };

// docs/ATTENDANCE_DEVICE_CENTRALIZED_INGESTION_PLAN.md, Phase 1 — order
// matches the plan doc's table in section 2 (most-common first).
const PROTOCOL_OPTIONS: AttendanceDeviceProtocol[] = ["push_adms", "key_reader", "pull_sdk"];

// docs/ATTENDANCE_DEVICE_CENTRALIZED_INGESTION_PLAN.md, Phase 3 — the
// protocol-specific "how do I connect this" block shown inside SecretModal,
// right below the secret key. Server/port/comm-key values here are
// best-effort per the plan doc's section 7 caveat (unverified against real
// ADMS hardware) — the deviceIngest.js route this describes is itself
// explicitly documented as unverified.
function ConnectInstructions({
  protocol,
  serverHost,
  onOpenGuide,
}: {
  protocol: AttendanceDeviceProtocol;
  serverHost?: string | null;
  onOpenGuide: () => void;
}) {
  const { t } = useLanguage();
  const c = t.attendanceDevices;

  if (protocol === "push_adms") {
    return (
      <div className="ds-field ds-field--spaced">
        <span className="ds-label">{c.connectTitle}</span>
        <div className="device-guide__note">{c.connectPushAdmsNote}</div>
        <div className="ds-field ds-field--spaced">
          <span className="ds-label">{c.connectServerLabel}</span>
          <ReadonlyRow value={serverHost || window.location.hostname} />
        </div>
        <div className="ds-field ds-field--spaced">
          <span className="ds-label">{c.connectPortLabel}</span>
          <ReadonlyRow value="443 (HTTPS)" />
        </div>
      </div>
    );
  }

  if (protocol === "key_reader") {
    return (
      <div className="ds-field ds-field--spaced">
        <span className="ds-label">{c.connectTitle}</span>
        <div className="device-guide__note">{c.connectKeyReaderNote}</div>
      </div>
    );
  }

  return (
    <div className="ds-field ds-field--spaced">
      <span className="ds-label">{c.connectTitle}</span>
      <div className="device-guide__note">{c.connectPullSdkNote}</div>
      <Button variant="outline" onClick={onOpenGuide}>
        {c.guideLink}
      </Button>
    </div>
  );
}

// Shown once right after creation or a regenerate-secret call — never
// re-fetchable afterwards (the server never returns an existing secret in
// GET /, same "shown once" contract as an API key). Kept as a small local
// component rather than a shared Modal (this codebase has no generic Modal
// component yet, see ConfirmModal.tsx for the same inline pattern).
function SecretModal({
  deviceId,
  secretKey,
  protocol,
  serverHost,
  onClose,
}: {
  deviceId: string;
  secretKey: string;
  protocol: AttendanceDeviceProtocol;
  serverHost?: string | null;
  onClose: () => void;
}) {
  const { t } = useLanguage();
  const navigate = useNavigate();
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(secretKey);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div role="dialog" aria-modal="true" onClick={onClose} className="modal-backdrop">
      <div onClick={(e) => e.stopPropagation()} className="soft-panel-strong modal-content confirm-modal__panel">
        <h3 className="confirm-modal__title">{t.attendanceDevices.secretModalTitle}</h3>
        <p className="confirm-modal__message">{t.attendanceDevices.secretModalWarning}</p>
        <div className="ds-field">
          <span className="ds-label">{t.attendanceDevices.deviceIdLabel}</span>
          <ReadonlyRow value={deviceId} />
        </div>
        <div className="ds-field ds-field--spaced">
          <span className="ds-label">{t.attendanceDevices.secretKeyLabel}</span>
          <ReadonlyRow value={secretKey} />
        </div>
        <ConnectInstructions protocol={protocol} serverHost={serverHost} onOpenGuide={() => navigate("/attendance-devices/guide")} />
        <div className="confirm-modal__actions">
          <Button variant="outline" onClick={onClose}>
            {t.common.close}
          </Button>
          <Button variant="emerald" solid onClick={copy}>
            {copied ? t.attendanceDevices.copied : t.attendanceDevices.copy}
          </Button>
        </div>
      </div>
    </div>
  );
}

function ReadonlyRow({ value }: { value: string }) {
  return <div className="ds-readonly ds-readonly--mono">{value}</div>;
}

export function AttendanceDevices() {
  const { t } = useLanguage();
  const { user } = useAuth();
  const navigate = useNavigate();
  // ভাগ ৫ — resending failed machine commands can change who the gate lets
  // through, so it is Admin/Super Admin only (server enforces it too).
  const canRetry = !!user && canAccess(user.role, "gate");
  // Adding a machine or changing its key/status is Admin/Super Admin only.
  const canManage = canRetry;

  const [openCmdId, setOpenCmdId] = useState<number | null>(null);
  const [commands, setCommands] = useState<DeviceCommandRow[]>([]);
  const [cmdError, setCmdError] = useState("");
  const [retryMsg, setRetryMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const [devices, setDevices] = useState<AttendanceDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [deviceId, setDeviceId] = useState(machineSerial);
  const [testMode, setTestMode] = useState(true);
  const [liveId, setLiveId] = useState<number | null>(null);
  const [name, setName] = useState("");
  const [location, setLocation] = useState("");
  const [protocol, setProtocol] = useState<AttendanceDeviceProtocol>("push_adms");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");

  const [unlockMsg, setUnlockMsg] = useState<{ id: number; kind: "ok" | "error" | "wait"; text: string } | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [kiosk, setKiosk] = useState<{ id: number; text: string } | null>(null);
  const [secret, setSecret] = useState<{ deviceId: string; secretKey: string; protocol: AttendanceDeviceProtocol; serverHost?: string | null } | null>(null);

  const load = () => {
    setLoading(true);
    setError("");
    api.attendanceDevices
      .list()
      .then(setDevices)
      .catch((err) => setError(err instanceof Error ? err.message : t.attendanceDevices.loadFailed))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load() intentionally sets loading=true immediately so the page shows a loading state right away; the rest of its state updates land after the request resolves
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const create = async () => {
    if (!deviceId.trim()) {
      setCreateError(t.attendanceDevices.deviceIdRequired);
      return;
    }
    setCreating(true);
    setCreateError("");
    try {
      const res: AttendanceDeviceCreateResponse = await api.attendanceDevices.create({
        deviceId: deviceId.trim(),
        name: name.trim() || undefined,
        location: location.trim() || undefined,
        protocol,
        testMode,
      });
      setLiveId(res.id);
      forgetMachineSerial();
      setSecret({ deviceId: res.deviceId, secretKey: res.secretKey, protocol, serverHost: res.serverHost });
      setDeviceId("");
      setName("");
      setLocation("");
      setProtocol("push_adms");
      load();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : t.attendanceDevices.createFailed);
    } finally {
      setCreating(false);
    }
  };

  const toggleActive = async (device: AttendanceDevice) => {
    setBusyId(device.id);
    try {
      await api.attendanceDevices.update(device.id, { active: !device.active });
      load();
    } finally {
      setBusyId(null);
    }
  };

  const toggleTest = async (device: AttendanceDevice) => {
    if (device.testMode && !window.confirm(t.attendanceDevices.testEndConfirm)) return;
    setBusyId(device.id);
    try {
      await api.attendanceDevices.update(device.id, { testMode: !device.testMode });
      load();
    } finally {
      setBusyId(null);
    }
  };

  const toggleCommands = async (device: AttendanceDevice) => {
    if (openCmdId === device.id) {
      setOpenCmdId(null);
      return;
    }
    setOpenCmdId(device.id);
    setCommands([]);
    setCmdError("");
    try {
      setCommands(await api.attendanceDevices.listCommands(device.id));
    } catch {
      setCmdError(t.attendanceDevices.commandsLoadFailed);
    }
  };

  const retryFailed = async (device: AttendanceDevice) => {
    if (!window.confirm(t.attendanceDevices.retryConfirm)) return;
    setBusyId(device.id);
    setRetryMsg(null);
    try {
      const res = await api.attendanceDevices.retryFailedCommands(device.id);
      setRetryMsg({ kind: "ok", text: t.attendanceDevices.retryDone.replace("{count}", String(res.retried)) });
      load();
      if (openCmdId === device.id) setCommands(await api.attendanceDevices.listCommands(device.id));
    } catch (err) {
      setRetryMsg({ kind: "error", text: err instanceof Error && err.message ? err.message : t.attendanceDevices.retryError });
    } finally {
      setBusyId(null);
    }
  };

  // Queue the unlock, then follow it until the machine answers, so the message
  // says what really happened and not just that the button was pressed.
  const unlockDoor = async (device: AttendanceDevice) => {
    const c = t.attendanceDevices;
    if (!window.confirm(c.unlockConfirm.replace("{name}", device.name || device.deviceId))) return;
    setBusyId(device.id);
    setUnlockMsg({ id: device.id, kind: "wait", text: c.unlockWaiting });
    try {
      const { commandId } = await api.attendanceDevices.unlock(device.id);
      for (let i = 0; i < 20; i++) {
        await new Promise((resolve) => setTimeout(resolve, 3000));
        const row = (await api.attendanceDevices.listCommands(device.id)).find((r) => r.id === commandId);
        if (row?.status === "done") return setUnlockMsg({ id: device.id, kind: "ok", text: c.unlockDone });
        if (row?.status === "failed") {
          return setUnlockMsg({ id: device.id, kind: "error", text: `${c.unlockFailed} ${row.error ?? ""}` });
        }
      }
      setUnlockMsg({ id: device.id, kind: "error", text: c.unlockNoAnswer });
    } catch (err) {
      setUnlockMsg({ id: device.id, kind: "error", text: err instanceof Error && err.message ? err.message : c.unlockFailed });
    } finally {
      setBusyId(null);
    }
  };

  const cmdTypeLabel = (type: string) =>
    type === "door_unlock" ? t.attendanceDevices.cmdTypeDoorUnlock : type === "user_group" ? t.attendanceDevices.cmdTypeUserGroup : type === "group_timezone" ? t.attendanceDevices.cmdTypeGroupTimezone : type;
  const cmdStatusLabel = (status: DeviceCommandRow["status"]) =>
    ({
      pending: t.attendanceDevices.cmdStatusPending,
      sent: t.attendanceDevices.cmdStatusSent,
      done: t.attendanceDevices.cmdStatusDone,
      failed: t.attendanceDevices.cmdStatusFailed,
      superseded: t.attendanceDevices.cmdStatusSuperseded,
    })[status];

  const showKioskLink = async (device: AttendanceDevice) => {
    if (!window.confirm(t.attendanceDevices.kioskLinkConfirm)) return;
    try {
      const { path } = await api.attendanceDevices.kioskLink(device.id);
      setKiosk({ id: device.id, text: `${window.location.origin}${path}` });
    } catch (err) {
      setKiosk({ id: device.id, text: err instanceof Error ? err.message : t.attendanceDevices.loadFailed });
    }
  };

  const revokeKiosk = async (device: AttendanceDevice) => {
    if (!window.confirm(t.attendanceDevices.kioskRevokeConfirm)) return;
    try {
      await api.attendanceDevices.kioskRevoke(device.id);
      setKiosk({ id: device.id, text: t.attendanceDevices.kioskRevoked });
    } catch (err) {
      setKiosk({ id: device.id, text: err instanceof Error ? err.message : t.attendanceDevices.loadFailed });
    }
  };

  const regenerate = async (device: AttendanceDevice) => {
    if (!window.confirm(t.attendanceDevices.regenerateConfirm)) return;
    setBusyId(device.id);
    try {
      const res: AttendanceDeviceSecretResponse = await api.attendanceDevices.regenerateSecret(device.id);
      setSecret({ deviceId: res.deviceId, secretKey: res.secretKey, protocol: device.protocol, serverHost: res.serverHost });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h2 className="page-title">{t.attendanceDevices.title}</h2>
          <p className="page-subtitle">{t.attendanceDevices.subtitle}</p>
        </div>
        <Button variant="outline" onClick={() => navigate("/attendance-devices/guide")}>
          {t.attendanceDevices.guideLink}
        </Button>
      </div>

      {canManage && <MachineTry registered={devices.map((d) => d.deviceId)} onAdd={setDeviceId} />}
      {canManage && <MachineTests />}

      {canManage && (
        <Card className="class-post-form">
          <h3 className="page-header__title">{t.attendanceDevices.formTitle}</h3>
          {createError && <div className="alert alert--rose">{createError}</div>}
          <div className="form-grid">
            <Field label={t.attendanceDevices.deviceIdLabel}>
              <Input value={deviceId} onChange={(e) => setDeviceId(e.target.value)} placeholder={t.attendanceDevices.deviceIdPlaceholder} />
            </Field>
            <Field label={t.attendanceDevices.nameLabel}>
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t.attendanceDevices.namePlaceholder} />
            </Field>
            <Field label={t.attendanceDevices.locationLabel}>
              <Input value={location} onChange={(e) => setLocation(e.target.value)} placeholder={t.attendanceDevices.locationPlaceholder} />
            </Field>
            <Field label={t.attendanceDevices.protocolLabel}>
              <Select value={protocol} onChange={(e) => setProtocol(e.target.value as AttendanceDeviceProtocol)}>
                {PROTOCOL_OPTIONS.map((p) => (
                  <option key={p} value={p}>
                    {t.attendanceDevices.protocolLabels[p]}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <label className="events-filter-toggle">
            <input type="checkbox" checked={testMode} onChange={(e) => setTestMode(e.target.checked)} />
            <span>{t.attendanceDevices.testLabel}</span>
          </label>
          <Button variant="sky" solid onClick={create} disabled={creating}>
            {creating ? t.attendanceDevices.creating : t.attendanceDevices.create}
          </Button>
        </Card>
      )}

      <Card>
        <h3 className="page-header__title">{t.attendanceDevices.listTitle}</h3>

        {loading && <SkeletonCardList count={2} lines={2} />}
        {!loading && error && <div className="alert alert--rose">{error}</div>}
        {retryMsg && <div className={`alert ${retryMsg.kind === "ok" ? "alert--emerald" : "alert--rose"}`}>{retryMsg.text}</div>}
        {!loading && !error && devices.length === 0 && <p className="page-subtitle">{t.attendanceDevices.noDevices}</p>}

        {!loading &&
          !error &&
          devices.map((d) => (
            <Card key={d.id} tight className="class-post">
              <div className="class-post__head">
                <Badge label={d.active ? t.attendanceDevices.active : t.attendanceDevices.inactive} color={d.active ? C.emerald : C.slate} />
                <Badge label={t.attendanceDevices.protocolLabels[d.protocol]} color={C.sky} />
                {d.testMode && <Badge label={t.attendanceDevices.testBadge} color={C.amber} />}
                <span className="class-post__meta">{d.deviceId}</span>
              </div>
              <div className="class-post__title">{d.name || t.attendanceDevices.unnamed}</div>
              {d.location && <div className="class-post__meta">{d.location}</div>}
              {d.connection && liveId !== d.id && (
                <div className="class-post__meta">
                  <Badge
                    label={
                      d.connection === "online"
                        ? t.attendanceDevices.connOnline
                        : d.connection === "stale"
                          ? t.attendanceDevices.connStale
                          : t.attendanceDevices.connNever
                    }
                    color={CONNECTION_COLOR[d.connection]}
                  />{" "}
                  {d.lastSeenAt && t.attendanceDevices.lastSeen.replace("{time}", bdDateTime(d.lastSeenAt))}
                </div>
              )}
              {(d.pendingCommands ?? 0) > 0 && (
                <div className="class-post__meta">{t.attendanceDevices.pendingCmds.replace("{count}", String(d.pendingCommands))}</div>
              )}
              {(d.failedCommands ?? 0) > 0 && (
                <div className="alert alert--rose">
                  {t.attendanceDevices.failedCmds.replace("{count}", String(d.failedCommands))}
                  {d.lastError && ` — ${t.attendanceDevices.lastErrorLabel}: ${d.lastError}`}
                </div>
              )}
              {unlockMsg?.id === d.id && (
                <div
                  className={`alert ${unlockMsg.kind === "ok" ? "alert--emerald" : unlockMsg.kind === "wait" ? "alert--amber" : "alert--rose"}`}
                  role="status"
                >
                  {unlockMsg.text}
                </div>
              )}
              <div className="class-post__actions">
                {canManage && d.active && d.protocol === "push_adms" && (
                  <Button variant="emerald" solid disabled={busyId === d.id} onClick={() => unlockDoor(d)}>
                    {t.attendanceDevices.unlockDoor}
                  </Button>
                )}
                {canManage && (
                  <>
                    <Button variant="sky" onClick={() => setLiveId(liveId === d.id ? null : d.id)}>
                      {liveId === d.id ? t.attendanceDevices.liveHide : t.attendanceDevices.liveShow}
                    </Button>
                    <Button variant={d.testMode ? "emerald" : "outline"} disabled={busyId === d.id} onClick={() => toggleTest(d)}>
                      {d.testMode ? t.attendanceDevices.testEnd : t.attendanceDevices.testStart}
                    </Button>
                    <Button variant="outline" onClick={() => showKioskLink(d)}>
                      {t.attendanceDevices.kioskLink}
                    </Button>
                    <Button variant="rose" onClick={() => revokeKiosk(d)}>
                      {t.attendanceDevices.kioskRevoke}
                    </Button>
                    <Button variant={d.active ? "outline" : "emerald"} disabled={busyId === d.id} onClick={() => toggleActive(d)}>
                      {d.active ? t.attendanceDevices.deactivate : t.attendanceDevices.activate}
                    </Button>
                    <Button variant="amber" disabled={busyId === d.id} onClick={() => regenerate(d)}>
                      {t.attendanceDevices.regenerateSecret}
                    </Button>
                  </>
                )}
                <Button variant="outline" onClick={() => toggleCommands(d)}>
                  {openCmdId === d.id ? t.attendanceDevices.hideCommands : t.attendanceDevices.showCommands}
                </Button>
                {canRetry && (d.failedCommands ?? 0) > 0 && (
                  <Button variant="rose" disabled={busyId === d.id} onClick={() => retryFailed(d)}>
                    {busyId === d.id ? t.attendanceDevices.retrying : t.attendanceDevices.retryFailed}
                  </Button>
                )}
              </div>
              {canManage && liveId === d.id && <MachineLive device={d} />}
              {canManage && <KioskOptions device={d} />}
              {kiosk?.id === d.id && <div className="ds-readonly ds-readonly--mono">{kiosk.text}</div>}
              {openCmdId === d.id && (
                <div className="class-post__meta">
                  {cmdError && <div className="alert alert--rose">{cmdError}</div>}
                  {!cmdError && commands.length === 0 && <p>{t.attendanceDevices.noCommands}</p>}
                  {commands.map((c) => (
                    <div key={c.id}>
                      #{c.id} · {cmdTypeLabel(c.type)} · {cmdStatusLabel(c.status)} · {bdDateTime(c.createdAt)}
                      {c.error && ` — ${c.error}`}
                    </div>
                  ))}
                </div>
              )}
            </Card>
          ))}
      </Card>

      {secret && (
        <SecretModal
          deviceId={secret.deviceId}
          secretKey={secret.secretKey}
          protocol={secret.protocol}
          serverHost={secret.serverHost}
          onClose={() => setSecret(null)}
        />
      )}
    </div>
  );
}
