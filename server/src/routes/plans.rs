// Paket harga (Fase 0) — dibaca halaman Langganan dan wizard onboarding,
// serta dapat diubah admin tanpa deploy ulang.
use crate::auth::{audit, require_admin, require_auth, AuditEntry};
use crate::error::ApiError;
use crate::state::AppState;
use axum::extract::State;
use axum::http::HeaderMap;
use axum::Json;
use serde_json::{json, Value};

#[derive(Clone)]
struct PlanRow {
    key: String,
    label_id: String,
    label_en: String,
    days: i32,
    price_rp: f64,
    base_monthly_rp: f64,
    discount_pct: f64,
    is_trial: bool,
    active: bool,
    sort_order: i32,
}

impl PlanRow {
    fn to_json(&self) -> Value {
        json!({
            "key": self.key,
            "labelId": self.label_id,
            "labelEn": self.label_en,
            "days": self.days,
            "priceRp": self.price_rp,
            "baseMonthlyRp": self.base_monthly_rp,
            "discountPct": self.discount_pct,
            "isTrial": self.is_trial,
            "active": self.active,
            "sortOrder": self.sort_order,
        })
    }
}

fn row_from_tuple(r: (String, String, String, i32, f64, f64, f64, bool, bool, i32)) -> PlanRow {
    PlanRow {
        key: r.0,
        label_id: r.1,
        label_en: r.2,
        days: r.3,
        price_rp: r.4,
        base_monthly_rp: r.5,
        discount_pct: r.6,
        is_trial: r.7,
        active: r.8,
        sort_order: r.9,
    }
}

async fn load_plans(state: &AppState) -> Result<Vec<PlanRow>, sqlx::Error> {
    let rows: Vec<(String, String, String, i32, f64, f64, f64, bool, bool, i32)> = sqlx::query_as(
        "SELECT key, label_id, label_en, days, price_rp, base_monthly_rp, discount_pct, \
                is_trial, active, sort_order \
         FROM plans ORDER BY sort_order ASC, key ASC",
    )
    .fetch_all(&state.pool)
    .await?;
    Ok(rows.into_iter().map(row_from_tuple).collect())
}

/// GET /api/plans — daftar paket untuk halaman langganan/onboarding.
pub async fn get_plans(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    require_auth(&state, &headers).await?;

    let plans = load_plans(&state).await?;
    let admin_whatsapp: Option<String> =
        sqlx::query_scalar("SELECT value FROM app_settings WHERE key = 'admin_whatsapp'")
            .fetch_optional(&state.pool)
            .await?
            .flatten();

    Ok(Json(json!({
        "plans": plans.iter().map(|p| p.to_json()).collect::<Vec<_>>(),
        "adminWhatsapp": admin_whatsapp.unwrap_or_default(),
    })))
}

