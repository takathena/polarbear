// C1 Bot Telegram interaktif (FEATURE-PLAN C1).
// - Penghubungan akun via kode sekali-pakai "PB-XXXXXX" (tabel telegram_link_codes)
// - Perintah teks: hari ini · bulan ini · streak · langganan · status · bantuan
// - Produksi: polling getUpdates per bot user di job 60 detik (tidak butuh
//   domain HTTPS publik). Sandbox/uji: endpoint /api/telegram/simulate memanggil
//   handler yang sama dan mengembalikan jawaban tanpa mengirim (dry-run).
use crate::state::AppState;
use chrono::Utc;
use serde_json::Value;

fn fmt_kwh(v: f64) -> String {
    format!("{:.1}", v).replace('.', ",")
}

fn waktu_wib() -> String {
    (Utc::now() + chrono::Duration::hours(crate::util::JKT_HOURS))
        .format("%H:%M")
        .to_string()
}

/// Buat (atau pakai ulang yang masih hidup) kode penghubung user.
pub async fn make_link_code(state: &AppState, user_id: &str) -> Result<String, sqlx::Error> {
    // pakai ulang kode aktif milik user agar tidak menumpuk
    let existing: Option<String> = sqlx::query_scalar(
        "SELECT code FROM telegram_link_codes WHERE user_id = $1 AND used_at IS NULL \
         AND expires_at > now() ORDER BY expires_at DESC LIMIT 1",
    )
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?;
    if let Some(c) = existing {
        return Ok(c);
    }
    // coba maksimal 5 kali (tabrakan kode 6 digit sangat jarang)
    for _ in 0..5 {
        let mut b = [0u8; 4];
        rand::RngCore::fill_bytes(&mut rand::rngs::OsRng, &mut b);
        let code = format!("PB-{:06}", u32::from_be_bytes(b) % 1_000_000);
        let res = sqlx::query(
            "INSERT INTO telegram_link_codes (code, user_id, expires_at) VALUES ($1,$2, now() + interval '15 minutes') \
             ON CONFLICT (code) DO NOTHING RETURNING code",
        )
        .bind(&code)
        .bind(user_id)
        .fetch_optional(&state.pool)
        .await?;
        if res.is_some() {
            return Ok(code);
        }
    }
    Err(sqlx::Error::Configuration("gagal membuat kode penghubung unik".into()))
}

pub async fn linked_chat(state: &AppState, user_id: &str) -> Result<Option<String>, sqlx::Error> {
    Ok(sqlx::query_scalar("SELECT chat_id FROM telegram_links WHERE user_id = $1")
        .bind(user_id)
        .fetch_optional(&state.pool)
        .await?
        .flatten())
}

/// Inti bot: terima satu pesan chat, balas satu teks.
/// `sender_user_hint` dipakai saat dry-run/simulate (pemanggil ter-autentikasi).
pub async fn handle_message(
    state: &AppState,
    chat_id: &str,
    text: &str,
    sender_user_hint: Option<&str>,
) -> Result<String, sqlx::Error> {
    let t = text.trim();
    let lower = t.to_lowercase();

    // ---------- alur penghubungan ----------
    // "/start PB-123456" atau pesan yang berisi kode PB-XXXXXX
    let code_token = t
        .split_whitespace()
        .find(|w| w.to_uppercase().starts_with("PB-") && w.len() >= 6 && w.len() <= 12)
        .map(|w| w.trim_matches(|c: char| !c.is_ascii_alphanumeric()).to_uppercase());
    if let Some(code) = code_token {
        let row: Option<(String, chrono::DateTime<Utc>, Option<chrono::DateTime<Utc>>)> = sqlx::query_as(
            "SELECT user_id, expires_at, used_at FROM telegram_link_codes WHERE code = $1",
        )
        .bind(&code)
        .fetch_optional(&state.pool)
        .await?;
        match row {
            Some((user_id, expires_at, used_at)) if used_at.is_none() && expires_at > Utc::now() => {
                sqlx::query(
                    "INSERT INTO telegram_links (user_id, chat_id) VALUES ($1,$2) \
                     ON CONFLICT (user_id) DO UPDATE SET chat_id = EXCLUDED.chat_id, linked_at = now()",
                )
                .bind(&user_id)
                .bind(chat_id)
                .execute(&state.pool)
                .await?;
                sqlx::query("UPDATE telegram_link_codes SET used_at = now() WHERE code = $1")
                    .bind(&code)
                    .execute(&state.pool)
                    .await?;
                let name: String = sqlx::query_scalar("SELECT name FROM users WHERE id = $1")
                    .bind(&user_id)
                    .fetch_one(&state.pool)
                    .await
                    .unwrap_or_default();
                Ok(format!(
                    "Tersambung, {name}!\nChat ini sekarang menerima kabar inverter-mu.\nKetik \"bantuan\" untuk melihat perintah."
                ))
            }
            _ => Ok("Kode tidak dikenal atau sudah kedaluwarsa.\nBuka aplikasi → Pengaturan → Hubungkan Telegram untuk kode baru.".into()),
        }
    } else {
        // pesan biasa: harus dikenali chat-nya
        let uid: Option<String> = match sender_user_hint {
            Some(h) => {
                // dry-run: hanya bila chat terhubung milik user itu (atau belum ada)
                let own: Option<String> = sqlx::query_scalar(
                    "SELECT user_id FROM telegram_links WHERE chat_id = $1",
                )
                .bind(chat_id)
                .fetch_optional(&state.pool)
                .await?
                .flatten();
                match own {
                    Some(u) if u == h => Some(u),
                    None => Some(h.to_string()),
                    _ => None,
                }
            }
            None => sqlx::query_scalar("SELECT user_id FROM telegram_links WHERE chat_id = $1")
                .bind(chat_id)
                .fetch_optional(&state.pool)
                .await?
                .flatten(),
        };
        let Some(user_id) = uid else {
            return Ok("Halo! Chat ini belum terhubung ke akun PolarBear.\nBuka aplikasi → Pengaturan → Hubungkan Telegram → kirim kode \"PB-XXXXXX\" ke sini.".into());
        };
        answer_command(state, &user_id, &lower).await
    }
}

