// Dekoder register — port 1:1 dari src/lib/contract.ts v1 (DR-01, F-4).
// Format decoderJson: { input: [{i,k,t,s,o}], holding: [{i,k}] }
// t: u16|s16|u32|s32 (u32/s32 = dua register, HIGH WORD DULU — sama dengan firmware),
//    u32r|s32r = urutan word TERBALIK (LOW WORD DULU, mis. Deye/Sunsynk),
// s = multiplier skala, o = offset setelah skala (mis. suhu Deye: v*0.1 - 100).
// Pembulatan 2 desimal gaya JS agar angka identik.
use serde::Deserialize;
use std::collections::HashMap;

#[derive(Debug, Deserialize, Clone)]
pub struct DecoderMapEntry {
    pub i: i64,
    pub k: String,
    #[serde(default)]
    pub t: Option<String>,
    #[serde(default)]
    pub s: Option<f64>,
    #[serde(default)]
    pub o: Option<f64>,
}

#[derive(Debug, Deserialize, Clone)]
pub struct DecoderSpec {
    #[serde(default)]
    pub input: Vec<DecoderMapEntry>,
    #[serde(default)]
    pub holding: Option<Vec<DecoderMapEntry>>,
}

#[derive(Debug, Deserialize, Clone)]
pub struct WritableChoice {
    pub label: String,
    pub value: i64,
}

#[derive(Debug, Deserialize, Clone)]
pub struct WritableFlag {
    pub key: String,
    pub label: String,
    pub bit: u32,
}

#[derive(Debug, Deserialize, Clone)]
#[allow(non_snake_case)]
pub struct WritableSpec {
    pub id: String,
    pub label: String,
    pub reg: i64,
    #[serde(default)]
    pub r#type: Option<String>, // "bool" | "time" | "number" | "flags" dsb.
    #[serde(default)]
    pub options: Option<Vec<String>>,
    /// Pilihan dengan nilai register eksplisit (bukan indeks seperti `options`).
    #[serde(default)]
    pub choices: Option<Vec<WritableChoice>>,
    /// Bitmask: bit yang bisa dinyalakan/dimatikan tanpa menghapus bit lain.
    #[serde(default)]
    pub flags: Option<Vec<WritableFlag>>,
    #[serde(default)]
    pub hint: Option<String>,
    #[serde(default)]
    pub min: Option<f64>,
    #[serde(default)]
    pub max: Option<f64>,
    #[serde(default)]
    pub step: Option<f64>,
    #[serde(default)]
    pub scale: Option<f64>,
    #[serde(default)]
    pub danger: Option<bool>,
    #[serde(default)]
    pub dangerNote: Option<String>,
}

pub fn u16(v: i64) -> i64 {
    v & 0xFFFF
}
pub fn s16(v: i64) -> i64 {
    if v & 0x8000 != 0 {
        v - 0x10000
    } else {
        v
    }
}
pub fn u32(a: i64, b: i64) -> i64 {
    (a & 0xFFFF) * 0x10000 + (b & 0xFFFF)
}
pub fn s32(a: i64, b: i64) -> i64 {
    let v = u32(a, b);
    if v & 0x80000000 != 0 {
        v - 0x100000000
    } else {
        v
    }
}

pub struct Decoded {
    pub fields: HashMap<String, f64>,
    pub holding: HashMap<String, i64>,
}

pub fn decode_registers(
    dec: &DecoderSpec,
    input_raw: &[i64],
    holding_raw: Option<&[i64]>,
) -> Decoded {
    let mut fields: HashMap<String, f64> = HashMap::new();
    for m in &dec.input {
        let ty = m.t.as_deref();
        let v: i64 = if matches!(ty, Some("u32") | Some("s32") | Some("u32r") | Some("s32r")) {
            if input_raw.len() <= (m.i + 1) as usize {
                continue;
            }
            let a = input_raw[m.i as usize];
            let b = input_raw[(m.i + 1) as usize];
            // u32r/s32r = low word di alamat lebih rendah (Deye/Sunsynk).
            let (hi, lo) = if matches!(ty, Some("u32r") | Some("s32r")) {
                (b, a)
            } else {
                (a, b)
            };
            if matches!(ty, Some("u32") | Some("u32r")) {
                u32(hi, lo)
            } else {
                s32(hi, lo)
            }
        } else {
            if input_raw.len() <= m.i as usize {
                continue;
            }
            let g = input_raw[m.i as usize];
            if ty == Some("s16") {
                s16(g)
            } else {
                u16(g)
            }
        };
        let s = m.s.unwrap_or(1.0);
        let o = m.o.unwrap_or(0.0);
        fields.insert(
            m.k.clone(),
            crate::util::js_round((v as f64 * s + o) * 100.0) / 100.0,
        );
    }

    let mut holding: HashMap<String, i64> = HashMap::new();
    if let (Some(hr), Some(hm)) = (holding_raw, &dec.holding) {
        for m in hm {
            if hr.len() > m.i as usize {
                holding.insert(m.k.clone(), u16(hr[m.i as usize]));
            }
        }
    }
    Decoded { fields, holding }
}

#[derive(Debug, Default, Clone)]
pub struct DerivedReading {
    pub pv_w: f64,
    pub load_w: f64,
    pub batt_w: f64,
    pub soc: f64,
    pub grid_w: f64,
    pub temp_c: f64,
    pub fault: i64,
    pub warning: i64,
    pub bat_v: f64,
    pub grid_v: f64,
}

/// Turunkan reading standar dari field decode (kunci gaya Growatt).
pub fn derive_reading(f: &HashMap<String, f64>) -> DerivedReading {
    let g = |k: &str, d: f64| -> f64 { f.get(k).copied().unwrap_or(d) };
    let pv_w = (g("pv1_w", 0.0) + g("pv2_w", 0.0)).max(0.0);
    let load_w = g("out_w", 0.0).max(0.0);
    let batt_w = g("bat_w", 0.0);
    let soc = g("soc", 0.0).clamp(0.0, 100.0);
    let grid_w = g("acin_w", 0.0).max(0.0);
    let mut temp_c = g("inv_temp", 28.0);
    // Sanity: sensor tidak terpasang (raw 0 pada Deye = -100 °C) atau nilai rusak.
    if !temp_c.is_finite() || temp_c < -40.0 || temp_c > 150.0 {
        temp_c = 28.0;
    }
    let fault = crate::util::js_round(g("fault", 0.0)).max(0.0) as i64;
    let warning = crate::util::js_round(g("warning", 0.0)).max(0.0) as i64;
    DerivedReading {
        pv_w,
        load_w,
        batt_w,
        soc,
        grid_w,
        temp_c,
        fault,
        warning,
        bat_v: g("bat_v", 0.0),
        grid_v: g("grid_v", 0.0),
    }
}

/// Parse aman decoderJson dari DB.
pub fn parse_decoder(json: &str) -> DecoderSpec {
    serde_json::from_str::<DecoderSpec>(json)
        .unwrap_or(DecoderSpec { input: vec![], holding: None })
}

/// Parse aman writableJson dari DB.
pub fn parse_writable(json: &str) -> Vec<WritableSpec> {
    serde_json::from_str::<Vec<WritableSpec>>(json).unwrap_or_default()
}
