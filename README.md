# PolarBear v2 — Server Rust + PostgreSQL/TimescaleDB

PolarBear adalah SaaS monitoring & kontrol inverter surya off-grid. Versi ini adalah
**reimplementasi server** dari aplikasi v1 (Next.js + Prisma + SQLite) ke
**Rust (Axum + SQLx) + PostgreSQL/TimescaleDB**, sambil menyelesaikan seluruh temuan
**P0 dan P1** dari dokumen `REVERSE-ENGINEERING.md`.

## Fitur v1.1 (baru — seluruh 12 fitur FEATURE-PLAN.md sudah jadi)

Diuji end-to-end: **smoke test 113/113 PASS** (`tools/smoke.sh` — termasuk kasus lama 27 kasus).

| Tahap | Fitur | Letak |
|---|---|---|
| 1 | **B3 Notifikasi Pintar** — 5 aturan Telegram + anti-spam 1x/hari + saklar per user | Integrasi → Notifikasi Pintar; job jam-10 |
| 1 | **A1 Dashboard Bisnis** — MRR, pertumbuhan, habis-7-hari, grafik 12 bulan | Admin → tab Dashboard Bisnis |
| 1 | **A4 Manajemen User** — reset password sekali-lihat + impersonasi read-only + audit filter | Admin → tab Bantuan User |
| 1 | **B4 Perbandingan** — dua garis bulan ini vs lalu (adil per tanggal) | Menu Perbandingan |
| 2 | **B2 Gamifikasi** — streak lintas-bulan, target, kalender, 5 lencana + Telegram | Menu Progres |
| 2 | **A2 Kupon & Promo** — extra_days memperpanjang langganan, percent dicatat; audit + Telegram | Admin → tab Kupon |
| 2 | **A3 Broadcast** — antrean + status per penerima | Admin → tab Broadcast |
| 2 | **B1 Laporan Bulanan** — halaman A4 cetak-PDF + kirim otomatis tanggal-1 + report_logs | Laporan → Cetak PDF; job tanggal-1 08:05 WIB |
| 3 | **C3 Share Link** — tautan publik baca-saja + halaman `/share/<token>` auto-refresh 30 dtk | Integrasi → Share Link |
| 3 | **C2 Grup Device** — agregat multi-inverter, SoC rata terbobot, drill-down | Menu Grup |
| 3 | **C1 Bot Telegram** — kode penghubung, polling getUpdates, 6 perintah, dry-run simulate | Integrasi → Telegram |
| 3 | **C4 API & Webhook** — API key (60 req/menit) + `/api/v1/*` baca-saja + webhook HMAC retry | Integrasi → API & Webhook |

Alat operasional baru: `POST /api/admin/jobs/run {"job":"smart|gamify|reports|broadcast|webhooks|offline|bot|all"}`
— pemicu manual seluruh job latar belakang (dengan `"deviceIds"` opsional untuk memaksa offline saat uji webhook).
Panduan klik-demi-klik tiap fitur: **docs/PANDUAN-FITUR.md**.

> **Prinsip yang dipertahankan:** kontrak API device (`POST /api/ingest`, header
> `X-Device-Token`, payload raw array) dan kontrak API UI tidak berubah bentuk —
> firmware lama tetap bekerja, dan UI Next.js hanya perlu diarahkan ke server baru.

| Komponen | v1 (lama) | v2 (ini) |
|---|---|---|
| Server API | Next.js 16 route handlers + jobs in-process | **Rust (Axum 0.8 + SQLx + Tokio)** — satu binary, port 8080 |
| Database | SQLite satu file (`prisma db push --accept-data-loss` tiap start) | **PostgreSQL 16 + TimescaleDB** (hypertable + continuous aggregate + retensi/kompresi native) |
| Migrasi skema | tidak ada | **`sqlx migrate`** — versi, teraudit, tidak pernah menghapus data otomatis (P0-2) |
| Agregasi per jam | read-modify-write + EMA (bug) | **TimescaleDB continuous aggregate** real-time, `avg()` sesungguhnya (P1-4, P1-5) |
| Agregasi harian | pembulatan 2 desimal tiap write (data hilang) | **upsert atomik tanpa pembulatan** (P0-1, P1-4) |
| UI | Next.js + API routes | **Next.js (UI saja)** — semua fetch `/api/*` di-proxy Caddy ke server Rust |
| Firmware ESP32 | MicroPython v3 | **MicroPython v4 (tetap Python)** + perbaikan P1 |
| HTTPS | profil opsional | **Caddy** tetap (satu domain: `/api/*` → Rust, sisanya → UI) |

