# PRD — PolarBear (dulu: SPF Gateway)

> **STATUS (2 Des 2026): RIWAYAT — di-supersede oleh `PRD-PolarBear-MASTER.md` (v2.0-master).**
> Semua keputusan final kini ada di dokumen master (registry DR-01 s/d DR-33). Dokumen ini tidak lagi diperbarui; tetap disimpan sebagai catatan evolusi PRD.

| | |
|---|---|
| **Produk** | PolarBear — platform monitoring & kontrol inverter multi-brand, arah produk: SaaS |
| **Versi PRD** | 1.2 — keputusan owner: A1–A6 & O1–O6, fitur F10 hemat listrik, stack baru **Rust + PostgreSQL/TimescaleDB** (detail: `Rencana-Migrasi-Rust-TimescaleDB.md`) |
| **Tanggal** | 2 Desember 2026 |
| **Sumber** | Wawancara owner (2 Des 2026) + analisis kode v1.5 (`server.py`, `main.py`, `dashboard.html`, `login.html`) |
| **Penempatan** | Letakkan di root proyek atau `docs/PRD.md`, sejajar dengan `idea.md` dan `docs/v1.x.md` |

---

## 1. Ringkasan Eksekutif

PolarBear adalah sistem gateway + dashboard untuk memantau dan mengontrol inverter hybrid/off-grid dari jarak jauh, dibangun sebagai **pengganti cloud pabrikan** yang lambat (perubahan setting bisa menunggu beberapa menit) dan terbatas satu brand.

Rilis berikutnya mengangkat aplikasi dari alat pribadi menjadi **SaaS**: owner menjual **perangkat gateway (ESP32 + RS485)** yang dikemas dengan **langganan cloud per perangkat**. Client hanya melihat perangkat miliknya, bisa mengubah setting inverter secara real-time, menautkan bot Telegram miliknya sendiri untuk alert, dan melihat prakiraan cuaca sesuai lokasinya.

Dua keputusan arsitektur paling penting:

1. **Firmware ESP32 generik + profil register map di server.** Perangkat hanya mengirim register mentah dan mengeksekusi perintah write. Semua penerjemahan (decode, label, rentang aman) dilakukan server lewat profil per brand/model. Menambah brand baru = menambah profil di server, **tanpa flash ulang firmware**.
2. **Multi-tenant dengan langganan per perangkat.** Setiap device punya token unik, pemilik (user), dan masa berlaku. Server menolak data perangkat yang paketnya sudah habis.

---

## 2. Latar Belakang & Masalah

- Inverter di rumah owner tidak bisa dimonitor dan tidak bisa diubah settingannya dari jarak jauh; setiap penyesuaian harus satu lokasi dengan inverter.
- Cloud resmi pabrikan lambat: latency jelek, perubahan setting harus menunggu beberapa menit sampai diterapkan.
- Owner punya 3 inverter dari 2 brand: **Growatt SPF 5000 ES** (sudah teruji end-to-end dengan ESP32), **Growatt SPF 6000 Plus**, dan **Deye SUN-6.6K-OG03LP1-EU-AM2**.
- Kondisi v1.5 saat ini: 1 ESP32 = 1 inverter, server FastAPI + SQLite di Docker, dashboard polling 3 detik, kontrol setting dengan validasi + read-back, alert Telegram, wiring RS485 teruji di SPF 5000 ES.
- Yang menghalangi jadi produk:
  1. Decoder dan peta register **tertanam di firmware** — menambah brand berarti flash ulang.
  2. **Satu user global** (1 login dashboard) dan **1 API key global** untuk semua ESP32.
  3. Tidak ada manajemen device, pemilik, dan masa berlaku.
  4. Keamanan belum layak untuk diakses publik (password plaintext, sesi in-memory, tanpa HTTPS/rate limit).

---

## 3. Visi & Tujuan Produk

**Visi:** "Menggantikan cloud pabrikan — lebih cepat, multi-brand, milik sendiri, dan dijual sebagai layanan."

Tujuan terukur untuk rilis SaaS awal:

| # | Tujuan | Target |
|---|---|---|
| G1 | Perubahan setting terverifikasi (read-back) end-to-end | < 10 detik |
| G2 | Data baru tampil di dashboard sejak ingest | < 5 detik |
| G3 | Onboarding 1 client baru (buat user, daftar device, data masuk) | < 30 menit kerja admin |
| G4 | Menambah brand/model baru | Hanya via profil di server, tanpa sentuh firmware (target <= 1 hari kerja per model, dengan syarat register map tersedia) |
| G5 | Kapasitas awal | <= 10 client / <= 30 device pada satu server tunggal |

