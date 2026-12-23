import { beforeEach, describe, expect, it, vi } from "vitest";
import "../translator/registerAll.js";
import { CodexExecutor } from "../../open-sse/executors/codex.js";
import { handleChatCore } from "../../open-sse/handlers/chatCore.js";

const { upstreamFetch } = vi.hoisted(() => ({ upstreamFetch: vi.fn() }));
vi.mock("../../open-sse/utils/proxyFetch.js", async (importOriginal) => ({
  ...(await importOriginal()), proxyAwareFetch: upstreamFetch,
}));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(), appendRequestLog: vi.fn(async () => {}), saveRequestDetail: vi.fn(async () => {}),
}));

const model = "gpt-5.6-terra";
const credentials = () => ({ accessToken: "synthetic", connectionId: "tool-history-test" });
const call = (call_id) => ({ type: "function_call", call_id, name: "probe", arguments: "{}" });
const result = (call_id, output = "real output") => ({ type: "function_call_output", call_id, output });
const customCall = (call_id) => ({ type: "custom_tool_call", call_id, name: "patch", input: "fixture" });
const customResult = (call_id) => ({ type: "custom_tool_call_output", call_id, output: "real custom output" });
const user = { role: "user", content: "next" };
const chatCall = (id) => ({ id, type: "function", function: { name: "probe", arguments: "{}" } });
const chatResult = (id) => ({ role: "tool", tool_call_id: id, content: `actual ${id}` });
const chat = (...messages) => ({ messages });
const assistant = (...ids) => ({ role: "assistant", content: null, tool_calls: ids.map(chatCall) });
const claudeUser = { role: "user", content: [{ type: "text", text: "next" }] };
const claudeCall = { role: "assistant", content: [{ type: "tool_use", id: "a", name: "probe", input: {} }] };

function transform(body) {
  return new CodexExecutor().transformRequest(model, structuredClone(body), true, credentials());
}

function runCore(body, { native = false, stream = false, format = "openai" } = {}) {
  return handleChatCore({
    body: { ...structuredClone(body), stream },
    modelInfo: { provider: "codex", model }, credentials: credentials(),
    sourceFormatOverride: native ? "openai-responses" : format,
    ...(native ? { clientRawRequest: { headers: { "user-agent": "codex_cli_rs/0.155.0" }, body } } : {}),
  });
}

beforeEach(() => upstreamFetch.mockReset());

describe("Codex final wire tool history", () => {
  it("retains function/custom output contents, explicit empty output and parallel order", () => {
    const input = [user, call("a"), customCall("b"), result("a", ""), customResult("b"), user];
    expect(transform({ input }).input).toEqual(input);
  });

  it("leaves non-client tool items, reasoning and text-only input alone", () => {
    // Native Codex envelope shape; the reasoning store drops anything else before the wire.
    const encrypted_content = Buffer.concat([Buffer.from([0x80, 0, 0, 0]), Buffer.alloc(69, 7)]).toString("base64url");
    const input = [{ type: "reasoning", summary: [], encrypted_content }, { type: "web_search_call", id: "ws_test" }, user];
    expect(transform({ input }).input).toEqual(input);
    expect(transform({ input: "plain text" }).input).toHaveLength(1);
  });

  it("accepts complete local history when a continuation ID is stripped", () => {
    const outbound = transform({ previous_response_id: "resp_fixture", input: [call("a"), result("a")] });
    expect(outbound).not.toHaveProperty("previous_response_id");
    expect(outbound.input).toEqual([call("a"), result("a")]);
  });

  it.each([
    ["incomplete parallel", [call("a"), call("b"), result("a"), user], /input\[1\].*missing.*function_call_output/],
    ["trailing function", [user, call("a")], /missing.*function_call_output/],
    ["trailing custom", [user, customCall("a")], /missing.*custom_tool_call_output/],
    ["orphan", [result("a")], /no preceding unmatched call/],
    ["output before call", [result("a"), call("a")], /no preceding unmatched call/],
    ["duplicate call ID", [call("a"), call("a"), result("a")], /reuses a call_id/],
    ["duplicate output", [call("a"), result("a"), result("a")], /no preceding unmatched call/],
    ["wrong output type", [customCall("a"), result("a")], /same kind/],
    ["missing ID", [{ ...call("a"), call_id: "" }], /has no call_id/],
    ["wrong user turn", [call("a"), user, result("a")], /missing.*function_call_output/],
  ])("rejects %s", (_label, input, message) => {
    expect(() => transform({ input })).toThrow(message);
  });

  it("rejects a continuation that relies on a stripped stored call", () => {
    expect(() => transform({ previous_response_id: "resp_fixture", input: [{ type: "item_reference", id: "fc_fixture" }, result("a")] }))
      .toThrow(/requires full local history/);
  });
});

describe("request boundary before upstream dispatch", () => {
  it.each([
    ["Chat history with no next result", chat(assistant("a"), user), { stream: false }],
    ["Chat history with partial parallel results", chat(assistant("a", "b"), chatResult("a"), user), { stream: true }],
    ["Chat history missing the last output", chat(user, assistant("a")), { stream: false }],
    ["Claude history missing a result", { messages: [claudeCall, claudeUser], max_tokens: 100 }, { format: "claude" }],
    ["native Responses orphan", { input: [result("a")] }, { native: true, stream: true }],
  ])("locally returns 400 for %s", async (_label, body, options) => {
    const response = await runCore(body, options);
    expect(response.status).toBe(400);
    expect(await response.response.text()).toMatch(/Invalid Codex tool history/);
    expect(upstreamFetch).not.toHaveBeenCalled();
  });

  it.each([
    ["Chat", chat(assistant("a", "b"), chatResult("a"), chatResult("b"), user), {}, ["actual a", "actual b"]],
    ["native Responses", { input: [call("a"), result("a"), user] }, { native: true }, ["real output"]],
    ["Claude", { messages: [claudeCall, { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "actual a" }] }], max_tokens: 100 }, { format: "claude" }, ["actual a"]],
  ])("dispatches %s history with the real output intact", async (_label, body, options, outputs) => {
    upstreamFetch.mockResolvedValueOnce(new Response('{"error":{"message":"stub upstream"}}', { status: 400 }));
    await runCore(body, options);
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
    const sent = JSON.parse(upstreamFetch.mock.calls[0][1].body);
    expect(sent.input.filter((item) => item.type === "function_call_output").map((item) => item.output)).toEqual(outputs);
  });
});
