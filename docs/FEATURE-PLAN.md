# Rencana Fitur PolarBear v1.1 — FEATURE-PLAN.md

> Dokumen ini ditulis khusus untuk **pemilik PolarBear** (kamu), bukan untuk mesin. Semua fitur dijelaskan dengan bahasa sehari-hari, lengkap dengan contoh nyata yang nanti akan dilihat atau diterima user. Kalau ada istilah teknis, langsung diberi penjelasan sederhananya. Semua istilah yang mungkin asing juga dikumpulkan di **Glosarium** di bagian akhir.
>
> **Status dokumen:** SELESAU DIIMPLEMENTASIKAN ✅ — seluruh 12 fitur (Tahap 1-3) sudah dikodekan,
> diuji end-to-end (smoke test 113/113 PASS), dan dilengkapi UI. Cara memakai tiap fitur ada di
> `docs/PANDUAN-FITUR.md`; daftar endpoint teknis di `docs/API.md`.

---

## Cara Membaca Dokumen Ini

Setiap fitur dijelaskan dengan pola yang sama, jadi kamu bisa membandingkannya dengan mudah:

| Bagian | Artinya |
|---|---|
| **Manfaat** | Apa untungnya bagi bisnismu dan bagi user |
| **Masalah yang diselesaikan** | Kenapa fitur ini perlu ada sekarang |
| **Cara kerjanya** | Alur sederhana dari awal sampai akhir, tanpa istilah rumit |
| **Contoh nyata** | Seperti apa pesan Telegram / halaman web yang benar-benar muncul |
| **Yang perlu dibangun** | Daftar pekerjaan yang ditambahkan: database, server, halaman web |
| **Tingkat & estimasi** | Kesulitan pengerjaan + perkiraan hari kerja (estimasi, bukan janji) |

Tingkat kesulitan yang saya pakai:

- **Mudah** = sekitar 1-3 hari kerja.
- **Sedang** = sekitar 3-5 hari kerja.
- **Berat** = 6 hari kerja atau lebih.

Satu catatan penting tentang estimasi: angka di dokumen ini adalah **perkiraan untuk satu developer** (saya, mengerjakan di proyek ini) yang sudah paham seluruh isi kode. Angka ini berguna untuk membandingkan fitur mana yang "murah" dan mana yang "mahal", bukan untuk kontrak.

---

## Modal yang Sudah Kamu Punya (ini kabar baik)

Sebelum bicara fitur, kamu perlu tahu bahwa sistem yang sudah jadi ternyata **sudah menyediakan banyak "pijakan"** yang membuat fitur-fitur baru jauh lebih murah untuk dibangun. Bayangkan seperti memasak: banyak bahan sudah di potong, tinggal diolah.

| Yang sudah ada di sistem | Letaknya di kode | Kenapa ini berharga |
|---|---|---|
| Jalur kirim pesan Telegram | `server/src/notify.rs` | Setiap fitur yang butuh "kirim kabar ke HP user" tinggal memakai jalur ini — tidak perlu bikin dari nol |
| Penjadwal tugas otomatis | `server/src/jobs.rs` | Server sudah punya "alarm internal" yang berbunyi tiap 60 detik; fitur otomatis (laporan, cek aneh-aneh) tinggal ditambahkan di sini |
| Tabel langganan (`subscriptions`) | database | Sudah mencatat device siapa, langganan mulai & habis kapan |
| Tabel energi harian (`daily_energy`) | database | Sudah menyimpan kWh per hari per device **plus kondisi cuaca** — bahan utama untuk gamifikasi, perbandingan, dan laporan |
| Log audit (`audits`) | database | Sudah mencatat "siapa melakukan apa kapan" — penting untuk fitur admin |
| Panel admin + halaman user | folder `ui/` | Kerangka halaman sudah ada; fitur tinggal ditambahkan sebagai tab/kartu baru |

Artinya: banyak fitur di bawah ini **hanya perlu menghubungkan data yang sudah ada ke halaman atau pesan baru**. Itulah kenapa beberapa fitur tergolong murah.

### Catatan tentang perubahan yang kamu lakukan di migrasi

Di file `server/migrations/0001_init.sql`, kamu menghapus tiga "kebijakan TimescaleDB" (kebijakan = aturan otomatis di database): penyegaran agregat per jam, retensi 120 hari, dan indeks unik. Dampaknya **tidak bahaya**: karena agregat berjalan mode real-time, dashboard tetap normal — hanya saja penghitungan ringkasan per jam dilakukan langsung dari data mentah setiap kali halaman dibuka. Untuk skala kamu sekarang, ini tidak masalah.

Kapan pun mau, kebijakan itu bisa saya pulihkan dengan cara yang benar (jalankan penyegaran awal dulu, baru pasang penjadwalnya — sehingga tidak membuat deploy gagal seperti kemarin). Tidak mendesak, hanya dicatat agar tidak hilang dari ingatan.

---

## Peta Semua 12 Fitur

| No | Fitur | Untuk siapa | Manfaat utama | Tingkat | Estimasi | Tahap |
|----|-------|-------------|----------------|---------|----------|-------|
| A1 | Dashboard Bisnis | Admin | Tahu pendapatan, pertumbuhan, dan langganan yang mau habis | Sedang | 3-4 hari | 1 |
| A2 | Kupon & Promo | Admin | Senjata "win-back" saat user mau berhenti | Sedang | 3-4 hari | 2 |
| A3 | Broadcast Telegram | Admin | Pengumuman/promo ke semua user sekali klik | Mudah-Sedang | 2-3 hari | 2 |
| A4 | Manajemen User | Admin | Bantu user lebih cepat (reset password, lihat akun user) | Sedang | 3-4 hari | 1 |
| B1 | Laporan PDF Bulanan | Client | "Rapot" energi tiap bulan — momen menunjukkan nilai langganan | Sedang-Berat | 5-6 hari | 2 |
| B2 | Gamifikasi Hemat | Client | User rajin buka aplikasi: streak, target, lencana | Sedang | 4-5 hari | 2 |
| B3 | Notifikasi Pintar | Client | Perhatian personal via Telegram — retensi termurah | Sedang | 3-4 hari | 1 |
| B4 | Halaman Perbandingan | Client | "Bulan ini lebih hemat dari bulan lalu?" terjawab visual | Mudah | 2-3 hari | 1 |
| C1 | Bot Telegram Interaktif | Client + Bonus | Tanya-langsung ke bot: "hemat berapa hari ini?" | Berat | 6-8 hari | 3 |
| C2 | Grup Device | Bonus | Banyak inverter digabung jadi satu dashboard | Sedang-Berat | 4-5 hari | 3 |
| C3 | Status Share Link | Bonus | Tautan baca-saja untuk keluarga/teknisi, tanpa login | Mudah-Sedang | 2-3 hari | 3 |
| C4 | API Publik & Webhook | Bonus | Integrasi Home Assistant/n8n; nilai jual "bisa nyambung" | Sedang-Berat | 4-5 hari | 3 |