---

## 4. Non-Goals (bukan MVP)

- Payment gateway otomatis (Midtrans/Xendit) — paket dikelola manual oleh admin.
- Aplikasi mobile native — dashboard responsif/PWA cukup.
- Rule engine aturan kustom tipe "JIKA-MAKA".
- Fitur **Auto-SOC** (ada pada v1.5) — **dihapus untuk sekarang** sesuai keputusan owner; tidak ada otomatisasi di rilis ini.
- Multi-admin / role granular — hanya 1 admin (owner).
- Kontrol (write) ke Deye — Deye dulu **monitoring saja** sampai protokol tervalidasi.
- Self-register client — akun client dibuat oleh admin.

---

## 5. Pengguna & Peran

| Peran | Deskripsi | Kemampuan |
|---|---|---|
| **Admin (owner)** | Owner produk | Kelola user, device, profil register map, paket/perpanjangan; lihat semua data & audit global; onboarding client |
| **Client** | Pembeli gateway | Login dan melihat **hanya device miliknya**; monitoring real-time; kontrol setting sesuai profil device; bot Telegram sendiri; lokasi cuaca sendiri; hitungan hemat listrik + laporan bulanan per sumber; unduh CSV; lihat audit miliknya |
| **Perangkat (ESP32)** | Aktor non-manusia | Autentikasi dengan token unik per device; kirim dump register mentah; eksekusi write + read-back |

---

## 6. Alur Bisnis Inti (siklus hidup client)

1. Client membeli gateway (ESP32 + RS485, sudah di-flash firmware generik dan diberi token oleh admin).
2. **Admin** membuka panel admin: buat user baru -> tambah device (generate token unik, tampil satu kali) -> pilih **profil register map** (brand/model) -> assign device ke user -> set **masa berlaku** (durasi bebas, mis. bonus 6 bulan).
3. Device dikirim ke client; client melakukan wiring ke inverter dan mengisi **WiFi saja via portal provisioning** (SSID + password WiFi internet); **URL server dan token diisi oleh owner** (field terkunci PIN admin, tidak terlihat oleh client).
4. Data mengalir; client login dashboard dan hanya melihat device yang terdaftar atas namanya.
5. Client mengatur **bot Telegram** miliknya dan **lokasi cuaca** miliknya.
6. Admin memantau masa berlaku di panel admin dan memperpanjang saat pembayaran diterima (manual, di luar aplikasi).
7. Paket habis -> server menolak data device tersebut (status "paket habis", hilang dari dashboard client) -> setelah diperpanjang, data mengalir kembali tanpa reboot device.

---

## 7. Fitur & Kriteria Penerimaan

### F1 — Panel Admin (route `/admin`, dijaga role admin)
- CRUD user: buat, edit, nonaktifkan, reset password.
- Tambah device: generate token unik (**tampil satu kali saja**), pilih profil register map, assign ke user, set masa berlaku.
- Perpanjang paket (durasi ditambahkan dari tanggal kadaluarsa) dengan **pilihan cepat 1 / 3 / 6 / 12 bulan** plus **input manual bebas** (mis. 90 hari, 85 hari — keputusan O3); daftar device dengan status: aktif / kadaluarsa / belum pernah online / offline.
- **Pengingat kadaluarsa otomatis ke admin** (keputusan O4): cek harian, notifikasi H-7 dan H-1 sebelum device kadaluarsa lewat banner panel admin + Telegram admin.
- Kelola profil: MVP memakai **file profil di repo** (JSON/YAML), editor UI ditunda.
- Audit global lintas device dengan filter.

**Kriteria penerimaan:** semua aksi admin terekam audit; token tidak pernah tampil lagi setelah dibuat; daftar kadaluarsa menampilkan sisa hari.

### F2 — Multi-User & Isolasi Data
- Login per user dengan password di-hash; sesi cookie.
- Semua endpoint data user-scoped: user hanya melihat device yang di-assign ke dirinya.
- Admin melihat semua device + filter.

**Kriteria penerimaan:** user A tidak bisa mengakses data/setting/histori device milik user B (diuji negatif per endpoint); tidak ada endpoint tanpa scoping yang tersisa.

