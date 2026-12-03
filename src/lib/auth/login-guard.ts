import { createHash } from "node:crypto";

export type PublicChoice = { choice: string; name: string; role: "admin" | "employee" | "closer" };

export function choiceKey(userId: string, secret: string): string {
  return createHash("sha256").update(`${secret}:${userId}`).digest("hex").slice(0, 16);
}

export function publicChoices(
  rows: { userId: string; name: string; role: PublicChoice["role"] }[],
  secret: string,
): PublicChoice[] {
  return rows.map((row) => ({
    choice: choiceKey(row.userId, secret),
    name: row.name || "Account",
    role: row.role,
  }));
}

export function resolveLogin(
  rows: { userId: string; name: string; username: string; role: PublicChoice["role"] }[],
  input: { choice?: string; username?: string },
  secret: string,
) {
  if (input.username) {
    const username = input.username.trim().toLowerCase();
    const matches = rows.filter((row) => row.username === username && row.role === "admin");
    if (matches.length !== 1) throw new Error("Username or password is wrong.");
    if (input.choice && choiceKey(matches[0].userId, secret) !== input.choice) throw new Error("That username does not match the admin account.");
    return matches[0];
  }
  const choice = String(input.choice ?? "");
  const matches = rows.filter((row) => choiceKey(row.userId, secret) === choice);
  if (matches.length !== 1) throw new Error("Choose who is signing in.");
  return matches[0];
}

export function canRevealPassword(role: string | undefined): boolean {
  return role === "employee" || role === "closer";
}

export function passwordCopyIsPersistent(): boolean {
  return Boolean(process.env.BETTER_AUTH_SECRET?.trim());
}

export const BACKUP_PARTS = ["book", "services", "credits", "advances", "diary"] as const;
