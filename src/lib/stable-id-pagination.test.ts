import assert from "node:assert/strict";
import test from "node:test";
import { collectAllRowsByStableId } from "@/lib/stable-id-pagination";

test("stable id pagination exhausts exact full pages without truncation", async () => {
  const source = Array.from({ length: 6 }, (_, index) => ({
    id: String(index + 1).padStart(3, "0"),
    value: index + 1,
  }));
  const cursors: Array<string | null> = [];
  const rows = await collectAllRowsByStableId({
    pageSize: 3,
    loadPage: async (afterId, pageSize) => {
      cursors.push(afterId);
      return {
        data: source.filter((row) => !afterId || row.id > afterId).slice(0, pageSize),
        error: null,
      };
    },
  });

  assert.deepEqual(rows, source);
  assert.deepEqual(cursors, [null, "003", "006"]);
});

test("stable id pagination rejects duplicate or out-of-order evidence", async () => {
  await assert.rejects(
    collectAllRowsByStableId({
      loadPage: async () => ({ data: [{ id: "b" }, { id: "a" }], error: null }),
    }),
    /invalid id order/
  );
});

test("stable id pagination fails closed on a backing query error", async () => {
  await assert.rejects(
    collectAllRowsByStableId({
      loadPage: async () => ({ data: null, error: new Error("offline") }),
    }),
    /offline/
  );
});
