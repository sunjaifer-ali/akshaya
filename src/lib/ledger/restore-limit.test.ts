import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { RESTORE_ROW_LIMIT, assertRestoreLists } from "../restore-limit.ts";

function rows(count: number) {
  return Array.from({ length: count }, (_, index) => ({ id: String(index) }));
}

function restore(file: Parameters<typeof assertRestoreLists>[0], write: () => void) {
  assertRestoreLists(file);
  write();
}

describe("restore row limit", () => {
  it("accepts exactly 20000 records", () => {
    assert.doesNotThrow(() => assertRestoreLists({ services: rows(RESTORE_ROW_LIMIT) }));
  });

  it("rejects 20001 records", () => {
    assert.throws(() => assertRestoreLists({ services: rows(RESTORE_ROW_LIMIT + 1) }), /services has 20001 records/);
  });

  it("rejects the whole restore when one list is oversized", () => {
    let writes = 0;
    assert.throws(
      () => restore({ services: rows(1), credits: rows(RESTORE_ROW_LIMIT + 1), diary: rows(1) }, () => { writes += 1; }),
      /credits has 20001 records/,
    );
    assert.equal(writes, 0);
  });

  it("accepts all five lists within the limit", () => {
    assert.doesNotThrow(() => assertRestoreLists({
      services: rows(2),
      credits: rows(2),
      advances: rows(2),
      payouts: rows(2),
      diary: rows(2),
    }));
  });

  it("allows a missing optional list", () => {
    assert.doesNotThrow(() => assertRestoreLists({ services: rows(1) }));
    assert.doesNotThrow(() => assertRestoreLists({}));
  });

  it("rejects a list that is not an array before any write", () => {
    let writes = 0;
    assert.throws(() => restore({ services: { bad: true } }, () => { writes += 1; }), /services is not a list/);
    assert.equal(writes, 0);
  });

  it("accepts a version 2 file and a version 3 file", () => {
    const lists = { services: rows(1), credits: rows(1), advances: rows(1), diary: rows(1) };
    assert.doesNotThrow(() => assertRestoreLists({ ...lists, version: 2 } as never));
    assert.doesNotThrow(() => assertRestoreLists({ ...lists, version: 3 } as never));
  });

  it("accepts a legacy book-only copy with no counter lists", () => {
    assert.doesNotThrow(() => assertRestoreLists({}));
  });
});
