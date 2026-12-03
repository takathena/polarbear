---
title: "PRD Master — PolarBear"
version: "2.0-master"
date: "2026-12-02"
status: "approved-ready-for-implementation"
product: "PolarBear — gateway monitoring & kontrol inverter multi-brand, arah produk SaaS"
owner: "owner PolarBear"
decision_note: "Keputusan DR-22 s/d DR-33 diputuskan oleh asisten AI atas delegasi owner (2 Des 2026): 'putuskan sendiri dengan pilihan terbaik'"
supersedes:
  - "PRD-PolarBear.md v1.2 (riwayat)"
  - "Rencana-Migrasi-Rust-TimescaleDB.md v1.0 (riwayat, detail teknis tetap valid)"
stack:
  server: "Rust (Axum + SQLx + tokio)"
  database: "PostgreSQL 16 + TimescaleDB (hypertable readings)"
  firmware: "MicroPython di ESP32 — TIDAK berubah, TIDAK bermigrasi ke Rust"
  proxy: "Caddy (HTTPS otomatis)"
  dashboard: "HTML/JS statis dilayani Rust; i18n Indonesia default + toggle English"
scale_target: "<= 10 client / <= 30 device per server tunggal"
audience: ["manusia (owner & developer)", "AI agents (implementasi, QA, dokumentasi)"]
---

# PRD Master — PolarBear

> **SUMBER KEBENARAN TUNGGAL.** Dokumen ini menggabungkan PRD v1.2 + Rencana Migrasi + semua keputusan owner yang terpisah-pisah, termasuk 6 keputusan yang didelegasikan ke asisten (DR-22 s/d DR-27). Jika ada ketidaksesuaian dengan dokumen lama, **dokumen ini yang berlaku**. Dokumen lama tetap dipakai sebagai detail riwayat teknis.

---

## 0. Cara Membaca Dokumen Ini

**Untuk manusia:** baca berurutan §1 → §7. Ringkasan semua keputusan ada di §2 (tabel DR) — kalau ingin tahu "kenapa X begini", cari ID-nya di sana.

**Untuk AI agents (implementasi/QA):**
- Semua keputusan **terkunci** di §2 (registry DR). Jangan ganti keputusan; jika terpaksa, tandai sebagai usulan, bukan perubahan.
- Spesifikasi kerja: §7 (fitur F1–F10) + §9 (model data) + §10 (kontrak API).
- Urutan pengerjaan: §12 (milestone M0–M5). Kriteria selesai tiap fase bersifat wajib.
- Kontrak API device (§10.1) dan firmware (§10.2) **tidak boleh diubah** tanpa keputusan owner baru.
- Kata "MVP" pada dokumen ini = rilis SaaS awal (milestone M5 selesai).

**Registry ID:** `DR-xx` keputusan · `G-xx` tujuan terukur · `NG-xx` non-goal · `F-xx` fitur · `M-xx` milestone · `R-xx` risiko · `A-xx` asumsi aktif.

---

## 1. Ringkasan Eksekutif

PolarBear adalah gateway + dashboard untuk memantau dan mengontrol inverter hybrid/off-grid secara real-time, dibangun sebagai **pengganti cloud pabrikan** yang lambat (perubahan setting bisa menunggu beberapa menit) dan terkunci satu brand.

Owner menjual **perangkat gateway (ESP32 + RS485)** yang dikemas dengan **langganan cloud per perangkat**. Client hanya melihat device miliknya, bisa mengubah setting inverter real-time, menautkan bot Telegram miliknya, mengatur lokasi cuaca, dan melihat **laporan konsumsi + penghitung hemat listrik** yang ditafsirkan sesuai cuaca.

Dua keputusan arsitektur terpenting:

1. **Firmware ESP32 generik + profil register map di server.** Perangkat hanya mengirim register mentah dan mengeksekusi perintah write. Semua penerjemahan (decode, label, rentang aman) dilakukan server lewat profil per brand/model (file JSON). Menambah brand baru = menambah profil di server, **tanpa flash ulang firmware** (G-4).
2. **Multi-tenant dengan langganan per perangkat.** Setiap device punya token unik, pemilik, dan masa berlaku. Server menolak data device yang paketnya habis (HTTP 402).

Teknologi (DR s/d detail §8): server **Rust (Axum + SQLx)**, database **PostgreSQL + TimescaleDB** (satu database untuk relasional + time-series), firmware **tetap MicroPython**, dashboard HTML/JS statis dengan toggle bahasa ID/EN.

---

## 2. Registry Keputusan (Decision Registry)

Semua keputusan final. Kolom "Sumber": **Owner** = keputusan owner langsung; **AI** = diputuskan asisten atas delegasi owner ("putuskan sendiri dengan pilihan terbaik", 2 Des 2026); **Analisis** = keputusan hasil wawancara + analisis kode v1.5 yang dikonfirmasi owner.

### 2.1 Blok A — Keputusan awal (sesi wawancara)

