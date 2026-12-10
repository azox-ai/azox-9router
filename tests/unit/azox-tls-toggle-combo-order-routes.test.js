// AZOX: API contracts for the Claude Code TLS toggle and combo reorder endpoint.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const originalDataDir = process.env.DATA_DIR;
const originalWire = process.env.AZOX_CLAUDE_CODE_TLS_WIRE;
let tempDir;
let db;
let settingsRoute;
let combosRoute;
let reorderRoute;

const jsonReq = (method, body) => new Request("http://localhost/api/x", {
  method,
  headers: { "content-type": "application/json" },
  body: typeof body === "string" ? body : JSON.stringify(body),
});

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-tls-combo-routes-"));
  process.env.DATA_DIR = tempDir;
  delete process.env.AZOX_CLAUDE_CODE_TLS_WIRE;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  await db.initDb();
  settingsRoute = await import("@/app/api/settings/route.js");
  combosRoute = await import("@/app/api/combos/route.js");
  reorderRoute = await import("@/app/api/combos/reorder/route.js");
});

afterAll(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
  if (originalWire === undefined) delete process.env.AZOX_CLAUDE_CODE_TLS_WIRE;
  else process.env.AZOX_CLAUDE_CODE_TLS_WIRE = originalWire;
});

describe("settings: claudeCodeTlsWireEnabled", () => {
  it("GET exposes the env fallback", async () => {
    const res = await settingsRoute.GET();
    const data = await res.json();
    expect(data.claudeCodeTlsWireEnv).toBe(false);
  });

  it("PATCH accepts true/false/null and rejects non-boolean values", async () => {
    for (const value of [true, false, null]) {
      const res = await settingsRoute.PATCH(jsonReq("PATCH", { claudeCodeTlsWireEnabled: value }));
      expect(res.status).toBe(200);
      expect((await db.getSettings()).claudeCodeTlsWireEnabled ?? null).toBe(value);
    }
    for (const value of ["true", 1, 0, {}, []]) {
      const res = await settingsRoute.PATCH(jsonReq("PATCH", { claudeCodeTlsWireEnabled: value }));
      expect(res.status).toBe(400);
    }
    expect((await db.getSettings()).claudeCodeTlsWireEnabled ?? null).toBe(null);
  });
});

describe("POST /api/combos/reorder", () => {
  it("persists the new order and returns the ordered list", async () => {
    for (const name of ["one", "two", "three"]) {
      const res = await combosRoute.POST(jsonReq("POST", { name, models: [] }));
      expect(res.status).toBe(201);
    }
    const ids = Object.fromEntries((await db.getCombos()).map((c) => [c.name, c.id]));
    const res = await reorderRoute.POST(jsonReq("POST", { comboIds: [ids.three, ids.one, ids.two] }));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.combos.map((c) => c.name)).toEqual(["three", "one", "two"]);
    const list = await (await combosRoute.GET()).json();
    expect(list.combos.map((c) => c.name)).toEqual(["three", "one", "two"]);
  });

  it("returns 400 for invalid payloads", async () => {
    const ids = (await db.getCombos()).map((c) => c.id);
    for (const body of ["{not json", {}, { comboIds: [] }, { comboIds: [ids[0], ids[0]] }, { comboIds: ["nope"] }]) {
      const res = await reorderRoute.POST(jsonReq("POST", body));
      expect(res.status).toBe(400);
    }
    const list = await (await combosRoute.GET()).json();
    expect(list.combos.map((c) => c.name)).toEqual(["three", "one", "two"]);
  });
});
