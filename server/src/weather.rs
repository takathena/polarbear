// Cuaca: BMKG untuk lokasi Indonesia (kode adm4 terdekat dari adm4.csv), Open-Meteo di luar itu.
// Tanpa API key; cache per locKey + hari di tabel weather_days.
use crate::state::AppState;
use chrono::{NaiveDateTime, Utc};
use sqlx::PgPool;
use std::collections::BTreeMap;
use std::sync::OnceLock;

/// Kode cuaca WMO Open-Meteo → kondisi tampilan. Hujan ya hujan, berawan ya berawan:
/// klasifikasi langsung dari model, bukan tebakan ambang cloud-cover.
pub fn wmo_condition(code: f64) -> Option<&'static str> {
    Some(match code as i32 {
        0 | 1 => "clear",
        2 => "partly",
        3 | 45 | 48 => "cloudy",
        51..=57 | 61..=67 | 80..=82 | 95..=99 => "rain",
        71..=77 | 85 | 86 => "cloudy", // salju (di luar ID) → tampil berawan
        _ => return None,
    })
}

pub fn condition_of(cloud: f64, precip: f64, clear_max: f64, overcast_min: f64) -> &'static str {
    if cloud > overcast_min && precip >= 1.0 {
        return "rain";
    }
    if cloud < clear_max {
        return "clear";
    }
    if cloud < (clear_max + overcast_min) / 2.0 + 10.0 {
        return "partly";
    }
    "cloudy"
}

/// Titik centroid desa Indonesia (BIG via github.com/rafiyq/wilayah, kode Kepmendagri):
/// format `kode_adm4,lat,lon` per baris. API BMKG hanya menerima kode adm4, jadi koordinat
/// titik peta/perangkat dipetakan ke kode desa terdekat di sini.
/// ponytail: scan linear 82rb titik per refresh (per jam per lokasi) cukup, tanpa dependensi.
static ADM4: OnceLock<Vec<(String, f64, f64)>> = OnceLock::new();

fn nearest_adm4(lat: f64, lon: f64) -> Option<String> {
    let pts = ADM4.get_or_init(|| {
        include_str!("adm4.csv")
            .lines()
            .filter_map(|l| {
                let mut p = l.split(',');
                Some((
                    p.next()?.to_string(),
                    p.next()?.parse::<f64>().ok()?,
                    p.next()?.parse::<f64>().ok()?,
                ))
            })
            .collect()
    });
    let coslat = lat.to_radians().cos();
    let dist = |p: &(String, f64, f64)| (p.1 - lat).powi(2) + ((p.2 - lon) * coslat).powi(2);
    pts.iter()
        .min_by(|a, b| dist(a).partial_cmp(&dist(b)).unwrap_or(std::cmp::Ordering::Equal))
        .map(|p| p.0.clone())
}

fn in_indonesia(lat: f64, lon: f64) -> bool {
    (-11.0..=6.0).contains(&lat) && (95.0..=141.0).contains(&lon)
}

/// Kode cuaca BMKG -> label tampilan; kode tak dikenal jatuh ke kata kunci deskripsi BMKG.
pub fn bmkg_condition(code: i32, desc: &str) -> &'static str {
    match code {
        0 | 1 => return "clear",
        2 => return "partly",
        3 | 4 | 5 | 10 | 45 => return "cloudy",
        60 | 61 | 63 | 80 | 95 | 97 => return "rain",
        _ => {}
    }
    if desc.contains("Hujan") || desc.contains("Petir") {
        "rain"
    } else if desc.contains("Cerah Berawan") {
        "partly"
    } else if desc.contains("Cerah") {
        "clear"
    } else {
        "cloudy"
    }
}

async fn thresholds(pool: &PgPool) -> (f64, f64) {
    let row: Option<String> = sqlx::query_scalar("SELECT value FROM app_settings WHERE key = 'weather_thresholds'")
        .fetch_optional(pool)
        .await
        .ok()
        .flatten();
    match row.and_then(|v| serde_json::from_str::<serde_json::Value>(&v).ok()) {
        Some(v) => {
            let clear = v.get("clearMaxPct").and_then(|x| x.as_f64()).unwrap_or(30.0);
            let rain = v.get("rainMinPct").and_then(|x| x.as_f64()).unwrap_or(70.0);
            (clear, rain)
        }
        None => (30.0, 70.0),
    }
}

