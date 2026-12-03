import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { createEmployeeAccount, changeAdminUsername, listAccounts, removeEmployeeAccount, resetEmployeePassword, revealStaffPassword, staffLoginGaps, type CentreRole } from "@/lib/centre.functions";
import { useLedger } from "@/lib/ledger/store";
import type { Employee } from "@/lib/ledger/types";
import { authClient, storeSessionToken } from "@/lib/auth/client";
import { ResultDialog, type Result } from "@/components/result-dialog";

export function SettingsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [result, setResult] = useState<Result | null>(null);
  const setNotice = (message: string) => {
    if (!message) {
      setResult(null);
      return;
    }
    const ok = !/could not|wrong|do not match|needs at least|sign out, sign in/i.test(message);
    setResult({ ok, message });
  };
  const [accounts, setAccounts] = useState<{ userId: string; role: CentreRole; name: string; username: string }[]>([]);
  const employees = useLedger((state) => state.employees);
  const saveEmployee = useLedger((state) => state.saveEmployee);
  const [linkFor, setLinkFor] = useState("");
  const [linkUser, setLinkUser] = useState("");
  const [staffName, setStaffName] = useState("");
  const [staffUsername, setStaffUsername] = useState("");
  const [staffPassword, setStaffPassword] = useState("");
  const [closerName, setCloserName] = useState("");
  const [closerUsername, setCloserUsername] = useState("");
  const [closerPassword, setCloserPassword] = useState("");
  const [adminUsername, setAdminUsername] = useState("");
  const [savingName, setSavingName] = useState(false);
  const [resetFor, setResetFor] = useState("");
  const [removeFor, setRemoveFor] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [nextPassword, setNextPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [changing, setChanging] = useState(false);

  useEffect(() => {
    if (!open) return;
    setAdminUsername("");
    void listAccounts()
      .then((rows) => rememberAccounts(rows))
      .catch((error: unknown) => {
        setAccounts([]);
        setNotice(error instanceof Error ? error.message : "Could not load accounts.");
      });
  }, [open]);

  const rememberAccounts = (rows: { userId: string; role: CentreRole; name: string; username: string }[]) => {
    const list = Array.isArray(rows) ? rows : [];
    setAccounts(list);
    const admin = list.find((row) => row.role === "admin");
    if (admin) setAdminUsername((current) => current || admin.username);
  };

  const refreshAccounts = () => {
    void listAccounts()
      .then((rows) => rememberAccounts(rows))
      .catch((error: unknown) => setNotice(error instanceof Error ? error.message : "Could not load accounts."));
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Centre settings"
      description="Staff and closing sign in with their own name. The admin username is changed here."
    >
      <div className="rounded-lg border border-line p-3">
        <p className="text-sm font-medium">User accounts</p>
        <p className="mt-1 text-xs text-muted">Press and hold Show to see a staff or closing password. A password chosen before this update appears after they change it, or after you set it back to Akshaya@1.</p>
        {accounts.length === 0 ? <p className="mt-3 text-sm text-muted">No accounts loaded yet.</p> : null}
        <ul className="mt-3 divide-y divide-line">
          {accounts.map((account) => (
            <li key={account.userId} className="flex items-center justify-between gap-3 py-2 text-sm">
              <span>
                <span className="font-medium">{account.name}</span>
                <span className="mt-0.5 block text-xs text-faint">
                  {account.username} · {account.role === "admin" ? "Admin" : account.role === "closer" ? "Closing" : "Counter"}
                </span>
              </span>
              {account.role !== "admin" ? (
                removeFor === account.userId ? (
                  <span className="flex gap-2">
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() => {
                        void removeEmployeeAccount({ data: account.userId })
                          .then(() => {
                            for (const employee of employees) {
                              if (employee.userId === account.userId) saveEmployee({ ...employee, userId: undefined });
                            }
                            setRemoveFor("");
                            refreshAccounts();
                            setNotice(`${account.name} sign-in removed. The staff record and salary stay.`);
                          })
                          .catch((error: unknown) => setNotice(error instanceof Error ? error.message : "Could not remove that account."));
                      }}
                    >
                      Remove sign-in
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => setRemoveFor("")}>
                      Keep
                    </Button>
                  </span>
                ) : resetFor === account.userId ? (
                  <span className="flex gap-2">
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() => {
                        void resetEmployeePassword({ data: account.userId })
                          .then(() => {
                            setResetFor("");
                            setNotice(`${account.name} can sign in with username ${account.username} and password Akshaya@1.`);
                          })
                          .catch((error: unknown) => setNotice(error instanceof Error ? error.message : "Could not reset that password."));
                      }}
                    >
                      Reset
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => setResetFor("")}>
                      Keep
                    </Button>
                  </span>
                ) : (
                  <span className="flex gap-2">
                    <HoldPassword userId={account.userId} />
                    <Button size="sm" variant="ghost" onClick={() => setResetFor(account.userId)}>
                      Set to Akshaya@1
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => { setResetFor(""); setRemoveFor(account.userId); }}>
                      Remove
                    </Button>
                  </span>
                )
              ) : null}
            </li>
          ))}
        </ul>
      </div>

      <StaffLinks accounts={accounts} employees={employees} saveEmployee={saveEmployee} linkFor={linkFor} setLinkFor={setLinkFor} linkUser={linkUser} setLinkUser={setLinkUser} onLinked={(message) => setNotice(message)} />

      <form
        className="mt-4 grid gap-2 rounded-lg border border-line p-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!staffName.trim() || !staffUsername.trim()) {
            setNotice("Enter the staff name and username.");
            return;
          }
          if (staffPassword.length < 8) {
            setNotice("The password needs at least 8 characters.");
            return;
          }
          void createEmployeeAccount({ data: { name: staffName.trim(), username: staffUsername.trim().toLowerCase(), password: staffPassword } })
            .then(() => {
              setStaffName("");
              setStaffUsername("");
              setStaffPassword("");
              refreshAccounts();
              setNotice("Staff account added.");
            })
            .catch((error: unknown) => setNotice(error instanceof Error ? error.message : "Could not add that account."));
        }}
      >
        <p className="text-sm font-medium">Add a staff login</p>
        <input
          aria-label="Staff name"
          placeholder="Name"
          className="h-11 rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent"
          value={staffName}
          onChange={(event) => setStaffName(event.target.value)}
        />
        <input
          aria-label="Staff username"
          placeholder="Username"
          autoComplete="off"
          className="h-11 rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent"
          value={staffUsername}
          onChange={(event) => setStaffUsername(event.target.value.toLowerCase())}
        />
        <input
          aria-label="Staff account password"
          type="text"
          autoComplete="new-password"
          placeholder="Password, 8 or more characters"
          className="h-11 rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent"
          value={staffPassword}
          onChange={(event) => setStaffPassword(event.target.value)}
        />
        <Button type="submit">Add account</Button>
      </form>

      <form
        className="mt-4 grid gap-2 rounded-lg border border-line p-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!closerName.trim() || !closerUsername.trim()) {
            setNotice("Enter the name and username.");
            return;
          }
          if (closerPassword.length < 8) {
            setNotice("The password needs at least 8 characters.");
            return;
          }
          void createEmployeeAccount({ data: { name: closerName.trim(), username: closerUsername.trim().toLowerCase(), password: closerPassword, role: "closer" } })
            .then(() => {
              setCloserName("");
              setCloserUsername("");
              setCloserPassword("");
              refreshAccounts();
              setNotice("Closing account added.");
            })
            .catch((error: unknown) => setNotice(error instanceof Error ? error.message : "Could not add that account."));
        }}
      >
        <p className="text-sm font-medium">Add a closing login</p>
        <p className="text-xs text-muted">Counter and Closing only. They can count the day. They cannot accept it, or open salary, reports, or settings.</p>
        <input
          aria-label="Closing name"
          placeholder="Name"
          className="h-11 rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent"
          value={closerName}
          onChange={(event) => setCloserName(event.target.value)}
        />
        <input
          aria-label="Closing username"
          placeholder="Username"
          autoComplete="off"
          className="h-11 rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent"
          value={closerUsername}
          onChange={(event) => setCloserUsername(event.target.value.toLowerCase())}
        />
        <input
          aria-label="Closing account password"
          type="text"
          autoComplete="new-password"
          placeholder="Password, 8 or more characters"
          className="h-11 rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent"
          value={closerPassword}
          onChange={(event) => setCloserPassword(event.target.value)}
        />
        <Button type="submit">Add closing account</Button>
      </form>

      <form
        className="mt-4 grid gap-2 rounded-lg border border-line p-3"
        onSubmit={(event) => {
          event.preventDefault();
          const username = adminUsername.trim().toLowerCase();
          if (!username) {
            setNotice("Enter the username.");
            return;
          }
          setSavingName(true);
          void changeAdminUsername({ data: username })
            .then((saved) => {
              setAdminUsername(saved.username);
              refreshAccounts();
              setNotice(`Username changed. Sign in next time as ${saved.username}.`);
            })
            .catch((error: unknown) => setNotice(error instanceof Error ? error.message : "Could not change the username."))
            .finally(() => setSavingName(false));
        }}
      >
        <p className="text-sm font-medium">Admin username</p>
        <p className="text-xs text-muted">Used at sign in, with the admin password. Staff and closing passwords stay as they are.</p>
        <input
          aria-label="Admin username"
          autoComplete="username"
          placeholder="Username"
          className="h-11 rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent"
          value={adminUsername}
          onChange={(event) => setAdminUsername(event.target.value.toLowerCase())}
        />
        <Button type="submit" disabled={savingName}>
          {savingName ? "Saving…" : "Save username"}
        </Button>
      </form>

      <form
        className="mt-4 grid gap-2 rounded-lg border border-line p-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (nextPassword.length < 8) {
            setNotice("The new password needs at least 8 characters.");
            return;
          }
          if (nextPassword !== confirmPassword) {
            setNotice("The new password and the confirmation do not match.");
            return;
          }
          setChanging(true);
          void authClient
            .changePassword({ currentPassword, newPassword: nextPassword, revokeOtherSessions: true })
            .then((changed) => {
              if (changed.error) {
                const message = changed.error.message ?? "";
                setNotice(
                  /invalid password/i.test(message)
                    ? "Current password is wrong."
                    : /not fresh/i.test(message)
                      ? "Sign out, sign in again, then change the password."
                      : message || "Could not change the password.",
                );
                return;
              }
              storeSessionToken(changed.data?.token);
              setCurrentPassword("");
              setNextPassword("");
              setConfirmPassword("");
              setNotice("Password changed. Other devices must sign in with the new password.");
            })
            .catch((error: unknown) => setNotice(error instanceof Error ? error.message : "Could not change the password."))
            .finally(() => setChanging(false));
        }}
      >
        <p className="text-sm font-medium">Admin password</p>
        <p className="text-xs text-muted">Enter the current password, then a new one. Staff passwords stay as they are.</p>
        <input
          aria-label="Current password"
          type="password"
          autoComplete="current-password"
          placeholder="Current password"
          className="h-11 rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent"
          value={currentPassword}
          onChange={(event) => setCurrentPassword(event.target.value)}
        />
        <input
          aria-label="New password"
          type="password"
          autoComplete="new-password"
          placeholder="New password, 8 or more characters"
          className="h-11 rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent"
          value={nextPassword}
          onChange={(event) => setNextPassword(event.target.value)}
        />
        <input
          aria-label="Confirm new password"
          type="password"
          autoComplete="new-password"
          placeholder="Confirm new password"
          className="h-11 rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent"
          value={confirmPassword}
          onChange={(event) => setConfirmPassword(event.target.value)}
        />
        <Button type="submit" disabled={changing}>
          {changing ? "Changing…" : "Change password"}
        </Button>
      </form>
      <ResultDialog result={result} onClose={() => setResult(null)} />
    </Modal>
  );
}

