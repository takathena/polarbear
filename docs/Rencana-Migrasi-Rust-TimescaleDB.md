# Rencana Migrasi Teknologi — PolarBear: Rust + PostgreSQL/TimescaleDB

> **STATUS (2 Des 2026): RIWAYAT — di-supersede oleh `PRD-PolarBear-MASTER.md` (v2.0-master).**
> Keputusan 6 poin terbuka di §11 dokumen ini sudah diputuskan dan masuk registry DR-22 s/d DR-27 di dokumen master. Detail teknis (crate, SQL TimescaleDB, struktur proyek, cut-over) di dokumen ini tetap valid sebagai referensi implementasi.

| | |
|---|---|
| **Dokumen** | Rencana migrasi teknologi server PolarBear |
| **Versi** | 1.0 — diputuskan bersama owner (2 Desember 2026) |
| **Referensi** | `PRD-PolarBear.md` v1.2 (fitur F1–F10, kriteria penerimaan, milestone) |
| **Keputusan owner** | Server: Python → **Rust**. Database: SQLite → **PostgreSQL + TimescaleDB**. Firmware ESP32: **tetap MicroPython** |

---

## 1. Ringkasan Keputusan

| Komponen | v1.5 (sekarang) | Target (SaaS) | Alasan singkat |
|---|---|---|---|
| Bahasa server | Python (FastAPI) | **Rust (Axum)** | Performa stabil & memory-safe menangani banyak request; satu binary; tanpa GIL |
| Database | SQLite (WAL) | **PostgreSQL 16 + TimescaleDB** | Data relasional + time-series dalam **satu** database; hypertable, kompresi, retensi native |
| Firmware ESP32 | MicroPython (`main.py`) | **MicroPython (tetap)** | Keputusan owner; Modbus MicroPython sudah teruji di lapangan (SPF 5000 ES) |
| Profil register map | JSON di repo | JSON di repo, **format sama persis** | Rust membaca via `serde` — tidak ada perubahan format, profil PRD §9 langsung dipakai |
| Dashboard | `dashboard.html` vanilla JS polling 3 detik | Dilayani Rust sebagai static file; rebuild UI belakangan | Kontrak API sama → dashboard lama tetap jalan selama migrasi |
| Reverse proxy / HTTPS | Rencana: Caddy | Caddy (tetap) | Otomatis Let's Encrypt |
| Telegram & Open-Meteo | HTTP call | `reqwest` ke API yang sama | Layanan eksternal tidak berubah |

Prinsip migrasi: **yang berubah hanya "isi mesin"** — kontrak API, format profil, dan firmware tidak diubah. Fitur F1–F10 beserta kriteria penerimaannya di PRD tetap menjadi standar sukses.

---

## 2. Keputusan Time-Series: TimescaleDB, bukan InfluxDB

**Verdict: PostgreSQL + TimescaleDB.** Alasan utamanya bukan soal performa — pada skala PolarBear (±10 tulisan/detik untuk 30 device) keduanya santai — tetapi **bentuk data PolarBear**:

1. Sekitar 80% data PolarBear itu **relasional**: users, devices, langganan, komando, audit, profil. Kalau readings dipisah ke InfluxDB, setiap fitur laporan (F9 bulanan per sumber, F10 hemat) harus menggabungkan dua sistem di level aplikasi.
2. Fitur laporan/hemat butuh **join** `readings × devices × users` — di TimescaleDB ini satu query SQL biasa; di InfluxDB tidak bisa (harus di-merge manual di Rust).
3. Satu database = satu backup (`pg_dump`), satu migrasi skema (`sqlx migrate`), satu kredensial. Menambah InfluxDB berarti menambah sistem kedua yang harus di-backup, di-monitor, dan diamankan.
4. Ekosistem Rust: `sqlx` + PostgreSQL sangat matang (query type-checked saat kompilasi); crate InfluxDB jauh tidak seaktif itu.
5. Risiko platform: InfluxDB sedang dalam masa transisi besar (Flux deprecated, v3 IOx berubah cepat) — memilihnya sekarang berarti mempertaruhkan format data ke platform yang masih bergerak. TimescaleDB stabil karena tinggal PostgreSQL.

