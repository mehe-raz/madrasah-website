import { useEffect, useState } from "react";
import { useAuth } from "../context/AuthContext";
import { api } from "./api";
import { canAccess } from "./permissions";
import type { PersonKind } from "./peopleRecognition";

export interface PersonChoice {
  refId: number;
  name: string;
  group: string;
}

/** Students or staff to choose from. A teacher gets the students of their own classes. */
export function usePersonChoices(kind: PersonKind, search: string, onError: (err: unknown) => void): PersonChoice[] {
  const { user } = useAuth();
  const all = !!user && canAccess(user.role, "students");
  const [choices, setChoices] = useState<PersonChoice[]>([]);

  useEffect(() => {
    let over = false;
    const load = async (): Promise<PersonChoice[]> => {
      if (kind === "other") return [];
      if (kind === "staff") return (await api.getStaffList({ search, status: "Active" })).map((s) => ({ refId: s.id, name: s.name, group: s.designation }));
      const students = all ? (await api.getStudentsBasic({ search, status: "Active", limit: 50 })).items : (await api.getAttendance()).students.filter((s) => s.name.includes(search) || s.roll === search);
      return students.map((s) => ({ refId: s.id, name: s.name, group: [s.class, s.roll].filter(Boolean).join(", ") }));
    };
    const timer = window.setTimeout(() => {
      load()
        .then((list) => !over && setChoices(list))
        .catch((err) => !over && onError(err));
    }, 300);
    return () => {
      over = true;
      window.clearTimeout(timer);
    };
  }, [kind, search, all, onError]);

  return choices;
}
