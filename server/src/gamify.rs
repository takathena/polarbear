// B2 Gamifikasi — streak, target harian, lencana (FEATURE-PLAN Bagian B2).
// Streak dihitung langsung dari daily_energy (tanpa tabel) sesuai rancangan;
// lencana disimpan di device_achievements. Dipakai bersama oleh:
// endpoint /api/goals + /api/achievements, job harian, dan Bot Telegram (C1).
use crate::state::AppState;
use chrono::{NaiveDate, Utc};
use serde_json::{json, Value};

pub const BADGE_LABELS: [(&str, &str); 12] = [
    ("streak", "Streak Target — capai target harian beruntun, naik level sampai 180 hari"),
    ("first_target", "Langkah Pertama — hari pertama capai target harian"),
    ("dawn_champion", "Juara Fajar — PV rutin menyala sebelum jam 7"),
    ("dusk_champion", "Juara Senja — PV rutin menyala sampai sore"),
    ("hemat_kwh", "Hemat kWh — akumulasi hemat, naik level sampai 4.000 kWh"),
    ("hemat_rp", "Hemat Rupiah — akumulasi nilai hemat, naik level sampai Rp 1 miliar"),
    ("pv_total", "Produksi PV — total produksi panel, naik level sampai 4.000 kWh"),
    ("pv_day15", "Hari Terang — produksi PV 20 kWh dalam sehari"),
    ("batt_total", "Discharge Baterai — total energi baterai, naik level sampai 1.000 kWh"),
    ("offgrid", "Mandiri PLN — hari tanpa impor grid, naik level sampai 30 hari"),
    ("goal_month", "Penembus Target — target bulan tercapai"),
    ("month50", "Sebulan Besar — hemat 250 kWh dalam sebulan"),
];

fn bl(code: &str) -> &'static str {
    BADGE_LABELS.iter().find(|(c, _)| *c == code).map(|(_, l)| *l).unwrap_or("")
}

/// Satu slot lencana berkeluarga: metrik yang sama menaikkan LEVEL slot itu
/// (transformasi), bukan membuka slot baru. `old` memetakan kode format lama
/// (satu kode per level) ke levelnya, agar lencana lama tidak dibayar ulang.
pub struct BadgeFam {
    pub code: &'static str,
    pub thresholds: &'static [f64],
    pub rewards: &'static [i64],
    pub old: &'static [(&'static str, i64)],
}

pub const BADGE_FAMS: &[BadgeFam] = &[
    BadgeFam { code: "streak", thresholds: &[3.0, 7.0, 15.0, 30.0, 90.0, 180.0], rewards: &[3, 5, 7, 14, 30, 60],
        old: &[("streak3", 1), ("streak7", 2), ("streak15", 3), ("streak30", 4), ("streak90", 5), ("streak180", 6)] },
    BadgeFam { code: "first_target", thresholds: &[1.0], rewards: &[3], old: &[("first_target", 1)] },
    BadgeFam { code: "dawn_champion", thresholds: &[1.0], rewards: &[7], old: &[("dawn_champion", 1)] },
    BadgeFam { code: "dusk_champion", thresholds: &[1.0], rewards: &[7], old: &[("dusk_champion", 1)] },
    BadgeFam { code: "hemat_kwh", thresholds: &[100.0, 1000.0, 4000.0], rewards: &[3, 7, 30],
        old: &[("kwh100", 1), ("kwh1000", 2), ("kwh500", 3)] },
    BadgeFam { code: "hemat_rp", thresholds: &[1_000_000.0, 5_000_000.0, 25_000_000.0, 100_000_000.0, 1_000_000_000.0], rewards: &[7, 14, 30, 60, 90],
        old: &[("rp1jt", 1), ("rp5jt", 2), ("rp25jt", 3), ("rp100jt", 4), ("rp1m", 5)] },
    BadgeFam { code: "pv_total", thresholds: &[1000.0, 4000.0], rewards: &[7, 30], old: &[("pv1000", 1)] },
    BadgeFam { code: "pv_day15", thresholds: &[20.0], rewards: &[7], old: &[("pv_day15", 1)] },
    BadgeFam { code: "batt_total", thresholds: &[500.0, 1000.0], rewards: &[14, 30], old: &[("batt500", 1)] },
    BadgeFam { code: "offgrid", thresholds: &[1.0, 7.0, 30.0], rewards: &[3, 7, 30],
        old: &[("day_offgrid", 1), ("offgrid7", 2)] },
    BadgeFam { code: "goal_month", thresholds: &[1.0], rewards: &[14], old: &[("goal_month", 1)] },
    BadgeFam { code: "month50", thresholds: &[250.0], rewards: &[30], old: &[("month50", 1)] },
];

fn fam(code: &str) -> &'static BadgeFam {
    BADGE_FAMS.iter().find(|f| f.code == code).unwrap()
}

/// Reward masa aktif (hari) untuk mencapai `level` pada keluarga `code`.
pub fn badge_reward_days(code: &str, level: i64) -> i64 {
    if level < 1 {
        return 0;
    }
    fam(code).rewards.get((level - 1) as usize).copied().unwrap_or(0)
}

