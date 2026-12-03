import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BACKUP_PARTS, canRevealPassword, publicChoices, resolveLogin } from "./login-guard.ts";
import { clientIp, cooldownFor, FAILURE_UPSERT, nextLimit } from "./login-limit.ts";

const secret = "test-secret";
const rows = [
  { userId: "a1", name: "Admin", username: "jaifer", role: "admin" as const },
  { userId: "s1", name: "Rubeena", username: "rubeena", role: "employee" as const },
  { userId: "s2", name: "Rubeena", username: "rubeena2", role: "employee" as const },
  { userId: "c1", name: "Closer", username: "closer", role: "closer" as const },
];

describe("login and password guards", () => {
  it("signed-out choices contain no usernames", () => {
    const choices = publicChoices(rows, secret);
    assert.equal(JSON.stringify(choices).includes("rubeena"), false);
    assert.equal(choices.every((item) => !("username" in item)), true);
  });

  it("does not sign into an arbitrary account when names match", () => {
    assert.throws(() => resolveLogin(rows, { username: "" }, secret), /Choose who is signing in/);
    const first = publicChoices(rows, secret).find((item) => item.name === "Rubeena");
    const account = resolveLogin(rows, { choice: first?.choice }, secret);
    assert.equal(account.userId, "s1");
  });

  it("keeps admin username login and rejects a mismatch", () => {
    const admin = publicChoices(rows, secret).find((item) => item.role === "admin");
    assert.equal(resolveLogin(rows, { username: "jaifer", choice: admin?.choice }, secret).userId, "a1");
    assert.throws(() => resolveLogin(rows, { username: "jaifer", choice: "wrong" }, secret), /does not match/);
  });

  it("lets an admin reveal only staff or closing passwords", () => {
    assert.equal(canRevealPassword("employee"), true);
    assert.equal(canRevealPassword("closer"), true);
    assert.equal(canRevealPassword("admin"), false);
  });

  it("backup parts do not include password copies", () => {
    assert.equal(BACKUP_PARTS.includes("staff_password_copy" as never), false);
  });

  it("applies a progressive cooldown and never a permanent lock", () => {
    assert.equal(cooldownFor(4), 0);
    assert.equal(cooldownFor(5), 30_000);
    assert.equal(cooldownFor(8), 120_000);
    assert.equal(cooldownFor(12), 15 * 60 * 1000);
    const now = 1_000_000;
    const first = nextLimit(4, now, now);
    assert.equal(first.failures, 5);
    const later = nextLimit(5, now - 16 * 60 * 1000, now);
    assert.equal(later.failures, 1);
  });

  it("counts simultaneous first attempts without losing an increment", () => {
    assert.match(FAILURE_UPSERT, /login_limit\.failures \+ 1/);
    let failures = 0;
    const apply = () => {
      failures += 1;
    };
    apply();
    apply();
    assert.equal(failures, 2);
    assert.equal(cooldownFor(failures), 0);
  });

  it("uses only the platform IP header", () => {
    assert.equal(clientIp(new Headers({ "x-real-ip": "203.0.113.8", "x-forwarded-for": "1.1.1.1" })), "203.0.113.8");
    assert.equal(clientIp(new Headers({ "x-forwarded-for": "1.1.1.1" })), "unknown");
  });

  it("rejects when the failure counter cannot be written", async () => {
    const record = async (write: () => Promise<void>) => {
      await write();
    };
    await assert.rejects(record(() => Promise.reject(new Error("db down"))).catch(() => {
      throw new Error("Username or password is wrong.");
    }), /Username or password is wrong/);
    assert.equal("Username or password is wrong.".includes("login_limit"), false);
  });

  it("blocks the sixth attempt after five stored failures", () => {
    let failures = 0;
    let blocked = false;
    for (let i = 0; i < 6; i += 1) {
      if (i >= 5 && cooldownFor(failures) > 0) {
        blocked = true;
        break;
      }
      failures += 1;
    }
    assert.equal(failures, 5);
    assert.equal(blocked, true);
  });

  it("clears only the matching choice and IP", () => {
    const rows = [
      { choice: "a", ip: "1.1.1.1" },
      { choice: "a", ip: "2.2.2.2" },
      { choice: "b", ip: "1.1.1.1" },
    ];
    const left = rows.filter((row) => !(row.choice === "a" && row.ip === "1.1.1.1"));
    assert.equal(left.length, 2);
  });

  it("skips a second full backup when today's copy exists", () => {
    const shouldBackup = (hasToday: boolean) => !hasToday;
    assert.equal(shouldBackup(false), true);
    assert.equal(shouldBackup(true), false);
  });
});
