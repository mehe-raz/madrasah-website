// Enrolling people: who, with whose permission, and their photos from several sides.
import { useCallback, useEffect, useState } from "react";
import { ConfirmModal } from "./ConfirmModal";
import { Button, Card, Field, Input, Select } from "./ui";
import { useLanguage } from "../context/AppSettingsContext";
import { recognition } from "../lib/peopleRecognition";
import { usePersonChoices } from "../lib/usePersonChoices";
import type { EnrolledPerson, PersonKind, RecognitionStatus } from "../lib/peopleRecognition";

function Photo({ personId, photo, onRemove }: { personId: string; photo: { id: string; face: boolean }; onRemove: () => void }) {
  const { t } = useLanguage();
  const p = t.peopleRecognition;
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let over = false;
    recognition
      .photo(personId, photo.id)
      .then((data) => !over && setSrc(data))
      .catch(() => {}); // the frame stays empty
    return () => {
      over = true;
    };
  }, [personId, photo.id]);
  return (
    <div className="people-photo">
      {src && <img src={src} alt="" />}
      <span>{photo.face ? p.photoFace : p.photoBody}</span>
      <button type="button" aria-label={p.removePhoto} title={p.removePhoto} onClick={onRemove}>
        ×
      </button>
    </div>
  );
}

export function RecognitionPeople({ status, onError }: { status: RecognitionStatus; onError: (err: unknown) => void }) {
  const { t, tr } = useLanguage();
  const p = t.peopleRecognition;
  const [people, setPeople] = useState<EnrolledPerson[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [removing, setRemoving] = useState<EnrolledPerson | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  // the form for a new person
  const [kind, setKind] = useState<PersonKind>("staff");
  const [search, setSearch] = useState("");
  const choices = usePersonChoices(kind, search, onError);
  const [chosen, setChosen] = useState("");
  const [height, setHeight] = useState("");
  const [permission, setPermission] = useState(false);

  const load = useCallback(() => {
    recognition.list().then(setPeople).catch(onError);
  }, [onError]);
  useEffect(load, [load, status.waiting]); // an answer may have taught it something

  const add = async () => {
    const choice = choices.find((c) => String(c.refId) === chosen);
    if (!choice) return;
    try {
      const id = await recognition.save({ kind, ...choice, heightCm: height ? Number(height) : null, permission });
      setChosen("");
      setHeight("");
      setPermission(false);
      setNotes([]);
      setOpenId(id);
      load();
    } catch (err) {
      onError(err);
    }
  };

  const errors: Record<string, string> = p.errors;
  const addPhotos = async (id: string, sources: { label: string; from: () => Promise<Uint8Array | number> }[]) => {
    setBusy(true);
    const said: string[] = [];
    for (const { label, from } of sources) {
      try {
        const { error, warning, face } = await recognition.addPhoto(id, await from());
        if (error) said.push(`${label}: ${errors[error] ?? errors.FAILED}`);
        else if (warning?.code === "LIKE_ANOTHER") said.push(`${label}: ${tr("peopleRecognition.likeAnother", { name: warning.name ?? "" })}`);
        else if (warning) said.push(`${label}: ${p.unlikeOthers}`);
        else said.push(`${label}: ${face ? p.addedFace : p.addedBody}`);
      } catch (err) {
        said.push(`${label}: ${errors[(err as Error).message] ?? errors.FAILED}`);
      }
      setNotes([...said]);
    }
    setBusy(false);
    load();
  };

  const change = (work: Promise<unknown>) => void work.then(load).catch(onError);
  const live = status.cameras.filter((c) => c.state === "ON");

  return (
    <Card>
      <h3 className="page-header__title">{p.peopleTitle}</h3>
      <p className="page-subtitle">{p.peopleHint}</p>
      <div className="form-grid">
        <Field label={p.kind}>
          <Select
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as PersonKind);
              setChosen("");
            }}
          >
            <option value="staff">{p.kindStaff}</option>
            <option value="student">{p.kindStudent}</option>
          </Select>
        </Field>
        <Field label={t.common.search}>
          <Input value={search} onChange={(e) => setSearch(e.target.value)} />
        </Field>
        <Field label={p.person}>
          <Select value={chosen} onChange={(e) => setChosen(e.target.value)}>
            <option value="">{p.choose}</option>
            {choices.map((c) => (
              <option key={c.refId} value={c.refId}>
                {c.name} {c.group && `(${c.group})`}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={p.height}>
          <Input type="number" min={60} max={230} value={height} onChange={(e) => setHeight(e.target.value)} />
        </Field>
      </div>
      <label className="people-permission">
        <input type="checkbox" checked={permission} onChange={(e) => setPermission(e.target.checked)} />
        <span>{kind === "student" ? p.permissionStudent : p.permissionStaff}</span>
      </label>
      <Button variant="emerald" solid disabled={!chosen || !permission} onClick={() => void add()}>
        {p.addPerson}
      </Button>

      <div className="people-list">
        {people.map((person) => (
          <div key={person.id} className="people-person">
            <div className="people-person__head">
              <strong>{person.name}</strong>
              <span>{person.group}</span>
              <span>{tr("peopleRecognition.personFacts", { photos: String(person.photos.length), confirmed: String(person.confirmed) })}</span>
              <Button
                onClick={() => {
                  setOpenId(openId === person.id ? null : person.id);
                  setNotes([]);
                }}
              >
                {openId === person.id ? p.close : p.photos}
              </Button>
              <Button variant="rose" onClick={() => setRemoving(person)}>
                {t.common.delete}
              </Button>
            </div>
            {openId === person.id && (
              <div>
                <p className="page-subtitle">{p.photosHint}</p>
                <div className="people-photos">
                  {person.photos.map((photo) => (
                    <Photo key={photo.id} personId={person.id} photo={photo} onRemove={() => change(recognition.removePhoto(person.id, photo.id))} />
                  ))}
                </div>
                <div className="people-person__add">
                  <Field label={p.upload}>
                    <Input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      multiple
                      disabled={busy}
                      onChange={(e) => {
                        const files = [...(e.target.files ?? [])];
                        e.target.value = "";
                        void addPhotos(person.id, files.map((file) => ({ label: file.name, from: async () => new Uint8Array(await file.arrayBuffer()) })));
                      }}
                    />
                  </Field>
                  {live.map((camera) => (
                    <Button key={camera.id} variant="sky" disabled={busy} onClick={() => void addPhotos(person.id, [{ label: camera.name, from: async () => camera.id }])}>
                      {tr("peopleRecognition.fromCamera", { name: camera.name })}
                    </Button>
                  ))}
                </div>
                {busy && <p className="page-subtitle">{p.working}</p>}
                {notes.map((note, i) => (
                  <p key={i} className="page-subtitle">
                    {note}
                  </p>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
      <ConfirmModal
        open={!!removing}
        title={removing?.name ?? ""}
        message={p.removeConfirm}
        confirmLabel={t.common.delete}
        cancelLabel={p.back}
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (removing) change(recognition.remove(removing.id));
          setRemoving(null);
        }}
      />
    </Card>
  );
}
