import { describe, expect, it } from "vitest";
import { filterUsageForFormat } from "../../open-sse/utils/usageTracking.js";
import { FORMATS } from "../../open-sse/translator/formats.js";

describe("Responses usage", () => {
  it("keeps total_tokens, which the Responses usage object requires", () => {
    const usage = { input_tokens: 3, output_tokens: 1, total_tokens: 4 };
    expect(filterUsageForFormat(usage, FORMATS.OPENAI_RESPONSES)).toEqual(usage);
  });

  it("does not leak total_tokens into Claude usage", () => {
    const usage = { input_tokens: 3, output_tokens: 1, total_tokens: 4 };
    expect(filterUsageForFormat(usage, FORMATS.CLAUDE)).toEqual({ input_tokens: 3, output_tokens: 1 });
  });
});