/// Level yang dicapai metrik `value` pada keluarga `code` (0 = belum ada).
fn reached_level(code: &str, value: f64) -> i64 {
    fam(code).thresholds.iter().filter(|t| value >= **t).count() as i64
}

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
    pub best_streak: i64,
    pub days: Vec<Value>,
    pub total_hemat_kwh: f64,
    pub total_pv_kwh: f64,
    pub total_batt_kwh: f64,
    pub offgrid_days: i64,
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
    // MELINTASI BATAS BULAN (jendela 400 hari, untuk lencana 90 hari) — seperti aplikasi kebugaran.
    // Hari ini yang belum memenuhi tidak memutus streak (dihitung dari kemarin).
    let streak_rows: Vec<(NaiveDate, f64)> = sqlx::query_as(
        "SELECT day, hemat_kwh FROM daily_energy WHERE device_id = $1 \
         AND day >= (now() + interval '7 hours')::date - INTERVAL '400 days' ORDER BY day ASC",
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

    // best streak: rentetan terpanjang dalam jendela yang sama (hari tanpa data memutus rentetan).
    let mut best_streak: i64 = 0;
    {
        let mut run: i64 = 0;
        let mut prev: Option<chrono::NaiveDate> = None;
        for (day, hemat) in &streak_rows {
            if let Some(p) = prev {
                if day.signed_duration_since(p).num_days() != 1 { run = 0; }
            }
            if *hemat >= daily_target {
                run += 1;
                if run > best_streak { best_streak = run; }
            } else {
                run = 0;
            }
            prev = Some(*day);
        }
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

    // Total sepanjang masa untuk progres level lencana berkeluarga.
    let (total_hemat, total_pv, total_batt, offgrid): (f64, f64, f64, i64) = sqlx::query_as(
        "SELECT COALESCE(SUM(hemat_kwh),0), COALESCE(SUM(pv_kwh),0), COALESCE(SUM(batt_discharge_kwh),0), \
         COUNT(*) FILTER (WHERE grid_import_kwh <= 0.01 AND load_kwh > 1) \
         FROM daily_energy WHERE device_id = $1",
    )
    .bind(device_id)
    .fetch_one(&state.pool)
    .await?;

    Ok(GamifySnapshot {
        goal_kwh: crate::util::round2(goal_kwh),
        goal_auto,
        daily_target: crate::util::round2(daily_target),
        month_total: crate::util::round2(month_total),
        today_hemat: crate::util::round2(today_hemat),
        streak,
        best_streak,
        days,
        total_hemat_kwh: crate::util::round2(total_hemat),
        total_pv_kwh: crate::util::round2(total_pv),
        total_batt_kwh: crate::util::round2(total_batt),
        offgrid_days: offgrid,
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

    // Keluarga lencana -> level yang dicapai metrik saat ini (0 = belum).
    let mut want: Vec<(&str, i64)> = vec![];
    let push_if = |want: &mut Vec<(&'static str, i64)>, code: &'static str, value: f64| {
        let lv = reached_level(code, value);
        if lv > 0 {
            want.push((code, lv));
        }
    };
    push_if(&mut want, "streak", snap.streak as f64);
    if snap.month_total >= 1000.0 {
        want.push(("goal_month", 1));
    }

    // kwh1000 — akumulasi total hemat sepanjang masa
    let total: f64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(hemat_kwh),0) FROM daily_energy WHERE device_id = $1",
    )
    .bind(device_id)
    .fetch_one(&state.pool)
    .await?;
    push_if(&mut want, "hemat_kwh", total);

    // Level hemat rupiah: total kWh × tarif pemilik perangkat (fallback 1444,7)
    let rate: f64 = sqlx::query_scalar(
        "SELECT COALESCE(u.rate_rp_per_kwh, 0) FROM devices d LEFT JOIN users u ON u.id = d.owner_user_id WHERE d.id = $1",
    )
    .bind(device_id)
    .fetch_optional(&state.pool)
    .await?
    .flatten()
    .filter(|r| *r > 0.0)
    .unwrap_or(1444.7);
    push_if(&mut want, "hemat_rp", total * rate);

    // Langkah Pertama — pernah capai target harian sekali saja
    if snap.daily_target > 0.0 {
        let hit: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM daily_energy WHERE device_id = $1 AND hemat_kwh >= $2",
        )
        .bind(device_id)
        .bind(snap.daily_target)
        .fetch_one(&state.pool)
        .await?;
        if hit > 0 {
            want.push(("first_target", 1));
        }
    }

    // Agregat PV, discharge baterai, hari tanpa impor grid
    let (pv_total, pv_max_day, batt_total, offgrid_days, day_count): (f64, f64, f64, i64, i64) = sqlx::query_as(
        "SELECT COALESCE(SUM(pv_kwh),0), COALESCE(MAX(pv_kwh),0), COALESCE(SUM(batt_discharge_kwh),0), \
         COUNT(*) FILTER (WHERE grid_import_kwh <= 0.01 AND load_kwh > 1), COUNT(*) \
         FROM daily_energy WHERE device_id = $1",
    )
    .bind(device_id)
    .fetch_one(&state.pool)
    .await?;
    let _ = day_count;
    push_if(&mut want, "pv_total", pv_total);
    push_if(&mut want, "pv_day15", pv_max_day);
    push_if(&mut want, "batt_total", batt_total);
    push_if(&mut want, "offgrid", offgrid_days as f64);

    // Sebulan Besar — bulan terbaik >= 250 kWh hemat
    let best_month: f64 = sqlx::query_scalar(
        "SELECT COALESCE(MAX(h),0) FROM (SELECT SUM(hemat_kwh) AS h FROM daily_energy WHERE device_id = $1 GROUP BY date_trunc('month', day)) m",
    )
    .bind(device_id)
    .fetch_one(&state.pool)
    .await?;
    push_if(&mut want, "month50", best_month);

    // Juara Senja — rata-rata jam PV terakhir (14 hari terakhir) sesudah 17:30 WIB
    let last_hours: Vec<(f64,)> = sqlx::query_as(
        "SELECT MAX(EXTRACT(HOUR FROM (ts + interval '7 hours')))::double precision AS h \
         FROM readings WHERE device_id = $1 AND pv_w > 5 \
           AND ts >= now() - interval '14 days' \
         GROUP BY (ts + interval '7 hours')::date",
    )
    .bind(device_id)
    .fetch_all(&state.pool)
    .await?;
    let lhs: Vec<f64> = last_hours.iter().map(|r| r.0).collect();
    if lhs.len() >= 5 {
        let avg = lhs.iter().sum::<f64>() / lhs.len() as f64;
        if avg >= 17.5 {
            want.push(("dusk_champion", 1));
        }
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
            want.push(("dawn_champion", 1));
        }
    }

    // Level tersimpan saat ini (format keluarga + kode lama per level).
    let existing: Vec<(String, i32)> = sqlx::query_as(
        "SELECT code, level FROM device_achievements WHERE device_id = $1",
    )
    .bind(device_id)
    .fetch_all(&state.pool)
    .await?;
    let level_of = |code: &str| existing.iter().find(|(c, _)| c == code).map(|(_, l)| *l as i64).unwrap_or(0);

    for (code, reached) in want {
        let f = fam(code);
        let stored = level_of(code);
        let old_prev = f.old.iter().filter(|(oc, _)| level_of(oc) > 0 || existing.iter().any(|(c, _)| c == oc)).map(|(_, l)| *l).max().unwrap_or(0);
        let prev = stored.max(old_prev);
        let target = reached.max(prev);
        // Simpan/naikkan level slot keluarga ini (level tidak pernah turun).
        sqlx::query(
            "INSERT INTO device_achievements (id, device_id, code, label, level) VALUES ($1,$2,$3,$4,$5) \
             ON CONFLICT (device_id, code) DO UPDATE SET level = EXCLUDED.level, label = EXCLUDED.label, \
             unlocked_at = CASE WHEN EXCLUDED.level > device_achievements.level THEN now() ELSE device_achievements.unlocked_at END",
        )
        .bind(crate::util::gen_id())
        .bind(device_id)
        .bind(code)
        .bind(bl(code))
        .bind(target as i32)
        .execute(&state.pool)
        .await?;
        if reached > prev {
            // Reward hanya level baru di atas yang pernah diraih (format lama
            // termasuk): jumlahkan reward level prev+1..=reached.
            let days: i64 = f.rewards.iter().skip(prev as usize).take((reached - prev) as usize).sum();
            if days > 0 {
                sqlx::query(
                    "UPDATE subscriptions SET expires_at = GREATEST(expires_at, now()) + make_interval(days => $2), \
                     status = 'active', updated_at = now() \
                     WHERE device_id = $1 AND status <> 'revoked'",
                )
                .bind(device_id)
                .bind(days as i32)
                .execute(&state.pool)
                .await?;
            }
            earned.push(json!({ "code": code, "label": bl(code), "level": reached, "rewardDays": days }));
        }
    }
    Ok(earned)
}

/// Daftar lencana yang sudah diraih (format keluarga saja) untuk tampilan UI.
pub async fn list_badges(state: &AppState, device_id: &str) -> Result<Vec<Value>, sqlx::Error> {
    let rows: Vec<(String, String, chrono::DateTime<Utc>, i32)> = sqlx::query_as(
        "SELECT code, label, unlocked_at, level FROM device_achievements WHERE device_id = $1 ORDER BY unlocked_at ASC",
    )
    .bind(device_id)
    .fetch_all(&state.pool)
    .await?;
    Ok(rows
        .into_iter()
        .filter(|(code, _, _, _)| BADGE_LABELS.iter().any(|(c, _)| c == code))
        .map(|(code, label, at, level)| {
            let label = { let b = bl(&code); if b.is_empty() { label } else { b.to_string() } };
            json!({ "code": code, "label": label, "unlockedAt": crate::util::iso(at), "level": level, "rewardDays": badge_reward_days(&code, level as i64) })
        })
        .collect())
}
