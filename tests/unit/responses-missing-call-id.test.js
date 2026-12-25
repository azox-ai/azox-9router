// Tool results that reach /v1/responses without a call_id: pair them with the only
// waiting call, otherwise keep their content as labelled text.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { claudeExecute, codexFetch } = vi.hoisted(() => ({ claudeExecute: vi.fn(), codexFetch: vi.fn() }));

vi.mock("../../open-sse/executors/index.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getExecutor: (provider) => (provider === "claude" ? { execute: claudeExecute, noAuth: true } : actual.getExecutor(provider)),
  };
});
vi.mock("../../open-sse/utils/proxyFetch.js", async (importOriginal) => ({
  ...(await importOriginal()), proxyAwareFetch: codexFetch,
}));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(),
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: vi.fn(async () => {}),
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");

const LABEL = /tool result without a call ID/i;
const user = { type: "message", role: "user", content: [{ type: "input_text", text: "next" }] };
const call = (call_id, name = "probe") => ({ type: "function_call", call_id, name, arguments: "{}" });
const output = (text, call_id) => ({ type: "function_call_output", ...(call_id === undefined ? {} : { call_id }), output: text });
const chatCall = (id) => ({ role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name: "probe", arguments: "{}" } }] });

const stub = () => new Response('{"error":{"message":"stub upstream"}}', { status: 400, headers: { "Content-Type": "application/json" } });

async function run(provider, input) {
  const body = { model: provider === "claude" ? "claude-opus-5" : "gpt-5.6-terra", input, stream: false };
  const before = structuredClone(input);
  const result = await handleChatCore({
    body,
    modelInfo: { provider, model: body.model },
    credentials: { accessToken: "synthetic", connectionId: "missing-call-id" },
    clientRawRequest: { endpoint: "/v1/responses", body, headers: {} },
    connectionId: "missing-call-id",
    sourceFormatOverride: "openai-responses",
  });
  // A combo reuses the client's items for its next member.
  expect(input).toEqual(before);
  return result;
}

async function sentToClaude(input) {
  await run("claude", input);
  expect(claudeExecute).toHaveBeenCalledTimes(1);
  return claudeExecute.mock.calls[0][0].body.messages;
}

async function sentToCodex(input) {
  await run("codex", input);
  expect(codexFetch).toHaveBeenCalledTimes(1);
  return JSON.parse(codexFetch.mock.calls[0][1].body).input;
}

const blocks = (messages, type) => messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === type);
const items = (input, type) => input.filter((item) => item.type === type);

beforeEach(() => {
  claudeExecute.mockReset();
  claudeExecute.mockImplementation(async ({ body }) => ({ response: stub(), url: "http://upstream.invalid", headers: {}, transformedBody: body }));
  codexFetch.mockReset();
  codexFetch.mockImplementation(async () => stub());
});

describe("a result without call_id and exactly one waiting call", { timeout: 20_000 }, () => {
  it.each([["missing", undefined], ["empty", ""], ["null", null]])("is paired when call_id is %s", async (_, id) => {
    const input = [user, call("call_a"), output("real output", id), user];

    const results = blocks(await sentToClaude(input), "tool_result");
    expect(results).toHaveLength(1);
    expect(results[0].tool_use_id).toBe("call_a");
    expect(items(await sentToCodex(input), "function_call_output")).toEqual([output("real output", "call_a")]);
  });

  it("is paired with the call left over by results that carry an ID", async () => {
    const input = [user, call("call_a"), call("call_b"), output("out a", "call_a"), output("out b"), user];

    expect(blocks(await sentToClaude(input), "tool_result").map((b) => b.tool_use_id)).toEqual(["call_a", "call_b"]);
    expect(items(await sentToCodex(input), "function_call_output")).toEqual([output("out a", "call_a"), output("out b", "call_b")]);
  });

  it("is paired step by step over sequential calls", async () => {
    const input = [user, call("call_a"), output("out a"), call("call_b"), output("out b"), user];

    expect(items(await sentToCodex(input), "function_call_output")).toEqual([output("out a", "call_a"), output("out b", "call_b")]);
  });

  it("is paired with a Chat-style assistant tool call", async () => {
    const results = blocks(await sentToClaude([user, chatCall("call_a"), output("real output"), user]), "tool_result");

    expect(results).toHaveLength(1);
    expect(results[0].tool_use_id).toBe("call_a");
    expect(JSON.stringify(results[0].content)).toContain("real output");
  });

  it("gives both sides one stable ID when the call lost its ID too", async () => {
    const input = [user, call(undefined), output("real output"), user];
    const first = await sentToCodex(input);
    codexFetch.mockClear();
    const second = await sentToCodex(input);

    const id = items(first, "function_call")[0].call_id;
    expect(id).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
    expect(items(first, "function_call_output")).toEqual([output("real output", id)]);
    expect(items(second, "function_call")[0].call_id).toBe(id);
  });
});

