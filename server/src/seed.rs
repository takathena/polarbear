// Seed — dua mode (perbaikan P0-3):
//   1. master (DEFAULT): upsert profil inverter + app settings. Idempoten, TIDAK destruktif.
//   2. demo  : HANYA jika env ALLOW_DESTRUCTIVE_SEED=1 DAN flag --wipe diberikan.
//              Menghapus semua tabel lalu mengisi akun + device + data simulasi 30 hari.
use crate::contract::{DecoderSpec, WritableSpec};
use chrono::{Duration, NaiveDate, Timelike, Utc};
use serde_json::Value;
use sqlx::PgPool;

const PROFILE_GROWATT_5000: &str = include_str!("../profiles/growatt-spf-5000-es.json");
const PROFILE_GROWATT_6000: &str = include_str!("../profiles/growatt-spf-6000-plus.json");
const PROFILE_DEYE: &str = include_str!("../profiles/deye-sun-6k-og03.json");

struct ProfileDef {
    key: &'static str,
    vendor: &'static str,
    model: &'static str,
    description: &'static str,
    json: &'static str,
}

const PROFILES: [ProfileDef; 3] = [
    ProfileDef {
        key: "growatt-spf-5000-es",
        vendor: "Growatt",
        model: "SPF 5000 ES",
        description: "Off-grid hybrid 5 kW. Baca/tulis Modbus RS485 tervalidasi di lapangan (v1.5).",
        json: PROFILE_GROWATT_5000,
    },
    ProfileDef {
        key: "growatt-spf-6000-plus",
        vendor: "Growatt",
        model: "SPF 6000 Plus",
        description: "Off-grid hybrid 6 kW. Fisik terpasang; write diaktifkan bertahap setelah cocok LCD (DR-17).",
        json: PROFILE_GROWATT_6000,
    },
    ProfileDef {
        key: "deye-sun-6k-og03",
        vendor: "Deye",
        model: "SUN-6.6K-OG03LP1-EU-AM2",
        description: "Off-grid/hybrid 6.6 kW, baterai LV 48 V. Register map Deye single-phase hybrid (FC03 holding, low-word-first) lengkap: telemetri, energi, dan setting baterai/TOU.",
        json: PROFILE_DEYE,
    },
];

