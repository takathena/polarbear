"use client";
// Fitur v1.1 sisi admin (FEATURE-PLAN): A1 Dashboard Bisnis, A2 Kupon & Promo,
// A3 Broadcast Telegram, A4 Bantuan User (reset password + impersonasi).
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import {
  Plus, TicketPercent, Send, Megaphone, LifeBuoy,
  Wallet, Copy, Check, Trash2, Search, Eye, RefreshCw, Receipt, Save, MessageCircle, Pencil, X,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ActionButton } from "@/components/polarbear/action-button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useStore } from "@/lib/store";
import {
  pbGet, pbPost, fmtRp, fmtDate, fmtDateTime,
  type Lang, type PlanRow, type PaymentRow,
} from "@/lib/pb";
import Plot from "@/components/polarbear/plotly";

const L = (lang: Lang, id: string, en: string) => (lang === "id" ? id : en);

// ------------------------------------------------------------------
// A1 — Dashboard Bisnis
// ------------------------------------------------------------------
type Stats = {
  mrrNow: number; mrrPrev: number; growthPct: number | null;
  activeDevices: number; expiredDevices: number;
  revenueThisMonth: number; paymentsThisMonthCount: number;
  registrationsThisMonth: { day: string; count: number }[];
  deviceRegistrationsThisMonth: { day: string; count: number }[];
  recentPayments: { id: string; paidAt: string; amountRp: number; method: string; plan: string; deviceName: string }[];
  expiring: { deviceId: string; deviceName: string; ownerName: string | null; ownerEmail: string | null; expiresAt: string; daysLeft: number; priceRp: number }[];
  revenue12: { month: string; total: number }[];
};

