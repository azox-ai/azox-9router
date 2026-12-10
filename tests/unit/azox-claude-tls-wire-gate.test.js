// AZOX: the upstream Claude Code TLS wire is opt-in (AZOX_CLAUDE_CODE_TLS_WIRE=1).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const isClaudeTlsReady = vi.fn(() => true);

vi.mock("open-sse/services/claudeTlsClient.js", () => ({
  claudeTlsFetch: vi.fn(),
  isClaudeTlsReady,
  isClaudeTlsCertError: vi.fn(() => false),
  disableClaudeTls: vi.fn(),
}));

describe("AZOX Claude Code TLS wire gate", () => {
  const original = process.env.AZOX_CLAUDE_CODE_TLS_WIRE;
  let DefaultExecutor;
  let isAzoxClaudeCodeTlsWireEnabled;

  beforeEach(async () => {
    isClaudeTlsReady.mockClear();
    ({ DefaultExecutor } = await import("open-sse/executors/default.js"));
    ({ isAzoxClaudeCodeTlsWireEnabled } = await import("open-sse/config/runtimeConfig.js"));
  });

  afterEach(() => {
    if (original === undefined) delete process.env.AZOX_CLAUDE_CODE_TLS_WIRE;
    else process.env.AZOX_CLAUDE_CODE_TLS_WIRE = original;
  });

  it("is off by default and never warms wreq-js for Claude", () => {
    delete process.env.AZOX_CLAUDE_CODE_TLS_WIRE;
    const executor = new DefaultExecutor("claude");
    expect(executor.usesClaudeCodeWire({ model: "claude-sonnet-5-5", stream: true, credentials: { accessToken: "t" } })).toBe(false);
    expect(isClaudeTlsReady).not.toHaveBeenCalled();
  });

  it("only exact value 1 enables the wire", () => {
    for (const value of ["", "0", "true", "yes", " 2 "]) {
      expect(isAzoxClaudeCodeTlsWireEnabled({ AZOX_CLAUDE_CODE_TLS_WIRE: value })).toBe(false);
    }
    expect(isAzoxClaudeCodeTlsWireEnabled({ AZOX_CLAUDE_CODE_TLS_WIRE: "1" })).toBe(true);
    expect(isAzoxClaudeCodeTlsWireEnabled({ AZOX_CLAUDE_CODE_TLS_WIRE: " 1 " })).toBe(true);
    expect(isAzoxClaudeCodeTlsWireEnabled({})).toBe(false);
  });

  it("opt-in restores upstream behavior for first-party Anthropic", () => {
    process.env.AZOX_CLAUDE_CODE_TLS_WIRE = "1";
    const executor = new DefaultExecutor("claude");
    expect(executor.usesClaudeCodeWire({ model: "claude-sonnet-5-5", stream: true, credentials: { accessToken: "t" } })).toBe(true);
    expect(isClaudeTlsReady).toHaveBeenCalledTimes(1);
  });

  it("opt-in still skips non-Claude providers", () => {
    process.env.AZOX_CLAUDE_CODE_TLS_WIRE = "1";
    const executor = new DefaultExecutor("openai");
    expect(executor.usesClaudeCodeWire({ model: "gpt-5", stream: true, credentials: { apiKey: "k" } })).toBe(false);
    expect(isClaudeTlsReady).not.toHaveBeenCalled();
  });

  it("dashboard setting wins over env when boolean; null/undefined falls back to env", () => {
    expect(isAzoxClaudeCodeTlsWireEnabled({ AZOX_CLAUDE_CODE_TLS_WIRE: "1" }, false)).toBe(false);
    expect(isAzoxClaudeCodeTlsWireEnabled({}, true)).toBe(true);
    expect(isAzoxClaudeCodeTlsWireEnabled({ AZOX_CLAUDE_CODE_TLS_WIRE: "1" }, undefined)).toBe(true);
    expect(isAzoxClaudeCodeTlsWireEnabled({ AZOX_CLAUDE_CODE_TLS_WIRE: "1" }, null)).toBe(true);
    expect(isAzoxClaudeCodeTlsWireEnabled({}, "true")).toBe(false);
  });

  it("per-request claudeCodeTlsWire=true enables the wire with env unset", () => {
    delete process.env.AZOX_CLAUDE_CODE_TLS_WIRE;
    const executor = new DefaultExecutor("claude");
    expect(executor.usesClaudeCodeWire({ model: "claude-sonnet-5-5", stream: true, credentials: { accessToken: "t" }, claudeCodeTlsWire: true })).toBe(true);
    expect(isClaudeTlsReady).toHaveBeenCalledTimes(1);
  });

  it("per-request claudeCodeTlsWire=false disables the wire even when env opts in", () => {
    process.env.AZOX_CLAUDE_CODE_TLS_WIRE = "1";
    const executor = new DefaultExecutor("claude");
    expect(executor.usesClaudeCodeWire({ model: "claude-sonnet-5-5", stream: true, credentials: { accessToken: "t" }, claudeCodeTlsWire: false })).toBe(false);
    expect(isClaudeTlsReady).not.toHaveBeenCalled();
  });

  it("toggle never enables the wire for non-Claude providers", () => {
    delete process.env.AZOX_CLAUDE_CODE_TLS_WIRE;
    const executor = new DefaultExecutor("openai");
    expect(executor.usesClaudeCodeWire({ model: "gpt-5", stream: true, credentials: { apiKey: "k" }, claudeCodeTlsWire: true })).toBe(false);
  });
});