| ID | Topik | Keputusan |
|---|---|---|
| DR-01 | Firmware | Mentah penuh: ESP32 dump register, decode di server via profil (Owner) |
| DR-02 | Paket habis | Tolak ingest (HTTP 402) + sembunyikan device dari dashboard client; tetap terlihat di panel admin (Owner) |
| DR-03 | Paket & perpanjangan | Manual via panel admin; pembayaran di luar aplikasi (Owner) |
| DR-04 | Telegram | Bot milik tiap client (token sendiri di dashboard, tombol uji kirim) (Owner) |
| DR-05 | Cuaca | Dasar: hari ini/besok via Open-Meteo, tanpa API key (Owner) |
| DR-06 | Skala & akses | < 10 client; VPS + domain + HTTPS sejak awal (Owner) |
| DR-07 | Kontrol client | Bebas: setting per device sesuai profil, dengan audit log (Owner) |
| DR-08 | Auto-SOC | **Dihapus** — tidak ada fitur otomatisasi di rilis ini (Owner) |
| DR-09 | Nama produk | PolarBear (Owner) |

### 2.2 Blok B — Jawaban asumsi owner (A1–A6)

| ID | Topik | Keputusan |
|---|---|---|
| DR-10 | (A1) Satuan langganan | 1 device = 1 gateway = 1 inverter; langganan per device (Owner) |
| DR-11 | (A2) Profil register | File JSON di repo untuk MVP, bukan editor UI (Owner) |
| DR-12 | (A3) Pembayaran | Di luar aplikasi; durasi ditentukan admin per device (Owner) |
| DR-13 | (A4) Satu aplikasi | Dashboard client & panel admin satu aplikasi; `/admin` dijaga role (Owner) |
| DR-14 | (A5) Bahasa UI | Indonesia default + **toggle English** — detail implementasi di DR-27 (Owner) |
| DR-15 | (A6) Pembuat user | Hanya admin yang dapat membuat user; tidak ada self-register (Owner) |

### 2.3 Blok C — Jawaban pertanyaan terbuka (O1–O6)

| ID | Topik | Keputusan |
|---|---|---|
| DR-16 | (O1) Register map Deye SUN-6.6K-OG03LP1-EU-AM2 | Owner meminta dicarikan. Hasil: manual resmi seri OG AM2 ada di situs Deye; register map lengkap komunitas baru untuk seri hybrid SG. Rencana: (1) minta dokumen protokol resmi ke support Deye; (2) sambil menunggu, ESP32 scan register **read-only** lalu cocokkan dengan LCD; (3) profil Deye = monitoring-only (Owner + AI) |
| DR-17 | (O2) SPF 6000 Plus | Sudah ter-setup di lokasi; tinggal pasang gateway. Uji baca dulu, write diaktifkan bertahap setelah cocok dengan LCD (Owner) |
| DR-18 | (O3) Durasi paket | Pilihan cepat **1 / 3 / 6 / 12 bulan** + input manual bebas hari/bulan (mis. 90 hari, 85 hari) (Owner) |
| DR-19 | (O4) Reminder | Ya — pengingat kadaluarsa otomatis H-7 dan H-1 ke admin (banner admin + Telegram admin) (Owner) |
| DR-20 | (O5) Provisioning | Portal WiFi AP: client **hanya** isi SSID + password WiFi; URL server & token diisi **owner** (field terkunci PIN admin); client tidak pernah melihat token (Owner) |
| DR-21 | (O6) Laporan energi | Ya — laporan per bulan & per sumber (PV, charge PLN, discharge baterai, discharge AC) (Owner) |

### 2.4 Blok D — Keputusan hasil delegasi (diputuskan AI, 2 Des 2026)

