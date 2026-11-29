import { RESPONSES_ITEM, ROLE } from "../schema/index.js";

export class InvalidCodexToolHistoryError extends Error {
  constructor(detail) {
    super(`Invalid Codex tool history: ${detail}. Resend the tool call and its actual output together in input, or start a new turn without the incomplete history`);
    this.name = "InvalidCodexToolHistoryError";
  }
}

const outputTypes = new Map([
  [RESPONSES_ITEM.FUNCTION_CALL, RESPONSES_ITEM.FUNCTION_CALL_OUTPUT],
  [RESPONSES_ITEM.CUSTOM_TOOL_CALL, RESPONSES_ITEM.CUSTOM_TOOL_CALL_OUTPUT],
]);
const clientOutputTypes = new Set(outputTypes.values());

// Codex sets store=false and strips previous_response_id and stored item
// references. The final input must therefore contain both sides of every
// client tool call. Hosted tools and reasoning are not client tool calls.
export function validateCodexToolHistory(input) {
  if (!Array.isArray(input)) return;
  const seen = new Set();
  const pending = new Map();

  function requireNoPending() {
    if (pending.size === 0) return;
    const { index, expected } = pending.values().next().value;
    throw new InvalidCodexToolHistoryError(`input[${index}] is missing a matching ${expected}`);
  }

  for (const [index, item] of input.entries()) {
    const type = item?.type;
    if (item?.role === ROLE.USER && (!type || type === RESPONSES_ITEM.MESSAGE)) {
      requireNoPending();
    }
    const expected = outputTypes.get(type);
    if (!expected && !clientOutputTypes.has(type)) continue;

    const id = item.call_id;
    if (typeof id !== "string" || !id.trim()) {
      throw new InvalidCodexToolHistoryError(`input[${index}] has no call_id`);
    }
    if (expected) {
      if (seen.has(id)) throw new InvalidCodexToolHistoryError(`input[${index}] reuses a call_id`);
      seen.add(id);
      pending.set(id, { index, expected });
    } else {
      if (pending.get(id)?.expected !== type) {
        throw new InvalidCodexToolHistoryError(`input[${index}] has no preceding unmatched call of the same kind (Codex requires full local history)`);
      }
      pending.delete(id);
    }
  }
  requireNoPending();
}
