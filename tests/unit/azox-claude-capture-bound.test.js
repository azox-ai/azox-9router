// AZOX: signature capture stays byte-bounded and never alters or truncates the client stream.
// The bound itself is upstream's THINKING_LIMITS since v0.6.5 (single reader, no tee).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getAdapter } from "../../src/lib/db/driver.js";
import { THINKING_LIMITS } from "../../open-sse/config/runtimeConfig.js";
import { captureClaudeThinking, claudeSignatureMatch } from "../../open-sse/services/claudeThinkingStore.js";

const tempDir = await vi.hoisted(async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-capture-"));
  vi.stubEnv("DATA_DIR", dir);
  vi.stubGlobal("_dbAdapter", undefined);
  return dir;
});
let db;
beforeAll(async () => {
  const { DATA_DIR } = await import("../../src/lib/dataDir.js");
  expect(DATA_DIR).toBe(tempDir);
  db = await getAdapter();
});
afterAll(async () => {
  db?.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  const fs = await import("node:fs");
  fs.rmSync(tempDir, { recursive: true, force: true });
});

const SIG = "Zbounded-capture-signature-0123456789";
const binding = { provider: "claude", model: "claude-opus-5-5", connectionId: "c1", sessionKey: "s1" };
const sse = (events) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
const turn = (...extra) => sse([
  { type: "message_start", message: { id: "m1", model: "claude-opus-5-5" } },
  { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
  ...extra,
  { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: SIG } },
  { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "probe", input: {} } },
  { type: "message_delta", delta: { stop_reason: "tool_use" } },
  { type: "message_stop" },
]);
const capture = (text) => captureClaudeThinking(
  new Response(text, { headers: { "content-type": "text/event-stream" } }), { ...binding }, false,
);
const thinking = (size) => ({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "x".repeat(size) } });

describe("AZOX bounded Claude signature capture", () => {
  beforeEach(() => { db.run("DELETE FROM thinkingCache"); });

  it("captures signatures under the cap and keeps the client body intact", async () => {
    const text = turn();
    expect(await capture(text).text()).toBe(text);
    expect(claudeSignatureMatch(SIG, binding)).toBe(true);
  });

  it.each([
    ["one oversized frame", [thinking(THINKING_LIMITS.frameChars + 1)]],
    ["an oversized stream of small frames", Array.from({ length: 5 }, () => thinking(THINKING_LIMITS.streamChars / 4))],
  ])("skips capture for %s while the client still receives every byte", async (_name, extra) => {
    const text = turn(...extra);
    const received = await capture(text).text();
    expect(received.length).toBe(text.length);
    expect(received === text).toBe(true);
    expect(claudeSignatureMatch(SIG, binding)).toBe(null);
  });
});
