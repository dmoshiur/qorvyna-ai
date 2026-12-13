import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Return only public provider availability; never return provider credentials. */
export async function GET() {
  const base = process.env.QORVYNA_SUPABASE_AUTH_URL?.trim().replace(/\/+$/, "");
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  if (!base || !key) {
    return NextResponse.json({ google: false, github: false }, { headers: { "Cache-Control": "no-store" } });
  }

  try {
    const response = await fetch(`${base}/settings`, {
      headers: { apikey: key },
      cache: "no-store",
      signal: AbortSignal.timeout(2500),
    });
    if (!response.ok) throw new Error("AUTH_PROVIDER_SETTINGS_UNAVAILABLE");
    const settings = await response.json() as { external?: { google?: boolean; github?: boolean } };
    return NextResponse.json(
      { google: settings.external?.google === true, github: settings.external?.github === true },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return NextResponse.json({ google: false, github: false }, { headers: { "Cache-Control": "no-store" } });
  }
}