| ID | Topik | Keputusan | Alasan singkat |
|---|---|---|---|
| DR-22 | Rumus F10 (hemat) | **Profile-driven:** jika profil punya field `bat_chr_today` (charge baterai total) → `hemat_kwh = epv_kwh + batdis_kwh − chgbat_kwh` (menghindari hitung ganda PV→baterai→beban); jika tidak ada → fallback `hemat_kwh = epv_kwh + batdis_kwh − acchr_kwh` + catatan metode di UI. Nilai di-floorkan ke 0 untuk tampilan "hemat" (biaya charge PLN tetap terlihat di laporan per sumber). `hemat_rp` dihitung saat tampil dari `hemat_kwh` tersimpan × tarif saat itu. Semantik register charge diverifikasi saat M1 dengan data nyata | Satu aturan yang bisa dieksekusi agent tanpa menunggu keputusan baru; aman terhadap dua kemungkinan semantik register |
| DR-23 | Set grafik & rentang | **Grafik daya (W):** 24 jam (bucket 15 menit, dari raw readings) / 7 hari (1 jam, `readings_hourly`) / 30 hari (harian). **Grafik energi & hemat (kWh/Rp):** harian (7/30 hari) & bulanan (12 bulan) dari `daily_energy`. **Default tab: 24 jam** | 24 jam adalah pertanyaan paling sering ("sekarang sedang apa"); daily_energy lebih akurat untuk energi daripada integral daya |
| DR-24 | UI kontrol (F5) | Dua seksi: **"Sering Dipakai"** (Prioritas Output, Sumber Charge, Jam Mulai PLN, Buzzer) dan **"Lanjutan (berisiko)"** untuk semua setting `danger: true` — wajib modal konfirmasi yang menampilkan nilai lama/baru + peringatan. Rate limit server: maks 1 command per device per 10 detik | Mencegah client salah ubah charge ampere/voltase tanpa sadar; read-back tetap wajib |
| DR-25 | Onboarding admin (F1) | **Wizard 4 langkah** di panel admin: (1) buat/pilih user → (2) pilih profil register → (3) generate token (tampil 1x + tombol salin) → (4) set masa berlaku (preset DR-18) → ringkasan. Semua langkah otomatis masuk audit | Menurunkan onboarding ke < 30 menit (G-3) dan menghilangkan langkah terlupakan |
| DR-26 | Tarif listrik | **Flat per user** (Rp/kWh), default **Rp 1.444,70** (tarif PLN 1300–2200 VA) — client dapat mengubah. Tarif bertingkat per daya / jam sony (TT/TR) → **backlog pasca-MVP** | Flat sudah cukup untuk nilai MVP hemat; bertingkat menambah kompleksitas tanpa nilai awal |
| DR-27 | i18n (F9) | Kamus teks tunggal `static/i18n/{id,en}.json`; default Indonesia; toggle di header; preferensi disimpan per user (localStorage sebelum login). Cakupan: seluruh UI dashboard + panel admin + **template event Telegram** (kunci `event.fault`, `event.warning`, `event.offline` tersedia dua bahasa) | Client berbahasa Inggris tetap terlayani; biaya kecil sejak awal jauh lebih murah daripada retrofit |
| DR-28 | Polling holding register | Setiap **20 siklus (±60 detik)** — input register tetap tiap 3 detik | Holding berisi nilai setting yang jarang berubah; hemat bandwidth & CPU ESP32 |
| DR-29 | Masa berlaku sesi | 7 hari **sliding** (diperpanjang otomatis tiap aktivitas), disimpan di DB, bertahan restart server | Keseimbangan keamanan vs kenyamanan untuk skala kecil |
| DR-30 | Kebijakan login | Password minimum 8 karakter; rate limit 5 gagal / 5 menit per username+IP → lockout 15 menit; hash **Argon2id** | Memenuhi persyaratan keamanan §11 dengan angka yang pasti (tidak lagi "mis.") |
| DR-31 | Backup | `pg_dump` harian otomatis, disimpan **7 versi**, + snapshot di luar VPS (opsional owner) | DB tunggal = titik gagal tunggal; 7 versi menangkap kerusakan yang baru ketahuan belakangan |
| DR-32 | Format token device | `pb_` + 32 karakter base62 acuan kripto; disimpan sebagai **SHA-256**; tampil satu kali saat generate | Format eksplisit + prefix memudahkan deteksi di log; hash-only di DB |
| DR-33 | Timezone agregasi | **Asia/Jakarta (WIB)** sistem-wide untuk MVP: rollover `daily_energy` 23:59:50 WIB, grafik harian, reminder. Per-user timezone → backlog | Semua client awal di Indonesia; inverter sendiri menghitung "today" berdasarkan jam lokasinya |

### 2.5 Asumsi aktif

| ID | Asumsi |
|---|---|
| A-01 | Semua client awal berada di zona waktu WIB (dipakai DR-33) |
| A-02 | Tarif flat dianggap cukup mewakili untuk MVP (DR-26); deviasi dicatat via tarif manual per user |
| A-03 | Register energi "today" inverter di-reset oleh inverter sendiri pada rollover jam lokal — job snapshot server tidak bertanggung jawab menghitung ulang dari daya |
| A-04 | Open-Meteo gratis cukup untuk skala < 10 client; dicek ulang lisensinya saat komersial besar |

---

## 3. Tujuan Terukur (G) & Kriteria Sukses Produk

| ID | Tujuan | Target |
|---|---|---|
| G-1 | Perubahan setting terverifikasi (read-back) end-to-end | < 10 detik |
| G-2 | Data baru tampil di dashboard sejak ingest | < 5 detik |
| G-3 | Onboarding 1 client baru (user + device + data masuk) | < 30 menit kerja admin |
| G-4 | Menambah brand/model baru | Hanya via profil di server, tanpa sentuh firmware (target ≤ 1 hari kerja per model, dengan syarat register map tersedia) |
| G-5 | Kapasitas awal | ≤ 10 client / ≤ 30 device pada satu server tunggal |

Kriteria sukses produk (dipakai sebagai definisi "berhasil" setelah M5):
- Owner mendaftarkan client baru end-to-end < 30 menit (G-3).
- Perubahan setting client terverifikasi < 10 detik (vs beberapa menit di cloud pabrikan) (G-1).
- Menambah model inverter baru tidak menyentuh firmware sama sekali (G-4).
- **Nol kejadian** client melihat data milik client lain.
- Device kadaluarsa berhenti otomatis tanpa intervensi manual di server.
- Client bisa menjawab "berapa rupiah saya hemat bulan ini dibanding bulan lalu" langsung dari dashboard (F-10).

