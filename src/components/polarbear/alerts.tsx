"use client";
// Alerts view — severity list, mark read, test alert (admin)
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, OctagonAlert, Info, Bell, CheckCheck, Send, Inbox } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useStore } from "@/lib/store";
import { t, type DictKey } from "@/lib/i18n";
import { pbGet, pbPost, fmtDateTime, timeAgo, type Lang } from "@/lib/pb";

type AlertRow = {
  id: string; deviceId: string; type: string; severity: string; message: string;
  ts: string; readAt: string | null; delivered: boolean;
  deviceName?: string;
};

const SEV_ICON = { critical: OctagonAlert, warning: AlertTriangle, info: Info } as const;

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

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-full border border-border p-0.5">
          {(["all", "unread", "critical"] as const).map((f) => (
            <button key={f} onClick={() => setFilter(f)}
              className={`px-3 py-1 rounded-full text-xs font-medium transition-colors ${filter === f ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>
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
        <div className="grid place-items-center py-20 text-center">
          <Inbox className="h-10 w-10 text-muted-foreground/40" />
          <p className="mt-3 text-sm text-muted-foreground">{t(lang, "noAlerts")}</p>
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((a) => {
            const I = SEV_ICON[a.severity as keyof typeof SEV_ICON] ?? Info;
            const unread = !a.readAt;
            return (
              <Card key={a.id} className={`rounded-2xl transition-opacity ${unread ? "" : "opacity-60"}`}>
                <CardContent className="p-3.5 flex items-start gap-3">
                  <div className={`mt-0.5 shrink-0 rounded-full p-2 border border-border ${a.severity === "critical" ? "text-destructive" : a.severity === "warning" ? "text-foreground" : "text-muted-foreground"}`}>
                    <I className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold">{t(lang, (`type${a.type[0].toUpperCase()}${a.type.slice(1).replace(/_([a-z])/g, (_, c) => c.toUpperCase())}`) as DictKey) ?? a.type}</span>
                      {unread && <Badge className="rounded-full text-[9px] px-1.5 h-4">{t(lang, "unread")}</Badge>}
                      <span className="text-[11px] text-muted-foreground">{a.deviceName}</span>
                    </div>
                    <p className="text-xs text-muted-foreground mt-1">{a.message}</p>
                    <div className="flex flex-wrap items-center gap-2 mt-1.5 text-[10px] text-muted-foreground">
                      <span title={fmtDateTime(a.ts)}>{timeAgo(a.ts)}</span>
                      <span>·</span>
                      <span className="inline-flex items-center gap-1">
                        <Bell className="h-2.5 w-2.5" />
                        {a.delivered ? t(lang, "telegramDelivered") : t(lang, "telegramSim")}
                      </span>
                    </div>
                  </div>
                  {unread && (
                    <Button variant="ghost" size="sm" className="rounded-full text-[11px] shrink-0" onClick={() => markOne(a.id)}>
                      {t(lang, "markRead")}
                    </Button>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
