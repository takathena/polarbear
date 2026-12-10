"use client";
// Admin panel — F-1: wizard onboarding (DR-25), langganan (DR-18/03), users (DR-15/30),
// audit insert-only, simulator ingest server-side, banner reminder H-7/H-1 (DR-19)
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  Plus, KeyRound, Copy, Check, RadioTower, UserPlus, ShieldCheck,
  Zap, RotateCcw, Ban, CircleCheck, Cpu, ArrowRight, RefreshCw, LayoutDashboard, Eye, EyeOff, History,
  Wallet, TicketPercent, Megaphone, LifeBuoy, Clock, MapPin, User,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import type { LucideIcon } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import { BusinessTab, CouponsTab, BroadcastTab, AssistTab, PlansTab, ProfilesTab } from "@/components/polarbear/admin-features";
import { useStore } from "@/lib/store";
import { t, type DictKey } from "@/lib/i18n";
import {
  pbGet, pbPost, fmtRp, fmtDate, timeAgo, fmtDateTime,
  type DeviceRow, type Lang, type PlanRow,
} from "@/lib/pb";
import { InverterArt } from "@/components/polarbear/devices";

type MetaUser = { id: string; name: string; email: string; role: string; isActive?: boolean; rateRpPerKwh: number };
type Overview = {
  counts: { users: number; devices: number; activeSubs: number; expiredSubs: number };
  expiring: { deviceId: string; deviceName: string; expiresAt: string; daysLeft: number }[];
};
type AuditRow = {
  id: string; actor: string; action: string; target: string | null;
  oldVal: string | null; newVal: string | null; status: string; detail: string | null; ts: string;
};