async fn answer_command(state: &AppState, user_id: &str, lower: &str) -> Result<String, sqlx::Error> {
    let devices: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT d.id, d.name, d.status FROM devices d WHERE d.owner_user_id = $1 ORDER BY d.created_at ASC",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await?;
    if devices.is_empty() {
        return Ok("Belum ada inverter terdaftar di akunmu.\nHubungi admin PolarBear untuk pemasangan.".into());
    }

    if lower.contains("bantuan") || lower.contains("help") || lower == "/start" {
        return Ok(
            "Perintah yang kupahami:\n• hari ini — produksi & hemat hari berjalan\n• bulan ini — total bulan vs target\n• streak — hari beruntun capai target\n• status — online/offline + baterai\n• langganan — sisa masa aktif\n• bantuan — ya, ini dia".into(),
        );
    }

    if lower.contains("hari ini") {
        let mut out = String::from(&format!("Hari ini (s.d. {} WIB)\n", waktu_wib()));
        for (id, name, status) in &devices {
            let r = sqlx::query_as::<_, (f64, f64, f64)>(
                "SELECT pv_kwh, load_kwh, hemat_kwh FROM daily_energy \
                 WHERE device_id = $1 AND day = (now() + interval '7 hours')::date",
            )
            .bind(id)
            .fetch_optional(&state.pool)
            .await?;
            let soc: f64 = sqlx::query_scalar(
                "SELECT COALESCE(soc,0) FROM readings WHERE device_id = $1 ORDER BY ts DESC LIMIT 1",
            )
            .bind(id)
            .fetch_one(&state.pool)
            .await
            .unwrap_or(0.0);
            let (pv, load, hemat) = r.unwrap_or((0.0, 0.0, 0.0));
            out.push_str(&format!(
                "\n{name}: PV {} · Beban {} · Hemat {} kWh\nStatus {} · Baterai {:.0}%",
                fmt_kwh(pv), fmt_kwh(load), fmt_kwh(hemat),
                if status == "online" { "ONLINE" } else { "OFFLINE" }, soc
            ));
        }
        return Ok(out);
    }

    if lower.contains("bulan ini") {
        let mut out = String::from("Bulan ini\n");
        for (id, name, _) in &devices {
            let tot: f64 = sqlx::query_scalar(
                "SELECT COALESCE(SUM(hemat_kwh),0) FROM daily_energy \
                 WHERE device_id = $1 AND to_char(day,'YYYY-MM') = to_char((now() + interval '7 hours')::date,'YYYY-MM')",
            )
            .bind(id)
            .fetch_one(&state.pool)
            .await?;
            let (goal, auto) = crate::gamify::effective_goal(state, id).await?;
            let pct = if goal > 0.0 { 100.0 * tot / goal } else { 0.0 };
            out.push_str(&format!(
                "\n{name}: hemat {} kWh ({:.0}% dari target {}{})",
                fmt_kwh(tot),
                pct.min(999.0),
                fmt_kwh(goal),
                if auto { ", otomatis" } else { "" }
            ));
        }
        return Ok(out);
    }

    if lower.contains("streak") {
        let mut out = String::new();
        for (id, name, _) in &devices {
            let snap = crate::gamify::snapshot(state, id, None).await?;
            let mini: String = snap
                .days
                .iter()
                .rev()
                .take(14)
                .map(|d| match d["state"].as_str().unwrap_or("gray") {
                    "green" => "🟩",
                    "yellow" => "🟨",
                    _ => "⬜",
                })
                .collect::<Vec<&str>>()
                .into_iter()
                .rev()
                .collect();
            out.push_str(&format!(
                "\n{name}: streak {} hari\n14 hari terakhir: {}\n",
                snap.streak, mini
            ));
        }
        return Ok(out.trim_end().to_string());
    }

    if lower.contains("langganan") || lower.contains("langganan") || lower.contains("subscription") {
        let mut out = String::from("Masa langganan\n");
        for (id, name, _) in &devices {
            let row = sqlx::query_as::<_, (String, chrono::DateTime<Utc>)>(
                "SELECT status, expires_at FROM subscriptions WHERE device_id = $1",
            )
            .bind(id)
            .fetch_optional(&state.pool)
            .await?;
            match row {
                Some((status, exp)) => {
                    let days = ((exp - Utc::now()).num_milliseconds() as f64 / 86400_000.0).ceil() as i64;
                    out.push_str(&format!(
                        "\n{name}: {} — {} hari lagi (s.d. {})",
                        if status == "active" { "AKTIF" } else { "BERAKHIR" },
                        days.max(0),
                        exp.format("%d %b %Y")
                    ));
                }
                None => out.push_str(&format!("\n{name}: tanpa langganan")),
            }
        }
        return Ok(out);
    }

    if lower.contains("status") {
        let mut out = String::new();
        for (id, name, status) in &devices {
            let r = sqlx::query_as::<_, (f64, f64, f64, f64, chrono::DateTime<Utc>)>(
                "SELECT soc, pv_w, load_w, temp_c, ts FROM readings WHERE device_id = $1 ORDER BY ts DESC LIMIT 1",
            )
            .bind(id)
            .fetch_optional(&state.pool)
            .await?;
            match r {
                Some((soc, pv, load, temp, ts)) => out.push_str(&format!(
                    "\n{name}: {} · SoC {:.0}% · PV {:.0} W · Beban {:.0} W · Suhu {:.0}°C\nData terakhir {} WIB",
                    if status == "online" { "ONLINE" } else { "OFFLINE" },
                    soc, pv, load, temp,
                    (ts + chrono::Duration::hours(7)).format("%H:%M")
                )),
                None => out.push_str(&format!("\n{name}: belum ada data")),
            }
        }
        return Ok(out);
    }

    Ok("Perintah tidak dikenal. Ketik \"bantuan\" untuk daftar perintah.".into())
}