---

## 4. Non-Goals (bukan MVP)

| ID | Non-goal | Catatan |
|---|---|---|
| NG-01 | Payment gateway otomatis (Midtrans/Xendit) | Paket dikelola manual oleh admin |
| NG-02 | Aplikasi mobile native | Dashboard responsif/PWA cukup |
| NG-03 | Rule engine "JIKA-MAKA" | Tidak ada otomatisasi di rilis ini (terkait DR-08) |
| NG-04 | Multi-admin / role granular | Hanya 1 admin (owner) |
| NG-05 | Kontrol (write) ke Deye | Monitoring saja sampai protokol tervalidasi (DR-16) |
| NG-06 | Self-register client | Akun dibuat admin (DR-15) |
| NG-07 | Tarif listrik bertingkat / jam sony | Backlog pasca-MVP (DR-26) |
| NG-08 | Per-user timezone | Backlog pasca-MVP (DR-33) |
| NG-09 | Rust di ESP32 | Firmware tetap MicroPython — permanen, bukan backlog |

---

## 5. Pengguna & Peran

| Peran | Deskripsi | Kemampuan |
|---|---|---|
| **Admin (owner)** | Pemilik produk | Kelola user, device, profil register map, paket/perpanjangan; terima reminder kadaluarsa; lihat semua data & audit global; onboarding client via wizard |
| **Client** | Pembeli gateway | Login dan melihat **hanya device miliknya**; monitoring real-time; kontrol setting sesuai profil (dua seksi, DR-24); bot Telegram sendiri; lokasi cuaca sendiri; hitungan hemat + laporan bulanan per sumber; set tarif sendiri; pilih bahasa ID/EN; unduh CSV; lihat audit miliknya |
| **Perangkat (ESP32)** | Aktor non-manusia | Autentikasi token unik per device (DR-32); kirim dump register mentah; eksekusi write + read-back; portal provisioning (DR-20) |

---

## 6. Alur Bisnis Inti (siklus hidup client)

1. Client membeli gateway (ESP32 + RS485, sudah di-flash firmware generik).
2. **Admin** menjalankan wizard onboarding (DR-25): buat/pilih user → pilih profil register → generate token (tampil 1x) → set masa berlaku (preset DR-18).
3. Admin mengisi **URL server + token** di portal provisioning device (PIN admin, DR-20), lalu device dikirim. Client cukup melakukan wiring ke inverter dan mengisi **SSID + password WiFi** lewat portal yang sama.
4. Data mengalir; client login dashboard dan hanya melihat device yang terdaftar atas namanya.
5. Client mengatur bot Telegram, lokasi cuaca, tarif listrik, dan bahasa UI-nya sendiri.
6. Admin memantau masa berlaku (reminder H-7/H-1 otomatis, DR-19) dan memperpanjang saat pembayaran diterima (manual, DR-03).
7. Paket habis → server menolak data (402), device hilang dari dashboard client → setelah diperpanjang, data mengalir kembali tanpa reboot device.

---

## 7. Fitur & Kriteria Penerimaan

### F-1 — Panel Admin (route `/admin`, dijaga role)
- CRUD user: buat, edit, nonaktifkan, reset password (password min 8 karakter, DR-30).
- **Wizard onboarding 4 langkah** (DR-25): user → profil → token (tampil 1x + salin) → masa berlaku (preset 1/3/6/12 bulan + input manual bebas, DR-18) → ringkasan.
- Perpanjang paket: durasi ditambahkan dari tanggal kadaluarsa; daftar device berstatus: aktif / kadaluarsa / belum pernah online / offline, dengan sisa hari.
- **Pengingat kadaluarsa otomatis** (DR-19): cek harian, notifikasi H-7 & H-1 via banner panel admin + Telegram admin.
- Kelola profil: file JSON di repo untuk MVP (DR-11), editor UI ditunda.
- Audit global lintas device dengan filter (default limit 50 baris/halaman, maks 500).

**Kriteria penerimaan:** semua aksi admin terekam audit; token tidak pernah tampil lagi setelah dibuat; daftar kadaluarsa menampilkan sisa hari; wizard tidak bisa lanjut langkah tanpa melengkapi langkah sebelumnya.

### F-2 — Multi-User & Isolasi Data
- Login per user; password Argon2id (DR-30); sesi cookie di DB, 7 hari sliding (DR-29).
- Semua endpoint data user-scoped: user hanya melihat device miliknya; admin melihat semua + filter.

**Kriteria penerimaan:** user A tidak bisa mengakses data/setting/histori device milik user B (diuji negatif **per endpoint**, hasil uji dilampirkan di CI); tidak ada endpoint tanpa scoping yang tersisa.