| Aspek | PostgreSQL + TimescaleDB | InfluxDB |
|---|---|---|
| Join dengan users/devices/audit | SQL native | Tidak bisa — merge di aplikasi |
| Bahasa query | SQL (type-checked via sqlx) | Flux (deprecated) / InfluxQL / v3 SQL |
| Downsampling | Continuous aggregates native | Task/Flux |
| Retensi raw 30 hari | `add_retention_policy` (satu baris) | Bucket retention (juga mudah) |
| Kompresi | Native, segmentby device_id, 90%+ | Native |
| Backup/ops | `pg_dump` satu database | Backup sistem kedua, terpisah |
| Ekosistem Rust | sqlx / tokio-postgres matang | Crate influxdb kurang aktif |
| Lisensi | Core Apache-2; fitur TSL gratis untuk self-host single-node | OSS v3 masih berubah-ubah |
| Kecocokan skala G5 (10 client / 30 device) | Lebih dari cukup | Overkill + biaya operasional sistem kedua |

Kapan InfluxDB lebih tepat: kalau sistemnya *hanya* time-series murni tanpa data relasional, skala ribuan device, atau tim sudah sangat mahir Flux. Itu bukan profil PolarBear.

---

## 3. Stack Rust — Crate Terpilih

| Kebutuhan | Crate | Catatan |
|---|---|---|
| HTTP framework | `axum` | Runtime tokio, middleware `tower`, paling banyak diadopsi saat ini |
| Async runtime | `tokio` | Bawaan axum, satu ekosistem |
| Database | `sqlx` (feature `postgres`, `runtime-tokio`) | Query dicek saat kompilasi + migrasi skema bawaan |
| Serialisasi | `serde`, `serde_json` | Profil JSON, payload ingest, config |
| Password hash | `argon2` | Argon2id — sekaligus memperbaiki plaintext v1.5 |
| HTTP client | `reqwest` (feature `json`) | Telegram Bot API + Open-Meteo |
| Rate limit | `tower-governor` | Endpoint login & publik |
| Static files | `tower-http` (`ServeDir`, `TraceLayer`) | Dashboard & login HTML |
| Logging | `tracing` + `tracing-subscriber` | Terstruktur, level per modul |
| Job internal | `tokio::time::interval` | Snapshot `daily_energy`, reminder H-7/H-1, refresh cuaca — tanpa dependensi cron eksternal |
| Config | `dotenvy` | Env sederhana, kredensial via `.env` |

Alternatif yang dipertimbangkan dan alasannya ditolak:
- **actix-web** — matang dan cepat, tapi runtime-nya sendiri; cukup satu ekosistem (tokio) untuk satu tim kecil.
- **rocket** — ergonomis, tapi ekosistem middleware lebih kecil dari axum/tower.
- **teloxide** — framework bot penuh; PolarBear hanya *mengirim* pesan, `reqwest` cukup.
- **SeaORM** — ORM; pada proyek ini query-nya sedikit dan nilainya di SQL mentah, `sqlx` saja lebih langsung.

Catatan arsitektur: **tanpa Redis** — rate limit in-process, cache cuaca di tabel Postgres. Pada skala G5 satu proses Rust cukup; Redis baru dipertimbangkan kalau nanti butuh multi-instance.

---

## 4. Struktur Proyek Server (Rust)

