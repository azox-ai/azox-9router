// /v1/responses without `stream`, or with null, must be handled as non-streaming.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { executeMock } = vi.hoisted(() => ({ executeMock: vi.fn() }));

vi.mock("../../open-sse/executors/index.js", () => ({
  getExecutor: vi.fn(() => ({ execute: executeMock, noAuth: true })),
}));

vi.mock("../../open-sse/utils/requestLogger.js", () => ({
  createRequestLogger: vi.fn(async () => new Proxy({}, {
    get: (_, key) => (key === "then" ? undefined : vi.fn()),
  })),
}));

vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(),
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: vi.fn(async () => {}),
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");

const completion = {
  id: "chatcmpl-1",
  object: "chat.completion",
  created: 1700000000,
  model: "deepseek/deepseek-v4.1-flash",
  choices: [{ index: 0, message: { role: "assistant", content: "hello" }, finish_reason: "stop" }],
  usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
};
const chunk = { ...completion, object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "hello" }, finish_reason: "stop" }] };

const claudeMessage = {
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "claude-opus-5",
  content: [{ type: "text", text: "hello" }, { type: "tool_use", id: "toolu_1", name: "lookup", input: { q: "x" } }],
  stop_reason: "tool_use",
  usage: { input_tokens: 3, output_tokens: 1 },
};

// Like the Anthropic Messages API: JSON unless the body says stream:true.
async function claudeUpstream({ body }) {
  const sse = body.stream === true;
  return {
    response: new Response(sse ? `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { ...claudeMessage, content: [] } })}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n` : JSON.stringify(claudeMessage), {
      status: 200,
      headers: { "Content-Type": sse ? "text/event-stream" : "application/json" },
    }),
    url: "http://upstream.invalid",
    headers: {},
    transformedBody: body,
  };
}

// Like a chat-native upstream: SSE only when the body it receives says stream:true.
async function upstream({ body }) {
  const sse = body.stream === true;
  return {
    response: new Response(sse ? `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n` : JSON.stringify(completion), {
      status: 200,
      headers: { "Content-Type": sse ? "text/event-stream" : "application/json" },
    }),
    url: "http://upstream.invalid",
    headers: {},
    transformedBody: body,
  };
}

function run({ stream, accept, provider = "openrouter", endpoint = "/v1/responses" } = {}) {
  const responses = endpoint === "/v1/responses";
  const body = responses ? { input: "hi" } : { messages: [{ role: "user", content: "hi" }] };
  body.model = "deepseek/deepseek-v4.1-flash";
  if (stream !== undefined) body.stream = stream;
  return handleChatCore({
    body,
    modelInfo: { provider, model: body.model },
    credentials: {},
    clientRawRequest: { endpoint, body, headers: accept ? { accept } : {} },
    connectionId: "test-connection",
    sourceFormatOverride: responses ? "openai-responses" : undefined,
  });
}

const sentStream = () => executeMock.mock.calls[0][0].stream;

describe("/v1/responses with omitted stream", { timeout: 20_000 }, () => {
  beforeEach(() => {
    executeMock.mockReset();
    executeMock.mockImplementation(upstream);
  });

  it("returns a Responses JSON object when stream is omitted", async () => {
    const result = await run();

    expect(result.error).toBeUndefined();
    expect(result.response.status).toBe(200);
    expect(result.response.headers.get("Content-Type")).toContain("application/json");
    const json = await result.response.json();
    expect(json.object).toBe("response");
    expect(json.output.find((item) => item.type === "message").content[0].text).toBe("hello");
    expect(sentStream()).toBe(false);
  });

  it("treats stream=null as omitted and does not send null upstream", async () => {
    const result = await run({ stream: null });

    expect(result.error).toBeUndefined();
    expect(result.response.headers.get("Content-Type")).toContain("application/json");
    expect((await result.response.json()).object).toBe("response");
    expect(sentStream()).toBe(false);
    expect(executeMock.mock.calls[0][0].body).not.toHaveProperty("stream");
  });

  it.each([
    ["omitted", {}],
    ["null", { stream: null }],
  ])("returns a Responses JSON object from a Claude upstream when stream is %s", async (_, options) => {
    executeMock.mockImplementation(claudeUpstream);
    const result = await run({ provider: "claude", ...options });

    expect(result.error).toBeUndefined();
    expect(result.response.headers.get("Content-Type")).toContain("application/json");
    const json = await result.response.json();
    expect(json.object).toBe("response");
    expect(json.output.find((item) => item.type === "message").content[0].text).toBe("hello");
    expect(json.output.find((item) => item.type === "function_call")).toMatchObject({ call_id: "toolu_1", name: "lookup", arguments: '{"q":"x"}' });
    expect(sentStream()).toBe(false);
  });

  it.each([
    ["stream=true", { stream: true }, true],
    ["stream=false", { stream: false }, false],
    ["omitted stream with Accept text/event-stream", { accept: "text/event-stream" }, true],
    ["chat/completions with omitted stream", { endpoint: "/v1/chat/completions" }, true],
    ["chat/completions with stream=null", { endpoint: "/v1/chat/completions", stream: null }, true],
    ["stream=null with Accept text/event-stream", { stream: null, accept: "text/event-stream" }, true],
    ["a forceStream provider with omitted stream", { provider: "openai" }, true],
    ["a Claude upstream with stream=true", { provider: "claude", stream: true }, true],
    ["a Claude upstream with Accept text/event-stream", { provider: "claude", accept: "text/event-stream" }, true],
    ["a Claude upstream on chat/completions with omitted stream", { provider: "claude", endpoint: "/v1/chat/completions" }, true],
    ["a Gemini upstream with omitted stream", { provider: "gemini" }, true],
    ["an Ollama upstream with omitted stream", { provider: "ollama" }, true],
  ])("control: %s is unchanged", async (_, options, expected) => {
    await run(options);

    expect(sentStream()).toBe(expected);
  });
});
