import { afterEach, describe, expect, it, vi } from "vitest";
import { CodexExecutor } from "../../open-sse/executors/codex.js";

const { upstreamFetch } = vi.hoisted(() => ({ upstreamFetch: vi.fn() }));
vi.mock("../../open-sse/utils/proxyFetch.js", async (importOriginal) => ({
  ...(await importOriginal()), proxyAwareFetch: upstreamFetch,
}));

const SYNTHETIC_BLOB = "synthetic-opaque-reasoning-state";

afterEach(() => upstreamFetch.mockReset());

describe("Codex invalid_encrypted_content recovery on the wire", () => {
  it("retries with the same URL, account headers, proxy and session, minus reasoning state", async () => {
    upstreamFetch
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: "invalid_encrypted_content", message: "x" } }), {
        status: 400, headers: { "Content-Type": "application/json" },
      }))
      .mockResolvedValueOnce(new Response("event: response.completed\ndata: {\"type\":\"response.completed\"}\n\n", {
        status: 200, headers: { "Content-Type": "text/event-stream" },
      }));
    const proxyOptions = { strictProxy: true, proxyPoolId: "pool-synthetic" };
    const credentials = { accessToken: "synthetic", connectionId: "conn-synthetic", providerSpecificData: { chatgptAccountId: "acct-synthetic" } };

    const { response } = await new CodexExecutor().execute({
      model: "gpt-5.6-terra",
      body: {
        model: "gpt-5.6-terra",
        _compact: true,
        input: [
          { type: "message", role: "user", content: [{ type: "input_text", text: "first" }] },
          { type: "reasoning", id: "rs_1", summary: [], encrypted_content: SYNTHETIC_BLOB },
          { type: "function_call", call_id: "call_1", name: "lookup", arguments: "{}" },
          { type: "function_call_output", call_id: "call_1", output: "done" },
          { type: "message", role: "user", content: [{ type: "input_text", text: "second" }] },
        ],
        reasoning: { effort: "high" },
      },
      stream: true,
      credentials,
      proxyOptions,
    });

    expect(response.status).toBe(200);
    expect(upstreamFetch).toHaveBeenCalledTimes(2);
    const [[url1, init1, proxy1], [url2, init2, proxy2]] = upstreamFetch.mock.calls;
    expect(url2).toBe(url1);
    expect(proxy2).toEqual(proxy1);
    expect(proxy2).toMatchObject(proxyOptions);
    expect(init2.headers["ChatGPT-Account-ID"]).toBe("acct-synthetic");
    expect(init2.headers.Authorization).toBe(init1.headers.Authorization);
    const first = JSON.parse(init1.body);
    const retry = JSON.parse(init2.body);
    expect(init1.body).toContain(SYNTHETIC_BLOB);
    expect(init2.body).not.toContain(SYNTHETIC_BLOB);
    expect(retry.input.some((item) => item.type === "reasoning")).toBe(false);
    expect(retry.input.map((item) => item.type)).toEqual(["message", "function_call", "function_call_output", "message"]);
    expect(retry.prompt_cache_key).toBe(first.prompt_cache_key);
    expect(retry.include).toEqual(["reasoning.encrypted_content"]);
    expect(retry.store).toBe(false);
  });
});