```
polarbear-server/
├─ Cargo.toml
├─ .env                    (DATABASE_URL, SECRET, TELEGRAM default, dll.)
├─ migrations/             (migrasi skema SQLx — Postgres/TimescaleDB)
├─ profiles/               (JSON register map — format sama dengan PRD §9)
│   ├─ growatt_spf5000es.json
│   ├─ growatt_spf6000plus.json
│   └─ deye_sun66k_og.json
├─ static/                 (dashboard.html, login.html — dipindah dari v1.5)
├─ src/
│  ├─ main.rs              (router, state, ServeDir static)
│  ├─ config.rs            (env, path profil)
│  ├─ db.rs                (pool SQLx)
│  ├─ auth.rs              (login, sesi di DB, argon2, middleware role admin)
│  ├─ devices.rs           (hash token, auth ingest, cek expires_at → 402)
│  ├─ profiles.rs          (load + validasi JSON profil via serde)
│  ├─ ingest.rs            (decode raw → readings, simpan hypertable)
│  ├─ commands.rs          (antrean write, status, read-back)
│  ├─ admin.rs             (CRUD user/device, generate token, renew, audit)
│  ├─ notify.rs            (Telegram per user + dedup event)
│  ├─ weather.rs           (Open-Meteo per lokasi + cache DB)
│  ├─ savings.rs           (F10 — hemat + tarif per user)
│  ├─ reports.rs           (laporan bulanan per sumber)
│  ├─ jobs.rs              (snapshot daily_energy, reminder H-7/H-1)
│  └─ error.rs             (tipe error → respons HTTP seragam)
```

Docker Compose: 3 service — `db` (`timescale/timescaledb:latest-pg16`), `app` (build multi-stage `rust:slim` → binary), `caddy`. Build CI: `cargo test` + `cargo clippy -D warnings` + `sqlx migrate run` di DB test + parity fixtures (lihat §7 M1).

---

## 5. Skema Data di TimescaleDB

Tabel relasional (kolom persis seperti PRD §8): `users`, `devices`, `register_profiles`, `commands`, `telegram_cfg`, `weather_cfg`, `savings_cfg`, `audit`, `daily_energy`. Yang berubah bentuk hanya `readings` — menjadi **hypertable**:

```sql
CREATE EXTENSION IF NOT EXISTS timescaledb;

-- Hypertable readings: chunk 1 hari per partisi
SELECT create_hypertable('readings', 'ts', chunk_time_interval => INTERVAL '1 day');

-- Kompresi native setelah 7 hari (per device agar kolom query tetap cepat)
ALTER TABLE readings SET (timescaledb.compress, timescaledb.compress_segmentby = 'device_id');
SELECT add_compression_policy('readings', INTERVAL '7 days');

-- Retensi raw 30 hari (sesuai PRD §8); daily_energy tetap permanen
SELECT add_retention_policy('readings', INTERVAL '30 days');

-- Agregat per jam untuk grafik histori — dikelola TimescaleDB otomatis
CREATE MATERIALIZED VIEW readings_hourly WITH (timescaledb.continuous) AS
SELECT device_id,
       time_bucket(INTERVAL '1 hour', ts) AS bucket,
       avg(pv_w)   AS pv_avg,   max(pv_w)   AS pv_max,
       avg(load_w) AS load_avg, max(load_w) AS load_max,
       min(soc)    AS soc_min,  max(soc)    AS soc_max,
       avg(grid_v) AS grid_avg, max(inv_temp) AS temp_max
FROM readings
GROUP BY device_id, bucket;

SELECT add_continuous_aggregate_policy('readings_hourly',
       start_offset => INTERVAL '3 hours', end_offset => INTERVAL '1 hour',
       schedule_interval => INTERVAL '30 minutes');
```

Catatan penting:
- **`daily_energy` tetap tabel biasa** (bukan aggregate dari readings): diisi snapshot register energi inverter (`epv_today`, `acchr_today`, `bat_dis_today`, `acdis_today`) oleh job rollover tengah malam — lebih akurat daripada mengintegral daya, karena angkanya datang langsung dari meteran inverter. `hemat_kwh` dihitung dari tabel ini (rumus F10).
- Ingest ±10 baris/detik pada skala G5 — santai untuk Axum+SQLx. Kalau ingin hemat I/O, buffer kecil per device lalu insert batch tiap 5 detik (opsional, M4).
- Grafik histori F9 baca dari `readings_hourly` (ringan), panel real-time tetap dari state terakhir per device.

