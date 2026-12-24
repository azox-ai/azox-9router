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

  it("turns a custom tool choice into the function the custom tool is exposed as", () => {
    const out = openaiResponsesToOpenAIRequest("m", {
      input: "hi",
      tools: [{ type: "custom", name: "apply_patch" }],
      tool_choice: { type: "custom", name: "apply_patch" },
    }, true, null);
    expect(out.tools[0]).toMatchObject({ type: "function", function: { name: "apply_patch" } });
    expect(out.tool_choice).toEqual({ type: "function", function: { name: "apply_patch" } });
  });

  it("leaves hosted and allowed_tools choices alone", () => {
    const allowed = { type: "allowed_tools", mode: "auto", tools: [{ type: "function", name: "submit_verdict" }] };
    expect(convert(allowed).tool_choice).toEqual(allowed);
    expect(convert({ type: "web_search" }).tool_choice).toEqual({ type: "web_search" });
  });
});

describe("Responses → Claude forced tool_choice with thinking", () => {
  const FLAT = { type: "function", name: "submit_verdict" };
  const toClaude = (provider, extra) => translateRequest(
    FORMATS.OPENAI_RESPONSES, FORMATS.CLAUDE, "claude-haiku-5-5",
    { ...makeBody(FLAT), ...extra }, true, null, provider,
  );

  it("falls back to auto for the anthropic API key provider, which rejects the pair", () => {
    const out = toClaude("anthropic", { reasoning: { effort: "high" } });
    expect(out.thinking).toBeTruthy();
    expect(out.tool_choice).toEqual({ type: "auto" });
  });

  it("keeps the forced tool when thinking is off", () => {
    expect(toClaude("anthropic").tool_choice).toEqual({ type: "tool", name: "submit_verdict" });
  });

  it("leaves the claude OAuth provider to its own request finalizer", () => {
    expect(toClaude("claude", { reasoning: { effort: "high" } }).tool_choice).toEqual({ type: "tool", name: "submit_verdict" });
  });
});
