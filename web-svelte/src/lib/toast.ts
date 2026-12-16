// Toast minimal pengganti sonner — API sama: toast.success/error/info(msg)
import { writable } from 'svelte/store'

export type ToastItem = { id: number; kind: 'success' | 'error' | 'info'; msg: string }

export const toasts = writable<ToastItem[]>([])

let seq = 1
function push(kind: ToastItem['kind'], msg: string) {
  const id = seq++
  toasts.update((list) => [...list.slice(-4), { id, kind, msg }])
  setTimeout(() => toasts.update((list) => list.filter((t) => t.id !== id)), 4200)
}

export const toast = {
  success: (msg: string) => push('success', msg),
  error: (msg: string) => push('error', msg),
  info: (msg: string) => push('info', msg),
  dismiss: (id: number) => toasts.update((list) => list.filter((t) => t.id !== id)),
}