### F3 — Perangkat & Token Unik
- Token unik per device, dikirim di header `X-Device-Token` pada setiap ingest.
- Token disimpan sebagai hash; bisa di-revoke / regenerate dari panel admin.
- 1 device = 1 gateway = 1 inverter = 1 langganan.
- **Portal provisioning (keputusan O5):** ESP32 membuka hotspot + halaman captive portal; client hanya mengisi **SSID & password WiFi** (WiFi yang ada internet); field **URL server + token** hanya bisa diisi/ubah setelah **PIN admin** dimasukkan — client tidak pernah melihat token.

**Kriteria penerimaan:** ingest tanpa token / token salah -> 401; token revoked -> 401 meski paket masih aktif; tanpa PIN admin, portal tidak menampilkan atau mengubah token.

### F4 — Firmware Generik + Profil Register Map (fitur inti)
- Firmware baru **tanpa decode**: tetap polling Modbus (input register 0–89 tiap siklus 3 detik, holding 0–44 per N siklus), mengirim **array mentah** + metadata (`ok`, `slave`, error, timestamp).
- Profil per brand/model berisi:
  - daftar **field bacaan** (alamat, fungsi, tipe u16/s16/u32/s32, scale, unit, label ID);
  - daftar **register writable** (reg, tipe, min, max, scale, enum/label, flag `danger`).
- Server menerjemahkan dump mentah menjadi nilai siap tampil.
- Profil awal: **Growatt SPF 5000 ES** (dimigrasi penuh dari `decode()` + `SETTINGS` v1.5); kedua: **SPF 6000 Plus** (rentang write diverifikasi dulu); ketiga: **Deye SUN-6.6K** (monitoring only, daftar write kosong).
- Ukuran payload mentah sekitar 1–2 KB per 3 detik per device — aman untuk ESP32 dan server kecil.

**Kriteria penerimaan:** hasil decode identik dengan v1.5 pada device Growatt yang sama (uji paralel legacy vs raw); menambah field baru cukup edit profil, firmware tidak disentuh.

### F5 — Kontrol Setting Generik
- UI setting dibangun otomatis dari profil writable (pola sama dengan v1.5: "SAAT INI" vs nilai yang dikirim, indikator menungu/gagal).
- Validasi rentang di server (sumber: profil), antrean per perangkat, read-back 3x di ESP32, audit per device.

**Kriteria penerimaan:** nilai di luar rentang profil ditolak server; audit mencatat old/new/status untuk semua device milik semua user.

### F6 — Langganan Per Perangkat (manual)
- Field: `expires_at`, status (aktif / kadaluarsa / dinonaktifkan), riwayat perpanjangan.
- Ingest device kadaluarsa -> **HTTP 402** dengan alasan; firmware merespons dengan mengosongkan offline buffer lalu backoff panjang (mis. coba ulang tiap 1 jam) agar tidak men-spam server.
- Device kadaluarsa **hilang dari dashboard client**; admin melihatnya di daftar kadaluarsa.
- Perpanjangan manual oleh admin; pembayaran di luar aplikasi.

**Kriteria penerimaan:** device melewati `expires_at` otomatis berstatus kadaluarsa **tanpa restart server**; setelah diperpanjang, data masuk kembali tanpa reboot device.

### F7 — Telegram Per User
- Client mengisi bot token (buat sendiri via @BotFather) + chat id di dashboard; ada tombol **"Uji Kirim"**.
- Event: fault inverter (dengan kode), warning, device offline.
- Rate limit anti-spam: dedup per jenis event (default 5 menit, seperti v1.5).

**Kriteria penerimaan:** hanya bot milik user tersebut yang menerima event dari device miliknya; token tidak ditampilkan utuh lagi setelah disimpan.

### F8 — Cuaca Per User
- Client mengatur lokasinya (nama kota -> geocoding Open-Meteo) di dashboard sendiri.
- Panel cuaca: **hari ini & besok** — suhu min/maks, tutupan awan, presipitasi, angin; cache refresh sekitar 1 jam per lokasi.
- Open-Meteo gratis tanpa API key untuk pemakaian ini (catatan: saat skala komersial besar, cek ketentuan lisensinya).
- Data tutupan awan dari panel ini dipakai juga oleh **F10 (penghitung hemat)** untuk menafsirkan angka hemat.

**Kriteria penerimaan:** tiap user punya lokasi sendiri dan tidak saling mengganggu; API cuaca gagal -> panel menampilkan data terakhir + waktu update, dashboard tidak error.