Total jika **semua** dikerjakan: sekitar 41-53 hari kerja efektif. Karena itu penting memilih urutan — dibahas di **Bagian D**.

---

# BAGIAN A — Fitur untuk Sisi Admin

## A1. Dashboard Bisnis

**Manfaat.** Kamu, sebagai pemilik, jadi bisa melihat "angka kesehatan bisnis" dalam satu halaman: berapa pendapatan bulan ini, apakah tumbuh atau turun dibanding bulan lalu, berapa device aktif, dan **siapa yang langganannya mau habis minggu ini** — sehingga kamu bisa menawarkan perpanjangan di waktu yang tepat.

**Masalah yang diselesaikan.** Saat ini panel admin hanya menampilkan daftar device. Kalau ada 30 device, kamu tidak bisa menjawab "berapa pendapatan bulan ini?" tanpa menghitung manual di spreadsheet. Padahal inilah angka yang menentukan bisnismu sehat atau tidak.

**Cara kerjanya.**

1. Kamu menambahkan kolom **harga paket** pada langganan (sekali saja, dari panel admin — misal Paket A = Rp 50.000/bulan). Sistem perlu harga ini untuk menghitung pendapatan; sekarang tabel langganan belum menyimpan harga, hanya status.
2. Setiap kali halaman Panel Admin dibuka, server menghitung dan menampilkan:
   - **Pendapatan bulan berjalan** (jumlah semua langganan aktif × harga paketnya)
   - **Pendapatan bulan lalu** + persentase naik/turun
   - **Device aktif** vs **device kedaluwarsa**
   - **Langganan yang habis dalam 7 hari** (daftar siap ditindak, tombol aksi langsung ke fitur Kupon/Promo A2)
   - **Grafik batang 12 bulan** terakhir (pertumbuhan terlihat sekilas)

**Contoh tampilan (sketsa):**

```
┌─ Dashboard Bisnis ────────────────────────────────────────┐
│  Pendapatan bulan ini    Rp 1.250.000   ( naik 12% )      │
│  Device aktif: 23        Device habis: 4                 │
│  ── Habis dalam 7 hari ─────────────────────────────────  │
│  Inverter Rooftop (Budi)  habis 5 Des   [Buat kupon]      │
│  Inverter Warung (Sari)   habis 7 Des   [Buat kupon]      │
│  Grafik pendapatan 12 bulan: ▁▂▃▃▄▄▅▅▅▆▆▇                │
└───────────────────────────────────────────────────────────┘
```

**Yang perlu dibangun.**

- Database: kolom baru `price_cents` (harga paket, disimpan dalam satuan rupiah tanpa desimal agar aman dihitung) di tabel `subscriptions`, plus pengaturan daftar harga di tabel `app_settings`.
- Server: satu endpoint baru `GET /api/admin/stats` yang menghitung semua angka di atas dengan query ringkas.
- UI: kartu-kartu ringkasan + daftar "habis dalam 7 hari" + grafik 12 bulan di halaman admin.

**Tingkat & estimasi:** Sedang, ± 3-4 hari.

**Yang perlu kamu siapkan:** daftar harga paket per bulan (angka bisnis, hanya kamu yang tahu).

---

## A2. Kupon & Promo

**Manfaat.** Ini "senjata win-back": saat ada user yang langganannya habis dan belum perpanjang, kamu bisa memberi kode kupon (misal potongan 50% bulan pertama, atau gratis 7 hari) untuk menjatuhkan langganan yang mati jadi aktif lagi. Saat ada kampanye (misal promo Ramadan), kupon ini alat yang paling cepat dipakai.

**Masalah yang diselesaikan.** Sekarang satu-satunya cara "memberi harga khusus" adalah mengedit tanggal langganan langsung di database — berisiko salah tulis tanggal, tidak ada catatan, dan tidak bisa diukur berapa banyak kupon yang sudah keluar.

**Cara kerjanya.**

1. Dari Panel Admin, kamu **membuat kode kupon**: pilih jenis (persen potongan, atau tambah N hari gratis), batas pemakaian (misal hanya 10 pemakai pertama), dan masa berlaku kode.
2. Sistem **membuat kode** unik (misal `HEMAT50`) dan mencatat setiap pemakaiannya.
3. Saat ada user yang layak mendapat promo, kamu pilih device-nya → tombol **Terapkan kupon** → pilih kode → sistem otomatis menambah masa langganan (atau memberi potongan) dan **mencatatnya di log audit** (siapa memberikan, kapan, kode apa).
4. User otomatis menerima pesan Telegram: "Kamu mendapat tambahan 14 hari langganan gratis. Terima kasih sudah bertahan bersama PolarBear!"

**Contoh pesan yang diterima user:**

```
[ PolarBear ] Kupon diterapkan pada Inverter Rooftop:
Kode HEMAT50 — tambahan 14 hari gratis.
Masa aktif baru: 20 Des 2026 - 19 Jan 2027.
Selamat menikmati!
```

**Yang perlu dibangun.**

- Database: tabel baru `coupons` (kode, jenis, nilai, batas pakai, terpakai, berlaku sampai) dan `coupon_redemptions` (kode dipakai oleh device siapa, kapan).
- Server: endpoint admin untuk buat/daftar/nonaktifkan kupon, dan aksi "terapkan kupon ke langganan" (mengubah tanggal `expires_at` + menulis audit + memicu pesan Telegram).
- UI: halaman kupon (tabel kode, tombol buat baru) + tombol "Terapkan kupon" di baris setiap device pada panel admin.

**Tingkat & estimasi:** Sedang, ± 3-4 hari.

