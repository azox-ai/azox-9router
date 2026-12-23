import { describe, expect, it } from "vitest";
import { openaiResponsesToOpenAIRequest } from "../../open-sse/translator/request/openai-responses.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { FORMATS } from "../../open-sse/translator/formats.js";

const makeBody = (toolChoice) => ({
  input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "Judge this" }] }],
  tools: [{ type: "function", name: "submit_verdict", parameters: { type: "object", properties: {} } }],
  ...(toolChoice !== undefined ? { tool_choice: toolChoice } : {}),
});

const convert = (toolChoice) =>
  openaiResponsesToOpenAIRequest("deepseek/deepseek-v4.1-flash", makeBody(toolChoice), true, null);

const CHAT_CHOICE = { type: "function", function: { name: "submit_verdict" } };

describe("Responses → Chat tool_choice", () => {
  it("nests a flat function tool_choice under function.name", () => {
    expect(convert({ type: "function", name: "submit_verdict" }).tool_choice).toEqual(CHAT_CHOICE);
  });

  it("sends the Chat shape through the routed openai-responses → openai path", () => {
    const out = translateRequest(
      FORMATS.OPENAI_RESPONSES,
      FORMATS.OPENAI,
      "deepseek/deepseek-v4.1-flash",
      makeBody({ type: "function", name: "submit_verdict" }),
    );
    expect(out.tool_choice).toEqual(CHAT_CHOICE);
  });

  it.each(["auto", "none", "required"])("keeps the string choice %s", (choice) => {
    expect(convert(choice).tool_choice).toBe(choice);
  });

  it("keeps a choice already in Chat shape", () => {
    expect(convert(CHAT_CHOICE).tool_choice).toEqual(CHAT_CHOICE);
  });

  it("does not invent a tool_choice when the client sent none", () => {
    expect(convert(undefined)).not.toHaveProperty("tool_choice");
  });
});
