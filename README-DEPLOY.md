# PolarBear — Panduan Deploy & Testing Manual

> Deploy aplikasi PolarBear v1.0 (monitoring & kontrol inverter surya, SaaS multi-tenant) ke server Anda sendiri.
> Dokumen spesifikasi lengkap: `docs/PRD-PolarBear-MASTER.md` (registry keputusan DR-01 s/d DR-33).

---

## 1. Yang ada di paket ini

| Bagian | Isi |
|---|---|
| `src/` | Aplikasi Next.js 16 (React + Tailwind + shadcn/ui + Plotly) — dashboard client, panel admin, API |
| `prisma/` | Skema database (SQLite; model mengikuti PRD §9) |
| `scripts/seed.ts` | Data demo realistis 30 hari (2 device aktif + 1 belum provisioning) |
| `scripts/smoke.sh` | Uji otomatis 26 kasus: auth, scoping, ingest, 402, write, CSV |
| `tools/simulator.py` | Simulator gateway ESP32 (raw arrays + legacy + eksekusi command + read-back) |
| `tools/backup.mjs` | Backup harian SQLite, simpan 7 versi (DR-31) |
| `Dockerfile` + `docker-compose.yml` | Deploy container tunggal (volume `/data`) |
| `Caddyfile` | HTTPS otomatis Let's Encrypt |

**Akun demo (dibuat oleh seed):**

| Peran | Email | Password |
|---|---|---|
| Admin (owner) | `owner@polarbear.id` | `polarbear123` |
| Client | `budi@contoh.id` | `budi12345` |

> WAJIB ganti password admin setelah deploy (Admin → Users → Reset password).

---

## 2. Cara A — Deploy via Docker (disarankan)

Syarat: Docker + Docker Compose terpasang di VPS.

```bash
# 1. Ekstrak project, lalu masuk folder
cd polarbear

# 2. Siapkan env
cp .env.example .env
nano .env    # isi APP_SECRET (openssl rand -hex 32) dan SERVER_URL

# 3. Build & jalankan (skema DB otomatis dibuat saat start)
docker compose up -d --build

# 4. Cek
docker compose logs -f app      # lihat "[polarbear] background jobs started"
curl http://IP-VPS:3000/api/health 2>/dev/null || curl http://IP-VPS:3000/
```

Buka `http://IP-VPS:3000` → login dengan akun demo.

**Isi `.env` minimum:**

```ini
DATABASE_URL=file:/data/polarbear.db
APP_SECRET=<hasil openssl rand -hex 32>
SERVER_URL=https://domainanda.com
FORCE_INSECURE_COOKIE=0   # 0 jika sudah di belakang HTTPS, 1 jika masih HTTP
```

### HTTPS dengan Caddy (opsional tapi disarankan)

```bash
nano Caddyfile        # ganti YOUR_DOMAIN.COM dengan domain Anda
docker compose --profile https up -d --build
```

Arahkan DNS A record domain → IP VPS. Caddy otomatis mengurus sertifikat.

---

## 3. Cara B — Jalankan tanpa Docker

Syarat: Node.js 22+ (atau Bun 1.1+) dan npm.

```bash
npm install
cp .env.example .env && nano .env
# contoh lokal: DATABASE_URL=file:/home/<user>/polarbear/data/polarbear.db
#               (path ABSOLUT — jangan relatif)

npx prisma db push --skip-generate     # buat skema
npm run build                          # build produksi
npm run seed                           # (opsional) data demo — perlu bun atau: npx -y tsx scripts/seed.ts
npm run start:prod                     # node .next/standalone/server.js
```

> `npm run seed` di package.json memakai `tsx`. Jika belum ada: `npx -y tsx scripts/seed.ts`
> atau jalankan dengan Bun: `bun scripts/seed.ts`.

---

## 4. Testing manual — urutan yang disarankan

1. **Login admin** → masuk ke Dashboard (data demo 30 hari tampil).
2. **Dashboard**: cek kartu status, grafik daya 24 jam/7 hari, energi harian, kartu F10
   (hemat hari ini, estimasi akhir hari, bulan ini vs bulan lalu, interpretasi cuaca,
   estimasi "jika cerah"), donut komposisi pasokan.
3. **Toggle tema** (matahari/bulan di kanan atas) → light ⇄ dark, monokrom.
4. **Toggle bahasa ID/EN** di kanan atas — berlaku instan tanpa reload.
5. **Admin → Onboarding** (wizard 4 langkah DR-25): user → profil inverter →
   **token tampil 1x (salin!)** → langganan (preset 1/3/6/12 bulan atau hari bebas).
6. **Admin → Manage Devices**: perpanjang (durasi menumpuk), simulasikan kedaluwarsa,
   aktifkan kembali — token selalu ter-masked, tombol "Lihat token" tercatat di audit.
7. **Admin → Simulator**: kirim ingest dari server (token tidak lewat browser) →
   kalau device kedaluwarsa hasilnya `HTTP 402` (PRD DR-02).
