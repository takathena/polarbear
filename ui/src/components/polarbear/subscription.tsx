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
        <defs>
          <linearGradient id="subRingGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="var(--solar)" />
            <stop offset="55%" stopColor="var(--energy)" />
            <stop offset="100%" stopColor="var(--battery)" />
          </linearGradient>
        </defs>
        <circle cx="75" cy="75" r={r} fill="none" stroke="var(--muted)" strokeWidth="8" opacity="0.55" />
        <circle
          cx="75" cy="75" r={r} fill="none" stroke="url(#subRingGrad)" strokeWidth="8"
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
  if (!sub) {
    return (
      <Card className="rounded-2xl">
        <CardContent className="p-10 text-center">
          <CreditCard className="h-10 w-10 text-muted-foreground/40 mx-auto" />
          <p className="mt-3 text-sm text-muted-foreground">{t(lang, "noSub")}</p>
          {session?.role === "admin" && <p className="mt-1 text-xs text-muted-foreground">{t(lang, "tabOnboard")} → Admin</p>}
        </CardContent>
      </Card>
    );
  }

  const daysLeft = daysUntil(sub.expiresAt);
  const totalDays = Math.max(1, Math.round((new Date(sub.expiresAt).getTime() - new Date(sub.startsAt).getTime()) / 86400000));
  const elapsed = Math.max(0, totalDays - daysLeft);
  const expired = sub.status !== "active" || daysLeft <= 0;
  const warn = daysLeft > 0 && daysLeft <= 7;

  const isTrial = sub.plan === "trial";
  const suggested = plans.find((p) => p.key === sub.plan) ?? plans[0];
  const waText = suggested
    ? `Halo admin PolarBear, saya ingin memperpanjang langganan.\n\nDevice: ${device.name}\nPaket: ${lang === "id" ? suggested.labelId : suggested.labelEn}\nHarga: ${fmtRp(suggested.priceRp)}`
    : `Halo admin PolarBear, saya ingin memperpanjang langganan device ${device.name}.`;
  const waLink = adminWa ? `https://wa.me/${adminWa}?text=${encodeURIComponent(waText)}` : "";
  const usedPct = Math.max(0, Math.min(100, (elapsed / totalDays) * 100));

  return (
    <div className="space-y-4 fade-up">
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

      <Card className="rounded-2xl">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-semibold">{lang === "id" ? "Pilihan paket" : "Available plans"}</CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-2 gap-3 text-xs md:grid-cols-4">
          {plans.length === 0 && (
            <p className="col-span-full text-xs text-muted-foreground">
              {lang === "id" ? "Memuat paket…" : "Loading plans…"}
            </p>
          )}
          {plans.map((x) => {
            const current = x.key === sub.plan;
            const label = lang === "id" ? x.labelId : x.labelEn;
            const perMonth = x.days > 0 ? x.priceRp / (x.days / 30) : x.priceRp;
            return (
              <div key={x.key} className={`relative rounded-xl border p-3 text-center transition-all ${current ? "border-energy/50 bg-energy/5 ring-1 ring-energy/20" : "border-border/60 hover:border-energy/30 hover:bg-muted/30"}`}>
                {current && <span className="absolute -top-2 left-1/2 -translate-x-1/2 rounded-full bg-energy px-2 py-0.5 text-[8px] font-bold uppercase tracking-wider text-primary-foreground">{lang === "id" ? "aktif" : "current"}</span>}
                <div className="font-semibold">{label}</div>
                <div className="mt-1 text-[11px] text-muted-foreground">{x.days} {lang === "id" ? "hari" : "days"}</div>
                <div className="stat-num mt-1 text-sm font-semibold">{fmtRp(x.priceRp)}</div>
                <div className="mt-0.5 text-[10px] text-muted-foreground">± {fmtRp(perMonth)}/{lang === "id" ? "bln" : "mo"}</div>
              </div>
            );
          })}
        </CardContent>
      </Card>
    </div>
  );
}