### F9 — Dashboard Client
- Monitoring real-time per device (PV, baterai, beban, PLN, suhu, fault, status sistem) + grafik histori + dropdown device miliknya.
- **Info konsumsi/energi**: kWh hari ini per sumber — data sudah tersedia di register (`epv1/epv2_today`, `acchr_kwh_today`, `bat_dis_kwh_today`, `acdis_kwh_today`), kini disimpan ke DB dan ditampilkan.
- **Laporan bulanan & per sumber (keputusan O6)**: rekap bulan berjalan + bulan-bulan sebelumnya per sumber (PV, charge PLN, discharge baterai, discharge AC) dalam tabel + grafik, bisa unduh CSV.
- Unduh CSV, audit log milik client.
- Layout responsif untuk HP (syarat "UI mapan").
- **Bahasa UI (keputusan A5)**: default Indonesia dengan **toggle English** — teks UI dikumpulkan di satu kamus (i18n sederhana), bukan hard-code di template.

**Kriteria penerimaan:** semua angka ter-update < 5 detik; di layar 360 px tetap terpakai tanpa scroll horizontal.

### F10 — Penghitung Hemat Listrik (fitur baru, sinkron cuaca)
Permintaan owner (2 Des 2026): menampilkan hemat listrik saat memakai PV + baterai, dengan laporan hari ini / kemarin / estimasi hari ini / bulan ini, hasil hemat ditafsirkan sesuai cuaca (mendung, cerah, tanpa matahari), dan chart pembanding (kemarin, bulan lalu, dst.).
- **Rumus MVP** (dihitung server dari `daily_energy`): `hemat_kwh = kWh PV + kWh discharge baterai − kWh charge baterai` (menghindari hitung ganda PV->baterai->beban; verifikasi semantik register charge baterai saat implementasi M4). Jika register charge baterai total tidak tersedia di suatu model, fallback `kWh PV + kWh discharge − kWh charge PLN` dengan catatan metode di UI. `hemat_rp = hemat_kwh × tarif`.
- **Tarif per user**: client mengisi tarif listrik sendiri (Rp/kWh, admin bisa set default); `hemat_kwh` disimpan per hari, `hemat_rp` dihitung saat tampil sehingga ganti tarif berlaku juga untuk histori.
- **Tampilan**: hemat hari ini, kemarin, **estimasi akhir hari** (proyeksi dari pola jam PV 7 hari terakhir), bulan berjalan, bulan lalu.
- **Sinkron cuaca**: panel menafsirkan angka hemat pakai tutupan awan dari F8 — label Cerah (awan < 30%), Mendung/berawan (30–70%), Hujan/gelap (> 70%; ambang bisa disetel). Contoh interpretasi otomatis: "Hemat hari ini lebih rendah karena mendung" + baris pembanding **"estimasi hemat jika cerah"** = median kWh PV 14 hari terakhir pada hari cerah × tarif.
- **Chart pembanding**: batang harian (hari ini vs kemarin vs rata-rata 7 hari), batang bulanan (bulan ini vs bulan lalu + tren per hari), dan kontribusi per sumber (PV / baterai).

**Kriteria penerimaan:** angka hemat muncul otomatis begitu data harian masuk; ganti tarif -> angka Rp ikut berubah termasuk histori; API cuaca gagal -> panel hemat tetap tampil tanpa label cuaca; chart terbaca di layar HP.

---

## 8. Arsitektur Teknis

```
[Inverter Growatt/Deye] --RS485/Modbus--> [ESP32 firmware generik + token per device]
          |
          | POST /api/ingest  (header X-Device-Token, dump register mentah)
          v
+---------------------------- Rust API Server (Axum) ----------------------------+
| auth (user/admin/device-token)   --> penyaringan & role                        |
| ingest + decoder profil          --> state real-time + readings                |
| notify  (Telegram per user)      weather (Open-Meteo, cache per user)          |
| panel admin /admin               dashboard client /                            |
+--------------------------------------------------------------------------------+
          |
          v
[PostgreSQL + TimescaleDB]  (hypertable readings, kompresi, retensi 30 hari, agregat kontinu)
```