/// Sinkronisasi master — dijalankan otomatis tiap server start (idempoten).
pub async fn seed_master(pool: &PgPool, server_url: &str) -> Result<(), sqlx::Error> {
    for p in &PROFILES {
        let v: Value = serde_json::from_str(p.json).expect("profil JSON rusak");
        let writable = serde_json::to_string(v.get("writable").unwrap_or(&Value::Array(vec![]))).unwrap();
        let metrics = serde_json::to_string(v.get("metrics").unwrap_or(&Value::Array(vec![]))).unwrap();
        let decoder = serde_json::to_string(v.get("decoder").unwrap_or(&Value::Object(Default::default()))).unwrap();
        // validasi format agar decoder rusak tidak lolos diam-diam
        let _d: DecoderSpec = serde_json::from_str(&decoder).expect("decoder format invalid");
        let _w: Vec<WritableSpec> = serde_json::from_str(&writable).expect("writable format invalid");
        sqlx::query(
            "INSERT INTO profiles (key, vendor, model, protocol, baudrate, description, writable_json, metrics_json, decoder_json) \
             VALUES ($1,$2,$3,'modbus-rtu',9600,$4,$5,$6,$7) \
             ON CONFLICT (key) DO UPDATE SET \
               vendor = EXCLUDED.vendor, model = EXCLUDED.model, description = EXCLUDED.description, \
               writable_json = EXCLUDED.writable_json, metrics_json = EXCLUDED.metrics_json, \
               decoder_json = EXCLUDED.decoder_json",
        )
        .bind(p.key)
        .bind(p.vendor)
        .bind(p.model)
        .bind(p.description)
        .bind(&writable)
        .bind(&metrics)
        .bind(&decoder)
        .execute(pool)
        .await?;
    }
    sqlx::query(
        "INSERT INTO app_settings (key, value) VALUES ('weather_thresholds', $1) \
         ON CONFLICT (key) DO NOTHING",
    )
    .bind(r#"{"clearMaxPct":30,"rainMinPct":70}"#)
    .execute(pool)
    .await?;
    sqlx::query(
        "INSERT INTO app_settings (key, value) VALUES ('server_url', $1) \
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    )
    .bind(server_url)
    .execute(pool)
    .await?;
    Ok(())
}

/// Seed demo destruktif — double guard (P0-3).
pub async fn seed_demo(pool: &PgPool, wipe: bool) -> Result<(), String> {
    if !wipe {
        return Err(
            "Seed demo bersifat DESTRUKTIF. Jalankan dengan `--demo --wipe` DAN env \
             ALLOW_DESTRUCTIVE_SEED=1 untuk konfirmasi."
                .into(),
        );
    }
    if std::env::var("ALLOW_DESTRUCTIVE_SEED").as_deref() != Ok("1") {
        return Err(
            "Env ALLOW_DESTRUCTIVE_SEED=1 tidak diset — seed demo DITOLAK (perbaikan P0-3). \
             Untuk mengisi profil saja jalankan tanpa --demo."
                .into(),
        );
    }
    tracing::warn!("SEED DEMO DESTRUKTIF — mengosongkan semua tabel...");
    for stmt in [
        "DELETE FROM audits",
        "DELETE FROM commands",
        "DELETE FROM alerts",
        "DELETE FROM readings",
        "DELETE FROM daily_energy",
        "DELETE FROM device_settings",
        "DELETE FROM subscriptions",
        "DELETE FROM devices",
        "DELETE FROM sessions",
        "DELETE FROM users",
        "DELETE FROM app_settings",
        "DELETE FROM weather_days",
        "DELETE FROM notification_log",
        "DELETE FROM notification_prefs",
        "DELETE FROM coupon_redemptions",
        "DELETE FROM coupons",
        "DELETE FROM broadcast_recipients",
        "DELETE FROM broadcasts",
        "DELETE FROM device_achievements",
        "DELETE FROM device_goals",
        "DELETE FROM report_logs",
        "DELETE FROM share_links",
        "DELETE FROM device_group_members",
        "DELETE FROM device_groups",
        "DELETE FROM telegram_link_codes",
        "DELETE FROM telegram_links",
        "DELETE FROM webhook_deliveries",
        "DELETE FROM webhook_endpoints",
        "DELETE FROM api_keys",
    ] {
        sqlx::query(stmt).execute(pool).await.map_err(|e| e.to_string())?;
    }
    if let Err(e) = seed_master(pool, "http://localhost:3000").await {
        return Err(e.to_string());
    }
    if let Err(e) = insert_demo_data(pool).await {
        return Err(e.to_string());
    }
    Ok(())
}

// ---------------- RNG deterministik (mulberry32, port dari seed.ts) ----------------
struct Mulberry32 {
    a: u32,
}

impl Mulberry32 {
    fn new(seed: u32) -> Self {
        Self { a: seed }
    }
    fn next_f64(&mut self) -> f64 {
        self.a = self.a.wrapping_add(0x6d2b79f5);
        let mut t = self.a;
        t = (t ^ (t >> 15)).wrapping_mul(1u32 | t);
        t = t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61u32 | t)) ^ t;
        ((t ^ (t >> 14)) as u32 as f64) / 4294967296.0
    }
}

// ---------------- simulator daya (port simulateDay dari seed.ts) ----------------
#[derive(Clone, Debug)]
struct SimRow {
    ts: chrono::DateTime<Utc>,
    pv_w: f64,
    load_w: f64,
    batt_w: f64,
    soc: f64,
    grid_w: f64,
    grid_v: f64,
    bat_v: f64,
    fault: i64,
    temp_c: f64,
    pv_wh: f64,
    load_wh: f64,
    batt_charge_wh: f64,
    batt_discharge_wh: f64,
    grid_import_wh: f64,
}

#[derive(Clone)]
struct WeatherEntry {
    factor: f64,
    #[allow(dead_code)]
    condition: &'static str,
    #[allow(dead_code)]
    cloud: i64,
}