/// Ambil & simpan prakiraan (plus 1 hari terakhir sebagai "recorded") untuk satu lokasi.
/// Gagal → false; pemanggil memakai data lama (dashboard tidak error).
pub async fn refresh_weather(state: &AppState, loc_key_str: &str) -> bool {
    let parts: Vec<&str> = loc_key_str.split(',').collect();
    if parts.len() != 2 {
        return false;
    }
    let lat: f64 = match parts[0].parse() {
        Ok(v) => v,
        Err(_) => return false,
    };
    let lon: f64 = match parts[1].parse() {
        Ok(v) => v,
        Err(_) => return false,
    };
    // Indonesia pakai BMKG; gagal -> lanjut Open-Meteo di bawah (data lama tetap dipakai pemanggil).
    if in_indonesia(lat, lon) && refresh_bmkg(state, loc_key_str, lat, lon).await {
        return true;
    }

    let (clear_max, overcast_min) = thresholds(&state.pool).await;

    let url = format!(
        "https://api.open-meteo.com/v1/forecast?latitude={lat}&longitude={lon}\
         &daily=weather_code,temperature_2m_max,temperature_2m_min,cloud_cover_mean,precipitation_sum,wind_speed_10m_max,relative_humidity_2m_mean\
         &hourly=temperature_2m,cloud_cover,precipitation,weather_code\
         &past_days=1&forecast_days=7&timezone=auto"
    );
    let data: serde_json::Value = match state.http.get(&url).send().await {
        Ok(r) if r.status().is_success() => match r.json().await {
            Ok(v) => v,
            Err(_) => return false,
        },
        _ => return false,
    };

    let daily = match data.get("daily") {
        Some(d) => d.clone(),
        None => return false,
    };
    let time = match daily.get("time").and_then(|v| v.as_array()) {
        Some(t) if !t.is_empty() => t.clone(),
        _ => return false,
    };
    let arr = |key: &str| -> Vec<f64> {
        daily
            .get(key)
            .and_then(|v| v.as_array())
            .map(|a| a.iter().map(|x| x.as_f64().unwrap_or(0.0)).collect())
            .unwrap_or_default()
    };
    let tmax = arr("temperature_2m_max");
    let tmin = arr("temperature_2m_min");
    let cloud = arr("cloud_cover_mean");
    let precip = arr("precipitation_sum");
    let wind = arr("wind_speed_10m_max");
    let hum = arr("relative_humidity_2m_mean");
    let wcode = arr("weather_code");

    let today_str = crate::util::today_wib_str(Utc::now());
    for (i, t) in time.iter().enumerate() {
        let Some(day) = t.as_str() else { continue };
        let c = cloud.get(i).copied().unwrap_or(50.0);
        let p = precip.get(i).copied().unwrap_or(0.0);
        let payload = serde_json::json!({
            "loc_key": loc_key_str,
            "day": day,
            "cloud_pct": crate::util::js_round(c),
            "condition": wmo_condition(wcode.get(i).copied().unwrap_or(-1.0)).unwrap_or_else(|| condition_of(c, p, clear_max, overcast_min)),
            "temp_min_c": crate::util::js_round(tmin.get(i).copied().unwrap_or(0.0) * 10.0) / 10.0,
            "temp_max_c": crate::util::js_round(tmax.get(i).copied().unwrap_or(0.0) * 10.0) / 10.0,
            "humidity": crate::util::js_round(hum.get(i).copied().unwrap_or(70.0)),
            "wind_kph": crate::util::js_round(wind.get(i).copied().unwrap_or(0.0) * 10.0) / 10.0,
            "precip_mm": p,
            "forecast": day > today_str.as_str(),
        });
        let _ = sqlx::query(
            "INSERT INTO weather_days (id, loc_key, day, cloud_pct, condition, temp_min_c, temp_max_c, humidity, wind_kph, precip_mm, forecast, updated_at) \
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now()) \
             ON CONFLICT (loc_key, day) DO UPDATE SET \
               cloud_pct = EXCLUDED.cloud_pct, condition = EXCLUDED.condition, \
               temp_min_c = EXCLUDED.temp_min_c, temp_max_c = EXCLUDED.temp_max_c, \
               humidity = EXCLUDED.humidity, wind_kph = EXCLUDED.wind_kph, \
               precip_mm = EXCLUDED.precip_mm, forecast = EXCLUDED.forecast, updated_at = now()",
        )
        .bind(crate::util::gen_id())
        .bind(loc_key_str)
        .bind(day)
        .bind(payload["cloud_pct"].as_f64().unwrap_or(50.0))
        .bind(payload["condition"].as_str().unwrap_or("partly"))
        .bind(payload["temp_min_c"].as_f64().unwrap_or(0.0))
        .bind(payload["temp_max_c"].as_f64().unwrap_or(0.0))
        .bind(payload["humidity"].as_f64().unwrap_or(70.0))
        .bind(payload["wind_kph"].as_f64().unwrap_or(0.0))
        .bind(payload["precip_mm"].as_f64().unwrap_or(0.0))
        .bind(payload["forecast"].as_bool().unwrap_or(false))
        .execute(&state.pool)
        .await;
    }

    // Per jam: strip "6 jam ke depan" dashboard. ponytail: hujan per jam pakai
    // ambang 0.2 mm/jam (bukan 1 mm/hari di condition_of); upgrade bila perlu presisi.
    if let Some(hourly) = data.get("hourly") {
        let htime = hourly.get("time").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        let harr = |key: &str| -> Vec<f64> {
            hourly
                .get(key)
                .and_then(|v| v.as_array())
                .map(|a| a.iter().map(|x| x.as_f64().unwrap_or(0.0)).collect())
                .unwrap_or_default()
        };
        let htemp = harr("temperature_2m");
        let hcloud = harr("cloud_cover");
        let hprecip = harr("precipitation");
        let hwcode = harr("weather_code");
        for (i, t) in htime.iter().enumerate() {
            let Some(ts) = t.as_str() else { continue };
            let c = hcloud.get(i).copied().unwrap_or(50.0);
            let p = hprecip.get(i).copied().unwrap_or(0.0);
            let cond = wmo_condition(hwcode.get(i).copied().unwrap_or(-1.0)).unwrap_or_else(|| if p >= 0.2 && c > overcast_min {
                "rain"
            } else if c < clear_max {
                "clear"
            } else if c < (clear_max + overcast_min) / 2.0 + 10.0 {
                "partly"
            } else {
                "cloudy"
            });
            let _ = sqlx::query(
                "INSERT INTO weather_hourly (loc_key, hour_ts, temp_c, cloud_pct, precip_mm, condition, updated_at) \
                 VALUES ($1,$2::timestamp,$3,$4,$5,$6,now()) \
                 ON CONFLICT (loc_key, hour_ts) DO UPDATE SET \
                   temp_c = EXCLUDED.temp_c, cloud_pct = EXCLUDED.cloud_pct, \
                   precip_mm = EXCLUDED.precip_mm, condition = EXCLUDED.condition, updated_at = now()",
            )
            .bind(loc_key_str)
            .bind(ts)
            .bind(crate::util::js_round(htemp.get(i).copied().unwrap_or(0.0) * 10.0) / 10.0)
            .bind(crate::util::js_round(c))
            .bind(p)
            .bind(cond)
            .execute(&state.pool)
            .await;
        }
        let _ = sqlx::query("DELETE FROM weather_hourly WHERE loc_key = $1 AND hour_ts < (now() AT TIME ZONE 'Asia/Jakarta') - interval '1 day'")
            .bind(loc_key_str)
            .execute(&state.pool)
            .await;
    }
    true
}