### Perubahan firmware (`main.py`)
- Hapus `decode()`; kirim `{"ok", "slave", "input_raw": [90 int], "holding_raw": [45 int]}` (holding tetap per N siklus).
- Auth: header `X-Device-Token`; **portal provisioning WiFi AP** menggantikan edit config saat flashing: client isi WiFi via captive portal; SERVER_URL + DEVICE_TOKEN hanya bisa diisi setelah PIN admin (tersimpan di NVS).
- Write tetap generik: server kirim `{id, reg, value}`; ESP32 eksekusi FC6, tunggu, read-back FC3 3x, laporkan hasil.
- **Whitelist rentang pindah ke server** (dari profil) — ESP32 percaya penuh pada server-nya (karena sudah terautentikasi token + HTTPS).
- Saat HTTP 402 (paket habis): kosongkan offline buffer, tidur panjang sebelum mencoba lagi.
- Watchdog, auto-reconnect WiFi, offline buffer tetap dipertahankan.

### Skema DB (ringkas)

Target database: **PostgreSQL + TimescaleDB** — tabel `readings` menjadi hypertable; tabel lain tetap SQL relasional biasa. Struktur di bawah tidak berubah karena ganti bahasa server.

| Tabel | Kolom inti |
|---|---|
| `users` | id, username, password_hash (bcrypt/argon2), role, is_active, created_at |
| `devices` | id, token_hash, user_id, profile_id, label, activated_at, expires_at, is_active, last_seen |
| `register_profiles` | id, name, brand, model, version — **isi profil = file JSON di repo** (`profiles/growatt_spf5000es.json`), mudah di-review/diff |
| `commands` | id, device_id, reg, value, old_raw, status, detail, created_at, sent_at |
| `readings` | device_id, ts, pv_w, load_w, bat_v, soc, bat_w, grid_v, inv_temp, fault + field energi |
| `daily_energy` | device_id, date, epv_kwh, acchr_kwh, batdis_kwh, acdis_kwh, hemat_kwh (permanen, untuk tampilan konsumsi, hemat & laporan) |
| `telegram_cfg` | user_id, bot_token, chat_id, events, updated_at |
| `weather_cfg` | user_id, lat, lon, label, updated_at |
| `savings_cfg` | user_id, tarif_rp_per_kwh, updated_at (hemat_rp dihitung saat tampil agar ganti tarif berlaku untuk histori) |
| `audit` | device_id, ts, actor (user/admin), reg, label, old, new, status, detail |

### Endpoint baru / berubah
- `POST /api/ingest` — auth token device, cek masa berlaku, decode via profil.
- `/api/admin/users`, `/api/admin/devices` (CRUD, generate token, renew), `/api/admin/audit`.
- `/api/telegram` (simpan config + uji kirim), `/api/weather` (set lokasi + ambil prakiraan), `/api/savings` (ringkasan hemat + tarif per user), `/api/reports/monthly` (laporan bulanan per sumber).
- Endpoint lama (`/api/devices`, `/api/latest`, `/api/history`, `/api/settings`, `/api/commands`, `/api/export`) tetap, kini **user-scoped**; endpoint `/api/automation` dihapus bersama fiturnya.

### Keamanan (wajib sebelum server dibuka ke publik)
- Password bcrypt/argon2 (v1.5 masih plaintext compare — harus diperbaiki).
- Token device disimpan hash; tampil satu kali saat dibuat.
- HTTPS wajib (domain + reverse proxy, mis. Caddy) karena client mengakses dari internet.
- Rate limit + lockout sementara pada login.
- Isolasi data: semua query user-scoped; endpoint admin dijaga role.
- Sesi disimpan di DB (bertahan restart server) dengan masa berlaku.
- Backup DB otomatis harian.

### Catatan skala & retensi
- Pada 3 detik per reading, 1 device menghasilkan ±28.800 baris/hari; 30 device = ±864.000 baris/hari.
- Retensi: readings mentah disimpan 30 hari (dapat dikonfigurasi), lebih tua dari itu di-downsample; `daily_energy` permanen. Dengan demikian volume readings mentah tetap terkendali (< ~26 juta baris) pada skala awal.
- **PostgreSQL + TimescaleDB sejak awal (keputusan owner Des 2026):** satu database untuk data relasional + time-series — readings sebagai hypertable, kompresi native setelah 7 hari, retention policy 30 hari, agregat per jam via continuous aggregate. Dibanding InfluxDB, TimescaleDB dipilih karena fitur laporan/hemat (F9/F10) butuh join readings × devices × users dalam satu SQL dan satu backup. Detail di `Rencana-Migrasi-Rust-TimescaleDB.md`.

---

## 9. Profil Register Map — Struktur & Contoh Awal