### F-3 — Perangkat & Token Unik
- Token format `pb_` + 32 karakter base62 (DR-32), dikirim di header `X-Device-Token` pada setiap ingest; disimpan SHA-256; dapat di-revoke/regenerate dari panel admin.
- 1 device = 1 gateway = 1 inverter = 1 langganan (DR-10).
- **Portal provisioning** (DR-20): ESP32 membuka hotspot + captive portal; client hanya mengisi SSID & password WiFi (yang ada internet); field URL server + token hanya bisa diisi/ubah setelah **PIN admin** — client tidak pernah melihat token. Konfigurasi tersimpan di NVS.

**Kriteria penerimaan:** ingest tanpa token / token salah → 401; token revoked → 401 meski paket aktif; tanpa PIN admin, portal tidak menampilkan atau mengubah token; token tidak pernah muncul di log server dalam bentuk utuh.

### F-4 — Firmware Generik + Profil Register Map (fitur inti)
- Firmware **tanpa decode**: polling Modbus input register 0–89 tiap siklus 3 detik, holding 0–44 tiap 20 siklus ±60 detik (DR-28); mengirim array mentah + metadata (`ok`, `slave`, error, timestamp). Ukuran payload ±1–2 KB per 3 detik.
- Profil per brand/model (file JSON, format PRD lama §9 tetap dipakai): daftar field bacaan (alamat, fungsi, tipe u16/s16/u32/s32, scale, unit, label) + daftar register writable (reg, tipe, min, max, scale, enum, flag `danger`).
- Profil awal: **Growatt SPF 5000 ES** (dimigrasi penuh dari v1.5) → **SPF 6000 Plus** (kloning; rentang write diverifikasi dari manual/LCD sebelum aktif — DR-17) → **Deye SUN-6.6K** (monitoring-only, `write: []`, menunggu protokol resmi — DR-16).
- Saat HTTP 402: kosongkan offline buffer, backoff panjang (coba ulang ±1 jam). Watchdog, auto-reconnect WiFi, offline buffer tetap dipertahankan.

**Kriteria penerimaan:** decode raw identik dengan v1.5 pada device yang sama (parity fixtures di CI + uji paralel 7 hari); menambah field baru cukup edit profil JSON, firmware tidak disentuh.

### F-5 — Kontrol Setting Generik
- UI dibangun otomatis dari profil writable, **dua seksi** (DR-24): "Sering Dipakai" dan "Lanjutan (berisiko)" (semua `danger: true`).
- Validasi rentang di server (sumber: profil); antrean per device; **maks 1 command per device per 10 detik** (DR-24); read-back FC3 3x di ESP32; audit old/new/status per device.
- Setting `danger` wajib modal konfirmasi yang menampilkan nilai lama + baru + peringatan.

**Kriteria penerimaan:** nilai di luar rentang profil ditolak server; G-1 (< 10 detik) tercapai pada setting non-danger; audit mencatat old/new/status untuk semua device milik semua user.

### F-6 — Langganan Per Perangkat (manual)
- Field: `expires_at`, status (aktif / kadaluarsa / dinonaktifkan), riwayat perpanjangan.
- Ingest device kadaluarsa → **HTTP 402** + alasan; firmware merespons sesuai F-4.
- Device kadaluarsa hilang dari dashboard client; admin melihat daftar kadaluarsa + reminder H-7/H-1 (DR-19).
- Perpanjangan manual oleh admin (DR-03, DR-18); pembayaran di luar aplikasi.

**Kriteria penerimaan:** device melewati `expires_at` otomatis berstatus kadaluarsa **tanpa restart server**; setelah diperpanjang data masuk kembali tanpa reboot device.

### F-7 — Telegram Per User
- Client mengisi bot token (via @BotFather) + chat id di dashboard; tombol **"Uji Kirim"**.
- Event: fault inverter (dengan kode), warning, device offline. Template event ada di kamus i18n dua bahasa (DR-27) dengan placeholder `{device_label}`, `{kode}`, `{waktu}`.
- Rate limit anti-spam: dedup per jenis event, default 5 menit.

**Kriteria penerimaan:** hanya bot milik user tersebut menerima event dari device miliknya; token tidak ditampilkan utuh lagi setelah disimpan; API Telegram gagal tidak membuat dashboard error (ditandai "gagal kirim" di log notifikasi).

### F-8 — Cuaca Per User
- Client mengatur lokasi (nama kota → geocoding Open-Meteo); panel **hari ini & besok**: suhu min/maks, tutupan awan, presipitasi, angin; cache ±1 jam per lokasi.
- Data tutupan awan dipakai F-10 (sinkron hemat).
- Open-Meteo gratis tanpa API key (A-04).

**Kriteria penerimaan:** tiap user punya lokasi sendiri dan tidak saling mengganggu; API cuaca gagal → panel menampilkan data terakhir + waktu update, dashboard tidak error.

