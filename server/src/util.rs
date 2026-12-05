// Util umum: ID, waktu WIB, pembulatan gaya JS, loc_key cuaca.
use chrono::{DateTime, Duration, NaiveDate, SecondsFormat, Timelike, Utc};
use rand::RngCore;
use std::time::{SystemTime, UNIX_EPOCH};

pub const JKT_HOURS: i64 = 7;

/// ID mirip cuid — cukup unik untuk TEXT PK.
pub fn gen_id() -> String {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let mut b = [0u8; 6];
    rand::rngs::OsRng.fill_bytes(&mut b);
    format!("c{:x}{}", ms, hex::encode(b))
}

/// Token sesi = 32 byte hex (sama seperti v1).
pub fn gen_session_token() -> String {
    let mut b = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut b);
    hex::encode(b)
}

/// Math.round gaya JS (round half toward +infinity) — dipakai agar angka
/// identik dengan versi Node sebelumnya.
pub fn js_round(v: f64) -> f64 {
    if v.is_finite() {
        (v + 0.5).floor()
    } else {
        v
    }
}

/// Pembulatan 2 desimal hanya saat TAMPIL (perbaikan P0-1 — tidak di jalur simpan).
pub fn round2(v: f64) -> f64 {
    js_round(v * 100.0) / 100.0
}

/// Pastikan angka finite untuk serialisasi JSON (NaN/inf tidak valid di JSON).
pub fn fin(v: f64) -> f64 {
    if v.is_finite() {
        v
    } else {
        0.0
    }
}

/// ISO string dengan milidetik + "Z" — identik dengan Date.toISOString().
pub fn iso(ts: DateTime<Utc>) -> String {
    ts.to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// Tanggal (WIB, +7) dari timestamp — "YYYY-MM-DD".
pub fn jakarta_day_str(ts: DateTime<Utc>) -> String {
    (ts + Duration::hours(JKT_HOURS)).date_naive().to_string()
}

/// NaiveDate WIB dari timestamp.
pub fn jakarta_date(ts: DateTime<Utc>) -> NaiveDate {
    (ts + Duration::hours(JKT_HOURS)).date_naive()
}

/// Awal hari WIB sebagai instant UTC (sama dengan v1: Date(day+"T00:00:00Z") - 7h).
pub fn start_of_jakarta_day(day: NaiveDate) -> DateTime<Utc> {
    let midnight = day.and_hms_opt(0, 0, 0).unwrap();
    // NaiveDateTime dianggap UTC lalu digeser -7h
    DateTime::<Utc>::from_naive_utc_and_offset(midnight, Utc) - Duration::hours(JKT_HOURS)
}

/// "YYYY-MM" berjalan di WIB.
pub fn current_jakarta_month(now: DateTime<Utc>) -> String {
    jakarta_day_str(now)[..7].to_string()
}

/// Jam-of-day WIB dalam pecahan (jam + menit/60).
pub fn jakarta_hour_f32(now: DateTime<Utc>) -> f64 {
    let shifted = now + Duration::hours(JKT_HOURS);
    shifted.hour() as f64 + shifted.minute() as f64 / 60.0
}

/// locKey cuaca — kompatibel `lat.toFixed(2)+","+lon.toFixed(2)` JS.
pub fn loc_key(lat: f64, lon: f64) -> String {
    format!("{:.2},{:.2}", lat, lon)
}

/// "sv-SE" format hari ini di WIB (YYYY-MM-DD).
pub fn today_wib_str(now: DateTime<Utc>) -> String {
    jakarta_day_str(now)
}