Contoh terpotong untuk Growatt SPF 5000 ES (sumber: `decode()` dan `SETTINGS` pada kode v1.5):

```json
{
  "id": "growatt_spf5000es",
  "brand": "Growatt",
  "model": "SPF 5000 ES",
  "battery_v": 48,
  "read": [
    {"key": "status",   "fn": "input", "addr": 0,  "type": "u16", "scale": 1,   "label": "Status Sistem", "map": {"0": "STANDBY", "2": "DISCHARGE", "3": "FAULT", "5": "CHG PV", "6": "CHG PLN", "7": "CHG GAB", "11": "BYPASS"}},
    {"key": "pv1_v",    "fn": "input", "addr": 1,  "type": "u16", "scale": 0.1, "unit": "V", "label": "Tegangan PV1"},
    {"key": "soc",      "fn": "input", "addr": 18, "type": "u16", "scale": 1,   "unit": "%", "label": "SOC Baterai"},
    {"key": "grid_v",   "fn": "input", "addr": 20, "type": "u16", "scale": 0.1, "unit": "V", "label": "Tegangan PLN"},
    {"key": "fault",    "fn": "input", "addr": 40, "type": "u16", "scale": 1,   "label": "Kode Fault"},
    {"key": "bat_w",    "fn": "input", "addr": 77, "count": 2, "type": "s32", "scale": 0.1, "unit": "W", "label": "Daya Baterai"},
    {"key": "epv1_today", "fn": "input", "addr": 48, "count": 2, "type": "u32", "scale": 0.1, "unit": "kWh", "label": "PV1 Hari Ini"}
  ],
  "write": [
    {"reg": 1,  "label": "Prioritas Output", "type": "enum", "options": {"0": "Baterai", "1": "Panel", "2": "PLN"}},
    {"reg": 2,  "label": "Sumber Charge",    "type": "enum", "options": {"0": "Panel", "1": "Panel + PLN", "2": "Panel Saja"}},
    {"reg": 3,  "label": "Jam Mulai PLN",    "type": "number", "min": 0, "max": 23, "scale": 1, "unit": "Jam"},
    {"reg": 22, "label": "Buzzer",           "type": "enum", "options": {"0": "Mati", "1": "Nyala"}},
    {"reg": 34, "label": "Ampere Charge Maks", "type": "number", "min": 10, "max": 130, "scale": 1, "unit": "A", "danger": true},
    {"reg": 35, "label": "Voltase Bulk",       "type": "number", "min": 50.0, "max": 58.0, "scale": 0.1, "unit": "V", "danger": true},
    {"reg": 36, "label": "Voltase Float",      "type": "number", "min": 50.0, "max": 56.0, "scale": 0.1, "unit": "V", "danger": true},
    {"reg": 37, "label": "Voltase Low Baterai", "type": "number", "min": 44.4, "max": 51.4, "scale": 0.1, "unit": "V", "danger": true}
  ]
}
```

- Tipe: `u32`/`s32` = pasangan word high-low dari dua register berurutan; `s16`/`s32` = signed; `scale` mengubah raw -> nilai tampil.
- Profil Deye: `write` dikosongkan (`[]`) sampai protokol tervalidasi.
- Profil SPF 6000 Plus: kloning dari profil 5000 ES, lalu **rentang write diverifikasi dari manual/LCD** sebelum diaktifkan (charge A, bulk/float/low V bisa berbeda antar model).

---

## 10. Tahapan Implementasi (usulan, urutan menurunkan risiko)

| Fase | Isi | Selesai bila |
|---|---|---|
| **M0 — Scaffold Rust** | Proyek Rust (Axum + SQLx) + Docker Compose (PostgreSQL/TimescaleDB, app, Caddy); migrasi skema awal; port data SQLite v1.5; CI (cargo test + parity fixtures) | Server kosong jalan di VPS: /health hijau, DB terhubung, data lama terbaca |
| **M1 — Fondasi profil (Rust)** | Modul profiles + ingest + decoder di Rust; firmware raw v2; payload legacy tetap diterima; deploy paralel di samping v1.5 untuk pemakaian sendiri | Nilai decode raw = identik dengan v1.5 pada device yang sama (parity fixtures) |
| **M2 — Multi-tenant** | Tabel users (password hash), panel admin dasar, device + token unik, scoping semua endpoint | Uji negatif isolasi lolos semua |
| **M3 — Langganan** | `expires_at`, enforcement HTTP 402, daftar kadaluarsa, perpanjangan manual | Device kadaluarsa berhenti & aktif lagi tanpa reboot |
| **M4 — Telegram + Cuaca + Energi + Hemat** | Config bot per user + uji kirim; Open-Meteo per lokasi; kWh hari ini disimpan & tampil; hitungan hemat + tarif per user + sinkron cuaca; laporan bulanan per sumber | Alert hanya sampai ke bot pemilik; panel cuaca & hemat tidak membuat dashboard error |
| **M5 — Hardening & rilis** | HTTPS/domain, rate limit, retensi data, backup otomatis, audit actor; portal provisioning WiFi + PIN admin; pengingat kadaluarsa H-7/H-1; onboarding device pertama client (SPF 6000 Plus sudah ter-setup di lokasi, tinggal pasang gateway); profil Deye monitoring menyusul | G1–G5 tercapai |