export function BusinessTab({ lang }: { lang: Lang }) {
  const [stats, setStats] = useState<Stats | null>(null);
  useEffect(() => { pbGet<Stats>("/api/admin/stats").then(setStats).catch(() => setStats(null)); }, []);
  if (!stats) return (
    <div className="space-y-4">
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {[...Array(4)].map((_, i) => <Skeleton key={i} className="h-[118px] rounded-xl" />)}
      </div>
      <Skeleton className="h-[150px] rounded-xl" />
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <Skeleton className="h-[300px] rounded-xl" />
        <Skeleton className="h-[300px] rounded-xl" />
      </div>
      <Skeleton className="h-[220px] rounded-xl" />
    </div>
  );

  const regTotal = stats.registrationsThisMonth.reduce((s, r) => s + r.count, 0);
  const devTotal = stats.deviceRegistrationsThisMonth.reduce((s, r) => s + r.count, 0);
  const regToday = stats.registrationsThisMonth[stats.registrationsThisMonth.length - 1]?.count ?? 0;
  const growthText = stats.growthPct === null ? "-" : `${stats.growthPct >= 0 ? "+" : ""}${stats.growthPct.toFixed(0)}%`;
  const dayFmt = (day: string) => new Intl.DateTimeFormat(lang === "id" ? "id-ID" : "en-US", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Jakarta" }).format(new Date(`${day}T12:00:00`));
  const monthFmt = (m: string) => new Intl.DateTimeFormat(lang === "id" ? "id-ID" : "en-US", { month: "long", year: "numeric" }).format(new Date(`${m}-02T00:00:00`));
  const monthShort = (m: string) => new Intl.DateTimeFormat(lang === "id" ? "id-ID" : "en-US", { month: "short", year: "2-digit" }).format(new Date(`${m}-02T00:00:00`));
  const kpis = [
    { label: L(lang, "Pendapatan bulan ini", "Revenue this month"), value: fmtRp(stats.revenueThisMonth), tone: "#22c55e", caption: `${stats.paymentsThisMonthCount} ${L(lang, "transaksi", "transactions")}` },
    { label: `MRR ${L(lang, "berjalan", "current")}`, value: fmtRp(stats.mrrNow), tone: "#38bdf8", caption: `${growthText} ${L(lang, "vs bulan lalu", "vs last month")}` },
    { label: L(lang, "Client baru bulan ini", "New clients this month"), value: String(regTotal), tone: "#facc15", caption: `${regToday} ${L(lang, "hari ini", "today")}` },
    { label: L(lang, "Device aktif berlangganan", "Actively subscribed devices"), value: String(stats.activeDevices), tone: "var(--ice-strong)", caption: `${stats.expiredDevices} ${L(lang, "kedaluwarsa/dicabut", "expired/revoked")}` },
  ];

  return (
    <div className="space-y-4">
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {kpis.map((k) => (
          <div key={k.label} className="pb-card p-5">
            <div className="flex items-center gap-1.5 text-[13px] font-semibold leading-none text-muted-foreground">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: k.tone }} />{k.label}
            </div>
            <div className="stat-num mt-3 truncate text-[30px] font-bold leading-none tracking-tight" style={{ color: k.tone }}>{k.value}</div>
            <div className="mt-2.5 text-[13px] text-muted-foreground">{k.caption}</div>
          </div>
        ))}
      </div>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">{L(lang, "Langganan habis dalam 7 hari", "Expiring within 7 days")}</CardTitle></CardHeader>
        <CardContent className="space-y-1.5">
          {stats.expiring.length === 0 && <p className="text-xs text-muted-foreground">{L(lang, "Tidak ada — semua aman minggu ini.", "None — all clear this week.")}</p>}
          {stats.expiring.map((e) => (
            <div key={e.deviceId} className="flex items-center justify-between gap-2 border-b border-border/60 pb-1.5 text-sm last:border-0">
              <span className="truncate">
                <span className="font-medium">{e.deviceName}</span>
                {e.ownerEmail && <span className="text-[11px] text-muted-foreground"> · {e.ownerName ?? e.ownerEmail}</span>}
              </span>
              <span className="flex items-center gap-2 text-xs">
                <span className="text-muted-foreground">H-{e.daysLeft} · {fmtDate(e.expiresAt)}</span>
                <span className="font-medium">{fmtRp(e.priceRp)}</span>
              </span>
            </div>
          ))}
        </CardContent>
      </Card>

      <div className="grid items-start gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">{L(lang, "Client & perangkat baru bulan ini", "New clients & devices this month")}</CardTitle></CardHeader>
          <CardContent>
            <Plot height={220} layout={{ barmode: "group" }} data={[
              {
                x: stats.registrationsThisMonth.map((r) => String(Number(r.day.slice(8)))),
                y: stats.registrationsThisMonth.map((r) => r.count),
                text: stats.registrationsThisMonth.map((r) => dayFmt(r.day)),
                textposition: "none",
                hovertemplate: "%{text}: %{y:.0f} client<extra></extra>",
                name: `${L(lang, "Client baru", "New clients")} · ${regTotal}`,
                type: "bar", marker: { color: "#facc15", opacity: 0.9 },
              },
              {
                x: stats.deviceRegistrationsThisMonth.map((r) => String(Number(r.day.slice(8)))),
                y: stats.deviceRegistrationsThisMonth.map((r) => r.count),
                text: stats.deviceRegistrationsThisMonth.map((r) => dayFmt(r.day)),
                textposition: "none",
                hovertemplate: "%{text}: %{y:.0f} perangkat<extra></extra>",
                name: `${L(lang, "Perangkat baru", "New devices")} · ${devTotal}`,
                type: "bar", marker: { color: "#38bdf8", opacity: 0.9 },
              },
            ]} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">{L(lang, "Pembayaran diterima 12 bulan terakhir", "Payments received, last 12 months")}</CardTitle></CardHeader>
          <CardContent>
            <Plot height={220} data={[{
              x: stats.revenue12.map((r) => monthShort(r.month)),
              y: stats.revenue12.map((r) => r.total),
              text: stats.revenue12.map((r) => monthFmt(r.month)),
              textposition: "none",
              hovertemplate: "%{text}: Rp %{y:.0f}<extra></extra>",
              name: L(lang, "Pendapatan diterima", "Payments received"),
              type: "bar", marker: { color: "#38bdf8", opacity: 0.9 },
            }]} />
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><Receipt className="h-4 w-4" />{L(lang, "Pembayaran terakhir", "Recent payments")}</CardTitle></CardHeader>
        <CardContent className="space-y-1.5">
          {stats.recentPayments.length === 0 && <p className="text-xs text-muted-foreground">{L(lang, "Belum ada pembayaran tercatat.", "No payments recorded yet.")}</p>}
          {stats.recentPayments.map((p) => (
            <div key={p.id} className="flex items-center justify-between gap-2 border-b border-border/60 pb-1.5 text-sm last:border-0">
              <span className="min-w-0 truncate">
                <span className="font-medium">{p.deviceName}</span>
                <span className="text-[11px] text-muted-foreground"> · {fmtDateTime(p.paidAt)}</span>
              </span>
              <span className="flex shrink-0 items-center gap-2 text-xs">
                <span className="text-muted-foreground">{p.plan} · {p.method}</span>
                <span className="font-medium">{fmtRp(p.amountRp)}</span>
              </span>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------
// A2 — Kupon & Promo
// ------------------------------------------------------------------
type Coupon = { id: string; code: string; kind: string; value: number; maxUses: number; usedCount: number; active: boolean; validUntil: string | null; note: string | null; createdAt: string };
type Redemption = { couponId: string; deviceId: string; deviceName: string; daysAdded: number; appliedBy: string; appliedAt: string };

export function CouponsTab({ lang }: { lang: Lang }) {
  const { devices, bumpRefresh } = useStore();
  const [rows, setRows] = useState<Coupon[] | null>(null);
  const [reds, setReds] = useState<Redemption[]>([]);
  const [kind, setKind] = useState<"extra_days" | "percent_discount">("extra_days");
  const [value, setValue] = useState("7");
  const [code, setCode] = useState("");
  const [note, setNote] = useState("");
  const [applyCode, setApplyCode] = useState("");
  const [applyDev, setApplyDev] = useState("none");

  const load = useCallback(() => {
    pbGet<{ coupons: Coupon[]; redemptions: Redemption[] }>("/api/admin/coupons")
      .then((d) => { setRows(d.coupons); setReds(d.redemptions); })
      .catch(() => setRows([]));
  }, []);
  useEffect(load, [load]);

  const create = async () => {
    try {
      const r = await pbPost<{ code: string }>("/api/admin/coupons", {
        action: "create", kind, value: Number(value), code: code.trim() || undefined, note: note.trim() || undefined,
      });
      toast.success(`${L(lang, "Kupon dibuat", "Coupon created")}: ${r.code}`);
      setCode(""); setNote(""); load();
    } catch (e) {
      const err = (e as { data?: { error?: string } }).data?.error;
      toast.error(err === "code_exists" ? L(lang, "Kode sudah dipakai", "Code already exists") : L(lang, "Gagal membuat kupon", "Failed"));
    }
  };

  const apply = async () => {
    if (applyDev === "none" || !applyCode.trim()) return;
    try {
      const r = await pbPost<{ message: string }>("/api/admin/coupons", { action: "apply", code: applyCode.trim().toUpperCase(), deviceId: applyDev });
      toast.success(r.message); load(); bumpRefresh();
    } catch (e) {
      const err = (e as { data?: { error?: string } }).data?.error;
      toast.error(err === "coupon_exhausted" ? L(lang, "Kuota kupon habis", "Coupon exhausted")
        : err === "coupon_expired" ? L(lang, "Kupon kedaluwarsa", "Coupon expired")
        : err === "coupon_inactive" ? L(lang, "Kupon nonaktif", "Coupon inactive")
        : err === "no_subscription" ? L(lang, "Device tidak punya langganan", "Device has no subscription")
        : L(lang, "Kode tidak ditemukan", "Unknown code"));
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><TicketPercent className="h-4 w-4" /> {L(lang, "Buat kupon", "Create coupon")}</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-48">
              <Select value={kind} onValueChange={(v) => { setKind(v as typeof kind); setValue(v === "extra_days" ? "7" : "50"); }}>
                <SelectTrigger className="h-9 rounded-xl text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="extra_days">{L(lang, "Tambah hari gratis", "Extra free days")}</SelectItem>
                  <SelectItem value="percent_discount">{L(lang, "Potongan persen (catatan)", "Percent discount (recorded)")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Input className="rounded-xl h-9 w-20" value={value} onChange={(e) => setValue(e.target.value)} inputMode="numeric" aria-label="value" />
            <Input className="rounded-xl h-9 w-36" placeholder={L(lang, "Kode (opsional)", "Code (optional)")} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
            <Input className="rounded-xl h-9 w-44" placeholder={L(lang, "Catatan", "Note")} value={note} onChange={(e) => setNote(e.target.value)} />
            <Button size="sm" className="h-9 rounded-xl" onClick={create}><Plus className="h-3.5 w-3.5" /> {L(lang, "Buat", "Create")}</Button>
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
            <span className="text-xs text-muted-foreground">{L(lang, "Terapkan ke device:", "Apply to device:")}</span>
            <div className="w-52">
              <Select value={applyDev} onValueChange={setApplyDev}>
                <SelectTrigger className="h-9 rounded-xl text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">{L(lang, "Pilih device…", "Pick a device…")}</SelectItem>
                  {devices.map((d) => <SelectItem key={d.id} value={d.id}>{d.name}{d.owner ? ` — ${d.owner.name}` : ""}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <Input className="rounded-xl h-9 w-32" placeholder="KODE" value={applyCode} onChange={(e) => setApplyCode(e.target.value.toUpperCase())} />
            <Button size="sm" variant="outline" className="h-9 rounded-xl" onClick={apply} disabled={applyDev === "none"}>{L(lang, "Terapkan", "Apply")}</Button>
          </div>
        </CardContent>
      </Card>

      {!rows ? <div className="space-y-1.5">{[...Array(4)].map((_, i) => <Skeleton key={i} className="h-10 rounded-xl" />)}</div> : (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">{L(lang, "Daftar kupon", "Coupons")}</CardTitle></CardHeader>
          <CardContent className="space-y-1.5">
            {rows.length === 0 && <p className="text-xs text-muted-foreground">{L(lang, "Belum ada kupon.", "No coupons yet.")}</p>}
            {rows.map((c) => (
              <div key={c.id} className="flex items-center justify-between gap-2 border-b border-border/60 pb-1.5 text-sm last:border-0">
                <span className="flex items-center gap-2">
                  <code className="rounded-lg bg-muted px-2 py-0.5 font-mono text-xs font-bold">{c.code}</code>
                  <span className="text-xs text-muted-foreground">
                    {c.kind === "extra_days" ? `+${c.value} ${L(lang, "hari", "days")}` : `${c.value}%`}
                    {c.maxUses > 0 ? ` · ${c.usedCount}/${c.maxUses}` : ` · ${c.usedCount}`}
                    {c.note ? ` · ${c.note}` : ""}
                  </span>
                </span>
                <span className="flex items-center gap-2">
                  {!c.active && <Badge variant="outline">{L(lang, "nonaktif", "inactive")}</Badge>}
                  {c.active && (
                    <Button size="sm" variant="ghost" className="h-7 rounded-full px-2 text-foreground"
                      onClick={async () => { await pbPost("/api/admin/coupons", { action: "disable", id: c.id }); load(); }}>
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  )}
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {reds.length > 0 && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">{L(lang, "Riwayat pemakaian", "Redemption history")}</CardTitle></CardHeader>
          <CardContent className="space-y-1.5">
            {reds.map((r, i) => (
              <div key={i} className="flex items-center justify-between gap-2 border-b border-border/60 pb-1.5 text-xs last:border-0">
                <span>{r.deviceName} — {r.daysAdded > 0 ? `+${r.daysAdded} ${L(lang, "hari", "days")}` : L(lang, "potongan dicatat", "discount recorded")}</span>
                <span className="text-muted-foreground">{r.appliedBy} · {fmtDateTime(r.appliedAt)}</span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// ------------------------------------------------------------------
// A3 — Broadcast Telegram
// ------------------------------------------------------------------
type BroadcastRow = { id: string; title: string; target: string; status: string; sent: string; createdAt: string };
type BroadcastDetail = {
  title: string; body: string; target: string; createdAt: string; status: string;
  summary: { total: number; sent: number; failed: number; skipped: number };
  recipients: { status: string; name: string; email: string; detail: string | null; sentAt: string | null }[];
};

export function BroadcastTab({ lang }: { lang: Lang }) {
  const [rows, setRows] = useState<BroadcastRow[]>([]);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [target, setTarget] = useState<"all" | "active" | "expired">("all");
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState<BroadcastDetail | null>(null);

  const load = useCallback(() => {
    pbGet<{ broadcasts: BroadcastRow[] }>("/api/admin/broadcast").then((d) => setRows(d.broadcasts)).catch(() => {});
  }, []);
  useEffect(load, [load]);

  const send = async () => {
    setBusy(true);
    try {
      const r = await pbPost<{ recipients: number; result: { sent: number; failed: number; skipped: number } }>("/api/admin/broadcast", { title, body, target, sendNow: true });
      toast.success(`${L(lang, "Terbasis ke", "Delivered to")} ${r.recipients} ${L(lang, "penerima", "recipients")} — ${r.result.sent} terkirim, ${r.result.skipped} tanpa Telegram, ${r.result.failed} gagal`);
      setTitle(""); setBody(""); load();
    } catch { toast.error(L(lang, "Gagal mengirim", "Send failed")); }
    setBusy(false);
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><Megaphone className="h-4 w-4" /> {L(lang, "Pengumuman baru", "New announcement")}</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <Input className="rounded-xl h-9" placeholder={L(lang, "Judul (mis. Maintenance malam ini)", "Title (e.g. Maintenance tonight)")} value={title} onChange={(e) => setTitle(e.target.value)} />
          <textarea className="min-h-24 w-full rounded-xl border border-border bg-transparent px-3 py-2 text-sm"
            placeholder={L(lang, "Isi pesan…", "Message body…")} value={body} onChange={(e) => setBody(e.target.value)} />
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-56">
              <Select value={target} onValueChange={(v) => setTarget(v as typeof target)}>
                <SelectTrigger className="h-9 rounded-xl text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{L(lang, "Semua user", "All users")}</SelectItem>
                  <SelectItem value="active">{L(lang, "Hanya langganan aktif", "Active subscriptions only")}</SelectItem>
                  <SelectItem value="expired">{L(lang, "Hanya langganan habis (win-back)", "Expired only (win-back)")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Button size="sm" className="h-9 rounded-xl" disabled={busy || !title.trim() || !body.trim()} onClick={send}>
              <Send className="h-3.5 w-3.5" /> {busy ? "…" : L(lang, "Kirim sekarang", "Send now")}
            </Button>
            <span className="text-[11px] text-muted-foreground">{L(lang, "User tanpa Telegram terhubung ditandai dilewati.", "Users without Telegram linked are marked skipped.")}</span>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">{L(lang, "Riwayat", "History")}</CardTitle></CardHeader>
        <CardContent className="space-y-1.5">
          {rows.length === 0 && <p className="text-xs text-muted-foreground">{L(lang, "Belum ada broadcast.", "No broadcasts yet.")}</p>}
          {rows.map((b) => (
            <button key={b.id} className="flex w-full items-center justify-between gap-2 border-b border-border/60 pb-1.5 text-sm last:border-0 hover:underline"
              onClick={async () => { try { setDetail(await pbGet<BroadcastDetail>(`/api/admin/broadcast?id=${b.id}`)); } catch {} }}>
              <span className="truncate">{b.title}</span>
              <span className="flex items-center gap-2 text-[11px] text-muted-foreground">
                <Badge variant="outline" className="text-[10px]">{b.target}</Badge>
                {b.sent} {L(lang, "terkirim", "sent")} · {fmtDateTime(b.createdAt)}
              </span>
            </button>
          ))}
        </CardContent>
      </Card>

      {detail && (
        <Card>
          <CardHeader className="pb-2 flex-row items-center justify-between space-y-0">
            <CardTitle className="text-sm">{detail.title} — {detail.summary.sent}/{detail.summary.total} {L(lang, "terkirim", "sent")} · {detail.summary.skipped} {L(lang, "dilewati", "skipped")} · {detail.summary.failed} gagal</CardTitle>
            <Button size="sm" variant="ghost" className="h-7 rounded-full" onClick={() => setDetail(null)}>×</Button>
          </CardHeader>
          <CardContent className="space-y-1.5">
            {detail.recipients.map((r, i) => (
              <div key={i} className="flex items-center justify-between gap-2 text-xs border-b border-border/60 pb-1 last:border-0">
                <span>{r.email}</span>
                <span className="flex items-center gap-2">
                  <Badge variant="outline" className="text-[10px]">{r.status}</Badge>
                  {r.detail && <span className="text-muted-foreground">{r.detail}</span>}
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// ------------------------------------------------------------------
// A4 — Bantuan User (reset password sekali-lihat + impersonasi read-only)
// ------------------------------------------------------------------
type UserRow = { id: string; name: string; email: string; role: string; isActive: boolean; devices: number; createdAt: string };

export function AssistTab({ lang }: { lang: Lang }) {
  const { setSession, bumpRefresh } = useStore();
  const [users, setUsers] = useState<UserRow[]>([]);
  const [search, setSearch] = useState("");
  const [tempPw, setTempPw] = useState<{ email: string; pw: string } | null>(null);

  const load = useCallback(() => {
    pbGet<{ users: UserRow[] }>(`/api/admin/users?search=${encodeURIComponent(search)}`)
      .then((d) => setUsers(d.users)).catch(() => {});
  }, [search]);
  useEffect(load, [load]);

  const resetPw = async (u: UserRow) => {
    try {
      const r = await pbPost<{ tempPassword: string }>("/api/admin/users", { action: "reset-password", userId: u.id });
      setTempPw({ email: u.email, pw: r.tempPassword });
    } catch { toast.error(L(lang, "Gagal reset", "Reset failed")); }
  };

  const impersonate = async (u: UserRow) => {
    try {
      await pbPost("/api/admin/impersonate", { userId: u.id });
      const me = await pbGet<{ user: { id: string; name: string; email: string; role: "client" | "admin"; impersonated?: boolean; rateRpPerKwh: number; locale: "id" | "en"; botToken: string | null; chatId: string | null; telegramEnabled: boolean; telegramEvents: string } }>("/api/auth/me");
      setSession({ ...me.user, impersonated: true });
      bumpRefresh();
      toast.success(`${L(lang, "Mode bantuan untuk", "Assist mode for")} ${u.email}`);
    } catch { toast.error(L(lang, "Gagal masuk mode bantuan", "Failed to start assist mode")); }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><LifeBuoy className="h-4 w-4" /> {L(lang, "Bantu user lebih cepat", "Help users faster")}</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input className="rounded-xl h-9 pl-8 w-72" placeholder={L(lang, "Cari nama / email…", "Search name / email…")} value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          {tempPw && (
            <div className="space-y-1 rounded-xl border border-foreground/40 bg-foreground/10 p-3">
              <div className="text-[11px] font-semibold text-foreground dark:text-foreground">
                {L(lang, `Password sementara untuk ${tempPw.email} — TAMPIL SEKALI:`, `Temporary password for ${tempPw.email} — SHOWN ONCE:`)}
              </div>
              <div className="flex items-center gap-2">
                <code className="rounded-lg bg-background px-2 py-1 font-mono text-sm font-bold">{tempPw.pw}</code>
                <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => { navigator.clipboard.writeText(tempPw.pw).catch(() => {}); toast.success("Disalin"); }}>
                  <Copy className="h-3 w-3" />
                </Button>
                <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => setTempPw(null)}><Check className="h-3 w-3" /></Button>
              </div>
            </div>
          )}
          <div className="space-y-1.5">
            {users.map((u) => (
              <div key={u.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-1.5 text-sm last:border-0">
                <span className="flex items-center gap-2">
                  <span className="font-medium">{u.name}</span>
                  <span className="text-xs text-muted-foreground">{u.email}</span>
                  <Badge variant="outline" className="text-[10px]">{u.role}</Badge>
                  {!u.isActive && <Badge variant="outline" className="text-[10px] text-foreground">{L(lang, "nonaktif", "inactive")}</Badge>}
                  <span className="text-[11px] text-muted-foreground">{u.devices} device</span>
                </span>
                <span className="flex items-center gap-2">
                  <Button size="sm" variant="outline" className="h-8 rounded-xl text-xs" onClick={() => resetPw(u)}>
                    <RefreshCw className="h-3 w-3" /> {L(lang, "Reset password", "Reset password")}
                  </Button>
                  {u.role === "client" && u.isActive && (
                    <Button size="sm" variant="outline" className="h-8 rounded-xl text-xs" onClick={() => impersonate(u)}>
                      <Eye className="h-3 w-3" /> {L(lang, "Lihat akun", "View account")}
                    </Button>
                  )}
                </span>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------
// A5 — Paket & Harga + Pembayaran Manual (Fase 0)
// Semua harga disimpan di tabel plans; tidak ada harga hardcoded di UI.
// ------------------------------------------------------------------
// ------------------------------------------------------------------
// A5 — Profil inverter & peta register (decoder Modbus) dikelola dari panel admin
// ------------------------------------------------------------------
type ProfileFull = { key: string; vendor: string; model: string; protocol: string; baudrate: number; description: string | null; decoderJson: string; writableJson: string; metricsJson: string; deviceCount: number };
type DecRow = { i: string; k: string; t: string; s: string; o: string };
type HoldRow = { i: string; k: string };
const DEC_TYPES = ["u16", "s16", "u32", "s32", "u32r", "s32r"];
const emptyDecRow = (): DecRow => ({ i: "", k: "", t: "u16", s: "1", o: "" });

function prettyJson(raw: string, fallback: string): string {
  try { return JSON.stringify(JSON.parse(raw), null, 2); } catch { return fallback; }
}
function jsonValid(txt: string): boolean {
  try { JSON.parse(txt); return true; } catch { return false; }
}
function mapErr(lang: Lang, e: unknown): string {
  const err = (e as { data?: { error?: string; detail?: string } })?.data;
  const raw = String(err?.detail ?? err?.error ?? "");
  if (raw.startsWith("profile_in_use:")) return L(lang, `Profil masih dipakai ${raw.slice("profile_in_use:".length)} perangkat — pindahkan dulu perangkatnya.`, `Profile is still used by ${raw.slice("profile_in_use:".length)} devices — move them first.`);
  if (raw === "profile_exists") return L(lang, "Key profil sudah dipakai profil lain.", "Profile key already in use.");
  if (raw === "invalid_key_format") return L(lang, "Key hanya boleh huruf kecil, angka, - dan _ (3–60 karakter).", "Key may only contain lowercase letters, digits, - and _ (3–60 chars).");
  if (raw === "vendor_model_required") return L(lang, "Vendor dan model wajib diisi.", "Vendor and model are required.");
  if (raw.startsWith("decoder_json_invalid")) return L(lang, "Peta register (decoder) tidak valid: ", "Invalid register map (decoder): ") + raw.slice("decoder_json_invalid: ".length);
  if (raw.startsWith("writable_json_invalid")) return L(lang, "Konfigurasi writable tidak valid: ", "Invalid writable config: ") + raw.slice("writable_json_invalid: ".length);
  if (raw.startsWith("metrics_json_invalid")) return L(lang, "Metrics JSON tidak valid: ", "Invalid metrics JSON: ") + raw.slice("metrics_json_invalid: ".length);
  return L(lang, "Gagal menyimpan profil", "Failed to save profile");
}

export function ProfilesTab({ lang }: { lang: Lang }) {
  const [profiles, setProfiles] = useState<ProfileFull[] | null>(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [fKey, setFKey] = useState("");
  const [fVendor, setFVendor] = useState("");
  const [fModel, setFModel] = useState("");
  const [fProtocol, setFProtocol] = useState("modbus-rtu");
  const [fBaud, setFBaud] = useState("9600");
  const [fDesc, setFDesc] = useState("");
  const [inputRows, setInputRows] = useState<DecRow[]>([]);
  const [holdingRows, setHoldingRows] = useState<HoldRow[]>([]);
  const [writableText, setWritableText] = useState("[]");
  const [metricsText, setMetricsText] = useState("[]");

  const load = useCallback(async () => {
    const r = await pbGet<{ profiles: ProfileFull[] }>("/api/admin/profiles").catch(() => null);
    setProfiles(r?.profiles ?? []);
  }, []);
  useEffect(() => { load(); }, [load]);

  const isNew = editingKey === "__new__";
  const resetForm = () => {
    setFKey(""); setFVendor(""); setFModel(""); setFProtocol("modbus-rtu"); setFBaud("9600"); setFDesc("");
    setInputRows([emptyDecRow()]); setHoldingRows([]); setWritableText("[]"); setMetricsText("[]");
  };
  const openCreate = () => { resetForm(); setEditingKey("__new__"); };
  const openEdit = (p: ProfileFull) => {
    setFKey(p.key); setFVendor(p.vendor); setFModel(p.model); setFProtocol(p.protocol);
    setFBaud(String(p.baudrate)); setFDesc(p.description ?? "");
    try {
      const dec = JSON.parse(p.decoderJson) as { input?: Array<Record<string, unknown>>; holding?: Array<Record<string, unknown>> };
      setInputRows((dec.input ?? []).map((e) => ({ i: String(e.i ?? ""), k: String(e.k ?? ""), t: String(e.t ?? "u16"), s: e.s === undefined ? "" : String(e.s), o: e.o === undefined ? "" : String(e.o) })));
      setHoldingRows((dec.holding ?? []).map((e) => ({ i: String(e.i ?? ""), k: String(e.k ?? "") })));
    } catch { setInputRows([emptyDecRow()]); setHoldingRows([]); }
    setWritableText(prettyJson(p.writableJson, "[]"));
    setMetricsText(prettyJson(p.metricsJson, "[]"));
    setEditingKey(p.key);
  };
  const closeForm = () => { setEditingKey(null); setConfirmDeleteKey(null); };

  const setInRow = (idx: number, field: keyof DecRow, v: string) => setInputRows((rs) => rs.map((r, i) => (i === idx ? { ...r, [field]: v } : r)));
  const setHoldRow = (idx: number, field: keyof HoldRow, v: string) => setHoldingRows((rs) => rs.map((r, i) => (i === idx ? { ...r, [field]: v } : r)));

  const buildDecoder = () => ({
    input: inputRows.filter((r) => r.k.trim()).map((r) => {
      const e: Record<string, unknown> = { i: Number(r.i) || 0, k: r.k.trim() };
      if (r.t) e.t = r.t;
      const s = parseFloat(r.s); if (Number.isFinite(s)) e.s = s;
      const o = parseFloat(r.o); if (Number.isFinite(o)) e.o = o;
      return e;
    }),
    holding: holdingRows.filter((r) => r.k.trim()).map((r) => ({ i: Number(r.i) || 0, k: r.k.trim() })),
  });

  const writableOk = jsonValid(writableText);
  const metricsOk = jsonValid(metricsText);

  const save = async () => {
    if (!editingKey) return false;
    if (isNew && !/^[a-z0-9][a-z0-9-_]{2,59}$/.test(fKey.trim().toLowerCase())) { toast.error(mapErr(lang, { data: { error: "invalid_key_format" } })); return false; }
    if (!fVendor.trim() || !fModel.trim()) { toast.error(L(lang, "Vendor dan model wajib diisi.", "Vendor and model are required.")); return false; }
    if (!writableOk || !metricsOk) { toast.error(L(lang, "JSON writable/metrics belum valid.", "Writable/metrics JSON is not valid yet.")); return false; }
    setBusy(true);
    try {
      await pbPost("/api/admin", {
        action: isNew ? "profile-create" : "profile-update",
        key: fKey.trim().toLowerCase(), vendor: fVendor.trim(), model: fModel.trim(),
        protocol: fProtocol, baudrate: Number(fBaud) || 9600, description: fDesc.trim(),
        decoderJson: JSON.stringify(buildDecoder()), writableJson: writableText, metricsJson: metricsText,
      });
      toast.success(L(lang, "Profil tersimpan", "Profile saved"));
      closeForm();
      await load();
      return true;
    } catch (e) { toast.error(mapErr(lang, e)); return false; }
    finally { setBusy(false); }
  };

  const remove = async (p: ProfileFull) => {
    setBusy(true);
    try {
      await pbPost("/api/admin", { action: "profile-delete", key: p.key });
      toast.success(L(lang, "Profil dihapus", "Profile deleted"));
      await load();
    } catch (e) { toast.error(mapErr(lang, e)); }
    setBusy(false);
    setConfirmDeleteKey(null);
  };

  const counts = (p: ProfileFull) => {
    let inp = 0, hold = 0, wr = 0;
    try { const d = JSON.parse(p.decoderJson); inp = Array.isArray(d.input) ? d.input.length : 0; hold = Array.isArray(d.holding) ? d.holding.length : 0; } catch { /* ignore */ }
    try { const w = JSON.parse(p.writableJson); wr = Array.isArray(w) ? w.length : 0; } catch { /* ignore */ }
    return { inp, hold, wr };
  };

  if (profiles === null) return (
    <div className="space-y-3">
      <Skeleton className="h-9 w-64 rounded-xl" />
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {[...Array(3)].map((_, i) => <Skeleton key={i} className="h-36 rounded-xl" />)}
      </div>
    </div>
  );

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          {profiles.length} {L(lang, "profil inverter", "inverter profiles")} · {L(lang, "perubahan peta register langsung berlaku pada ingest berikutnya, tanpa deploy.", "Register map changes apply on the next ingest, no redeploy.")}
        </p>
        <Button size="sm" className="shrink-0 rounded-full text-xs" onClick={openCreate}><Plus className="h-3.5 w-3.5 mr-1" />{L(lang, "Profil baru", "New profile")}</Button>
      </div>

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {profiles.map((p) => {
          const c = counts(p);
          return (
            <div key={p.key} className="pb-card p-4">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold">{p.vendor} {p.model}</div>
                  <div className="font-mono text-[11px] text-muted-foreground">{p.key}</div>
                </div>
                <Badge variant="outline" className="shrink-0 rounded-full text-[10px]">{p.protocol} · {p.baudrate}</Badge>
              </div>
              {p.description && <p className="mt-1.5 line-clamp-1 text-xs text-muted-foreground">{p.description}</p>}
              <div className="mt-2 flex flex-wrap gap-1.5 text-[10px] font-medium text-muted-foreground">
                <span className="rounded-full bg-muted/60 px-2 py-0.5">{c.inp} input</span>
                <span className="rounded-full bg-muted/60 px-2 py-0.5">{c.hold} holding</span>
                <span className="rounded-full bg-muted/60 px-2 py-0.5">{c.wr} writable</span>
                <span className="rounded-full bg-muted/60 px-2 py-0.5">{p.deviceCount} {L(lang, "perangkat", "devices")}</span>
              </div>
              <div className="mt-3 flex items-center gap-2">
                <Button size="sm" variant="outline" className="rounded-full text-xs" onClick={() => openEdit(p)}><Pencil className="h-3 w-3 mr-1" />{L(lang, "Ubah", "Edit")}</Button>
                {confirmDeleteKey === p.key ? (
                  <>
                    <Button size="sm" variant="destructive" className="rounded-full text-xs" disabled={busy} onClick={() => void remove(p)}>{L(lang, "Yakin hapus?", "Confirm delete?")}</Button>
                    <Button size="sm" variant="ghost" className="rounded-full text-xs" onClick={() => setConfirmDeleteKey(null)}>{L(lang, "Batal", "Cancel")}</Button>
                  </>
                ) : (
                  <Button size="sm" variant="ghost" className="rounded-full text-xs text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={() => setConfirmDeleteKey(p.key)}><Trash2 className="h-3 w-3 mr-1" />{L(lang, "Hapus", "Delete")}</Button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {editingKey && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm">
              {isNew ? L(lang, "Profil baru", "New profile") : `${L(lang, "Ubah profil", "Edit profile")} · ${editingKey}`}
              <button type="button" aria-label={L(lang, "Tutup", "Close")} onClick={closeForm} className="ml-auto grid h-7 w-7 place-items-center rounded-full text-muted-foreground transition hover:bg-muted hover:text-foreground"><X className="h-4 w-4" /></button>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <label className="text-xs space-y-1.5 block">
                <span className="text-muted-foreground">Key (unik)</span>
                <Input className="h-9 rounded-xl font-mono text-xs" disabled={!isNew} value={fKey} onChange={(e) => setFKey(e.target.value)} placeholder="growatt-spf-6000-plus" />
              </label>
              <label className="text-xs space-y-1.5 block">
                <span className="text-muted-foreground">Vendor</span>
                <Input className="h-9 rounded-xl" value={fVendor} onChange={(e) => setFVendor(e.target.value)} placeholder="Growatt" />
              </label>
              <label className="text-xs space-y-1.5 block">
                <span className="text-muted-foreground">Model</span>
                <Input className="h-9 rounded-xl" value={fModel} onChange={(e) => setFModel(e.target.value)} placeholder="SPF 6000 Plus" />
              </label>
              <label className="text-xs space-y-1.5 block">
                <span className="text-muted-foreground">Protocol</span>
                <Select value={fProtocol} onValueChange={setFProtocol}>
                  <SelectTrigger className="h-9 rounded-xl"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="modbus-rtu">Modbus RTU</SelectItem>
                    <SelectItem value="modbus-tcp">Modbus TCP</SelectItem>
                  </SelectContent>
                </Select>
              </label>
              <label className="text-xs space-y-1.5 block">
                <span className="text-muted-foreground">Baudrate</span>
                <Input className="h-9 rounded-xl" type="number" value={fBaud} onChange={(e) => setFBaud(e.target.value)} />
              </label>
              <label className="text-xs space-y-1.5 block sm:col-span-2 xl:col-span-3">
                <span className="text-muted-foreground">{L(lang, "Deskripsi", "Description")}</span>
                <Input className="h-9 rounded-xl" value={fDesc} onChange={(e) => setFDesc(e.target.value)} />
              </label>
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-xs font-semibold">{L(lang, "Peta register input (dibaca gateway)", "Input register map (read by gateway)")}</span>
                <Button size="sm" variant="outline" className="h-7 rounded-full text-[11px]" onClick={() => setInputRows((rs) => [...rs, emptyDecRow()])}><Plus className="h-3 w-3 mr-1" />Register</Button>
              </div>
              <p className="mb-2 text-[11px] text-muted-foreground">{L(lang, "Idx = nomor register Modbus. Tipe u32/s32 = dua register (word tinggi dulu), u32r/s32r = word rendah dulu. Skala mengalikan nilai mentah, offset ditambah setelah skala (mis. suhu: skala 0.1, offset -100). Baris tanpa nama field diabaikan.", "Idx = Modbus register number. Types u32/s32 = two registers (high word first), u32r/s32r = low word first. Scale multiplies the raw value, offset is added after scaling (e.g. temperature: scale 0.1, offset -100). Rows without a field name are ignored.")}</p>
              <div className="space-y-1.5">
                {inputRows.map((r, idx) => (
                  <div key={idx} className="grid grid-cols-[72px_1fr_92px_72px_72px_28px] items-center gap-1.5">
                    <Input className="h-8 rounded-lg font-mono text-xs" type="number" aria-label="Idx" value={r.i} onChange={(e) => setInRow(idx, "i", e.target.value)} placeholder="0" />
                    <Input className="h-8 rounded-lg font-mono text-xs" aria-label="Field" value={r.k} onChange={(e) => setInRow(idx, "k", e.target.value)} placeholder="pv1_w" />
                    <Select value={r.t} onValueChange={(v) => setInRow(idx, "t", v)}>
                      <SelectTrigger className="h-8 rounded-lg text-xs"><SelectValue /></SelectTrigger>
                      <SelectContent>{DEC_TYPES.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
                    </Select>
                    <Input className="h-8 rounded-lg font-mono text-xs" type="number" step="any" aria-label="Skala" value={r.s} onChange={(e) => setInRow(idx, "s", e.target.value)} placeholder="1" />
                    <Input className="h-8 rounded-lg font-mono text-xs" type="number" step="any" aria-label="Offset" value={r.o} onChange={(e) => setInRow(idx, "o", e.target.value)} placeholder="0" />
                    <button type="button" aria-label={L(lang, "Hapus baris", "Remove row")} onClick={() => setInputRows((rs) => rs.filter((_, i) => i !== idx))} className="grid h-7 w-7 place-items-center rounded-full text-muted-foreground transition hover:bg-destructive/10 hover:text-destructive"><Trash2 className="h-3.5 w-3.5" /></button>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-xs font-semibold">{L(lang, "Peta holding register (dibaca balik dari gateway)", "Holding register map (read back from gateway)")}</span>
                <Button size="sm" variant="outline" className="h-7 rounded-full text-[11px]" onClick={() => setHoldingRows((rs) => [...rs, { i: "", k: "" }])}><Plus className="h-3 w-3 mr-1" />Register</Button>
              </div>
              <div className="space-y-1.5">
                {holdingRows.map((r, idx) => (
                  <div key={idx} className="grid grid-cols-[72px_1fr_28px] items-center gap-1.5">
                    <Input className="h-8 rounded-lg font-mono text-xs" type="number" aria-label="Idx" value={r.i} onChange={(e) => setHoldRow(idx, "i", e.target.value)} placeholder="0" />
                    <Input className="h-8 rounded-lg font-mono text-xs" aria-label="Field" value={r.k} onChange={(e) => setHoldRow(idx, "k", e.target.value)} placeholder="max_charge_a" />
                    <button type="button" aria-label={L(lang, "Hapus baris", "Remove row")} onClick={() => setHoldingRows((rs) => rs.filter((_, i) => i !== idx))} className="grid h-7 w-7 place-items-center rounded-full text-muted-foreground transition hover:bg-destructive/10 hover:text-destructive"><Trash2 className="h-3.5 w-3.5" /></button>
                  </div>
                ))}
                {holdingRows.length === 0 && <p className="text-[11px] text-muted-foreground">{L(lang, "Belum ada holding register.", "No holding registers yet.")}</p>}
              </div>
            </div>

            <div className="grid items-start gap-4 xl:grid-cols-2">
              <label className="text-xs space-y-1.5 block">
                <span className="flex items-center gap-2 text-muted-foreground">
                  Writable JSON
                  {writableOk ? <span className="inline-flex items-center gap-1 text-emerald-500"><Check className="h-3 w-3" />{L(lang, "valid", "valid")}</span> : <span className="text-destructive">{L(lang, "JSON belum valid", "Invalid JSON")}</span>}
                  <button type="button" className="ml-auto text-[11px] font-medium text-primary hover:underline" onClick={() => setWritableText((t) => prettyJson(t, t))}>Format</button>
                </span>
                <textarea className="h-44 w-full rounded-xl border border-border bg-background px-3 py-2 font-mono text-[11px] leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]" value={writableText} onChange={(e) => setWritableText(e.target.value)} spellCheck={false} />
              </label>
              <label className="text-xs space-y-1.5 block">
                <span className="flex items-center gap-2 text-muted-foreground">
                  Metrics JSON
                  {metricsOk ? <span className="inline-flex items-center gap-1 text-emerald-500"><Check className="h-3 w-3" />{L(lang, "valid", "valid")}</span> : <span className="text-destructive">{L(lang, "JSON belum valid", "Invalid JSON")}</span>}
                  <button type="button" className="ml-auto text-[11px] font-medium text-primary hover:underline" onClick={() => setMetricsText((t) => prettyJson(t, t))}>Format</button>
                </span>
                <textarea className="h-44 w-full rounded-xl border border-border bg-background px-3 py-2 font-mono text-[11px] leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]" value={metricsText} onChange={(e) => setMetricsText(e.target.value)} spellCheck={false} />
              </label>
            </div>

            <div className="flex items-center gap-2">
              <ActionButton size="sm" icon={<Save className="h-3.5 w-3.5" />} disabled={busy || !writableOk || !metricsOk} labels={{ pending: L(lang, "Menyimpan", "Saving"), success: L(lang, "Tersimpan", "Saved"), error: L(lang, "Coba lagi", "Try again") }} action={async () => { if (await save() === false) throw new Error("save failed"); }}>{L(lang, "Simpan profil", "Save profile")}</ActionButton>
              <Button size="sm" variant="outline" className="rounded-full text-xs" onClick={closeForm}>{L(lang, "Batal", "Cancel")}</Button>
              <span className="text-[11px] text-muted-foreground">{L(lang, "Perubahan decoder langsung dipakai ingest berikutnya untuk semua perangkat profil ini.", "Decoder changes apply on the next ingest for all devices using this profile.")}</span>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

export function PlansTab({ lang }: { lang: Lang }) {
  const { devices } = useStore();
  const [plans, setPlans] = useState<PlanRow[]>([]);
  const [draft, setDraft] = useState<Record<string, PlanRow>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [payments, setPayments] = useState<PaymentRow[]>([]);
  const [totalMonth, setTotalMonth] = useState(0);
  const [wa, setWa] = useState("");
  const [savingWa, setSavingWa] = useState(false);
  const [payBusy, setPayBusy] = useState(false);
  const [form, setForm] = useState({
    deviceId: "", plan: "m1", amount: "", method: "transfer", note: "",
    paidAt: new Date().toISOString().slice(0, 10),
  });

  const load = useCallback(async () => {
    const r = await pbGet<{ plans: PlanRow[]; adminWhatsapp: string }>("/api/plans").catch(() => null);
    if (r) {
      setPlans(r.plans ?? []);
      setDraft(Object.fromEntries((r.plans ?? []).map((p) => [p.key, { ...p }])));
      setWa(r.adminWhatsapp ?? "");
    }
    const pay = await pbGet<{ payments: PaymentRow[]; totalThisMonth: number }>("/api/admin/payments").catch(() => null);
    if (pay) {
      setPayments(pay.payments ?? []);
      setTotalMonth(pay.totalThisMonth ?? 0);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!form.deviceId && devices[0]) setForm((f) => ({ ...f, deviceId: devices[0].id }));
  }, [devices, form.deviceId]);

  const setField = <K extends keyof PlanRow>(key: string, field: K, value: PlanRow[K]) => {
    setDraft((d) => ({ ...d, [key]: { ...d[key], [field]: value } }));
  };

  const savePlan = async (key: string) => {
    const d = draft[key];
    if (!d) return false;
    setSavingKey(key);
    try {
      await pbPost("/api/admin/plans", {
        key, labelId: d.labelId, labelEn: d.labelEn, days: Number(d.days),
        priceRp: Number(d.priceRp), active: d.active,
      });
      toast.success(L(lang, "Harga paket disimpan", "Plan price saved"));
      await load();
      return true;
    } catch {
      toast.error(L(lang, "Gagal menyimpan paket", "Failed to save plan"));
      return false;
    } finally { setSavingKey(null); }
  };

  const saveWa = async () => {
    setSavingWa(true);
    try {
      await pbPost("/api/admin", { action: "update-settings", adminWhatsapp: wa });
      toast.success(L(lang, "Nomor WhatsApp admin disimpan", "Admin WhatsApp number saved"));
      return true;
    } catch {
      toast.error(L(lang, "Gagal menyimpan nomor", "Failed to save number"));
      return false;
    } finally { setSavingWa(false); }
  };

  const submitPayment = async () => {
    if (!form.deviceId) { toast.error(L(lang, "Pilih perangkat", "Pick a device")); return; }
    const amount = Number(form.amount);
    if (!(amount > 0)) { toast.error(L(lang, "Nominal harus lebih dari 0", "Amount must be above 0")); return; }
    setPayBusy(true);
    try {
      await pbPost("/api/admin", {
        action: "record-payment", deviceId: form.deviceId, plan: form.plan,
        amountRp: amount, method: form.method, note: form.note, paidAt: form.paidAt,
      });
      toast.success(L(lang, "Pembayaran dicatat", "Payment recorded"));
      setForm((f) => ({ ...f, amount: "", note: "" }));
      await load();
    } catch {
      toast.error(L(lang, "Gagal mencatat pembayaran", "Failed to record payment"));
    }
    setPayBusy(false);
  };

  const applyPlanPrice = (key: string) => {
    const p = plans.find((x) => x.key === key);
    if (!p) return;
    setForm((f) => ({ ...f, plan: p.key, amount: String(Math.round(p.priceRp)) }));
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-sm">
            <Wallet className="h-4 w-4" />{L(lang, "Paket & Harga", "Plans & Pricing")}
          </CardTitle>
          <p className="text-[11px] text-muted-foreground">
            {L(lang, "Perubahan langsung berlaku di halaman Langganan dan wizard onboarding. Tidak perlu deploy ulang.",
              "Changes apply directly to the Subscription page and onboarding wizard. No redeploy needed.")}
          </p>
        </CardHeader>
        <CardContent className="space-y-2">
          {plans.length === 0 && <div className="space-y-2">{[...Array(3)].map((_, i) => <Skeleton key={i} className="h-[76px] rounded-xl" />)}</div>}
          {plans.map((p) => {
            const d = draft[p.key] ?? p;
            return (
              <div key={p.key} className="grid grid-cols-2 items-end gap-2 rounded-xl border border-border/60 p-3 md:grid-cols-12">
                <label className="col-span-2 text-[10px] space-y-1 md:col-span-2">
                  <span className="text-muted-foreground">{L(lang, "Nama (ID)", "Name (ID)")}</span>
                  <Input className="h-8 rounded-lg text-xs" value={d.labelId}
                    onChange={(e) => setField(p.key, "labelId", e.target.value)} />
                </label>
                <label className="col-span-2 text-[10px] space-y-1 md:col-span-2">
                  <span className="text-muted-foreground">{L(lang, "Nama (EN)", "Name (EN)")}</span>
                  <Input className="h-8 rounded-lg text-xs" value={d.labelEn}
                    onChange={(e) => setField(p.key, "labelEn", e.target.value)} />
                </label>
                <label className="text-[10px] space-y-1">
                  <span className="text-muted-foreground">{L(lang, "Hari", "Days")}</span>
                  <Input className="h-8 rounded-lg text-xs" inputMode="numeric" value={d.days}
                    onChange={(e) => setField(p.key, "days", Number(e.target.value) || 0)} />
                </label>
                <label className="col-span-2 text-[10px] space-y-1">
                  <span className="text-muted-foreground">{L(lang, "Harga (Rp)", "Price (Rp)")}</span>
                  <Input className="h-8 rounded-lg text-xs" inputMode="numeric" value={d.priceRp}
                    onChange={(e) => setField(p.key, "priceRp", Number(e.target.value) || 0)} />
                </label>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm" variant={d.active ? "default" : "outline"}
                    className="h-8 rounded-lg text-[10px]"
                    onClick={() => setField(p.key, "active", !d.active)}>
                    {d.active ? L(lang, "Aktif", "Active") : L(lang, "Nonaktif", "Off")}
                  </Button>
                  <ActionButton size="sm" icon={<Save className="h-3 w-3" />} disabled={savingKey === p.key} labels={{ pending: L(lang, "Menyimpan", "Saving"), success: L(lang, "Tersimpan", "Saved"), error: L(lang, "Coba lagi", "Try again") }} action={async () => { if (await savePlan(p.key) === false) throw new Error("save failed"); }}>
                    {L(lang, "Simpan", "Save")}
                  </ActionButton>
                </div>
                {p.isTrial && (
                  <Badge variant="outline" className="col-span-2 rounded-full text-[9px] md:col-span-12">
                    {L(lang, "Paket trial — dipakai otomatis saat ingest pertama", "Trial plan — auto-applied on first ingest")}
                  </Badge>
                )}
              </div>
            );
          })}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-sm">
            <MessageCircle className="h-4 w-4" />{L(lang, "WhatsApp Admin", "Admin WhatsApp")}
          </CardTitle>
          <p className="text-[11px] text-muted-foreground">
            {L(lang, "Dipakai tombol “Perpanjang via WhatsApp” di halaman Langganan. Format internasional tanpa +, contoh 6281234567890.",
              "Used by the “Renew via WhatsApp” button on the Subscription page. International format without +, e.g. 6281234567890.")}
          </p>
        </CardHeader>
        <CardContent className="flex flex-wrap items-end gap-2">
          <label className="flex-1 min-w-52 text-[10px] space-y-1">
            <span className="text-muted-foreground">{L(lang, "Nomor WhatsApp", "WhatsApp number")}</span>
            <Input className="h-9 rounded-lg text-xs" value={wa} placeholder="6281234567890"
              onChange={(e) => setWa(e.target.value)} />
          </label>
          <ActionButton size="md" icon={<Save className="h-3.5 w-3.5" />} disabled={savingWa} labels={{ pending: L(lang, "Menyimpan", "Saving"), success: L(lang, "Tersimpan", "Saved"), error: L(lang, "Coba lagi", "Try again") }} action={async () => { if (await saveWa() === false) throw new Error("save failed"); }}>
            {L(lang, "Simpan nomor", "Save number")}
          </ActionButton>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-sm">
            <Receipt className="h-4 w-4" />{L(lang, "Pembayaran Manual", "Manual Payments")}
          </CardTitle>
          <p className="text-[11px] text-muted-foreground">
            {L(lang, "Catat transfer/QRIS/tunai yang sudah diterima. Total bulan ini:", "Record received transfer/QRIS/cash. This month's total:")}{" "}
            <span className="stat-num font-semibold text-foreground">{fmtRp(totalMonth)}</span>
          </p>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-2 items-end gap-2 rounded-xl border border-border/60 p-3 md:grid-cols-12">
            <label className="col-span-2 text-[10px] space-y-1 md:col-span-3">
              <span className="text-muted-foreground">{L(lang, "Perangkat", "Device")}</span>
              <Select value={form.deviceId} onValueChange={(v) => setForm((f) => ({ ...f, deviceId: v }))}>
                <SelectTrigger className="h-8 rounded-lg text-xs"><SelectValue placeholder="—" /></SelectTrigger>
                <SelectContent>
                  {devices.map((d) => <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </label>
            <label className="col-span-2 text-[10px] space-y-1">
              <span className="text-muted-foreground">{L(lang, "Paket", "Plan")}</span>
              <Select value={form.plan} onValueChange={applyPlanPrice}>
                <SelectTrigger className="h-8 rounded-lg text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {plans.filter((p) => p.active && !p.isTrial).map((p) => (
                    <SelectItem key={p.key} value={p.key}>{lang === "id" ? p.labelId : p.labelEn}</SelectItem>
                  ))}
                  <SelectItem value="custom">{L(lang, "Kustom", "Custom")}</SelectItem>
                </SelectContent>
              </Select>
            </label>
            <label className="col-span-2 text-[10px] space-y-1">
              <span className="text-muted-foreground">{L(lang, "Nominal (Rp)", "Amount (Rp)")}</span>
              <Input className="h-8 rounded-lg text-xs" inputMode="numeric" value={form.amount}
                onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))} />
            </label>
            <label className="col-span-2 text-[10px] space-y-1">
              <span className="text-muted-foreground">{L(lang, "Metode", "Method")}</span>
              <Select value={form.method} onValueChange={(v) => setForm((f) => ({ ...f, method: v }))}>
                <SelectTrigger className="h-8 rounded-lg text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="transfer">Transfer</SelectItem>
                  <SelectItem value="qris">QRIS</SelectItem>
                  <SelectItem value="tunai">{L(lang, "Tunai", "Cash")}</SelectItem>
                  <SelectItem value="lainnya">{L(lang, "Lainnya", "Other")}</SelectItem>
                </SelectContent>
              </Select>
            </label>
            <label className="col-span-2 text-[10px] space-y-1">
              <span className="text-muted-foreground">{L(lang, "Tanggal bayar", "Paid date")}</span>
              <Input type="date" className="h-8 rounded-lg text-xs" value={form.paidAt}
                onChange={(e) => setForm((f) => ({ ...f, paidAt: e.target.value }))} />
            </label>
            <label className="col-span-2 flex-1 text-[10px] space-y-1 md:col-span-4">
              <span className="text-muted-foreground">{L(lang, "Catatan", "Note")}</span>
              <Input className="h-8 rounded-lg text-xs" value={form.note}
                onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} />
            </label>
            <div className="col-span-2 md:col-span-12">
              <Button size="sm" className="h-8 rounded-lg text-xs" onClick={submitPayment} disabled={payBusy}>
                <Plus className="h-3.5 w-3.5 mr-1" />{L(lang, "Catat pembayaran", "Record payment")}
              </Button>
            </div>
          </div>

          <div className="max-h-72 space-y-1 overflow-y-auto pr-1">
            {payments.length === 0 && (
              <p className="py-4 text-center text-[11px] text-muted-foreground">
                {L(lang, "Belum ada pembayaran tercatat.", "No payments recorded yet.")}
              </p>
            )}
            {payments.map((p) => (
              <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/50 px-2.5 py-2 text-[11px]">
                <div className="min-w-0">
                  <span className="font-medium">{p.deviceName}</span>
                  <span className="ml-2 text-muted-foreground">{p.plan ?? "custom"} · {p.method}</span>
                  {p.note && <span className="ml-2 text-muted-foreground">— {p.note}</span>}
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-muted-foreground">{fmtDateTime(p.paidAt)}</span>
                  <span className="stat-num font-semibold">{fmtRp(p.amountRp)}</span>
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