---

## 1. Struktur Proyek

```
polarbear-rs/
├─ docker-compose.yml        # db (TimescaleDB) + server (Rust) + ui (Next.js) + caddy + backup
├─ Caddyfile                 # /api/* → server:8080, lainnya → ui:3000 (+ contoh HTTPS)
├─ .env.example              # APP_SECRET, POSTGRES_PASSWORD, dst.
├─ server/                   # API Rust
│  ├─ Cargo.toml
│  ├─ Dockerfile             # build multi-stage → satu binary
│  ├─ migrations/0001_init.sql  # skema TimescaleDB (sqlx migrate)
│  ├─ profiles/…json         # profil inverter Growatt/Deye (format sama dgn v1)
│  └─ src/
│     ├─ main.rs             # CLI serve/seed + router + startup
│     ├─ config.rs           # env; APP_SECRET fail-fast (P0-5)
│     ├─ state.rs            # pool + rate limit/lockout/dedup in-memory
│     ├─ error.rs            # error JSON seragam
│     ├─ util.rs             # ID, waktu WIB, pembulatan gaya JS, locKey
│     ├─ crypto.rs           # token device (SHA-256 + AES-256-GCM, kompatibel v1),
│     │                      # password Argon2id (baru) + scrypt (legacy)
│     ├─ auth.rs             # sesi 7-hari sliding, lockout, audit, scoping device
│     ├─ contract.rs         # decoder register u16/s16/u32/s32 (port 1:1 v1)
│     ├─ ingest.rs           # inti ingest: idempotensi, device_ts, agregasi atomik,
│     │                      # sinkron setting dari holding_raw, alert
│     ├─ notify.rs           # Telegram per-user, dedup 5 menit
│     ├─ weather.rs          # Open-Meteo + geocoding
│     ├─ jobs.rs             # sweep offline/expiry/command/reminder/cuaca/cleanup
│     ├─ seed.rs             # master (aman) + demo (destruktif, double-guard) (P0-3)
│     └─ routes/             # auth, devices/dashboard, reports/export, alerts,
│                            # settings, me, meta/geocode, admin
├─ ui/                       # frontend Next.js dari v1 — API routes & Prisma dihapus,
│  │                         # patch P1-11 (hapus kredensial demo) & P1-12 (ganti password)
├─ firmware/
│  ├─ main.py                # MicroPython v4 (device_ts, payload_id, buffer 50,
│  │                         # 402 tidak buang buffer, interval server, min/max server)
│  └─ README.md              # daftar perubahan firmware
├─ tools/
│  ├─ simulator.py           # simulator gateway (kini kirim device_ts + payload_id)
│  ├─ backup.sh              # pg_dump harian, simpan 7 versi
│  └─ smoke.sh               # smoke test 30+ kasus
└─ docs/
   ├─ MIGRASI.md             # peta temuan P0/P1 → perbaikan + panduan migrasi data v1
   └─ API.md                 # kontrak API lengkap + perubahan v2
```

---

## 2. Cara Menjalankan (Docker — direkomendasikan)

```bash
# 1) siapkan env
cp .env.example .env
nano .env    # WAJIB: APP_SECRET (openssl rand -hex 32) + POSTGRES_PASSWORD

# 2) jalankan seluruh stack
docker compose up -d --build

# 3) cek health
curl http://localhost/api/health
# {"ok":true,"service":"polarbear","version":"2.0.0-rust","db":"up", ...}

# 4) (opsional) isi data demo — DESTRUKTIF, butuh dua konfirmasi:
docker compose exec server sh -c \
  'ALLOW_DESTRUCTIVE_SEED=1 polarbear-server seed --demo --wipe'
# akun demo: owner@polarbear.id / polarbear123  ·  budi@contoh.id / budi12345
```

Migrasi skema (`sqlx migrate run`) dan sinkronisasi profil master **dijalankan
otomatis saat server start** — idempoten dan **tidak pernah menghapus data**
(perbaikan langsung atas `prisma db push --accept-data-loss`, P0-2).

### Topologi jaringan

```
Browser ──► Caddy :80/:443
              ├─ /api/*   ──► server (Rust :8080)
              └─ sisanya  ──► ui (Next.js :3000)
ESP32 ──────────────► Caddy (atau langsung ke server bila perlu)
```