function StaffLinks({
  accounts,
  employees,
  saveEmployee,
  linkFor,
  setLinkFor,
  linkUser,
  setLinkUser,
  onLinked,
}: {
  accounts: { userId: string; role: CentreRole; name: string; username: string }[];
  employees: Employee[];
  saveEmployee: (employee: Employee) => void;
  linkFor: string;
  setLinkFor: (id: string) => void;
  linkUser: string;
  setLinkUser: (id: string) => void;
  onLinked: (message: string) => void;
}) {
  const gaps = staffLoginGaps(employees, accounts);
  const freeLogins = gaps.counterWithoutStaff;
  return (
    <div className="mt-4 rounded-lg border border-line p-3">
      <p className="text-sm font-medium">Staff and sign-in</p>
      <p className="mt-1 text-xs text-muted">Nothing is linked by name. Pick the staff and the sign-in. Admin and closing accounts do not need a staff record.</p>
      {gaps.ambiguousNames.length > 0 ? <p className="mt-2 text-xs text-warn">Same name on more than one staff record: {gaps.ambiguousNames.join(", ")}. Pick by the record, not the name.</p> : null}
      {gaps.adminCloser.length > 0 ? <p className="mt-2 text-xs text-muted">No staff record needed: {gaps.adminCloser.map((account) => `${account.name} (${account.role})`).join(", ")}.</p> : null}
      {gaps.staffWithoutLogin.length === 0 && freeLogins.length === 0 ? <p className="mt-2 text-sm text-muted">Every counter sign-in is linked.</p> : null}
      <ul className="mt-3 divide-y divide-line">
        {gaps.staffWithoutLogin.map((employee) => (
          <li key={employee.id} className="py-2 text-sm">
            <div className="flex items-center justify-between gap-3">
              <span>{employee.name}{employee.active ? "" : " · inactive"} · no sign-in</span>
              <Button size="sm" variant="secondary" onClick={() => { setLinkFor(employee.id); setLinkUser(""); }}>Link</Button>
            </div>
            {linkFor === employee.id ? (
              <div className="mt-2 flex gap-2">
                <select className="h-11 flex-1 rounded-sm border border-line bg-bg px-3 text-sm" value={linkUser} onChange={(event) => setLinkUser(event.target.value)}>
                  <option value="">Choose the sign-in</option>
                  {freeLogins.map((account) => <option key={account.userId} value={account.userId}>{account.name} · {account.username}</option>)}
                </select>
                <Button
                  size="sm"
                  disabled={!linkUser}
                  onClick={() => {
                    const current = employees.find((item) => item.id === employee.id);
                    if (!current || !linkUser) return;
                    saveEmployee({ ...current, userId: linkUser });
                    setLinkFor("");
                    onLinked(`${current.name} is linked. Salary and leave stay on this staff record.`);
                  }}
                >
                  Save link
                </Button>
              </div>
            ) : null}
          </li>
        ))}
        {freeLogins.map((account) => (
          <li key={account.userId} className="py-2 text-sm text-muted">{account.name} · {account.username} · sign-in with no staff record</li>
        ))}
      </ul>
    </div>
  );
}

function HoldPassword({ userId }: { userId: string }) {
  const [holding, setHolding] = useState(false);
  const [password, setPassword] = useState<string | null>(null);
  const down = () => {
    setHolding(true);
    if (password !== null) return;
    void revealStaffPassword({ data: userId })
      .then((found) => setPassword(found.password || ""))
      .catch(() => setPassword(""));
  };
  return (
    <button
      type="button"
      className="min-h-8 max-w-40 truncate rounded-sm px-2 text-sm text-muted hover:bg-surface-2"
      onMouseDown={down}
      onMouseUp={() => setHolding(false)}
      onMouseLeave={() => setHolding(false)}
      onTouchStart={(event) => {
        event.preventDefault();
        down();
      }}
      onTouchEnd={() => setHolding(false)}
    >
      {holding ? (password === null ? "…" : password || "Not saved yet") : "Show"}
    </button>
  );
}
