// AZOX: ClaudeExecutor's signature-capture branch is byte-bounded; the client branch is not affected.
import { describe, it, expect, beforeEach } from "vitest";
import { captureSignedThinking } from "../../open-sse/executors/claude.js";
import { clearClaudeThinkingStore, isKnownClaudeSignature } from "../../open-sse/services/claudeThinkingStore.js";

const SIG = "Zbounded-capture-signature-0123456789";
const sse = (events) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
const events = [
  { type: "message_start", message: { id: "m1", model: "claude-opus-5-5" } },
  { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: SIG } },
  { type: "message_stop" },
];
const binding = { provider: "claude", model: "claude-opus-5-5", connectionId: "c1" };
const sseResponse = (text) => new Response(text, { headers: { "content-type": "text/event-stream" } });
const settle = () => new Promise((r) => setTimeout(r, 20));

describe("AZOX bounded Claude signature capture", () => {
  beforeEach(() => clearClaudeThinkingStore());

  it("captures signatures under the cap and keeps the client body intact", async () => {
    const text = sse(events);
    const out = captureSignedThinking(sseResponse(text), binding, false);
    expect(await out.text()).toBe(text);
    await settle();
    expect(isKnownClaudeSignature({ signature: SIG, provider: "claude", model: "claude-opus-5-5" })).toBe(true);
  });

  it("skips capture past the cap while the client still receives every byte", async () => {
    const text = sse(events);
    const out = captureSignedThinking(sseResponse(text), binding, false, 32);
    expect(await out.text()).toBe(text);
    await settle();
    expect(isKnownClaudeSignature({ signature: SIG, provider: "claude", model: "claude-opus-5-5" })).toBe(false);
  });
});
