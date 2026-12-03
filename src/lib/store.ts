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
};

export const useStore = create<PBEStore>()(
  persist(
    (set) => ({
      lang: "id",
      setLang: (l) => set({ lang: l }),
      view: "dashboard",
      setView: (v) => set({ view: v }),
      session: null,
      // view "admin" dipertahankan agar route /admin tidak ter-reset saat sesi boot (DR-13)
      setSession: (u) => set((s) => ({ session: u, view: s.view === "admin" ? "admin" : "dashboard" })),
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
    }),
    { name: "polarbear-ui", partialize: (s) => ({ lang: s.lang, session: s.session, selectedDeviceId: s.selectedDeviceId }) }
  )
);