function CopyField({ label, value, lang }: { label: string; value: string; lang: Lang }) {
  const [ok, setOk] = useState(false);
  return (
    <div>
      <div className="text-[10px] text-muted-foreground mb-1">{label}</div>
      <div className="flex items-center gap-1 rounded-xl border border-border bg-muted/40 px-2.5 py-1.5">
        <code className="flex-1 font-mono text-[11px] break-all select-all">{value}</code>
        <Button variant="ghost" size="icon" className="h-6 w-6 rounded-full shrink-0"
          onClick={async () => {
            await navigator.clipboard.writeText(value).catch(() => {});
            setOk(true); setTimeout(() => setOk(false), 1500);
          }} aria-label={t(lang, "copy")}>
          {ok ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
        </Button>
      </div>
    </div>
  );
}

// ---------------- Onboarding wizard (DR-25: user → profil → token → langganan) ----------------
function OnboardWizard({ lang, users, serverUrl, reloadUsers }: {
  lang: Lang; users: MetaUser[]; serverUrl: string; reloadUsers: () => void;
}) {
  const { profiles, bumpRefresh } = useStore();
  const [step, setStep] = useState(1);
  const [userMode, setUserMode] = useState<"existing" | "new">("existing");
  const [ownerId, setOwnerId] = useState<string>("none");
  const [nuName, setNuName] = useState("");
  const [nuEmail, setNuEmail] = useState("");
  const [nuPass, setNuPass] = useState("");
  const [profileKey, setProfileKey] = useState(profiles[0]?.key ?? "");
  const [name, setName] = useState("");
  const [serial, setSerial] = useState("");
  const [location, setLocation] = useState("");
  const [created, setCreated] = useState<{ id: string; name: string } | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [tokenVisible, setTokenVisible] = useState(true);
  const [plan, setPlan] = useState<string>("m3");
  const [customDays, setCustomDays] = useState("90");
  const [price, setPrice] = useState("45000");
  const [plans, setPlans] = useState<PlanRow[]>([]);
  const [method, setMethod] = useState("transfer");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    pbGet<{ plans: PlanRow[] }>("/api/plans")
      .then((r) => {
        const paid = (r.plans ?? []).filter((p) => p.active && !p.isTrial);
        setPlans(paid);
        const pick = paid.find((p) => p.key === "m3") ?? paid[0];
        if (pick) {
          setPlan(pick.key);
          setPrice(String(Math.round(pick.priceRp)));
        }
      })
      .catch(() => {});
  }, []);

  const steps: DictKey[] = ["onbStepUser", "onbStep1", "onbStep2", "onbStep4"];

  const finishUser = async (): Promise<string | null | undefined> => {
    if (userMode === "existing") return ownerId === "none" ? null : ownerId;
    // buat user baru (DR-15, DR-30)
    if (!nuName || !nuEmail || nuPass.length < 8) {
      toast.error(t(lang, "passwordNeeded"));
      return undefined;
    }
    try {
      const r = await pbPost<{ user: MetaUser }>("/api/admin", {
        action: "create-user", name: nuName, email: nuEmail, password: nuPass, role: "client",
      });
      reloadUsers();
      toast.success(`${r.user.name} — ${r.user.email}`);
      return r.user.id;
    } catch (e: unknown) {
      const msg = (e as { data?: { error?: string } }).data?.error;
      toast.error(msg === "email_exists" ? (lang === "id" ? "Email sudah dipakai" : "Email already in use") : "Failed");
      return undefined;
    }
  };

  const createDevice = async () => {
    if (!name) { toast.error(lang === "id" ? "Nama perangkat wajib diisi" : "Device name is required"); return; }
    setBusy(true);
    try {
      const ownerUserId = await finishUser();
      if (ownerUserId === undefined) { setBusy(false); return; }
      const r = await pbPost<{ device: { id: string; name: string }; token: string }>("/api/admin", {
        action: "onboard", name, serial, profileKey, location, ownerUserId: ownerUserId ?? null,
      });
      setCreated(r.device);
      setToken(r.token); // tampil 1x (DR-32)
      setStep(3);
    } catch (e: unknown) {
      const msg = (e as { data?: { error?: string } }).data?.error;
      toast.error(msg === "serial_exists" ? (lang === "id" ? "Serial sudah terdaftar" : "Serial already exists") : "Failed");
    }
    setBusy(false);
  };

  const activate = async () => {
    if (!created) return;
    setBusy(true);
    try {
      await pbPost("/api/admin", {
        action: "activate-subscription", deviceId: created.id, plan,
        days: plan === "custom" ? Number(customDays) || 90 : undefined,
        priceRp: Number(price) || 0,
        method, note, recordPayment: true,
      });
      toast.success(t(lang, "onbDone"));
      bumpRefresh();
      setStep(4);
    } catch { toast.error("Failed"); }
    setBusy(false);
  };

  const reset = () => {
    setStep(1); setCreated(null); setToken(null); setName(""); setSerial(""); setLocation("");
    setNuName(""); setNuEmail(""); setNuPass("");
  };

  return (
    <Card className="rounded-2xl">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm font-semibold flex items-center gap-2"><Plus className="h-4 w-4" />{t(lang, "tabOnboard")}</CardTitle>
        <div className="flex items-center gap-1.5 pt-1 flex-wrap">
          {steps.map((s, i) => (
            <div key={s} className="flex items-center gap-1.5">
              <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium border transition-colors ${
                step > i + 1 ? "border-border bg-muted text-muted-foreground line-through" :
                step === i + 1 ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted-foreground"}`}>
                <span className={`h-1.5 w-1.5 rounded-full ${step >= i + 1 ? "bg-current" : "bg-muted-foreground/40"}`}></span>
                {t(lang, s)}
              </span>
              {i < steps.length - 1 && <ArrowRight className="h-3 w-3 text-muted-foreground/50" />}
            </div>
          ))}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {step === 1 && (
          <div className="space-y-4">
            <div className="inline-flex rounded-full border border-border p-0.5">
              {(["existing", "new"] as const).map((m) => (
                <button key={m} onClick={() => setUserMode(m)}
                  className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${userMode === m ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}>
                  {t(lang, m === "existing" ? "onbUseExisting" : "onbCreateNew")}
                </button>
              ))}
            </div>
            {userMode === "existing" ? (
              <label className="text-xs space-y-1.5 block">
                <span className="text-muted-foreground">{t(lang, "onbPickUser")}</span>
                <Select value={ownerId} onValueChange={setOwnerId}>
                  <SelectTrigger className="h-9 rounded-full w-72"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">{t(lang, "none")}</SelectItem>
                    {users.filter((u) => u.isActive !== false).map((u) => (
                      <SelectItem key={u.id} value={u.id}>{u.name} · {u.email}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
            ) : (
              <div className="grid gap-3 md:grid-cols-3">
                <label className="text-xs space-y-1.5 block">
                  <span className="text-muted-foreground">{t(lang, "onbNewUserName")}</span>
                  <Input className="rounded-full h-9" value={nuName} onChange={(e) => setNuName(e.target.value)} />
                </label>
                <label className="text-xs space-y-1.5 block">
                  <span className="text-muted-foreground">{t(lang, "onbNewUserEmail")}</span>
                  <Input className="rounded-full h-9" type="email" value={nuEmail} onChange={(e) => setNuEmail(e.target.value)} />
                </label>
                <label className="text-xs space-y-1.5 block">
                  <span className="text-muted-foreground">{t(lang, "onbNewUserPass")}</span>
                  <Input className="rounded-full h-9" type="password" value={nuPass} onChange={(e) => setNuPass(e.target.value)} placeholder="min. 8 karakter" />
                </label>
              </div>
            )}
            <Button className="rounded-full" onClick={() => { if (userMode === "new" && (!nuName || !nuEmail || nuPass.length < 8)) { toast.error(t(lang, "passwordNeeded")); return; } setStep(2); }}>
              {t(lang, "onbStep1")} <ArrowRight className="h-3.5 w-3.5 ml-1" />
            </Button>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <div className="grid gap-2 md:grid-cols-3">
              {profiles.map((p) => (
                <button key={p.key} onClick={() => setProfileKey(p.key)}
                  className={`text-left rounded-xl border p-3 transition-all ${profileKey === p.key ? "border-primary ring-1 ring-primary bg-muted/30" : "border-border hover:bg-muted/40"}`}>
                  <div className="text-sm font-semibold">{p.vendor}</div>
                  <div className="text-xs text-muted-foreground">{p.model}</div>
                  <div className="mt-1.5 flex gap-1">
                    <Badge variant="outline" className="rounded-full text-[9px]">Modbus</Badge>
                    <Badge variant="outline" className="rounded-full text-[9px]">{p.writable.length} write</Badge>
                  </div>
                </button>
              ))}
            </div>
            <div className="grid gap-3 md:grid-cols-3">
              <label className="text-xs space-y-1.5 block">
                <span className="text-muted-foreground">{t(lang, "onbName")}</span>
                <Input className="rounded-full h-9" value={name} onChange={(e) => setName(e.target.value)} placeholder={lang === "id" ? "mis. Inverter Gudang" : "e.g. Warehouse Inverter"} />
              </label>
              <label className="text-xs space-y-1.5 block">
                <span className="text-muted-foreground">{t(lang, "onbSerial")}</span>
                <Input className="rounded-full h-9" value={serial} onChange={(e) => setSerial(e.target.value)} placeholder="SN-... (opsional)" />
              </label>
              <label className="text-xs space-y-1.5 block">
                <span className="text-muted-foreground">{t(lang, "location")}</span>
                <Input className="rounded-full h-9" value={location} onChange={(e) => setLocation(e.target.value)} placeholder={lang === "id" ? "Kota / bangunan" : "City / building"} />
              </label>
            </div>
            <Button className="rounded-full" onClick={createDevice} disabled={busy}>
              <KeyRound className="h-4 w-4 mr-1.5" />{busy ? "..." : t(lang, "onbGenerate")}
            </Button>
          </div>
        )}

        {step === 3 && created && token && (
          <div className="space-y-3">
            <div className="rounded-xl border border-dashed border-border p-3 text-xs text-muted-foreground flex items-start gap-2">
              <ShieldCheck className="h-4 w-4 mt-0.5 shrink-0" />
              {t(lang, "onbProvNote")}
            </div>
            <CopyField label={t(lang, "serverUrl")} value={serverUrl || "(atur di Pengaturan → Server)"} lang={lang} />
            <div>
              <div className="text-[10px] text-muted-foreground mb-1 flex items-center justify-between">
                <span>{t(lang, "deviceToken")}</span>
                <button className="inline-flex items-center gap-1 hover:text-foreground" onClick={() => setTokenVisible((v) => !v)}>
                  {tokenVisible ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                </button>
              </div>
              <div className="flex items-center gap-1 rounded-xl border border-primary/60 bg-muted/40 px-2.5 py-1.5">
                <code className="flex-1 font-mono text-[11px] break-all select-all font-bold">
                  {tokenVisible ? token : "pb_" + "•".repeat(32)}
                </code>
                <Button variant="ghost" size="icon" className="h-6 w-6 rounded-full shrink-0"
                  onClick={async () => { await navigator.clipboard.writeText(token).catch(() => {}); toast.success(t(lang, "copied")); }}>
                  <Copy className="h-3 w-3" />
                </Button>
              </div>
              <p className="text-[10px] text-muted-foreground mt-1">{t(lang, "tokenShownOnceNote")}</p>
            </div>
            <div className="rounded-xl bg-muted/50 p-3 font-mono text-[11px] leading-relaxed overflow-x-auto">
              <div className="text-muted-foreground">POST /api/ingest</div>
              <div>Content-Type: application/json</div>
              <div>X-Device-Token: {token.slice(0, 11)}…</div>
              <div className="text-muted-foreground">{`{"ok":true,"slave":1,"input_raw":[…90],"holding_raw":[…45],"error":null}`}</div>
            </div>
            <Button className="rounded-full" onClick={() => setStep(4)}>
              {t(lang, "onbStep4")} <ArrowRight className="h-3.5 w-3.5 ml-1" />
            </Button>
          </div>
        )}

        {step >= 4 && created && (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              {plans.map((p) => (
                <button key={p.key} onClick={() => { setPlan(p.key); setPrice(String(Math.round(p.priceRp))); }}
                  className={`rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${plan === p.key ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-muted/40"}`}>
                  {lang === "id" ? p.labelId : p.labelEn} · {p.days}d
                </button>
              ))}
              <button onClick={() => setPlan("custom")}
                className={`rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${plan === "custom" ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-muted/40"}`}>
                {t(lang, "planCustom")}
              </button>
            </div>
            {plan === "custom" && (
              <label className="text-xs space-y-1.5 block max-w-44">
                <span className="text-muted-foreground">{t(lang, "onbCustomDays")}</span>
                <Input className="rounded-full h-9" value={customDays} onChange={(e) => setCustomDays(e.target.value)} inputMode="numeric" />
              </label>
            )}
            <div className="flex flex-wrap gap-3">
              <label className="text-xs space-y-1.5 block max-w-44">
                <span className="text-muted-foreground">{t(lang, "onbPrice")}</span>
                <Input className="rounded-full h-9" value={price} onChange={(e) => setPrice(e.target.value)} inputMode="numeric" />
              </label>
              <label className="text-xs space-y-1.5 block max-w-36">
                <span className="text-muted-foreground">{lang === "id" ? "Metode bayar" : "Payment method"}</span>
                <Select value={method} onValueChange={setMethod}>
                  <SelectTrigger className="h-9 rounded-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="transfer">Transfer</SelectItem>
                    <SelectItem value="qris">QRIS</SelectItem>
                    <SelectItem value="tunai">{lang === "id" ? "Tunai" : "Cash"}</SelectItem>
                    <SelectItem value="lainnya">{lang === "id" ? "Lainnya" : "Other"}</SelectItem>
                  </SelectContent>
                </Select>
              </label>
              <label className="text-xs space-y-1.5 block flex-1 min-w-44">
                <span className="text-muted-foreground">{lang === "id" ? "Catatan (opsional)" : "Note (optional)"}</span>
                <Input className="rounded-full h-9" value={note} onChange={(e) => setNote(e.target.value)} />
              </label>
            </div>
            {step === 4 && (
              <div className="flex flex-wrap items-center gap-3">
                <Button className="rounded-full" onClick={activate} disabled={busy}>
                  <Zap className="h-4 w-4 mr-1.5" />{busy ? "..." : t(lang, "onbActivate")}
                </Button>
                <span className="text-xs text-muted-foreground">{t(lang, "onbDone")}</span>
                <Button variant="outline" size="sm" className="rounded-full text-xs" onClick={reset}>
                  <Plus className="h-3 w-3 mr-1" />{t(lang, "onboardNew")}
                </Button>
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ---------------- renew dialog (DR-18) ----------------
function RenewDialog({ lang, device, open, onClose, onDone }: {
  lang: Lang; device: DeviceRow; open: boolean; onClose: () => void; onDone: () => void;
}) {
  const [plan, setPlan] = useState<string>("m1");
  const [days, setDays] = useState("30");
  const [price, setPrice] = useState("16000");
  const [plans, setPlans] = useState<PlanRow[]>([]);
  const [method, setMethod] = useState("transfer");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    pbGet<{ plans: PlanRow[] }>("/api/plans")
      .then((r) => {
        const paid = (r.plans ?? []).filter((p) => p.active && !p.isTrial);
        setPlans(paid);
        const pick = paid.find((p) => p.key === "m1") ?? paid[0];
        if (pick) {
          setPlan(pick.key);
          setPrice(String(Math.round(pick.priceRp)));
        }
      })
      .catch(() => {});
  }, [open]);

  const submit = async () => {
    setBusy(true);
    try {
      await pbPost("/api/admin", {
        action: "update-subscription", deviceId: device.id, plan,
        days: plan === "custom" ? Number(days) || 30 : undefined,
        priceRp: Number(price) || undefined,
        method, note, recordPayment: true,
      });
      toast.success(t(lang, "renewBtn"));
      onDone();
      onClose();
    } catch { toast.error("Failed"); }
    setBusy(false);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md rounded-2xl">
        <DialogHeader>
          <DialogTitle className="text-sm font-semibold">{t(lang, "renewTitle")} — {device.name}</DialogTitle>
          <DialogDescription className="text-xs">{t(lang, "renewStackNote")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {plans.map((p) => (
              <button key={p.key} onClick={() => { setPlan(p.key); setPrice(String(Math.round(p.priceRp))); }}
                className={`rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${plan === p.key ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-muted/40"}`}>
                {lang === "id" ? p.labelId : p.labelEn} · {p.days}d
              </button>
            ))}
            <button onClick={() => setPlan("custom")}
              className={`rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${plan === "custom" ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-muted/40"}`}>
              {t(lang, "planCustom")}
            </button>
          </div>
          {plan === "custom" && (
            <label className="text-xs space-y-1.5 block">
              <span className="text-muted-foreground">{t(lang, "renewCustomDays")}</span>
              <Input className="rounded-full h-9 w-40" value={days} onChange={(e) => setDays(e.target.value)} inputMode="numeric" />
            </label>
          )}
          <div className="flex flex-wrap gap-3">
            <label className="text-xs space-y-1.5 block">
              <span className="text-muted-foreground">{t(lang, "onbPrice")}</span>
              <Input className="rounded-full h-9 w-36" value={price} onChange={(e) => setPrice(e.target.value)} inputMode="numeric" />
            </label>
            <label className="text-xs space-y-1.5 block">
              <span className="text-muted-foreground">{lang === "id" ? "Metode bayar" : "Payment method"}</span>
              <Select value={method} onValueChange={setMethod}>
                <SelectTrigger className="h-9 rounded-full w-32"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="transfer">Transfer</SelectItem>
                  <SelectItem value="qris">QRIS</SelectItem>
                  <SelectItem value="tunai">{lang === "id" ? "Tunai" : "Cash"}</SelectItem>
                  <SelectItem value="lainnya">{lang === "id" ? "Lainnya" : "Other"}</SelectItem>
                </SelectContent>
              </Select>
            </label>
            <label className="text-xs space-y-1.5 block flex-1 min-w-40">
              <span className="text-muted-foreground">{lang === "id" ? "Catatan (opsional)" : "Note (optional)"}</span>
              <Input className="rounded-full h-9" value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" className="rounded-full" onClick={onClose}>{t(lang, "cancel")}</Button>
          <Button className="rounded-full" onClick={submit} disabled={busy}>{t(lang, "renewBtn")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------- device management ----------------
function DeviceMgmt({ lang, users, reloadUsers }: { lang: Lang; users: MetaUser[]; reloadUsers: () => void }) {
  const { devices, profiles, bumpRefresh, setDevices, setSelectedDeviceId, setView } = useStore();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [renewFor, setRenewFor] = useState<DeviceRow | null>(null);

  const reloadDevices = async () => {
    const d = await pbGet<{ devices: DeviceRow[] }>("/api/devices");
    setDevices(d.devices);
    bumpRefresh();
  };

  const act = async (payload: Record<string, unknown>, okMsg?: string) => {
    const deviceId = payload.deviceId as string;
    setBusyId(deviceId);
    try {
      await pbPost("/api/admin", payload);
      if (okMsg) toast.success(okMsg);
      await reloadDevices();
    } catch { toast.error("Failed"); }
    setBusyId(null);
  };

  return (
    <div>
      {renewFor && (
        <RenewDialog lang={lang} device={renewFor} open={!!renewFor} onClose={() => setRenewFor(null)} onDone={reloadDevices} />
      )}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {devices.map((d) => {
          const sub = d.subscription;
          const expired = !sub || sub.status !== "active" || (new Date(sub.expiresAt).getTime() < Date.now());
          const daysLeft = sub ? (sub.daysLeft ?? Math.ceil((new Date(sub.expiresAt).getTime() - Date.now()) / 86400000)) : null;
          const prof = profiles.find((p) => p.key === d.profileKey);
          const isOnline = d.status === "online";
          const lv = d.latest;
          return (
            <div key={d.id} className="pb-card flex h-full min-h-[228px] cursor-pointer overflow-hidden p-0" onClick={(e) => { if ((e.target as HTMLElement).closest('button, [role="combobox"], [role="listbox"], [role="option"]')) return; setSelectedDeviceId(d.id); setView("dashboard"); }}>
              <div
                className="relative aspect-[2/3] w-36 shrink-0 overflow-hidden"
                style={{ background: d.imageUrl ? "#111111" : "radial-gradient(130% 130% at 25% 15%, #38bdf8 0%, #0369a1 48%, #082f49 100%)" }}
              >
                {d.imageUrl ? (
                  <img
                    src={d.imageUrl} alt="" referrerPolicy="no-referrer"
                    className="absolute inset-0 h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full items-center justify-center p-3">
                    <div className={`relative w-full max-w-[132px] ${isOnline ? "" : "opacity-60 saturate-50"}`}>
                      <InverterArt soc={lv?.soc ?? 0} online={isOnline} />
                    </div>
                  </div>
                )}
                <span
                  role="img"
                  aria-label={d.lastSeenAt ? (isOnline ? t(lang, "online") : t(lang, "offline")) : t(lang, "devicesNever")}
                  title={d.lastSeenAt ? (isOnline ? t(lang, "online") : t(lang, "offline")) : t(lang, "devicesNever")}
                  className={`absolute left-2.5 top-2.5 z-10 h-3 w-3 rounded-full ${isOnline ? "bg-emerald-400 animate-heartbeat-dot" : "bg-muted-foreground/60"}`}
                />
              </div>
              <div className="flex min-w-0 flex-1 flex-col p-4">
                <div className="flex items-start gap-2">
                  <div className="stat-num min-w-0 flex-1 truncate text-base font-semibold tracking-tight" title={d.name}>{d.name}</div>
                  {sub?.plan === "trial" && (
                    <Badge className="shrink-0 rounded-full bg-solar/15 text-[10px] text-solar">TRIAL</Badge>
                  )}
                </div>
                <p className="mt-1.5 flex items-center gap-2 text-[13px] text-muted-foreground">
                  <Zap className="h-4 w-4 shrink-0" />
                  <span className="truncate">{prof ? [prof.vendor, prof.model].filter(Boolean).join(" ") : `Code #${d.serial ?? d.id.slice(0, 8).toUpperCase()}`}</span>
                </p>
                <p className="mt-0.5 flex items-start gap-2 text-[13px] text-muted-foreground">
                  <MapPin className="mt-0.5 h-4 w-4 shrink-0" />
                  <span className="line-clamp-1">{d.location ?? "-"}</span>
                </p>
                <div className="mt-2 flex items-center gap-2">
                  <User className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <Select value={d.owner?.id ?? "none"} onValueChange={(v) => act({ action: "assign-device", deviceId: d.id, ownerUserId: v === "none" ? null : v })}>
                    <SelectTrigger className="h-7 w-44 rounded-full text-xs"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">{t(lang, "none")}</SelectItem>
                      {users.map((u) => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <p className="mt-1.5 flex items-center gap-2 text-[13px]">
                  <Clock className="h-4 w-4 shrink-0 text-muted-foreground" />
                  {sub ? (
                    <span className="min-w-0 truncate"><span className="text-muted-foreground">{t(lang, "expires")}:</span> <span className={`font-medium ${expired ? "text-destructive" : ""}`}>{fmtDate(sub.expiresAt)}</span> <span className="text-muted-foreground">· {daysLeft != null && daysLeft >= 0 ? `${daysLeft}d` : t(lang, "expired")}</span></span>
                  ) : <span className="text-muted-foreground">{t(lang, "noSubscription")}</span>}
                </p>
                <div className="mt-auto grid grid-cols-3 gap-1.5 pt-3">
                  <Button size="sm" variant="outline" className="h-8 w-full rounded-full px-0" disabled={busyId === d.id} onClick={() => setRenewFor(d)} aria-label={t(lang, "extendSub")} title={t(lang, "extendSub")}>
                    <RefreshCw className="h-3.5 w-3.5" />
                  </Button>
                  <Button size="sm" variant="outline" className="h-8 w-full rounded-full px-0" disabled={busyId === d.id || !expired}
                    onClick={() => act({ action: "restore-subscription", deviceId: d.id }, t(lang, "restoreSub"))} aria-label={t(lang, "restoreSub")} title={t(lang, "restoreSub")}>
                    <RotateCcw className="h-3.5 w-3.5" />
                  </Button>
                  <Button size="sm" variant="outline" className="h-8 w-full rounded-full px-0" disabled={busyId === d.id}
                    onClick={() => act({ action: "revoke-subscription", deviceId: d.id }, t(lang, "revokeSub"))} aria-label={t(lang, "revokeSub")} title={t(lang, "revokeSub")}>
                    <Ban className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------------- users (DR-15/30) ----------------
function UsersTab({ lang, users, reloadUsers }: { lang: Lang; users: MetaUser[]; reloadUsers: () => void }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<"client" | "admin">("client");
  const [busy, setBusy] = useState(false);
  const [resetFor, setResetFor] = useState<MetaUser | null>(null);
  const [newPass, setNewPass] = useState("");

  const create = async () => {
    if (!name || !email || password.length < 8) { toast.error(t(lang, "passwordNeeded")); return; }
    setBusy(true);
    try {
      await pbPost("/api/admin", { action: "create-user", name, email, password, role });
      toast.success(t(lang, "saved"));
      setName(""); setEmail(""); setPassword("");
      reloadUsers();
    } catch (e: unknown) {
      const msg = (e as { data?: { error?: string } }).data?.error;
      toast.error(msg === "email_exists" ? (lang === "id" ? "Email sudah dipakai" : "Email already in use") : "Failed");
    }
    setBusy(false);
  };

  const doReset = async () => {
    if (!resetFor) return;
    if (newPass.length < 8) { toast.error(t(lang, "passwordMin")); return; }
    try {
      await pbPost("/api/admin", { action: "reset-password", userId: resetFor.id, password: newPass });
      toast.success(t(lang, "saved"));
      setResetFor(null); setNewPass("");
    } catch { toast.error("Failed"); }
  };

  const toggle = async (u: MetaUser) => {
    try {
      await pbPost("/api/admin", { action: "set-user-active", userId: u.id, isActive: u.isActive === false });
      reloadUsers();
    } catch { toast.error("Failed"); }
  };

  const setTariff = async (u: MetaUser, rate: number) => {
    if (!rate || rate <= 0) return;
    try {
      await pbPost("/api/admin", { action: "update-user", userId: u.id, rateRpPerKwh: rate });
      reloadUsers();
    } catch { toast.error("Failed"); }
  };

  return (
    <div className="space-y-4">
      {resetFor && (
        <Dialog open={!!resetFor} onOpenChange={(o) => !o && setResetFor(null)}>
          <DialogContent className="sm:max-w-sm rounded-2xl">
            <DialogHeader>
              <DialogTitle className="text-sm font-semibold">{t(lang, "resetPassword")} — {resetFor.name}</DialogTitle>
              <DialogDescription className="text-xs">{t(lang, "passwordMin")} · sesi user akan ditutup</DialogDescription>
            </DialogHeader>
            <Input className="rounded-full h-9" type="password" placeholder={t(lang, "newPassword")} value={newPass} onChange={(e) => setNewPass(e.target.value)} />
            <DialogFooter>
              <Button variant="outline" className="rounded-full" onClick={() => setResetFor(null)}>{t(lang, "cancel")}</Button>
              <Button className="rounded-full" onClick={doReset}>{t(lang, "resetPassword")}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      <Card className="rounded-2xl">
        <CardHeader className="pb-3"><CardTitle className="text-sm font-semibold flex items-center gap-2"><UserPlus className="h-4 w-4" />{t(lang, "addUser")}</CardTitle></CardHeader>
        <CardContent className="flex flex-wrap items-end gap-3">
          <label className="text-xs space-y-1.5 block">
            <span className="text-muted-foreground">{t(lang, "name")}</span>
            <Input className="rounded-full h-9 w-40" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="text-xs space-y-1.5 block">
            <span className="text-muted-foreground">{t(lang, "email")}</span>
            <Input className="rounded-full h-9 w-52" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label className="text-xs space-y-1.5 block">
            <span className="text-muted-foreground">{t(lang, "loginPassword")}</span>
            <Input className="rounded-full h-9 w-40" type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="min. 8" />
          </label>
          <div className="inline-flex rounded-full border border-border p-0.5">
            {(["client", "admin"] as const).map((r) => (
              <button key={r} onClick={() => setRole(r)}
                className={`px-3 py-1.5 rounded-full text-xs font-medium capitalize transition-colors ${role === r ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}>{r}</button>
            ))}
          </div>
          <Button className="rounded-full h-9" onClick={create} disabled={busy}>
            <Plus className="h-3.5 w-3.5 mr-1" />{t(lang, "create")}
          </Button>
        </CardContent>
      </Card>

      <div className="space-y-2">
        {users.map((u) => (
          <Card key={u.id} className={`rounded-2xl ${u.isActive === false ? "opacity-50" : ""}`}>
            <CardContent className="p-3.5 flex items-center gap-3 flex-wrap">
              <div className="h-8 w-8 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-xs font-bold">
                {u.name.split(" ").map((w) => w[0]).slice(0, 2).join("")}
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium">{u.name}</div>
                <div className="text-[11px] text-muted-foreground">{u.email}</div>
              </div>
              <Badge variant="outline" className="rounded-full text-[10px] capitalize">{u.role}</Badge>
              <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                {t(lang, "tariffPerUser")}
                <Input
                  className="h-7 w-24 rounded-full text-[11px] tabular-nums" inputMode="numeric"
                  defaultValue={String(u.rateRpPerKwh)}
                  onBlur={(e) => { const v = Number(e.target.value); if (v && v !== u.rateRpPerKwh) setTariff(u, v); }}
                />
              </label>
              <Button variant="ghost" size="sm" className="rounded-full text-[11px] h-7" onClick={() => { setResetFor(u); setNewPass(""); }}>
                <KeyRound className="h-3 w-3 mr-1" />{t(lang, "resetPassword")}
              </Button>
              <Button variant="ghost" size="sm" className="rounded-full text-[11px] h-7" onClick={() => toggle(u)}>
                {u.isActive === false ? t(lang, "activateUser") : t(lang, "deactivate")}
              </Button>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}

// ---------------- audit (insert-only) ----------------
function AuditTab({ lang }: { lang: Lang }) {
  const [rows, setRows] = useState<AuditRow[] | null>(null);
  useEffect(() => {
    pbGet<{ audit: AuditRow[] }>("/api/admin?audit=1&limit=100").then((d) => setRows(d.audit)).catch(() => setRows([]));
  }, []);
  if (!rows) return <div className="space-y-2">{[...Array(6)].map((_, i) => <Skeleton key={i} className="h-10 rounded-xl" />)}</div>;
  if (!rows.length) {
    return (
      <div className="grid place-items-center py-20 text-center">
        <History className="h-10 w-10 text-muted-foreground/40" />
        <p className="mt-3 text-sm text-muted-foreground">{t(lang, "auditEmpty")}</p>
      </div>
    );
  }
  return (
    <Card className="rounded-2xl">
      <CardContent className="p-0">
        <div className="max-h-[560px] overflow-y-auto" style={{ scrollbarWidth: "thin" }}>
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-card z-10 border-b border-border">
              <tr className="text-left text-muted-foreground">
                <th className="px-4 py-2 font-medium">{t(lang, "auditTime")}</th>
                <th className="px-3 py-2 font-medium">{t(lang, "auditActor")}</th>
                <th className="px-3 py-2 font-medium">{t(lang, "auditAction")}</th>
                <th className="px-3 py-2 font-medium">{t(lang, "auditTarget")}</th>
                <th className="px-4 py-2 font-medium">{t(lang, "auditChange")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-border/60 hover:bg-muted/40">
                  <td className="px-4 py-2 whitespace-nowrap text-muted-foreground">{fmtDateTime(r.ts)}</td>
                  <td className="px-3 py-2 font-medium">{r.actor}</td>
                  <td className="px-3 py-2">
                    <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold border ${
                      r.status === "fail" || r.status === "denied" || r.status === "rejected" ? "text-destructive border-destructive/30" : "border-border"}`}>
                      {r.action}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">{r.target ?? "—"}</td>
                  <td className="px-4 py-2 text-muted-foreground">
                    {r.oldVal || r.newVal ? `${r.oldVal ?? "—"} → ${r.newVal ?? "—"}` : (r.detail ?? "—")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

// ---------------- overview ----------------
function OverviewTab({ lang, overview, users }: { lang: Lang; overview: Overview | null; users: MetaUser[] }) {
  const { setView, devices } = useStore();
  if (!overview) {
    return (
      <div className="grid gap-3 md:grid-cols-4">
        {[...Array(4)].map((_, i) => <Skeleton key={i} className="h-24 rounded-2xl" />)}
      </div>
    );
  }
  const clientCount = users.filter((u) => u.role !== "admin").length;
  const adminCount = users.filter((u) => u.role === "admin").length;
  const onlineCount = devices.filter((d) => d.status === "online").length;
  const cards: { k: string; v: number; to: string; tone: string; caption: string }[] = [
    { k: "tabUsers", v: overview.counts.users, to: "admin-users", tone: "#38bdf8", caption: `${clientCount} client · ${adminCount} admin` },
    { k: "navDevices", v: overview.counts.devices, to: "admin-devices", tone: "#facc15", caption: `${onlineCount} online` },
    { k: "active", v: overview.counts.activeSubs, to: "admin-plans", tone: "#22c55e", caption: `${overview.counts.expiredSubs} ${t(lang, "expired")}` },
    { k: "expired", v: overview.counts.expiredSubs, to: "admin-plans", tone: "#f87171", caption: `${overview.expiring.length} ${lang === "id" ? "mendekati batas" : "expiring soon"}` },
  ];
  return (
    <div className="space-y-3">
      {overview.expiring.length > 0 && (
        <Card className="rounded-2xl border-destructive/30">
          <CardContent className="p-4 space-y-2">
            <div className="text-sm font-semibold flex items-center gap-2">
              <CircleCheck className="h-4 w-4 text-destructive" />{t(lang, "bannerExpiring")}
            </div>
            <div className="space-y-1.5">
              {overview.expiring.map((e) => (
                <div key={e.deviceId} className="flex items-center justify-between text-xs rounded-lg bg-muted/50 px-3 py-2">
                  <span className="font-medium">{e.deviceName}</span>
                  <span className={`font-semibold ${e.daysLeft <= 1 ? "text-destructive" : ""}`}>
                    {e.daysLeft <= 0 ? t(lang, "expired") : `H-${e.daysLeft}`} · {fmtDate(e.expiresAt)}
                  </span>
                </div>
              ))}
            </div>
            <p className="text-[10px] text-muted-foreground">{t(lang, "renewNote")}</p>
            <Button size="sm" variant="outline" className="rounded-full text-xs" onClick={() => setView("devices")}>
              {t(lang, "tabDevices")} <ArrowRight className="h-3 w-3 ml-1" />
            </Button>
          </CardContent>
        </Card>
      )}
      <div className="grid gap-3 md:grid-cols-4">
        {cards.map((c) => (
          <div key={c.k} className="pb-card cursor-pointer p-5 transition hover:border-foreground/40" style={{ borderRadius: 24 }} onClick={() => document.getElementById(c.to)?.scrollIntoView({ behavior: "smooth", block: "start" })}>
            <div className="flex items-center gap-1.5 text-[13px] font-semibold leading-none text-muted-foreground">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: c.tone }} />{t(lang, c.k as DictKey)}
            </div>
            <div className="stat-num mt-3 text-[40px] font-bold leading-none tracking-tight" style={{ color: c.tone }}>{c.v}</div>
            <div className="mt-2.5 text-[13px] text-muted-foreground">{c.caption}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------- Admin view: satu tampilan semua panel, tanpa klik tab satu-satu ----------------
function AdminSection({ id, icon: Icon, title, children }: { id: string; icon: LucideIcon; title: string; children: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-[calc(var(--stick-offset,72px)+52px)]">
      <div className="mb-2 flex items-center gap-2">
        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-primary/10 text-primary"><Icon className="h-4 w-4" /></span>
        <h3 className="text-sm font-semibold">{title}</h3>
      </div>
      {children}
    </section>
  );
}

export function AdminView({ lang }: { lang: Lang }) {
  const [users, setUsers] = useState<MetaUser[]>([]);
  const [serverUrl, setServerUrl] = useState("");
  const [overview, setOverview] = useState<Overview | null>(null);

  const loadUsers = () => {
    pbGet<{ users: MetaUser[]; appSettings: Record<string, string> }>("/api/meta").then((m) => {
      setUsers(m.users ?? []);
      if (m.appSettings.server_url) setServerUrl(m.appSettings.server_url);
      loadOverview();
    }).catch(() => {});
  };
  const loadOverview = () => {
    pbGet<Overview>("/api/admin").then(setOverview).catch(() => {});
  };
  useEffect(() => { loadUsers(); loadOverview(); }, []);

  const [activeChip, setActiveChip] = useState("admin-overview");
  useEffect(() => {
    const obs = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) setActiveChip(e.target.id); }, { rootMargin: "-15% 0px -78% 0px" });
    ["admin-overview", "admin-onboard", "admin-devices", "admin-profiles", "admin-users", "admin-biz", "admin-plans", "admin-coupons", "admin-broadcast", "admin-assist", "admin-audit"].forEach((id) => { const el = document.getElementById(id); if (el) obs.observe(el); });
    return () => obs.disconnect();
  }, []);

  const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  const chips: { id: string; label: string; icon: LucideIcon }[] = [
    { id: "admin-overview", label: t(lang, "tabOverview"), icon: LayoutDashboard },
    { id: "admin-onboard", label: t(lang, "tabOnboard"), icon: Plus },
    { id: "admin-devices", label: t(lang, "tabDevices"), icon: RadioTower },
    { id: "admin-profiles", label: lang === "id" ? "Profil & Register" : "Profiles & Registers", icon: Cpu },
    { id: "admin-users", label: t(lang, "tabUsers"), icon: UserPlus },
    { id: "admin-biz", label: t(lang, "bizTitle"), icon: Wallet },
    { id: "admin-plans", label: lang === "id" ? "Paket & Harga" : "Plans & Pricing", icon: Wallet },
    { id: "admin-coupons", label: lang === "id" ? "Kupon" : "Coupons", icon: TicketPercent },
    { id: "admin-broadcast", label: "Broadcast", icon: Megaphone },
    { id: "admin-assist", label: lang === "id" ? "Bantuan User" : "User Assist", icon: LifeBuoy },
    { id: "admin-audit", label: t(lang, "tabAudit"), icon: History },
  ];

  return (
    <div className="space-y-5">
      <div className="sticky top-[var(--stick-offset,72px)] z-30 flex flex-wrap gap-1.5 rounded-2xl border border-border/60 bg-background/80 p-2 backdrop-blur-md">
        {chips.map((c) => (
          <button key={c.id} type="button" onClick={() => jump(c.id)} aria-current={activeChip === c.id ? "true" : undefined}
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)] ${activeChip === c.id ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-muted-foreground hover:border-foreground/40 hover:text-foreground"}`}>
            <c.icon className="h-3 w-3" />{c.label}
          </button>
        ))}
      </div>
      <AdminSection id="admin-overview" icon={LayoutDashboard} title={t(lang, "tabOverview")}>
        <OverviewTab lang={lang} overview={overview} users={users} />
      </AdminSection>
      <AdminSection id="admin-onboard" icon={Plus} title={t(lang, "tabOnboard")}>
        <OnboardWizard lang={lang} users={users} serverUrl={serverUrl} reloadUsers={loadUsers} />
      </AdminSection>
      <AdminSection id="admin-devices" icon={RadioTower} title={t(lang, "tabDevices")}>
        <DeviceMgmt lang={lang} users={users} reloadUsers={loadUsers} />
      </AdminSection>
      <AdminSection id="admin-profiles" icon={Cpu} title={lang === "id" ? "Profil & Peta Register" : "Profiles & Register Maps"}>
        <ProfilesTab lang={lang} />
      </AdminSection>
      <AdminSection id="admin-users" icon={UserPlus} title={t(lang, "tabUsers")}>
        <UsersTab lang={lang} users={users} reloadUsers={loadUsers} />
      </AdminSection>
      <AdminSection id="admin-biz" icon={Wallet} title={t(lang, "bizTitle")}>
        <BusinessTab lang={lang} />
      </AdminSection>
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <AdminSection id="admin-plans" icon={Wallet} title={lang === "id" ? "Paket & Harga" : "Plans & Pricing"}>
          <PlansTab lang={lang} />
        </AdminSection>
        <AdminSection id="admin-coupons" icon={TicketPercent} title={lang === "id" ? "Kupon" : "Coupons"}>
          <CouponsTab lang={lang} />
        </AdminSection>
      </div>
      <AdminSection id="admin-broadcast" icon={Megaphone} title="Broadcast">
        <BroadcastTab lang={lang} />
      </AdminSection>
      <AdminSection id="admin-assist" icon={LifeBuoy} title={lang === "id" ? "Bantuan User" : "User Assist"}>
        <AssistTab lang={lang} />
      </AdminSection>
      <AdminSection id="admin-audit" icon={History} title={t(lang, "tabAudit")}>
        <AuditTab lang={lang} />
      </AdminSection>
    </div>
  );
}
