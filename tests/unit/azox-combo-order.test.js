// AZOX: OmniRoute-style combo ordering against the real SQLite layer.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const originalDataDir = process.env.DATA_DIR;
let tempDir;
let db;

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-combo-order-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  await db.initDb();
});

afterAll(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

const names = async () => (await db.getCombos()).map((c) => c.name);

describe("combo ordering", () => {
  let a, b, web, c;

  it("appends new combos at the end of the order", async () => {
    a = await db.createCombo({ name: "alpha", models: ["x/a"] });
    b = await db.createCombo({ name: "bravo", models: ["x/b"] });
    web = await db.createCombo({ name: "web-search", models: ["s/x"], kind: "webSearch" });
    c = await db.createCombo({ name: "charlie", models: ["x/c"] });
    expect([a.sortOrder, b.sortOrder, web.sortOrder, c.sortOrder]).toEqual([1, 2, 3, 4]);
    expect(await names()).toEqual(["alpha", "bravo", "web-search", "charlie"]);
  });

  it("reorders a subset in place and keeps other combos at their slots", async () => {
    const result = await db.reorderCombos([c.id, a.id, b.id]);
    expect(result).toEqual([c.id, a.id, web.id, b.id]);
    expect(await names()).toEqual(["charlie", "alpha", "web-search", "bravo"]);
    expect((await db.getCombos()).map((x) => x.sortOrder)).toEqual([1, 2, 3, 4]);
  });

  it("order survives updates and a new combo still lands last", async () => {
    await db.updateCombo(a.id, { models: ["x/a", "x/a2"] });
    const d = await db.createCombo({ name: "delta", models: [] });
    expect(d.sortOrder).toBe(5);
    expect(await names()).toEqual(["charlie", "alpha", "web-search", "bravo", "delta"]);
  });

  it("rejects bad input without changing the order", async () => {
    const before = await names();
    for (const bad of [undefined, [], "x", [a.id, a.id], [a.id, 5], ["missing-id"], [a.id, ""]]) {
      await expect(db.reorderCombos(bad)).rejects.toBeInstanceOf(db.ComboReorderError);
    }
    expect(await names()).toEqual(before);
  });

  it("legacy rows with sortOrder 0 keep createdAt order before reordered rows", async () => {
    const order = await names();
    expect(order[0]).toBe("charlie");
    // deleting does not break the sequence
    await db.deleteCombo(b.id);
    await db.reorderCombos([a.id, c.id]);
    expect(await names()).toEqual(["alpha", "charlie", "web-search", "delta"]);
  });
});
