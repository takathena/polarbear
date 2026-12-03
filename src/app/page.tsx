"use client";
// PolarBear — app shell: login asli (session cookie) → sidebar + topbar + views
// DR-13: satu aplikasi; /admin adalah route terpisah yang dijaga role.
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Eye, EyeOff, ShieldCheck } from "lucide-react";
import { BearLogo, Sidebar, Topbar } from "@/components/polarbear/chrome";
import { DashboardView } from "@/components/polarbear/dashboard";
import { DevicesView } from "@/components/polarbear/devices";
import { AlertsView } from "@/components/polarbear/alerts";
import { ReportsView } from "@/components/polarbear/reports";
import { SubscriptionView } from "@/components/polarbear/subscription";
import { SettingsView } from "@/components/polarbear/settings";
import { AdminView } from "@/components/polarbear/admin";
import { Toaster } from "@/components/ui/sonner";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useStore } from "@/lib/store";
import { t, type DictKey } from "@/lib/i18n";
import { pbGet, pbPost, type DeviceRow, type ProfileRow, type SessionUser, type Lang } from "@/lib/pb";

type MetaUser = { id: string; name: string; email: string; role: string; isActive?: boolean; rateRpPerKwh: number };
type Meta = {
  user: SessionUser;
  users: MetaUser[];
  profiles: ProfileRow[];
  appSettings: Record<string, string>;
};

const VIEW_TITLES: Record<string, DictKey> = {
  dashboard: "dashTitle", devices: "devTitle", alerts: "alertTitle",
  reports: "repTitle", subscription: "subTitle", settings: "setTitle", admin: "adminTitle",
};