8. **Perangkat** (klik kartu device): sheet detail — reveal token, **Pengaturan inverter**
   dua seksi ("Sering Dipakai" vs "Lanjutan (berisiko)" — wajib konfirmasi old/new),
   riwayat perintah dengan status read-back.
9. **Pengaturan**: tarif listrik (mengubah angka Rp di histori juga — DR-22),
   bot Telegram pribadi (token @BotFather + chat id + **Uji kirim**), lokasi cuaca per device
   (cari kota → pakai — cuaca langsung disinkronkan), threshold cuaca (admin).
10. **Laporan**: rekap bulanan per sumber + tabel harian + **Ekspor CSV**.
11. **Notifikasi**: badge unread, tandai dibaca, kirim alert uji.
12. **Login client** (`budi@contoh.id`) → hanya melihat 2 device miliknya, tidak ada menu Admin.

### Testing dengan simulator ESP32 (alur firmware asli)

```bash
# token diambil dari wizard onboarding / tombol "Lihat token"
python3 tools/simulator.py --url http://IP-VPS:3000 --token pb_XXXX... --interval 60

# mode payload legacy (transisi firmware lama):
python3 tools/simulator.py --url ... --token pb_... --legacy
```

Simulator mengirim reading tiap 60 detik, mengeksekusi command yang muncul di respons
(meniru FC6 + read-back), dan patuh 402 (backoff 1 jam). Dashboard akan live dalam ±5 detik
per pembaruan (G-2).

### Uji otomatis 26 kasus

```bash
# server harus jalan di :3000 (edit B di awal skrip bila beda port)
bash scripts/smoke.sh
```

---

## 5. Operasional harian

### Backup (DR-31)

```bash
# cron VPS, misal tiap hari 03:10 — menyimpan 7 versi
10 3 * * * node /path/polarbear/tools/backup.mjs /data/polarbear.db /backup
```

Di Docker: `docker compose exec app node tools/backup.mjs /data/polarbear.db /data/backups`.

### Job latar belakang (jalan otomatis di dalam app, tick 60 detik)

| Job | Interval | Isi |
|---|---|---|
| Offline sweep | 15 menit batas | device diam → offline + alert + Telegram (dedupe 6 jam) |
| Expiry sweep | tiap tick | langganan lewat → status expired + alert (HTTP 402 aktif) |
| Reminder H-7/H-1 | 08:00 WIB (DR-19) | banner admin + Telegram admin |
| Cuaca Open-Meteo | per jam | per lokasi device (cache ±1 jam) |
| Retensi readings | 03:00 WIB | raw > 30 hari dihapus (PRD §8.2); daily_energy permanen |

### Menghubungkan gateway ESP32 asli

1. Firmware MicroPython **`firmware/main.py`** (v2, di repo ini) — lihat `firmware/README.md`
   untuk wiring, flashing, dan `selftest.py`. `upload/main.py` adalah firmware lama v1.5
   (protokol API key) dan **tidak** dipakai server ini.
2. Isi `SERVER_URL` + token (dari wizard) di portal provisioning device — field terkunci PIN admin (DR-20).
3. Client cukup isi WiFi di captive portal.
4. Kontrak ingest (TERKUNCI, PRD §10.1):
   `POST /api/ingest` header `X-Device-Token`, body `{"ok":true,"slave":1,"input_raw":[90],"holding_raw":[45],"error":null}`
   → respons `{"ok":true,"commands":[{"id","reg","value"}]}` → eksekusi FC6 + read-back 3x FC3
   → laporkan di ingest berikut `cmd_results:[{id, ok, readback}]`.
5. HTTP 402 = langganan habis → kosongkan buffer offline + backoff ±1 jam.

---

## 6. Struktur penting

```
src/app/api/            auth, meta, devices, dashboard, ingest, settings, admin,
                        alerts, reports, export, geocode, me, device-location
src/components/polarbear/  chrome, dashboard, devices, admin, alerts, reports,
                        subscription, settings, charts, plotly (tema monokrom)
src/lib/                auth (scrypt+sesi+lockout), token (pb_+SHA-256+AES),
                        contract (decoder register), notify (Telegram),
                        weather (Open-Meteo), pb.ts (tipe+palet monokrom)
src/instrumentation.ts  job latar belakang 60 detik
scripts/seed.ts         data demo    scripts/smoke.sh → 26 uji otomatis
```

## 7. Catatan implementasi (penyimpangan sadar dari PRD)

Lihat `docs/IMPLEMENTATION-NOTES.md` — ringkasnya: engine rilis ini **Node.js/Next.js +
SQLite** (bukan Rust/TimescaleDB yang tetap jadi target di rencana migrasi), hash password
**scrypt** (bukan Argon2id), dan token device menyimpan salinan terenkripsi agar owner bisa
menampilkan ulang saat provisioning ulang. **Kontrak device API, profil register, dan firmware
TIDAK berubah** — semua kriteria F1–F10 yang bisa diuji di level aplikasi sudah dipenuhi
(lihat §4 dan smoke test).
