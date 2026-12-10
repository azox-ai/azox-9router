import { NextResponse } from "next/server";
import { getCombos, reorderCombos, ComboReorderError } from "@/lib/localDb";

export const dynamic = "force-dynamic";

// AZOX: POST /api/combos/reorder { comboIds: string[] } — persist the user-defined
// combo order (OmniRoute-style). Combos not listed keep their positions.
export async function POST(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  try {
    await reorderCombos(body?.comboIds);
    const combos = await getCombos();
    return NextResponse.json({ success: true, combos });
  } catch (error) {
    if (error instanceof ComboReorderError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.log("Error reordering combos:", error);
    return NextResponse.json({ error: "Failed to reorder combos" }, { status: 500 });
  }
}
