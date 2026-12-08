"use client";
// Devices view: cards grid + detail sheet (live stats, token reveal, writable settings 2 seksi DR-24, register map)
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  RadioTower, MapPin, User, BatteryMedium, Sun, Home, Thermometer, KeyRound, Copy, Check,
  AlertTriangle, ChevronDown, Lock, Eye, EyeOff, RefreshCw, History,
  Zap, ChevronRight, Activity, BatteryCharging, Leaf,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useStore } from "@/lib/store";
import { t, type DictKey } from "@/lib/i18n";
import {
  pbGet, pbPost, fmtW, fmtPct, timeAgo, daysUntil, fmtDate, fmtRp,
  type DeviceRow, type ProfileWritable, type Lang,
} from "@/lib/pb";
import { SocRing, Meter, EnergyFlow } from "./viz";

function CopyBtn({ text, lang }: { text: string; lang: Lang }) {
  const [ok, setOk] = useState(false);
  return (
    <Button
      variant="ghost" size="icon" className="h-7 w-7 rounded-full"
      aria-label={t(lang, "copy")}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setOk(true); toast.success(t(lang, "copied"));
          setTimeout(() => setOk(false), 1600);
        } catch { toast.error("Clipboard unavailable"); }
      }}
    >
      {ok ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
    </Button>
  );
}

function DaysRing({ days, total = 180 }: { days: number; total?: number }) {
  const pct = Math.max(0, Math.min(1, days / total));
  const r = 15, circ = 2 * Math.PI * r;
  return (
    <svg width="38" height="38" viewBox="0 0 38 38" aria-hidden>
      <circle cx="19" cy="19" r={r} fill="none" stroke="var(--muted)" strokeWidth="3.5" />
      <circle
        cx="19" cy="19" r={r} fill="none" stroke="currentColor" strokeWidth="3.5"
        strokeDasharray={circ} strokeDashoffset={circ * (1 - pct)}
        strokeLinecap="round" transform="rotate(-90 19 19)"
      />
      <text x="19" y="22" textAnchor="middle" fontSize="10" fontWeight="600" fill="currentColor">{days}</text>
    </svg>
  );
}

type CmdRow = { id: string; label: string; value: number; status: string; oldShown?: string | null; resultDetail?: string | null; createdAt?: string; resultAt?: string | null };

// Nilai register TOU disimpan sebagai angka HHMM (mis. 1730 = 17:30).
function hhmmToTime(n: number): string {
  if (!Number.isFinite(n)) return "";
  const h = Math.floor(n / 100) % 24;
  const m = n % 100;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}
function timeToHhmm(s: string): number {
  const [h, m] = s.split(":").map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return h * 100 + m;
}