fn simulate_day(
    cfg_seed: u32,
    pv_peak_w: f64,
    battery_kwh: f64,
    house: bool,
    weather: &std::collections::HashMap<String, WeatherEntry>,
    day_start_utc: chrono::DateTime<Utc>,
    rows: &mut Vec<SimRow>,
) {
    let mut rnd = Mulberry32::new(cfg_seed.wrapping_add((day_start_utc.timestamp_millis() / 86400000) as u32));
    let day_key = crate::util::jakarta_day_str(day_start_utc);
    let wf = weather.get(&day_key).cloned().unwrap_or(WeatherEntry { factor: 0.7, condition: "partly", cloud: 50 });
    let dt_min = 5.0_f64;
    let kw = dt_min / 60.0;
    let mut soc = 52.0 + rnd.next_f64() * 8.0;
    let mut cloud_noise = 1.0_f64;
    let mut m = 0.0_f64;
    while m < 1440.0 {
        let ts = day_start_utc + Duration::milliseconds((m * 60000.0) as i64);
        let shifted = ts + Duration::hours(7);
        let minute = (shifted.hour() * 60 + shifted.minute()) as f64;
        let h = minute / 60.0;

        let (sunrise, sunset) = (350.0, 1090.0);
        let mut sun = 0.0_f64;
        if minute > sunrise && minute < sunset {
            let x = (minute - sunrise) / (sunset - sunrise);
            sun = (std::f64::consts::PI * x).sin().powf(1.25);
        }
        let target = wf.factor * (0.72 + 0.28 * rnd.next_f64());
        cloud_noise += (target - cloud_noise) * 0.06;
        let pv_w = (pv_peak_w * sun * cloud_noise.min(1.0) * (0.96 + 0.08 * rnd.next_f64())).max(0.0).round();

        let mut load_w = 150.0 + if rnd.next_f64() < 0.12 { 130.0 } else { 0.0 };
        if house {
            if (5.5..8.5).contains(&h) {
                load_w += 380.0 * (-(h - 6.7) * (h - 6.7) / 1.2).exp() + 60.0;
            }
            if (11.0..14.5).contains(&h) {
                load_w += 240.0 + 80.0 * rnd.next_f64();
            }
            if (17.5..22.5).contains(&h) {
                load_w += 520.0 * (-(h - 19.4) * (h - 19.4) / 2.6).exp() + 90.0;
            }
            load_w += 50.0 * rnd.next_f64();
        } else {
            if (7.5..17.5).contains(&h) {
                load_w += 750.0 + if rnd.next_f64() < 0.18 { 1400.0 } else { 0.0 };
            }
            if (18.0..21.5).contains(&h) {
                load_w += 260.0 + 60.0 * rnd.next_f64();
            }
            load_w += 60.0 * rnd.next_f64();
        }
        let load_w = load_w.round();

        let mut batt_w = 0.0_f64;
        let mut grid_w = 0.0_f64;
        let surplus = pv_w - load_w;
        let max_charge_w = (battery_kwh * 1000.0 * 0.5).round();
        let max_discharge_w = (battery_kwh * 1000.0 * 0.6).round();
        if surplus >= 0.0 && soc < 100.0 {
            let c = surplus.min(max_charge_w);
            batt_w = -c;
            soc += (c * dt_min / 60.0 / (battery_kwh * 1000.0)) * 100.0;
            if soc >= 100.0 {
                batt_w = -(surplus - 120.0).max(0.0);
                soc = 100.0;
            }
        } else if surplus < 0.0 {
            let mut deficit = -surplus;
            if soc > 18.0 {
                let d = deficit.min(max_discharge_w);
                batt_w = d;
                soc -= (d * dt_min / 60.0 / (battery_kwh * 1000.0)) * 100.0;
                deficit -= d;
            }
            if deficit > 0.0 && soc < 24.0 && (h >= 22.0 || h < 5.0) {
                let g = (deficit + 450.0).min(4000.0);
                grid_w = g;
                batt_w = -450.0f64.min(g);
                soc += (450.0f64.min(g) * dt_min / 60.0 / (battery_kwh * 1000.0)) * 100.0;
            }
        }
        soc = soc.min(100.0).max(12.0);
        let temp_c = ((26.0 + 9.0 * sun * wf.factor + if !house { 4.0 } else { 0.0 } + 2.0 * rnd.next_f64()) * 10.0).round() / 10.0;

        rows.push(SimRow {
            ts,
            pv_w,
            load_w,
            batt_w,
            soc: (soc * 10.0).round() / 10.0,
            grid_w,
            grid_v: if grid_w > 0.0 { 228.0 } else { 0.0 },
            bat_v: ((48.0 + (soc - 50.0) * 0.06) * 100.0).round() / 100.0,
            fault: 0,
            temp_c,
            pv_wh: pv_w * kw,
            load_wh: load_w * kw,
            batt_charge_wh: if batt_w < 0.0 { -batt_w * kw } else { 0.0 },
            batt_discharge_wh: if batt_w > 0.0 { batt_w * kw } else { 0.0 },
            grid_import_wh: if grid_w > 0.0 { grid_w * kw } else { 0.0 },
        });
        m += dt_min;
    }
}