**Catatan penting.** Versi pertama sengaja dibuat **di-terapkan oleh admin** (bukan di-redeem sendiri oleh user), karena sistemmu belum ada halaman pembayaran mandiri. Ini justru lebih aman dan lebih cepat dibuat. Kalau nanti ada pembayaran otomatis, kupon ini tinggal dipakai di sana.

---

## A3. Broadcast Telegram

**Manfaat.** Punya pengumuman penting? ("Maintenance malam ini jam 22:00", "Promo perpanjangan 12.12", "Update firmware tersedia") — satu klik, semua user yang kamu pilih menerimanya di Telegram masing-masing, tanpa kamu salin-paste satu per satu.

**Masalah yang diselesaikan.** Jalur kirim pesan Telegram **sudah ada** di sistem (dipakai untuk peringatan otomatis), tetapi sekarang hanya untuk kabar otomatis per device. Tidak ada cara mengirim pengumuman manusiawi ke banyak user sekaligus, dan tidak ada catatan "sudah terkirim ke siapa saja".

**Cara kerjanya.**

1. Di Panel Admin ada menu **Broadcast**. Kamu tulis judul + isi pesan.
2. Pilih penerimanya: **semua user**, hanya **langganan aktif**, atau hanya **langganan habis** (bagus untuk promo win-back: gabungkan dengan A2).
3. Server **mengantri** (mengantre satu per satu agar tidak dihajar Telegram — Telegram punya batas kecepatan kirim), lalu mengirim dan **mencatat status per penerima**: terkirim / gagal (misal user memblokir bot).
4. Kamu melihat laporan pengiriman: "128 terkirim, 3 gagal".

**Contoh pesan yang diterima user:**

```
[ PolarBear - Pengumuman ]
Maintenance server malam ini 22:00-23:00 WIB.
Data inverter tidak hilang — gateway menyimpan
sementara dan mengirim ulang setelah selesai.
```

**Yang perlu dibangun.**

- Database: tabel `broadcasts` (judul, isi, target, waktu) dan `broadcast_recipients` (user siapa, status kirim).
- Server: endpoint admin `POST /api/admin/broadcast` + pekerjaan antrean yang mengirim bertahap memakai jalur Telegram yang sudah ada.
- UI: form tulis + pilih target + halaman riwayat broadcast dengan status per penerima.

**Tingkat & estimasi:** Mudah-Sedang, ± 2-3 hari.

---

## A4. Manajemen User (Reset Password, Lihat-akun, Audit)

**Manfaat.** Saat user menghubungimu "aku tidak bisa masuk" atau "di dashboard aku kok kosong, padahal inverter nyala", kamu bisa menyelesaikannya **dalam hitungan menit** dari panel admin — tanpa menyentuh database langsung. User senang karena cepat dilayani; kamu tenang karena semua aksi tercatat.

**Masalah yang diselesaikan.** Sekarang, untuk membantu user yang lupa password, kamu harus membuka database dan mengubah data secara manual — berisiko dan tidak ada jejak. Dan untuk men-debug "kenapa di sisi user terlihat begitu", kamu menebak-nebak tanpa bisa melihat tampilan akun user.

**Cara kerjanya.** Ada tiga kemampuan di menu **Pengguna**:

1. **Reset password** — pilih user → tombol "Buat password sementara" → sistem membuat password sementara yang ditampilkan **hanya sekali** di layar kamu → kamu berikan ke user → user login, lalu wajib menggantinya (halaman ganti-password dari perbaikan P1-12 sudah ada).
2. **"Masuk sebagai user" (impersonasi)** — melihat dashboard persis seperti yang dilihat user itu. Untuk keamanan: hanya bisa dari akun admin, selama sesi itu seluruh layar diberi **garis kuning berlabel "MODE BANTUAN — akun admin melihat akun user"**, dan setiap masuk/keluar dicatat di log audit. Kamu bisa melihat, **tidak bisa mengubah** setting inverter saat mode ini (read-only) supaya tidak ada salah pencet di akun orang lain.
3. **Log audit yang bisa dicari** — tabel jejak aksi (misal "admin-andi me-reset password budi@..., 4 Des 14:32") dengan kotak pencarian dan filter berdasarkan jenis aksi/user/waktu.

**Yang perlu dibangun.**

- Database: tidak ada tabel besar baru; cukup penanda pada sesi (siapa yang mengaku-akui jadi user siapa) — sesi login sudah ada.
- Server: endpoint admin untuk reset-password, mulai/berhenti impersonasi, dan pencarian audit.
- UI: menu Pengguna (daftar + cari), dialog reset, banner impersonasi, dan halaman log audit dengan filter.

**Tingkat & estimasi:** Sedang, ± 3-4 hari.

---

# BAGIAN B — Fitur untuk Sisi Client (Halaman User)

## B1. Laporan PDF Bulanan Otomatis

**Manfaat.** Setiap awal bulan, setiap user menerima "rapot" inverter-nya berbentuk file PDF, dikirim otomatis ke Telegram (dan bisa diunduh dari halaman web). Ini adalah **momen nilai**: user melihat dengan jelas apa yang dia dapat dari langgananmu — berapa kWh dihasilkan, dibanding bulan lalu, hari terbaiknya kapan. Orang yang rutin menerima laporan yang bagus **merasa langganannya berharga**, dan itu alasan paling kuat untuk perpanjang.

**Masalah yang diselesaikan.** Data harian memang sudah tersimpan lengkap (`daily_energy`), tetapi user harus membuka halaman dan membacanya sendiri. Tidak ada "kirim-an aktif" yang membuat user merasa dilayani.

**Cara kerjanya.**

1. Pada tanggal 1 setiap bulan, pekerjaan otomatis di server (menumpang alarm internal yang sudah ada) menyusun laporan bulan sebelumnya untuk setiap device.
2. Isi laporan (semua datanya sudah tersimpan, tinggal dirapikan):
   - Ringkasan: total energi PV, total beban, total hemat, rata-rata SoC
   - Perbandingan dengan bulan sebelumnya (naik/turun berapa persen)
   - Grafik batang 30 hari (PV vs beban vs hemat)
   - Hari terbaik dan hari terlemah (plus cuacanya — data cuaca sudah tersimpan)
   - Info langganan: aktif sampai kapan (jika kurang dari 14 hari, ada kalimat perpanjangan)
