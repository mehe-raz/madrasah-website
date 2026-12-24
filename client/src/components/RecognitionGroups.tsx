// People the cameras saw and nobody named yet: a teacher picks the right
// pictures, puts double numbers together and gives the name.
import { useCallback, useEffect, useState } from "react";
import { ConfirmModal } from "./ConfirmModal";
import { Button, Card, Field, Input, Select } from "./ui";
import { useLanguage } from "../context/AppSettingsContext";
import { useAuth } from "../context/AuthContext";
import { canAccess } from "../lib/permissions";
import { useDecisionWords } from "../lib/decisionWords";
import { recognition } from "../lib/peopleRecognition";
import { usePersonChoices } from "../lib/usePersonChoices";
import type { PersonKind, RecognitionStatus, UnnamedPerson } from "../lib/peopleRecognition";

interface Known {
  id: string;
  name: string;
  group: string;
}

function NameForm({ onSave, known, onError }: { onSave: (who: Parameters<typeof recognition.nameGroup>[1]) => void; known: Known[]; onError: (err: unknown) => void }) {
  const { t } = useLanguage();
  const p = t.peopleRecognition;
  const { user } = useAuth();
  const seesStaff = !!user && canAccess(user.role, "staff");
  const [kind, setKind] = useState<PersonKind | "known">("student");
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState("");
  const [typed, setTyped] = useState("");
  const [permission, setPermission] = useState(false);
  const choices = usePersonChoices(kind === "known" ? "other" : kind, search, onError);

  const save = () => {
    if (kind === "known") return onSave(chosen);
    if (kind === "other") return onSave({ kind, refId: null, name: typed.trim(), group: "", heightCm: null, permission });
    const choice = choices.find((c) => String(c.refId) === chosen);
    if (choice) onSave({ kind, ...choice, heightCm: null, permission });
  };
  const ready = kind === "known" ? !!chosen : permission && (kind === "other" ? !!typed.trim() : !!chosen);

  return (
    <div>
      <div className="form-grid">
        <Field label={p.kind}>
          <Select
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as PersonKind | "known");
              setChosen("");
            }}
          >
            <option value="student">{p.kindStudent}</option>
            {seesStaff && <option value="staff">{p.kindStaff}</option>}
            <option value="other">{p.kindOther}</option>
            {known.length > 0 && <option value="known">{p.kindKnown}</option>}
          </Select>
        </Field>
        {kind === "other" ? (
          <Field label={p.typeName}>
            <Input value={typed} maxLength={200} onChange={(e) => setTyped(e.target.value)} />
          </Field>
        ) : (
          <>
            {kind !== "known" && (
              <Field label={t.common.search}>
                <Input value={search} onChange={(e) => setSearch(e.target.value)} />
              </Field>
            )}
            <Field label={p.person}>
              <Select value={chosen} onChange={(e) => setChosen(e.target.value)}>
                <option value="">{p.choose}</option>
                {(kind === "known" ? known.map((k) => ({ value: k.id, ...k })) : choices.map((c) => ({ value: String(c.refId), ...c }))).map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.name} {c.group && `(${c.group})`}
                  </option>
                ))}
              </Select>
            </Field>
          </>
        )}
      </div>
      {kind !== "known" && (
        <label className="people-permission">
          <input type="checkbox" checked={permission} onChange={(e) => setPermission(e.target.checked)} />
          <span>{kind === "staff" ? p.permissionStaff : p.permissionStudent}</span>
        </label>
      )}
      <Button variant="emerald" solid disabled={!ready} onClick={save}>
        {p.saveName}
      </Button>
    </div>
  );
}

