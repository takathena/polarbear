"use client";
// Alerts view — severity list, mark read, test alert (admin)
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, OctagonAlert, Info, Bell, CheckCheck, Send, Inbox } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useStore } from "@/lib/store";
import { t } from "@/lib/i18n";
import { pbGet, pbPost, fmtDateTime, timeAgo, type Lang } from "@/lib/pb";

type AlertRow = {
  id: string; deviceId: string; type: string; severity: string; message: string;
  ts: string; readAt: string | null; delivered: boolean;
  deviceName?: string;
};

const SEV_ICON = { critical: OctagonAlert, warning: AlertTriangle, info: Info } as const;

const TYPE_LABEL: Record<string, { id: string; en: string }> = {
  device_offline: { id: "Perangkat offline", en: "Device offline" },
  offline: { id: "Perangkat offline", en: "Device offline" },
  low_soc: { id: "Baterai lemah", en: "Low battery" },
  high_temp: { id: "Suhu tinggi", en: "High temperature" },
  over_load: { id: "Beban berlebih", en: "Overload" },
  fault: { id: "Gangguan inverter", en: "Inverter fault" },
  warning: { id: "Peringatan inverter", en: "Inverter warning" },
  pv_anomaly: { id: "Produksi PV anomali", en: "PV output anomaly" },
  night_load: { id: "Beban malam tidak biasa", en: "Unusual night load" },
  good_news: { id: "Kabar baik", en: "Good news" },
  subscription: { id: "Langganan", en: "Subscription" },
};

function typeLabel(type: string, lang: Lang) {
  const t = TYPE_LABEL[type];
  if (t) return lang === "id" ? t.id : t.en;
  return type.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function AlertsView({ lang }: { lang: Lang }) {
  const { session, bumpRefresh } = useStore();
  const [alerts, setAlerts] = useState<AlertRow[] | null>(null);
  const [filter, setFilter] = useState<"all" | "unread" | "critical">("all");
  const isOwner = session?.role === "admin";

  const load = () => {
    pbGet<{ alerts: AlertRow[] }>("/api/alerts?limit=100").then((d) => setAlerts(d.alerts)).catch(() => setAlerts([]));
  };
  useEffect(() => { load(); }, [bumpRefresh]);

  const markAll = async () => {
    await pbPost("/api/alerts", { action: "readAll" }).catch(() => {});
    toast.success(t(lang, "markAllRead"));
    load();
  };
  const markOne = async (id: string) => {
    await pbPost("/api/alerts", { action: "read", id }).catch(() => {});
    load();
  };
  const sendTest = async () => {
    try {
      const r = await pbPost<{ delivered: boolean; reason: string }>("/api/alerts", { action: "test" });
      if (r.delivered) toast.success(t(lang, "testSent"));
      else toast.error(t(lang, "testFailed"));
      load();
    } catch { toast.error("..."); }
  };

  const filtered = (alerts ?? []).filter((a) =>
    filter === "unread" ? !a.readAt : filter === "critical" ? a.severity === "critical" : true
  );

  const counts = {
    total: alerts?.length ?? 0,
    unread: (alerts ?? []).filter((a) => !a.readAt).length,
    critical: (alerts ?? []).filter((a) => a.severity === "critical").length,
  };

  return (
    <div className="space-y-4 fade-up">
      <div className="grid gap-3 sm:grid-cols-3">
        {[
          { k: lang === "id" ? "Total peringatan" : "Total alerts", v: counts.total, tone: "var(--battery)", icon: <Bell className="h-4 w-4" /> },
          { k: lang === "id" ? "Belum dibaca" : "Unread", v: counts.unread, tone: "var(--solar)", icon: <Inbox className="h-4 w-4" /> },
          { k: t(lang, "sevCritical"), v: counts.critical, tone: "var(--destructive)", icon: <OctagonAlert className="h-4 w-4" /> },
        ].map((s) => (
          <div key={s.k} className="pb-card flex items-center gap-3 p-3.5">
            <span className="grid h-9 w-9 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${s.tone} 14%, transparent)`, color: s.tone }}>{s.icon}</span>
            <div>
              <div className="stat-num text-xl font-bold leading-none">{s.v}</div>
              <div className="mt-1 text-[10px] uppercase tracking-wider text-muted-foreground">{s.k}</div>
            </div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-full border border-border/60 bg-muted/30 p-0.5">
          {(["all", "unread", "critical"] as const).map((f) => (
            <button key={f} onClick={() => setFilter(f)}
              className={`rounded-full px-3 py-1 text-[11px] font-semibold transition-all ${filter === f ? "bg-background text-foreground shadow-sm ring-1 ring-border" : "text-muted-foreground hover:text-foreground"}`}>
              {f === "all" ? t(lang, "filterAll") : f === "unread" ? t(lang, "unread") : t(lang, "sevCritical")}
            </button>
          ))}
        </div>
        <Button variant="outline" size="sm" className="rounded-full text-xs" onClick={markAll}>
          <CheckCheck className="h-3.5 w-3.5 mr-1" />{t(lang, "markAllRead")}
        </Button>
        <Button variant="outline" size="sm" className="rounded-full text-xs" onClick={sendTest}>
          <Send className="h-3.5 w-3.5 mr-1" />{t(lang, "sendTestAlert")}
        </Button>
      </div>

      {!alerts ? (
        <div className="space-y-2">{[...Array(5)].map((_, i) => <Skeleton key={i} className="h-16 rounded-2xl" />)}</div>
      ) : filtered.length === 0 ? (
        <div className="pb-card grid place-items-center py-20 text-center">
          <Inbox className="h-10 w-10 text-muted-foreground/40" />
          <p className="mt-3 text-sm text-muted-foreground">{t(lang, "noAlerts")}</p>
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((a) => {
            const I = SEV_ICON[a.severity as keyof typeof SEV_ICON] ?? Info;
            const unread = !a.readAt;
            const tone = a.severity === "critical" ? "var(--destructive)" : a.severity === "warning" ? "var(--solar)" : "var(--battery)";
            return (
              <div key={a.id} className={`pb-card flex items-start gap-3 p-3.5 transition-opacity ${unread ? "" : "opacity-60"}`}>
                <div className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${tone} 14%, transparent)`, color: tone }}>
                  <I className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold">{typeLabel(a.type, lang)}</span>
                    {unread && <Badge className="rounded-full text-[9px] px-1.5 h-4">{t(lang, "unread")}</Badge>}
                    <span className="text-[11px] text-muted-foreground">{a.deviceName}</span>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">{a.message}</p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10px] text-muted-foreground">
                    <span title={fmtDateTime(a.ts)}>{timeAgo(a.ts)}</span>
                    <span>·</span>
                    <span className="inline-flex items-center gap-1">
                      <Bell className="h-2.5 w-2.5" />
                      {a.delivered ? t(lang, "telegramDelivered") : t(lang, "telegramSim")}
                    </span>
                  </div>
                </div>
                {unread && (
                  <Button variant="ghost" size="sm" className="shrink-0 rounded-full text-[11px]" onClick={() => markOne(a.id)}>
                    {t(lang, "markRead")}
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
