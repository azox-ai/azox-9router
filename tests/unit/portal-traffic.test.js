import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ NextResponse: { json: (body, init) => Response.json(body, init) } }));

const saved = { DATA_DIR: process.env.DATA_DIR, PORTAL_SYNC_TOKEN: process.env.PORTAL_SYNC_TOKEN };
let dir;
let db;
let usage;
let GET;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-traffic-"));
  process.env.DATA_DIR = dir;
  process.env.PORTAL_SYNC_TOKEN = "service-secret";
  delete global._dbAdapter;
  vi.resetModules();
  db = await (await import("@/lib/db/driver.js")).getAdapter();
  usage = await import("@/lib/db/repos/usageRepo.js");
  ({ GET } = await import("@/app/api/internal/portal/traffic/route.js"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  try { global._dbAdapter?.instance?.close?.(); } catch {}
  delete global._dbAdapter;
  fs.rmSync(dir, { recursive: true, force: true });
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const T = Date.UTC(2026, 11, 29, 3, 0) / 1000;
const iso = (t) => new Date(t * 1000).toISOString();
const get = (query, token = "service-secret") => GET(new Request(
  `http://localhost/api/internal/portal/traffic?${query}`, { headers: { authorization: `Bearer ${token}` } }));
const read = async (from, to, step = 60) => (await get(`from=${from}&to=${to}&step=${step}`)).json();

function addConnection(id, provider, name, extra = {}, isActive = 1) {
  db.run(`INSERT INTO providerConnections(id, provider, authType, name, email, isActive, data, createdAt, updatedAt)
    VALUES(?, ?, 'oauth', ?, ?, ?, ?, ?, ?)`, [id, provider, name, "owner@example.com", isActive, JSON.stringify(extra), iso(T), iso(T)]);
}

function addUsage(t, connectionId, tokens, model = "gpt-test") {
  db.run(`INSERT INTO usageHistory(timestamp, provider, model, connectionId, apiKey, promptTokens, completionTokens, status, tokens)
    VALUES(?, 'codex', ?, ?, 'sk-secret-key', 100, 10, 'ok', ?)`, [iso(t), model, connectionId, tokens]);
}

it("rejects a missing or wrong service token", async () => {
  expect((await get(`from=${T}&to=${T + 60}&step=60`, "wrong")).status).toBe(401);
  delete process.env.PORTAL_SYNC_TOKEN;
  expect((await get(`from=${T}&to=${T + 60}&step=60`)).status).toBe(401);
});

it.each([
  "", `from=${T}&to=${T}&step=60`, `from=${T}&to=${T + 60}&step=61`, `from=${T + 1}&to=${T + 60}&step=60`,
  `from=${T}&to=${T + 2 * 86400}&step=3600`, `from=abc&to=${T}&step=60`, `from=-60&to=0&step=60`,
])("rejects the range %s", async (query) => {
  expect((await get(query)).status).toBe(400);
});

it("sums successful requests per connection, model and step", async () => {
  addUsage(T - 1, "c1", null);
  addUsage(T, "c1", '{"cached_tokens":40,"cache_creation_input_tokens":0,"reasoning_tokens":6}');
  addUsage(T + 59, "c1", '{"cache_read_input_tokens":5,"cache_creation_input_tokens":30}');
  addUsage(T + 60, "c1", "not json");
  addUsage(T + 60, null, null, "other");
  addUsage(T + 120, "c1", null);
  const { buckets } = await read(T, T + 120);
  expect(buckets).toHaveLength(3);
  expect(buckets).toEqual(expect.arrayContaining([
    { t: T, connectionId: "c1", provider: "codex", model: "gpt-test", ok: 2, failed: 0, tokensIn: 200, tokensOut: 20, cached: 45, cacheWrite: 30, reasoning: 6, durationMs: 0 },
    { t: T + 60, connectionId: "c1", provider: "codex", model: "gpt-test", ok: 1, failed: 0, tokensIn: 100, tokensOut: 10, cached: 0, cacheWrite: null, reasoning: null, durationMs: 0 },
    { t: T + 60, connectionId: null, provider: "codex", model: "other", ok: 1, failed: 0, tokensIn: 100, tokensOut: 10, cached: 0, cacheWrite: null, reasoning: null, durationMs: 0 },
  ]));
  expect((await read(T, T + 3600, 3600)).buckets).toHaveLength(2);
});

it("does not report cache writes when one request of the bucket has none recorded", async () => {
  addUsage(T, "c1", '{"cache_creation_input_tokens":30}');
  addUsage(T + 1, "c1", '{"cached_tokens":4}');
  expect((await read(T, T + 60)).buckets).toEqual([expect.objectContaining({ ok: 2, cached: 4, cacheWrite: null })]);
});

it("counts upstream failures but not cancelled, pending or finished requests", async () => {
  vi.useFakeTimers({ now: T * 1000, toFake: ["Date"] });
  const log = (status, connectionId = "c1") =>
    usage.appendRequestLog({ model: "gpt-test", provider: "codex", connectionId, status });
  for (const status of ["PENDING", "FAILED 502", "FAILED 429", "FAILED incomplete", "FAILED 499", "200 OK", "INCOMPLETE 200"]) await log(status);
  await log("FAILED 502", null);
  await usage.appendRequestLog();
  const { buckets, failuresSince } = await read(T, T + 60);
  expect(buckets).toHaveLength(2);
  expect(buckets).toEqual(expect.arrayContaining([
    expect.objectContaining({ t: T, connectionId: "c1", ok: 0, failed: 3, tokensIn: 0, cacheWrite: 0 }),
    expect.objectContaining({ t: T, connectionId: null, ok: 0, failed: 1 }),
  ]));
  expect(failuresSince).toBe(T);
});

it("keeps the time failure counting began and drops failures older than 32 days", async () => {
  vi.useFakeTimers({ now: T * 1000, toFake: ["Date"] });
  expect((await read(T, T + 60)).failuresSince).toBe(T);
  const fail = () => usage.appendRequestLog({ model: "m", provider: "p", connectionId: "c", status: "FAILED 500" });
  await fail();
  vi.setSystemTime((T + 33 * 86400) * 1000);
  await fail();
  const later = await read(T, T + 60);
  expect(later.failuresSince).toBe(T);
  expect(later.buckets).toEqual([]);
});

it("never lets a counting error reach the request", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  db.exec("DROP TABLE requestFailures");
  await expect(usage.appendRequestLog({ model: "m", provider: "p", status: "FAILED 502" })).resolves.toBeUndefined();
  const response = await get(`from=${T}&to=${T + 60}&step=60`);
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({ error: "Could not read traffic" });
});

it("lists every connection without e-mails, keys or credentials", async () => {
  addConnection("c1", "codex", "owner@example.com", { accessToken: "sk-secret-token", providerSpecificData: { portalExternalId: "portal-3" } });
  addConnection("c2", "openai-compatible-chat-1", "Team key", { apiKey: "sk-secret-key" }, 0);
  db.run("INSERT INTO providerNodes(id, type, name, data, createdAt, updatedAt) VALUES('openai-compatible-chat-1', 'openai-compatible', 'GreenNode', '{}', '', '')");
  addUsage(T, "c1", null);
  const body = await read(T, T + 60);
  expect(body.accounts).toEqual(expect.arrayContaining([
    { id: "c1", provider: "codex", providerName: null, label: null, authType: "oauth", active: true, portalId: 3 },
    { id: "c2", provider: "openai-compatible-chat-1", providerName: "GreenNode", label: "Team key", authType: "oauth", active: false, portalId: null },
  ]));
  expect(JSON.stringify(body)).not.toMatch(/@|secret/);
});
