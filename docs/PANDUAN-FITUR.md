# Panduan Memakai Fitur Baru v1.1 (PolarBear)

> Dokumen ini adalah **buku panduan pemakaian** untuk 12 fitur yang sudah diimplementasikan
> dari `FEATURE-PLAN.md`. Ditulis untuk kamu (pemilik) dan tim support — bahasa sehari-hari,
> langkah klik demi klik. Untuk daftar endpoint teknis lihat `docs/API.md`.

---

## Peta Menu Baru

**Halaman user (client):**

| Menu | Isi |
|---|---|
| Perbandingan (B4) | Grafik dua garis bulan ini vs bulan lalu + kartu naik/turun + 5 hari terbaik/terlemah |
| Progres (B2) | Streak, target hemat, kalender 30 hari, lencana |
| Integrasi (B1/C1/C3/C4/B3) | 4 tab: Telegram · Notifikasi Pintar · Share Link · API & Webhook |
| Laporan → tombol **Cetak PDF** (B1) | Halaman A4 yang dicetak/simpan jadi PDF lewat menu cetak browser |

**Panel admin (`/admin`):**

| Tab | Isi |
|---|---|
| Dashboard Bisnis (A1) | MRR, pertumbuhan, device aktif/habis, langganan habis-7-hari, grafik 12 bulan |
| Kupon (A2) | Buat kode promo, terapkan ke device, riwayat pemakaian |
| Broadcast (A3) | Tulis pengumuman → pilih target → kirim ke Telegram semua user terpilih |
| Bantuan User (A4) | Cari user, reset password (sekali-lihat), "Lihat akun" (mode bantuan read-only) |

---

## 1. B4 — Perbandingan Bulanan

1. Login sebagai user → menu **Perbandingan**.
2. Pilih device dan bulan (hanya bulan berjalan & lalu yang punya data).
3. Kartu atas menunjukkan PV/Beban/Hemat + persentase naik-turun vs bulan lalu. Klik
   **tampilkan** di salah satu kartu untuk mengganti metrik grafik.
4. Bulan berjalan otomatis dibandingkan **adil** (hanya tanggal yang sudah terjadi di kedua bulan) —
   ada badge "adil: N hari pertama saja".
5. Tabel bawah: 5 hari terbaik & terlemah + cuacanya — berguna menjawab keluhan
   "kok PV turun?" (biasanya cuma cuaca).

## 2. B2 — Progres, Streak & Lencana

1. Menu **Progres** → pilih device.
2. Isi **target hemat bulanan** (mis. 150 kWh) → **Simpan**. Tombol **Otomatis** mengembalikan
   ke nilai wajar otomatis (rata-rata 3 bulan terakhir).
3. Streak = hari beruntun mencapai target harian (target ÷ 30). Hari berjalan yang belum
   mencapai tidak menghukum streak (masih bisa kejar sore hari).
4. Kalender 30 hari: hijau = target tercapai, kuning = ≥80%, abu = tidak.
5. Lencana otomatis: *Sepekan Kokoh* (streak 7), *Bulan Penuh* (streak 30),
   *Hari Seribu kWh* (akumulasi 1.000 kWh hemat), *Juara Fajar* (PV rutin menyala sebelum jam 7),
   *Penembus Target* (target bulan tercapai). Lencana baru = pesan Telegram selamat
   (bila Telegram terhubung). Pengecekan berjalan tiap buka halaman + job harian jam 21:00 WIB.

## 3. B1 — Laporan PDF Bulanan

**Cetak manual (siap kapan pun):**
1. Menu **Laporan** → pilih bulan → tombol **Cetak PDF**.
2. Halaman A4 terbuka → tombol **Cetak / Simpan PDF** → di dialog browser pilih "Save as PDF".

**Kirim otomatis tanggal 1:**
- Job server (tanggal 1 jam 08:05 WIB) menyusun laporan bulan sebelumnya untuk semua device
  yang punya data, lalu mengirim ringkasannya ke Telegram pemilik device (bila terhubung).
- Tabel `report_logs` mencegah kirim dobel.
- Kirim manual: user bisa menekan kirim via `POST /api/report/send` (dipakai UI), atau admin
  menjalankan **Panel Admin → tab apa pun → tidak perlu** — cukup panggil
  `POST /api/admin/jobs/run {"job":"reports"}` untuk memicu ulang (mis. setelah user
  selesai menghubungkan Telegram).

## 4. B3 — Notifikasi Pintar (Telegram)

