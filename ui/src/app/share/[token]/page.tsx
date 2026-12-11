"use client";
// C3 Status Share Link — halaman PUBLIK baca-saja (tanpa login).
// Segarkan otomatis tiap 30 detik. Tidak ada menu/aksi tulis apa pun.
import { useEffect, useState } from "react";
import { BearLogo } from "@/components/polarbear/chrome";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { pbGet, fmtKwh, fmtClock, timeAgo } from "@/lib/pb";

type ShareData = {
  share: boolean;
  device: { id: string; name: string; status: string; lastSeenAt: string | null };
  latest: { ts: string; pvW: number; loadW: number; battW: number; soc: number; gridW: number; tempC: number } | null;
  today: { pvKwh: number; loadKwh: number; hematKwh: number } | null;
  hourly24: { hour: string; pvKwh: number; loadKwh: number }[];
  generatedAt: string;
};

export default function SharePage({ params }: { params: Promise<{ token: string }> }) {
  const [token, setToken] = useState<string | null>(null);
  const [data, setData] = useState<ShareData | null>(null);
  const [dead, setDead] = useState<string | null>(null);

  useEffect(() => {
    // Next.js: params async
    let alive = true;
    Promise.resolve(params).then((p) => alive && setToken(p.token)).catch(() => {});
    return () => { alive = false; };
  }, [params]);

  useEffect(() => {
    if (!token) return;
    let alive = true;
    const load = () => {
      pbGet<ShareData>(`/api/share/${token}`)
        .then((d) => { if (alive) { setData(d); setDead(null); } })
        .catch((e) => { if (alive) setDead((e as { status?: number }).status === 410 ? "revoked" : "not_found"); });
    };
    load();
    const iv = setInterval(load, 30000);
    return () => { alive = false; clearInterval(iv); };
  }, [token]);

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border px-4 py-3 flex items-center gap-2">
        <BearLogo size={22} />
        <span className="font-semibold tracking-tight text-sm">PolarBear</span>
        <span className="ml-auto rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">baca-saja</span>
      </header>
      <main className="mx-auto max-w-3xl p-4 md:p-8 space-y-4">
        {dead && (
          <Card><CardContent className="p-10 text-center text-sm text-muted-foreground">
            {dead === "revoked"
              ? "Tautan ini sudah dicabut atau kedaluwarsa."
              : "Tautan tidak ditemukan."}
          </CardContent></Card>
        )}
        {!dead && !data && (
          <div className="space-y-4">
            <Skeleton className="h-8 w-56 rounded-xl" />
            <Skeleton className="h-[380px] rounded-xl" />
            <div className="grid gap-3 sm:grid-cols-3">
              {[...Array(3)].map((_, i) => <Skeleton key={i} className="h-24 rounded-xl" />)}
            </div>
          </div>
        )}
        {!dead && data && (
          <>
            <div className="flex items-center justify-between">
              <div>
                <h1 className="text-xl font-bold tracking-tight">{data.device.name}</h1>
                <p className="text-xs text-muted-foreground">
                  {data.device.status === "online" ? "Online — data terakhir " : "Offline — data terakhir "}
                  {timeAgo(data.device.lastSeenAt)}
                </p>
              </div>
              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <span className={`h-2 w-2 rounded-full ${data.device.status === "online" ? "bg-foreground" : "bg-muted-foreground/40"}`} />
                diperbarui {fmtClock(data.generatedAt)} · 30 dtk
              </div>
            </div>

            <div className="grid gap-3 md:grid-cols-4">
              <Card><CardContent className="p-4">
                <div className="text-xs text-muted-foreground">PV</div>
                <div className="text-xl font-semibold">{data.latest ? `${Math.round(data.latest.pvW)} W` : "-"}</div>
              </CardContent></Card>
              <Card><CardContent className="p-4">
                <div className="text-xs text-muted-foreground">Beban</div>
                <div className="text-xl font-semibold">{data.latest ? `${Math.round(data.latest.loadW)} W` : "-"}</div>
              </CardContent></Card>
              <Card><CardContent className="p-4">
                <div className="text-xs text-muted-foreground">Baterai</div>
                <div className="text-xl font-semibold">{data.latest ? `${data.latest.soc.toFixed(0)}%` : "-"}</div>
              </CardContent></Card>
              <Card><CardContent className="p-4">
                <div className="text-xs text-muted-foreground">Hemat hari ini</div>
                <div className="text-xl font-semibold">{data.today ? `${fmtKwh(data.today.hematKwh)} kWh` : "-"}</div>
              </CardContent></Card>
            </div>

            <Card>
              <CardContent className="p-4">
                <div className="text-xs text-muted-foreground mb-2">24 jam terakhir (kWh per jam)</div>
                <div className="flex items-end gap-0.5 h-28">
                  {data.hourly24.length === 0 && (
                    <p className="text-xs text-muted-foreground">Belum ada data 24 jam terakhir.</p>
                  )}
                  {data.hourly24.map((h) => {
                    const max = Math.max(...data.hourly24.map((x) => x.pvKwh), 0.5);
                    return (
                      <div key={h.hour} className="flex-1" title={`${fmtClock(h.hour)} — PV ${fmtKwh(h.pvKwh)} kWh`}>
                        <div className="w-full rounded-t bg-foreground/75" style={{ height: `${Math.max(3, (h.pvKwh / max) * 100)}px` }} />
                      </div>
                    );
                  })}
                </div>
              </CardContent>
            </Card>

            <p className="text-[11px] text-muted-foreground text-center">
              Halaman baca-saja yang dibagikan pemilik perangkat — tidak bisa mengubah pengaturan apa pun.
            </p>
          </>
        )}
      </main>
    </div>
  );
}