### F-9 — Dashboard Client
- Monitoring real-time per device (PV, baterai, beban, PLN, suhu, fault, status sistem) + dropdown device miliknya.
- **Grafik sesuai DR-23:** daya 24J (bucket 15 menit) / 7H (1 jam) / 30H (harian); energi & hemat harian (7/30 hari) & bulanan (12 bulan). Default tab 24 jam.
- **Info konsumsi/energi:** kWh hari ini per sumber dari `daily_energy` (`epv1/epv2_today`, `acchr_kwh_today`, `bat_dis_kwh_today`, `acdis_kwh_today`).
- **Laporan bulanan & per sumber** (DR-21): rekap bulan berjalan + bulan sebelumnya per sumber (PV, charge PLN, discharge baterai, discharge AC), tabel + grafik + unduh CSV.
- Unduh CSV; audit log milik client; **toggle bahasa ID/EN** (DR-14, DR-27); layout responsif 360 px.

**Kriteria penerimaan:** semua angka real-time ter-update < 5 detik (G-2); di layar 360 px tanpa scroll horizontal; ganti bahasa langsung berlaku tanpa reload halaman.

### F-10 — Penghitung Hemat Listrik (sinkron cuaca)
- **Rumus** (DR-22, profile-driven): primary `hemat_kwh = epv_kwh + batdis_kwh − chgbat_kwh` jika profil punya `bat_chr_today`; fallback `epv_kwh + batdis_kwh − acchr_kwh` + catatan metode. Floor 0 untuk tampilan. `hemat_rp = hemat_kwh × tarif` dihitung saat tampil.
- **Tarif flat per user** (DR-26): default Rp 1.444,70/kWh, diubah oleh client; `hemat_kwh` disimpan per hari, sehingga ganti tarif berlaku juga untuk histori.
- **Tampilan:** hemat hari ini, kemarin, **estimasi akhir hari** (proyeksi dari pola jam PV 7 hari terakhir), bulan berjalan, bulan lalu.
- **Sinkron cuaca:** label Cerah (tutupan awan < 30%), Mendung/berawan (30–70%), Hujan/gelap (> 70%); interpretasi otomatis ("Hemat hari ini lebih rendah karena mendung") + baris pembanding **"estimasi hemat jika cerah"** = median kWh PV 14 hari terakhir pada hari cerah × tarif.
- **Chart pembanding:** batang harian (hari ini vs kemarin vs rata-rata 7 hari), batang bulanan (bulan ini vs bulan lalu + tren per hari), kontribusi per sumber (PV / baterai).

**Kriteria penerimaan:** angka hemat muncul otomatis begitu data harian masuk; ganti tarif → angka Rp berubah termasuk histori; API cuaca gagal → panel hemat tetap tampil tanpa label cuaca; chart terbaca di layar HP.

---

## 8. Arsitektur & Stack

```
[Inverter Growatt/Deye] --RS485/Modbus--> [ESP32 firmware generik (MicroPython) + token per device]
          |
          | POST /api/ingest  (header X-Device-Token, dump register mentah)
          v
+---------------------------- Rust API Server (Axum) ----------------------------+
| auth (user/admin/device-token)   --> penyaringan & role                        |
| ingest + decoder profil          --> state real-time + readings                |
| notify (Telegram per user)       weather (Open-Meteo, cache per user)          |
| savings + reports                panel admin /admin   dashboard client /       |
+--------------------------------------------------------------------------------+
          |
          v
[PostgreSQL 16 + TimescaleDB]  (hypertable readings, kompresi 7 hari, retensi raw 30 hari,
                                continuous aggregate per jam, daily_energy permanen)
```

### 8.1 Stack (crate Rust terpilih)

| Kebutuhan | Crate | Catatan |
|---|---|---|
| HTTP framework | `axum` + `tokio` | Satu ekosistem async |
| Database | `sqlx` (`postgres`, `runtime-tokio`) | Query type-checked saat kompilasi + migrasi skema |
| Serialisasi | `serde`, `serde_json` | Profil JSON & payload |
| Password hash | `argon2` | Argon2id |
| HTTP client | `reqwest` (`json`) | Telegram Bot API + Open-Meteo |
| Rate limit | `tower-governor` | Login & endpoint publik |
| Static files | `tower-http` (`ServeDir`, `TraceLayer`) | Dashboard & login |
| Logging | `tracing` + `tracing-subscriber` | Terstruktur |
| Job internal | `tokio::time::interval` | Snapshot `daily_energy`, reminder H-7/H-1 |
| Config | `dotenvy` | Kredensial via env |

Tanpa Redis. Modul server: `auth, devices, profiles, ingest, commands, admin, notify, weather, savings, reports, jobs` + static dashboard. Docker Compose: `db` (timescaledb:pg16) + `app` (build multi-stage Rust) + `caddy`. CI: `cargo test` + `cargo clippy -D warnings` + `sqlx migrate run` di DB test + parity fixtures.

### 8.2 Kebijakan TimescaleDB (wajib dibuat di migrasi awal)

- `readings` = hypertable, chunk 1 hari; kompresi native setelah 7 hari (`compress_segmentby = 'device_id'`); retention policy raw 30 hari.
- `readings_hourly` = continuous aggregate (avg/max per jam per device), refresh tiap 30 menit.
- `daily_energy` = tabel biasa, permanen; diisi snapshot register energi oleh job rollover 23:59:50 WIB (DR-33, A-03).
- Grafik daya baca dari `readings_hourly`/raw; grafik energi & hemat baca dari `daily_energy` (DR-23).

