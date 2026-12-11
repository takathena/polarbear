"use client";
// Settings view — tampilan, akun saya (tarif DR-26), Telegram pribadi (F-7),
// lokasi cuaca per device (F-8), admin: threshold cuaca + URL server, rumus F10
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Palette, Languages, Coins, CloudSun, Zap, Bot, Server, SunMedium, MapPin, Send, Search, KeyRound, Link2, Info, Save } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useStore } from "@/lib/store";
import { t, type DictKey } from "@/lib/i18n";
import { pbGet, pbPost, pbApiPatch, fmtRp, type Lang } from "@/lib/pb";
import { IntegrationsView } from "@/components/polarbear/features";
import { ButtonGroup } from "@/components/polarbear/button-group";
import { ActionButton } from "@/components/polarbear/action-button";

type GeoResult = { id: number; name: string; lat: number; lon: number; label: string };

const EVENT_KEYS: { id: string; key: DictKey }[] = [
  { id: "fault", key: "evFault" }, { id: "warning", key: "evWarning" },
  { id: "offline", key: "evOffline" }, { id: "low_soc", key: "evLowSoc" },
  { id: "high_temp", key: "evHighTemp" }, { id: "over_load", key: "evOverLoad" },
];

export function SettingsView({ lang }: { lang: Lang }) {
  const { session, setSession, setLang, devices, bumpRefresh } = useStore();
  const { theme, setTheme } = useThemeSafe();
  const isOwner = session?.role === "admin";

  // akun saya
  const [rate, setRate] = useState<string>(String(session?.rateRpPerKwh ?? 1444.7));
  const [tgEnabled, setTgEnabled] = useState(session?.telegramEnabled ?? false);
  const [botToken, setBotToken] = useState("");
  const [chatId, setChatId] = useState("");
  const [events, setEvents] = useState<string[]>(session?.telegramEvents?.split(",") ?? ["fault", "offline", "low_soc"]);
  const [savingTg, setSavingTg] = useState(false);

  // P1-12: ganti password mandiri
  const [pwOld, setPwOld] = useState("");
  const [pwNew, setPwNew] = useState("");
  const [pwBusy, setPwBusy] = useState(false);
  const changePassword = async () => {
    if (!pwOld || pwNew.length < 8) { toast.error(t(lang, "pwFail")); return false; }
    setPwBusy(true);
    try {
      await pbPost("/api/me/password", { oldPassword: pwOld, newPassword: pwNew });
      toast.success(t(lang, "pwOk"));
      setPwOld(""); setPwNew("");
      return true;
    } catch { toast.error(t(lang, "pwFail")); return false; }
    finally { setPwBusy(false); }
  };

  // lokasi cuaca
  const [locDeviceId, setLocDeviceId] = useState<string>("");
  const [geoQ, setGeoQ] = useState("");
  const [geoResults, setGeoResults] = useState<GeoResult[]>([]);
  const [geoBusy, setGeoBusy] = useState(false);
  // Pemilih titik peta (Leaflet CDN + tile OSM, tanpa dependensi build): klik → koordinat → /api/device-location.
  const [mapOpen, setMapOpen] = useState(false);
  const [mapPick, setMapPick] = useState<{ lat: number; lon: number; label: string } | null>(null);
  const mapDivRef = useRef<HTMLDivElement | null>(null);
  const mapInstRef = useRef<{ remove: () => void } | null>(null);
  useEffect(() => {
    if (!mapOpen) return;
    let cancelled = false;
    const centerDev = devices.find((d) => d.id === locDeviceId);
    const cLat = centerDev?.lat ?? -2.5;
    const cLon = centerDev?.lon ?? 118;
    const init = () => {
      const L = (window as unknown as { L: any }).L;
      if (!L || !mapDivRef.current || cancelled) return;
      mapInstRef.current?.remove();
      const map = L.map(mapDivRef.current).setView([cLat, cLon], centerDev?.lat != null ? 12 : 5);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      }).addTo(map);
      const marker = L.marker([cLat, cLon]).addTo(map);
      map.on("click", async (e: { latlng: { lat: number; lng: number } }) => {
        const { lat, lng } = e.latlng;
        marker.setLatLng([lat, lng]);
        setMapPick({ lat, lon: lng, label: `${lat.toFixed(4)}, ${lng.toFixed(4)}` });
        try {
          const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&accept-language=id`, { headers: { Accept: "application/json" } });
          const j = await r.json();
          const label = typeof j?.display_name === "string" ? j.display_name.split(", ").slice(0, 3).join(", ") : "";
          if (!cancelled && label) setMapPick({ lat, lon: lng, label });
        } catch { /* label koordinat tetap dipakai */ }
      });
      mapInstRef.current = map;
      setTimeout(() => map.invalidateSize(), 60);
    };
    const Lany = (window as unknown as { L?: unknown }).L;
    if (Lany) { init(); }
    else {
      const link = document.createElement("link");
      link.rel = "stylesheet"; link.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
      document.head.appendChild(link);
      const sc = document.createElement("script");
      sc.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
      sc.onload = init;
      document.head.appendChild(sc);
    }
    return () => { cancelled = true; mapInstRef.current?.remove(); mapInstRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapOpen]);

  // admin
  const [thresholds, setThresholds] = useState({ clearMaxPct: 30, rainMinPct: 70 });
  const [serverUrl, setServerUrl] = useState("");
  const [admBot, setAdmBot] = useState("");
  const [admChat, setAdmChat] = useState("");

  useEffect(() => {
    pbGet<{
      appSettings: Record<string, string>;
      locations: { id: string; name: string; lat: number | null; lon: number | null; location: string | null }[];
      user: typeof session;
    }>("/api/meta").then((m) => {
      if (m.appSettings.weather_thresholds) setThresholds(JSON.parse(m.appSettings.weather_thresholds));
      if (m.appSettings.server_url) setServerUrl(m.appSettings.server_url);
      if (m.locations?.length && !locDeviceId) setLocDeviceId(m.locations[0].id);
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (session) {
      setRate(String(session.rateRpPerKwh));
      setTgEnabled(session.telegramEnabled);
      setEvents((session.telegramEvents || "fault,offline,low_soc").split(","));
    }
  }, [session]);

  const saveMe = async (patch: Record<string, unknown>, okMsg?: string) => {
    try {
      const r = await pbApiPatch<{ user: NonNullable<typeof session> }>("/api/me", patch);
      setSession(r.user);
      if (okMsg) toast.success(okMsg);
      bumpRefresh();
      return true;
    } catch { toast.error("Failed"); return false; }
  };

  const testTelegram = async () => {
    try {
      const r = await pbPost<{ delivered: boolean; reason: string }>("/api/alerts", { action: "test" });
      if (r.delivered) toast.success(t(lang, "testSent"));
      else toast.error(t(lang, "testFailed") + ` (${r.reason})`);
    } catch { toast.error("Failed"); }
  };

  const searchGeo = async () => {
    if (!geoQ || geoQ.length < 2) return;
    setGeoBusy(true);
    try {
      const r = await pbGet<{ results: GeoResult[] }>(`/api/geocode?q=${encodeURIComponent(geoQ)}`);
      setGeoResults(r.results);
    } catch { setGeoResults([]); }
    setGeoBusy(false);
  };

  const applyLoc = async (g: GeoResult) => {
    try {
      const r = await pbPost<{ weatherUpdated: boolean }>("/api/device-location", {
        deviceId: locDeviceId, label: g.label, lat: g.lat, lon: g.lon,
      });
      toast.success(t(lang, "locApplied") + (r.weatherUpdated ? "" : " (fetch ulang menyusul)"));
      bumpRefresh();
    } catch { toast.error("Failed"); }
  };

  const saveAdmin = async () => {
    try {
      await pbPost("/api/admin", {
        action: "update-settings", serverUrl,
        weatherThresholds: thresholds,
        adminTelegram: { botToken: admBot, chatId: admChat },
      });
      toast.success(t(lang, "saved"));
      return true;
    } catch { toast.error("Failed"); return false; }
  };

  const toggleEvent = (ev: string) => {
    setEvents((prev) => prev.includes(ev) ? prev.filter((x) => x !== ev) : [...prev, ev]);
  };

  const myDevices = devices.filter((d) => isOwner || d.owner?.id === session?.id);

  const [activeChip, setActiveChip] = useState("set-tampilan");
  useEffect(() => {
    const obs = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) setActiveChip(e.target.id); }, { rootMargin: "-15% 0px -78% 0px" });
    ["set-tampilan", "set-akun", "set-password", "set-telegram", "set-integrasi", "set-lokasi", "set-formula", "set-server", "set-about"].forEach((id) => { const el = document.getElementById(id); if (el) obs.observe(el); });
    return () => obs.disconnect();
  }, []);

  const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  const chips = [
    { id: "set-tampilan", label: t(lang, "appearance"), icon: Palette },
    { id: "set-akun", label: t(lang, "myAccount"), icon: Coins },
    { id: "set-password", label: t(lang, "pwTitle"), icon: KeyRound },
    { id: "set-telegram", label: t(lang, "telegramUserCfg"), icon: Bot },
    { id: "set-integrasi", label: lang === "id" ? "Integrasi" : "Integrations", icon: Link2 },
    { id: "set-lokasi", label: t(lang, "weatherLocTitle"), icon: MapPin },
    { id: "set-formula", label: t(lang, "formulaSection"), icon: Zap },
    ...(isOwner ? [{ id: "set-server", label: t(lang, "serverCfg"), icon: Server }] : []),
    { id: "set-about", label: t(lang, "about"), icon: Info },
  ];

  return (
    <div className="space-y-4">
      <div className="sticky top-[var(--stick-offset,72px)] z-50 flex justify-center pointer-events-none isolate">
        <div className="pointer-events-auto max-w-full overflow-x-auto [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <ButtonGroup className="[&>button]:h-9 [&>button]:text-sm" size="md" collapseLabels={false} label="Sections" items={chips.map((c) => ({ id: c.id, label: c.label, icon: <c.icon className="h-3.5 w-3.5" />, active: activeChip === c.id, onClick: () => jump(c.id) }))} />
        </div>
      </div>
      <div className="grid items-start gap-4 xl:grid-cols-2">
      {/* tampilan */}
      <Card id="set-tampilan" className="rounded-[12px] scroll-mt-[calc(var(--stick-offset,72px)+52px)]">
        <CardHeader className="pb-3"><CardTitle className="text-sm font-semibold flex items-center gap-2"><Palette className="h-4 w-4" />{t(lang, "appearance")}</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-sm flex items-center gap-2"><SunMedium className="h-4 w-4 text-muted-foreground" />{t(lang, "theme")}</span>
            <ButtonGroup size="md" label={t(lang, "theme")} items={[
              { id: "light", label: t(lang, "themeLight"), active: theme === "light", onClick: () => setTheme("light") },
              { id: "dark", label: t(lang, "themeDark"), active: theme === "dark", onClick: () => setTheme("dark") },
              { id: "system", label: t(lang, "themeSystem"), active: theme === "system", onClick: () => setTheme("system") },
            ]} />
          </div>
          <div className="flex items-center justify-between">
            <span className="text-sm flex items-center gap-2"><Languages className="h-4 w-4 text-muted-foreground" />{t(lang, "language")}</span>
            <ButtonGroup size="md" label={t(lang, "language")} items={[
              { id: "id", label: "ID", active: lang === "id", onClick: () => setLang("id") },
              { id: "en", label: "EN", active: lang === "en", onClick: () => setLang("en") },
            ]} />
          </div>
        </CardContent>
      </Card>

      {/* akun saya — tarif (DR-26: client dapat mengubah) */}
      <Card id="set-akun" className="rounded-[12px] scroll-mt-[calc(var(--stick-offset,72px)+52px)]">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-semibold flex items-center gap-2"><Coins className="h-4 w-4" />{t(lang, "myAccount")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center gap-3 flex-wrap">
            <span className="text-sm text-muted-foreground">{session?.email}</span>
            <Badge variant="outline" className="rounded-full text-[10px] capitalize">{session?.role}</Badge>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-sm flex-1">{t(lang, "tariffEditable")}</span>
            <Input className="w-32 rounded-full h-9 text-right" value={rate} onChange={(e) => setRate(e.target.value)} inputMode="decimal" />
            <span className="text-sm text-muted-foreground">Rp/kWh · {fmtRp(Number(rate) || 0)}</span>
            <ActionButton size="sm" icon={<Save className="h-3.5 w-3.5" />} labels={{ pending: lang === "id" ? "Menyimpan" : "Saving", success: t(lang, "saved"), error: lang === "id" ? "Coba lagi" : "Try again" }} action={async () => { if (await saveMe({ rateRpPerKwh: Number(rate) || 0 }, t(lang, "saved")) === false) throw new Error("save failed"); }}>
              {t(lang, "save")}
            </ActionButton>
          </div>
          <p className="text-[11px] text-muted-foreground">{t(lang, "tariffNote")}</p>
        </CardContent>
      </Card>

      </div>
      <div className="grid items-start gap-4 xl:grid-cols-2">
      {/* P1-12: ganti password mandiri */}
      <Card id="set-password" className="rounded-[12px] scroll-mt-[calc(var(--stick-offset,72px)+52px)]">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-semibold flex items-center gap-2"><KeyRound className="h-4 w-4" />{t(lang, "pwTitle")}</CardTitle>
          <p className="text-xs text-muted-foreground">{t(lang, "pwSub")}</p>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid sm:grid-cols-2 gap-3">
            <label className="text-xs space-y-1.5 block">
              <span className="text-muted-foreground">{t(lang, "pwOld")}</span>
              <Input className="rounded-xl h-9" type="password" autoComplete="current-password"
                value={pwOld} onChange={(e) => setPwOld(e.target.value)} />
            </label>
            <label className="text-xs space-y-1.5 block">
              <span className="text-muted-foreground">{t(lang, "pwNew")}</span>
              <Input className="rounded-xl h-9" type="password" autoComplete="new-password"
                value={pwNew} onChange={(e) => setPwNew(e.target.value)} />
            </label>
          </div>
          <ActionButton size="sm" icon={<Save className="h-3.5 w-3.5" />} disabled={pwBusy || !pwOld || pwNew.length < 8} labels={{ pending: lang === "id" ? "Menyimpan" : "Saving", success: t(lang, "pwOk"), error: t(lang, "pwFail") }} action={async () => { if (await changePassword() === false) throw new Error("change failed"); }}>
            {t(lang, "pwBtn")}
          </ActionButton>
        </CardContent>
      </Card>

      {/* Telegram pribadi (F-7) */}
      <Card id="set-telegram" className="rounded-[12px] scroll-mt-[calc(var(--stick-offset,72px)+52px)]">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-semibold flex items-center gap-2"><Bot className="h-4 w-4" />{t(lang, "telegramUserCfg")}</CardTitle>
          <p className="text-xs text-muted-foreground">{t(lang, "telegramUserSub")}</p>
        </CardHeader>
        <CardContent className="space-y-3">
          <label className="text-xs space-y-1.5 block">
            <span className="text-muted-foreground">{t(lang, "botTokenLabel")}</span>
            <Input className="rounded-xl h-9 font-mono text-xs" type="password" placeholder="123456:ABC-DEF…"
              defaultValue={session?.botToken ?? ""} onBlur={(e) => setBotToken(e.target.value.trim())} />
          </label>
          <label className="text-xs space-y-1.5 block">
            <span className="text-muted-foreground">{t(lang, "chatIdLabel")}</span>
            <Input className="rounded-xl h-9 font-mono text-xs" placeholder="123456789 / @nama_channel"
              defaultValue={session?.chatId ?? ""} onBlur={(e) => setChatId(e.target.value.trim())} />
          </label>
          <div className="flex items-center justify-between">
            <span className="text-sm">{t(lang, "eventsLabel")}</span>
            <div className="flex flex-wrap gap-1.5 justify-end">
              {EVENT_KEYS.map((e) => (
                <button key={e.id} onClick={() => toggleEvent(e.id)}
                  className={`rounded-full border px-2.5 py-1 text-[10px] font-medium transition-colors ${
                    events.includes(e.id) ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted-foreground hover:text-foreground"}`}>
                  {t(lang, e.key)}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center justify-between">
            <Switch checked={tgEnabled} onCheckedChange={(v) => setTgEnabled(v)} />
            <div className="flex gap-2">
              <Button size="sm" variant="outline" className="rounded-full text-xs" onClick={testTelegram}>
                <Send className="h-3 w-3 mr-1" />{t(lang, "testSendBtn")}
              </Button>
              <ActionButton size="sm" icon={<Save className="h-3.5 w-3.5" />} disabled={savingTg} labels={{ pending: lang === "id" ? "Menyimpan" : "Saving", success: t(lang, "saved"), error: lang === "id" ? "Coba lagi" : "Try again" }} action={async () => { setSavingTg(true); try { if (await saveMe({ botToken, chatId, telegramEnabled: tgEnabled, telegramEvents: events.join(",") }, t(lang, "saved")) === false) throw new Error("save failed"); } finally { setSavingTg(false); } }}>
                {t(lang, "save")}
              </ActionButton>
            </div>
          </div>
        </CardContent>
      </Card>

      </div>
      {/* API & Integrasi: Telegram link, Notifikasi Pintar, Share Link, API key, webhook (dulu section Integrasi sendiri) */}
      <div id="set-integrasi" className="scroll-mt-[calc(var(--stick-offset,72px)+52px)]">
        <IntegrationsView lang={lang} />
      </div>

      {/* lokasi cuaca per device (F-8) */}
      <Card id="set-lokasi" className="rounded-[12px] scroll-mt-[calc(var(--stick-offset,72px)+52px)]">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-semibold flex items-center gap-2"><MapPin className="h-4 w-4" />{t(lang, "weatherLocTitle")}</CardTitle>
          <p className="text-xs text-muted-foreground">{t(lang, "weatherLocSub")}</p>
        </CardHeader>
        <CardContent className="space-y-3">
          <Select value={locDeviceId} onValueChange={setLocDeviceId}>
            <SelectTrigger className="h-9 rounded-full w-64"><SelectValue /></SelectTrigger>
            <SelectContent>
              {myDevices.map((d) => <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>)}
            </SelectContent>
          </Select>
          <div className="flex gap-2">
            <Input className="rounded-full h-9" placeholder={t(lang, "searchCity")} value={geoQ} onChange={(e) => setGeoQ(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") searchGeo(); }} />
            <Button size="sm" variant="outline" className="rounded-full h-9" onClick={searchGeo} disabled={geoBusy}>
              <Search className="h-3.5 w-3.5" />
            </Button>
          </div>
          <div>
            <Button size="sm" variant="outline" className="rounded-full h-9" onClick={() => setMapOpen((o) => !o)} aria-expanded={mapOpen}>
              <MapPin className="h-3.5 w-3.5" />{t(lang, "mapPickBtn")}
            </Button>
          </div>
          {mapOpen && (
            <div className="space-y-2">
              <div ref={mapDivRef} className="h-72 w-full overflow-hidden rounded-xl border border-border" role="application" aria-label={t(lang, "mapPickHint")} />
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                  {mapPick ? `${mapPick.label} (${mapPick.lat.toFixed(4)}, ${mapPick.lon.toFixed(4)})` : t(lang, "mapPickHint")}
                </span>
                <Button size="sm" className="rounded-full h-9" disabled={!mapPick} onClick={() => { if (mapPick) void applyLoc({ id: 0, name: "", lat: mapPick.lat, lon: mapPick.lon, label: mapPick.label }); }}>
                  {t(lang, "mapUsePoint")}
                </Button>
              </div>
            </div>
          )}
          {geoResults.length > 0 && (
            <div className="space-y-1.5">
              {geoResults.map((g) => (
                <button key={g.id} onClick={() => applyLoc(g)}
                  className="w-full flex items-center justify-between rounded-xl border border-border px-3 py-2 text-xs hover:bg-muted/40 transition-colors">
                  <span className="flex items-center gap-1.5"><MapPin className="h-3 w-3 text-muted-foreground" />{g.label}</span>
                  <span className="text-[10px] text-muted-foreground">{g.lat.toFixed(2)}, {g.lon.toFixed(2)}</span>
                </button>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <div className="grid items-start gap-4 xl:grid-cols-2">
      {/* formula F10 */}
      <Card id="set-formula" className="rounded-[12px] scroll-mt-[calc(var(--stick-offset,72px)+52px)]">
        <CardHeader className="pb-3"><CardTitle className="text-sm font-semibold flex items-center gap-2"><Zap className="h-4 w-4" />{t(lang, "formulaSection")}</CardTitle></CardHeader>
        <CardContent>
          <div className="rounded-xl bg-muted/50 p-3 text-sm font-mono">{t(lang, "methodFormula")}</div>
          <p className="text-xs text-muted-foreground mt-2">{t(lang, "methodDesc")}</p>
        </CardContent>
      </Card>

      {/* admin: server + threshold cuaca + telegram admin */}
      {isOwner && (
        <Card id="set-server" className="rounded-[12px] scroll-mt-[calc(var(--stick-offset,72px)+52px)]">
          <CardHeader className="pb-3"><CardTitle className="text-sm font-semibold flex items-center gap-2"><CloudSun className="h-4 w-4" />{t(lang, "serverCfg")} · Admin</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <div className="grid sm:grid-cols-2 gap-4">
              <label className="text-xs space-y-1.5 block">
                <span className="text-muted-foreground">{t(lang, "clearMax")}</span>
                <Input className="rounded-full h-9" value={thresholds.clearMaxPct}
                  onChange={(e) => setThresholds({ ...thresholds, clearMaxPct: Number(e.target.value) || 0 })} inputMode="numeric" />
              </label>
              <label className="text-xs space-y-1.5 block">
                <span className="text-muted-foreground">{t(lang, "rainMin")}</span>
                <Input className="rounded-full h-9" value={thresholds.rainMinPct}
                  onChange={(e) => setThresholds({ ...thresholds, rainMinPct: Number(e.target.value) || 0 })} inputMode="numeric" />
              </label>
            </div>
            <label className="text-xs space-y-1.5 block">
              <span className="text-muted-foreground flex items-center gap-1.5"><Server className="h-3 w-3" />{t(lang, "serverUrl")}</span>
              <Input className="rounded-xl h-9 font-mono text-xs" value={serverUrl} onChange={(e) => setServerUrl(e.target.value)} placeholder="https://domainanda.com" />
            </label>
            <div className="grid sm:grid-cols-2 gap-4">
              <label className="text-xs space-y-1.5 block">
                <span className="text-muted-foreground">{t(lang, "botTokenLabel")} (admin)</span>
                <Input className="rounded-xl h-9 font-mono text-xs" type="password" value={admBot} onChange={(e) => setAdmBot(e.target.value)} placeholder="(terisi di DB)" />
              </label>
              <label className="text-xs space-y-1.5 block">
                <span className="text-muted-foreground">{t(lang, "chatIdLabel")} (admin)</span>
                <Input className="rounded-xl h-9 font-mono text-xs" value={admChat} onChange={(e) => setAdmChat(e.target.value)} placeholder="(terisi di DB)" />
              </label>
            </div>
            <div className="flex gap-2">
              <ActionButton size="sm" icon={<Save className="h-3.5 w-3.5" />} labels={{ pending: lang === "id" ? "Menyimpan" : "Saving", success: t(lang, "saved"), error: lang === "id" ? "Coba lagi" : "Try again" }} action={async () => { if (await saveAdmin() === false) throw new Error("save failed"); }}>{t(lang, "save")}</ActionButton>
              <Button size="sm" variant="outline" className="rounded-full" onClick={() => pbPost<{ delivered: boolean }>("/api/admin", { action: "test-admin-telegram" }).then((r) => toast.success(r.delivered ? t(lang, "testSent") : t(lang, "testFailed"))).catch(() => toast.error(t(lang, "testFailed")))}>
                <Send className="h-3 w-3 mr-1" />{t(lang, "testSendBtn")}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* about */}
      <Card id="set-about" className="rounded-[12px] scroll-mt-[calc(var(--stick-offset,72px)+52px)]">
        <CardHeader className="pb-3"><CardTitle className="text-sm font-semibold">{t(lang, "about")}</CardTitle></CardHeader>
        <CardContent>
          <p className="text-xs text-muted-foreground leading-relaxed">{t(lang, "aboutText")}</p>
          <div className="mt-2 flex gap-2 flex-wrap">
            <Badge variant="outline" className="rounded-full text-[10px]">PolarBear v2.0 · Rust + TimescaleDB</Badge>
            <Badge variant="outline" className="rounded-full text-[10px]">ESP32 · MicroPython</Badge>
            <Badge variant="outline" className="rounded-full text-[10px]">Modbus RS485</Badge>
            <Badge variant="outline" className="rounded-full text-[10px]">F1–F10 · DR-01–33</Badge>
          </div>
        </CardContent>
      </Card>
      </div>
    </div>
  );
}

// tiny wrapper to avoid next-themes SSR complaints
import { useTheme } from "next-themes";
function useThemeSafe() {
  const { theme, setTheme } = useTheme();
  return { theme: (theme ?? "system") as string, setTheme };
}
