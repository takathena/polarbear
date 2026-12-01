use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sqlx::PgPool;
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PollConfig {
    #[serde(default = "default_input_fc")]
    pub input_fc: u8,
    #[serde(default = "default_input_ranges")]
    pub input_ranges: Vec<[u16; 2]>,
    #[serde(default = "default_holding_fc")]
    pub holding_fc: u8,
    #[serde(default = "default_holding_ranges")]
    pub holding_ranges: Vec<[u16; 2]>,
}

fn default_input_fc() -> u8 { 4 }
fn default_holding_fc() -> u8 { 3 }
fn default_input_ranges() -> Vec<[u16; 2]> { vec![[0, 45], [45, 45]] }
fn default_holding_ranges() -> Vec<[u16; 2]> { vec![[0, 45]] }

impl Default for PollConfig {
    fn default() -> Self {
        Self {
            input_fc: 4,
            input_ranges: default_input_ranges(),
            holding_fc: 3,
            holding_ranges: default_holding_ranges(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(untagged)]
pub enum RegRef {
    Single(u16),
    Pair([u16; 2]),
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct FieldMap {
    pub reg: RegRef,
    #[serde(rename = "type", default = "default_u16")]
    pub kind: String,
    #[serde(default = "default_scale")]
    pub scale: f64,
    #[serde(default = "default_source")]
    pub source: String, // "input" atau "holding"
}

fn default_u16() -> String { "u16".into() }
fn default_scale() -> f64 { 1.0 }
fn default_source() -> String { "input".into() }

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ProfileSetting {
    pub reg: i32,
    pub key: String,
    pub label: String,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default = "default_true")]
    pub writable: bool,
    #[serde(default)]
    pub options: Option<HashMap<String, String>>,
    #[serde(default)]
    pub min: Option<f64>,
    #[serde(default)]
    pub max: Option<f64>,
    #[serde(default)]
    pub scale: Option<f64>,
    #[serde(default)]
    pub unit: Option<String>,
    #[serde(default)]
    pub danger: Option<bool>,
}

fn default_true() -> bool { true }

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct InverterMapping {
    #[serde(default)]
    pub poll: PollConfig,
    #[serde(default)]
    pub live_fields: HashMap<String, FieldMap>,
    #[serde(default)]
    pub settings: Vec<ProfileSetting>,
}

impl InverterMapping {
    pub fn decode_raw(
        &self,
        raw_input: &HashMap<String, i64>,
        raw_holding: &HashMap<String, i64>,
    ) -> Value {
        let mut out = Map::new();
        for (key, fm) in &self.live_fields {
            let src = if fm.source == "holding" {
                raw_holding
            } else {
                raw_input
            };
            let val_opt = match (&fm.reg, fm.kind.as_str()) {
                (RegRef::Single(r), "s16") => src.get(&r.to_string()).map(|&v| {
                    let v16 = v as u16 as i16;
                    (v16 as f64) * fm.scale
                }),
                (RegRef::Single(r), _) => src
                    .get(&r.to_string())
                    .map(|&v| ((v as u16) as f64) * fm.scale),
                (RegRef::Pair([hi_r, lo_r]), "s32") => {
                    match (src.get(&hi_r.to_string()), src.get(&lo_r.to_string())) {
                        (Some(&h), Some(&l)) => {
                            let combined = (((h as u16 as u32) << 16) | (l as u16 as u32)) as i32;
                            Some((combined as f64) * fm.scale)
                        }
                        _ => None,
                    }
                }
                (RegRef::Pair([hi_r, lo_r]), _) => {
                    match (src.get(&hi_r.to_string()), src.get(&lo_r.to_string())) {
                        (Some(&h), Some(&l)) => {
                            let combined = ((h as u16 as u32) << 16) | (l as u16 as u32);
                            Some((combined as f64) * fm.scale)
                        }
                        _ => None,
                    }
                }
            };

            if let Some(num) = val_opt {
                if (fm.scale - 1.0).abs() < f64::EPSILON {
                    out.insert(key.clone(), serde_json::json!(num.round() as i64));
                } else {
                    let rounded = (num * 100.0).round() / 100.0;
                    out.insert(key.clone(), serde_json::json!(rounded));
                }
            }
        }
        Value::Object(out)
    }

    pub fn fmt_setting_val(s: &ProfileSetting, raw: Option<i32>) -> Option<Value> {
        let raw = raw?;
        if s.kind == "enum" {
            let txt = s
                .options
                .as_ref()
                .and_then(|o| o.get(&raw.to_string()))
                .cloned()
                .unwrap_or_else(|| format!("? ({raw})"));
            Some(Value::String(txt))
        } else {
            let scale = s.scale.unwrap_or(1.0);
            if (scale - 1.0).abs() < f64::EPSILON {
                Some(serde_json::json!(raw))
            } else {
                let v = ((raw as f64) * scale * 10.0).round() / 10.0;
                Some(serde_json::json!(v))
            }
        }
    }
}

pub async fn seed_default_profiles(db: &PgPool) {
    let growatt_json = serde_json::json!({
        "poll": {
            "input_fc": 4,
            "input_ranges": [[0, 45], [45, 45]],
            "holding_fc": 3,
            "holding_ranges": [[0, 45]]
        },
        "live_fields": {
            "status": { "reg": 0, "type": "u16", "scale": 1 },
            "pv1_v": { "reg": 1, "type": "u16", "scale": 0.1 },
            "pv2_v": { "reg": 2, "type": "u16", "scale": 0.1 },
            "pv1_w": { "reg": [3, 4], "type": "u32", "scale": 0.1 },
            "pv2_w": { "reg": [5, 6], "type": "u32", "scale": 0.1 },
            "out_w": { "reg": [9, 10], "type": "u32", "scale": 0.1 },
            "bat_v": { "reg": 17, "type": "u16", "scale": 0.01 },
            "soc": { "reg": 18, "type": "u16", "scale": 1 },
            "grid_v": { "reg": 20, "type": "u16", "scale": 0.1 },
            "grid_hz": { "reg": 21, "type": "u16", "scale": 0.01 },
            "out_v": { "reg": 22, "type": "u16", "scale": 0.1 },
            "inv_temp": { "reg": 25, "type": "u16", "scale": 0.1 },
            "load_pct": { "reg": 27, "type": "u16", "scale": 0.1 },
            "out_a": { "reg": 34, "type": "s16", "scale": 0.1 },
            "acin_w": { "reg": [36, 37], "type": "s32", "scale": 0.1 },
            "fault": { "reg": 40, "type": "u16", "scale": 1 },
            "epv1_today": { "reg": [48, 49], "type": "u32", "scale": 0.1 },
            "epv2_today": { "reg": [52, 53], "type": "u32", "scale": 0.1 },
            "bat_w": { "reg": [77, 78], "type": "s32", "scale": 0.1 }
        },
        "settings": [
            {"reg": 1, "key": "output_cfg", "label": "Prioritas Output", "type": "enum", "writable": true, "options": {"0": "Baterai", "1": "Panel", "2": "PLN"}},
            {"reg": 2, "key": "charge_cfg", "label": "Sumber Charge", "type": "enum", "writable": true, "options": {"0": "Panel", "1": "Panel + PLN", "2": "Panel Saja"}},
            {"reg": 3, "key": "uti_out_start", "label": "Jam Mulai PLN", "type": "number", "writable": true, "min": 0, "max": 23, "scale": 1, "unit": "Jam"},
            {"reg": 4, "key": "uti_out_end", "label": "Jam Selesai PLN", "type": "number", "writable": true, "min": 0, "max": 23, "scale": 1, "unit": "Jam"},
            {"reg": 5, "key": "uti_chg_start", "label": "Jam Mulai Charge PLN", "type": "number", "writable": true, "min": 0, "max": 23, "scale": 1, "unit": "Jam"},
            {"reg": 6, "key": "uti_chg_end", "label": "Jam Selesai Charge PLN", "type": "number", "writable": true, "min": 0, "max": 23, "scale": 1, "unit": "Jam"},
            {"reg": 22, "key": "buzzer", "label": "Buzzer", "type": "enum", "writable": true, "options": {"0": "Mati", "1": "Nyala"}},
            {"reg": 34, "key": "max_chg_a", "label": "Ampere Charge Maks", "type": "number", "writable": true, "min": 10, "max": 130, "scale": 1, "unit": "A", "danger": true},
            {"reg": 35, "key": "bulk_v", "label": "Voltase Bulk", "type": "number", "writable": true, "min": 50.0, "max": 58.0, "scale": 0.1, "unit": "V", "danger": true},
            {"reg": 36, "key": "float_v", "label": "Voltase Float", "type": "number", "writable": true, "min": 50.0, "max": 56.0, "scale": 0.1, "unit": "V", "danger": true},
            {"reg": 37, "key": "low_v", "label": "Voltase Low Baterai", "type": "number", "writable": true, "min": 44.4, "max": 51.4, "scale": 0.1, "unit": "V", "danger": true}
        ]
    });

    let deye_json = serde_json::json!({
        "poll": {
            "input_fc": 3,
            "input_ranges": [[500, 45], [580, 45], [620, 60]],
            "holding_fc": 3,
            "holding_ranges": [[80, 40], [100, 40]]
        },
        "live_fields": {
            "status": { "reg": 500, "type": "u16", "scale": 1 },
            "epv1_today": { "reg": 529, "type": "u16", "scale": 0.1 },
            "inv_temp": { "reg": 540, "type": "s16", "scale": 0.1 },
            "bat_v": { "reg": 587, "type": "u16", "scale": 0.01 },
            "soc": { "reg": 588, "type": "u16", "scale": 1 },
            "bat_w": { "reg": 590, "type": "s16", "scale": 1 },
            "grid_v": { "reg": 598, "type": "u16", "scale": 0.1 },
            "grid_hz": { "reg": 609, "type": "u16", "scale": 0.01 },
            "acin_w": { "reg": 625, "type": "s16", "scale": 1 },
            "out_v": { "reg": 644, "type": "u16", "scale": 0.1 },
            "out_w": { "reg": 653, "type": "s16", "scale": 1 },
            "pv1_w": { "reg": 672, "type": "u16", "scale": 1 },
            "pv2_w": { "reg": 673, "type": "u16", "scale": 1 },
            "pv1_v": { "reg": 676, "type": "u16", "scale": 0.1 },
            "pv2_v": { "reg": 678, "type": "u16", "scale": 0.1 }
        },
        "settings": [
            {"reg": 80, "key": "work_mode", "label": "Mode Kerja Deye", "type": "enum", "writable": true, "options": {"0": "Selling First", "1": "Zero Export Load", "2": "Zero Export CT"}},
            {"reg": 108, "key": "max_chg_a", "label": "Ampere Charge Maks", "type": "number", "writable": true, "min": 0, "max": 120, "scale": 1, "unit": "A"},
            {"reg": 109, "key": "max_dis_a", "label": "Ampere Discharge Maks", "type": "number", "writable": true, "min": 0, "max": 120, "scale": 1, "unit": "A"}
        ]
    });

    let _ = sqlx::query(
        r#"
        INSERT INTO inverter_profiles (id, slug, name, brand, mapping_json)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (slug) DO NOTHING
        "#,
    )
    .bind(Uuid::new_v4())
    .bind("growatt_spf")
    .bind("Growatt SPF (Off-Grid)")
    .bind("Growatt")
    .bind(growatt_json)
    .execute(db)
    .await;

    let _ = sqlx::query(
        r#"
        INSERT INTO inverter_profiles (id, slug, name, brand, mapping_json)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (slug) DO NOTHING
        "#,
    )
    .bind(Uuid::new_v4())
    .bind("deye_hybrid")
    .bind("Deye / Sunsynk Hybrid")
    .bind("Deye")
    .bind(deye_json)
    .execute(db)
    .await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decode_u16_s16_u32_s32() {
        let m = InverterMapping {
            poll: PollConfig::default(),
            live_fields: HashMap::from([
                ("bat_v".into(), FieldMap { reg: RegRef::Single(17), kind: "u16".into(), scale: 0.01, source: "input".into() }),
                ("out_a".into(), FieldMap { reg: RegRef::Single(34), kind: "s16".into(), scale: 0.1, source: "input".into() }),
                ("pv1_w".into(), FieldMap { reg: RegRef::Pair([3, 4]), kind: "u32".into(), scale: 0.1, source: "input".into() }),
                ("bat_w".into(), FieldMap { reg: RegRef::Pair([77, 78]), kind: "s32".into(), scale: 0.1, source: "input".into() }),
            ]),
            settings: vec![],
        };
        let raw = HashMap::from([
            ("17".into(), 5320),
            ("34".into(), 65436), // -100 as i16 -> -10.0
            ("3".into(), 0),
            ("4".into(), 18500),  // 1850.0 W
            ("77".into(), 65535), // -1000 as i32 -> -100.0 W
            ("78".into(), 64536),
        ]);
        let decoded = m.decode_raw(&raw, &HashMap::new());
        assert_eq!(decoded["bat_v"], 53.2);
        assert_eq!(decoded["out_a"], -10.0);
        assert_eq!(decoded["pv1_w"], 1850.0);
        assert_eq!(decoded["bat_w"], -100.0);
    }
}
