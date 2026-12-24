/**
 * Recognising people with the cameras (docs/PEOPLE_RECOGNITION.md). All of it
 * happens inside the Windows program (desktop/src/people/); this page only shows
 * it. Faces and photos stay on that computer and are never sent to the server.
 */
export type PersonKind = "student" | "staff" | "other";
export type MatchLevel = "sure" | "maybe";
export type WatchState = "CONNECTING" | "ON" | "NOT_FOUND" | "NO_CODE" | "WRONG_CODE" | "CANNOT_DECODE";

export interface WatchedCamera {
  id: number;
  name: string;
  deviceId: string;
  channel: string;
}

export interface RecognitionStatus {
  failed: boolean;
  people: number;
  waiting: number;
  /** People without a name yet. */
  groups: number;
  collecting: { by: string; at: string } | null;
  /** Known people the program should have recognised and did not. */
  missed: number;
  /** When the book of decisions last got something new. */
  decisions: number;
  cameras: { id: number; name: string; state: WatchState; quality?: "hd" | "sd"; took: number | null }[];
  /** [right, wrong] */
  score: Record<MatchLevel, [number, number]>;
}

export interface RecognitionPicture {
  width: number;
  height: number;
  picture: string;
  people: {
    box: { x: number; y: number; w: number; h: number };
    faceWidth: number;
    who: { name: string; level: MatchLevel; by: "face" | "body"; face: number | null } | null;
  }[];
}

export interface EnrolledPerson {
  id: string;
  kind: PersonKind;
  refId: number | null;
  name: string;
  group: string;
  heightCm: number | null;
  permission: { by: string; at: string };
  photos: { id: string; face: boolean }[];
  confirmed: number;
}

/** What the program measured when it said a name. */
export interface Measured {
  level: MatchLevel;
  by: "face" | "body";
  face: number | null;
  clothes: number | null;
  heightOff: number | null;
  looks: number | null;
  /** The face's width in pixels. */
  width: number | null;
  /** Who fitted next best. */
  second: { name: string; face: number } | null;
}

export interface WaitingAnswer extends Measured {
  id: string;
  at: number;
  personId: string;
  name: string;
  camera: { id: number; name: string };
  crop: string;
}

export type MistakeCause = "SMALL_FACE" | "LOOK_ALIKE" | "NO_SIDE" | "CLOTHES" | "TOO_LOOSE" | "TOO_STRICT" | "CAREFUL" | "FOLLOWED";

/** One line of the book of decisions (desktop/src/people/why.js). */
export type Decision = {
  at: number;
  camera: { id: number; name: string };
  right: boolean;
  cause: MistakeCause | null;
  who: string | null;
  real: string | null;
  numbers?: [number, number];
  number?: number;
  pictures?: number;
  left?: number;
  fit?: number | null;
} & (({ kind: "name" } & Measured) | { kind: "missed" | "split" | "number"; face?: number | null; looks?: number | null; width?: number | null; second: Measured["second"] });

export interface DecisionBook {
  entries: Decision[];
  total: number;
  causes: { cause: MistakeCause; count: number }[];
  cameras: { id: number; name: string; right: number; wrong: number }[];
  limits: { now: number; answers: number; enough: boolean; steps: { strict: number; right: number; wrong: number; sureWrong: number; unnamed: number }[] };
}

/** "Person 7": seen by the cameras, not named yet. */
export interface UnnamedPerson {
  id: string;
  number: number;
  camera: { id: number; name: string };
  firstAt: number;
  lastAt: number;
  faces: string[];
  /** Perhaps the same person; `clothes`: today's clothes and build say so too. */
  same: { id: string; number: number; fit: number; clothes: boolean }[];
  /** Why a number of their own: how well the nearest number fitted. */
  why: { fit: number | null; second: number | null; number: number | null; width: number | null } | null;
  /** How often they came back and got this number again. */
  back: { times: number; fit: number | null };
  known: { id: string; name: string; fit: number } | null;
}

export interface NewPerson {
  id?: string;
  kind: PersonKind;
  refId: number | null;
  name: string;
  group: string;
  heightCm: number | null;
  permission: boolean;
}

export interface AddedPhoto {
  id?: string;
  face?: boolean;
  warning?: { code: "LIKE_ANOTHER" | "UNLIKE_THE_OTHERS"; name?: string } | null;
  error?: string;
}