async fn insert_demo_data(pool: &PgPool) -> Result<(), sqlx::Error> {
    let now = Utc::now();
    let today_jkt = crate::util::start_of_jakarta_day(crate::util::jakarta_date(now));

    // --- users (password hash Argon2id) ---
    let owner_id = crate::util::gen_id();
    let budi_id = crate::util::gen_id();
    sqlx::query(
        "INSERT INTO users (id, name, email, password_hash, role, locale, rate_rp_per_kwh, telegram_enabled, telegram_events) \
         VALUES ($1,'Owner PolarBear','owner@polarbear.id',$2,'admin','id',1444.7,false,'fault,warning,offline,low_soc')",
    )
    .bind(&owner_id)
    .bind(crate::crypto::hash_password("polarbear123"))
    .execute(pool)
    .await?;
    sqlx::query(
        "INSERT INTO users (id, name, email, password_hash, role, locale, rate_rp_per_kwh, telegram_enabled, telegram_events) \
         VALUES ($1,'Budi Santoso','budi@contoh.id',$2,'client','id',1444.7,false,'fault,offline,low_soc')",
    )
    .bind(&budi_id)
    .bind(crate::crypto::hash_password("budi12345"))
    .execute(pool)
    .await?;

    // --- cuaca 30 hari lalu + 6 ke depan, 3 lokasi ---
    let locations = [
        ("Rumah — Bandung", -6.914444, 107.606667),
        ("Kedai Kopi Senja — Jakarta", -6.2088, 106.8456),
        ("Toko Ladang — Depok", -6.4, 106.816666),
    ];
    let mut weather: std::collections::HashMap<String, WeatherEntry> = Default::default();
    let mut wrnd = Mulberry32::new(20261202);
    let conditions: [(&'static str, [f64; 2], [f64; 2], f64); 4] = [
        ("clear", [4.0, 22.0], [0.88, 1.0], 0.34),
        ("partly", [32.0, 62.0], [0.55, 0.85], 0.30),
        ("cloudy", [66.0, 85.0], [0.30, 0.50], 0.21),
        ("rain", [80.0, 97.0], [0.14, 0.30], 0.15),
    ];
    let mut per_loc: std::collections::HashMap<String, std::collections::HashMap<String, WeatherEntry>> = Default::default();
    for (_, lat, lon) in locations {
        let key = crate::util::loc_key(lat, lon);
        let mut days_map = std::collections::HashMap::new();
        for i in -29..=6 {
            let d = today_jkt + Duration::days(i);
            let day = crate::util::jakarta_day_str(d);
            let mut acc = 0.0;
            let r = wrnd.next_f64();
            let mut picked = conditions[1];
            for c in &conditions {
                acc += c.3;
                if r <= acc {
                    picked = *c;
                    break;
                }
            }
            let cloud = picked.1[0] + wrnd.next_f64() * (picked.1[1] - picked.1[0]);
            let factor = picked.2[0] + wrnd.next_f64() * (picked.2[1] - picked.2[0]);
            let entry = WeatherEntry {
                factor,
                condition: picked.0,
                cloud: cloud.round() as i64,
            };
            days_map.insert(day.clone(), entry.clone());
            weather.insert(format!("{day}|{key}"), entry.clone());
            let temp_min = ((22.5 + wrnd.next_f64() * 2.5) * 10.0).round() / 10.0;
            let temp_max = ((30.0 + wrnd.next_f64() * 4.5) * 10.0).round() / 10.0;
            let humidity = (62.0 + wrnd.next_f64() * 28.0).round();
            let wind = ((6.0 + wrnd.next_f64() * 14.0) * 10.0).round() / 10.0;
            let precip = if picked.0 == "rain" { (wrnd.next_f64() * 22.0).round() } else { 0.0 };
            sqlx::query(
                "INSERT INTO weather_days (id, loc_key, day, cloud_pct, condition, temp_min_c, temp_max_c, humidity, wind_kph, precip_mm, forecast) \
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) \
                 ON CONFLICT (loc_key, day) DO UPDATE SET cloud_pct = EXCLUDED.cloud_pct, condition = EXCLUDED.condition",
            )
            .bind(crate::util::gen_id())
            .bind(&key)
            .bind(&day)
            .bind(cloud.round())
            .bind(picked.0)
            .bind(temp_min)
            .bind(temp_max)
            .bind(humidity)
            .bind(wind)
            .bind(precip)
            .bind(i > 0)
            .execute(pool)
            .await?;
        }
        per_loc.insert(key, days_map);
    }

    // --- devices ---
    let mk_device = |name: &str, serial: &str, profile_key: &str, location: &str, lat: f64, lon: f64, owner: Option<&str>| {
        let token = crate::crypto::gen_device_token();
        (
            crate::util::gen_id(),
            token.clone(),
            name.to_string(),
            serial.to_string(),
            profile_key.to_string(),
            location.to_string(),
            lat,
            lon,
            owner.map(|s| s.to_string()),
        )
    };
    let (d1_id, d1_tok, d1_name, d1_serial, d1_prof, d1_loc, d1_lat, d1_lon, d1_owner) =
        mk_device("Inverter Garasi", "GW5K-SPF-8821", "growatt-spf-5000-es", locations[0].0, locations[0].1, locations[0].2, Some(&budi_id));
    let (d2_id, d2_tok, d2_name, d2_serial, d2_prof, d2_loc, d2_lat, d2_lon, d2_owner) =
        mk_device("Inverter Rooftop", "GW6K-PLUS-4410", "growatt-spf-6000-plus", locations[1].0, locations[1].1, locations[1].2, Some(&budi_id));
    let (d3_id, _d3_tok, d3_name, d3_serial, d3_prof, d3_loc, d3_lat, d3_lon, d3_owner) =
        mk_device("Inverter Toko Baru", "DEYE-66K-OG-2201", "deye-sun-6k-og03", locations[2].0, locations[2].1, locations[2].2, None);

    for (id, tok, name, serial, prof, loc, lat, lon, owner) in [
        (&d1_id, &d1_tok, &d1_name, &d1_serial, &d1_prof, &d1_loc, d1_lat, d1_lon, &d1_owner),
        (&d2_id, &d2_tok, &d2_name, &d2_serial, &d2_prof, &d2_loc, d2_lat, d2_lon, &d2_owner),
        (&d3_id, &_d3_tok, &d3_name, &d3_serial, &d3_prof, &d3_loc, d3_lat, d3_lon, &d3_owner),
    ] {
        sqlx::query(
            "INSERT INTO devices (id, name, serial, token_hash, token_enc, profile_key, location, lat, lon, loc_key, owner_user_id, status, last_seen_at) \
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
        )
        .bind(id)
        .bind(name)
        .bind(serial)
        .bind(crate::crypto::sha256_hex(tok))
        .bind(crate::crypto::encrypt_token(pool_secret(), tok))
        .bind(prof)
        .bind(loc)
        .bind(lat)
        .bind(lon)
        .bind(crate::util::loc_key(lat, lon))
        .bind(owner)
        .bind(if id == &d3_id { "offline" } else { "online" })
        .bind(if id == &d3_id { None } else { Some(now - Duration::minutes(2)) })
        .execute(pool)
        .await?;
    }

    // --- subscriptions ---
    for (dev, plan, days_start, days_end, price) in [
        (&d1_id, "m6", -30, 150, 800000.0),
        (&d2_id, "m3", -12, 78, 450000.0),
    ] {
        sqlx::query(
            "INSERT INTO subscriptions (id, device_id, plan, status, starts_at, expires_at, price_rp) \
             VALUES ($1,$2,$3,'active',$4,$5,$6)",
        )
        .bind(crate::util::gen_id())
        .bind(dev)
        .bind(plan)
        .bind(now + Duration::days(days_start))
        .bind(now + Duration::days(days_end))
        .bind(price)
        .execute(pool)
        .await?;
    }

    // --- device settings ---
    let ds1 = serde_json::json!({
        "output_source_priority": "SBU", "charger_source_priority": "PV first",
        "uti_out_start": 22, "uti_out_end": 5, "buzzer": true,
        "ac_charge_max_a": 10, "bulk_v": 56.4, "float_v": 54.0, "low_v": 46.0,
    });
    sqlx::query("INSERT INTO device_settings (device_id, values) VALUES ($1, $2)")
        .bind(&d1_id)
        .bind(ds1.to_string())
        .execute(pool)
        .await?;
    let ds2 = serde_json::json!({
        "output_source_priority": "SBU", "charger_source_priority": "PV first",
        "uti_out_start": 23, "uti_out_end": 4, "ac_charge_max_a": 8, "bulk_v": 56.4, "float_v": 54.0, "low_v": 46.0,
    });
    sqlx::query("INSERT INTO device_settings (device_id, values) VALUES ($1, $2)")
        .bind(&d2_id)
        .bind(ds2.to_string())
        .execute(pool)
        .await?;

    // --- generate readings (30 hari device 1, 14 hari device 2) ---
    gen_device_readings(pool, &d1_id, 4211, 4300.0, 10.2, true, 30, &per_loc, &locations[0]).await?;
    gen_device_readings(pool, &d2_id, 9177, 5100.0, 15.4, false, 14, &per_loc, &locations[1]).await?;

    // --- riwayat command + audit ---
    sqlx::query(
        "INSERT INTO commands (id, device_id, reg, value, label, key, old_shown, status, detail, created_at, sent_at, result_at, result_detail) \
         VALUES ($1,$2,34,10,'Batas Arus AC Charge (A)','ac_charge_max_a','20','ack_ok','via UI oleh admin',$3,$4,$5,'read-back: 10')",
    )
    .bind(crate::util::gen_id())
    .bind(&d1_id)
    .bind(now - Duration::hours(8))
    .bind(now - Duration::hours(8) + Duration::seconds(2))
    .bind(now - Duration::hours(8) + Duration::seconds(6))
    .execute(pool)
    .await?;
    sqlx::query(
        "INSERT INTO commands (id, device_id, reg, value, label, key, old_shown, status, detail, created_at, sent_at, result_at, result_detail) \
         VALUES ($1,$2,2,0,'Prioritas Sumber Charger','charger_source_priority','PV+Utility','ack_ok','via UI oleh admin',$3,$4,$5,'read-back: 0')",
    )
    .bind(crate::util::gen_id())
    .bind(&d2_id)
    .bind(now - Duration::days(3))
    .bind(now - Duration::days(3) + Duration::seconds(2))
    .bind(now - Duration::days(3) + Duration::seconds(6))
    .execute(pool)
    .await?;

    for (user, actor, action, target, newv, hours) in [
        (Some(owner_id.clone()), format!("login:owner@polarbear.id"), "login_ok", None, None, 9.0),
        (Some(owner_id.clone()), "admin".into(), "onboard", Some(format!("Inverter Garasi (GW5K-SPF-8821)")), Some("growatt-spf-5000-es".to_string()), 8.5),
        (Some(owner_id.clone()), "admin".into(), "write_setting", Some("Batas Arus AC Charge (A) (reg 34)".into()), Some("10".into()), 8.0),
        (Some(owner_id.clone()), "admin".into(), "subscription_renew", None, Some("2027-02-19".into()), 72.0),
        (Some(owner_id.clone()), "admin".into(), "device_assign", Some("Inverter Rooftop".into()), Some("budi@contoh.id".into()), 71.0),
        (Some(budi_id.clone()), format!("login:budi@contoh.id"), "login_ok", None, None, 5.0),
        (Some(budi_id.clone()), "client:budi@contoh.id".into(), "device_location", Some("Inverter Garasi".into()), Some("Rumah — Bandung (-6.91,107.61)".into()), 4.0),
    ] {
        sqlx::query(
            "INSERT INTO audits (id, device_id, user_id, actor, action, target, new_val, ts) \
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
        )
        .bind(crate::util::gen_id())
        .bind(match action {
            "onboard" | "write_setting" | "device_location" => Some(d1_id.clone()),
            "subscription_renew" | "device_assign" => Some(d2_id.clone()),
            _ => None,
        })
        .bind(user)
        .bind(&actor)
        .bind(&action)
        .bind(target)
        .bind(newv)
        .bind(now - Duration::milliseconds((hours * 3600.0 * 1000.0) as i64))
        .execute(pool)
        .await?;
    }

    // --- scripted alerts ---
    for (dev, atype, sev, hours, message) in [
        (&d1_id, "low_soc", "warning", 26.0, "SOC 19% pukul 02:10 — baterai hampir habis, AC-charge fallback aktif."),
        (&d1_id, "device_offline", "critical", 76.0, "Gateway offline 45 menit — koneksi WiFi terputus (auto-reconnect berhasil)."),
        (&d1_id, "info", "info", 74.0, "Gateway kembali online — 44 menit data ditangguhkan di buffer offline, sudah dikirim."),
        (&d2_id, "subscription_reminder", "info", 144.0, "Langganan Inverter Rooftop berakhir dalam 7 hari (H-7)."),
        (&d2_id, "high_temp", "warning", 99.0, "Suhu inverter 51°C — ventilasi ruang perlu diperiksa."),
        (&d2_id, "over_load", "warning", 17.0, "Beban 5.9 kW > 90% kapasitas inverter selama 4 menit."),
        (&d1_id, "setting_changed", "info", 8.0, "Pengaturan \"Batas Arus AC Charge (A)\" diubah 20 → 10 oleh admin — read-back OK."),
        (&d1_id, "info", "info", 200.0, "Gateway terhubung pertama kali — provisioning selesai."),
    ] {
        sqlx::query(
            "INSERT INTO alerts (id, device_id, type, severity, message, ts, delivered, read_at) \
             VALUES ($1,$2,$3,$4,$5,$6,true,$7)",
        )
        .bind(crate::util::gen_id())
        .bind(dev)
        .bind(atype)
        .bind(sev)
        .bind(message)
        .bind(now - Duration::milliseconds((hours * 3600.0 * 1000.0) as i64))
        .bind(if hours > 48.0 {
            Some(now - Duration::milliseconds(((hours - 1.0) * 3600.0 * 1000.0) as i64))
        } else {
            None
        })
        .execute(pool)
        .await?;
    }

    // app settings demo
    sqlx::query(
        "INSERT INTO app_settings (key, value) VALUES ('server_url', 'http://localhost:3000') \
         ON CONFLICT (key) DO NOTHING",
    )
    .execute(pool)
    .await?;

    // tampilkan token device demo (opsional berguna utk smoke test — hanya di seed demo)
    tracing::warn!("DEMO TOKENS — Inverter Garasi: {d1_tok} | Inverter Rooftop: {d2_tok}");

    let counts: (i64, i64, i64) = sqlx::query_as(
        "SELECT (SELECT COUNT(1) FROM users), (SELECT COUNT(1) FROM devices), (SELECT COUNT(1) FROM readings)",
    )
    .fetch_one(pool)
    .await?;
    tracing::info!("SEED OK users={} devices={} readings={}", counts.0, counts.1, counts.2);
    Ok(())
}

fn pool_secret() -> &'static str {
    // seed demo mengenkripsi token dengan APP_SECRET runtime
    static CELL: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    CELL.get_or_init(|| {
        std::env::var("APP_SECRET").unwrap_or_else(|_| {
            tracing::warn!("APP_SECRET kosong saat seed demo — tokenEnc memakai kunci placeholder");
            "seed-demo-secret".to_string()
        })
    })
}