---

## 9. Model Data

Tabel relasional (kolom inti; target PostgreSQL + TimescaleDB — struktur tidak berubah karena ganti bahasa server):

| Tabel | Kolom inti |
|---|---|
| `users` | id, username, password_hash (argon2id), role, language (id/en), is_active, created_at |
| `devices` | id, token_hash, user_id, profile_id, label, activated_at, expires_at, is_active, last_seen |
| `register_profiles` | id, name, brand, model, version — isi profil = file JSON di repo (`profiles/*.json`) |
| `commands` | id, device_id, reg, value, old_raw, status, detail, created_at, sent_at |
| `readings` | **hypertable** — device_id, ts, pv_w, load_w, bat_v, soc, bat_w, grid_v, inv_temp, fault + field energi |
| `readings_hourly` | continuous aggregate per jam (avg/max) |
| `daily_energy` | device_id, date, epv_kwh, acchr_kwh, batdis_kwh, acdis_kwh, hemat_kwh (permanen) |
| `telegram_cfg` | user_id, bot_token, chat_id, events, updated_at |
| `weather_cfg` | user_id, lat, lon, label, updated_at |
| `savings_cfg` | user_id, tarif_rp_per_kwh, updated_at |
| `audit` | device_id, ts, actor (user/admin), reg, label, old, new, status, detail — insert-only |
| `sessions` | id, user_id, expires_at, created_at, last_seen (7 hari sliding, DR-29) |

---

## 10. Kontrak API

### 10.1 Device API — **TERKUNCI** (tidak boleh diubah tanpa keputusan owner)
- `POST /api/ingest` — header `X-Device-Token`; body `{"ok": bool, "slave": int, "input_raw": [90 int], "holding_raw": [45 int], "error": str|null}`; respons 200 / 401 (token) / 402 (paket habis).
- Server → device: `{"id": int, "reg": int, "value": int}`; ESP32 eksekusi FC6, tunggu, read-back FC3 3x, laporkan hasil.
- 402 → ESP32 kosongkan offline buffer + backoff ±1 jam.

### 10.2 API dashboard & admin (user-scoped; endpoint lama v1.5 dipertahankan)
- `/api/devices`, `/api/latest`, `/api/history`, `/api/settings`, `/api/commands`, `/api/export` — kini user-scoped.
- `/api/admin/users`, `/api/admin/devices` (CRUD, generate token, renew), `/api/admin/audit`.
- `/api/telegram` (simpan config + uji kirim), `/api/weather` (set lokasi + ambil prakiraan), `/api/savings` (ringkasan hemat + tarif), `/api/reports/monthly` (laporan bulanan per sumber).
- Endpoint `/api/automation` **dihapus** bersama Auto-SOC (DR-08).
- Pagination default: limit 50, maks 500 baris per halaman.
- Dashboard `dashboard.html`/`login.html` dari v1.5 dilayani Rust sebagai static selama transisi; rebuild UI menyusul setelah diskusi design.

---

## 11. Keamanan (wajib sebelum publik)