---

## 6. Kontrak API & Firmware — Tidak Berubah

Ini bagian terpenting dari rencana ini: **migrasi server tidak menyentuh perangkat sama sekali.**

| Kontrak | Isi | Status |
|---|---|---|
| Device → server | `POST /api/ingest`, header `X-Device-Token`, body raw arrays `{ok, slave, input_raw[], holding_raw[]}` | Sama persis — firmware MicroPython tidak berubah karena ganti bahasa server |
| Server → device | `{id, reg, value}` → ESP32 eksekusi FC6 + read-back FC3 3x | Sama persis |
| Paket habis | HTTP **402** → ESP32 kosongkan offline buffer + backoff panjang | Sama persis |
| Dashboard/client | `/api/latest`, `/api/history`, `/api/settings`, `/api/commands`, `/api/export`, dst. (PRD §8) | Path & bentuk payload sama → `dashboard.html` v1.5 dilayani Rust tanpa rewrite di awal |
| Profil register | JSON PRD §9 | Format sama, dibaca `serde` |

Perubahan firmware yang memang sudah direncanakan (bukan akibat migrasi): payload raw v2, portal provisioning WiFi + PIN admin (O5), respons 402.

---

## 7. Fase Implementasi (M0–M5, revisi)

| Fase | Isi | Selesai bila | Estimasi* |
|---|---|---|---|
| **M0 — Scaffold & infra** | Proyek Rust (Axum + SQLx) + Docker Compose (db/app/caddy); migrasi skema awal; port data SQLite v1.5 → Postgres; CI (test, clippy, parity fixtures); `/health` | Server kosong jalan di VPS: health hijau, DB terhubung, data lama terbaca | 1 mgg |
| **M1 — Fondasi profil (Rust)** | Modul `profiles` + `ingest` + decoder; firmware raw v2; payload legacy tetap diterima; deploy **paralel di samping v1.5** untuk device milik sendiri | Nilai decode raw identik dengan v1.5 pada device yang sama (fixture + paralel) | 2–3 mgg |
| **M2 — Multi-tenant** | `auth` (argon2, sesi DB), `admin`, token per device (hash), scoping semua endpoint | Uji negatif isolasi lolos semua | 2 mgg |
| **M3 — Langganan** | `expires_at`, enforcement 402, daftar kadaluarsa, preset 1/3/6/12 + manual, reminder H-7/H-1 (`jobs`) | Device kadaluarsa berhenti & aktif lagi tanpa reboot | 1 mgg |
| **M4 — Telegram + Cuaca + Energi + Hemat** | `notify`, `weather`, `savings`, `reports`; snapshot `daily_energy`; sinkron cuaca F10 | Alert sampai bot pemilik; panel cuaca & hemat tidak membuat dashboard error | 2–3 mgg |
| **M5 — Hardening & cut-over** | HTTPS/Caddy live, rate limit, backup `pg_dump` harian, portal provisioning, cut-over permanen dari v1.5; onboarding device pertama client | G1–G5 tercapai; v1.5 berhenti dengan aman | 1–2 mgg |

\* Estimasi kasar 1 orang part-time yang sudah nyaman Rust; tambah buffer 30–50% kalau Rust masih baru. Bukan janji — dipakai hanya untuk urutan kerja.

---

## 8. Strategi Data & Cut-Over

