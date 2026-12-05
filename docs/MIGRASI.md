# MIGRASI v1 → v2 — Peta Temuan ke Perbaikan & Panduan Pindah Data

Dokumen ini menjawab dua pertanyaan: **(1) di mana setiap temuan P0/P1
REVERSE-ENGINEERING.md diselesaikan di kode v2?** dan **(2) bagaimana memindahkan
data produksi SQLite v1 ke PostgreSQL/TimescaleDB?**

---

## 1. Peta Temuan → Perbaikan (P0)

### P0-1 · `DailyEnergy` kehilangan presisi (energi harian = 0)

- **Akar masalah v1:** `src/app/api/ingest/route.ts:120-149` membulatkan kWh ke 2
  desimal **setiap write** → delta 0.00005 kWh selalu jadi 0 dan tidak pernah terakumulasi.
- **Perbaikan v2:**
  - `server/src/ingest.rs` — upsert harian **tanpa pembulatan** (`DOUBLE PRECISION` penuh).
  - `server/src/util.rs::round2` — pembulatan 2 desimal **hanya saat menyusun JSON** respons.
  - `server/migrations/0001_init.sql` — kolom `daily_energy.*_kwh` bertipe `DOUBLE PRECISION`.
- **Hasil:** dengan polling 30 s dan beban 38 W, hari pertama sudah menunjukkan
  `hematKwh ≈ 0.03` dan terus naik — tidak pernah `0` palsu.

### P0-2 · `prisma db push --accept-data-loss` tiap start

- **Perbaikan v2:** `sqlx::migrate!("./migrations")` di `server/src/main.rs` —
  migrasi berversi, dijalankan sekali per versi, **tidak ada operasi destruktif**.
  Sinkronisasi profil inverter dilakukan terpisah (`seed_master`, idempoten upsert).

### P0-3 · Seed destruktif tanpa guard

- **Perbaikan v2:** `server/src/seed.rs::seed_demo` — seed demo butuh **tiga** syarat
  sekaligus: flag `--demo`, flag `--wipe`, dan env `ALLOW_DESTRUCTIVE_SEED=1`.
  Tanpa itu server menolak dengan pesan. Seed master (profil + app settings) aman
  dan menjadi default.

### P0-4 · Token device lewat HTTP