struct BmkgStep {
    ts: NaiveDateTime,
    t: f64,
    tcc: f64,
    tp: f64,
    hu: f64,
    ws: f64,
    cond: &'static str,
}

/// Cuaca Indonesia dari API publik BMKG (prakiraan-cuaca?adm4=...): langkah per 3 jam,
/// diinterpolasi jadi per jam untuk strip dashboard; harian diagregasi per tanggal lokal.
async fn refresh_bmkg(state: &AppState, loc_key_str: &str, lat: f64, lon: f64) -> bool {
    let Some(code) = nearest_adm4(lat, lon) else { return false };
    let url = format!("https://api.bmkg.go.id/publik/prakiraan-cuaca?adm4={code}");
    let data: serde_json::Value = match state.http.get(&url).send().await {
        Ok(r) if r.status().is_success() => match r.json().await {
            Ok(v) => v,
            Err(_) => return false,
        },
        _ => return false,
    };
    let mut steps: Vec<BmkgStep> = Vec::new();
    if let Some(days) = data.get("data").and_then(|v| v.as_array()) {
        for day in days {
            if let Some(groups) = day.get("cuaca").and_then(|v| v.as_array()) {
                for g in groups {
                    if let Some(arr) = g.as_array() {
                        for s in arr {
                            let dt = s.get("local_datetime").and_then(|v| v.as_str()).unwrap_or("");
                            let Ok(ts) = NaiveDateTime::parse_from_str(dt, "%Y-%m-%d %H:%M:%S") else { continue };
                            let fv = |k: &str| s.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0);
                            steps.push(BmkgStep {
                                ts,
                                t: fv("t"),
                                tcc: fv("tcc"),
                                tp: fv("tp"),
                                hu: fv("hu"),
                                ws: fv("ws"),
                                cond: bmkg_condition(
                                    fv("weather") as i32,
                                    s.get("weather_desc").and_then(|v| v.as_str()).unwrap_or(""),
                                ),
                            });
                        }
                    }
                }
            }
        }
    }
    if steps.is_empty() {
        return false;
    }
    steps.sort_by_key(|s| s.ts);
    steps.dedup_by_key(|s| s.ts);

    let today_str = crate::util::today_wib_str(Utc::now());
    let mut by_day: BTreeMap<String, Vec<&BmkgStep>> = BTreeMap::new();
    for s in &steps {
        by_day.entry(s.ts.format("%Y-%m-%d").to_string()).or_default().push(s);
    }
    for (day, ss) in &by_day {
        let n = ss.len() as f64;
        let tmin = ss.iter().map(|s| s.t).fold(f64::INFINITY, f64::min);
        let tmax = ss.iter().map(|s| s.t).fold(f64::NEG_INFINITY, f64::max);
        let cloud = ss.iter().map(|s| s.tcc).sum::<f64>() / n;
        let precip: f64 = ss.iter().map(|s| s.tp).sum();
        let hum = ss.iter().map(|s| s.hu).sum::<f64>() / n;
        let wind = ss.iter().map(|s| s.ws).fold(0.0f64, f64::max) * 3.6;
        // Dominan; seri dimenangkan kondisi lebih berat (urutan menaik + >=).
        let mut cond = "clear";
        let mut best = 0usize;
        for c in ["clear", "partly", "cloudy", "rain"] {
            let cnt = ss.iter().filter(|s| s.cond == c).count();
            if cnt >= best {
                best = cnt;
                cond = c;
            }
        }
        let _ = sqlx::query(
            "INSERT INTO weather_days (id, loc_key, day, cloud_pct, condition, temp_min_c, temp_max_c, humidity, wind_kph, precip_mm, forecast, updated_at) \
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now()) \
             ON CONFLICT (loc_key, day) DO UPDATE SET \
               cloud_pct = EXCLUDED.cloud_pct, condition = EXCLUDED.condition, \
               temp_min_c = EXCLUDED.temp_min_c, temp_max_c = EXCLUDED.temp_max_c, \
               humidity = EXCLUDED.humidity, wind_kph = EXCLUDED.wind_kph, \
               precip_mm = EXCLUDED.precip_mm, forecast = EXCLUDED.forecast, updated_at = now()",
        )
        .bind(crate::util::gen_id())
        .bind(loc_key_str)
        .bind(day)
        .bind(crate::util::js_round(cloud))
        .bind(cond)
        .bind(tmin)
        .bind(tmax)
        .bind(crate::util::js_round(hum))
        .bind(crate::util::js_round(wind * 10.0) / 10.0)
        .bind(precip)
        .bind(day.as_str() > today_str.as_str())
        .execute(&state.pool)
        .await;
    }

    // Per jam: BMKG datang per 3 jam, suhu diinterpolasi linear antar langkah.
    let mut cur = steps[0].ts;
    let last = steps[steps.len() - 1].ts;
    while cur <= last {
        let i = steps.iter().rposition(|s| s.ts <= cur).unwrap_or(0);
        let temp = if i + 1 < steps.len() {
            let (a, b) = (&steps[i], &steps[i + 1]);
            let span = (b.ts - a.ts).num_hours() as f64;
            let frac = if span > 0.0 { (cur - a.ts).num_hours() as f64 / span } else { 0.0 };
            a.t + (b.t - a.t) * frac
        } else {
            steps[i].t
        };
        let st = &steps[i];
        let _ = sqlx::query(
            "INSERT INTO weather_hourly (loc_key, hour_ts, temp_c, cloud_pct, precip_mm, condition, updated_at) \
             VALUES ($1,$2::timestamp,$3,$4,$5,$6,now()) \
             ON CONFLICT (loc_key, hour_ts) DO UPDATE SET \
               temp_c = EXCLUDED.temp_c, cloud_pct = EXCLUDED.cloud_pct, \
               precip_mm = EXCLUDED.precip_mm, condition = EXCLUDED.condition, updated_at = now()",
        )
        .bind(loc_key_str)
        .bind(cur.format("%Y-%m-%d %H:%M:%S").to_string())
        .bind(crate::util::js_round(temp * 10.0) / 10.0)
        .bind(crate::util::js_round(st.tcc))
        .bind(st.tp)
        .bind(st.cond)
        .execute(&state.pool)
        .await;
        cur += chrono::Duration::hours(1);
    }
    let _ = sqlx::query("DELETE FROM weather_hourly WHERE loc_key = $1 AND hour_ts < (now() AT TIME ZONE 'Asia/Jakarta') - interval '1 day'")
        .bind(loc_key_str)
        .execute(&state.pool)
        .await;
    // Langkah BMKG hanya dari jam berjalan ke depan, jadi agregat harian hari ini
    // bisa melewatkan suhu pagi. Gabung min/maks hari ini dari baris per jam yang sudah ada.
    let _ = sqlx::query(
        "UPDATE weather_days wd SET temp_min_c = h.hmn, temp_max_c = h.hmx FROM \
         (SELECT min(temp_c) AS hmn, max(temp_c) AS hmx FROM weather_hourly \
          WHERE loc_key = $1 AND hour_ts::date = $2::date) h \
         WHERE wd.loc_key = $1 AND wd.day = $2 AND h.hmn IS NOT NULL",
    )
    .bind(loc_key_str)
    .bind(&today_str)
    .execute(&state.pool)
    .await;
    true
}

