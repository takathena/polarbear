# API.md — Kontrak API PolarBear v2 (Rust)

> **v1.1:** semua endpoint fitur baru ditambahkan di [bagian akhir](#endpoint-v11-fitur-baru-feature-plan-tahap-13) —
> kontrak lama tidak ada yang diubah, firmware & UI lama tetap bekerja.

Bentuk permintaan/respons **identik dengan v1** kecuali yang ditandai [BARU]/[UBAH].
Firmware lama (v3) dan UI lama tetap bekerja tanpa perubahan.

Base URL produksi: `https://domainanda.com` (Caddy: `/api/*` → server Rust).

## Daftar Endpoint

| Method | Path | Auth | Fungsi |
|---|---|---|---|
| POST | `/api/auth/login` | publik | Login, set cookie `pb_session` |
| POST | `/api/auth/logout` | cookie | Hapus session |
| GET | `/api/auth/me` | cookie | Bootstrap sesi + unread |
| GET | `/api/meta` | cookie | Profil, app settings, user (admin), lokasi |
| GET | `/api/devices` | cookie | Daftar device scoped |
| GET | `/api/dashboard?deviceId=` | cookie | Paket data dashboard |
| GET | `/api/reports?deviceId=&month=` | cookie | Laporan bulanan |
| GET | `/api/export?deviceId=&type=&month=` | cookie | CSV |
| GET | `/api/alerts` / `?count=1` | cookie | Daftar/count alert |
| POST | `/api/alerts` | cookie | `read` / `readAll` / `test` |
| POST | `/api/settings` | cookie | Queue write setting |
| GET | `/api/device-settings?deviceId=` | cookie | Nilai setting + command [UBAH: +desired/syncedAt] |
| POST | `/api/device-location` | cookie | Set lokasi cuaca |
| GET | `/api/geocode?q=` | cookie | Cari kota |
| PATCH | `/api/me` | cookie | Tarif, locale, Telegram |
| POST | `/api/me/password` | cookie | **[BARU]** ganti password mandiri (P1-12) |
| GET | `/api/admin` | admin | Overview + `?audit=1&limit=&deviceId=&actor=` |
| POST | `/api/admin` | admin | Semua mutasi admin |
| POST | `/api/ingest` | `X-Device-Token` | Ingest device |
| GET | `/api/health` | publik | Health (+tick job terakhir) [UBAH: +jobs/lastJobTick] |

---

## 1. Ingest (kontrak device — terkunci + ekstensi)

```http
POST /api/ingest
Content-Type: application/json
X-Device-Token: pb_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

```json
{
  "ok": true,
  "slave": 1,
  "input_raw": [90 register Growatt / 280 register Deye],
  "holding_raw": [45 register Growatt / 280 register Deye],
  "error": null,
  "interval_sec": 30,
  "device_ts": 1764748169,
  "payload_id": "a1b2c3-000042",
  "cmd_results": [ { "id": "cm...", "ok": true, "readback": 564 } ]
}
```

- `device_ts` **[BARU — P1-2]** epoch detik UTC dari NTP device. Dipakai bila
  selisihnya ≤24 jam dari server; selain itu waktu server dipakai.
- `payload_id` **[BARU — P1-3]** unik per payload. Payload dengan id sama
  dijawab `{"ok":true,"duplicate":true,"commands":[]}` tanpa menyimpan ulang.
- Panjang array mengikuti profil. Growatt: 90 `input_raw` + 45 `holding_raw`.
  Deye (`READ_MODE="holding"` di firmware): satu blok holding 0–279 dengan
  indeks absolut, dikirim sebagai `input_raw` **dan** `holding_raw`.
- Mode legacy `{pvW, loadW, battW, soc, gridW, tempC}` tetap diterima.

Respons 200:

```json
{
  "ok": true,
  "readingId": "cm...",
  "ts": "2026-12-03T06:49:29.000Z",
  "intervalSec": 30,
  "bufferedMode": false,
  "commands": [
    { "id": "cm...", "reg": 35, "value": 564, "min": 500, "max": 580 }
  ]
}
```

- `min`/`max` **[BARU — P1-15]** rentang aman register dari profil (raw unit);
  firmware v4 memakainya menggantikan `WRITE_ALLOWED`.

Status: `200` diterima · `400 invalid_body` · `401 missing_token/invalid_token` ·
`402 subscription_expired` · `429 rate_limited` (default 120/menit/token).

Perilaku penting v2:
- Reading **idempoten per `(device_id, ts)`** — retry/buffer ulang tidak menggandakan baris.
- `device_settings.values` diperbarui dari `holding_raw` **setiap ingest yang
  membawa holding** (P0-6) — nilai di UI = nilai inverter.
- Agregasi harian atomik + presisi penuh (P0-1/P1-4); hourly dari continuous
  aggregate TimescaleDB (P1-4/P1-5).
- Alert: `low_soc` (12 jam), `high_temp` (6 jam), `fault` (1 jam),
  `warning` **[BARU]** (6 jam), `over_load` **[BARU]** (1 jam) — ambang dari
  `devices.alert_config` atau `app_settings.alert_thresholds` (P1-7/P1-8).

## 2. Ganti Password Mandiri [BARU — P1-12]

```http
POST /api/me/password
{ "oldPassword": "lama", "newPassword": "minimal-8-karakter" }
```

`200 {"ok":true}` · `400 password_min` · `401 invalid_credentials`.
Sesi perangkat lain dihapus (sesi saat ini dipertahankan).

## 3. Queue Setting (P0-6)

`POST /api/settings` — semantik berubah di sisi **penyimpanan** (respons sama):

- Sebelumnya: `DeviceSettings.values` ditimpa optimistis sebelum device ack.
- Kini: keinginan disimpan di `device_settings.desired`; `values` = nilai
  TERLAPOR yang disinkronkan dari `holding_raw`.
- Error sama: `400 not_writable/out_of_range/bad_value`, `428 danger_confirm_required`,
  `429 rate_limited (retryInSec)`, `409 queue_busy`.

## 4. Device Settings [UBAH]

`GET /api/device-settings?deviceId=` kini mengembalikan:

```json
{
  "values":   { "bulk_v": 56.4, "output_source_priority": "SBU" },
  "desired":  { "bulk_v": 57.0 },
  "syncedAt": "2026-12-03T06:49:31.000Z",
  "pending":  [ ... ],
  "recent":   [ ... ]
}
```

`values` = terlapor (cocok LCD setelah holding terbaca). UI lama aman karena hanya
membaca `values`, `pending`, `recent`.

## 5. Devices (P1-10)

`GET /api/devices` — client kini **juga melihat device miliknya yang expired**
(bentuk field sama, `subscription.status = "expired"`, `daysLeft ≤ 0`) supaya bisa
menampilkan banner "hubungi owner". Admin tetap melihat semua.

## 6. Admin

Semua action v1 tetap ada: `onboard`, `regenerate-token`, `reveal-token`,
`activate-subscription`, `update-subscription`, `simulate-expire`,
`restore-subscription`, `revoke-subscription`, `assign-device`, `update-device`,
`set-device-location`, `create-user`, `reset-password`, `set-user-active`,
`update-user`, `update-settings`, `test-admin-telegram`, `simulate-ingest`.

Ekstensi kecil:
- `onboard` menerima `lat`/`lon` → `loc_key` otomatis.
- `simulate-ingest` memanggil ingest internal (bukan HTTP ke diri sendiri).

## 7. Health [UBAH]

```json
{
  "ok": true, "service": "polarbear", "version": "2.0.0-rust",
  "db": "up", "time": "…",
  "jobs": "enabled",
  "lastJobTick": "2026-12-03T06:49:00.000Z"
}
```

## 8. Kode Error

| Kode | Arti |
|---|---|
| `unauthorized` | cookie tidak valid |
| `forbidden` | bukan admin |
| `missing_fields` / `missing_deviceId` | input kurang |
| `not_found` | device tidak ada / bukan milik user |
| `subscription_expired` (402) | langganan tidak aktif |
| `rate_limited` | 429 ingest 120/menit atau setting 1/10 detik |
| `queue_busy` | masih ada command in-flight |
| `out_of_range` / `bad_value` / `not_writable` | validasi profil |
| `danger_confirm_required` (428) | setting berisiko tanpa konfirmasi |
| `password_min` | password < 8 karakter |
| `decrypt_failed` | `APP_SECRET` berubah → token tak bisa di-reveal |
| `duplicate` (field) | payload_id sudah pernah diproses |

## 9. Perubahan Timezone & Waktu

- Semua timestamp respons tetap ISO-8601 UTC dengan milidetik (`...Z`).
- Batas hari tetap **WIB (+7)** — dihitung server (`start_of_jakarta_day`), bukan
  workaround chart lagi di sisi server.
- `daily_energy.day` = tanggal WIB (DATE).`hourly_energy.hour_ts` = bucket jam UTC.


---

## Endpoint v1.1 (fitur baru — FEATURE-PLAN Tahap 1-3)

Semua respons JSON. Auth cookie kecuali ditandai lain. Admin-only ditandai [admin].

### Tahap 1

| Method | Path | Auth | Fungsi |
|---|---|---|---|
| GET | `/api/notification-prefs` | cookie | Saklar 5 aturan notifikasi pintar (default: semua ON kecuali morning) |
| POST | `/api/notification-prefs` | cookie | Ubah saklar — body `{morningOn?, pvAnomalyOn?, nightLoadOn?, batteryOn?, goodNewsOn?}` |
| GET | `/api/admin/stats` | [admin] | MRR berjalan/bulan-lalu, growth %, device aktif/habis, habis-7-hari (dgn pemilik), revenue12 |
| GET | `/api/admin/users?search=` | [admin] | Daftar user + jumlah device |
| POST | `/api/admin/users` | [admin] | `{action:"reset-password", userId}` → `tempPassword` sekali-lihat (semua sesi target dicabut); `{action:"toggle-active", userId}` |
| POST | `/api/admin/impersonate` | [admin] | Mulai mode bantuan → cookie baru; sesi ditandai `impersonated_by` |
| POST | `/api/admin/impersonate-stop` | cookie | Kembali ke sesi admin |
| GET | `/api/compare?deviceId=&month=` | cookie | B4: dua deret bulan + ringkasan % (adil: alignedDays) + best/worst 5 hari |

Sesi impersonasi: `/api/auth/me` memuat `user.impersonated: true`; endpoint tulis
(`/api/settings`, `/api/me`, `/api/me/password`, `/api/device-location`) menolak dengan
`403 impersonation_read_only`.

### Tahap 2

| Method | Path | Auth | Fungsi |
|---|---|---|---|
| GET | `/api/goals?deviceId=&month=` | cookie | B2: goal (dgn auto), target harian, streak, kalender 30 hari, lencana |
| POST | `/api/goals` | cookie | `{deviceId, monthlyKwh}` atau `{deviceId, action:"reset"}` |
| GET | `/api/achievements?deviceId=` | cookie | Lencana + cek on-demand (lencana baru tercatat + Telegram) |
| GET | `/api/admin/coupons` | [admin] | Daftar kupon + riwayat pemakaian |
| POST | `/api/admin/coupons` | [admin] | `{action:"create", kind:"extra_days"\|"percent_discount", value, code?, maxUses?, validUntil?, note?}` · `{action:"disable", id}` · `{action:"apply", code, deviceId}` — extra_days memperpanjang expires_at (+status kembali active), audit `coupon_apply`, Telegram ke pemilik |
| GET | `/api/admin/broadcast` / `?id=` | [admin] | Riwayat / detail + status per penerima |
| POST | `/api/admin/broadcast` | [admin] | `{title, body, target:"all"\|"active"\|"expired", sendNow?}` — penerima dicatat; antrean diproses job |
| GET | `/api/report?deviceId=&month=` | cookie | B1: data laporan lengkap (utk halaman cetak A4 `/report`) |
| POST | `/api/report/send` | cookie | Kirim ringkasan laporan ke Telegram pemilik; upsert `report_logs` |

### Tahap 3

| Method | Path | Auth | Fungsi |
|---|---|---|---|
| GET / POST | `/api/share-links` | cookie | Daftar / buat (`{deviceId, expiresInDays?, label?}`) / cabut (`{action:"revoke", id}`) |
| GET | `/api/share/{token}` | **publik** | C3: status baca-saja (latest, today, hourly24); 410 bila dicabut/kedaluwarsa |
| GET / POST | `/api/groups` | cookie | C2: daftar / create·rename·add-device·remove-device·delete |
| GET | `/api/groups/dashboard?groupId=` | cookie | Agregat grup: totals + SoC rata terbobot + rincian per device + series7 |
| GET / POST / DELETE | `/api/telegram/link` | cookie | C1: status+kode aktif / buat kode `PB-XXXXXX` (15 menit) / putuskan |
| POST | `/api/telegram/simulate` | cookie | Dry-run handler bot `{text, chatId?}` → `reply` (uji tanpa Telegram asli) |
| GET / POST | `/api/api-keys` | cookie | C4: daftar / buat (kunci `pbk_…` tampil SEKALI) / `{action:"revoke", id}` |
| GET / POST | `/api/webhooks` | cookie | Daftar+log pengiriman / buat (secret tampil sekali) / delete·toggle |
| GET | `/api/v1/status?deviceId=` | **X-API-Key** | API publik baca-saja (60 req/menit; kunci bisa dibatasi device) |
| GET | `/api/v1/daily?deviceId=&month=` | **X-API-Key** | Energi harian |
| GET | `/api/v1/readings?deviceId=&hours=&limit=` | **X-API-Key** | Reading mentah |
| POST | `/api/admin/jobs/run` | [admin] | `{job:"smart"\|"gamify"\|"reports"\|"broadcast"\|"webhooks"\|"offline"\|"bot"\|"all", deviceIds?}` |
| POST / GET | `/api/webhook-echo/{nonce}` | **publik** | Penerima uji webhook: mencatat event+signature terakhir (nonce = kata sandi sederhana) |

### Webhook payload (contoh device_offline)

```json
{"event":"device_offline","time":"2026-12-05T02:14:00.000Z","device":"c1a2…","name":"Inverter Rooftop","lastSeen":null}
```

Header: `X-PolarBear-Event`, `X-PolarBear-Signature` = HMAC-SHA256(secret, raw body) hex.
Retry: 1m → 5m → 30m → 2h → 8h, maks 5 percobaan lalu `failed`.