function SettingRow({
  w, value, onApply, lang,
}: {
  w: ProfileWritable; value: string | number | boolean | undefined;
  onApply: (w: ProfileWritable, v: string | number | boolean) => void; lang: Lang;
}) {
  const [draft, setDraft] = useState<string | number | boolean>(value ?? "");
  useEffect(() => setDraft(value ?? ""), [value]);
  const changed = String(draft) !== String(value ?? "");

  const flagMask = (w.flags ?? []).reduce((a, f) => a | (1 << f.bit), 0);
  const currentNum = Number(draft) || 0;
  const currentBits = currentNum & flagMask;
  const flagCombos = (w.flags ?? []).length
    ? Array.from({ length: 1 << (w.flags?.length ?? 0) }, (_, i) => {
        const bits = (w.flags ?? []).reduce((acc, f, idx) => acc | (((i >> idx) & 1) ? (1 << f.bit) : 0), 0);
        const label = i === 0
          ? "Off"
          : (w.flags ?? []).filter((_, idx) => (i >> idx) & 1).map((f) => f.label).join(" + ");
        return { bits, label };
      })
    : [];
  const selectedChoice = w.choices?.find((c) => String(c.value) === String(draft));
  const emptyDraft = draft === "";

  return (
    <div className="flex items-center justify-between gap-3 py-1">
      <div className="min-w-0">
        <div className="flex items-center gap-1.5 text-sm">
          <span className="truncate">{w.label}</span>
          {w.danger && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="inline-flex items-center rounded-full border border-border px-1.5 py-px text-[9px] font-semibold uppercase text-destructive cursor-help shrink-0">
                  {t(lang, "dangerSetting")}
                </span>
              </TooltipTrigger>
              <TooltipContent side="top" className="max-w-56 text-xs">{w.dangerNote}</TooltipContent>
            </Tooltip>
          )}
        </div>
        {w.hint && <div className="mt-0.5 text-[10px] leading-tight text-muted-foreground/80">{w.hint}</div>}
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {w.options ? (
          <Select value={String(draft)} onValueChange={(v) => setDraft(v)}>
            <SelectTrigger className="h-8 rounded-full text-xs w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {w.options.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}
            </SelectContent>
          </Select>
        ) : w.choices ? (
          <Select
            value={selectedChoice ? String(selectedChoice.value) : ""}
            onValueChange={(v) => setDraft(Number(v))}
          >
            <SelectTrigger className="h-8 rounded-full text-xs w-44">
              <SelectValue placeholder="—" />
            </SelectTrigger>
            <SelectContent>
              {w.choices.map((c) => (
                <SelectItem key={c.value} value={String(c.value)}>{c.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : w.type === "bool" ? (
          <Switch
            checked={draft === true || draft === "true"}
            onCheckedChange={(v) => setDraft(v)}
          />
        ) : w.type === "time" ? (
          <Input
            type="time"
            className="h-8 w-28 rounded-full text-xs"
            value={emptyDraft ? "" : hhmmToTime(Number(draft))}
            onChange={(e) => setDraft(timeToHhmm(e.target.value))}
          />
        ) : w.type === "number" ? (
          <Input
            type="number"
            inputMode="numeric"
            className="h-8 w-24 rounded-full text-right text-xs tabular-nums"
            min={w.min} max={w.max} step={w.step}
            value={emptyDraft ? "" : String(draft)}
            onChange={(e) => setDraft(e.target.value === "" ? "" : Number(e.target.value))}
          />
        ) : w.type === "flags" && w.flags ? (
          <Select
            value={String(currentBits)}
            onValueChange={(v) => setDraft((currentNum & ~flagMask) | Number(v))}
          >
            <SelectTrigger className="h-8 rounded-full text-xs w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {flagCombos.map((c) => (
                <SelectItem key={c.bits} value={String(c.bits)}>{c.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <div className="flex items-center gap-2">
            <Slider
              className="w-24"
              min={w.min ?? 0} max={w.max ?? 100} step={w.step ?? 1}
              value={[Number(draft) || w.min || 0]}
              onValueChange={(v) => setDraft(v[0])}
            />
            <span className="text-xs tabular-nums w-7 text-right">{String(draft)}</span>
          </div>
        )}
        <Button size="sm" variant={changed ? "default" : "outline"} className="rounded-full text-[11px] h-8 px-3"
          disabled={!changed}
          onClick={() => onApply(w, draft)}>
          {t(lang, "applyBtn")}
        </Button>
      </div>
    </div>
  );
}

function WritableSettings({ device, lang }: { device: DeviceRow; lang: Lang }) {
  const { profiles, bumpRefresh } = useStore();
  const profile = profiles.find((p) => p.key === device.profileKey);
  const [values, setValues] = useState<Record<string, string | number | boolean>>({});
  const [syncedAt, setSyncedAt] = useState<string | null>(null);
  const [pending, setPending] = useState<CmdRow[]>([]);
  const [recent, setRecent] = useState<CmdRow[]>([]);
  const [confirmSpec, setConfirmSpec] = useState<{ w: ProfileWritable; v: string | number | boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = () => {
    pbGet<{ values: Record<string, string | number | boolean>; syncedAt: string | null; pending: CmdRow[]; recent: CmdRow[] }>(
      `/api/device-settings?deviceId=${device.id}`
    ).then((d) => {
      setValues(d.values);
      setSyncedAt(d.syncedAt ?? null);
      setPending(d.pending ?? []);
      setRecent(d.recent ?? []);
    }).catch(() => {});
  };
  useEffect(() => { reload(); }, [device.id]);

  if (!profile || profile.writable.length === 0) {
    return (
      <div className="flex items-start gap-2 rounded-xl border border-dashed border-border p-3 text-xs text-muted-foreground">
        <Lock className="h-3.5 w-3.5 mt-0.5 shrink-0" />
        {t(lang, "noWritable")}
      </div>
    );
  }

  const send = async (w: ProfileWritable, v: string | number | boolean, confirmDanger = false) => {
    setBusy(true);
    try {
      const r = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceId: device.id, key: w.id, value: v, confirmDanger }),
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok) {
        toast.success(t(lang, "appliedQueued"));
        reload();
        bumpRefresh();
      } else if (r.status === 428) {
        setConfirmSpec({ w, v });
      } else if (r.status === 429) {
        toast.error(t(lang, "rateLimitedMsg"));
      } else if (r.status === 409) {
        toast.error(t(lang, "queueBusyMsg"));
      } else if (r.status === 400) {
        toast.error(`${t(lang, "outOfRangeMsg")}${j?.detail ? `: ${j.detail}` : ""}`);
      } else {
        toast.error(`${r.status}`);
      }
    } catch {
      toast.error(lang === "id" ? "Gagal mengirim perintah" : "Failed to send command");
    }
    setBusy(false);
  };

  const common = profile.writable.filter((w) => !w.danger);
  const danger = profile.writable.filter((w) => w.danger);

  const statusChip = (s: string) => {
    const map: Record<string, [DictKey, string]> = {
      pending: ["cmdStatusPending", "text-muted-foreground"],
      sent: ["cmdStatusSent", "text-foreground"],
      ack_ok: ["cmdStatusAckOk", "text-foreground"],
      ack_fail: ["cmdStatusAckFail", "text-destructive"],
      expired: ["cmdStatusExpired", "text-muted-foreground"],
    };
    const [k, cls] = map[s] ?? ["cmdStatusPending", "text-muted-foreground"];
    return <Badge variant="outline" className={`rounded-full text-[9px] ${cls}`}>{t(lang, k)}</Badge>;
  };

  return (
    <TooltipProvider delayDuration={80}>
      <div className="space-y-4">
        {!syncedAt && (
          <div className="flex items-start gap-2 rounded-xl border border-dashed border-border p-3 text-xs text-muted-foreground">
            <RefreshCw className="h-3.5 w-3.5 mt-0.5 shrink-0" />
            <span>
              {lang === "id"
                ? "Belum ada pembacaan dari inverter. Dashboard akan menampilkan nilai asli inverter setelah device terhubung. Tidak ada nilai yang dikirim ke inverter sampai Anda menekan Terapkan."
                : "No reading from the inverter yet. The dashboard will show the inverter's actual values once the device connects. Nothing is sent to the inverter until you press Apply."}
            </span>
          </div>
        )}
        {common.length > 0 && (
          <div>
            <div className="text-[10px] font-semibold tracking-widest uppercase text-muted-foreground/70 mb-1.5">{t(lang, "sectionCommon")}</div>
            <div className="divide-y divide-border/60 rounded-xl border border-border px-3">
              {common.map((w) => (
                <SettingRow key={w.id} w={w} lang={lang} value={values[w.id]} onApply={(w, v) => send(w, v)} />
              ))}
            </div>
          </div>
        )}

        {danger.length > 0 && (
          <div>
            <div className="text-[10px] font-semibold tracking-widest uppercase text-destructive/80 mb-1.5 flex items-center gap-1">
              <AlertTriangle className="h-3 w-3" />{t(lang, "sectionDanger")}
            </div>
            <div className="divide-y divide-border/60 rounded-xl border border-border px-3">
              {danger.map((w) => (
                <SettingRow key={w.id} w={w} lang={lang} value={values[w.id]} onApply={(w, v) => send(w, v)} />
              ))}
            </div>
          </div>
        )}

        {(pending.length > 0 || recent.length > 0) && (
          <Collapsible>
            <CollapsibleTrigger className="flex w-full items-center justify-between rounded-xl border border-border px-3 py-2 text-xs font-medium hover:bg-muted/50">
              <span className="inline-flex items-center gap-1.5"><History className="h-3.5 w-3.5" />{t(lang, "cmdRecent")}</span>
              <span className="inline-flex items-center gap-2 text-[10px] text-muted-foreground">
                {pending.length > 0 && <span>{pending.length} {t(lang, "cmdPending")}</span>}
                <ChevronDown className="h-3.5 w-3.5" />
              </span>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="mt-2 space-y-1.5">
                {[...pending, ...recent].map((c) => (
                  <div key={c.id} className="flex items-center justify-between gap-2 rounded-lg bg-muted/40 px-2.5 py-1.5 text-[11px]">
                    <span className="font-medium truncate">{c.label}</span>
                    <span className="text-muted-foreground tabular-nums">{c.oldShown ? `${c.oldShown} → ` : ""}{c.value}</span>
                    {statusChip(c.status)}
                  </div>
                ))}
              </div>
            </CollapsibleContent>
          </Collapsible>
        )}

        {/* modal konfirmasi danger (DR-24): tampilkan old/new */}
        <AlertDialog open={!!confirmSpec} onOpenChange={(o) => !o && setConfirmSpec(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-destructive" /> {t(lang, "cmdConfirmTitle")}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {confirmSpec?.w.dangerNote} {t(lang, "cmdConfirmBody")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            {confirmSpec && (
              <div className="rounded-xl border border-border p-3 text-sm grid grid-cols-2 gap-3 text-center">
                <div>
                  <div className="text-[10px] text-muted-foreground mb-1">{t(lang, "cmdOld")}</div>
                  <div className="font-semibold">{String(values[confirmSpec.w.id] ?? "-")}</div>
                </div>
                <div>
                  <div className="text-[10px] text-muted-foreground mb-1">{t(lang, "cmdNew")}</div>
                  <div className="font-semibold">{String(confirmSpec.v)}</div>
                </div>
              </div>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel className="rounded-full">{t(lang, "cancel")}</AlertDialogCancel>
              <AlertDialogAction className="rounded-full bg-destructive text-white hover:bg-destructive/90"
                disabled={busy}
                onClick={() => {
                  if (confirmSpec) send(confirmSpec.w, confirmSpec.v, true);
                  setConfirmSpec(null);
                }}>
                {t(lang, "applyBtn")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </TooltipProvider>
  );
}

function TokenBox({ device, lang }: { device: DeviceRow; lang: Lang }) {
  const [revealed, setRevealed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reveal = async () => {
    setBusy(true);
    try {
      const r = await pbPost<{ token: string }>("/api/admin", { action: "reveal-token", deviceId: device.id });
      setRevealed(r.token);
    } catch { toast.error("Failed"); }
    setBusy(false);
  };
  const regen = async () => {
    if (!window.confirm(lang === "id" ? "Ganti token? Token lama langsung tidak berlaku." : "Regenerate token? The old token is revoked immediately.")) return;
    setBusy(true);
    try {
      const r = await pbPost<{ token: string }>("/api/admin", { action: "regenerate-token", deviceId: device.id });
      setRevealed(r.token);
      toast.warning(t(lang, "tokenRegenerated"));
    } catch { toast.error("Failed"); }
    setBusy(false);
  };

  return (
    <div className="rounded-xl border border-border p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium flex items-center gap-1.5"><KeyRound className="h-3 w-3" />{t(lang, "deviceToken")}</span>
        <div className="flex items-center gap-1">
          {revealed ? (
            <>
              <CopyBtn text={revealed} lang={lang} />
              <Button variant="ghost" size="icon" className="h-7 w-7 rounded-full" onClick={() => setRevealed(null)} aria-label={t(lang, "hideToken")}>
                <EyeOff className="h-3.5 w-3.5" />
              </Button>
            </>
          ) : (
            <Button variant="ghost" size="sm" className="rounded-full text-[11px] h-7" disabled={busy} onClick={reveal}>
              <Eye className="h-3 w-3 mr-1" />{t(lang, "revealToken")}
            </Button>
          )}
          <Button variant="ghost" size="sm" className="rounded-full text-[11px] h-7" disabled={busy} onClick={regen}>
            <RefreshCw className="h-3 w-3 mr-1" />{t(lang, "regenerateToken")}
          </Button>
        </div>
      </div>
      <code className="block rounded-lg bg-muted px-2.5 py-1.5 font-mono text-[11px] break-all select-all">
        {revealed ?? device.tokenMask}
      </code>
      <p className="text-[10px] text-muted-foreground leading-relaxed">{t(lang, "tokenShownOnceNote")}</p>
    </div>
  );
}

function DeviceDetail({ device, lang, open, onOpenChange }: { device: DeviceRow; lang: Lang; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { session, profiles, refreshTick, bumpRefresh } = useStore();
  const [live, setLive] = useState(device.latest ?? null);
  const [imgDraft, setImgDraft] = useState(device.imageUrl ?? "");

  useEffect(() => {
    if (open) setImgDraft(device.imageUrl ?? "");
  }, [open, device.id, device.imageUrl]);

  const saveImage = async () => {
    try {
      await pbPost("/api/device-image", { deviceId: device.id, imageUrl: imgDraft.trim() });
      toast.success(lang === "id" ? "Foto diperbarui" : "Photo updated");
      bumpRefresh();
      onOpenChange(false);
    } catch (e) { toast.error((e as { data?: { error?: string } }).data?.error ?? "Gagal"); }
  };
  const isOwner = session?.role === "admin";
  const profile = profiles.find((p) => p.key === device.profileKey);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    pbGet<{ devices: DeviceRow[] }>("/api/devices").then((d) => {
      if (!alive) return;
      const me = d.devices.find((x) => x.id === device.id);
      if (me) setLive(me.latest ?? null);
    }).catch(() => {});
    return () => { alive = false; };
  }, [open, device.id, refreshTick]);

  const sub = device.subscription;
  const daysLeft = sub ? (sub.daysLeft ?? daysUntil(sub.expiresAt)) : null;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-lg overflow-y-auto p-0" style={{ scrollbarWidth: "thin" }}>
        <SheetHeader className="px-5 pt-5 pb-3 border-b">
          <SheetTitle className="flex items-center gap-2 text-base">
            {device.name}
            <Badge variant="outline" className="rounded-full text-[10px] font-semibold">
              {device.status === "online" ? t(lang, "online") : t(lang, "offline")}
            </Badge>
          </SheetTitle>
          <SheetDescription className="text-xs">
            {profile?.vendor} {profile?.model} · {device.serial || "—"}
          </SheetDescription>
        </SheetHeader>

        <div className="px-5 py-4 space-y-5">
          {/* live stats */}
          {live ? (
            <div className="space-y-3">
              <div className="overflow-hidden rounded-2xl border border-border/60 bg-muted/20 p-1.5">
                <div className="flex items-center justify-between px-2 pt-1">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold"><Zap className="h-3.5 w-3.5 text-energy" />{lang === "id" ? "Aliran energi langsung" : "Live energy flow"}</span>
                  <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-semibold ${device.status === "online" ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" : "bg-muted text-muted-foreground"}`}>
                    <span className={`h-1.5 w-1.5 rounded-full ${device.status === "online" ? "bg-emerald-400" : "bg-muted-foreground"}`} />
                    {device.status === "online" ? t(lang, "online") : t(lang, "offline")}
                  </span>
                </div>
                <EnergyFlow
                  online={device.status === "online"}
                  pvW={live.pvW} loadW={live.loadW} battW={live.battW}
                  soc={live.soc} gridW={Math.max(0, live.gridW)}
                />
              </div>

              <div className="grid grid-cols-3 gap-2">
                {[
                  { icon: <Sun className="h-3.5 w-3.5" />, l: "PV", v: `${fmtW(live.pvW)} W`, tone: "var(--solar)" },
                  { icon: <Home className="h-3.5 w-3.5" />, l: t(lang, "loadPower"), v: `${fmtW(live.loadW)} W`, tone: "var(--battery)" },
                  { icon: live.battW < 0 ? <BatteryCharging className="h-3.5 w-3.5" /> : <BatteryMedium className="h-3.5 w-3.5" />, l: t(lang, "battery"), v: `${live.battW === 0 ? "" : live.battW < 0 ? "+" : "−"}${fmtW(Math.abs(live.battW))} W`, tone: "var(--grid)" },
                  { icon: <RadioTower className="h-3.5 w-3.5" />, l: t(lang, "grid"), v: `${fmtW(Math.max(0, live.gridW))} W`, tone: "var(--battery)" },
                  { icon: <Thermometer className="h-3.5 w-3.5" />, l: t(lang, "temp"), v: `${live.tempC.toFixed(1)}°C`, tone: "var(--energy)" },
                  { icon: <Activity className="h-3.5 w-3.5" />, l: "SOC", v: fmtPct(live.soc), tone: "var(--energy)" },
                ].map((s) => (
                  <div key={s.l} className="rounded-xl border border-border/60 bg-muted/20 p-2.5">
                    <div className="flex items-center gap-1 text-[10px] text-muted-foreground"><span style={{ color: s.tone }}>{s.icon}</span>{s.l}</div>
                    <div className="stat-num mt-0.5 text-[13px] font-semibold">{s.v}</div>
                  </div>
                ))}
              </div>

              <div className="flex items-center gap-4 rounded-2xl border border-border/60 bg-muted/20 p-3">
                <SocRing soc={live.soc} size={84} stroke={7} label="SOC" />
                <div className="min-w-0 flex-1 space-y-2">
                  <div>
                    <div className="mb-1 flex items-center justify-between text-[10px] text-muted-foreground">
                      <span>{lang === "id" ? "Baterai terisi" : "Battery level"}</span>
                      <span className="stat-num font-semibold text-foreground">{fmtPct(live.soc)}</span>
                    </div>
                    <Meter pct={live.soc} color="var(--energy)" height={7} />
                  </div>
                  <div className="flex items-center justify-between rounded-lg bg-background/40 px-2 py-1.5 text-[10px]">
                    <span className="flex items-center gap-1 text-muted-foreground"><Leaf className="h-3 w-3" />{lang === "id" ? "Status" : "State"}</span>
                    <span className="font-semibold">{live.battW < 0 ? (lang === "id" ? "Mengisi" : "Charging") : live.battW > 0 ? (lang === "id" ? "Menguras" : "Discharging") : (lang === "id" ? "Siaga" : "Idle")}</span>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-2xl border border-dashed border-border p-6 text-center">
              <RadioTower className="mx-auto h-6 w-6 text-muted-foreground/40" />
              <p className="mt-2 text-xs text-muted-foreground">{t(lang, "awaitingProvision")}</p>
            </div>
          )}

          {/* info rows */}
          <div className="space-y-2 text-sm">
            {[
              [t(lang, "location"), device.location ?? "-"],
              [t(lang, "owner"), device.owner?.name ?? t(lang, "unassigned")],
              [t(lang, "lastSeen"), device.lastSeenAt ? timeAgo(device.lastSeenAt) : t(lang, "devicesNever")],
            ].map(([k, v]) => (
              <div key={k} className="flex justify-between gap-3">
                <span className="text-muted-foreground text-xs flex items-center gap-1.5">{k}</span>
                <span className="text-xs font-medium">{v}</span>
              </div>
            ))}
          </div>

          {/* subscription */}
          <div className="rounded-xl border border-border p-3 flex items-center justify-between gap-3">
            <div className="text-xs space-y-1">
              <div className="flex items-center gap-2">
                <span className="font-semibold">{sub ? (t(lang, (`plan${sub.plan.toUpperCase()}` as DictKey)) || sub.plan) : t(lang, "noSubscription")}</span>
                {sub && (
                  <Badge variant="outline" className={`rounded-full text-[9px] ${sub.status === "active" ? "" : "text-destructive"}`}>
                    {sub.status === "active" ? t(lang, "active") : t(lang, "expired")}
                  </Badge>
                )}
              </div>
              {sub && (
                <div className="text-muted-foreground">
                  {t(lang, "expires")}: {fmtDate(sub.expiresAt)} · {fmtRp(sub.priceRp)}
                </div>
              )}
            </div>
            {daysLeft !== null && <DaysRing days={Math.max(0, daysLeft)} />}
          </div>

          {/* token (admin only, reveal-once + audit) */}
          {isOwner && <TokenBox device={device} lang={lang} />}

          {/* writable settings */}
          <div>
            <div className="text-xs font-semibold mb-2">{t(lang, "writableSettings")}</div>
            <WritableSettings device={device} lang={lang} />
          </div>

          {/* register map */}
          {profile && profile.metrics.length > 0 && (
            <Collapsible>
              <CollapsibleTrigger className="flex w-full items-center justify-between rounded-xl border border-border px-3 py-2 text-xs font-medium hover:bg-muted/50">
                {t(lang, "regMap")}
                <ChevronDown className="h-3.5 w-3.5" />
              </CollapsibleTrigger>
              <CollapsibleContent>
                <div className="mt-2 rounded-xl border border-border overflow-hidden">
                  <table className="w-full text-[11px]">
                    <thead className="bg-muted/60">
                      <tr>
                        <th className="text-left px-2.5 py-1.5 font-medium">{t(lang, "register")}</th>
                        <th className="text-left px-2.5 py-1.5 font-medium">Unit</th>
                        <th className="text-left px-2.5 py-1.5 font-medium">{t(lang, "access")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {profile.metrics.map((m) => (
                        <tr key={m.name} className="border-t border-border">
                          <td className="px-2.5 py-1.5 font-mono">{m.register}</td>
                          <td className="px-2.5 py-1.5">{m.unit}</td>
                          <td className="px-2.5 py-1.5">{m.access}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </CollapsibleContent>
            </Collapsible>
          )}

          {/* foto inverter */}
          <div className="space-y-2">
            <div className="text-xs font-semibold">{lang === "id" ? "Foto inverter" : "Inverter photo"}</div>
            <div className="flex gap-2">
              <Input value={imgDraft} onChange={(e) => setImgDraft(e.target.value)} placeholder="https://contoh.com/foto-inverter.jpg" className="h-9 text-xs" />
              <Button size="sm" className="h-9 shrink-0 rounded-full px-3 text-xs" onClick={() => void saveImage()}>
                {lang === "id" ? "Simpan" : "Save"}
              </Button>
            </div>
            <p className="text-[10px] text-muted-foreground">
              {lang === "id"
                ? "Tempel URL gambar inverter (harus diawali http:// atau https://). Kosongkan lalu Simpan untuk kembali ke ilustrasi bawaan di kartu perangkat."
                : "Paste an inverter image URL (must start with http:// or https://). Clear it and Save to fall back to the built-in illustration on the device card."}
            </p>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

// Ilustrasi inverter untuk panel kiri kartu device (pengganti foto produk).
function InverterArt({ soc, online }: { soc: number; online: boolean }) {
  const bars = Math.round(Math.min(100, Math.max(0, soc)) / 25);
  return (
    <svg viewBox="0 0 150 170" className="h-auto w-full" aria-hidden>
      <rect x="38" y="20" width="74" height="120" rx="10" fill="rgba(255,255,255,0.10)" stroke="rgba(255,255,255,0.55)" strokeWidth="2" />
      <rect x="52" y="36" width="46" height="36" rx="4" fill="rgba(2,6,23,0.55)" stroke="rgba(255,255,255,0.35)" />
      <path d="M79 41 L68 58 H74 L70 68 L83 51 H77 Z" fill="#fbbf24" />
      {[0, 1, 2, 3].map((i) => (
        <rect key={i} x={56 + i * 11} y="82" width="7" height="10" rx="1.5" fill={i < bars ? "#38bdf8" : "rgba(255,255,255,0.25)"} />
      ))}
      <circle cx="60" cy="106" r="4" fill={online ? "#34d399" : "#94a3b8"} />
      <circle cx="60" cy="106" r="7.5" fill="none" stroke={online ? "#34d399" : "#94a3b8"} strokeOpacity="0.5" />
      {[116, 123, 130].map((y) => (
        <line key={y} x1="54" y1={y} x2="96" y2={y} stroke="rgba(255,255,255,0.30)" strokeWidth="3" strokeLinecap="round" />
      ))}
      <rect x="56" y="140" width="12" height="8" rx="2" fill="rgba(255,255,255,0.45)" />
      <rect x="82" y="140" width="12" height="8" rx="2" fill="rgba(255,255,255,0.45)" />
    </svg>
  );
}

export function DevicesView({ lang }: { lang: Lang }) {
  const { devices, refreshTick, session, profiles } = useStore();
  const [openId, setOpenId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<"up" | "offline" | null>(null);
  const isOwner = session?.role === "admin";

  const visible = useMemo(
    () => devices.filter((d) => isOwner || d.owner?.id === session?.id),
    [devices, session, isOwner]
  );

  if (!visible.length) {
    return (
      <div className="grid place-items-center py-24 text-center">
        <RadioTower className="h-10 w-10 text-muted-foreground/40" />
        <p className="mt-3 text-sm text-muted-foreground">
          {isOwner ? (lang === "id" ? "Belum ada perangkat — mulai dari Admin → Onboarding." : "No devices yet — start from Admin → Onboarding.") : (lang === "id" ? "Belum ada perangkat yang ditugaskan ke Anda." : "No devices assigned to you yet.")}
        </p>
      </div>
    );
  }

  const online = visible.filter((d) => d.status === "online").length;
  const shown = visible.filter((d) =>
    statusFilter === "up" ? d.status === "online" : statusFilter === "offline" ? d.status !== "online" : true
  );

  return (
    <div className="space-y-4 fade-up">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="eyebrow">{lang === "id" ? "Armada perangkat" : "Device fleet"}</div>
          <h2 className="mt-1 text-xl font-bold tracking-tight">
            {visible.length} {lang === "id" ? "perangkat" : "devices"}
          </h2>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            {online} {lang === "id" ? "online" : "online"} · {visible.length - online} {lang === "id" ? "offline" : "offline"}
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5">
          <button
            type="button" aria-pressed={statusFilter === "up"}
            onClick={() => setStatusFilter((f) => (f === "up" ? null : "up"))}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--solar)] ${statusFilter === "up" ? "border-emerald-400/70 bg-emerald-500/25 text-emerald-700 dark:text-emerald-300" : "border-emerald-500/25 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20"}`}
          >
            <Activity className="h-3.5 w-3.5" /> {online} up
          </button>
          <button
            type="button" aria-pressed={statusFilter === "offline"}
            onClick={() => setStatusFilter((f) => (f === "offline" ? null : "offline"))}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--solar)] ${statusFilter === "offline" ? "border-border bg-muted text-foreground" : "border-border/60 bg-muted/40 text-muted-foreground hover:bg-muted/70 hover:text-foreground"}`}
          >
            {visible.length - online} offline
          </button>
        </span>
      </div>

      {shown.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
          {statusFilter === "up"
            ? (lang === "id" ? "Tidak ada perangkat yang up saat ini." : "No up devices right now.")
            : (lang === "id" ? "Semua perangkat up, tidak ada yang offline." : "All devices are up, none offline.")}
        </div>
      ) : (
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {shown.map((d) => {
          const daysLeft = d.subscription ? (d.subscription.daysLeft ?? daysUntil(d.subscription.expiresAt)) : null;
          const expired = d.subscription?.status !== "active";
          const isOnline = d.status === "online";
          return (
            <button key={d.id} onClick={() => setOpenId(d.id)} className="group block h-full w-full text-left">
              <div className={`pb-card flex h-full overflow-hidden p-0 ${expired ? "opacity-90" : ""}`}>
                <div
                  className="relative w-[36%] shrink-0 overflow-hidden"
                  style={{ background: d.imageUrl ? "#111111" : "radial-gradient(130% 130% at 25% 15%, #38bdf8 0%, #0369a1 48%, #082f49 100%)" }}
                >
                  {d.imageUrl ? (
                    <img
                      src={d.imageUrl} alt="" referrerPolicy="no-referrer"
                      className="absolute inset-0 h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center p-3">
                      <span aria-hidden className="pointer-events-none absolute -right-8 -top-8 h-28 w-28 rounded-full bg-white/25 blur-2xl" />
                      <div className={`relative w-full max-w-[110px] ${isOnline ? "" : "opacity-60 saturate-50"}`}>
                        <InverterArt soc={d.latest?.soc ?? 0} online={isOnline} />
                      </div>
                    </div>
                  )}
                  <span className={`absolute left-2.5 top-2.5 h-2 w-2 rounded-full ${isOnline ? "bg-emerald-400 pulse-dot" : "bg-white/40"}`} />
                </div>

                <div className="flex min-w-0 flex-1 flex-col p-4">
                  <div className="flex items-start justify-between gap-2">
                    <span className="stat-num min-w-0 truncate text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                      {(() => { const prof = profiles.find((p) => p.key === d.profileKey); return prof ? [prof.vendor, prof.model].filter(Boolean).join(" ") : `Code #${d.serial ?? d.id.slice(0, 8).toUpperCase()}`; })()}
                    </span>
                  </div>

                  <div className="mt-1.5 truncate text-sm font-semibold tracking-tight">{d.name}</div>
                  <p className="mt-0.5 flex items-start gap-1 text-[11px] leading-snug text-muted-foreground">
                    <MapPin className="mt-px h-3 w-3 shrink-0" />
                    <span className="line-clamp-2">{d.location ?? "-"}</span>
                  </p>

                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[10px]">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-muted/40 px-2 py-0.5 font-medium">
                      <span className={`h-1.5 w-1.5 rounded-full ${isOnline ? "bg-emerald-400" : "bg-muted-foreground/50"}`} />
                      {isOnline ? t(lang, "online") : t(lang, "offline")}
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-muted/40 px-2 py-0.5 font-medium">
                      SOC {d.latest ? fmtPct(d.latest.soc) : "–"}
                    </span>
                    <span className="stat-num text-[11px] text-muted-foreground">
                      {d.latest ? `${lang === "id" ? "Beban" : "Load"} ${fmtW(d.latest.loadW)} W · ${lang === "id" ? "Baterai" : "Batt."} ${d.latest.battW === 0 ? "" : d.latest.battW < 0 ? "+" : "−"}${fmtW(Math.abs(d.latest.battW))} W` : "–"}
                    </span>
                  </div>

                  <div className="mt-auto">
                    <div className="mt-3 flex items-end justify-between gap-3 border-t border-border/50 pt-2.5">
                      <span className="flex min-w-0 items-center gap-1 self-end text-[11px] leading-none text-muted-foreground">
                        <User className="h-3 w-3 shrink-0" />
                        <span className="truncate">{d.owner?.name ?? t(lang, "unassigned")}</span>
                      </span>
                      <span className="flex shrink-0 flex-col items-end gap-0.5">
                        {d.subscription ? (
                          <span className={`text-[11px] font-medium ${expired ? "text-destructive" : ""}`}>
                            {expired ? t(lang, "expired") : `${daysLeft} ${t(lang, "daysLeft")}`}
                          </span>
                        ) : (
                          <Badge variant="outline" className="rounded-full text-[10px]">{t(lang, "noSubscription")}</Badge>
                        )}
                        <span className="stat-num text-xl font-bold leading-none">
                          {d.latest ? fmtW(d.latest.pvW) : "–"}<span className="ml-0.5 text-[11px] font-medium text-muted-foreground">W</span>
                        </span>
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </button>
          );
        })}
      </div>
      )}
      {visible.filter((d) => d.id === openId).map((d) => (
        <DeviceDetail key={d.id} device={d} lang={lang} open={true} onOpenChange={(o) => !o && setOpenId(null)} />
      ))}
    </div>
  );
}
