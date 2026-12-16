// Store aplikasi — port dari zustand store (store.ts React).
// Svelte stores + persist manual subset yang sama ke localStorage.
import { writable, get } from 'svelte/store'
import type { Lang, SessionUser, ViewKey, DeviceRow, ProfileRow, WeatherRow } from './pb'

const KEY = 'polarbear-ui-svelte'

type Persisted = {
  lang?: Lang
  view?: ViewKey
  session?: SessionUser | null
  selectedDeviceId?: string | null
  sidebarW?: number
  sidebarLastW?: number
}

function loadPersisted(): Persisted {
  try {
    const raw = localStorage.getItem(KEY)
    return raw ? (JSON.parse(raw) as Persisted) : {}
  } catch {
    return {}
  }
}

const persisted = loadPersisted()

export const lang = writable<Lang>(persisted.lang ?? 'id')
export const view = writable<ViewKey>(persisted.view ?? 'dashboard')
export const session = writable<SessionUser | null>(persisted.session ?? null)
export const selectedDeviceId = writable<string | null>(persisted.selectedDeviceId ?? null)
export const devices = writable<DeviceRow[]>([])
export const profiles = writable<ProfileRow[]>([])
export const weather = writable<WeatherRow[]>([])
export const refreshTick = writable<number>(0)
export const sidebarW = writable<number>(persisted.sidebarW ?? 258)
export const sidebarLastW = writable<number>(persisted.sidebarLastW ?? 258)

function persist() {
  try {
    const data: Persisted = {
      lang: get(lang),
      view: get(view),
      session: get(session),
      selectedDeviceId: get(selectedDeviceId),
      sidebarW: get(sidebarW),
      sidebarLastW: get(sidebarLastW),
    }
    localStorage.setItem(KEY, JSON.stringify(data))
  } catch {}
}

for (const s of [lang, view, session, selectedDeviceId, sidebarW, sidebarLastW]) {
  s.subscribe(persist)
}

// --- setter helpers (semantik sama dengan actions zustand lama) ---
export const setLang = (l: Lang) => lang.set(l)
export const setView = (v: ViewKey) => view.set(v)
export function setSession(u: SessionUser | null) {
  session.set(u)
  // Section terakhir dipertahankan antar-refresh; hanya admin yang tidak valid
  // untuk role non-admin sehingga jatuh ke dashboard.
  if (u && u.role !== 'admin' && get(view) === 'admin') view.set('dashboard')
}
export const setSelectedDeviceId = (id: string | null) => selectedDeviceId.set(id)
export const setDevices = (d: DeviceRow[]) => devices.set(d)
export const setProfiles = (p: ProfileRow[]) => profiles.set(p)
export const setWeather = (w: WeatherRow[]) => weather.set(w)
export const bumpRefresh = () => refreshTick.update((n) => n + 1)
export function setSidebarWValue(w: number) {
  const c = Math.min(258, Math.max(0, Math.round(w)))
  sidebarW.set(c)
  if (c >= 120) sidebarLastW.set(c)
}
