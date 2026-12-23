import { describe, expect, it } from "vitest";
import { isPasswordCurrent, signToken, verifyRequestToken } from "../auth";

const user = { id: 1, email: "a@b.c", role: "Admin", name: "A" };
const read = (token) => verifyRequestToken({ cookies: { token } });

describe("sessions after a password change", () => {
  it("accepts the session until the password changes", () => {
    const payload = read(signToken({ ...user, passwordHash: "old" }));
    expect(isPasswordCurrent(payload, { passwordHash: "old" })).toBe(true);
    expect(isPasswordCurrent(payload, { passwordHash: "new" })).toBe(false);
    expect(JSON.stringify(payload)).not.toContain("old");
  });
  it("keeps sessions issued before this check working", () => {
    expect(isPasswordCurrent(read(signToken(user)), { passwordHash: "any" })).toBe(true);
  });
});