/// POST /api/admin/plans — ubah satu paket.
pub async fn admin_update_plan(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let admin = require_admin(&state, &headers).await?;
    let b = body.0;

    let key = b
        .get("key")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiError::bad("missing_key"))?
        .to_string();

    let current: Option<(String, String, i32, f64, f64, f64, bool, bool, i32)> = sqlx::query_as(
        "SELECT label_id, label_en, days, price_rp, base_monthly_rp, discount_pct, \
                is_trial, active, sort_order FROM plans WHERE key = $1",
    )
    .bind(&key)
    .fetch_optional(&state.pool)
    .await?;
    let Some(cur) = current else {
        return Err(ApiError::not_found());
    };

    let label_id = b
        .get("labelId")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&cur.0)
        .to_string();
    let label_en = b
        .get("labelEn")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&cur.1)
        .to_string();
    let days = b.get("days").and_then(|v| v.as_i64()).unwrap_or(cur.2 as i64);
    if !(1..=3650).contains(&days) {
        return Err(ApiError::bad("bad_days").with("detail", "days harus 1..3650"));
    }
    let price_rp = b
        .get("priceRp")
        .and_then(|v| v.as_f64())
        .filter(|v| v.is_finite())
        .unwrap_or(cur.3);
    let base_monthly_rp = b
        .get("baseMonthlyRp")
        .and_then(|v| v.as_f64())
        .filter(|v| v.is_finite())
        .unwrap_or(cur.4);
    let discount_pct = b
        .get("discountPct")
        .and_then(|v| v.as_f64())
        .filter(|v| v.is_finite())
        .unwrap_or(cur.5);
    if price_rp < 0.0 || base_monthly_rp < 0.0 || !(0.0..=100.0).contains(&discount_pct) {
        return Err(ApiError::bad("bad_price")
            .with("detail", "harga tidak boleh negatif, diskon 0..100"));
    }
    let active = b.get("active").and_then(|v| v.as_bool()).unwrap_or(cur.7);
    let sort_order = b
        .get("sortOrder")
        .and_then(|v| v.as_i64())
        .map(|v| v.clamp(-1000, 1000) as i32)
        .unwrap_or(cur.8);

    sqlx::query(
        "UPDATE plans SET label_id = $2, label_en = $3, days = $4, price_rp = $5, \
         base_monthly_rp = $6, discount_pct = $7, active = $8, sort_order = $9, updated_at = now() \
         WHERE key = $1",
    )
    .bind(&key)
    .bind(&label_id)
    .bind(&label_en)
    .bind(days as i32)
    .bind(price_rp)
    .bind(base_monthly_rp)
    .bind(discount_pct)
    .bind(active)
    .bind(sort_order)
    .execute(&state.pool)
    .await?;

    audit(
        &state.pool,
        AuditEntry {
            device_id: None,
            user_id: Some(&admin.id),
            actor: &format!("admin:{}", admin.email),
            action: "plan_update",
            target: Some(&key),
            old_val: Some(format!(
                "{}|{}|{}|{}|{}|{}|{}",
                cur.0, cur.1, cur.2, cur.3, cur.4, cur.5, cur.7
            )),
            new_val: Some(format!(
                "{}|{}|{}|{}|{}|{}|{}",
                label_id, label_en, days, price_rp, base_monthly_rp, discount_pct, active
            )),
            status: Some("ok"),
            detail: Some("harga paket diubah dari panel admin"),
        },
    )
    .await;

    let plan = PlanRow {
        key,
        label_id,
        label_en,
        days: days as i32,
        price_rp,
        base_monthly_rp,
        discount_pct,
        is_trial: cur.6,
        active,
        sort_order,
    };
    Ok(Json(json!({ "ok": true, "plan": plan.to_json() })))
}

/// GET /api/admin/payments — riwayat pembayaran manual.
pub async fn admin_payments(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    require_admin(&state, &headers).await?;

    let rows: Vec<(
        String,
        String,
        String,
        Option<String>,
        f64,
        String,
        Option<String>,
        chrono::DateTime<chrono::Utc>,
        String,
    )> = sqlx::query_as(
        "SELECT p.id, p.device_id, d.name, p.plan, p.amount_rp, p.method, p.note, p.paid_at, p.recorded_by \
         FROM payments p JOIN devices d ON d.id = p.device_id \
         ORDER BY p.paid_at DESC LIMIT 200",
    )
    .fetch_all(&state.pool)
    .await?;

    let total_this_month: f64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(amount_rp),0) FROM payments WHERE paid_at >= date_trunc('month', now())",
    )
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(json!({
        "totalThisMonth": total_this_month,
        "payments": rows.iter().map(|r| json!({
            "id": r.0,
            "deviceId": r.1,
            "deviceName": r.2,
            "plan": r.3,
            "amountRp": r.4,
            "method": r.5,
            "note": r.6,
            "paidAt": crate::util::iso(r.7),
            "recordedBy": r.8,
        })).collect::<Vec<_>>(),
    })))
}