3. Laporan dikirim sebagai file ke Telegram user; di halaman web juga tersedia tombol **Unduh PDF**.

**Contoh isi halaman pertama laporan:**

```
LAPORAN BULANAN — November 2026
Inverter Rooftop — Budi Santoso

Total energi PV     : 214,6 kWh  ( naik 8% vs Oktober )
Total beban         : 187,2 kWh
Total hemat         : 203,1 kWh
Hari terbaik        : 12 Nov (9,8 kWh — cerah)
Hari terlemah       : 3 Nov  (4,2 kWh — hujan)

Langganan aktif s/d 20 Jan 2027.
```

**Yang perlu dibangun.**

- Server: endpoint penyusun data laporan + pekerjaan tanggal-1 + pengiriman file via Telegram (mengirim berkas, bukan teks, memakai jalur Telegram yang sudah ada).
- UI: halaman "cetak" berukuran kertas A4 yang rapi dan hanya berisi laporan (dipanggil untuk diunduh jadi PDF melalui menu cetak browser — cara paling ringan dan tidak menambah dependensi berat di server).
- Database: tabel `report_logs` (laporan bulan X untuk device Y: sudah dibuat, sudah terkirim, tanggal) agar laporan tidak dikirim dobel.

**Tingkat & estimasi:** Sedang-Berat, ± 5-6 hari.

**Catatan.** Dapat dibangun bertahap: hari pertama buat tombol **Unduh PDF** di halaman web (user memicu sendiri), lalu minggu berikutnya kirim otomatis tanggal 1. Dua langkah itu berbagi 90% pekerjaan yang sama.

---

## B2. Gamifikasi Hemat (Streak, Target, Lencana)

**Manfaat.** Membuat user **rajin membuka aplikasi** setiap hari — bukan hanya saat ada masalah. Semakin sering dibuka, semakin user "menempel" pada produk, dan semakin kecil kemungkinan berhenti langganan. Ini pola yang sama dipakai aplikasi kebugaran: tandai hari olahraga, jaga streak-nya.

**Masalah yang diselesaikan.** Saat ini dashboard menampilkan angka, tapi tidak ada alasan emosional untuk kembali setiap hari. Angka kWh tidak membuat orang bangga; "streak 21 hari terus mengejar target" iya.

**Cara kerjanya.**

1. User memasang **target hemat bulanan** (misal "150 kWh bulan ini") dari halaman pengaturan — atau dipakai nilai wajar otomatis (rata-rata hemat 3 bulan terakhir) bila user tidak mengisi.
2. Dari target itu dihitung **target harian** (150 ÷ 30 = 5 kWh/hari). Setiap hari, sistem membandingkan `daily_energy` hari itu dengan target harian:
   - Penuhi → hari "menyala" di kalender
   - Tidak → streak (rentetan hari) kembali ke 0
3. **Kalender 30 hari** di halaman user menampilkan kotak-kotak: hijau = target tercapai, kuning = mendekati (≥ 80%), abu = tidak.
4. **Lencana** (badge) otomatis: Streak 7 hari, Streak 30 hari, "Hari Seribu kWh" (akumulasi total hemat melewati 1000 kWh), "Juara Fajar" (sering menghasilkan PV paling awal pagi). Lencana baru memicu pesan Telegram selamat.
5. Saat target bulan berjalan **tercapai lebih awal** (misal tanggal 24 sudah 150 kWh): halaman menampilkan perayaan ringan + pesan Telegram "Target tercapai 6 hari lebih cepat!"

**Contoh pesan yang diterima user:**

```
[ PolarBear ] Streak 7 HARI tercapai!
Inverter Rooftop: 7 hari berturut-turut di atas target harian.
Lencana baru: 'Sepekan Kokoh'.
Lanjutkan sampai 30 hari untuk lencana 'Bulan Penuh'.
```

**Yang perlu dibangun.**

- Database: tabel `device_goals` (target kWh per device per bulan) dan `device_achievements` (lencana apa, didapat kapan). Streak sendiri **tidak butuh tabel** — dihitung langsung dari `daily_energy` yang sudah ada.
- Server: endpoint target + pencapaian; pengecekan lencana/streak ditambahkan ke pekerjaan otomatis harian; pesan Telegram untuk lencana & perayaan.
- UI: kalender streak, kartu lencana, form target di halaman pengaturan device.

**Tingkat & estimasi:** Sedang, ± 4-5 hari.

---

## B3. Notifikasi Pintar (via Telegram)

**Manfaat.** Ini fitur dengan **rasio manfaat-dibanding-biaya paling tinggi** di seluruh dokumen ini: memakai jalur Telegram yang sudah ada dan data yang sudah ada, tetapi efeknya langsung terasa — user merasa "ditemani" dan "dipantauin" oleh sistem yang cerdas. Kebanyakan user membiarkan notifikasi penting hanya berasal dari aplikasi yang mereka sayangi; jadi masuk ke sana berarti masuk lingkaran dalam kehidupan mereka.

**Masalah yang diselesaikan.** Sekarang user hanya diberi kabar saat **buruk terjadi** (device offline, langganan habis). Tidak ada kabar bagus (target tercapai), tidak ada kabar awal-berbahaya (PV tiba-tiba turun 30% — bisa karena panel kotor atau kabel longgar). Kabar awal seperti ini justru yang membuat user menganggap layananmu "pintar".

**Cara kerjanya.** Lima aturan dicek pekerjaan otomatis (tiap jam) untuk setiap device yang punya pengguna Telegram terhubung:

1. **Selamat pagi (opsional, jam 07:30 WIB):** "Prediksi hari ini ± 12,4 kWh cerah" — diprediksi dari rata-rata pola 7 hari terakhir per jam (logika prediksi akhir-hari yang sudah ada tinggal dipakai ulang).
2. **PV aneh-menetek:** hari berjalan PV-nya 30% lebih rendah dibanding rata-rata hari serupa (dibandingkan hanya dengan hari yang cuacanya mirip — data cuaca sudah tersimpan) → "PV hari ini lebih rendah dari biasanya. Cek panel: mungkin kotor/tertutup."
3. **Beban malam aneh:** konsumsi malam hari naik > 25% dibanding malam-malam sebelumnya → "Ada pemakaian tidak biasa malam ini. Ada alat yang lupa dimatikan?"
4. **Baterai sering terkeringkatan:** SoC menembus ambang rendah 3 kali dalam 24 jam → saran cek beban/kapasitas baterai.
5. **Kabar bagus:** target harian tercapai lebih cepat dari biasanya → selamat.