Karena UI dan API satu domain, cookie `pb_session` bekerja tanpa CORS dan **tanpa
perubahan apa pun pada kode fetch UI** (semuanya tetap memanggil `/api/...` relatif).

Bila UI dijalankan di origin lain (mis. `next dev` di laptop), set `CORS_ORIGIN`
di `.env` (mis. `http://localhost:3000`) — cookie butuh HTTPS bila lintas site.

### Tanpa Docker (VPS bare)

1. Pasang PostgreSQL 16 + ekstensi TimescaleDB (`shared_preload_libraries=timescaledb`).
2. Buat DB + user; `CREATE EXTENSION timescaledb;` (atau biarkan server membuatnya).
3. `cd server && cargo build --release` → jalankan `polarbear-server` dengan env
   `DATABASE_URL`, `APP_SECRET`.
4. `cd ui && npm install && npm run build && npm run start:prod`.
5. Caddy sesuai `Caddyfile`.

---

## 3. TimescaleDB — bagian yang dipakai

| Fitur | Penggunaan |
|---|---|
| **Hypertable `readings`** | chunk 1 hari; `unique (device_id, ts)` → idempotensi retry (P1-3) |
| **Compression policy** | chunk > 7 hari dikompresi (`segmentby device_id`) — hemat ±90% |
| **Retention policy** | raw readings dihapus otomatis di usia 30 hari (menggantikan job retensi v1) |
| **Continuous aggregate `hourly_energy`** | real-time (`materialized_only = false`) — grafik 7 hari selalu segar; `avg(soc)` = rata-rata SEBENARNYA (perbaikan P1-5) |
| **Retention pada cagg** | hourly_energy dipangkas di usia 120 hari |

`daily_energy` sengaja dibuat **tabel permanen** dengan upsert atomik:

```sql
INSERT INTO daily_energy (...) VALUES (...)
ON CONFLICT (device_id, day) DO UPDATE SET
  pv_kwh        = daily_energy.pv_kwh + EXCLUDED.pv_kwh,   -- tanpa pembulatan!
  hemat_kwh     = GREATEST(0, ...);                        -- hitung ulang atomik
```

Ini menyelesaikan P0-1 (energi harian tak pernah 0 walau delta kecil) dan
P1-4 (tak ada lost-update karena read-modify-write) dalam satu statement.

> **Catatan migrasi `0002_hourly_fallback.sql`:** bila ekstensi timescaledb
> tidak terpasang (mis. PostgreSQL polos untuk dev/CI), `hourly_energy`
> otomatis dibuat sebagai **VIEW biasa** dengan kolom yang identik sehingga
> aplikasi tetap jalan. Untuk **produksi tetap wajib TimescaleDB**
> (`timescale/timescaledb:latest-pg16`) agar memakai continuous aggregate
> asli yang real-time, terkompresi, dan berretensi 120 hari.

---

## 4. Perbaikan Temuan (ringkas — detail di `docs/MIGRASI.md`)