async fn gen_device_readings(
    pool: &PgPool,
    device_id: &str,
    seed: u32,
    pv_peak: f64,
    battery_kwh: f64,
    house: bool,
    days: i64,
    per_loc: &std::collections::HashMap<String, std::collections::HashMap<String, WeatherEntry>>,
    loc: &(&str, f64, f64),
) -> Result<(), sqlx::Error> {
    let now = Utc::now();
    let today_jkt = crate::util::start_of_jakarta_day(crate::util::jakarta_date(now));
    let loc_key = crate::util::loc_key(loc.1, loc.2);
    let empty_weather: std::collections::HashMap<String, WeatherEntry> = Default::default();
    let weather_map = per_loc.get(&loc_key).unwrap_or(&empty_weather);
    let mut rows: Vec<SimRow> = vec![];
    for i in (-days + 1)..=0 {
        let day_start = today_jkt + Duration::days(i);
        let end = if i == 0 { now } else { day_start + Duration::days(1) };
        let before = rows.len();
        simulate_day(seed, pv_peak, battery_kwh, house, weather_map, day_start, &mut rows);
        rows.truncate_while_ok(before, end);
    }

    // insert batch (batch 500 baris)
    for chunk in rows.chunks(500) {
        let mut qb = sqlx::QueryBuilder::new(
            "INSERT INTO readings (id, device_id, ts, ts_source, pv_w, load_w, batt_w, soc, grid_w, grid_v, bat_v, temp_c, fault, warning, pv_wh, load_wh, batt_charge_wh, batt_discharge_wh, grid_import_wh) ",
        );
        qb.push_values(chunk, |mut b, r| {
            b.push_bind(crate::util::gen_id())
                .push_bind(device_id)
                .push_bind(r.ts)
                .push_bind("device")
                .push_bind(r.pv_w)
                .push_bind(r.load_w)
                .push_bind(r.batt_w)
                .push_bind(r.soc)
                .push_bind(r.grid_w)
                .push_bind(r.grid_v)
                .push_bind(r.bat_v)
                .push_bind(r.temp_c)
                .push_bind(r.fault as i32)
                .push_bind(0i32)
                .push_bind(r.pv_wh)
                .push_bind(r.load_wh)
                .push_bind(r.batt_charge_wh)
                .push_bind(r.batt_discharge_wh)
                .push_bind(r.grid_import_wh);
        });
        qb.build().execute(pool).await?;
    }

    // daily_energy langsung (hemat waktu — daripada menghitung ulang via cagg)
    let mut daily: std::collections::HashMap<String, (f64, f64, f64, f64, f64)> = Default::default();
    for r in &rows {
        let day = crate::util::jakarta_day_str(r.ts);
        let e = daily.entry(day).or_insert((0.0, 0.0, 0.0, 0.0, 0.0));
        e.0 += r.pv_wh / 1000.0;
        e.1 += r.load_wh / 1000.0;
        e.2 += r.batt_charge_wh / 1000.0;
        e.3 += r.batt_discharge_wh / 1000.0;
        e.4 += r.grid_import_wh / 1000.0;
    }
    for (day, e) in &daily {
        let hemat = (e.0 + e.3 - e.2).max(0.0);
        let w = per_loc
            .get(&loc_key)
            .and_then(|m| m.get(day))
            .cloned()
            .unwrap_or(WeatherEntry { factor: 0.7, condition: "partly", cloud: 50 });
        let day_date = NaiveDate::parse_from_str(day, "%Y-%m-%d").map_err(|_| sqlx::Error::Configuration("bad day".into()))?;
        sqlx::query(
            "INSERT INTO daily_energy (device_id, day, pv_kwh, load_kwh, batt_charge_kwh, batt_discharge_kwh, grid_import_kwh, hemat_kwh, weather_condition, cloud_pct) \
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) \
             ON CONFLICT (device_id, day) DO UPDATE SET pv_kwh = EXCLUDED.pv_kwh, hemat_kwh = EXCLUDED.hemat_kwh, \
               weather_condition = EXCLUDED.weather_condition, cloud_pct = EXCLUDED.cloud_pct",
        )
        .bind(device_id)
        .bind(day_date)
        .bind((e.0 * 100.0).round() / 100.0)
        .bind((e.1 * 100.0).round() / 100.0)
        .bind((e.2 * 100.0).round() / 100.0)
        .bind((e.3 * 100.0).round() / 100.0)
        .bind((e.4 * 100.0).round() / 100.0)
        .bind((hemat * 100.0).round() / 100.0)
        .bind(w.condition)
        .bind(w.cloud as f64)
        .execute(pool)
        .await?;
    }
    Ok(())
}

// helper kecil agar truncate mempertahankan baris <= end
trait TruncateWhileOk {
    fn truncate_while_ok(&mut self, keep_from: usize, end: chrono::DateTime<Utc>);
}
impl TruncateWhileOk for Vec<SimRow> {
    fn truncate_while_ok(&mut self, keep_from: usize, end: chrono::DateTime<Utc>) {
        // buang baris dengan ts > end mulai dari belakang
        while let Some(last) = self.last() {
            if last.ts > end && self.len() > keep_from {
                self.pop();
            } else {
                break;
            }
        }
    }
}
