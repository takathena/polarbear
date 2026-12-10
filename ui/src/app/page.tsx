"use client";
// PolarBear — app shell: login asli (session cookie) → sidebar + topbar + views
// DR-13: satu aplikasi; /admin adalah route terpisah yang dijaga role.
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Eye, EyeOff, ShieldCheck, Activity, ArrowRight, BatteryMedium, Leaf } from "lucide-react";
import { BearLogo, LangToggle, Sidebar, Topbar } from "@/components/polarbear/chrome";
import { EnergyFlow } from "@/components/polarbear/viz";
import { DashboardView } from "@/components/polarbear/dashboard";
import { DevicesView } from "@/components/polarbear/devices";
import { AlertsView } from "@/components/polarbear/alerts";
import { ReportsView } from "@/components/polarbear/reports";
import { SubscriptionView, SubscriptionExpiredBanner } from "@/components/polarbear/subscription";
import { SettingsView } from "@/components/polarbear/settings";
import { AdminView } from "@/components/polarbear/admin";
import { CompareView, ProgressView, GroupsView } from "@/components/polarbear/features";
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
  reports: "repTitle", subscription: "progTitle", settings: "setTitle", admin: "adminTitle",
  compare: "cmpTitle", progress: "progTitle", groups: "grpTitle",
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
    <div className="relative min-h-screen overflow-hidden">
      <div className="pointer-events-none absolute inset-0" aria-hidden>
      </div>

      <div className="relative mx-auto grid min-h-screen w-full max-w-7xl items-center gap-10 px-5 py-8 lg:grid-cols-[1.1fr_minmax(400px,0.9fr)] lg:px-10">
        {/* ================= brand / visual ================= */}
        <section className="hidden flex-col justify-center lg:flex">
          <div className="flex items-center gap-3">
            <div className="grid h-12 w-12 place-items-center rounded-2xl bg-gradient-to-br from-ice via-ice-strong to-ice-deep text-[#111111] shadow-lg shadow-energy/25">
              <BearLogo size={28} />
            </div>
            <div>
              <div className="text-lg font-bold tracking-tight">{t(lang, "appName")}</div>
              <div className="text-[10px] font-bold uppercase tracking-[0.24em] text-muted-foreground">Solar Command Center</div>
            </div>
          </div>

          <h1 className="mt-10 max-w-xl text-4xl font-bold leading-[1.08] tracking-tight xl:text-[3.35rem]">
            {lang === "id" ? (
              <>Seluruh energi rumah,<br /><span className="text-gradient">dalam satu layar.</span></>
            ) : (
              <>Every watt of your home,<br /><span className="text-gradient">on one screen.</span></>
            )}
          </h1>
          <p className="mt-4 max-w-lg text-sm leading-relaxed text-muted-foreground">
            {lang === "id"
              ? "Pantau produksi PLTS, isi baterai, beban rumah, dan penghematan secara real-time. Kendalikan inverter dari mana saja — tanpa perlu buka aplikasi pabrikan yang rumit."
              : "Track solar production, battery state, home load, and savings in real time. Control your inverter from anywhere — without a clunky factory app."}
          </p>

          <div className="mt-8 rounded-3xl border border-border/60 bg-card/90 p-2">
            <EnergyFlow online pvW={3240} loadW={780} battW={-1460} soc={78} gridW={0} />
          </div>

          <div className="mt-5 flex flex-wrap gap-2 text-[11px]">
            {[
              { icon: <Activity className="h-3.5 w-3.5" />, id: "Real-time 5 detik", en: "5-second live data" },
              { icon: <BatteryMedium className="h-3.5 w-3.5" />, id: "Kendali inverter", en: "Inverter control" },
              { icon: <Leaf className="h-3.5 w-3.5" />, id: "Hitung hemat otomatis", en: "Automatic savings" },
            ].map((f) => (
              <span key={f.en} className="inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-background/40 px-3 py-1.5 text-muted-foreground">
                <span className="text-energy">{f.icon}</span>
                {lang === "id" ? f.id : f.en}
              </span>
            ))}
          </div>
        </section>

        {/* ================= login card ================= */}
        <section className="mx-auto w-full max-w-md">
          <div className="mb-6 flex items-center justify-between lg:hidden">
            <div className="flex items-center gap-2.5">
              <div className="grid h-10 w-10 place-items-center rounded-2xl bg-gradient-to-br from-ice via-ice-strong to-ice-deep text-[#111111]">
                <BearLogo size={24} />
              </div>
              <div>
                <div className="text-sm font-bold">{t(lang, "appName")}</div>
                <div className="text-[9px] font-bold uppercase tracking-[0.2em] text-muted-foreground">Command Center</div>
              </div>
            </div>
            <LangToggle compact />
          </div>

          <div className="pb-card p-6 md:p-7">
            <div className="mb-5 flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-foreground/25 bg-foreground/10 px-2.5 py-1 text-[10px] font-semibold text-foreground">
                <span className="relative flex h-1.5 w-1.5"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-foreground opacity-70" /><span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-foreground" /></span>
                {lang === "id" ? "Sistem siap" : "System ready"}
              </span>
              <div className="hidden items-center gap-1.5 lg:flex">
                <LangToggle compact />
              </div>
            </div>

            <div className="mb-6">
              <h2 className="text-xl font-bold tracking-tight">{t(lang, "loginTitle")}</h2>
              <p className="mt-1 text-xs text-muted-foreground">{t(lang, "loginSubReal")}</p>
            </div>

            <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
              <label className="block space-y-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{t(lang, "loginEmail")}</span>
                <Input
                  type="email" autoComplete="username" required autoFocus
                  className="h-11 rounded-xl bg-background/60" value={email} placeholder="nama@domain.id"
                  onChange={(e) => setEmail(e.target.value)}
                />
              </label>
              <label className="block space-y-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{t(lang, "loginPassword")}</span>
                <div className="relative">
                  <Input
                    type={showPw ? "text" : "password"} autoComplete="current-password" required
                    className="h-11 rounded-xl bg-background/60 pr-10" value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                  <button type="button" aria-label={showPw ? "hide" : "show"}
                    onClick={() => setShowPw((v) => !v)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground transition-colors hover:text-foreground">
                    {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </label>
              <Button type="submit" className="h-11 w-full rounded-xl font-semibold shadow-lg shadow-primary/20" disabled={busy || !email || !password}>
                {busy ? <span className="inline-flex items-center gap-2"><span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-primary-foreground/30 border-t-primary-foreground" />{lang === "id" ? "Memeriksa…" : "Checking…"}</span> : <>{t(lang, "loginBtn")}<ArrowRight className="ml-1 h-4 w-4" /></>}
              </Button>
            </form>

            <div className="mt-5 flex items-start gap-2 rounded-xl border border-border/60 bg-muted/30 px-3 py-2.5 text-[10px] leading-relaxed text-muted-foreground">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-energy" />
              <span>{lang === "id" ? "Koneksi terenkripsi. Lupa kata sandi? Hubungi admin PolarBear untuk reset aman." : "Encrypted connection. Forgot your password? Contact a PolarBear admin for a secure reset."}</span>
            </div>
          </div>

          <p className="mt-4 text-center text-[10px] uppercase tracking-[0.18em] text-muted-foreground/70">
            PolarBear · ESP32 · Modbus RS485
          </p>
        </section>
      </div>
      <Toaster position="top-center" />
    </div>
  );
}

export default function Page() {
  const { lang, view, setView, session, setSession, devices, setDevices, profiles, setProfiles, selectedDeviceId, setSelectedDeviceId, refreshTick, bumpRefresh } = useStore();
  const [users, setUsers] = useState<MetaUser[]>([]);
  const [booted, setBooted] = useState(false);
  // Bulan terpilih di Progres; heatmap Langganan di bawahnya menyorot bulan yang sama.
  const [selMonth, setSelMonth] = useState<string | null>(null);
  // Section Langganan di bawah Progres dimuat malas saat placeholdernya masuk viewport,
  // supaya Plotly CDN + 13 request laporan + fetch rencana tidak membebani buka pertama Progres.
  const [subNear, setSubNear] = useState(false);
  const subAnchorRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (subNear) return;
    const el = subAnchorRef.current;
    if (!el || typeof IntersectionObserver === "undefined") { setSubNear(true); return; }
    const io = new IntersectionObserver((es) => {
      if (es.some((e) => e.isIntersecting)) { setSubNear(true); io.disconnect(); }
    }, { rootMargin: "0px 0px -45% 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [view, subNear]);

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
    <div className="min-h-screen flex bg-background" style={{ "--stick-offset": session.impersonated ? "116px" : "72px" } as React.CSSProperties}>
      <Sidebar />
      <div className="flex-1 flex flex-col min-w-0">
        <Topbar title={title} />
        {session.impersonated && (
          <div className="sticky top-16 z-30 flex items-center justify-center gap-3 bg-foreground text-background px-4 py-2 text-xs font-semibold border-b border-foreground">
            MODE BANTUAN — akun admin melihat akun {session.email} (baca-saja)
            <Button size="sm" variant="outline" className="h-7 rounded-full border-current bg-transparent text-current shadow-none hover:bg-foreground/10"
              onClick={async () => {
                try {
                  await pbPost("/api/admin/impersonate-stop", {});
                  const r = await pbGet<{ user: SessionUser }>("/api/auth/me");
                  setSession(r.user); bumpRefresh();
                  toast.success("Kembali ke akun admin");
                } catch { toast.error("Gagal keluar dari mode bantuan"); }
              }}>
              Keluar mode bantuan
            </Button>
          </div>
        )}
        <main className="flex-1 w-full max-w-[1440px] mx-auto p-3 md:p-6 fade-up" key={view}>
          {view === "dashboard" && <DashboardView lang={lang} />}
          {view === "devices" && <DevicesView lang={lang} />}
          {view === "alerts" && <AlertsView lang={lang} />}
          {view === "reports" && <ReportsView lang={lang} />}
          {view === "settings" && <SettingsView lang={lang} />}
          {view === "compare" && <CompareView lang={lang} />}
          {/* Langganan digabung ke Progres: isi subscription tampil di bawah section progres. Key "subscription" lama (tersimpan) diarahkan ke halaman gabungan yang sama. */}
          {(view === "progress" || view === "subscription") && (
            <div className="space-y-4">
              <SubscriptionExpiredBanner lang={lang} />
              <ProgressView lang={lang} selMonth={selMonth} setSelMonth={setSelMonth} />
              {subNear ? (
                <SubscriptionView lang={lang} highlightMonth={selMonth} hideExpiredBanner />
              ) : (
                <div ref={subAnchorRef} aria-hidden="true"><Skeleton className="h-72 rounded-2xl" /></div>
              )}
            </div>
          )}
          {view === "groups" && <GroupsView lang={lang} />}
          {view === "admin" && <AdminView lang={lang} />}
        </main>
        <footer className="mt-auto border-t border-border px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <BearLogo size={14} /> PolarBear v1.1 · {t(lang, "appTag")}
          </span>
          <span>ESP32 · MicroPython · Modbus RS485 · {t(lang, "about")}</span>
        </footer>
      </div>
      <Toaster position="top-center" richColors={false} />
    </div>
  );
}