Pengaman anti-banjir pesan (biar user tidak bosan dan tidak memblokir bot):

- Setiap jenis pesan maksimal **sekali per 24 jam**.
- Semua aturan bisa dimatikan **per user** dari halaman pengaturan (tabel preferensi notifikasi).

**Contoh pesan:**

```
[ PolarBear ] PV hari ini (s.d. jam 14:00) 6,1 kWh —
63% dari biasanya pada cuaca serupa.
Kemungkinan: panel kotor / tertutup awan tebal.
Bila besok masih rendah, cek pembersihan panel.
```

**Yang perlu dibangun.**

- Database: tabel `notification_prefs` (aturan mana aktif per user).
- Server: lima aturan di pekerjaan otomatis (memakai `daily_energy`, `readings`, dan tabel cuaca yang sudah ada) + pengaman anti-dobel pesan.
- UI: kartu "Preferensi Notifikasi" di halaman pengaturan (5 saklar on/off, semua default nyala kecuali selamat-pagi).

**Tingkat & estimasi:** Sedang, ± 3-4 hari.

---

## B4. Halaman Perbandingan (Bulan ini vs Bulan lalu)

**Manfaat.** Menjawab pertanyaan yang selalu ada di kepala user: "bulan ini lebih hemat dari bulan lalu, tidak?" dengan visual yang jujur dan mudah dibaca. Halaman ini juga melegakan dukunganmu: banyak keluhan "kok PV-nya turun" ternyata hanya karena cuaca — dan halaman ini **menunjukkannya sendiri** ke user (angka perbandingan ditampilkan berdampingan dengan cuaca hari itu).

**Masalah yang diselesaikan.** Grafik harian yang ada sekarang menampilkan satu deret waktu saja. Mata manusia buruk membandingkan dua grafik yang tidak digabung — padahal data untuk itu sudah lengkap di `daily_energy`.

**Cara kerjanya.**

1. User membuka tab **Perbandingan** di halaman device.
2. Grafik utama: **dua garis berdampingan per tanggal** (1-31) — bulan berjalan vs bulan sebelumnya — untuk energi PV, beban, dan hemat (dapat diganti-ganti).
3. Kartu ringkasan di atas: "PV +6% · Beban -3% · Hemat +9% vs bulan lalu".
4. **Tabel 5 hari terbaik** dan 5 hari terlemah (dengan cuaca masing-masing hari).
5. Jika bulan berjalan masih berjalan (misal tanggal 10), perbandingan otomatis **hanya memakai tanggal 1-10** agar adil — perbandingan apel-dengan-apel, bukan apel dengan semangka.

**Yang perlu dibangun.**

- Server: satu endpoint `GET /api/compare?deviceId=...&month=...` yang mengambil dua potongan data dan merapikannya.
- UI: satu halaman/tab baru dengan grafik dua-garis (library grafik yang sudah dipakai UI tetap dipakai) + kartu ringkasan + tabel.

**Tingkat & estimasi:** Mudah, ± 2-3 hari.

---

# BAGIAN C — Fitur Besar (Nice-to-have yang Bernilai Jualan Tinggi)

## C1. Bot Telegram Interaktif

**Manfaat.** User tidak perlu membuka browser untuk mengecek inverter-nya — cukup chat bot seperti chat teman: "hemat berapa hari ini?" dan bot langsung menjawab dengan angka terkini. Ini fitur yang **mudah dipamerkan** saat jualan: "coba ketik 'hari ini' ke bot-nya". Aplikasi monitoring dengan bot aktif terasa jauh lebih hidup daripada yang hanya bisa dibuka lewat web.

**Masalah yang diselesaikan.** Saat ini Telegram di sistem hanya **bisa diberi kabar** (satu arah: server ke user). User tidak bisa bertanya. Padahal hampir semua pertanyaan user jawabannya ada di data: PV hari ini, streak, sisa langganan, status device.

**Cara kerjanya.**

1. **Menghubungkan akun.** Di halaman pengaturan, user menekan tombol "Hubungkan Telegram" → sistem menampilkan **kode penghubung** sekali-pakai (misal `PB-7XK2`) → user membuka bot dan mengirim `/start PB-7XK2` → bot mencatat "chat Telegram ini milik user Budi". Dari sini setiap pesan yang masuk dari chat itu bisa dikenali milik siapa.
2. **Menerima dan menjawab.** Bot menerima pesan lewat mekanisme **webhook** (Telegram "mengetuk" ke alamat servermu setiap ada pesan masuk — seperti notifikasi masuk) atau **polling** (server sendiri yang menanyakan pesan baru tiap beberapa detik — lebih cocok kalau servermu belum punya domain HTTPS publik; keduanya akan dibahas saat implementasi).
3. **Perintah yang dipahami bot** (versi pertama, semua jawabannya dari data yang sudah ada):

| User mengetik | Bot menjawab dengan |
|---|---|
| `hari ini` | PV, beban, hemat hari berjalan + status device |
| `bulan ini` | total bulan berjalan vs target |
| `streak` | streak sekarang + kalender mini |
| `langganan` | aktif sampai kapan + pengingat |
| `status` | online/offline, SoC terakhir, suhu |
| `bantuan` | daftar perintah |

4. Jawaban dirancang **satu layar chat**, ringkas, dengan angka tebal — bukan dinding teks.

**Contoh percakapan:**

```
Budi  : hari ini
Bot   : Inverter Rooftop (hari ini s.d. 15:40)
        PV 8,2 kWh · Beban 5,1 kWh · Hemat 7,9 kWh
        Status: ONLINE · Baterai 76%
        Kamu sudah 12 hari beruntun capai target. Mantap.
```

**Yang perlu dibangun.**

- Database: tabel `telegram_links` (chat_id ↔ user, kode penghubung sekali pakai).
- Server: penerima pesan (webhook endpoint atau polling di pekerjaan otomatis), penguraian teks perintah, penyusun jawaban dari data yang sudah ada. Mengirim jawaban tetap memakai jalur Telegram yang sudah ada.
- UI: tombol "Hubungkan Telegram" + kartu status koneksi di halaman pengaturan.

