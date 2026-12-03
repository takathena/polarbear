"use client";
// Shell chrome: sidebar, topbar, toggles, device selector — inspired by chat.z.ai simplicity
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useTheme } from "next-themes";
import {
  LayoutDashboard, RadioTower, Bell, BarChart3, CreditCard, ShieldCheck, Settings,
  Sun, Moon, Languages, Menu, MonitorSmartphone, LogOut,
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

const NAV: { key: ViewKey; label: DictKey; icon: React.ComponentType<{ className?: string }>; ownerOnly?: boolean }[] = [
  { key: "dashboard", label: "navDashboard", icon: LayoutDashboard },
  { key: "devices", label: "navDevices", icon: RadioTower },
  { key: "alerts", label: "navAlerts", icon: Bell },
  { key: "reports", label: "navReports", icon: BarChart3 },
  { key: "subscription", label: "navSubscription", icon: CreditCard },
  { key: "admin", label: "navAdmin", icon: ShieldCheck, ownerOnly: true },
  { key: "settings", label: "navSettings", icon: Settings },
];

export function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  const toggle = () => setTheme(resolvedTheme === "dark" ? "light" : "dark");
  return (
    <Button variant="ghost" size="icon" aria-label="Toggle theme" onClick={toggle}
      className="relative overflow-hidden rounded-full">
      <Sun className="h-4 w-4 transition-all duration-300 dark:scale-0 dark:-rotate-90 dark:opacity-0" />
      <Moon className="h-4 w-4 hidden dark:block transition-all duration-300" />
    </Button>
  );
}

export function LangToggle({ compact = false }: { compact?: boolean }) {
  const { lang, setLang } = useStore();
  return (
    <div className="inline-flex items-center rounded-full border border-border bg-muted/40 p-0.5" role="group" aria-label="Language">
      {(["id", "en"] as Lang[]).map((l) => (
        <button
          key={l}
          onClick={() => setLang(l)}
          aria-pressed={lang === l}
          className={`px-2 py-0.5 rounded-full text-[11px] font-semibold uppercase tracking-wide transition-colors ${
            lang === l ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
          }`}
        >
          {compact ? l : l.toUpperCase()}
        </button>
      ))}
      {!compact && <Languages className="h-3 w-3 ml-1 mr-1.5 text-muted-foreground" aria-hidden />}
    </div>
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
    <nav className="flex flex-col gap-1 px-3" aria-label="Main">
      {NAV.map((item) => {
        if (item.ownerOnly && !isOwner) return null;
        const Icon = item.icon;
        const active = view === item.key;
        return (
          <button
            key={item.key}
            onClick={() => { setView(item.key); onNavigate?.(); }}
            aria-current={active ? "page" : undefined}
            className={`group flex items-center gap-3 rounded-xl px-3 py-2 text-sm transition-colors ${
              active ? "bg-primary text-primary-foreground font-medium" : "text-muted-foreground hover:bg-muted hover:text-foreground"
            }`}
          >
            <Icon className={`h-4 w-4 ${active ? "opacity-100" : "opacity-80"}`} />
            <span className="flex-1 text-left">{t(lang, item.label)}</span>
            {item.key === "alerts" && unread > 0 && (
              <span className="min-w-5 h-5 px-1.5 rounded-full bg-primary text-primary-foreground text-[10px] font-bold flex items-center justify-center"
                style={active ? { background: "var(--background)", color: "var(--foreground)" } : undefined}>
                {unread}
              </span>
            )}
          </button>
        );
      })}
    </nav>
  );
}

function SidebarInner({ onNavigate }: { onNavigate?: () => void }) {
  const { lang, session, setSession, setView } = useStore();
  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-2.5 px-5 pt-5 pb-4">
        <BearLogo />
        <div className="leading-tight">
          <div className="font-semibold tracking-tight text-[15px]">{t(lang, "appName")}</div>
          <div className="text-[11px] text-muted-foreground">{t(lang, "appTag")}</div>
        </div>
      </div>
      <div className="px-5 pb-2">
        <div className="text-[10px] font-semibold tracking-widest text-muted-foreground/70 uppercase">MENU</div>
      </div>
      <div className="flex-1 overflow-y-auto pb-2" style={{ scrollbarWidth: "thin" }}>
        <NavList onNavigate={onNavigate} />
      </div>
      <div className="border-t p-3">
        {session && (
          <div className="flex items-center gap-3 px-2 py-2">
            <div className="h-8 w-8 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-xs font-bold">
              {session.name.split(" ").map((w) => w[0]).slice(0, 2).join("")}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium truncate">{session.name}</div>
              <div className="text-[11px] text-muted-foreground capitalize">{session.role}</div>
            </div>
            <Button
              variant="ghost" size="icon" className="h-8 w-8 rounded-full"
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
        )}
      </div>
    </div>
  );
}

export function Sidebar() {
  return (
    <aside className="hidden lg:flex flex-col w-60 shrink-0 border-r border-border bg-sidebar h-screen sticky top-0">
      <SidebarInner />
    </aside>
  );
}

export function Topbar({ title }: { title: string }) {
  const { lang, devices, selectedDeviceId, setSelectedDeviceId, session } = useStore();
  const [mobileOpen, setMobileOpen] = useState(false);
  const visible = devices.filter((d) => session?.role === "admin" || d.owner?.id === session?.id);

  return (
    <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-border bg-background/85 backdrop-blur-md px-3 md:px-5">
      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetTrigger asChild>
          <Button variant="ghost" size="icon" className="lg:hidden rounded-full" aria-label="Menu">
            <Menu className="h-5 w-5" />
          </Button>
        </SheetTrigger>
        <SheetContent side="left" className="p-0 w-64">
          <SheetTitle className="sr-only">Menu</SheetTitle>
          <SidebarInner onNavigate={() => setMobileOpen(false)} />
        </SheetContent>
      </Sheet>

      <h1 className="font-semibold tracking-tight text-[15px] truncate flex-1 lg:flex-none">{title}</h1>

      <div className="ml-auto flex items-center gap-2">
        <div className="hidden md:block w-52">
          <Select value={selectedDeviceId ?? ""} onValueChange={setSelectedDeviceId}>
            <SelectTrigger className="h-8 rounded-full text-xs" aria-label={t(lang, "selectDevice")}>
              <MonitorSmartphone className="h-3.5 w-3.5 mr-1 opacity-70" />
              <SelectValue placeholder={t(lang, "selectDevice")} />
            </SelectTrigger>
            <SelectContent>
              {visible.map((d) => (
                <SelectItem key={d.id} value={d.id}>
                  <span className="inline-flex items-center gap-2">
                    <span className={`h-1.5 w-1.5 rounded-full ${d.status === "online" ? "bg-foreground" : "bg-muted-foreground/40"}`} />
                    {d.name}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <LangToggle compact />
        <ThemeToggle />
      </div>
    </header>
  );
}

export { SidebarInner };
export function MobileDevicesSelect() {
  const { devices, selectedDeviceId, setSelectedDeviceId, session } = useStore();
  const visible = devices.filter((d) => session?.role === "admin" || d.owner?.id === session?.id);
  return (
    <Select value={selectedDeviceId ?? ""} onValueChange={setSelectedDeviceId}>
      <SelectTrigger className="h-8 rounded-full text-xs w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {visible.map((d) => (
          <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
