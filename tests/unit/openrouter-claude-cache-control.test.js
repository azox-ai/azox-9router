// Claude on OpenRouter caches only where a request carries cache_control. Dropping the
// markers bills every token of a repeated prompt as fresh input.
import { describe, it, expect } from "vitest";
import { translateRequest } from "../../open-sse/translator/index.js";
import { FORMATS } from "../../open-sse/translator/formats.js";

const MARK = { type: "ephemeral" };
const CLAUDE = "anthropic/claude-sonnet-5.6";

const translate = (messages, { model = CLAUDE, provider = "openrouter", source = FORMATS.OPENAI, extra = {} } = {}) =>
  translateRequest(source, FORMATS.OPENAI, model, { model, messages, ...extra }, true, {}, provider);

const blocks = () => [
  { role: "system", content: [{ type: "text", text: "rules", cache_control: MARK }] },
  {
    role: "user",
    content: [
      { type: "text", text: "look" },
      { type: "image_url", image_url: { url: "data:image/png;base64,AA==" }, cache_control: MARK },
    ],
  },
];

describe("cache_control for Claude on OpenRouter", () => {
  it("keeps markers on system, text and image blocks", () => {
    const { messages } = translate(blocks());
    expect(messages[0].content).toEqual([{ type: "text", text: "rules", cache_control: MARK }]);
    expect(messages[1].content[0].cache_control).toBeUndefined();
    expect(messages[1].content[1].cache_control).toEqual(MARK);
  });

  it("moves a message-level marker on string content onto a text block", () => {
    const { messages } = translate([
      { role: "system", content: "rules", cache_control: MARK },
      { role: "user", content: "hi" },
    ]);
    expect(messages).toEqual([
      { role: "system", content: [{ type: "text", text: "rules", cache_control: MARK }] },
      { role: "user", content: "hi" },
    ]);
  });

  it("still drops a blank message that carries a marker", () => {
    const { messages } = translate([
      { role: "system", content: "  ", cache_control: MARK },
      { role: "user", content: "hi" },
    ]);
    expect(messages).toEqual([{ role: "user", content: "hi" }]);
  });

  it("keeps markers sent by an Anthropic-format client", () => {
    const { messages } = translate([{ role: "user", content: [{ type: "text", text: "hi", cache_control: MARK }] }], {
      source: FORMATS.CLAUDE,
      extra: { system: [{ type: "text", text: "rules", cache_control: MARK }], max_tokens: 10 },
    });
    expect(JSON.stringify(messages[0])).toContain("cache_control");
    expect(JSON.stringify(messages[1])).toContain("cache_control");
  });

  it("leaves other OpenRouter models and other providers as they were", () => {
    for (const opts of [{ model: "openai/gpt-5.6" }, { model: "deepseek/claude-like" }, { provider: "openai" }]) {
      expect(JSON.stringify(translate(blocks(), opts).messages)).not.toContain("cache_control");
    }
  });
});