**Tingkat & estimasi:** Berat, ± 6-8 hari. (Beratnya bukan di jawabannya, tapi di pengaman: jawab pertanyaan user yang bukan pelanggan, tangani pesan aneh, jangan pernah bocorkan data user yang salah.)

**Ketergantungan:** tidak wajib menunggu fitur lain, tetapi **paling enak dikerjakan setelah B2/B3** karena jawaban bot bisa langsung memakai istilah streak & target.

---

## C2. Grup Device (Multi-Inverter)

**Manfaat.** Untuk user yang punya **lebih dari satu inverter** (rumah + warung, atau proyek beberapa titik), dia bisa melihat **total keseluruhan** dalam satu halaman: total PV hari ini, total hemat, SoC rata-rata — lalu masuk ke masing-masing device bila mau rinci. Bagi bisnismu, grup device adalah dasar untuk **paket harga multi-device** (paket 3 device lebih mahal dari 1 — nilai jual tambahan yang wajar).

**Masalah yang diselesaikan.** Saat ini satu akun user memang bisa punya banyak device, tetapi tiap device tampil terpisah; tidak ada agregasi "semua milikku = berapa".

**Cara kerjanya.**

1. User (atau admin) membuat **grup** (misal "Rumah + Warung") dan memasukkan device-device ke dalamnya.
2. Dashboard grup menampilkan angka gabungan yang dihitung server: total PV kWh hari ini, total hemat bulan berjalan, SoC rata-rata (rata-rata terbobot, bukan rata-rata polos, agar device besar-kecil adil), jumlah device online/offline.
3. Setiap kartu angka bisa **dibongkar** (drill-down): klik "total PV" → rincian per device muncul.
4. Grafik 7 hari pada grup menjumlahkan semua device per hari (dari `daily_energy` per device — tinggal dijumlah).

**Yang perlu dibangun.**

- Database: tabel `device_groups` (nama, pemilik) dan `device_group_members` (grup ↔ device) — relasi sederhana banyak-ke-banyak.
- Server: endpoint CRUD (buat/ubah/hapus/lihat) grup + endpoint dashboard-agregat per grup.
- UI: halaman "Grup Saya", dashboard agregat, dan cara memindah device ke grup.

**Tingkat & estimasi:** Sedang-Berat, ± 4-5 hari.

**Catatan bisnis.** Kalau kamu ingin membatasi "1 langganan = 1 device", fitur ini juga jadi **alasan naik paket** — grup hanya aktif untuk langganan tertentu. Mudah ditambahkan di aturan langganan nanti.

---

## C3. Status Share Link (Tautan Baca-Saja)

**Manfaat.** Kadang ada orang lain yang butuh melihat status inverter tanpa layak diberi akun: istri/suami di rumah, teknisi yang diminta cek, pembeli yang mau "lihat dulu sistemnya jalan". Untuk semua itu, cukup satu **tautan yang bisa dibagikan** yang menampilkan dashboard hidup (read-only) **tanpa login**.

**Masalah yang diselesaikan.** Sekarang satu-satunya cara adalah memberi akun lengkap (termasuk password) — bahaya: dia bisa ubah setting inverter, dan kalau password itu dipakai di tempat lain, berantakan.

**Cara kerjanya.**

1. Di halaman device, tombol **Bagikan** → sistem membuat tautan acak yang sulit ditebak: `https://servermu/share/8Kq2mz...`.
2. Siapa pun yang punya tautan membukanya dan melihat **versi baca-saja** dari dashboard: kartu status, grafik 24 jam, SoC, produksi hari ini. Halaman menyegarkan sendiri tiap 30 detik.
3. Yang **tidak** bisa dilakukan dari tautan: ubah setting, lihat riwayat panjang, unduh data, akses device lain.
4. Kamu/user bisa **mencabut tautan kapan pun** (langsung mati), dan bisa memasang masa berlaku (misal tautan teknisi hangus besok).

**Yang perlu dibangun.**

- Database: tabel `share_links` (token acak, device, dibuat siapa, berlaku sampai, dicabut atau tidak).
- Server: endpoint publik (tanpa login) yang hanya menerima token valid dan **hanya mengembalikan data tampilan** — tidak ada endpoint tulis.
- UI: halaman publik /share/... (rapi, tanpa menu navigasi internal) + dialog kelola tautan di halaman device.

**Tingkat & estimasi:** Mudah-Sedang, ± 2-3 hari.

---

## C4. API Publik & Webhook (Integrasi)

**Manfaat.** Untuk segmen user teknis (banyak pemilik inverter juga hobies Home Assistant), kemampuan "data saya bisa saya tarik sendiri / saya sambungkan ke rumah pintar saya" adalah **nilai jual nyata** — bahkan bisa jadi alasan paket premium. Webhook memungkinkan sistemmu "mengetuk" ke aplikasi lain saat ada kejadian (misal device offline) sehingga user bisa menyambungkannya ke apa pun: alarm, pencatat, otomatisasi rumah.

**Masalah yang diselesaikan.** Saat ini satu-satunya cara mengambil data adalah UI milikmu sendiri. Tidak ada pintu resmi untuk program lain, sehingga integrasi tidak mungkin — dan justru mendorong user teknis "mengakali" (berbahaya).

**Cara kerjanya.**

1. **API key.** Dari halaman pengaturan, user membuat **API key** (kunci rahasia berbentuk teks, misal `pbk_aB3xK...`). Kunci ini dipasang di aplikasi lain (Home Assistant, skrip, n8n) untuk **menarik data baca-saja**: energi harian, pembacaan terkini, status device. Kunci bisa dibatasi device tertentu, dicabut kapan pun, dan otomatis kedaluwarsa.
2. **Webhook.** User mendaftarkan **URL miliknya** (alamat di aplikasi lain yang siap menerima kabar). Setiap kejadian yang ia pilih (misal "device offline", "langganan hampir habis", "target harian tercapai") → server mengirim kabar berbentuk data terstruktur ke URL itu, lengkap dengan **tanda tangan rahasia** (agar aplikasi user yakin kiriman itu benar dari servermu, bukan pengiriman palsu). Kalau gagal terkirim, sistem mencoba ulang beberapa kali dengan jeda yang makin panjang.
3. **Batas wajar.** Setiap kunci dibatasi kecepatan (misal maksimal 60 permintaan/menit) agar satu user tidak membebani server semua user.