function Group({ group, groups, known, onChange, onError }: { group: UnnamedPerson; groups: UnnamedPerson[]; known: Known[]; onChange: () => void; onError: (err: unknown) => void }) {
  const { t, tr, lang } = useLanguage();
  const p = t.peopleRecognition;
  const words = useDecisionWords();
  const [photos, setPhotos] = useState<{ id: string; photo: string }[]>([]);
  const [wrong, setWrong] = useState<string[]>([]);
  const [naming, setNaming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const faces = group.faces.join();

  useEffect(() => {
    let over = false;
    recognition
      .groupPhotos(group.id)
      .then((list) => !over && setPhotos(list))
      .catch(() => {}); // named or deleted meanwhile: the list is loaded again
    return () => {
      over = true;
    };
  }, [group.id, faces]);

  const right = photos.filter((x) => !wrong.includes(x.id)).map((x) => x.id);
  const bad = photos.filter((x) => wrong.includes(x.id)).map((x) => x.id);
  const reasons = words.group(group);
  const act = (work: Promise<unknown>) => void work.then(onChange).catch(onError);
  const time = (at: number) => new Date(at).toLocaleTimeString(lang === "bn" ? "bn-BD" : "en-GB", { timeStyle: "short" });

  return (
    <div className="people-person">
      <div className="people-person__head">
        <strong>{tr("peopleRecognition.number", { n: String(group.number) })}</strong>
        <span>
          {group.camera.name}, {time(group.firstAt)} – {time(group.lastAt)}
        </span>
        <Button variant="emerald" disabled={right.length === 0} onClick={() => setNaming(!naming)}>
          {naming ? p.close : p.giveName}
        </Button>
        <Button variant="rose" onClick={() => setRemoving(true)}>
          {t.common.delete}
        </Button>
      </div>
      {reasons.length > 0 && (
        <p className="people-why">
          {p.book.because} {reasons.join(" ")}
        </p>
      )}
      <div className="people-photos">
        {photos.map(({ id, photo }) => {
          const off = wrong.includes(id);
          return (
            <button
              key={id}
              type="button"
              aria-pressed={!off}
              className={`people-pick ${off ? "people-pick--off" : ""}`}
              onClick={() => setWrong(off ? wrong.filter((w) => w !== id) : [...wrong, id])}
            >
              <img src={photo} alt="" />
              <span>{off ? p.pickWrong : p.pickRight}</span>
            </button>
          );
        })}
      </div>
      {group.known && (
        <div className="people-person__add">
          <span>{tr("peopleRecognition.perhapsKnown", { name: group.known.name })}</span>
          <Button variant="sky" disabled={right.length === 0} onClick={() => act(recognition.nameGroup(group.id, group.known!.id, right, bad))}>
            {p.yesSame}
          </Button>
        </div>
      )}
      <div className="people-person__add">
        {group.same.map((s) => (
          <Button key={s.id} variant="sky" onClick={() => act(recognition.joinGroups(group.id, s.id))}>
            {tr(s.clothes ? "peopleRecognition.perhapsSameClothes" : "peopleRecognition.perhapsSame", { n: String(s.number) })}
          </Button>
        ))}
        {groups.length > 1 && (
          <Select aria-label={p.joinWith} value="" onChange={(e) => e.target.value && act(recognition.joinGroups(group.id, e.target.value))}>
            <option value="">{p.joinWith}</option>
            {groups
              .filter((g) => g.id !== group.id)
              .map((g) => (
                <option key={g.id} value={g.id}>
                  {tr("peopleRecognition.number", { n: String(g.number) })}
                </option>
              ))}
          </Select>
        )}
      </div>
      {naming && <NameForm known={known} onError={onError} onSave={(who) => act(recognition.nameGroup(group.id, who, right, bad))} />}
      <ConfirmModal
        open={removing}
        title={tr("peopleRecognition.number", { n: String(group.number) })}
        message={p.removeNumber}
        confirmLabel={t.common.delete}
        cancelLabel={p.back}
        onCancel={() => setRemoving(false)}
        onConfirm={() => {
          setRemoving(false);
          act(recognition.removeGroup(group.id));
        }}
      />
    </div>
  );
}

export function RecognitionGroups({ status, isAdmin, onChange, onError }: { status: RecognitionStatus; isAdmin: boolean; onChange: () => void; onError: (err: unknown) => void }) {
  const { t, tr } = useLanguage();
  const p = t.peopleRecognition;
  const [groups, setGroups] = useState<UnnamedPerson[]>([]);
  const [known, setKnown] = useState<Known[]>([]);
  const [permission, setPermission] = useState(false);
  const { collecting } = status;

  const load = useCallback(() => {
    Promise.all([recognition.groups(), recognition.names()])
      .then(([list, names]) => {
        setGroups(list);
        setKnown(names);
      })
      .catch(onError);
  }, [onError]);
  useEffect(load, [load, status.groups, status.people]);
  // New sides of the same people change no count.
  useEffect(() => {
    if (!collecting) return;
    const timer = window.setInterval(load, 15_000);
    return () => window.clearInterval(timer);
  }, [collecting, load]);

  const collect = (on: boolean) =>
    void recognition
      .collect(on)
      .then(() => setPermission(false))
      .then(onChange)
      .catch(onError);
  const changed = () => {
    load();
    onChange();
  };

  return (
    <Card>
      <h3 className="page-header__title">{p.groupsTitle}</h3>
      <p className="page-subtitle">{p.groupsHint}</p>
      {collecting ? (
        <div className="people-person__add">
          <strong>{tr("peopleRecognition.collecting", { by: collecting.by })}</strong>
          {isAdmin && (
            <Button variant="rose" onClick={() => collect(false)}>
              {p.collectStop}
            </Button>
          )}
        </div>
      ) : (
        isAdmin && (
          <>
            <label className="people-permission">
              <input type="checkbox" checked={permission} onChange={(e) => setPermission(e.target.checked)} />
              <span>{p.collectPermission}</span>
            </label>
            <Button variant="emerald" solid disabled={!permission || status.cameras.length === 0} onClick={() => collect(true)}>
              {p.collectStart}
            </Button>
            {status.cameras.length === 0 && <p className="page-subtitle">{p.collectNeedsCamera}</p>}
          </>
        )
      )}
      <div className="people-list">
        {groups.length === 0 && <p className="page-subtitle">{p.noGroups}</p>}
        {groups.map((g) => (
          <Group key={g.id} group={g} groups={groups} known={known} onChange={changed} onError={onError} />
        ))}
      </div>
    </Card>
  );
}