/// Polling getUpdates untuk semua user yang bot-nya aktif (job 60 detik).
/// Offset disimpan di app_settings per chat agar pesan tidak dobel.
pub async fn poll_all(state: &AppState) -> Result<usize, sqlx::Error> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT u.id, u.bot_token FROM users u \
         JOIN telegram_links tl ON tl.user_id = u.id \
         WHERE u.bot_token IS NOT NULL AND u.bot_token <> '' AND u.telegram_enabled = true",
    )
    .fetch_all(&state.pool)
    .await?;
    let mut handled = 0usize;
    for (_uid, bot) in rows {
        let url = format!("https://api.telegram.org/bot{bot}/getUpdates?timeout=0");
        let Ok(resp) = state.http.get(&url).timeout(std::time::Duration::from_secs(8)).send().await else {
            continue;
        };
        if !resp.status().is_success() {
            continue; // token palsu / jaringan mati — diabaikan pelan
        }
        let Ok(body) = resp.json::<Value>().await else { continue };
        let Some(updates) = body.get("result").and_then(|v| v.as_array()) else { continue };
        let mut max_update = 0i64;
        for u in updates {
            let uid = u.get("update_id").and_then(|v| v.as_i64()).unwrap_or(0);
            if uid > max_update {
                max_update = uid;
            }
            let Some(msg) = u.get("message") else { continue };
            let chat = msg.pointer("/chat/id").and_then(|v| v.as_i64()).map(|v| v.to_string());
            let text = msg.get("text").and_then(|v| v.as_str()).unwrap_or("").to_string();
            if let (Some(chat), false) = (chat, text.is_empty()) {
                if let Ok(reply) = handle_message(state, &chat, &text, None).await {
                    crate::notify::send_telegram(state, &bot, &chat, &reply).await;
                    handled += 1;
                }
            }
        }
        if max_update > 0 {
            let key = format!("tg_offset_{bot}");
            let last: Option<String> =
                sqlx::query_scalar("SELECT value FROM app_settings WHERE key = $1")
                    .bind(&key)
                    .fetch_optional(&state.pool)
                    .await?;
            let last_i: i64 = last.and_then(|s| s.parse().ok()).unwrap_or(0);
            if max_update > last_i {
                let _ = sqlx::query(
                    "INSERT INTO app_settings (key, value) VALUES ($1,$2) \
                     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
                )
                .bind(&key)
                .bind(max_update.to_string())
                .execute(&state.pool)
                .await;
            }
        }
    }
    Ok(handled)
}