**Contoh isi kiriman webhook (saat device offline):**

```
{"event":"device_offline","time":"2026-12-05T02:14:00Z",
 "device":"c1a23b23f4395a303f77641b","name":"Inverter Rooftop",
 "last_seen":"2026-12-05T01:58:00Z"}
```

**Yang perlu dibangun.**

- Database: tabel `api_keys` (kunci, pemilik, device yang boleh, dibuat/dicabut) dan `webhook_endpoints` + `webhook_deliveries` (URL, kejadian yang dipilih, status tiap kiriman, percobaan ulang).
- Server: cara otentikasi baru berbasis kunci API (di samping sesi login yang ada), endpoint baca-saja untuk API, pengirim webhook dengan percobaan ulang di pekerjaan otomatis.
- UI: halaman "API & Integrasi" (kelola kunci, kelola webhook, lihat log pengiriman, contoh cuplikan kode).

**Tingkat & estimasi:** Sedang-Berat, ± 4-5 hari.

**Catatan keamanan.** Semua endpoint API publik dibatasi **baca-saja**. Pengaturan inverter tetap hanya bisa lewat UI dengan sesi login — tidak ada jalur kontrol dari kunci API. Ini menjaga hal paling berbahaya tetap tertutup rapat.

---

# BAGIAN D — Urutan Pengerjaan yang Saya Sarankan

Semua fitur tidak harus dibangun sekaligus. Urutan di bawah ini saya susun dengan dua kaidah: **dampak yang terasa paling cepat** dulu, dan **yang menyiapkan bahan untuk fitur lain** dulu.

## Tahap 1 — "Hasil Cepat" (sekitar minggu 1-4)

| Urutan | Fitur | Kenapa dikerjakan duluan |
|--------|-------|--------------------------|
| 1 | **B3 Notifikasi Pintar** (3-4 hari) | Retensi termurah: jalur Telegram dan datanya sudah ada, efeknya langsung dirasakan user |
| 2 | **A1 Dashboard Bisnis** (3-4 hari) | Kamu langsung punya penglihatan atas bisnismu sendiri |
| 3 | **A4 Manajemen User** (3-4 hari) | Mempercepat pelayanan; keluhan user selesai dalam menit |
| 4 | **B4 Halaman Perbandingan** (2-3 hari) | Effort kecil, nilai tambah langsung terlihat di UI |

Total Tahap 1: **± 11-15 hari kerja**. Setelah tahap ini, sistem terasa "berotak" (ada notifikasi cerdas) dan kamu punya kokpit bisnis.

## Tahap 2 — "Retensi & Promosi" (sekitar minggu 5-8)

| Urutan | Fitur | Kenapa di posisi ini |
|--------|-------|----------------------|
| 5 | **B2 Gamifikasi** (4-5 hari) | Butuh kebiasaan user dari Tahap 1 agar streak terasa; jadi bahan cerita bagi Bot (C1) |
| 6 | **A2 Kupon & Promo** (3-4 hari) | Alat win-back siap sebelum kamu melakukan kampanye |
| 7 | **A3 Broadcast** (2-3 hari) | Pasangan alami Kupon: kirim promo → terapkan kupon |
| 8 | **B1 Laporan PDF** (5-6 hari) | "Momen nilai" terbesar; dibuat bertahap (unduh dulu, kirim otomatis menyusul) |

Total Tahap 2: **± 14-18 hari kerja**.

## Tahap 3 — "Fitur Besar" (bulan 3 ke atas, pilih sesuai kebutuhan)

| Urutan | Fitur | Kenapa paling akhir |
|--------|-------|---------------------|
| 9 | **C3 Share Link** (2-3 hari) | Ringan, tapi tidak mengikat — kerjakan saat ada user yang minta |
| 10 | **C2 Grup Device** (4-5 hari) | Perubahan skema cukup besar; baru berharga saat ada user multi-device |
| 11 | **C1 Bot Telegram** (6-8 hari) | Paling "mahal"; hasilnya terbaik kalau streak/target (B2) dan notifikasi (B3) sudah ada agar jawaban bot kaya |
| 12 | **C4 API & Webhook** (4-5 hari) | Untuk segmen teknis; kerjakan setelah inti produk stabil |

## Peta Ketergantungan (yang mana menunggu yang mana)

```
Jalur kirim Telegram (sudah ada, akan diperkuat sekali)
   └── dipakai bersama oleh: A3 Broadcast · B1 Laporan · B3 Notifikasi · C1 Bot

B2 Gamifikasi (target & streak) ──> C1 Bot (jawaban pakai istilah streak/target)
B3 Notifikasi (aturan & anti-spam) ──> C1 Bot (pengaman yang sama dipakai ulang)
C2 Grup Device ──> C4 API (endpoint data grup ikut dibuka)
```

Artinya: kalau kamu berencana ambil C1 (Bot), membangun B2 dan B3 dulu **menghemat** pengerjaan C1 karena banyak bagian tinggal dipakai ulang.

## Kalau Kamu Hanya Boleh Memilih 3 Fitur

1. **B3 Notifikasi Pintar** — pengeluaran paling kecil, pengaruh retensi paling besar.
2. **A1 Dashboard Bisnis** — kamu tidak bisa mengelola apa yang tidak bisa kamu lihat.
3. **A2 Kupon & Promo** — alat menyelamatkan langganan yang mau mati; langsung berhubungan dengan pendapatan.

Ketiganya total ± 10-12 hari kerja dan semuanya bisa mulai minggu ini.

---

# BAGIAN E — Ringkasan Perubahan Teknis (tetap sederhana)

Bagian ini sekadar "daftar belanja" agar kamu tahu betapa terkontrolnya pekerjaan nanti. Semua perubahan dilakukan lewat **migrasi** (perubahan struktur database yang tercatat berurutan dan bisa dijalankan ulang dengan aman — persis cara kerja migrasi yang sudah ada di proyek).

## Tabel database baru per fitur

