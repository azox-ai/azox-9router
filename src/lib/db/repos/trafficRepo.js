import { getAdapter } from "../driver.js";
import { getMetaSync, setMetaSync } from "../helpers/metaStore.js";
import { getProviderConnections } from "./connectionsRepo.js";
import { getProviderNodes } from "./nodesRepo.js";

const SINCE_KEY = "requestFailuresSince";
const KEEP_SECONDS = 32 * 86400;

const nowSeconds = () => Math.floor(Date.now() / 1000);

function countingSince(db) {
  const known = Number(getMetaSync(db, SINCE_KEY));
  if (known) return known;
  const now = nowSeconds();
  setMetaSync(db, SINCE_KEY, now);
  return now;
}

/** Adds one failed upstream attempt to its minute. A client that hung up (499) is not a failure. */
export async function recordRequestFailure({ model, provider, connectionId, status } = {}) {
  if (!status?.startsWith("FAILED") || status === "FAILED 499") return;
  try {
    const db = await getAdapter();
    const now = nowSeconds();
    db.transaction(() => {
      countingSince(db);
      db.run(
        `INSERT INTO requestFailures(t, provider, model, connectionId, count) VALUES(?, ?, ?, ?, 1)
         ON CONFLICT(t, provider, model, connectionId) DO UPDATE SET count = count + 1`,
        [now - (now % 60), provider || "", model || "", connectionId || ""],
      );
      db.run("DELETE FROM requestFailures WHERE t < ?", [now - KEEP_SECONDS]);
    });
  } catch (error) {
    console.error("[trafficRepo] could not count a failed request:", error.message);
  }
}

const portalId = (connection) => {
  const id = /^portal-(\d+)$/.exec(connection.providerSpecificData?.portalExternalId || "")?.[1];
  return id ? Number(id) : null;
};

// Codex, Claude and Grok connections are named after the owner's e-mail.
const publicName = (name) => (name && !name.includes("@") ? name : null);

/** Requests and tokens per connection and model, for the Portal traffic page. Times are Unix seconds. */
export async function getPortalTraffic({ from, to, step }) {
  const db = await getAdapter();
  const [connections, nodes] = await Promise.all([getProviderConnections(), getProviderNodes()]);
  const nodeNames = new Map(nodes.map((node) => [node.id, node.name]));
  const iso = (seconds) => new Date(seconds * 1000).toISOString();

  // Cache writes are null unless every request of the bucket recorded them: a part must not pass for the total.
  const cacheWrite = "CASE WHEN json_valid(tokens) THEN json_extract(tokens, '$.cache_creation_input_tokens') END";
  // Drivers bind JS numbers as REAL, which would turn "/" into a fractional division.
  const finished = db.all(
    `SELECT CAST(strftime('%s', timestamp) AS INTEGER) / CAST(? AS INTEGER) * ? AS t, connectionId, provider, model,
       COUNT(*) AS ok, SUM(promptTokens) AS tokensIn, SUM(completionTokens) AS tokensOut,
       SUM(CASE WHEN json_valid(tokens) THEN COALESCE(NULLIF(json_extract(tokens, '$.cached_tokens'), 0),
         json_extract(tokens, '$.cache_read_input_tokens'), 0) ELSE 0 END) AS cached,
       CASE WHEN COUNT(${cacheWrite}) = COUNT(*) THEN SUM(${cacheWrite}) END AS cacheWrite,
       SUM(CASE WHEN json_valid(tokens) THEN json_extract(tokens, '$.reasoning_tokens') END) AS reasoning
     FROM usageHistory WHERE timestamp >= ? AND timestamp < ?
     GROUP BY 1, connectionId, provider, model`,
    [step, step, iso(from), iso(to)],
  );
  const failures = db.all(
    `SELECT t / CAST(? AS INTEGER) * ? AS t, connectionId, provider, model, SUM(count) AS failed
     FROM requestFailures WHERE t >= ? AND t < ?
     GROUP BY 1, connectionId, provider, model`,
    [step, step, from, to],
  );
  const bucket = (row) => ({
    t: row.t, connectionId: row.connectionId || null, provider: row.provider || null, model: row.model || null,
    ok: row.ok || 0, failed: row.failed || 0,
    tokensIn: row.tokensIn || 0, tokensOut: row.tokensOut || 0, cached: row.cached || 0,
    cacheWrite: row.ok ? row.cacheWrite : 0,
    reasoning: row.reasoning ?? null, // what was recorded; many requests record none
    durationMs: 0, // not recorded here
  });

  return {
    accounts: connections.map((connection) => ({
      id: connection.id,
      provider: connection.provider,
      providerName: publicName(nodeNames.get(connection.provider)),
      label: publicName(connection.name),
      authType: connection.authType || null,
      active: connection.isActive,
      portalId: portalId(connection),
    })),
    buckets: [...finished, ...failures].map(bucket),
    failuresSince: countingSince(db),
  };
}
