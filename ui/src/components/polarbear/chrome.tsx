"use client";
// Shell chrome — solar command center: grouped nav, glass surfaces, live status.
import { useEffect, useState, type PointerEvent as RPointerEvent } from "react";
import type { ComponentType } from "react";
import { toast } from "sonner";
import { useTheme } from "next-themes";
import {
  LayoutDashboard, RadioTower, Bell, BarChart3, ShieldCheck, Settings,
  Sun, Moon, Menu, MonitorSmartphone, LogOut, GitCompareArrows, Trophy, Layers,
  ChevronRight, PanelLeftClose, PanelLeftOpen,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTrigger, SheetTitle } from "@/components/ui/sheet";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useStore } from "@/lib/store";
import { t, type DictKey } from "@/lib/i18n";
import type { Lang, ViewKey } from "@/lib/pb";
import { pbGet } from "@/lib/pb";

export function BearLogo({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden className="shrink-0">
      <circle cx="11.5" cy="12" r="6" fill="currentColor" />
      <circle cx="36.5" cy="12" r="6" fill="currentColor" />
      <circle cx="24" cy="26" r="16.5" fill="currentColor" />
      <ellipse cx="24" cy="31" rx="7.5" ry="6" fill="var(--background)" />
      <circle cx="17.5" cy="21" r="2.1" fill="var(--background)" />
      <circle cx="30.5" cy="21" r="2.1" fill="var(--background)" />
      <ellipse cx="24" cy="31.5" rx="2.6" ry="2" fill="currentColor" />
    </svg>
  );
}

type NavItem = { key: ViewKey; label: DictKey; icon: ComponentType<{ className?: string }>; ownerOnly?: boolean };
const GROUPS: { title: string; items: NavItem[] }[] = [
  {
    title: "Monitor",
    items: [
      { key: "dashboard", label: "navDashboard", icon: LayoutDashboard },
      { key: "devices", label: "navDevices", icon: RadioTower },
      { key: "alerts", label: "navAlerts", icon: Bell },
    ],
  },
  {
    title: "Analitik",
    items: [
      { key: "reports", label: "navReports", icon: BarChart3 },
      { key: "compare", label: "navCompare", icon: GitCompareArrows },
      { key: "progress", label: "navProgress", icon: Trophy },
      { key: "groups", label: "navGroups", icon: Layers },
    ],
  },
  {
    title: "Operasional",
    items: [
      { key: "admin", label: "navAdmin", icon: ShieldCheck, ownerOnly: true },
      { key: "settings", label: "navSettings", icon: Settings },
    ],
  },
];

export function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  const toggle = () => setTheme(resolvedTheme === "dark" ? "light" : "dark");
  return (
    <Button variant="ghost" size="icon" aria-label="Toggle theme" onClick={toggle}
      className="relative overflow-hidden rounded-full hover:bg-transparent dark:hover:bg-transparent">
      <Sun className="absolute inset-0 m-auto h-4 w-4 transition-all duration-300 dark:scale-0 dark:-rotate-90 dark:opacity-0" />
      <Moon className="absolute inset-0 m-auto h-4 w-4 hidden transition-all duration-300 dark:block" />
    </Button>
  );
}

function FlagId() {
  return (
    <svg viewBox="0 0 20 14" className="h-[13px] w-[18px] rounded-[3px] ring-1 ring-black/15" aria-hidden>
      <rect width="20" height="7" fill="#E70011" />
      <rect y="7" width="20" height="7" fill="#FFFFFF" />
    </svg>
  );
}

function FlagGb() {
  return (
    <svg viewBox="0 0 20 14" className="h-[13px] w-[18px] rounded-[3px] ring-1 ring-black/15" aria-hidden>
      <rect width="20" height="14" fill="#012169" />
      <path d="M0 0 L20 14 M20 0 L0 14" stroke="#FFFFFF" strokeWidth="2.4" />
      <path d="M0 0 L20 14 M20 0 L0 14" stroke="#C8102E" strokeWidth="1.1" />
      <path d="M10 0 V14 M0 7 H20" stroke="#FFFFFF" strokeWidth="4" />
      <path d="M10 0 V14 M0 7 H20" stroke="#C8102E" strokeWidth="2.4" />
    </svg>
  );
}

export function LangToggle({ compact = false }: { compact?: boolean }) {
  const { lang, setLang } = useStore();
  const next: Lang = lang === "id" ? "en" : "id";
  return (
    <button
      type="button"
      onClick={() => setLang(next)}
      aria-label={lang === "id" ? "Switch to English" : "Ganti ke Bahasa Indonesia"}
      title={lang === "id" ? "English" : "Bahasa Indonesia"}
      className="inline-flex h-8 w-10 items-center justify-center rounded-full transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--solar)]"
    >
      {lang === "id" ? <FlagId /> : <FlagGb />}
    </button>
  );
}