| Fitur | Tabel/kolom baru | Isinya, dalam bahasa sederhana |
|---|---|---|
| A1 | kolom `price_cents` di `subscriptions`; pengaturan harga di `app_settings` | Harga paket per langganan |
| A2 | `coupons`, `coupon_redemptions` | Kode kupon + catatan siapa memakai kode itu |
| A3 | `broadcasts`, `broadcast_recipients` | Pengumuman + status kirim per penerima |
| A4 | penanda pada `sessions` | Catatan "sesi ini adalah mode bantuan oleh admin X" |
| B1 | `report_logs` | Laporan bulan mana untuk device mana sudah terkirim |
| B2 | `device_goals`, `device_achievements` | Target user + lencana yang sudah diraih |
| B3 | `notification_prefs` | Saklar on/off tiap aturan pesan, per user |
| B4 | tidak ada tabel baru | Memakai `daily_energy` yang sudah ada |
| C1 | `telegram_links` | Kode penghubung + pemetaan chat Telegram ↔ user |
| C2 | `device_groups`, `device_group_members` | Grup + anggota grup |
| C3 | `share_links` | Tautan baca-saja: token, berlaku sampai, dicabut |
| C4 | `api_keys`, `webhook_endpoints`, `webhook_deliveries` | Kunci API + pendaftaran + log pengiriman webhook |

## Endpoint baru (alamat yang dipanggil halaman web/aplikasi lain)

- Admin: `GET /api/admin/stats`, CRUD `/api/admin/coupons`, `POST /api/admin/broadcast`, `/api/admin/users/*` (reset, masuk-akun), pencarian audit
- Client: `GET /api/compare`, CRUD `/api/goals`, `GET /api/achievements`, CRUD `/api/notification-prefs`, `GET /api/report?month=...`, CRUD `/api/groups`, CRUD `/api/share-links`, CRUD `/api/api-keys` + `/api/webhooks`
- Publik (tanpa login): `GET /api/share/:token` (baca-saja), penerima pesan bot Telegram
- API publik baca-saja (pakai kunci): `GET /api/v1/readings`, `GET /api/v1/daily`, `GET /api/v1/status`

## Halaman UI baru

- Admin: Dashboard Bisnis, Kelola Kupon, Broadcast, Pengguna, Log Audit
- Client: tab Perbandingan, kartu Streak & Lencana, Preferensi Notifikasi, Grup Saya, API & Integrasi, dialog Bagikan
- Publik: halaman /share/... dan (opsional) halaman cetak laporan A4

## Kualitas yang dijaga di semua fitur (tanpa diulang di tiap bagian)

- **Kompatibel firmware:** tidak ada perubahan kontrak ingest device — ESP32 lama tetap jalan tanpa update.
- **Semua aksi admin tercatat** di log audit, termasuk kupon yang diberikan dan reset password.
- **Semua pesan Telegram punya pengaman anti-spam** (maksimal per jenis per 24 jam + saklar per user).
- **Setiap endpoint baru diuji** dengan menambah kasus ke `tools/smoke.sh` (yang sekarang 27 kasus, semua lulus).
- **Migrasi database tetap ber-guard** (tetap aman di PostgreSQL polos untuk pengembangan).

---

# GLOSARIUM

| Istilah | Artinya, dalam bahasa sederhana |
|---|---|
| **API** | Cara program saling memanggil. Halaman web-mu memanggil API untuk meminta data ("berikan dashboard device X") |
| **Endpoint** | Alamat spesifik di dalam API, misal `GET /api/dashboard` |
| **Webhook** | Cara sistemmu "mengetuk" sistem lain saat ada kejadian, dengan mengirim data ke alamat yang diberikan |
| **API key** | Kunci rahasia berbentuk teks yang dipakai program lain untuk berkenalan pada API-mu |
| **Polling** | Servermu yang rutin menanyakan "ada pesan baru?" ke Telegram (kebalikan webhook) |
| **CRUD** | Create-Read-Update-Delete: membuat, melihat, mengubah, menghapus |
| **Migrasi** | Perubahan struktur database yang dicatat sebagai langkah berurutan agar bisa dijalankan ulang dengan aman |
| **Job latar belakang / cron** | Pekerjaan otomatis yang berjalan sendiri sesuai jadwal (misal cek per jam, kirim laporan tanggal 1) |
| **TimescaleDB** | Versi database PostgreSQL yang dipasangkan alat khusus untuk data sensor berurutan waktu (readings) |
| **Continuous aggregate (cagg)** | Ringkasan yang dihitung otomatis dari data mentah (misal per jam) dan disiapkan sebelum diminta, supaya halaman cepat |
| **Hypertable** | Tabel TimescaleDB yang otomatis dipecah per periode waktu sehingga besar-nya tak terasa |
| **SoC** | State of Charge: tingkat isi baterai dalam persen |
| **Streak** | Rentetan hari berturut-turut mencapai target |
| **MRR** | Monthly Recurring Revenue: pendapatan bulanan berulang dari langganan |
| **Churn** | Persentase langganan yang berhenti dalam periode tertentu |
| **Impersonasi** | Masuk melihat akun user untuk membantu, dengan jejak audit |
| **Read-only** | Hanya bisa dilihat, tidak bisa diubah |
| **Rate limit** | Batas kecepatan permintaan agar sistem tidak dibanjiri |
| **Audit** | Jejak "siapa melakukan apa, kapan" |
| **Seed** | Mengisi data awal (user admin, data demo) |
| **Idempoten** | Boleh diulang berkali-kali tanpa efek dobel (misal kirim payload sama dua kali tidak membuat data dobel) |

---

# Langkah Selanjutnya

1. **Baca dan tandai.** Tandai fitur yang kamu mau (atau cukup balas: "kerjakan Tahap 1").
2. **Saya implementasikan per tahap.** Satu tahap = satu batch kerja: migrasi database, kode server, halaman UI, tambahan kasus uji di smoke test, dan pembaruan dokumentasi.
3. **Setiap fitur selesai kamu dapat panduan singkat cara memakainya** (langkah klik di panel admin / halaman user), sehingga kamu bisa langsung mencoba dan merilis ke user.
4. Kalau ada fitur yang terasa "bukan seleramu" setelah dibaca, bilang saja — rancangannya bisa disesuaikan **sebelum** dikodekan; jauh lebih murah mengubah rancangan daripada mengubah kode.



