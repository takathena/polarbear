"use client";
// B1 Laporan Bulanan — halaman cetak A4 (menu Cetak/Print browser → simpan PDF).
// Dibuka dengan query: /report?deviceId=…&month=YYYY-MM — butuh sesi login (cookie).
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Printer, ArrowLeft } from "lucide-react";
import { pbGet, fmtKwh, fmtRp, fmtDate } from "@/lib/pb";

type Report = {
  month: string; monthLabel: string;
  device: { id: string; name: string; serial: string | null; location: string | null };
  owner: { name: string; email: string } | null;
  totals: { pvKwh: number; loadKwh: number; hematKwh: number; hematRp: number; socAvg: number | null; days: number };
  prev: { pvKwh: number; loadKwh: number; hematKwh: number; pvPct: number | null; hematPct: number | null } | null;
  best: { day: string; hematKwh: number; pvKwh: number; weather: string } | null;
  worst: { day: string; hematKwh: number; pvKwh: number; weather: string } | null;
  subscription: { plan: string; status: string; expiresAt: string; daysLeft: number | null; renewSoon: boolean } | null;
  rate: number;
  daily: { day: string; pvKwh: number; loadKwh: number; hematKwh: number; hematRp: number; weather: string; cloudPct: number }[];
  generatedAt: string;
};

const pct = (v: number | null) => (v === null ? "-" : `${v >= 0 ? "+" : ""}${v.toFixed(0)}%`);

