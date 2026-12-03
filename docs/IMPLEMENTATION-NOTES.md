# Implementation Notes — PolarBear v1.0 (rilis SaaS awal)

> Dokumen ini menjelaskan **apa yang diimplementasikan** dan **penyimpangan sadar** dari
> `PRD-PolarBear-MASTER.md` v2.0. PRD tetap sumber kebenaran untuk keputusan; dokumen ini
> adalah peta implementasi untuk manusia & AI agents.

## 1. Ringkasan implementasi

| Area | Implementasi | Referensi PRD |
|---|---|---|
| UI | Next.js 16 + React 19 + Tailwind 4 + shadcn/ui, tema **monokrom light/dark** (next-themes), i18n kamus tunggal ID default + EN (F-9, DR-14/27) | §7 |
| Chart | **Plotly.js** (plotly.js-dist-min) — daya 24 jam (5 menit) / 7 hari (jam), energi harian 7/30, donut komposisi; warna dari palet `mono()` per tema | F-9, DR-23 |
| Auth | Email+password, hash **scrypt** (node:crypto), sesi cookie httpOnly 7 hari sliding di DB (DR-29), lockout 5 gagal/5 menit → 15 menit (DR-30) | F-2, §11 |
| Multi-tenant | Semua endpoint user-scoped; device kadaluarsa **disembunyikan dari client** (DR-02); uji negatif di `scripts/smoke.sh` | F-2 |
| Token device | `pb_` + 32 base62; autentikasi via **SHA-256**; **+ salinan AES-256-GCM** untuk reveal admin (lihat §2.3) | F-3, DR-32 |
| Ingest | `POST /api/ingest` + `X-Device-Token`; **raw arrays 90+45 di-decode via profil** (decoder JSON di DB, map asli dari firmware v1.5 teruji); mode legacy tetap diterima (R-05); **402** saat langganan habis; 401 token salah; rate limit 120 req/menit | §10.1, F-4, F-6 |
| Command | Antrean `Command` (id, reg, value) dikirim di respons ingest; device lapor `cmd_results` → status ack_ok/ack_fail + read-back tercatat di audit; **maks 1 command/device/10 detik** + antrean tunggal | §10.1, F-5, DR-24 |
| Settings UI | Dua seksi dari profil: "Sering Dipakai" & "Lanjutan (berisiko)" (danger wajib modal old/new); validasi rentang server-side dari profil | F-5, DR-24 |
| Langganan | Preset 1/3/6/12 bulan + hari bebas; perpanjangan **menumpuk** dari tanggal kadaluarsa; reminder H-7/H-1 ke admin (banner + Telegram) 08:00 WIB | F-1, F-6, DR-03/18/19 |
| Telegram | Bot **milik tiap user** (token + chat id + event selector + Uji Kirim); template dua bahasa; dedupe 5 menit; admin terima reminder/expiry | F-7, DR-04 |
| Cuaca | Open-Meteo tanpa API key; geocoding pencarian kota; cache per lokasi (locKey "lat,lon"); gagal → data lama, dashboard tidak error | F-8, DR-05 |
| Hemat F10 | `hemat_kwh = pv + bat_discharge − bat_charge` (floor 0); `hemat_rp` **dihitung saat tampil** × tarif user → ganti tarif mengubah histori (DR-22/26); proyeksi akhir hari dari pola PV 7 hari; interpretasi cuaca; estimasi "jika cerah" = median hemat hari cerah | F-10, DR-22 |
| Laporan | Bulanan per sumber (PV/charge/discharge/PLN) + pembanding bulan lalu + CSV export user-scoped | F-9, DR-21 |
| Admin | Route `/admin` dijaga role; wizard onboarding 4 langkah (user→profil→token 1x→langganan); users (buat+password, reset, aktif/nonaktif, tarif per user); audit insert-only dgn filter; overview + banner kedaluwarsa | F-1, DR-13/25 |
| Audit | Tabel `Audit` insert-only: login ok/fail/locked, onboard, token_regen/reveal, write_setting (old/new/queued), subscription_*, device_assign/location, user_*, command_result (dari device), simulate_ingest | §9, DR-07 |
| Jobs | `src/instrumentation.ts` tick 60 detik: offline sweep 15 menit, expiry sweep, reminder 08:00 WIB, cuaca per jam, retensi raw 30 hari 03:00 WIB, command kedaluwarsa 5 menit | §8.2 |
| Data demo | Seed 30 hari realistis (2 device: rumah & kedai), cuaca 36 hari, alert + audit + riwayat command | — |

## 2. Penyimpangan sadar dari PRD (di-approve sebagai keputusan pragmatis rilis awal)

