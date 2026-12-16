// Tema terang/gelap — class strategy pada <html> (pengganti next-themes, default dark)
import { writable } from 'svelte/store'

function initialDark(): boolean {
  try {
    return localStorage.getItem('pb-theme') !== 'light'
  } catch {
    return true
  }
}

export const dark = writable<boolean>(initialDark())

export function setDark(v: boolean) {
  dark.set(v)
  document.documentElement.classList.toggle('dark', v)
  try {
    localStorage.setItem('pb-theme', v ? 'dark' : 'light')
  } catch {}
}

export function toggleDark() {
  dark.update((v) => {
    setDark(!v)
    return !v
  })
}
