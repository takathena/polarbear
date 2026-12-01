use serde::Serialize;
use std::collections::HashMap;

#[derive(Clone, Serialize)]
pub struct SettingDef {
    pub reg: i32,
    pub key: &'static str,
    pub label: &'static str,
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub writable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub options: Option<HashMap<i32, &'static str>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scale: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unit: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub danger: Option<bool>,
}

pub fn all_settings() -> Vec<SettingDef> {
    vec![
        SettingDef {
            reg: 1,
            key: "output_cfg",
            label: "Prioritas Output",
            kind: "enum",
            writable: true,
            options: Some(HashMap::from([(0, "Baterai"), (1, "Panel"), (2, "PLN")])),
            min: None, max: None, scale: None, unit: None, danger: None,
        },
        SettingDef {
            reg: 2,
            key: "charge_cfg",
            label: "Sumber Charge",
            kind: "enum",
            writable: true,
            options: Some(HashMap::from([(0, "Panel"), (1, "Panel + PLN"), (2, "Panel Saja")])),
            min: None, max: None, scale: None, unit: None, danger: None,
        },
        SettingDef {
            reg: 3,
            key: "uti_out_start",
            label: "Jam Mulai PLN",
            kind: "number",
            writable: true,
            options: None,
            min: Some(0.0), max: Some(23.0), scale: Some(1.0), unit: Some("Jam"), danger: None,
        },
        SettingDef {
            reg: 4,
            key: "uti_out_end",
            label: "Jam Selesai PLN",
            kind: "number",
            writable: true,
            options: None,
            min: Some(0.0), max: Some(23.0), scale: Some(1.0), unit: Some("Jam"), danger: None,
        },
        SettingDef {
            reg: 5,
            key: "uti_chg_start",
            label: "Jam Mulai Charge PLN",
            kind: "number",
            writable: true,
            options: None,
            min: Some(0.0), max: Some(23.0), scale: Some(1.0), unit: Some("Jam"), danger: None,
        },
        SettingDef {
            reg: 6,
            key: "uti_chg_end",
            label: "Jam Selesai Charge PLN",
            kind: "number",
            writable: true,
            options: None,
            min: Some(0.0), max: Some(23.0), scale: Some(1.0), unit: Some("Jam"), danger: None,
        },
        SettingDef {
            reg: 22,
            key: "buzzer",
            label: "Buzzer",
            kind: "enum",
            writable: true,
            options: Some(HashMap::from([(0, "Mati"), (1, "Nyala")])),
            min: None, max: None, scale: None, unit: None, danger: None,
        },
        SettingDef {
            reg: 34,
            key: "max_chg_a",
            label: "Ampere Charge Maks",
            kind: "number",
            writable: true,
            options: None,
            min: Some(10.0), max: Some(130.0), scale: Some(1.0), unit: Some("A"), danger: Some(true),
        },
        SettingDef {
            reg: 35,
            key: "bulk_v",
            label: "Voltase Bulk",
            kind: "number",
            writable: true,
            options: None,
            min: Some(50.0), max: Some(58.0), scale: Some(0.1), unit: Some("V"), danger: Some(true),
        },
        SettingDef {
            reg: 36,
            key: "float_v",
            label: "Voltase Float",
            kind: "number",
            writable: true,
            options: None,
            min: Some(50.0), max: Some(56.0), scale: Some(0.1), unit: Some("V"), danger: Some(true),
        },
        SettingDef {
            reg: 37,
            key: "low_v",
            label: "Voltase Low Baterai",
            kind: "number",
            writable: true,
            options: None,
            min: Some(44.4), max: Some(51.4), scale: Some(0.1), unit: Some("V"), danger: Some(true),
        },
    ]
}

pub fn find_setting(reg: i32) -> Option<SettingDef> {
    all_settings().into_iter().find(|s| s.reg == reg)
}

pub fn fmt_value(s: &SettingDef, raw: Option<i32>) -> Option<serde_json::Value> {
    let raw = raw?;
    if s.kind == "enum" {
        let txt = s
            .options
            .as_ref()
            .and_then(|o| o.get(&raw).copied())
            .map(|v| v.to_string())
            .unwrap_or_else(|| format!("? ({raw})"));
        Some(serde_json::Value::String(txt))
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
