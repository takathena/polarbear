# Firmware ESP32 — MicroPython (tetap Python)

Firmware **TIDAK berubah bahasa** sesuai keputusan owner: ESP32 tetap memakai
MicroPython. Yang berubah hanya perilaku kecil sesuai temuan P1 pada dokumen
REVERSE-ENGINEERING.

## Perubahan v3 → v4

| Temuan | Perubahan | Detail |
|---|---|---|
| P1-2 | `device_ts` | Sinkron waktu via NTP (`pool.ntp.org`); tiap payload memuat epoch detik UTC. Server memakai waktu device untuk buffer offline. Bila NTP gagal → field tidak dikirim, server memakai waktu server (perilaku lama). |
| P1-3 | `payload_id` | ID unik per payload (`<uid chip>-<boot tag>-<seq>`). Boot tag = epoch NTP saat boot (atau random) supaya ID tidak bentrok setelah reboot. Server menolak duplikat → retry/flush ulang tidak menggandakan reading. |
| P1-14 | `BUFFER_MAX=50` | Buffer offline dinaikkan dari 10 → 50 payload (ring: yang tertua dibuang dulu). Default polling 30 s → cakupan offline ±25 menit penuh presisi. |
| P1-13 | HTTP 402 | Buffer **tidak dibuang** lagi. Saat 402, device masuk backoff 1 jam sambil tetap sampling tiap 30 detik ke buffer, dan mencoba flush ulang tiap 5 menit. Begitu langganan diaktifkan admin, semua data tersimpan masuk. |
| P1-6  | Interval server | Respons ingest `intervalSec` dipakai untuk menyetel `POLL_MS` (dibatasi 5–3600 detik). Default polling dinaikkan 5 s → **30 s** (17k → 2,9k reading/hari/device). |
| P1-15 | min/max write | Server mengirim `min`/`max` register pada tiap command; `WRITE_ALLOWED` di firmware hanya fallback. Profil baru tidak butuh flash ulang firmware. |

## Cara pakai (sama seperti v3)

1. Edit blok `EDIT DI SINI` di `main.py`: isi `SERVER_URL` (mis. `http://10.10.66.10:8080`)
   dan `DEVICE_TOKEN` dari hasil onboarding admin.
2. Upload `main.py` ke ESP32 (Thonny/mpremote/ampy). `config.json` dibuat otomatis
   oleh portal WiFi.
3. Nyalakan → portal WiFi terbuka (AP `PolarBear-XXXX`) → isi SSID + password.
4. Ganti WiFi saat berjalan: tahan tombol BOOT ≥ 3 detik.
5. Tes Modbus tanpa WiFi: `SELFTEST = True`.

## Mode register otomatis (`READ_MODE`)

Satu file firmware dipakai untuk Growatt dan Deye. Default-nya:

```python
READ_MODE = "auto"
```

Saat inverter menjawab, firmware mendeteksi layout dengan urutan paling andal:

1. **Probe FC04** (telemetri input register). Hanya Growatt SPF yang punya
   blok ini; Deye membalas exception/timeout. Isi respons juga divalidasi
   (bukan semua nol, tegangan PV wajar, SOC ≤ 100) agar Deye tidak salah
   dianggap Growatt. Bila valid → mode **input**.
2. Bila FC04 tidak menjawab → inverter dianggap **Deye/holding**, lalu
   **device type** di holding register 0 menentukan ukuran blok:
   - `0x05xx` / `0x06xx` → Deye three-phase, FC03 `0..730`
   - selain itu (`0x01xx`, `0x03xx`, dll.) → single-phase, FC03 `0..279`
3. **Fingerprint telemetri** holding 150/183/184 dipakai sebagai konfirmasi
   tambahan (dicatat di log bila belum cocok, mis. saat boot).

| Kondisi | Terdeteksi sebagai | Blok yang dibaca |
|---|---|---|
| FC04 menjawab & isinya valid | Growatt SPF | FC04 `0..89` + FC03 `0..44` |
| FC04 timeout + holding[0] `0x05xx`/`0x06xx` | Deye three-phase | FC03 `0..730` |
| FC04 timeout + holding[0] lainnya | Deye single-phase | FC03 `0..279` |

Mode hasil deteksi disimpan terpisah dari `READ_MODE`, sehingga **tidak terkunci
salah**. Bila pembacaan gagal 2 kali berturut-turut, firmware otomatis
mendeteksi ulang (mis. setelah inverter baru selesai boot atau kabel sempat
lepas) tanpa perlu reboot ESP32.

Saat pembacaan gagal, firmware **tidak mengirim reading nol** ke server.
Dashboard tetap memakai reading terakhir yang valid, jadi tidak lagi turun ke
0 W hanya karena satu timeout Modbus.

Untuk Deye, satu blok holding dikirim sebagai `input_raw` **dan** `holding_raw`
dengan indeks absolut; profil server (`deye-sun-6k-og03`) langsung cocok.
Write setting tetap FC06 ke holding register.

Bila auto-deteksi tidak sesuai (mis. model Growatt dengan peta register lain),
paksa manual:

```python
READ_MODE = "input"      # Growatt
# atau
READ_MODE = "holding"    # Deye/Sunsynk
HOLDING_BLOCK_COUNT = 280
```

Profil di server tetap menentukan arti tiap register. Gateway hanya menyediakan
blok mentah; model dengan peta berbeda (mis. Growatt input di 3000+) perlu
profil/penyesuaian blok sendiri.

## Catatan

- Kompatibel ke belakang: firmware v4 **juga bekerja dengan server v1** (field
  `device_ts`/`payload_id` diabaikan server lama), dan firmware v3 **tetap bekerja
  dengan server v2** (server menoleransi payload tanpa device_ts/payload_id).
- Pinout & portal WiFi tidak berubah dari v3.