1. User menghubungkan Telegram (lihat §6) → menu **Integrasi → tab Notifikasi Pintar**.
2. Lima saklar (semua default ON kecuali Selamat Pagi):
   - **Selamat pagi** — prediksi produksi hari ini, 07:30 WIB.
   - **PV turun tidak wajar** — PV hari ini <70% dibanding hari-hari berserupa cuaca (≥10:00 WIB).
   - **Beban malam tidak biasa** — pemakaian 22:00–06:00 naik >25% dari 7 malam sebelumnya.
   - **Baterai sering terkeringkatan** — menembus ambang ≥3× dalam 24 jam.
   - **Kabar bagus** — target harian tercapai (11:00–20:00 WIB).
3. Anti-banjir pesan: setiap jenis maksimal **1 pesan per hari** (persisten di database —
   aman di-restart). Pesan yang gagal terkirim dicoba lagi di jam cek berikutnya.
4. Pemeriksaan berjalan tiap jam (menit ke-10); admin bisa memicu manual:
   `POST /api/admin/jobs/run {"job":"smart"}`.

## 5. A1 — Dashboard Bisnis

1. Login admin → `/admin` → tab **Dashboard Bisnis**.
2. Angka MRR = jumlah `price_rp` semua langganan aktif — **isi harga saat onboarding device**
   (field harga di wizard sudah ada sejak v2) atau ubah lewat Kelola Perangkat.
3. Kartu pertumbuhan membandingkan dengan langganan yang hidup pada bulan lalu.
4. Daftar **habis dalam 7 hari** = daftar tindak lanjut perpanjangan/win-back.
5. Grafik batang 12 bulan = jumlah harga langganan yang hidup di tiap bulan.

## 6. C1 — Hubungkan Telegram + Bot Interaktif

**Sekali setup per user:**
1. User isi **Bot Token** miliknya di menu Pengaturan (dari @BotFather) → aktifkan Telegram.
2. Menu **Integrasi → tab Telegram** → **Buat kode penghubung** → muncul kode `PB-XXXXXX` (berlaku 15 menit).
3. User buka chat bot-nya → kirim `/start PB-XXXXXX` → bot menjawab "Tersambung!".
4. Sejak itu chat menerima semua kabar (fault, offline, laporan, kupon, lencana) dan bisa ditanya:

| Ketik | Jawaban bot |
|---|---|
| `hari ini` | PV/beban/hemat hari berjalan + status + baterai, per device |
| `bulan ini` | total hemat bulan berjalan vs target |
| `streak` | streak + kalender mini 14 hari |
| `langganan` | sisa masa aktif tiap device |
| `status` | online/offline, SoC, daya, suhu, waktu data terakhir |
| `bantuan` | daftar perintah |

5. Bot bekerja dengan **polling** (server menanyakan pesan baru tiap 60 detik) — tidak butuh
   domain HTTPS publik. Untuk uji cepat tanpa Telegram asli, tab Telegram punya tombol
   **Uji jawaban bot** (dry-run perintah lewat `/api/telegram/simulate`).

## 7. C3 — Share Link Baca-Saja

1. Menu **Integrasi → tab Share Link** → pilih device → pilih masa berlaku → **Buat tautan**.
2. Salin URL `https://servermu/share/<token>` → kirim ke keluarga/teknisi/pembeli.
3. Yang dibuka: kartu status hidup (PV, beban, baterai, hemat hari ini, grafik 24 jam),
   segar tiap 30 detik, **tanpa login**, tanpa tombol apa pun selain melihat.
4. Cabut kapan pun: tombol tempel di daftar → tautan langsung mati (HTTP 410).

## 8. C2 — Grup Device

1. Menu **Grup** → ketik nama (mis. "Rumah + Warung") → **Buat**.
2. **Masukkan ke grup** device-device milikmu.
3. Dashboard grup: total PV hari ini, total hemat bulan, **SoC rata-rata terbobot**
   (device berbaterai besar lebih berpengaruh), jumlah online/offline, rincian per device,
   dan grafik 7 hari gabungan.
4. Bisa dipakai sebagai dasar paket harga multi-device di kemudian hari.

## 9. C4 — API Key & Webhook

**API key (tarik data, baca-saja):**
1. Menu **Integrasi → tab API & Webhook** → nama kunci → **Buat kunci**.
2. Kunci `pbk_…` ditampilkan **sekali** — simpan segera (server hanya menyimpan hash).
3. Pakai di Home Assistant/n8n/skrip:
   ```
   curl -H "X-API-Key: pbk_…" https://servermu/api/v1/status?deviceId=ID
   curl -H "X-API-Key: pbk_…" https://servermu/api/v1/daily?deviceId=ID&month=2026-12
   curl -H "X-API-Key: pbk_…" https://servermu/api/v1/readings?deviceId=ID&hours=48
   ```
   Batas 60 permintaan/menit per kunci; kunci bisa dibatasi ke device tertentu, dicabut,
   atau diberi masa berlaku.
4. Semua endpoint `/api/v1/*` **baca-saja** — tidak ada jalur kontrol inverter dari API key.