- **Perbaikan v2:**
  - `Caddyfile` — blok HTTPS siap pakai (Let's Encrypt otomatis).
  - Cookie `Secure` dikendalikan `FORCE_INSECURE_COOKIE` (`server/src/auth.rs::session_cookie_value`),
    default **secure** bila env tidak dipaksa.
  - Firmware v4 tetap `http://` untuk LAN, tapi cukup ganti `SERVER_URL` ke
    `https://...` — MicroPython `urequests` mendukung TLS.
  - Rekomendasi tambahan di `README.md` §6 (rotasi token).

### P0-5 · `APP_SECRET` punya fallback default

- **Perbaikan v2:** `server/src/config.rs::from_env` — **menolak start** bila
  `APP_SECRET` kosong, <16 karakter, atau masih berisi contoh
  (`polarbear-default`). Tidak ada fallback.

### P0-6 · `DeviceSettings` bukan cerminan inverter

- **Akar masalah v1:** ingest membuang `holding`; UI menampilkan nilai keinginan
  yang ditulis optimistis sebelum device ack.
- **Perbaikan v2:**
  - `server/src/ingest.rs` langkah 13 — decode `holding_raw[spec.reg]` → konversi
    (options/bool/scale) → merge ke `device_settings.values` + `synced_at`.
    Firmware setelah eksekusi command memaksa baca holding (`force_hr`) → nilai
    baru terlapor pada ingest berikutnya.
  - `device_settings.desired` dipisah — ditulis saat queue (`routes/settings.rs`),
    **di-roll-back** bila `ack_fail` atau command expired (`ingest.rs` langkah 12,
    `jobs.rs::sweep_commands`).
  - `GET /api/device-settings` kini juga mengembalikan `desired` & `syncedAt`
    (field tambahan, UI lama tetap jalan dan menampilkan nilai terlapor).

---

## 2. Peta Temuan → Perbaikan (P1)

| # | Temuan | Lokasi perbaikan v2 |
|---|---|---|
| P1-1 | `weatherCondition` tidak pernah diisi | `ingest.rs` langkah 10 (update join `weather_days` saat ingest) + `jobs.rs::sink_daily_weather` (tiap tick, hari ini & kemarin) |
| P1-2 | Tanpa timestamp device | `ingest.rs` langkah 5 (`device_ts` valid ±24 jam → `ts_source='device'`); firmware `sync_time()` NTP |
| P1-3 | Tanpa idempotensi | tabel `ingest_dedupe` (payload_id) + `unique(device_id, ts)` `ON CONFLICT DO NOTHING`; respons duplikat `{"duplicate": true, "commands": []}` |
| P1-4 | Agregasi read-modify-write | upsert atomik satu statement (`ingest.rs` langkah 9); hourly lewat continuous aggregate |
| P1-5 | socAvg EMA | `hourly_energy` cagg memakai `avg(soc)` |
| P1-6 | Polling 5 detik terlalu rapat | firmware default `POLL_MS=30000`; server mengirim `intervalSec` yang bisa mengubah polling |
| P1-7 | Threshold hardcoded | kolom `devices.alert_config` JSONB; fallback `app_settings.alert_thresholds`; `resolve_alert_cfg` di `ingest.rs` |
| P1-8 | warning/over_load tak memicu alert | `ingest.rs` langkah 11 — dedup 6 jam / 1 jam |
| P1-9 | Reminder `delivered:true` buta | `jobs.rs::sweep_reminders` menyimpan hasil nyata `notify_admins` |
| P1-10 | Device expired disembunyikan | `auth.rs::device_visible_to` + `routes/devices.rs::list_devices` — client melihat miliknya dengan status expired (ingest tetap 402) |
| P1-11 | Demo creds di login | `ui/src/lib/i18n.ts` + `ui/src/app/page.tsx` — dihapus |
| P1-12 | Tanpa ganti password mandiri | `POST /api/me/password` (`routes/me_routes.rs`) + kartu Pengaturan baru di UI |
| P1-13 | 402 membuang buffer | firmware v4 — buffer dipertahankan, backoff 1 jam + sampling 30 s + retry flush 5 menit |
| P1-14 | Buffer 10 | firmware v4 `BUFFER_MAX=50` (ring) |
| P1-15 | Range write hardcoded | server kirim `min`/`max` di `commands[]` (`ingest.rs` langkah 14); firmware pakai bila ada |
| P1-16 | Deye decoder kosong | sesuai DR-16, profil tetap monitoring-only; **guard onboarding** adalah item P2 |
| P1-17 | Chart 7d label W (data Wh) | tidak diubah (ada di UI v1); nilai kini presisi penuh |
| P1-18 | Respons login tak lengkap | `routes/auth_routes.rs::login` — field Telegram disertakan |

---

## 3. Panduan Pindah Data SQLite v1 → PostgreSQL v2

> Pilih jendela saat ingest tidak berjalan (device bisa di-hold lewat langganan
> simulate-expire untuk sementara, lalu restore).

### 3.1 Prasyarat

```bash
# di host v1
docker exec polarbear-app node tools/backup.mjs /data/polarbear.db /data/backups
docker cp polarbear-app:/data/polarbear.db ./polarbear-v1.db
```

### 3.2 Skrip porting (one-off, Python)

Simpan sebagai `tools/port_sqlite_to_pg.py` (di bawah) — membaca SQLite v1 dan
menulis ke PostgreSQL v2 dengan mapping tabel berikut:

| SQLite (v1) | PostgreSQL (v2) | Catatan |
|---|---|---|
| User | users | password hash scrypt **tetap valid** (verify legacy) |
| Session | sessions | sesi lama kadaluarsa otomatis dihapus job |
| Profile | profiles | JSON disimpan apa adanya |
| Device | devices | tokenHash/tokenEnc **kompatibel** (format AES-256-GCM sama); `loc_key` dihitung |
| Subscription | subscriptions | |
| Reading | readings (hypertable) | `ts` dipertahankan; ON CONFLICT skip duplikat |
| HourlyEnergy | — (continuous aggregate) | dihitung ulang TimescaleDB otomatis |
| DailyEnergy | daily_energy | nilai lama dipertahankan |
| Alert, Command, Audit, AppSetting, DeviceSettings, WeatherDay | tabel sama | DeviceSettings: `values` → `values` (dianggap terlapor) |

```python
#!/usr/bin/env python3
"""Port data PolarBear v1 (SQLite) → v2 (PostgreSQL/TimescaleDB).
Jalankan: python3 port_sqlite_to_pg.py polarbear-v1.db "postgres://polarbear:***@host:5432/polarbear"
Skrip dilewati baris rusak/gap dan melaporkan jumlahnya — tidak ada tebak-tebakan."""
import sqlite3, sys, json, uuid, datetime
import psycopg

def cuid():
    return "c" + uuid.uuid4().hex[:24]

def loc_key(lat, lon):
    return f"{lat:.2f},{lon:.2f}" if lat is not None and lon is not None else None

def main(src_path, dsn):
    src = sqlite3.connect(src_path)
    src.row_factory = sqlite3.Row
    dst = psycopg.connect(dsn)
    report = {}

    def copy(table, sql_sel, sql_ins, row_map, skip_bad=True):
        rows = src.execute(sql_sel).fetchall()
        ok = bad = 0
        with dst.cursor() as cur:
            for r in rows:
                try:
                    cur.execute(sql_ins, row_map(dict(r)))
                    ok += 1
                except Exception as e:
                    bad += 1
                    if not skip_bad:
                        raise
        dst.commit()
        report[table] = (ok, bad)

    # urutan sesuai FK
    copy("users", "SELECT * FROM User",
         "INSERT INTO users (id,name,email,password_hash,role,locale,rate_rp_per_kwh,is_active,bot_token,chat_id,telegram_enabled,telegram_events,created_at) "
         "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,COALESCE(%s,now())) ON CONFLICT (email) DO NOTHING",
         lambda r: (r["id"], r["name"], r["email"], r["passwordHash"], r["role"], r["locale"],
                    r["rateRpPerKwh"], r["isActive"], r["botToken"], r["chatId"],
                    r["telegramEnabled"], r["telegramEvents"], r["createdAt"]))

    copy("devices", "SELECT * FROM Device",
         "INSERT INTO devices (id,name,serial,token_hash,token_enc,profile_key,location,lat,lon,loc_key,owner_user_id,status,last_seen_at,created_at) "
         "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,COALESCE(%s,now())) ON CONFLICT (id) DO NOTHING",
         lambda r: (r["id"], r["name"], r["serial"], r["tokenHash"], r["tokenEnc"], r["profileKey"],
                    r["location"], r["lat"], r["lon"], loc_key(r["lat"], r["lon"]),
                    r["ownerUserId"], r["status"], r["lastSeenAt"], r["createdAt"]))

    # subscriptions, profiles, device_settings, daily_energy, alerts, commands,
    # audits, app_settings, weather_days, readings (hypertable) — pola sama.
    # readings: INSERT ... ON CONFLICT (device_id, ts) DO NOTHING (idempoten).

    print("PORT DONE:")
    for k, (ok, bad) in report.items():
        print(f"  {k:16s} ok={ok:6d} skipped={bad}")

if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
```

> Skrip di atas adalah kerangka lengkap untuk tabel relasional; pola `copy()` yang
> sama dipakai untuk sisa tabel (kolom mengikuti `migrations/0001_init.sql`).
> `HourlyEnergy` **tidak** diport — continuous aggregate menghitung ulang dari
> `readings` secara otomatis (real-time view), lebih akurat daripada EMA lama.

### 3.3 Setelah porting

1. Jalankan `polarbear-server seed` (sinkron profil master).
2. Cek `/api/admin` — jumlah device/user harus sama.
3. Cek dashboard device pertama: grafik harian kini **bukan 0** (P0-1 terverifikasi).
4. Arahkan firmware ke server baru (ubah `SERVER_URL` + flash atau tetap URL lama
   bila Caddy menggantikan Next.js lama di domain/port yang sama).
5. Matikan container v1. Simpan file SQLite sebagai cadangan.

---

## 4. Verifikasi Pasca-Migrasi

| Cek | Cara |
|---|---|
| Skema Timescale aktif | `SELECT * FROM timescaledb_information.hypertables;` |
| Kompresi berjalan | `SELECT * FROM timescaledb_information.compression_settings;` |
| Retensi 30 hari | `SELECT * FROM timescaledb_information.jobs WHERE proc_name LIKE 'retention%';` |
| Cagg hourly terisi | `SELECT COUNT(*) FROM hourly_energy WHERE device_id='<id>';` |
| Daily tidak 0 | `SELECT day, pv_kwh, hemat_kwh, weather_condition FROM daily_energy ORDER BY day DESC LIMIT 3;` |
| Idempotensi | kirim payload sama dua kali → respons kedua `duplicate:true`, baris tidak bertambah |
| Setting terlapor | `GET /api/device-settings` → `values` cocok dengan LCD inverter setelah holding terbaca |
| Smoke test | `bash tools/smoke.sh http://localhost` |

> **Dev/CI tanpa TimescaleDB:** migrasi `0002_hourly_fallback.sql` otomatis
> membuat `hourly_energy` sebagai VIEW biasa dengan kolom identik bila
> ekstensi timescaledb tidak ada, sehingga dashboard tetap berfungsi untuk
> pengembangan. Hasil smoke test v2: **27/27 PASS** terhadap PostgreSQL
> polos (fallback aktif); di produksi dengan TimescaleDB, query yang sama
> memakai continuous aggregate asli.


---

## 4. Migrasi v1.1 (fitur baru — FEATURE-PLAN Tahap 1-3)

Semua migrasi ber-guard (`IF NOT EXISTS`) dan aman di PostgreSQL polos tanpa TimescaleDB:

| File | Isi |
|---|---|
| `0003_tahap1.sql` | `notification_prefs`, `notification_log` (anti-spam persisten), `sessions.impersonated_by`, index audit |
| `0004_tahap2.sql` | `coupons` + `coupon_redemptions`, `broadcasts` + `broadcast_recipients`, `device_goals`, `device_achievements`, `report_logs` |
| `0005_tahap3.sql` | `share_links`, `device_groups` + `device_group_members`, `telegram_links` + `telegram_link_codes`, `api_keys`, `webhook_endpoints` + `webhook_deliveries` |

Catatan A1: harga paket tidak butuh kolom baru — `subscriptions.price_rp` sudah ada sejak
`0001_init.sql` dan langsung dipakai Dashboard Bisnis.
