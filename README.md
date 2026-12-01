# Hyperbola v2.0 (SaaS) - Growatt Multi-Tenant Monitoring

Platform SaaS monitoring dan kontrol jarak jauh (IoT) untuk inverter **Growatt SPF** menggunakan **ESP32 (MicroPython)** via RS485/Modbus RTU, dengan backend **Rust (Axum)**, **PostgreSQL** (data tenant, gateway, token, audit, & ringkasan penghematan), serta **InfluxDB** (data time-series telemetry).

## Fitur Utama v2.0
- **Multi-Tenant & 2 Portal Terpisah**:
  - **Admin Panel (`/admin`)**: Login Super Admin dari `.env`, buat tenant/user baru, lihat jumlah inverter per user, daftarkan gateway & generate Header Token (`X-API-Key`), atur **Rate Limit (Max Req/Menit)** per gateway, aktifkan **Drop Mode** (kill switch), atau hapus gateway.
  - **User Dashboard (`/`)**: Login sebagai client/tenant, pantau seluruh inverter milik sendiri, kontrol register inverter (tanpa Auto-SOC), **Widget Cuaca Lokasi** (Open-Meteo), serta **Penghitung & Estimasi Penghematan Biaya Panel** (harian, kemarin, bulan ini vs bulan lalu, dan ramalan hari ini).
- **Anti-Spam & Proteksi Bruteforce**: Sliding-window rate limit per gateway di memori Rust + rate limit berbasis IP untuk login dan token tidak dikenal.

## Menjalankan di Docker
1. Salin `.env.example` menjadi `.env` dan sesuaikan `ADMIN_USER`, `ADMIN_PASS`, password PostgreSQL, serta token InfluxDB.
2. Jalankan stack:
   ```bash
   docker compose up -d --build
   ```
3. Akses:
   - Login Portal: `http://localhost:8000/login`
   - Health Check: `http://localhost:8000/health`

## Flow Onboarding Client Baru
1. Login ke `/admin` menggunakan `ADMIN_USER` & `ADMIN_PASS` dari `.env`.
2. Buat akun **User / Tenant** baru (isikan koordinat lokasi & tarif listrik/kWh).
3. Daftarkan **Gateway ESP32** untuk user tersebut dan tentukan **Maks Request/Menit** (misal `6`).
4. Salin **Header Token** (`hyp_live_...`) yang di-generate dan masukkan ke variabel `API_KEY` di `main.py` ESP32.
5. Client login ke `/` dan langsung memantau inverternya.
