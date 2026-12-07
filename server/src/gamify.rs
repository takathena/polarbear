// B2 Gamifikasi — streak, target harian, lencana (FEATURE-PLAN Bagian B2).
// Streak dihitung langsung dari daily_energy (tanpa tabel) sesuai rancangan;
// lencana disimpan di device_achievements. Dipakai bersama oleh:
// endpoint /api/goals + /api/achievements, job harian, dan Bot Telegram (C1).
use crate::state::AppState;
use chrono::{NaiveDate, Utc};
use serde_json::{json, Value};

pub const BADGE_LABELS: [(&str, &str); 5] = [
    ("streak7", "Sepekan Kokoh — 7 hari beruntun capai target"),
    ("streak30", "Bulan Penuh — 30 hari beruntun capai target"),
    ("kwh1000", "Hari Seribu kWh — akumulasi 1.000 kWh hemat"),
    ("dawn_champion", "Juara Fajar — PV rutin menyala sebelum jam 7"),
    ("goal_month", "Penembus Target — target bulan tercapai"),
];

/// Target bulanan efektif: nilai user, atau otomatis (rata-rata hemat 3 bulan
/// terakhir, minimum 30 kWh) bila user tidak pernah mengisi.
pub async fn effective_goal(state: &AppState, device_id: &str) -> Result<(f64, bool), sqlx::Error> {
    // (goal_kwh, auto?)
    let user_goal: Option<f64> =
        sqlx::query_scalar("SELECT monthly_kwh FROM device_goals WHERE device_id = $1")
            .bind(device_id)
            .fetch_optional(&state.pool)
            .await?;
    if let Some(g) = user_goal {
        if g > 0.0 {
            return Ok((g, false));
        }
    }
    let auto: Option<f64> = sqlx::query_scalar(
        "SELECT AVG(m.h) FROM (SELECT date_trunc('month', day) AS mo, SUM(hemat_kwh) AS h \
         FROM daily_energy WHERE device_id = $1 \
           AND day >= (now() + interval '7 hours')::date - interval '3 months' \
           AND day < (now() + interval '7 hours')::date GROUP BY mo) m",
    )
    .bind(device_id)
    .fetch_one(&state.pool)
    .await
    .ok()
    .flatten();
    Ok((auto.unwrap_or(30.0).max(30.0), true))
}

pub struct GamifySnapshot {
    pub goal_kwh: f64,
    pub goal_auto: bool,
    pub daily_target: f64,
    pub month_total: f64,
    pub today_hemat: f64,
    pub streak: i64,
    pub best_streak_hint: i64,
    pub days: Vec<Value>,
}

/// Snapshot gamifikasi satu device untuk bulan (default: bulan berjalan WIB).
pub async fn snapshot(state: &AppState, device_id: &str, month: Option<&str>) -> Result<GamifySnapshot, sqlx::Error> {
    let today = crate::util::jakarta_date(Utc::now());
    let month_str = match month {
        Some(m) if m.len() == 7 => m.to_string(),
        _ => today.format("%Y-%m").to_string(),
    };
    let (goal_kwh, goal_auto) = effective_goal(state, device_id).await?;
    let daily_target = goal_kwh / 30.0;

    // baris harian bulan terpilih
    let (start, end) = month_bounds(&month_str);
    let rows: Vec<(NaiveDate, f64, f64, f64, f64, f64, f64)> = sqlx::query_as(
        "SELECT day, hemat_kwh, pv_kwh, load_kwh, batt_charge_kwh, batt_discharge_kwh, grid_import_kwh \
         FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < $3 ORDER BY day ASC",
    )
    .bind(device_id)
    .bind(start)
    .bind(end)
    .fetch_all(&state.pool)
    .await?;

    let month_total: f64 = rows.iter().map(|r| r.1).sum();
    let today_hemat = rows
        .iter()
        .find(|r| r.0 == today)
        .map(|r| r.1)
        .unwrap_or(0.0);

    // streak: hari beruntun memenuhi target harian, dihitung mundur dari hari ini
    // MELINTASI BATAS BULAN (jendela 60 hari) — seperti aplikasi kebugaran.
    // Hari ini yang belum memenuhi tidak memutus streak (dihitung dari kemarin).
    let streak_rows: Vec<(NaiveDate, f64)> = sqlx::query_as(
        "SELECT day, hemat_kwh FROM daily_energy WHERE device_id = $1 \
         AND day >= (now() + interval '7 hours')::date - INTERVAL '60 days' ORDER BY day ASC",
    )
    .bind(device_id)
    .fetch_all(&state.pool)
    .await?;
    let mut streak: i64 = 0;
    let mut cursor = today;
    let mut skipped_today = false;
    loop {
        let Some((_, hemat)) = streak_rows.iter().rev().find(|r| r.0 == cursor) else {
            break;
        };
        if *hemat >= daily_target {
            streak += 1;
        } else if cursor == today && !skipped_today {
            skipped_today = true; // hari masih berjalan — tidak menghukum
        } else {
            break;
        }
        // berhenti otomatis saat hari tidak punya data (find di atas → None)
        cursor = cursor.pred_opt().unwrap_or(cursor);
    }

    let days: Vec<Value> = rows
        .iter()
        .map(|(day, hemat, pv, load, batt_charge, batt_discharge, grid)| {
            let ratio = if daily_target > 0.0 { hemat / daily_target } else { 0.0 };
            let state_s = if ratio >= 1.0 {
                "green"
            } else if ratio >= 0.8 {
                "yellow"
            } else {
                "gray"
            };
            json!({
                "day": day.to_string(),
                "hematKwh": crate::util::round2(*hemat),
                "pvKwh": crate::util::round2(*pv),
                "loadKwh": crate::util::round2(*load),
                "battChargeKwh": crate::util::round2(*batt_charge),
                "battDischargeKwh": crate::util::round2(*batt_discharge),
                "gridImportKwh": crate::util::round2(*grid),
                "targetKwh": crate::util::round2(daily_target),
                "state": state_s,
            })
        })
        .collect();

    Ok(GamifySnapshot {
        goal_kwh: crate::util::round2(goal_kwh),
        goal_auto,
        daily_target: crate::util::round2(daily_target),
        month_total: crate::util::round2(month_total),
        today_hemat: crate::util::round2(today_hemat),
        streak,
        best_streak_hint: streak,
        days,
    })
}