| Temuan | Status | Implementasi |
|---|---|---|
| P0-1 presisi `DailyEnergy` | **fixed** | agregasi harian tanpa pembulatan; pembulatan hanya saat tampil (`round2`) |
| P0-2 `db push --accept-data-loss` | **fixed** | `sqlx migrate` + master-sync idempoten |
| P0-3 seed destruktif | **fixed** | default aman; `--demo --wipe` **+** env `ALLOW_DESTRUCTIVE_SEED=1` |
| P0-4 token via HTTP | **fixed** | Caddy HTTPS siap pakai; `FORCE_INSECURE_COOKIE=0` di produksi; cookie `Secure` |
| P0-5 `APP_SECRET` fallback | **fixed** | server **menolak start** bila kosong/pendek/default |
| P0-6 setting UI ≠ inverter | **fixed** | `holding_raw` di-decode tiap ingest → `device_settings.values` = nilai TERLAPOR; keinginan UI dipisah ke `desired`; `ack_fail`/expiry me-roll-back |
| P1-1 `weatherCondition` kosong | **fixed** | diisi saat ingest + job sinkron 15 menit (join `weather_days` via `loc_key`) |
| P1-2 tanpa timestamp device | **fixed** | `device_ts` (NTP) divalidasi ±24 jam; kolom `ts_source` |
| P1-3 tanpa idempotensi | **fixed** | `payload_id` (tabel `ingest_dedupe`) + `unique(device_id, ts)` |
| P1-4 agregasi non-atomik | **fixed** | upsert `ON CONFLICT` atomik; hourly lewat cagg |
| P1-5 socAvg EMA | **fixed** | `avg(soc)` di continuous aggregate |
| P1-6 polling 5 detik | **fixed** | default firmware 30 s; server dapat menyetel via `intervalSec` |
| P1-7 threshold hardcoded | **fixed** | `devices.alert_config` JSONB + global `alert_thresholds` |
| P1-8 warning/overload tidak alert | **fixed** | evaluasi `warning` & `over_load` (ambang config) |
| P1-9 reminder `delivered:true` buta | **fixed** | `delivered` = hasil nyata `notify_admins` |
| P1-10 device expired disembunyikan | **fixed** | client melihat device miliknya (status expired) → banner hubungi owner |
| P1-11 demo creds di login | **fixed** | dihapus dari `ui/` |
| P1-12 tanpa ganti password mandiri | **fixed** | `POST /api/me/password` + kartu di Pengaturan |
| P1-13 402 buang buffer | **fixed** | firmware v4 menyimpan buffer + backoff |
| P1-14 buffer 10 | **fixed** | firmware v4 `BUFFER_MAX=50` |
| P1-15 range write hardcoded | **fixed** | server kirim `min`/`max` per command |
| P1-16 Deye decoder kosong | **fixed** | profil `deye-sun-6k-og03` kini lengkap (telemetri + energi + writable baterai/TOU); gateway wajib baca holding 0–279 sebagai indeks absolut |
| P1-17 label chart W/Wh | tidak berubah | chart tetap di UI v1; nilai `hourly7d` kini presisi penuh |
| P1-18 respons login tidak lengkap | **fixed** | field Telegram disertakan |

---

## 5. Keamanan yang dipertahankan dari v1

- Password: **Argon2id** untuk hash baru; hash lama format `scrypt$16384$8$1$...`
  tetap bisa diverifikasi (migrasi user tanpa reset password).
- Token device: `pb_` + 32 base62, dicari via SHA-256, salinan AES-256-GCM
  (`iv:tag:hex`) **kompatibel byte-per-byte** dengan v1 — token lama tetap bisa
  di-reveal setelah migrasi data.
- Sesi cookie `pb_session` httpOnly SameSite=Lax 7 hari sliding; lockout login
  5 gagal/5 menit → 15 menit; audit insert-only untuk aksi sensitif.

---

## 6. Operasional

| Perintah | Fungsi |
|---|---|
| `docker compose logs -f server` | log Rust terstruktur (tracing) |
| `curl localhost/api/health` | health: DB + tick job terakhir |
| `sh tools/backup.sh` | backup manual (service `backup` menjalankan tiap 24 jam, simpan 7 versi) |
| `bash tools/smoke.sh http://localhost` | smoke test 113 kasus (semua fitur v1.1 termasuk) |
| `python3 tools/simulator.py --url http://localhost --token pb_...` | simulasi gateway |
| `polarbear-server seed` | sinkron profil master (aman, idempoten) |

**Runbook singkat**
- Rotasi `APP_SECRET`: set env baru → token lama tak bisa di-reveal (tetap auth via
  hash) → regenerate token dari admin bila perlu reveal.
- Restore DB: `docker compose exec -T db pg_restore -U polarbear -d polarbear --clean --if-exists < backups/polarbear_XXXX.dump`
- Rotasi token device: Admin → Kelola Perangkat → Regenerate (langsung aktif,
  tanpa deploy).

---

## 7. Batasan & catatan

- Map rate-limit/lockout/dedup masih **in-memory** (satu proses) — sesuai skala
  ≤30 device. Multi-instance perlu memindahkannya ke DB/Redis (P2-10).
- `Session.id` masih disimpan apa adanya (sama dengan v1; hash session id = P2).
- Profil Deye kini lengkap (telemetri + energi + writable baterai/TOU). Firmware
  `READ_MODE="auto"` mendeteksi Growatt (FC04) vs Deye (FC03 holding 0–279)
  dari holding[0], lalu mengirim blok mentah sesuai indeks absolut profil.
- Chart 7 hari (P1-17) tidak diubah karena chart ada di UI; nilai di baliknya
  kini benar.
