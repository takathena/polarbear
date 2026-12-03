# PolarBear Gateway — Firmware ESP32 (MicroPython) v3 — SATU FILE

Satu file: **`main.py`**. Tidak ada file tambahan yang wajib (selftest sudah di dalamnya).
Portal WiFi hanya meminta **SSID + password**. **Server URL dan token device diisi di
dalam kode** (`main.py`), bukan lewat portal.

## Alur

1. Isi `SERVER_URL` dan `DEVICE_TOKEN` di bagian atas `main.py`.
2. Flash + upload `main.py` ke ESP32.
3. Boot pertama (belum ada `config.json` / SSID kosong) → portal WiFi terbuka.
4. Isi SSID + password WiFi di portal → simpan → device reboot dan konek.
5. **Kalau sudah tersambung, portal tidak terbuka lagi.** Device langsung mengirim data.
6. Perlu ganti WiFi saat sudah jalan → tahan **BOOT ≥ 3 detik** → portal terbuka.
7. Kalau WiFi gagal tersambung saat boot (mis. password salah) → portal terbuka lagi.

## 1. Set token & URL di kode

Buka `main.py`, ubah bagian atas:

```python
SERVER_URL = "http://10.10.66.10:3000"     # alamat server PolarBear
DEVICE_TOKEN = "pb_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
```

Token didapat saat membuat device: **Admin → Onboarding** (token tampil sekali) atau
**Admin → Manage Devices → Lihat token**. **Aktifkan langganan device** — kalau tidak,
ingest dibalas `402`.

## 2. Wiring (MAX485 / MAX3485)

| ESP32 | Modul RS485 |
|---|---|
| GPIO17 (TX) | DI |
| GPIO16 (RX) | RO |
| GPIO4 | DE + RE (disatukan) |
| GND | GND (wajib) |
| — | A / B ke inverter (tukar bila timeout) |

Baud **9600 8N1**, slave address **1** (beberapa unit **11**). Gunakan modul 3.3V logic
(MAX3485) atau level shifter. Jika modul auto-direction, set `DE_RE_PIN = None`.

## 3. Flash MicroPython

```bash
esptool.py --chip esp32 --port /dev/ttyUSB0 erase_flash
esptool.py --chip esp32 --port /dev/ttyUSB0 write_flash -z 0x1000 ESP32_GENERIC-*.bin
```

## 4. Upload firmware

```bash
cd firmware
mpremote connect /dev/ttyUSB0 cp main.py :main.py
mpremote connect /dev/ttyUSB0 reset
```

Itu saja. `config.json` (hanya berisi WiFi) dibuat otomatis oleh portal.

Alternatif: Thonny → Save to MicroPython device sebagai `main.py`.

## 5. Portal WiFi

- AP: **`PolarBear-XXXX`** (terbuka, tanpa password).
- Halaman biasanya muncul otomatis; kalau tidak, buka **`http://192.168.4.1`**.
- Isi **SSID** + **password** → **Simpan & reboot**.
- Portal hanya menyimpan WiFi; URL & token tetap dari kode.
- Portal menutup sendiri setelah 15 menit (lalu reboot).
- Tidak ada PIN, karena yang diisi hanya kredensial WiFi.

> **Penting:** jangan menahan tombol BOOT saat power-on/reset — ESP32 bisa masuk
> **mode download**. Tahan BOOT setelah device menyala, saat firmware sudah berjalan.

## 6. Tes kabel/inverter tanpa WiFi

Set di bagian atas `main.py`:

```python
SELFTEST = True
```

Upload + reset. Firmware hanya membaca Modbus dan mencetak nilai (tanpa WiFi/server):

```
pv_v=... pv_w=... out_w=... bat_v=... soc=... grid_v=... temp=... fault=...
holding[1,2,22,34..37] = ...
```

Kalau ini sudah benar, set kembali `SELFTEST = False`, upload, reset.

## 7. Perilaku protokol

| Kondisi | Firmware |
|---|---|
| Sukses `200` | Kirim reading; eksekusi `commands[]` (FC6 + read-back FC3 3x) |
| Ada perintah | Hasil dikirim di ingest berikutnya via `cmd_results` |
| `402` | Buffer offline dikosongkan, backoff 1 jam |
| `401` | Log error (token salah), jeda 30 detik |
| `429` | Jeda 5 detik |
| WiFi/server mati | Buffer maks 10 reading, dikirim saat pulih |
| WiFi putus saat jalan | Reconnect otomatis; portal hanya lewat tombol BOOT |

Payload:

```json
{"ok":true,"slave":1,"error":null,"input_raw":[90],"holding_raw":[45],
 "interval_sec":5,"cmd_results":[{"id":"...","ok":true,"readback":564}]}
```

`input_raw` = FC04 alamat 0..89, `holding_raw` = FC03 alamat 0..44 (urutan = indeks
decoder profil server). Register tulis yang diizinkan: 1,2,3,4,5,6,22,34,35,36,37.

## 8. Troubleshooting

| Gejala | Penyebab umum |
|---|---|
| `timeout modbus` | A/B tertukar, GND lepas, DE/RE salah, slave/baud beda |
| `CRC salah` | Noise, kabel panjang, baud tidak sama |
| Portal tidak muncul | Sudah ada `config.json` dengan SSID; tahan BOOT 3 dtk |
| Portal muncul terus | WiFi gagal konek — cek SSID/password (2.4 GHz, bukan 5 GHz) |
| `401` | `DEVICE_TOKEN` salah/revoked |
| `402` | Langganan device belum aktif/kedaluwarsa |
| `409 queue_busy` / "Perintah sebelumnya belum dikonfirmasi device" | Satu perintah sedang in-flight. Tunggu ±2 siklus (5–10 dtk) sampai status read-back OK, lalu ubah lagi. Kalau macet terus: pakai `main.py` v3 (firmware lama tidak mengirim `cmd_results`). |
| Nilai aneh | Profil inverter tidak cocok; cek dengan `SELFTEST = True` |

## 9. Catatan keamanan

- `DEVICE_TOKEN` tertanam di kode; jangan bagikan/commit file berisi token asli.
- Menulis register inverter berisiko (charge/cut-off). Firmware membatasi register &
  rentang, dan server memakai konfirmasi old/new + audit. Awasi saat pertama menulis.
