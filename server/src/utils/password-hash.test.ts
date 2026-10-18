// server/src/utils/password-hash.test.ts
import { hashPassword, verifyPassword } from "./password-hash";

describe("password-hash", () => {
  it("produces a salted scrypt hash that verifies correctly", async () => {
    const hash = await hashPassword("correct horse battery staple");

    expect(hash).toMatch(/^scrypt\$16384\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    await expect(
      verifyPassword(hash, "correct horse battery staple"),
    ).resolves.toBe(true);
    await expect(verifyPassword(hash, "wrong password")).resolves.toBe(false);
  });

  it("uses a fresh random salt for every hash", async () => {
    const a = await hashPassword("same input");
    const b = await hashPassword("same input");
    expect(a).not.toBe(b);
  });

  it("rejects undefined, empty and malformed stored hashes", async () => {
    await expect(verifyPassword(undefined, "x")).resolves.toBe(false);
    await expect(verifyPassword("", "x")).resolves.toBe(false);
    await expect(verifyPassword("not-a-hash", "x")).resolves.toBe(false);
    await expect(verifyPassword("bcrypt$1$aa$bb", "x")).resolves.toBe(false);
  });
});