- Password Argon2id, minimum 8 karakter; lockout login 15 menit setelah 5 gagal / 5 menit (DR-30).
- Token device disimpan SHA-256, tampil satu kali (DR-32); portal provisioning terkunci PIN admin (DR-20).
- HTTPS wajib via Caddy (domain + Let's Encrypt).
- Rate limit login & endpoint publik (`tower-governor`); sesi di DB 7 hari sliding (DR-29).
- Isolasi data: semua query user-scoped; endpoint admin dijaga role; uji negatif per endpoint di CI.
- `audit` insert-only; backup `pg_dump` harian, simpan 7 versi (DR-31).

## 11a. Skala & Retensi

- 3 detik per reading → ±28.800 baris/hari/device; 30 device ≈ 864.000 baris/hari; raw 30 hari ≈ 26 juta baris — terkendali via kompresi + retention policy.
- SQLite → PostgreSQL porting (data v1.5) dilakukan sekali di M0 dengan script `port_sqlite_to_pg.py`; baris rusak/gap dilewati dan dilaporkan.

---

## 12. Milestone (urutan pengerjaan wajib)

| ID | Fase | Isi | Selesai bila |
|---|---|---|---|
| M-0 | Scaffold & infra | Proyek Rust (Axum+SQLx) + Docker Compose (db/app/caddy); migrasi skema awal; port data SQLite v1.5; CI (test+clippy+parity fixtures); `/health` | Health hijau, DB terhubung, data lama terbaca |
| M-1 | Fondasi profil | Modul profiles+ingest+decoder; firmware raw v2; payload legacy diterima; deploy paralel samping v1.5 (device milik sendiri); verifikasi semantik register charge (input DR-22) | Decode raw identik dengan v1.5 (fixtures + paralel 7 hari) |
| M-2 | Multi-tenant | auth (argon2, sesi DB), admin dasar, token per device, scoping semua endpoint | Uji negatif isolasi lolos semua |
| M-3 | Langganan | `expires_at`, 402, daftar kadaluarsa, preset DR-18, reminder H-7/H-1 | Device kadaluarsa berhenti & aktif lagi tanpa reboot |
| M-4 | Telegram+Cuaca+Energi+Hemat | notify, weather, savings, reports; snapshot `daily_energy`; i18n kamus ID/EN | Alert sampai bot pemilik; panel cuaca & hemat tidak membuat dashboard error |
| M-5 | Hardening & cut-over | HTTPS/Caddy, rate limit, backup, portal provisioning, cut-over dari v1.5 (parity 7 hari bersih → route pindah; rollback ≤ 5 menit via portal); onboarding device pertama client (SPF 6000 Plus — sudah ter-setup, DR-17) | G-1 s/d G-5 tercapai; v1.5 berhenti dengan aman |

---

## 13. Risiko & Mitigasi

| ID | Risiko | Dampak | Mitigasi |
|---|---|---|---|
| R-01 | Register map Deye OG tidak tersedia | Monitoring Deye mundur | Minta protokol resmi ke support Deye; scan read-only + cocokkan LCD sambil menunggu (DR-16) |
| R-02 | Rentang parameter SPF 6000 Plus beda dari 5000 ES | Write di luar rentang aman | Profil terpisah; verifikasi manual/LCD sebelum write aktif (DR-17) |
| R-03 | Server publik jadi target serangan | Data client bocor | Argon2id, token hash, HTTPS, rate limit, uji scoping, backup harian |
| R-04 | Volume readings membesar | DB bengkak, lambat | Kompresi 7 hari + retensi raw 30 hari + `daily_energy` permanen |
| R-05 | Masa transisi firmware (payload decode lama) | Decoder bingung | Server menerima dua format (legacy & raw) selama transisi |
| R-06 | Client melihat/mengubah token di portal | Token bocor | Field token & URL terkunci PIN admin; token tak pernah ditampilkan (DR-20) |
| R-07 | Angka hemat melenceng (efisiensi baterai, semantik register) | Client merasa tidak akurat | Rumus profile-driven + catatan metode; verifikasi M1; validasi silang tagihan PLN saat pilot (DR-22) |
| R-08 | Kurva belajar Rust | Fase molor | Vertical slice kecil (M0–M1), crate mainstream, CI sejak hari pertama; buffer estimasi 30–50% |
| R-09 | Parity decode beda tipis (scale/rounding/signed) | Angka dashboard beda dari v1.5 | Fixtures dari dump asli + uji paralel 7 hari; selisih terkecil dianalisis sebelum cut-over |
| R-10 | Data lama v1.5 gap/rusak | Histori bolong | Port hanya baris valid; gap didokumentasikan; laporan mulai bersih dari cut-over |

---

## 14. Glosarium

| Istilah | Definisi |
|---|---|
| Inverter hybrid/off-grid | Perangkat yang mengubah DC (PV/baterai) menjadi AC; hybrid bisa tersambung PLN, off-grid tidak |
| PV | Photovoltaic — panel surya |
| SOC | State of Charge — persentase pengisian baterai |
| Modbus FC3 / FC6 | Function code 3 = baca holding register; FC6 = tulis satu register |
| Input/holding register | Dua bank register Modbus: input = bacaan sensor/status; holding = parameter setting |
| Profil register map | File JSON yang menjelaskan alamat, tipe, skala, label register suatu brand/model inverter |
| Ingest | Proses device mengirim data register ke server |
| Read-back | Membaca ulang register setelah write untuk memastikan nilai benar-benar berubah |
| Hypertable | Tabel TimescaleDB yang otomatis dipartisi berdasarkan waktu |
| Continuous aggregate | Materialized view TimescaleDB yang di-refresh otomatis (di sini: rata-rata per jam) |
| Portal provisioning | Halaman konfigurasi WiFi AP yang dibuka ESP32 saat belum tersambung internet |
| Tenant | Satu client (pemilik device) yang datanya terisolasi dari client lain |
| i18n | Internationalization — dukungan dua bahasa lewat kamus teks |
| Cut-over | Momen perpindahan trafik dari server lama (v1.5) ke server baru (Rust) |

---

## 15. Riwayat Dokumen

| Versi | Tanggal | Perubahan |
|---|---|---|
| PRD v1.0 | 2 Des 2026 | Draft awal dari wawancara + analisis kode v1.5 |
| PRD v1.1 | 2 Des 2026 | Jawaban A1–A6 & O1–O6; Auto-SOC dihapus; fitur F10 hemat listrik |
| PRD v1.2 + Rencana Migrasi v1.0 | 2 Des 2026 | Stack Rust + PostgreSQL/TimescaleDB; fase M0–M5; firmware tetap MicroPython |
| **v2.0-master** | **2 Des 2026** | **Dokumen ini** — 6 keputusan delegasi (DR-22 s/d DR-27) + default teknis (DR-28 s/d DR-33) dikunci; konsolidasi jadi sumber kebenaran tunggal untuk manusia & AI agents |