/** A place in the picture, in parts of its width and height (0 to 1). */
export interface Part {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Child {
  kind: "student";
  refId: number;
  name: string;
  group: string;
}

/** The seats in front of a camera (desktop/src/people/classes.js). */
export interface ClassRoom {
  camera: WatchedCamera;
  minSeconds: number;
  lateMinutes: number;
  /** How far a head must turn before it counts: 0.25, 0.35 (about 30 degrees) or 0.5. */
  turned: number;
  seats: { id: string; box: Part; who: Child }[];
  /** What is measured there at this moment. */
  now: { kind: "wake" | "study"; title: string; end: number; seats: { id: string; state: "book" | "away" | "up" | "gone" | "unclear"; known: boolean; width: number | null; sat: number | null }[] }[];
}

export interface ClassEvent {
  id: string;
  kind: "away" | "talk" | "up" | "gone" | "late";
  from: number;
  to: number;
  /** False: counts only after a teacher's yes. */
  sure: boolean;
  /** late: did not come at all while it was measured. */
  never?: boolean;
  with: string | null;
  who: Child;
  title: string;
  camera: string;
  clip: number;
  answer: { right: boolean; by: string } | null;
}

export interface ClassOverview {
  rooms: ClassRoom[];
  waiting: ClassEvent[];
  waitingCount: number;
  /** [right, wrong] */
  score: Partial<Record<ClassEvent["kind"], [number, number]>>;
  people: { key: string; name: string; group: string }[];
}

export interface ClassReport {
  events: ClassEvent[];
  days: { day: string; title: string; seconds?: Record<"book" | "away" | "up" | "gone" | "unclear", number>; satAfter?: number | null; /** The camera came on late: they may have been there before. */ unsure?: boolean }[];
}

type Answer = { ok: unknown } | { error: string } | null;
export type PeopleBridge = (what: string, ...args: unknown[]) => Promise<Answer>;

/** False in a browser, on a phone and in the Windows program before 1.2.1. */
export const canRecognise = () => !!window.madrasahDesktop?.people;

/** The error's message is a code: `peopleRecognition.errors` has words for it. */
async function ask<T>(what: string, ...args: unknown[]): Promise<T> {
  const answer = await window.madrasahDesktop?.people?.(what, ...args);
  if (!answer) throw new Error("FAILED");
  if ("error" in answer) throw new Error(answer.error);
  return answer.ok as T;
}

export const recognition = {
  status: () => ask<RecognitionStatus>("status"),
  look: (cameraId: number) => ask<RecognitionPicture | null>("look", cameraId),
  names: () => ask<{ id: string; name: string; group: string }[]>("names"),
  waiting: () => ask<WaitingAnswer[]>("waiting"),
  /** Who it really was; null: none of the enrolled people. */
  answer: (id: string, personId: string | null) => ask<unknown>("answer", id, personId),
  watch: (cameras: WatchedCamera[]) => ask<null>("watch", cameras),
  /** True: the guardians agreed; ends by itself at midnight. */
  collect: (on: boolean) => ask<null>("collect", on),
  groups: () => ask<UnnamedPerson[]>("groups"),
  groupPhotos: (id: string) => ask<{ id: string; photo: string }[]>("groupPhotos", id),
  joinGroups: (id: string, otherId: string) => ask<null>("joinGroups", id, otherId),
  removeGroup: (id: string) => ask<null>("removeGroup", id),
  /** Somebody enrolled already (their id) or somebody new; which pictures are right and which wrong. */
  nameGroup: (id: string, who: string | NewPerson, right: string[], wrong: string[]) => ask<null>("nameGroup", id, who, right, wrong),
  log: () => ask<DecisionBook>("log"),
  /** One of the book's steps: the limits a little looser or stricter. */
  setStrict: (strict: number) => ask<null>("setStrict", strict),
  list: () => ask<EnrolledPerson[]>("list"),
  save: (person: NewPerson) => ask<string>("save", person),
  remove: (id: string) => ask<null>("remove", id),
  /** A file's content, or a camera's id for what it shows now. */
  addPhoto: (id: string, from: Uint8Array | number) => ask<AddedPhoto>("addPhoto", id, from),
  photo: (id: string, photoId: string) => ask<string | null>("photo", id, photoId),
  removePhoto: (id: string, photoId: string) => ask<null>("removePhoto", id, photoId),
  /** What a watched camera shows there now, enlarged from its full size. */
  zoom: (cameraId: number, box: Part) => ask<string | null>("zoom", cameraId, box),

  // Reading time and calls (docs/CLASS_ATTENTION.md)
  classes: () => ask<ClassOverview>("classes"),
  /** Shows a camera for marking seats; stays on for a minute after the last question. */
  classCamera: (camera: WatchedCamera) => ask<{ state: WatchState; picture: string | null }>("classCamera", camera),
  saveRoom: (room: Omit<ClassRoom, "now" | "seats"> & { seats: { id?: string; box: Part; who: Child }[]; permission: boolean }) => ask<null>("saveRoom", room),
  removeRoom: (cameraId: number) => ask<null>("removeRoom", cameraId),
  /** "Everybody reads now": how many faces were seen. */
  classReading: (cameraId: number) => ask<number>("classReading", cameraId),
  classJudge: (id: string, right: boolean) => ask<null>("classJudge", id, right),
  classClip: (id: string) => ask<{ t: number; photo: string }[]>("classClip", id),
  classReport: (key: string) => ask<ClassReport>("classReport", key),
  classForget: (key: string) => ask<null>("classForget", key),
};