function NavList({ onNavigate }: { onNavigate?: () => void }) {
  const { lang, view, setView, session } = useStore();
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = () => {
      pbGet<{ unread: number }>("/api/alerts?count=1").then((d) => alive && setUnread(d.unread)).catch(() => {});
    };
    load();
    const iv = setInterval(load, 45000);
    return () => { alive = false; clearInterval(iv); };
  }, [view]);

  const isOwner = session?.role === "admin";
  return (
    <nav className="flex flex-col gap-5 px-3 pb-3" aria-label="Main">
      {GROUPS.map((group) => {
        const items = group.items.filter((i) => !i.ownerOnly || isOwner);
        if (!items.length) return null;
        return (
          <div key={group.title}>
            <div className="px-3 pb-1.5 text-[10px] font-bold uppercase tracking-[0.16em] text-muted-foreground/60">{group.title}</div>
            <div className="space-y-0.5">
              {items.map((item) => {
                const Icon = item.icon;
                const active = view === item.key;
                return (
                  <button
                    key={item.key}
                    onClick={() => { setView(item.key); onNavigate?.(); }}
                    aria-current={active ? "page" : undefined}
                    className={`group relative flex w-full items-center gap-3 rounded-xl px-3 py-2 text-[13px] transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--solar)] ${
                      active
                        ? "bg-primary/20 font-semibold text-foreground"
                        : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                    }`}
                  >
                    {active && <span aria-hidden className="absolute left-0 top-1/2 h-5 w-1 -translate-y-1/2 rounded-r-full bg-primary" />}
                    <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg transition-all ${active ? "bg-[#595959] text-white shadow-sm dark:bg-primary dark:text-primary-foreground" : "bg-muted/70 text-muted-foreground group-hover:bg-muted group-hover:text-foreground"}`}>
                      <Icon className="h-4 w-4" />
                    </span>
                    <span className="flex-1 text-left">{t(lang, item.label)}</span>
                    {item.key === "alerts" && unread > 0 && (
                      <span className={`flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[10px] font-bold ${
                        active ? "bg-primary/20 text-foreground" : "bg-foreground text-background"
                      }`}>{unread}</span>
                    )}
                    {active && <ChevronRight className="h-3.5 w-3.5 opacity-70" />}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </nav>
  );
}

function SidebarInner({ onNavigate }: { onNavigate?: () => void }) {
  const { lang, session, setSession, setView, devices, selectedDeviceId, setSelectedDeviceId } = useStore();
  const visibleDevices = devices.filter((d) => session?.role === "admin" || d.owner?.id === session?.id);
  const selectedDevice = visibleDevices.find((d) => d.id === selectedDeviceId);
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3 px-5 pb-5 pt-5">
        <div className="min-w-0 leading-tight">
          <div className="truncate text-[15px] font-bold tracking-tight">{t(lang, "appName")}</div>
          <div className="truncate text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Solar Command Center</div>
        </div>
      </div>

      <div className="px-5 pb-4">
        <Select value={selectedDeviceId ?? ""} onValueChange={(v) => { setSelectedDeviceId(v); onNavigate?.(); }}>
          <SelectTrigger className="h-9 w-full min-w-0 rounded-full border-border/60 bg-background/50 text-xs" aria-label={t(lang, "selectDevice")}>
            <MonitorSmartphone className="mr-1 h-3.5 w-3.5 shrink-0 opacity-70" />
            <span className="min-w-0 flex-1 truncate text-left">{selectedDevice?.name ?? t(lang, "selectDevice")}</span>
          </SelectTrigger>
          <SelectContent>
            {visibleDevices.map((d) => (
              <SelectItem key={d.id} value={d.id}>
                <span className="inline-flex max-w-64 min-w-0 items-center gap-2">
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${d.status === "online" ? "bg-emerald-400" : "bg-muted-foreground/40"}`} />
                  <span className="truncate">{d.name}</span>
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="flex-1 overflow-y-auto" style={{ scrollbarWidth: "thin" }}>
        <NavList onNavigate={onNavigate} />
      </div>

      <div className="border-t border-border/60 p-3">
        <div className="flex items-center gap-3 rounded-xl px-2 py-2">
          <div className="grid h-9 w-9 place-items-center rounded-full bg-gradient-to-br from-energy/30 to-battery/30 text-xs font-bold text-foreground ring-1 ring-border">
            {session?.name.split(" ").map((w) => w[0]).slice(0, 2).join("").toUpperCase()}
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[12px] font-semibold">{session?.name}</div>
            <div className="truncate text-[10px] text-muted-foreground">{session?.email}</div>
          </div>
          <Button
            variant="ghost" size="icon" className="h-8 w-8 rounded-full text-muted-foreground hover:text-foreground"
            title={t(lang, "logoutTitle")}
            onClick={async () => {
              try { await fetch("/api/auth/logout", { method: "POST" }); } catch { /* offline ok */ }
              setSession(null); setView("dashboard");
              toast.success(t(lang, "loggedOut"));
            }}
          >
            <LogOut className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
    </div>
  );
}

export function Sidebar() {
  const { lang, sidebarW: w, setSidebarW } = useStore();
  const onResizeDown = (e: RPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = w;
    const move = (ev: PointerEvent) => {
      const raw = startW + ev.clientX - startX;
      setSidebarW(raw < 90 ? 0 : raw);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return (
    <aside style={{ width: w, borderRightWidth: w === 0 ? 0 : undefined }} className="sticky top-0 hidden h-screen shrink-0 border-r border-border/60 bg-sidebar lg:flex lg:flex-col">
      <div style={{ width: w }} className="h-full shrink-0 overflow-hidden">
        <SidebarInner />
      </div>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={lang === "id" ? "Ubah ukuran sidebar" : "Resize sidebar"}
        aria-valuenow={Math.round(w)}
        tabIndex={0}
        title={lang === "id" ? "Geser untuk ubah ukuran, di bawah 90px hilang, klik dua kali untuk reset" : "Drag to resize, below 90px hides, double-click to reset"}
        onPointerDown={onResizeDown}
        onDoubleClick={() => setSidebarW(258)}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") { e.preventDefault(); setSidebarW(w + 12); }
          if (e.key === "ArrowLeft") { e.preventDefault(); setSidebarW(w - 12); }
        }}
        className="absolute -right-1 top-0 z-20 h-full w-2 cursor-col-resize touch-none outline-none transition-colors hover:bg-foreground/10 focus-visible:bg-foreground/15"
      />
    </aside>
  );
}

export function Topbar({ title }: { title: string }) {
  const { lang, setView, sidebarW, setSidebarW } = useStore();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [unread, setUnread] = useState(0);

  useEffect(() => {
    let alive = true;
    const load = () => pbGet<{ unread: number }>("/api/alerts?count=1").then((d) => alive && setUnread(d.unread)).catch(() => {});
    load();
    const iv = setInterval(load, 45000);
    return () => { alive = false; clearInterval(iv); };
  }, []);

  return (
    <header className="sticky top-0 z-30 flex h-16 items-center gap-2 border-b border-border/60 bg-background/50 pl-4 pr-3 backdrop-blur-md md:pr-6 relative">
      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetTrigger asChild>
          <Button variant="ghost" size="icon" className="rounded-full hover:bg-transparent dark:hover:bg-transparent lg:hidden" aria-label="Menu">
            <Menu className="h-5 w-5" />
          </Button>
        </SheetTrigger>
        <SheetContent side="left" className="w-64 border-r-border/60 bg-sidebar p-0">
          <SheetTitle className="sr-only">Menu</SheetTitle>
          <SidebarInner onNavigate={() => setMobileOpen(false)} />
        </SheetContent>
      </Sheet>

      <Button
        variant="ghost" size="icon"
        className="hidden rounded-full hover:bg-transparent dark:hover:bg-transparent lg:inline-flex"
        aria-label={sidebarW > 0 ? (lang === "id" ? "Sembunyikan sidebar" : "Hide sidebar") : (lang === "id" ? "Tampilkan sidebar" : "Show sidebar")}
        title={sidebarW > 0 ? (lang === "id" ? "Sembunyikan sidebar" : "Hide sidebar") : (lang === "id" ? "Tampilkan sidebar" : "Show sidebar")}
        onClick={() => setSidebarW(sidebarW > 0 ? 0 : 258)}
      >
        {sidebarW > 0 ? <PanelLeftClose className="h-5 w-5" /> : <PanelLeftOpen className="h-5 w-5" />}
      </Button>

      <div className="min-w-0 flex-1">
        <div className="truncate text-[15px] font-semibold tracking-tight">{title}</div>
        <div className="hidden text-[10px] uppercase tracking-[0.16em] text-muted-foreground sm:block">PolarBear · Monitoring</div>
      </div>

      <div className="flex items-center gap-2">
        <ThemeToggle />
        <LangToggle compact />
        <Button
          variant="ghost" size="icon" aria-label={t(lang, "navAlerts")}
          className="relative rounded-full bg-background/40 hover:bg-transparent dark:hover:bg-transparent"
          onClick={() => setView("alerts")}
        >
          <Bell className="h-4 w-4" />
          {unread > 0 && (
            <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-foreground text-background px-1 text-[9px] font-bold leading-none">
              {unread > 9 ? "9+" : unread}
            </span>
          )}
        </Button>
      </div>
    </header>
  );
}

export { SidebarInner };
export function MobileDevicesSelect() {
  const { devices, selectedDeviceId, setSelectedDeviceId, session } = useStore();
  const visible = devices.filter((d) => session?.role === "admin" || d.owner?.id === session?.id);
  const selected = visible.find((d) => d.id === selectedDeviceId);
  return (
    <Select value={selectedDeviceId ?? ""} onValueChange={setSelectedDeviceId}>
      <SelectTrigger className="h-8 w-full min-w-0 rounded-full text-xs">
        <span className="min-w-0 flex-1 truncate text-left">{selected?.name ?? ""}</span>
      </SelectTrigger>
      <SelectContent>
        {visible.map((d) => (
          <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