/// Refresh semua lokasi unik milik device dengan koordinat (job per jam).
pub async fn refresh_all_weather(state: &AppState) -> usize {
    let rows: Vec<(Option<f64>, Option<f64>)> = match sqlx::query_as(
        "SELECT lat, lon FROM devices WHERE lat IS NOT NULL AND lon IS NOT NULL",
    )
    .fetch_all(&state.pool)
    .await
    {
        Ok(v) => v,
        Err(_) => return 0,
    };
    let mut keys: Vec<String> = rows
        .into_iter()
        .filter_map(|(lat, lon)| match (lat, lon) {
            (Some(a), Some(b)) => Some(crate::util::loc_key(a, b)),
            _ => None,
        })
        .collect();
    keys.sort();
    keys.dedup();
    let mut ok = 0usize;
    for k in keys {
        if refresh_weather(state, &k).await {
            ok += 1;
        }
    }
    ok
}

/// Geocoding Open-Meteo untuk pencarian kota (GET /api/geocode).
pub async fn geocode(state: &AppState, q: &str) -> serde_json::Value {
    let url = format!(
        "https://geocoding-api.open-meteo.com/v1/search?name={}&count=6&language=id&format=json",
        urlencoding_lite(q)
    );
    let Ok(resp) = state.http.get(&url).send().await else {
        return serde_json::json!({ "results": [] });
    };
    if !resp.status().is_success() {
        return serde_json::json!({ "results": [] });
    }
    let Ok(data) = resp.json::<serde_json::Value>().await else {
        return serde_json::json!({ "results": [] });
    };
    let mut results: Vec<serde_json::Value> = Vec::new();
    if let Some(arr) = data.get("results").and_then(|v| v.as_array()) {
        for x in arr {
            let mut parts: Vec<String> = Vec::new();
            for key in ["name", "admin1", "country"] {
                if let Some(v) = x.get(key).and_then(|v| v.as_str()) {
                    parts.push(v.to_string());
                }
            }
            results.push(serde_json::json!({
                "id": x.get("id").cloned().unwrap_or(serde_json::Value::Null),
                "name": x.get("name").cloned().unwrap_or(serde_json::Value::Null),
                "lat": x.get("latitude").cloned().unwrap_or(serde_json::Value::Null),
                "lon": x.get("longitude").cloned().unwrap_or(serde_json::Value::Null),
                "label": parts.join(", "),
            }));
        }
    }
    serde_json::json!({ "results": results })
}

/// Percent-encoding minimal untuk query geocode (tanpa dependensi tambahan).
fn urlencoding_lite(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}