---

## 11. Risiko & Mitigasi

| Risiko | Dampak | Mitigasi |
|---|---|---|
| Register map Deye tidak tersedia / beda antar firmware | Monitoring Deye mundur | Dapatkan dokumen protokol resmi (manual Deye / logger), validasi **baca dulu tanpa write** |
| Rentang parameter SPF 6000 Plus berbeda dari 5000 ES | Write di luar rentang aman model | Profil terpisah; verifikasi dari manual/LCD sebelum whitelist write dibuka |
| Server publik menjadi target serangan | Data client bocor | bcrypt, token hash, HTTPS, rate limit, uji scoping, backup harian |
| Volume readings membesar (±28.800 baris/hari/device) | DB bengkak, lambat | Retensi raw 30 hari + downsampling + `daily_energy` permanen |
| Masa transisi firmware: device lama masih kirim payload hasil decode | Decoder bingung | Server menerima dua format (legacy & raw) selama masa transisi |
| Angka hemat melenceng (efisiensi baterai, tarif PLN bertingkat) | Client merasa angka tidak akurat | Rumus MVP + catatan metode di UI; tarif bisa disetel per user; validasi silang dengan tagihan PLN selama pilot |
| Portal provisioning: client melihat/mengubah token | Token device bocor | Field token & URL terkunci di balik PIN admin; token tidak pernah ditampilkan ke client; PIN di-set owner saat device disiapkan |

---

## 12. Kriteria Sukses Produk

- Owner mendaftarkan client baru end-to-end dalam < 30 menit.
- Perubahan setting client terverifikasi < 10 detik (vs beberapa menit di cloud pabrikan).
- Menambah model inverter baru tidak menyentuh firmware sama sekali.
- Nol kejadian client melihat data milik client lain.
- Device kadaluarsa otomatis berhenti tanpa intervensi manual di server.
- Client bisa menjawab "berapa rupiah saya hemat bulan ini dibanding bulan lalu" langsung dari dashboard.

---

## 13. Keputusan Owner — Jawaban Asumsi & Pertanyaan Terbuka (2 Desember 2026)

**Asumsi — dikonfirmasi owner:**
- A1. Ya — 1 device = 1 gateway = 1 inverter; langganan per device.
- A2. Ya — profil register map sebagai file di repo untuk MVP.
- A3. Ya — pembayaran di luar aplikasi; durasi ditentukan admin.
- A4. Ya — dashboard client & panel admin satu aplikasi (`/admin` dijaga role).
- A5. Ya, dengan perubahan: **UI bisa diganti ke English** — default Indonesia dengan toggle bahasa ID/EN.
- A6. Ya — hanya admin yang dapat membuat user; tidak ada self-register.