### 2.1 Engine: Node.js/Next.js + SQLite (bukan Rust/TimescaleDB)
PRD menetapkan Rust (Axum+SQLx) + PostgreSQL/TimescaleDB. Rilis ini memakai engine Node.js
dengan SQLite agar **bisa diuji end-to-end dan dideploy segera**, dengan alasan:
- Kontrak yang paling penting di PRD — **API device terkunci, format profil, firmware** — tidak berubah
  sama sekali; PRD sendiri menyatakan "yang berubah hanya isi mesin".
- Skala target G-5 (≤10 client / ≤30 device) aman untuk SQLite + retensi 30 hari
  (job harian menghapus raw >30 hari ≈ PRD §8.2; `daily_energy` permanen).
- Dokumen `Rencana-Migrasi-Rust-TimescaleDB.md` tetap menjadi jalan port engine
  **tanpa mengubah kontrak**: ganti `src/app/api/*` dengan handler Rust yang memakai schema
  Prisma yang sama. Skema SQL TimescaleDB di dokumen migrasi tetap valid untuk port tersebut.

### 2.2 Hash password: scrypt (bukan Argon2id)
`node:crypto` scrypt (N=16384, r=8, p=1) — KDF kuat tanpa dependensi native.
Format string: `scrypt$N$r$p$salt$hash` sehingga verifikasi mudah diganti ke Argon2id
(kolom `passwordHash` tetap). Port Rust nanti memakai argon2 sesuai DR-30.

### 2.3 Token device: SHA-256 **+ salinan AES-256-GCM**
DR-32 menyatakan token hanya disimpan SHA-256 dan tampil sekali. Implementasi menambahkan
salinan terenkripsi (`tokenEnc`, AES-256-GCM dengan kunci dari `APP_SECRET`) karena alur
operasional DR-20 membutuhkan owner untuk mengisi ulang URL+token saat provisioning/replacement
gateway — tanpa salinan, token hilang permanen setelah dialog pertama tertutup. Konsekuensi:
- Autentikasi ingest tetap **hanya via SHA-256 lookup** (token plaintext tidak dipakai lookup).
- Reveal hanya lewat endpoint admin (`reveal-token`), **selalu tercatat di audit**.
- Token tidak pernah muncul di respons API untuk client, tidak di log, dan tidak lewat
  browser pada simulator (simulasi dijalankan server-side).

### 2.4 Hemat Rp: dihitung saat tampil
Sesuai DR-22 (`hemat_rp` dihitung saat tampil × tarif saat itu) — kolom `hematRp` dari
prototipe dihapus; semua tampilan & CSV memakai `hemat_kwh × rate` user.

## 3. Peta PRD → kode (untuk AI agents)

| Fitur PRD | Berkas utama |
|---|---|
| F-1 Admin | `src/app/api/admin/route.ts`, `src/components/polarbear/admin.tsx`, `/admin` = `src/app/admin/page.tsx` |
| F-2 Auth & isolasi | `src/lib/auth.ts`, `src/app/api/auth/*`, `deviceVisibleTo()` |
| F-3 Token & provisioning | `src/lib/token.ts`, wizard step 3 di `admin.tsx`, `reveal-token`/`regenerate-token` |
| F-4 Firmware generik + profil | `src/lib/contract.ts` (decoder), `prisma` Profile.decoderJson/writableJson, `api/ingest` |
| F-5 Kontrol setting | `src/app/api/settings/route.ts`, `WritableSettings` di `devices.tsx` |
| F-6 Langganan & 402 | `api/ingest` (402), `api/admin` (activate/update/expire/restore/revoke), jobs sweep |
| F-7 Telegram | `src/lib/notify.ts`, `api/me` (config user), `api/alerts` (test), `api/admin` (test-admin) |
| F-8 Cuaca | `src/lib/weather.ts`, `api/geocode`, `api/device-location` |
| F-9 Dashboard & laporan | `api/dashboard`, `api/reports`, `api/export`, komponen `dashboard.tsx`/`reports.tsx`/`charts.tsx` |
| F-10 Hemat | perhitungan di `api/dashboard` (projeksi, bulan lalu, if-sunny) + tampilan kartu F10 |

## 4. Cara memverifikasi (untuk QA/agent)

```bash
bash scripts/smoke.sh        # 26 kasus: harus "ALL GREEN"
python3 tools/simulator.py --url http://localhost:3000 --token pb_... --interval 10
```
Kriteria PRD yang terverifikasi otomatis: isolasi per endpoint (negatif), 401/402,
validasi rentang server-side, rate limit command, token never-plaintext-in-response,
CSV, audit terisi. Kriteria lapangan (parity decode device nyata, Telegram sampai bot,
Open-Meteo di lokasi user) diuji manual saat instalasi perangkat pertama (M-5 PRD).
