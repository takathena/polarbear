"use client";
// Subscription view — ring, plan info, expired banner (402 explainer)
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { CreditCard, CalendarDays, Info } from "lucide-react";
import { useStore } from "@/lib/store";
import { t, type DictKey } from "@/lib/i18n";
import { fmtDate, daysUntil, fmtRp, type Lang } from "@/lib/pb";

function Ring({ pct, label, sublabel }: { pct: number; label: string; sublabel: string }) {
  const r = 52, circ = 2 * Math.PI * r;
  const p = Math.max(0, Math.min(1, pct));
  return (
    <div className="relative grid place-items-center" aria-label={sublabel}>
      <svg width="128" height="128" viewBox="0 0 128 128">
        <circle cx="64" cy="64" r={r} fill="none" stroke="var(--muted)" strokeWidth="7" />
        <circle
          cx="64" cy="64" r={r} fill="none" stroke="currentColor" strokeWidth="7"
          strokeDasharray={circ} strokeDashoffset={circ * (1 - p)} strokeLinecap="round"
          transform="rotate(-90 64 64)" className="transition-all duration-700"
        />
      </svg>
      <div className="absolute text-center">
        <div className="text-2xl font-bold tabular-nums">{label}</div>
        <div className="text-[10px] text-muted-foreground">{sublabel}</div>
      </div>
    </div>
  );
}

export function SubscriptionView({ lang }: { lang: Lang }) {
  const { devices, selectedDeviceId, session } = useStore();
  const device = devices.find((d) => d.id === selectedDeviceId);
  const sub = device?.subscription;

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

  return (
    <div className="space-y-4">
      {expired && (
        <div className="rounded-2xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm flex items-start gap-2.5">
          <Info className="h-4 w-4 text-destructive mt-0.5 shrink-0" />
          <div>
            <p className="font-semibold text-destructive">{t(lang, "subExpiredBanner")}</p>
            <p className="text-xs text-muted-foreground mt-0.5">HTTP 402 · X-Device-Token · {t(lang, "device")}: {device.serial || "—"}</p>
          </div>
        </div>
      )}

      <Card className="rounded-2xl">
        <CardContent className="p-6 flex flex-col md:flex-row items-center gap-6">
          <Ring pct={expired ? 0 : elapsed / totalDays} label={`${Math.max(0, daysLeft)}`} sublabel={t(lang, "daysLeftRing")} />
          <div className="flex-1 space-y-3 text-center md:text-left">
            <div className="flex items-center justify-center md:justify-start gap-2">
              <CardTitle className="text-base font-semibold">{device.name}</CardTitle>
              <Badge variant="outline" className={`rounded-full text-[10px] ${expired ? "text-destructive" : ""}`}>
                {expired ? t(lang, "expired") : t(lang, "active")}
              </Badge>
              {warn && <Badge className="rounded-full text-[10px] bg-primary text-primary-foreground">H-7</Badge>}
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
              {[
                [t(lang, "plan"), t(lang, (`plan${sub.plan.toUpperCase()}` as DictKey)) || sub.plan],
                [t(lang, "starts"), fmtDate(sub.startsAt)],
                [t(lang, "expires"), fmtDate(sub.expiresAt)],
                [t(lang, "price"), fmtRp(sub.priceRp)],
              ].map(([k, v]) => (
                <div key={k} className="rounded-xl border border-border p-2.5 text-left">
                  <div className="text-[10px] text-muted-foreground">{k}</div>
                  <div className="font-semibold mt-0.5">{v}</div>
                </div>
              ))}
            </div>
            <p className="text-[11px] text-muted-foreground flex items-start gap-1.5">
              <CalendarDays className="h-3 w-3 mt-0.5 shrink-0" />
              {t(lang, "renewNote")}
            </p>
            {!expired && session?.role === "client" && (
              <p className="text-xs font-medium">{t(lang, "requestExtend")}</p>
            )}
          </div>
        </CardContent>
      </Card>

      <Card className="rounded-2xl">
        <CardHeader className="pb-2"><CardTitle className="text-sm font-semibold">{t(lang, "planM1")} · {t(lang, "planM3")} · {t(lang, "planM6")} · {t(lang, "planM12")}</CardTitle></CardHeader>
        <CardContent className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
          {[
            { p: "planM1", d: 30, rp: 150000 },
            { p: "planM3", d: 90, rp: 450000 },
            { p: "planM6", d: 180, rp: 800000 },
            { p: "planM12", d: 365, rp: 1500000 },
          ].map((x) => (
            <div key={x.p} className="rounded-xl border border-border p-3 text-center hover:bg-muted/40 transition-colors">
              <div className="font-semibold">{t(lang, x.p as DictKey)}</div>
              <div className="text-muted-foreground mt-1">{x.d} {lang === "id" ? "hari" : "days"}</div>
              <div className="font-medium mt-1">{fmtRp(x.rp)}</div>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
