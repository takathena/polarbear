"use client";
// Subscription view — ring, plan info, expired banner (402 explainer)
import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { CreditCard, CalendarDays, Info, Check, Sparkles, ShieldCheck, MessageCircle } from "lucide-react";
import { useStore } from "@/lib/store";
import { t, type DictKey } from "@/lib/i18n";
import { pbGet, fmtDate, daysUntil, fmtRp, type Lang, type PlanRow } from "@/lib/pb";
import { Meter } from "./viz";

function Ring({ pct, label, sublabel }: { pct: number; label: string; sublabel: string }) {
  const r = 58, circ = 2 * Math.PI * r;
  const p = Math.max(0, Math.min(1, pct));
  return (
    <div className="relative grid place-items-center" aria-label={sublabel}>
      <svg width="150" height="150" viewBox="0 0 150 150">
        <circle cx="75" cy="75" r={r} fill="none" stroke="var(--muted)" strokeWidth="8" opacity="0.55" />
        <circle
          cx="75" cy="75" r={r} fill="none" stroke="var(--energy)" strokeWidth="8"
          strokeDasharray={circ} strokeDashoffset={circ * (1 - p)} strokeLinecap="round"
          transform="rotate(-90 75 75)" className="transition-all duration-700"
          style={{ filter: "drop-shadow(0 0 6px color-mix(in oklab, var(--energy) 45%, transparent))" }}
        />
      </svg>
      <div className="absolute text-center">
        <div className="stat-num text-3xl font-bold leading-none">{label}</div>
        <div className="mt-1 text-[9px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">{sublabel}</div>
      </div>
    </div>
  );
}

// Tier rank menurut durasi paket (hari) — warna solid + medali, sama seperti kartu di dashboard.
const RANK_TIERS = [
  { maxDays: 31, id: "Biru", en: "Blue", bg: "#075985", border: "#38bdf8", accent: "#7dd3fc", medal: "/rank/medal4.png" },
  { maxDays: 183, id: "Ungu", en: "Purple", bg: "#4c1d95", border: "#a78bfa", accent: "#ddd6fe", medal: "/rank/medal6.png" },
  { maxDays: 366, id: "Emas", en: "Gold", bg: "#854d0e", border: "#facc15", accent: "#fde68a", medal: "/rank/medal5.png" },
  { maxDays: 1096, id: "Merah", en: "Red", bg: "#991b1b", border: "#f87171", accent: "#fecaca", medal: "/rank/medal3.png" },
  { maxDays: Infinity, id: "Hitam", en: "Black", bg: "#0b0b0d", border: "#e5e7eb", accent: "#f9fafb", medal: "/rank/medal2.png" },
];
const tierOfPlan = (days: number) => RANK_TIERS.find((t) => days <= t.maxDays) ?? RANK_TIERS[0];