describe("a result without call_id and no single waiting call", { timeout: 20_000 }, () => {
  it.each([
    ["the result opens the input", [output("real output"), user]],
    ["only user messages come first", [user, output("real output")]],
    ["the only call has no name", [user, call("call_a", ""), output("real output"), user]],
    ["the call was already answered", [user, call("call_a"), output("out a", "call_a"), output("real output"), user]],
    ["a role tool item has no ID", [user, { role: "tool", content: "real output" }, user]],
  ])("reaches Claude as labelled text when %s", async (_, input) => {
    const messages = await sentToClaude(input);

    const text = blocks(messages, "text").map((b) => b.text).find((t) => t.includes("real output"));
    expect(text).toMatch(LABEL);
    expect(blocks(messages, "tool_result").every((b) => b.tool_use_id)).toBe(true);
    expect(messages.some((m) => m.role === "tool")).toBe(false);
  });

  it("reaches Codex as labelled user text", async () => {
    const input = await sentToCodex([user, output("real output"), user]);

    expect(items(input, "function_call_output")).toEqual([]);
    const text = input.flatMap((item) => item.content || []).map((c) => c.text).find((t) => t.includes("real output"));
    expect(text).toMatch(LABEL);
  });

  it("does not split a call from the results that carry an ID", async () => {
    const input = await sentToCodex([user, call("call_a"), call("call_b"), output("stray"), output("out a", "call_a"), output("out b", "call_b"), user]);

    expect(input.map((item) => item.type)).toEqual(["message", "function_call", "function_call", "function_call_output", "function_call_output", "message", "message"]);
    expect(JSON.stringify(input[5])).toContain("stray");
  });

  it("keeps an image returned by the tool", async () => {
    const image = { type: "input_image", image_url: "data:image/png;base64,iVBORw0KGgo=" };
    const input = await sentToCodex([user, output([{ type: "input_text", text: "shot" }, image]), user]);

    expect(input.flatMap((item) => item.content || [])).toEqual(expect.arrayContaining([expect.objectContaining(image)]));
  });
});

describe("history that must still be rejected or stay unchanged", { timeout: 20_000 }, () => {
  it("does not guess between two waiting calls", async () => {
    const result = await run("codex", [user, call("call_a"), call("call_b"), output("x"), output("y"), user]);

    expect(result.status).toBe(400);
    expect(await result.response.text()).toMatch(/Invalid Codex tool history/);
    expect(codexFetch).not.toHaveBeenCalled();
  });

  it("does not pair across a user message", async () => {
    const result = await run("codex", [call("call_a"), user, output("late")]);

    expect(result.status).toBe(400);
    expect(codexFetch).not.toHaveBeenCalled();
  });

  it("does not repair an ID that matches no call", async () => {
    const result = await run("codex", [user, call("call_a"), output("x", "call_other"), user]);

    expect(result.status).toBe(400);
    expect(codexFetch).not.toHaveBeenCalled();
  });

  it("leaves complete history untouched", async () => {
    const input = [user, call("call_a"), output("out a", "call_a"), user];

    expect(await sentToCodex(input)).toEqual(input);
  });
});