1. **Port data (M0):** script one-off Python `port_sqlite_to_pg.py` — baca SQLite v1.5, tulis ke Postgres via `COPY`: readings dengan timestamp asli masuk hypertable, users/devices ikut. Baris rusak/gap dilewati dan dilaporkan, tidak diamankan dengan tebak-tebakan.
2. **Uji paralel (M1):** Rust jalan di VPS yang sama di belakang Caddy (path/hostname berbeda). ESP32 milik owner diarahkan ke Rust selama ±7 hari; nilai decode dibandingkan harian dengan v1.5 — parity di dunia nyata, bukan cuma fixture CI.
3. **Cut-over (M5):** parity 7 hari bersih → route Caddy dipindah ke Rust; container v1.5 dihentikan; file SQLite disimpan sebagai cadangan.
4. **Rollback:** via portal provisioning (PIN admin), ESP32 diarahkan kembali ke v1.5 — target ≤ 5 menit, tanpa flash ulang.

---

## 9. Risiko Migrasi & Mitigasi

| Risiko | Dampak | Mitigasi |
|---|---|---|
| Kurva belajar Rust (kalau masih baru) | Fase molor | Mulai dari vertical slice kecil (M0–M1); crate mainstream; batasi scope per fase; CI sejak hari pertama |
| Parity decode beda tipis (scale/rounding/signed) | Angka dashboard beda dari v1.5 | Fixtures dari dump asli device + uji paralel 7 hari; beda terkecil pun dianalisis sebelum cut-over |
| Lisensi TimescaleDB (TSL) | Kekhawatiran lisensi | Self-host single-node gratis untuk skala PolarBear; core Apache-2 tetap ada sebagai fallback |
| Data lama v1.5: gap/rusak | Histori bolong | Port hanya baris valid; gap didokumentasikan; laporan mulai bersih dari tanggal cut-over |
| Burst ingest saat device reconnect (offline buffer) | Spike tulisan | Insert batch + rate aman; TimescaleDB santai di volume ini |
| Satu proses DB di VPS kecil | DB jadi titik gagal tunggal | `pg_dump` harian + healthcheck compose + retensi/kompresi menjaga ukuran |

---

## 10. Yang TIDAK Berubah

- Firmware ESP32 **tetap MicroPython** — tidak ada Rust di sisi perangkat.
- Format profil register map JSON (PRD §9) — dipakai Rust apa adanya.
- Kontrak API device & dashboard — jadi dashboard v1.5 tetap hidup selama transisi.
- Caddy/HTTPS, Telegram Bot API, Open-Meteo.
- Fitur F1–F10, kriteria penerimaan, dan tujuan G1–G5 di PRD — yang diganti hanya implementasi di dalamnya.

---

## 11. Core Features — Agenda Mematikan Berikutnya (sebelum diskusi design)

Sesuai arahan owner ("matangkan dulu core features"), enam poin ini perlu difix sebelum masuk rancangan design aplikasi:

| # | Hal yang perlu diputuskan | Fitur | Catatan |
|---|---|---|---|
| 1 | Semantik register charge baterai Growatt (finalisasi rumus F10) | F10 | Cocokkan register `chg` vs `epv`/`acchr` saat data nyata M1; fallback sudah disepakati di PRD |
| 2 | Set grafik final dashboard + rentang waktu (24 jam / 7 hari / 30 hari) | F9 | Menentukan apakah cukup `readings_hourly` |
| 3 | Daftar setting writable yang tampil di UI + urutan prioritas | F5 | Per profil; `danger` diberi konfirmasi ekstra |
| 4 | Alur onboarding device di panel admin (checklist langkah admin) | F1 | Profil → token → assign → expiry, satu halaman |
| 5 | Tarif listrik: flat per user dulu, bertingkat (daya 1300/2200 VA) belakangan | F10 | Flat sudah cukup untuk MVP hemat |
| 6 | Scope i18n ID/EN: daftar teks UI + letak toggle | F9 | Kamus tunggal, tidak hard-code |

Kalau enam poin ini fix, berikutnya langsung ke rancangan design (wireframe dashboard, panel admin, alur provisioning).
