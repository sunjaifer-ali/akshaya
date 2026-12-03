export const RESTORE_ROW_LIMIT = 20000;

export function assertRestoreLists(file: {
  services?: unknown;
  credits?: unknown;
  advances?: unknown;
  diary?: unknown;
  payouts?: unknown;
}) {
  const lists: [string, unknown][] = [
    ["services", file.services],
    ["credits", file.credits],
    ["advances", file.advances],
    ["payouts", file.payouts],
    ["diary", file.diary],
  ];
  for (const [name, value] of lists) {
    if (value == null) continue;
    if (!Array.isArray(value)) throw new Error(`${name} is not a list. No data was changed.`);
    if (value.length > RESTORE_ROW_LIMIT) {
      throw new Error(`${name} has ${value.length} records, over the 20000 limit. No data was changed.`);
    }
  }
}

export function refuseOversized(name: string, rows: unknown[]) {
  if (rows.length > RESTORE_ROW_LIMIT) {
    throw new Error(`${name} has ${rows.length} records, over the 20000 limit. No data was changed.`);
  }
}