export function SubscriptionView({ lang }: { lang: Lang }) {
  const { devices, selectedDeviceId, session } = useStore();
  const device = devices.find((d) => d.id === selectedDeviceId);
  const sub = device?.subscription;
  const [plans, setPlans] = useState<PlanRow[]>([]);
  const [adminWa, setAdminWa] = useState("");

  useEffect(() => {
    pbGet<{ plans: PlanRow[]; adminWhatsapp: string }>("/api/plans")
      .then((r) => {
        setPlans((r.plans ?? []).filter((p) => p.active && !p.isTrial));
        setAdminWa(r.adminWhatsapp ?? "");
      })
      .catch(() => {});
  }, []);

  if (!device) {
    return (
      <Card className="rounded-2xl"><CardContent className="p-10 text-center text-sm text-muted-foreground">
        {lang === "id" ? "Pilih perangkat terlebih dahulu di bilah atas." : "Select a device in the top bar first."}
      </CardContent></Card>
    );
  }
  const daysLeft = sub ? daysUntil(sub.expiresAt) : 0;
  const totalDays = sub ? Math.max(1, Math.round((new Date(sub.expiresAt).getTime() - new Date(sub.startsAt).getTime()) / 86400000)) : 1;
  const elapsed = Math.max(0, totalDays - daysLeft);
  const expired = !sub || sub.status !== "active" || daysLeft <= 0;
  const warn = daysLeft > 0 && daysLeft <= 7;

  const isTrial = sub?.plan === "trial";
  const suggested = plans.find((p) => p.key === sub?.plan) ?? plans[0];
  const waText = suggested
    ? `Halo admin PolarBear, saya ingin memperpanjang langganan.\n\nDevice: ${device.name}\nPaket: ${lang === "id" ? suggested.labelId : suggested.labelEn}\nHarga: ${fmtRp(suggested.priceRp)}`
    : `Halo admin PolarBear, saya ingin memperpanjang langganan device ${device.name}.`;
  const waLink = adminWa ? `https://wa.me/${adminWa}?text=${encodeURIComponent(waText)}` : "";
  const usedPct = Math.max(0, Math.min(100, (elapsed / totalDays) * 100));
  const sortedPlans = [...plans].sort((a, b) => a.days - b.days);
  const bestValueKey = sortedPlans.filter((p) => p.days > 0).sort((a, b) => a.priceRp / a.days - b.priceRp / b.days)[0]?.key ?? null;
  const planWaLink = (x: PlanRow) => {
    if (!adminWa) return "";
    const text = `Halo admin PolarBear, saya ingin memperpanjang langganan.\n\nDevice: ${device.name}\nPaket: ${lang === "id" ? x.labelId : x.labelEn}\nHarga: ${fmtRp(x.priceRp)}`;
    return `https://wa.me/${adminWa}?text=${encodeURIComponent(text)}`;
  };

  return (
    <div className="space-y-4 fade-up">
      {!sub && (
        <div className="pb-card p-6 text-center">
          <img src="/rank/medal1.png" alt="" className="mx-auto h-20 w-20 object-contain drop-shadow-[0_8px_18px_rgba(0,0,0,0.35)]" />
          <h2 className="mt-3 text-lg font-bold">{lang === "id" ? "Belum ada paket aktif" : "No active plan"}</h2>
          <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground">{t(lang, "noSub")}</p>
          {session?.role === "admin" && <p className="mt-1 text-xs text-muted-foreground">{t(lang, "tabOnboard")} → Admin</p>}
        </div>
      )}
      {sub && (<>
      {expired && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
          <div>
            <p className="font-semibold text-destructive">
              {isTrial
                ? (lang === "id" ? "Masa trial berakhir — aktifkan paket untuk melanjutkan." : "Trial ended — activate a plan to continue.")
                : t(lang, "subExpiredBanner")}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">HTTP 402 · X-Device-Token · {t(lang, "device")}: {device.serial || "—"}</p>
          </div>
        </div>
      )}

      <div className="pb-card overflow-hidden">
        <div className="flex flex-col items-center gap-6 p-6 md:flex-row md:items-center md:p-7">
          <Ring pct={expired ? 0 : elapsed / totalDays} label={`${Math.max(0, daysLeft)}`} sublabel={t(lang, "daysLeftRing")} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center justify-center gap-2 md:justify-start">
              <h2 className="text-lg font-bold tracking-tight">{device.name}</h2>
              <Badge variant="outline" className={`rounded-full text-[10px] ${expired ? "border-destructive/40 text-destructive" : "border-emerald-500/40 text-emerald-600 dark:text-emerald-400"}`}>
                {expired ? t(lang, "expired") : t(lang, "active")}
              </Badge>
              {warn && <Badge className="rounded-full bg-solar/15 text-[10px] text-solar">{isTrial ? "Trial" : "H-7"}</Badge>}
            </div>
            <p className="mt-1 text-center text-[11px] text-muted-foreground md:text-left">
              {t(lang, "plan")}{" "}
              {isTrial
                ? (lang === "id" ? "Trial 14 hari" : "14-day trial")
                : (t(lang, (`plan${sub.plan.toUpperCase()}` as DictKey)) || sub.plan)}{" "}
              · {fmtRp(sub.priceRp)}
            </p>

            <div className="mt-4 grid grid-cols-2 gap-2 md:grid-cols-4">
              {[
                [t(lang, "starts"), fmtDate(sub.startsAt)],
                [t(lang, "expires"), fmtDate(sub.expiresAt)],
                [t(lang, "price"), fmtRp(sub.priceRp)],
                [t(lang, "daysLeft"), `${Math.max(0, daysLeft)}`],
              ].map(([k, v]) => (
                <div key={k} className="rounded-xl border border-border/60 bg-muted/25 p-2.5">
                  <div className="text-[9px] uppercase tracking-wider text-muted-foreground">{k}</div>
                  <div className="stat-num mt-0.5 text-xs font-semibold">{v}</div>
                </div>
              ))}
            </div>

            <div className="mt-4">
              <div className="mb-1 flex items-center justify-between text-[10px] text-muted-foreground">
                <span>{lang === "id" ? "Masa aktif terpakai" : "Billing period used"}</span>
                <span className="stat-num font-semibold">{usedPct.toFixed(0)}%</span>
              </div>
              <Meter pct={expired ? 100 : usedPct} color={expired ? "var(--destructive)" : "var(--energy)"} height={7} />
            </div>

            <p className="mt-3 flex items-start gap-1.5 text-[11px] text-muted-foreground">
              <CalendarDays className="mt-0.5 h-3 w-3 shrink-0" />
              {t(lang, "renewNote")}
            </p>
            {!expired && session?.role === "client" && (
              <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-energy/10 px-2.5 py-1 text-[11px] font-medium text-energy">
                <Sparkles className="h-3 w-3" />{isTrial ? (lang === "id" ? "Aktifkan paket sekarang" : "Activate a plan now") : t(lang, "requestExtend")}
              </p>
            )}
          </div>
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <div className="pb-card p-4">
          <div className="flex items-center gap-2 text-sm font-semibold"><ShieldCheck className="h-4 w-4 text-energy" />{lang === "id" ? "Yang aktif di paket ini" : "Included in this plan"}</div>
          <ul className="mt-3 space-y-2 text-xs text-muted-foreground">
            {[
              lang === "id" ? "Monitoring real-time & riwayat 30 hari" : "Real-time monitoring & 30-day history",
              lang === "id" ? "Notifikasi Telegram & peringatan dini" : "Telegram alerts & early warnings",
              lang === "id" ? "Laporan bulanan siap cetak (PDF)" : "Print-ready monthly reports (PDF)",
              lang === "id" ? "Kendali pengaturan inverter dari jauh" : "Remote inverter settings control",
            ].map((f) => (
              <li key={f} className="flex items-start gap-2">
                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-energy" />{f}
              </li>
            ))}
          </ul>
        </div>
        <div className="pb-card p-4">
          <div className="flex items-center gap-2 text-sm font-semibold"><CreditCard className="h-4 w-4 text-battery" />{lang === "id" ? "Cara perpanjang" : "How to renew"}</div>
          <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
            {lang === "id"
              ? "Hubungi admin PolarBear, sebutkan nama perangkat dan paket yang dipilih. Perpanjangan aktif otomatis tanpa perlu mengubah alat di lapangan."
              : "Contact a PolarBear admin with your device name and chosen plan. Renewal activates instantly with no on-site hardware changes."}
          </p>
          <div className="mt-3 rounded-xl border border-dashed border-border/70 px-3 py-2 text-[11px] text-muted-foreground">
            {lang === "id" ? "Sisa" : "Remaining"}: <span className="stat-num font-semibold text-foreground">{Math.max(0, daysLeft)}</span> {lang === "id" ? "hari" : "days"} · {fmtDate(sub.expiresAt)}
          </div>
          {waLink ? (
            <a href={waLink} target="_blank" rel="noreferrer"
              className="mt-3 inline-flex items-center justify-center gap-1.5 rounded-full bg-energy px-3 py-2 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90">
              <MessageCircle className="h-3.5 w-3.5" />
              {lang === "id" ? "Perpanjang via WhatsApp" : "Renew via WhatsApp"}
            </a>
          ) : (
            <p className="mt-3 text-[11px] text-muted-foreground">
              {lang === "id"
                ? "Nomor WhatsApp admin belum diatur. Hubungi admin PolarBear untuk perpanjangan."
                : "Admin WhatsApp number is not set yet. Contact a PolarBear admin to renew."}
            </p>
          )}
        </div>
      </div>

      </>)}

      <div>
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h3 className="text-base font-bold tracking-tight">{lang === "id" ? "Pilih paket" : "Choose a plan"}</h3>
            <p className="mt-0.5 max-w-xl text-xs text-muted-foreground">{lang === "id" ? "Semua paket dapat perpanjang instan via admin — tanpa ubah alat di lapangan. Makin panjang paket, makin tinggi rank medali kartumu." : "Every plan renews instantly via admin — no on-site hardware changes. Longer plans earn a higher medal rank on your card."}</p>
          </div>
          <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground"><ShieldCheck className="h-3.5 w-3.5 text-energy" />{device.name}</span>
        </div>

        {plans.length === 0 ? (
          <p className="pb-card mt-3 p-6 text-center text-xs text-muted-foreground">{lang === "id" ? "Memuat paket…" : "Loading plans…"}</p>
        ) : (
          <div className="mt-4 grid gap-3 pt-2 sm:grid-cols-2 xl:grid-cols-3">
            {sortedPlans.map((x) => {
              const tier = tierOfPlan(x.days);
              const current = sub?.plan === x.key;
              const best = x.key === bestValueKey;
              const label = lang === "id" ? x.labelId : x.labelEn;
              const perMonth = x.days > 0 ? x.priceRp / (x.days / 30) : x.priceRp;
              const perDay = x.days > 0 ? x.priceRp / x.days : x.priceRp;
              const tierName = lang === "id" ? tier.id : tier.en;
              const wa = planWaLink(x);
              const feats = [
                lang === "id" ? "Monitoring real-time & riwayat 30 hari" : "Real-time monitoring & 30-day history",
                lang === "id" ? "Notifikasi Telegram & peringatan dini" : "Telegram alerts & early warnings",
                lang === "id" ? "Laporan bulanan siap cetak (PDF)" : "Print-ready monthly reports (PDF)",
                `${lang === "id" ? "Rank medali" : "Medal rank"}: ${tierName}`,
              ];
              return (
                <div key={x.key} className="relative flex flex-col overflow-hidden rounded-3xl p-5 text-white shadow-lg" style={{ background: tier.bg, border: `2px solid ${tier.border}` }}>
                  {best && <span className="absolute right-3 top-3 rounded-full px-2.5 py-1 text-[9px] font-bold uppercase tracking-widest" style={{ background: tier.accent, color: "#111827" }}>{lang === "id" ? "Paling hemat" : "Best value"}</span>}
                  {current && <span className="absolute left-3 top-3 rounded-full bg-white px-2.5 py-1 text-[9px] font-bold uppercase tracking-widest text-emerald-700">{lang === "id" ? "Paket aktifmu" : "Your plan"}</span>}
                  <img src={tier.medal} alt={tierName} className="mx-auto mt-2 h-24 w-24 object-contain drop-shadow-[0_10px_22px_rgba(0,0,0,0.5)]" />
                  <div className="mt-1 text-center text-[10px] font-bold uppercase tracking-[0.2em]" style={{ color: tier.accent }}>{tierName}</div>
                  <div className="mt-1 text-center text-lg font-bold leading-tight">{label}</div>
                  <div className="mt-2 text-center">
                    <span className="stat-num text-2xl font-bold">{fmtRp(x.priceRp)}</span>
                    <span className="text-xs text-white/70"> / {x.days} {lang === "id" ? "hari" : "days"}</span>
                  </div>
                  <div className="mt-1 text-center text-[11px] text-white/75">± {fmtRp(perMonth)}/{lang === "id" ? "bln" : "mo"} · {fmtRp(perDay)}/{lang === "id" ? "hari" : "day"}</div>
                  <ul className="mt-4 space-y-2 border-t border-white/15 pt-4 text-xs text-white/85">
                    {feats.map((f) => (
                      <li key={f} className="flex items-start gap-2"><Check className="mt-0.5 h-3.5 w-3.5 shrink-0" style={{ color: tier.accent }} />{f}</li>
                    ))}
                  </ul>
                  <div className="mt-auto pt-5">
                    {current ? (
                      <span className="block rounded-full bg-white/15 py-2.5 text-center text-xs font-semibold text-white/80">{lang === "id" ? "Sedang aktif" : "Currently active"}</span>
                    ) : wa ? (
                      <a href={wa} target="_blank" rel="noreferrer" className="block rounded-full bg-white py-2.5 text-center text-xs font-bold text-slate-900 transition hover:bg-white/85">{lang === "id" ? "Pilih paket ini" : "Choose this plan"}</a>
                    ) : (
                      <span className="block text-center text-[11px] text-white/70">{lang === "id" ? "Hubungi admin untuk mengaktifkan" : "Contact admin to activate"}</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {sortedPlans.length > 0 && (
          <div className="pb-card mt-4 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border/60 text-[10px] uppercase tracking-wider text-muted-foreground">
                  <th className="px-4 py-3 font-semibold">{lang === "id" ? "Paket" : "Plan"}</th>
                  <th className="px-4 py-3 font-semibold">{lang === "id" ? "Durasi" : "Duration"}</th>
                  <th className="px-4 py-3 font-semibold">{lang === "id" ? "Harga" : "Price"}</th>
                  <th className="px-4 py-3 font-semibold">/bulan</th>
                  <th className="px-4 py-3 font-semibold">/hari</th>
                  <th className="px-4 py-3 font-semibold">{lang === "id" ? "Medali" : "Medal"}</th>
                </tr>
              </thead>
              <tbody>
                {sortedPlans.map((x) => {
                  const tier = tierOfPlan(x.days);
                  const current = sub?.plan === x.key;
                  return (
                    <tr key={x.key} className={`border-b border-border/40 last:border-0 ${current ? "bg-energy/5 font-semibold" : ""}`}>
                      <td className="px-4 py-2.5">{lang === "id" ? x.labelId : x.labelEn}{current && <span className="ml-2 rounded-full bg-energy/15 px-2 py-0.5 text-[9px] font-bold uppercase text-energy">{lang === "id" ? "aktif" : "current"}</span>}</td>
                      <td className="stat-num px-4 py-2.5">{x.days} {lang === "id" ? "hari" : "days"}</td>
                      <td className="stat-num px-4 py-2.5 font-semibold">{fmtRp(x.priceRp)}</td>
                      <td className="stat-num px-4 py-2.5">{fmtRp(x.days > 0 ? x.priceRp / (x.days / 30) : x.priceRp)}</td>
                      <td className="stat-num px-4 py-2.5">{fmtRp(x.days > 0 ? x.priceRp / x.days : x.priceRp)}</td>
                      <td className="px-4 py-2.5"><span className="inline-flex items-center gap-2"><img src={tier.medal} alt="" className="h-8 w-8 object-contain" />{lang === "id" ? tier.id : tier.en}</span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