fn month_bounds(month: &str) -> (NaiveDate, NaiveDate) {
    let y: i32 = month[0..4].parse().unwrap_or(2026);
    let m: u32 = month[5..7].parse().unwrap_or(1);
    let start = NaiveDate::from_ymd_opt(y, m, 1).unwrap_or(today_anchor());
    let next = if m == 12 {
        NaiveDate::from_ymd_opt(y + 1, 1, 1).unwrap()
    } else {
        NaiveDate::from_ymd_opt(y, m + 1, 1).unwrap()
    };
    (start, next)
}

fn today_anchor() -> NaiveDate {
    crate::util::jakarta_date(Utc::now())
}

/// Pengecekan lencana: menyisipkan lencana yang BARU diraih dan mengembalikan
/// daftarnya (untuk pesan Telegram + UI). Aman dipanggil berulang.
pub async fn check_badges(state: &AppState, device_id: &str) -> Result<Vec<Value>, sqlx::Error> {
    let snap = snapshot(state, device_id, None).await?;
    let mut earned: Vec<Value> = vec![];

    let mut want: Vec<(&str, &str)> = vec![];
    if snap.streak >= 7 {
        want.push(("streak7", BADGE_LABELS[0].1));
    }
    if snap.streak >= 30 {
        want.push(("streak30", BADGE_LABELS[1].1));
    }
    if snap.month_total >= 1000.0 {
        want.push(("goal_month", BADGE_LABELS[4].1));
    }

    // kwh1000 — akumulasi total hemat sepanjang masa
    let total: f64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(hemat_kwh),0) FROM daily_energy WHERE device_id = $1",
    )
    .bind(device_id)
    .fetch_one(&state.pool)
    .await?;
    if total >= 1000.0 {
        want.push(("kwh1000", BADGE_LABELS[2].1));
    }

    // Juara Fajar — rata-rata jam PV pertama (14 hari terakhir) sebelum jam 7 WIB
    let first_hours: Vec<(f64,)> = sqlx::query_as(
        "SELECT MIN(EXTRACT(HOUR FROM (ts + interval '7 hours')))::double precision AS h \
         FROM readings WHERE device_id = $1 AND pv_w > 5 \
           AND ts >= now() - interval '14 days' \
         GROUP BY (ts + interval '7 hours')::date",
    )
    .bind(device_id)
    .fetch_all(&state.pool)
    .await?;
    let hs: Vec<f64> = first_hours.iter().map(|r| r.0).collect();
    if hs.len() >= 5 {
        let avg = hs.iter().sum::<f64>() / hs.len() as f64;
        if avg < 6.5 {
            want.push(("dawn_champion", BADGE_LABELS[3].1));
        }
    }

    for (code, label) in want {
        let exists: Option<String> =
            sqlx::query_scalar("SELECT id FROM device_achievements WHERE device_id = $1 AND code = $2")
                .bind(device_id)
                .bind(code)
                .fetch_optional(&state.pool)
                .await?;
        if exists.is_none() {
            sqlx::query(
                "INSERT INTO device_achievements (id, device_id, code, label) VALUES ($1,$2,$3,$4) \
                 ON CONFLICT (device_id, code) DO NOTHING",
            )
            .bind(crate::util::gen_id())
            .bind(device_id)
            .bind(code)
            .bind(label)
            .execute(&state.pool)
            .await?;
            earned.push(json!({ "code": code, "label": label }));
        }
    }
    Ok(earned)
}

/// Daftar lencana yang sudah diraih (untuk tampilan UI).
pub async fn list_badges(state: &AppState, device_id: &str) -> Result<Vec<Value>, sqlx::Error> {
    let rows: Vec<(String, String, chrono::DateTime<Utc>)> = sqlx::query_as(
        "SELECT code, label, unlocked_at FROM device_achievements WHERE device_id = $1 ORDER BY unlocked_at ASC",
    )
    .bind(device_id)
    .fetch_all(&state.pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(code, label, at)| {
            json!({ "code": code, "label": label, "unlockedAt": crate::util::iso(at) })
        })
        .collect())
}
