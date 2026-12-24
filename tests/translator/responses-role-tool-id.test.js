// Responses → Chat must keep tool calls and their result ids when the client sends
// Chat-style history items (role "assistant" with tool_calls, role "tool").
import { describe, it, expect } from "vitest";
import "./registerAll.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { FORMATS } from "../../open-sse/translator/formats.js";

const R2O = (input) =>
  translateRequest(FORMATS.OPENAI_RESPONSES, FORMATS.OPENAI, "m", { input }, true, null, null);

const call = { type: "function_call", call_id: "call_abc", name: "f", arguments: "{}" };

describe("Responses → OpenAI: tool result ids", () => {
  it("keeps tool_call_id of a role tool item", () => {
    const out = R2O([call, { role: "tool", tool_call_id: "call_abc", content: "ok" }]);
    const tools = out.messages.filter((m) => m.role === "tool");
    expect(tools).toHaveLength(1);
    expect(tools[0]).toMatchObject({ tool_call_id: "call_abc", content: "ok" });
  });

  it("still maps function_call_output to one tool message", () => {
    const out = R2O([call, { type: "function_call_output", call_id: "call_abc", output: "ok" }]);
    const tools = out.messages.filter((m) => m.role === "tool");
    expect(tools).toEqual([{ role: "tool", tool_call_id: "call_abc", content: "ok" }]);
  });

  it("does not add tool_call_id to a user message", () => {
    const out = R2O([{ role: "user", tool_call_id: "call_abc", content: "hi" }]);
    expect(out.messages).toEqual([{ role: "user", content: "hi" }]);
  });

  it("falls back to call_id on a role tool item", () => {
    const out = R2O([call, { role: "tool", call_id: "call_abc", content: "ok" }]);
    expect(out.messages.at(-1)).toEqual({ role: "tool", tool_call_id: "call_abc", content: "ok" });
  });

  it("does not invent an id when the item has none", () => {
    const out = R2O([call, { role: "tool", content: "ok" }]);
    expect(out.messages.at(-1)).toEqual({ role: "tool", content: "ok" });
  });
});

describe("Responses → OpenAI: Chat-style assistant tool_calls", () => {
  const user = { role: "user", content: "hi" };
  const chatCall = (id, args = "{}") => ({ id, type: "function", function: { name: "f", arguments: args } });
  const assistant = (...calls) => ({ role: "assistant", content: null, tool_calls: calls });
  const toolResult = (id) => ({ role: "tool", tool_call_id: id, content: "ok" });

  it("keeps tool_calls paired with their results", () => {
    const history = [user, assistant(chatCall("call_1"), chatCall("call_2")), toolResult("call_1"), toolResult("call_2")];
    expect(R2O(history).messages).toEqual(history);
  });

  it("does not mutate the client's items", () => {
    const history = [user, assistant(chatCall("call.1", { a: 1 })), toolResult("call.1")];
    const before = structuredClone(history);
    const out = R2O(history).messages;
    expect(history).toEqual(before);
    expect(out[1].tool_calls[0]).toEqual(chatCall("call1", '{"a":1}'));
    expect(out[2].tool_call_id).toBe("call1");
  });

  it("answers an interrupted call so strict upstreams accept the history", () => {
    const out = R2O([user, assistant(chatCall("call_1")), user]).messages;
    expect(out[2]).toEqual({ role: "tool", tool_call_id: "call_1", content: "" });
    expect(out[3]).toEqual(user);
  });

  it("drops nameless calls and ignores tool_calls on other roles", () => {
    const out = R2O([
      { ...user, tool_calls: [chatCall("call_1")] },
      { role: "assistant", content: "text", tool_calls: [{ id: "x", type: "function", function: { name: " " } }] },
    ]).messages;
    expect(out).toEqual([user, { role: "assistant", content: "text" }]);
  });
});