**Pertanyaan terbuka — terjawab:**
- O1. **Register map Deye — owner meminta dicarikan.** Hasil pencarian (2 Des 2026):
  - Manual produk resmi model persisnya ada di situs Deye: [Off-grid Inverter SUN-3/3.6/5/6.6K-OG03LP1-EU-AM2 (PDF)](https://www.deyeinverter.com/deyeinverter/2026/05/14/BManualSUN-3-66K-OG03LP1-EU-AM220260506EN.pdf) — memuat setelan "Modbus SN" (alamat Modbus tiap inverter), via [portal unduhan resmi Deye](https://www.deyeinverter.com/download/product-manual).
  - Register map lengkap yang beredar di komunitas (marklabs, `kbialek/deye-inverter-mqtt`, `davidrapan/ha-solarman`) baru untuk seri **hybrid SG** — **belum ada yang mempublikasi map untuk seri off-grid OG**; dokumen protokol MODBUS RTU resmi yang beredar publik juga untuk seri three-phase hybrid.
  - Pola yang terbukti dipakai user lain: **minta dokumen protokol resmi langsung ke support Deye** (terdokumentasi di [thread Home Assistant](https://community.home-assistant.io/t/deye-sun-3-6k-sg05lp1-eu-am2-p-help-home-assistant/1017770): support mengirim register map resmi atas permintaan).
  - Rencana: (1) kirim permintaan ke support Deye menyebut model `SUN-6.6K-OG03LP1-EU-AM2`; (2) sambil menunggu, ESP32 lakukan **scan register read-only** lalu cocokkan dengan nilai di LCD (baca tidak mengubah setting, aman); (3) profil Deye diisi dari hasil itu, tetap monitoring-only.
- O2. **SPF 6000 Plus sudah ter-setup di lokasi; tinggal pasang perangkat gateway/ESP32.** Rentang write diverifikasi saat gateway terpasang: uji baca dulu, write diaktifkan bertahap setelah cocok dengan nilai di LCD.
- O3. **Paket default: pilihan cepat 1 / 3 / 6 / 12 bulan + input manual bebas** (mis. 90 hari, 85 hari).
- O4. **Ya, pengingat otomatis ditambahkan** — H-7 dan H-1 sebelum device kadaluarsa.
- O5. **Ya, portal provisioning ditambahkan:** client hanya memasukan WiFi yang ada internet; **token diisi oleh owner, bukan user** (field token terkunci PIN admin).
- O6. **Ya, laporan per bulan dan per sumber** (PV, charge PLN, discharge baterai, discharge AC).

**Fitur baru diminta owner (2 Des 2026):** penghitung hemat listrik saat memakai baterai + PV — laporan hari ini / kemarin / estimasi hari ini / bulan ini, hasil hemat **ditafsirkan sesuai cuaca** (mendung, cerah, tanpa matahari), ditampilkan dengan **chart pembanding** (kemarin, bulan lalu, dst.) — dituangkan sebagai **F10**.

---

## Lampiran A — Keputusan Owner (2 Desember 2026)

| Keputusan | Pilihan owner |
|---|---|
| Firmware | Mentah penuh: ESP32 dump register, decode di server via profil |
| Saat paket habis | Tolak ingest + sembunyikan dari dashboard client; terlihat di panel admin |
| Paket & perpanjangan | Manual via panel admin; pembayaran di luar aplikasi |
| Telegram | Bot milik tiap client (token sendiri di dashboard, tombol uji kirim) |
| Cuaca | Dasar: hari ini/besok via Open-Meteo, tanpa API key |
| Skala & akses | < 10 client; server di VPS/domain dengan HTTPS sejak awal |
| Kontrol client | Bebas: setting per device sesuai profil, dengan audit log |
| Auto-SOC | Dihapus untuk sekarang — tidak ada fitur otomatisasi di rilis ini |
| Bahasa UI | Indonesia default + toggle English (A5) |
| Pembuat user | Hanya admin (A6) |
| Paket default | Preset 1/3/6/12 bulan + input manual bebas (O3) |
| Pengingat kadaluarsa | Ya — H-7 & H-1 ke admin (O4) |
| Provisioning ESP32 | Portal WiFi AP: client isi WiFi saja; token & URL diisi owner via PIN admin (O5) |
| Laporan energi | Per bulan & per sumber (O6) |
| Hemat listrik | Fitur baru F10 — sinkron cuaca + chart pembanding |
| SPF 6000 Plus | Sudah ter-setup di lokasi; tinggal pasang gateway; write diaktifkan bertahap (O2) |
| Register map Deye | Manual resmi seri OG AM2 ditemukan; map lengkap diminta ke support Deye; scan read-only sambil menunggu (O1) |
| Bahasa server | Rust (Axum + SQLx) menggantikan Python — performa stabil menangani banyak request |
| Database | PostgreSQL + TimescaleDB — readings jadi hypertable; dipilih di atas InfluxDB (satu DB, SQL join untuk F9/F10, kompresi & retensi native) |
| Firmware ESP32 | Tetap MicroPython — tidak bermigrasi ke Rust |
| Rencana teknis | `Rencana-Migrasi-Rust-TimescaleDB.md` — fase M0–M5, parity test, cut-over paralel |
| Nama produk | PolarBear |
