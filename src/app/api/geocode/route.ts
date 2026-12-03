// GET /api/geocode?q= — cari lokasi (Open-Meteo Geocoding, tanpa API key, F-8)
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";

export async function GET(req: NextRequest) {
  const a = await requireAuth(req);
  if ("res" in a) return a.res;
  const q = req.nextUrl.searchParams.get("q")?.trim();
  if (!q || q.length < 2) return NextResponse.json({ results: [] });

  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), 8000);
  try {
    const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=id&format=json`, {
      signal: ctrl.signal,
    });
    if (!r.ok) return NextResponse.json({ results: [] });
    const data = await r.json();
    const results = (data.results ?? []).map((x: { id: number; name: string; latitude: number; longitude: number; country?: string; admin1?: string }) => ({
      id: x.id, name: x.name, lat: x.latitude, lon: x.longitude,
      label: [x.name, x.admin1, x.country].filter(Boolean).join(", "),
    }));
    return NextResponse.json({ results });
  } catch {
    return NextResponse.json({ results: [] });
  } finally {
    clearTimeout(to);
  }
}
