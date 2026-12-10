"use client";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { Lang, SessionUser, ViewKey, DeviceRow, ProfileRow, WeatherRow } from "./pb";

type PBEStore = {
  lang: Lang;
  setLang: (l: Lang) => void;
  view: ViewKey;
  setView: (v: ViewKey) => void;
  session: SessionUser | null;
  setSession: (u: SessionUser | null) => void;
  selectedDeviceId: string | null;
  setSelectedDeviceId: (id: string | null) => void;
  devices: DeviceRow[];
  setDevices: (d: DeviceRow[]) => void;
  profiles: ProfileRow[];
  setProfiles: (p: ProfileRow[]) => void;
  weather: WeatherRow[];
  setWeather: (w: WeatherRow[]) => void;
  refreshTick: number;
  bumpRefresh: () => void;
  sidebarW: number;
  sidebarLastW: number;
  setSidebarW: (w: number) => void;
};

export const useStore = create<PBEStore>()(
  persist(
    (set) => ({
      lang: "id",
      setLang: (l) => set({ lang: l }),
      view: "dashboard",
      setView: (v) => set({ view: v }),
      session: null,
      // Section terakhir dipertahankan antar-refresh (view ikut terpersist, DR-13); hanya admin
      // yang tidak valid untuk role non-admin sehingga jatuh ke dashboard.
      setSession: (u) => set((s) => ({ session: u, view: u && u.role !== "admin" && s.view === "admin" ? "dashboard" : s.view })),
      selectedDeviceId: null,
      setSelectedDeviceId: (id) => set({ selectedDeviceId: id }),
      devices: [],
      setDevices: (d) => set({ devices: d }),
      profiles: [],
      setProfiles: (p) => set({ profiles: p }),
      weather: [],
      setWeather: (w) => set({ weather: w }),
      refreshTick: 0,
      bumpRefresh: () => set((s) => ({ refreshTick: s.refreshTick + 1 })),
      sidebarW: 258,
      sidebarLastW: 258,
      setSidebarW: (w) => { const c = Math.min(420, Math.max(0, Math.round(w))); set(c >= 120 ? { sidebarW: c, sidebarLastW: c } : { sidebarW: c }); },
    }),
    { name: "polarbear-ui", partialize: (s) => ({ lang: s.lang, view: s.view, session: s.session, selectedDeviceId: s.selectedDeviceId, sidebarW: s.sidebarW, sidebarLastW: s.sidebarLastW }) }
  )
);
