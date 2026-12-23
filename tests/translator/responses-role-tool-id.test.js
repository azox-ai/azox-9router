// Responses → Chat must keep tool_call_id on items sent with role "tool".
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
});