function LoginScreen({ lang }: { lang: Lang }) {
  const { setSession, bumpRefresh } = useStore();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!email || !password) return;
    setBusy(true);
    try {
      const r = await pbPost<{ user: SessionUser }>("/api/auth/login", { email, password });
      setSession(r.user);
      bumpRefresh();
      toast.success(`${t(lang, "loginTitle")} — ${r.user.name}`);
    } catch (e: unknown) {
      const err = (e as { data?: { error?: string }; status?: number });
      if (err?.status === 429) toast.error(t(lang, "loginLocked"));
      else toast.error(t(lang, "loginBad"));
    }
    setBusy(false);
  };

  return (
    <div className="min-h-screen grid place-items-center bg-background px-4">
      <div className="w-full max-w-sm space-y-6 fade-up">
        <div className="text-center space-y-2">
          <div className="inline-flex h-16 w-16 rounded-3xl bg-primary text-primary-foreground items-center justify-center shadow-lg">
            <BearLogo size={34} />
          </div>
          <h1 className="text-2xl font-bold tracking-tight">{t(lang, "loginTitle")}</h1>
          <p className="text-sm text-muted-foreground">{t(lang, "loginSubReal")}</p>
        </div>
        <form
          className="space-y-3"
          onSubmit={(e) => { e.preventDefault(); submit(); }}
        >
          <label className="block space-y-1.5">
            <span className="text-xs text-muted-foreground">{t(lang, "loginEmail")}</span>
            <Input
              type="email" autoComplete="username" required autoFocus
              className="rounded-xl h-11" value={email} placeholder="nama@domain.id"
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs text-muted-foreground">{t(lang, "loginPassword")}</span>
            <div className="relative">
              <Input
                type={showPw ? "text" : "password"} autoComplete="current-password" required
                className="rounded-xl h-11 pr-10" value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <button type="button" aria-label={showPw ? "hide" : "show"}
                onClick={() => setShowPw((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
                {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </label>
          <Button type="submit" className="w-full rounded-xl h-11 font-semibold" disabled={busy || !email || !password}>
            {busy ? "…" : t(lang, "loginBtn")}
          </Button>
        </form>
        <p className="text-center text-[10px] leading-relaxed text-muted-foreground">{t(lang, "loginDemoCreds")}</p>
      </div>
      <Toaster position="top-center" />
    </div>
  );
}

export default function Page() {
  const { lang, view, setView, session, setSession, devices, setDevices, profiles, setProfiles, selectedDeviceId, setSelectedDeviceId, refreshTick, bumpRefresh } = useStore();
  const [users, setUsers] = useState<MetaUser[]>([]);
  const [booted, setBooted] = useState(false);

  // /admin route (DR-13): route khusus owner di aplikasi yang sama
  const isAdminRoute = typeof window !== "undefined" && window.location.pathname.startsWith("/admin");

  // boot: validasi sesi via cookie
  useEffect(() => {
    let alive = true;
    pbGet<{ user: SessionUser; unread: number }>("/api/auth/me")
      .then((r) => { if (alive) setSession(r.user); })
      .catch(() => { if (alive) setSession(null); })
      .finally(() => { if (alive) setBooted(true); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!session) return;
    let alive = true;
    pbGet<Meta>("/api/meta").then((m) => {
      if (!alive) return;
      setUsers(m.users ?? []);
      setProfiles(m.profiles);
      setBooted(true);
    }).catch(() => {});
    return () => { alive = false; };
  }, [session, setProfiles, refreshTick]);

  useEffect(() => {
    if (!session) return;
    let alive = true;
    const load = () => {
      pbGet<{ devices: DeviceRow[] }>("/api/devices").then((d) => {
        if (!alive) return;
        setDevices(d.devices);
        const visible = d.devices.filter((x) => session.role === "admin" || x.owner?.id === session.id);
        if (!visible.length) setSelectedDeviceId(null);
        else if (!selectedDeviceId || !visible.some((x) => x.id === selectedDeviceId)) setSelectedDeviceId(visible[0].id);
      }).catch(() => {});
    };
    load();
    const iv = setInterval(load, 60000);
    return () => { alive = false; clearInterval(iv); };
  }, [session, setDevices, setSelectedDeviceId, refreshTick]);

  // route /admin: user non-admin ditolak
  if (isAdminRoute && booted && (!session || session.role !== "admin")) {
    return (
      <div className="min-h-screen grid place-items-center bg-background px-4">
        <div className="text-center space-y-3 fade-up">
          <ShieldCheck className="h-10 w-10 text-muted-foreground/40 mx-auto" />
          <p className="text-sm text-muted-foreground">{session ? t(lang, "adminOnlyArea") : t(lang, "loginTitle")}</p>
          <Button variant="outline" className="rounded-full" onClick={() => { window.location.href = "/"; }}>
            {t(lang, "navDashboard")}
          </Button>
        </div>
        <Toaster position="top-center" />
      </div>
    );
  }

  if (!booted) {
    return (
      <div className="min-h-screen grid place-items-center bg-background">
        <div className="space-y-4 w-full max-w-md px-4">
          <div className="grid place-items-center"><Skeleton className="h-16 w-16 rounded-3xl" /></div>
          <Skeleton className="h-6 w-48 mx-auto" />
          <Skeleton className="h-11 w-full rounded-xl" />
          <Skeleton className="h-11 w-full rounded-xl" />
        </div>
        <Toaster position="top-center" />
      </div>
    );
  }

  if (!session) return <LoginScreen lang={lang} />;

  const title = t(lang, VIEW_TITLES[view] ?? "dashTitle");

  return (
    <div className="min-h-screen flex bg-background">
      <Sidebar />
      <div className="flex-1 flex flex-col min-w-0">
        <Topbar title={title} />
        <main className="flex-1 w-full max-w-[1440px] mx-auto p-3 md:p-6 fade-up" key={view}>
          {view === "dashboard" && <DashboardView lang={lang} />}
          {view === "devices" && <DevicesView lang={lang} />}
          {view === "alerts" && <AlertsView lang={lang} />}
          {view === "reports" && <ReportsView lang={lang} />}
          {view === "subscription" && <SubscriptionView lang={lang} />}
          {view === "settings" && <SettingsView lang={lang} />}
          {view === "admin" && <AdminView lang={lang} />}
        </main>
        <footer className="mt-auto border-t border-border px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <BearLogo size={14} /> PolarBear v1.0 · {t(lang, "appTag")}
          </span>
          <span>ESP32 · MicroPython · Modbus RS485 · {t(lang, "about")}</span>
        </footer>
      </div>
      <Toaster position="top-center" richColors={false} />
    </div>
  );
}
