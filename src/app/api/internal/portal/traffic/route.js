import { NextResponse } from "next/server";
import { getPortalTraffic } from "@/lib/db/index";
import { hasValidPortalSyncToken } from "@/lib/auth/portalSync";

const STEPS = [60, 3600];
const MAX_RANGE = 86400;

function parseRange(params) {
  const [from, to, step] = ["from", "to", "step"].map((key) => Number(params.get(key)));
  const valid = STEPS.includes(step) && [from, to].every((value) => Number.isSafeInteger(value) && value > 0 && value % step === 0)
    && to > from && to - from <= MAX_RANGE && to <= Date.now() / 1000 + MAX_RANGE;
  return valid ? { from, to, step } : null;
}

export async function GET(request) {
  if (!hasValidPortalSyncToken(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const range = parseRange(new URL(request.url).searchParams);
  if (!range) return NextResponse.json({ error: "Invalid range" }, { status: 400 });
  try {
    return NextResponse.json(await getPortalTraffic(range));
  } catch (error) {
    console.error("[portal-traffic] read failed:", error.message);
    return NextResponse.json({ error: "Could not read traffic" }, { status: 500 });
  }
}