export default function ReportPrintPage() {
  const [data, setData] = useState<Report | null>(null);
  const [err, setErr] = useState(false);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const deviceId = q.get("deviceId") ?? "";
    const month = q.get("month") ?? "";
    pbGet<Report>(`/api/report?deviceId=${deviceId}&month=${month}`)
      .then(setData)
      .catch(() => setErr(true));
  }, []);

  if (err) {
    return (
      <div className="min-h-screen grid place-items-center bg-background p-6 text-center text-sm text-muted-foreground">
        <div className="space-y-3">
          <p>Tidak dapat memuat laporan — pastikan Anda login dan membuka tautan yang benar.</p>
          <Button variant="outline" className="rounded-full" onClick={() => window.location.href = "/"}><ArrowLeft className="h-3.5 w-3.5" /> Kembali</Button>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="mx-auto max-w-[820px] bg-white text-neutral-900 min-h-screen p-10">
        <Skeleton className="h-8 w-72 rounded-xl" />
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          {[...Array(3)].map((_, i) => <Skeleton key={i} className="h-36 rounded-xl" />)}
        </div>
        <Skeleton className="mt-4 h-80 w-full rounded-xl" />
        <Skeleton className="mt-4 h-64 w-full rounded-xl" />
        <style>{`body { background:#f5f5f5; }`}</style>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-neutral-100 py-6 print:bg-white print:py-0">
      <div className="mx-auto max-w-[820px] print:max-w-none">
        <div className="mx-4 mb-3 flex items-center justify-between print:hidden">
          <Button variant="outline" size="sm" className="rounded-full" onClick={() => window.location.href = "/"}>
            <ArrowLeft className="h-3.5 w-3.5" /> Kembali
          </Button>
          <Button size="sm" className="rounded-full" onClick={() => window.print()}>
            <Printer className="h-3.5 w-3.5" /> Cetak / Simpan PDF
          </Button>
        </div>

        <div className="mx-4 bg-white p-10 text-neutral-900 shadow-sm print:m-0 print:p-8 print:shadow-none">
          <header className="flex items-start justify-between border-b-2 border-neutral-900 pb-4">
            <div>
              <h1 className="text-2xl font-bold tracking-tight">LAPORAN BULANAN — {data.monthLabel}</h1>
              <p className="mt-1 text-sm text-neutral-600">
                {data.device.name}{data.device.serial ? ` · SN ${data.device.serial}` : ""}
                {data.owner ? ` — ${data.owner.name}` : ""}
              </p>
              {data.device.location && <p className="text-xs text-neutral-500">{data.device.location}</p>}
            </div>
            <div className="text-right text-xs text-foreground">
              <div className="text-lg font-bold text-foreground">PolarBear</div>
              <div>monitoring inverter surya</div>
              <div>dibuat {fmtDate(data.generatedAt)}</div>
            </div>
          </header>

          <section className="mt-6 grid grid-cols-2 gap-6">
            <div className="space-y-2">
              <div className="flex justify-between border-b border-foreground pb-1"><span className="text-sm text-foreground">Total energi PV</span><span className="font-semibold">{fmtKwh(data.totals.pvKwh)} kWh</span></div>
              <div className="flex justify-between border-b border-foreground pb-1"><span className="text-sm text-foreground">Total beban</span><span className="font-semibold">{fmtKwh(data.totals.loadKwh)} kWh</span></div>
              <div className="flex justify-between border-b border-foreground pb-1"><span className="text-sm text-foreground">Total hemat ({fmtRp(data.rate)}/kWh)</span><span className="font-semibold">{fmtKwh(data.totals.hematKwh)} kWh · {fmtRp(data.totals.hematRp)}</span></div>
              <div className="flex justify-between border-b border-foreground pb-1"><span className="text-sm text-foreground">Rata-rata SoC</span><span className="font-semibold">{data.totals.socAvg === null ? "-" : `${data.totals.socAvg.toFixed(0)}%`}</span></div>
              <div className="flex justify-between border-b border-foreground pb-1"><span className="text-sm text-foreground">Hari dengan data</span><span className="font-semibold">{data.totals.days}</span></div>
            </div>
            <div className="space-y-2">
              {data.prev && (
                <>
                  <div className="flex justify-between border-b border-foreground pb-1"><span className="text-sm text-foreground">PV vs bulan lalu</span><span className="font-semibold">{pct(data.prev.pvPct)}</span></div>
                  <div className="flex justify-between border-b border-foreground pb-1"><span className="text-sm text-foreground">Hemat vs bulan lalu</span><span className="font-semibold">{pct(data.prev.hematPct)}</span></div>
                </>
              )}
              {data.best && (
                <div className="flex justify-between border-b border-foreground pb-1">
                  <span className="text-sm text-foreground">Hari terbaik</span>
                  <span className="font-semibold">{fmtDate(data.best.day)} ({fmtKwh(data.best.hematKwh)} kWh · {data.best.weather})</span>
                </div>
              )}
              {data.worst && (
                <div className="flex justify-between border-b border-foreground pb-1">
                  <span className="text-sm text-foreground">Hari terlemah</span>
                  <span className="font-semibold">{fmtDate(data.worst.day)} ({fmtKwh(data.worst.hematKwh)} kWh · {data.worst.weather})</span>
                </div>
              )}
            </div>
          </section>

          <section className="mt-6">
            <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-foreground">Rekap harian</h2>
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b border-foreground text-left text-foreground">
                  <th className="py-1.5 pr-2">Tanggal</th>
                  <th className="py-1.5 pr-2 text-right">PV (kWh)</th>
                  <th className="py-1.5 pr-2 text-right">Beban (kWh)</th>
                  <th className="py-1.5 pr-2 text-right">Hemat (kWh)</th>
                  <th className="py-1.5 pr-2 text-right">Hemat (Rp)</th>
                  <th className="py-1.5 text-right">Cuaca</th>
                </tr>
              </thead>
              <tbody>
                {data.daily.map((d) => (
                  <tr key={d.day} className="border-b border-foreground">
                    <td className="py-1 pr-2">{fmtDate(d.day)}</td>
                    <td className="py-1 pr-2 text-right">{fmtKwh(d.pvKwh)}</td>
                    <td className="py-1 pr-2 text-right">{fmtKwh(d.loadKwh)}</td>
                    <td className="py-1 pr-2 text-right">{fmtKwh(d.hematKwh)}</td>
                    <td className="py-1 pr-2 text-right">{fmtRp(d.hematRp)}</td>
                    <td className="py-1 text-right text-foreground">{d.weather}</td>
                  </tr>
                ))}
                {data.daily.length === 0 && (
                  <tr><td colSpan={6} className="py-3 text-center text-foreground">Tidak ada data bulan ini</td></tr>
                )}
              </tbody>
            </table>
          </section>

          <footer className="mt-8 border-t border-foreground pt-4 text-xs text-foreground">
            {data.subscription ? (
              data.subscription.renewSoon ? (
                <p><strong>Langganan aktif s.d. {fmtDate(data.subscription.expiresAt)}</strong> — kurang dari 14 hari lagi. Hubungi admin untuk perpanjangan agar monitoring tetap berjalan.</p>
              ) : (
                <p>Langganan aktif s.d. {fmtDate(data.subscription.expiresAt)}{data.subscription.daysLeft !== null ? ` (${data.subscription.daysLeft} hari)` : ""}.</p>
              )
            ) : (
              <p>Langganan tidak aktif — data berhenti tercatat sampai diperpanjang.</p>
            )}
            <p className="mt-1 text-foreground">Laporan dibuat otomatis oleh PolarBear — angka memakai data tercatat pada tanggal cetak.</p>
          </footer>
        </div>
      </div>
    </div>
  );
}