**Webhook (servermu mengetuk aplikasi lain):**
1. Daftarkan URL + event: `device_offline`, `subscription_expired`, `daily_goal`.
2. Simpan **secret** yang ditampilkan sekali — dipakai memverifikasi tanda tangan.
3. Setiap kejadian, server POST JSON dengan header:
   - `X-PolarBear-Event: device_offline`
   - `X-PolarBear-Signature: hex(HMAC-SHA256(secret, body))`
4. Gagal kirim dicoba ulang: 1m → 5m → 30m → 2h → 8h (maks 5 percobaan), lalu ditandai
   `failed` di log yang bisa dilihat di `GET /api/webhooks`.
5. Contoh verifikasi tanda tangan (Node):
   ```js
   const valid = crypto.createHmac("sha256", SECRET).update(rawBody).digest("hex") === req.headers["x-polarbear-signature"];
   ```

## 10. A2 — Kupon & Promo

1. Panel admin → tab **Kupon** → pilih jenis:
   - **Tambah hari gratis** — memperpanjang `expires_at` device (bisa menyelamatkan
     langganan yang sudah expired → status kembali `active`).
   - **Potongan persen (catatan)** — untuk kampanye; dicatat di buku besar + audit +
     pesan Telegram ke user (sistem belum ada pembayaran mandiri).
2. Kode bisa diketik sendiri (mis. `HEMAT50`) atau digenerate otomatis; atur batas pemakaian
   lewat `maxUses` (0 = tanpa batas).
3. **Terapkan**: pilih device → ketik kode → **Terapkan**. Sistem memperpanjang langganan,
   mencatat audit `coupon_apply`, memakai 1 kuota, dan mengirim pesan Telegram ke pemilik device.
4. Kupon salah buat? Tombol tempel menonaktifkan (riwayat pemakaian tetap tersimpan).

## 11. A3 — Broadcast Telegram

1. Panel admin → tab **Broadcast** → tulis judul + isi → pilih target:
   semua user / hanya langganan aktif / hanya langganan habis (pasangan win-back dengan Kupon).
2. **Kirim sekarang** — server mengirim satu per satu (jeda 50 ms, sopan ke Telegram)
   dan mencatat status per penerima: `sent` / `failed` / `skipped` (tanpa Telegram terhubung).
3. Bisa juga dijadwalkan: kirim tanpa `sendNow` (masuk antrean) — job mengantre satu per tick.
4. Riwayat: klik baris untuk melihat status per penerima.

## 12. A4 — Bantuan User (Reset Password & Mode Bantuan)

**Reset password:**
1. Panel admin → tab **Bantuan User** → cari user → **Reset password**.
2. Password sementara muncul **sekali** di layar (kuning) → salin → berikan via WhatsApp/telepon.
3. Semua sesi lama user dicabut; user login dengan password sementara lalu menggantinya
   di Pengaturan (form ganti-password yang sudah ada).

**Mode bantuan (impersonasi):**
1. Tab **Bantuan User** → **Lihat akun** → seluruh layar diberi **banner kuning
   "MODE BANTUAN"** dan kamu melihat dashboard persis seperti user.
2. Mode ini **read-only**: mengubah setting inverter / profil / password ditolak (403).
3. Keluar lewat tombol di banner — kembali ke sesi admin tanpa login ulang.
4. Masuk & keluar tercatat di audit (`impersonate_start` / `impersonate_stop`).

**Audit log bisa dicari:** tab **Audit** lama tetap ada; sekarang mendukung filter
`?action=...` dan `?q=...` (isi detail/target) selain `actor`/`deviceId` yang sudah ada.

## Pemicu Job Manual (alat operasional)

`POST /api/admin/jobs/run` (admin) dengan body `{"job": "..."}`:

| job | Fungsi |
|---|---|
| `smart` | jalankan cek Notifikasi Pintar sekarang |
| `gamify` | cek lencana semua device + kirim selamat |
| `reports` | buat + kirim laporan bulan lalu (tanggal-1 manual) |
| `broadcast` | proses antrean broadcast |
| `webhooks` | kirim antrean webhook dengan retry |
| `offline` | sweep offline biasa; tambah `"deviceIds":["…"]` untuk memaksa device offline (simulasi gateway mati — berguna uji webhook/alert) |
| `bot` | polling pesan bot Telegram sekarang |
| `all` | semuanya sekaligus |

## Catatan Keamanan yang Dijaga di Semua Fitur

- Kontrak ingest firmware **tidak berubah** — ESP32 lama tetap jalan.
- Semua aksi admin tercatat di audit; semua endpoint baru di-guard role & scoping.
- Kunci API & share link baca-saja; impersonasi read-only; password tempat sekali-lihat.
- Semua pesan Telegram punya pengaman anti-spam; kirim gagal dicoba ulang, tidak hilang.
