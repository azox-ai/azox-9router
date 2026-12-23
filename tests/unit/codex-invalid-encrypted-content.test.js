import { afterEach, describe, expect, it, vi } from "vitest";
import { BaseExecutor } from "../../open-sse/executors/base.js";
import { CodexExecutor } from "../../open-sse/executors/codex.js";

// Native Codex envelope shape (version byte, timestamp, IV, one cipher block, tag); synthetic bytes only.
const SYNTHETIC_BLOB = Buffer.concat([Buffer.from([0x80, 0, 0, 0]), Buffer.alloc(69, 7)]).toString("base64url");

function invalidEncryptedResponse() {
  return new Response(JSON.stringify({
    error: {
      message: "The encrypted content could not be decrypted or parsed.",
      type: "invalid_request_error",
      param: null,
      code: "invalid_encrypted_content",
    },
  }), { status: 400, headers: { "Content-Type": "application/json" } });
}

function otherBadRequest() {
  return new Response(JSON.stringify({
    error: { message: "Invalid input.", type: "invalid_request_error", code: "invalid_value" },
  }), { status: 400, headers: { "Content-Type": "application/json" } });
}

function okSse() {
  return new Response("event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"output\":[]}}\n\n", {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function bodyWithReasoning() {
  return {
    input: [
      { type: "message", role: "user", content: [{ type: "input_text", text: "first" }] },
      { type: "reasoning", summary: [], encrypted_content: SYNTHETIC_BLOB },
      { type: "function_call", call_id: "call_1", name: "lookup", arguments: "{}" },
      { type: "function_call_output", call_id: "call_1", output: "done" },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "answer" }], reasoning_encrypted_content: SYNTHETIC_BLOB },
      { type: "message", role: "user", content: [{ type: "input_text", text: "second" }] },
    ],
    reasoning: { effort: "high" },
  };
}

function mockUpstream(...responses) {
  const seenBodies = [];
  const spy = vi.spyOn(BaseExecutor.prototype, "execute");
  for (const response of responses) {
    spy.mockImplementationOnce(async function (args) {
      const transformedBody = this.transformRequest(args.model, args.body, args.stream, args.credentials);
      seenBodies.push(JSON.parse(JSON.stringify(transformedBody)));
      return { response, url: "https://codex.test/responses", headers: {}, transformedBody };
    });
  }
  return { spy, seenBodies };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Codex invalid_encrypted_content recovery", () => {
  it("retries once without prior reasoning state and returns the retry result", async () => {
    const executor = new CodexExecutor();
    const { spy, seenBodies } = mockUpstream(invalidEncryptedResponse(), okSse());

    const { response } = await executor.execute({ body: bodyWithReasoning(), stream: true, credentials: {} });

    expect(spy).toHaveBeenCalledTimes(2);
    expect(response.status).toBe(200);
    expect(JSON.stringify(seenBodies[0])).toContain(SYNTHETIC_BLOB);
    const retried = seenBodies[1];
    expect(JSON.stringify(retried)).not.toContain(SYNTHETIC_BLOB);
    expect(retried.input.map((item) => item.type)).toEqual([
      "message", "function_call", "function_call_output", "message", "message",
    ]);
    expect(retried.input[1].call_id).toBe("call_1");
    expect(retried.input[2].call_id).toBe("call_1");
    expect(retried.reasoning).toEqual(seenBodies[0].reasoning);
    expect(retried.reasoning.effort).toBe("high");
  });

  it("does not retry a healthy first response", async () => {
    const executor = new CodexExecutor();
    const { spy } = mockUpstream(okSse());

    const { response } = await executor.execute({ body: bodyWithReasoning(), stream: true, credentials: {} });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(200);
  });

  it("returns an unrelated 400 unchanged without retrying", async () => {
    const executor = new CodexExecutor();
    const { spy } = mockUpstream(otherBadRequest());

    const { response } = await executor.execute({ body: bodyWithReasoning(), stream: true, credentials: {} });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: { code: "invalid_value" } });
  });

  it("retries at most once when the sanitized request is rejected again", async () => {
    const executor = new CodexExecutor();
    const { spy } = mockUpstream(invalidEncryptedResponse(), invalidEncryptedResponse());

    const { response } = await executor.execute({ body: bodyWithReasoning(), stream: true, credentials: {} });

    expect(spy).toHaveBeenCalledTimes(2);
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: { code: "invalid_encrypted_content" } });
  });

  it("does not retry when the error body exceeds the inspection limit", async () => {
    const executor = new CodexExecutor();
    const oversized = new Response(JSON.stringify({
      error: { code: "invalid_encrypted_content", message: "x".repeat(17 * 1024) },
    }), { status: 400, headers: { "Content-Type": "application/json" } });
    const { spy } = mockUpstream(oversized);

    const { response } = await executor.execute({ body: bodyWithReasoning(), stream: true, credentials: {} });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: { code: "invalid_encrypted_content" } });
  });

  it("does not retry when the error body stalls", async () => {
    vi.useFakeTimers();
    try {
      const executor = new CodexExecutor();
      const stalled = new Response(new ReadableStream({ start() {} }), {
        status: 400, headers: { "Content-Type": "application/json" },
      });
      const { spy } = mockUpstream(stalled);

      const pending = executor.execute({ body: bodyWithReasoning(), stream: true, credentials: {} });
      await vi.advanceTimersByTimeAsync(2000);
      const { response } = await pending;

      expect(spy).toHaveBeenCalledTimes(1);
      expect(response).toBe(stalled);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not retry when the request carries no reasoning state to drop", async () => {
    const executor = new CodexExecutor();
    const { spy } = mockUpstream(invalidEncryptedResponse());

    const { response } = await executor.execute({
      body: { input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] }] },
      stream: true,
      credentials: {},
    });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(400);
  });
});
