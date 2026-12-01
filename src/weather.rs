use dashmap::DashMap;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};

#[derive(Clone, Serialize, Debug)]
pub struct WeatherData {
    pub temperature_c: f64,
    pub humidity_pct: f64,
    pub cloud_cover_pct: f64,
    pub solar_radiation_wm2: f64,
    pub weather_code: i32,
    pub condition: String,
    pub solar_factor: f64,
    pub remaining_sun_hours: f64,
}

#[derive(Deserialize)]
struct OpenMeteoResp {
    current: Option<CurrentWeather>,
    hourly: Option<HourlyWeather>,
}

#[derive(Deserialize)]
struct CurrentWeather {
    temperature_2m: Option<f64>,
    relative_humidity_2m: Option<f64>,
    cloud_cover: Option<f64>,
    shortwave_radiation: Option<f64>,
    weather_code: Option<i32>,
}

#[derive(Deserialize)]
struct HourlyWeather {
    time: Vec<String>,
    shortwave_radiation: Option<Vec<f64>>,
    cloud_cover: Option<Vec<f64>>,
}

pub struct WeatherService {
    http: Client,
    cache: DashMap<String, (Instant, WeatherData)>,
}

impl Default for WeatherService {
    fn default() -> Self {
        Self {
            http: Client::builder()
                .timeout(Duration::from_secs(6))
                .build()
                .unwrap_or_else(|_| Client::new()),
            cache: DashMap::new(),
        }
    }
}

impl WeatherService {
    pub async fn get_weather(&self, lat: f64, lon: f64, tz_offset_min: i32) -> WeatherData {
        let key = format!("{lat:.2},{lon:.2},{tz_offset_min}");
        if let Some(cached) = self.cache.get(&key) {
            if cached.0.elapsed() < Duration::from_secs(900) {
                return cached.1.clone();
            }
        }

        let url = format!(
            "https://api.open-meteo.com/v1/forecast?latitude={lat}&longitude={lon}\
            &current=temperature_2m,relative_humidity_2m,weather_code,cloud_cover,shortwave_radiation\
            &hourly=cloud_cover,shortwave_radiation&timezone=auto&forecast_days=1"
        );

        let fallback = WeatherData {
            temperature_c: 29.0,
            humidity_pct: 70.0,
            cloud_cover_pct: 30.0,
            solar_radiation_wm2: 450.0,
            weather_code: 1,
            condition: "Data cuaca offline (estimasi default)".into(),
            solar_factor: 0.75,
            remaining_sun_hours: 3.0,
        };

        let Ok(resp) = self.http.get(&url).send().await else {
            return fallback;
        };
        let Ok(parsed) = resp.json::<OpenMeteoResp>().await else {
            return fallback;
        };

        let cur = parsed.current.unwrap_or(CurrentWeather {
            temperature_2m: Some(29.0),
            relative_humidity_2m: Some(70.0),
            cloud_cover: Some(30.0),
            shortwave_radiation: Some(400.0),
            weather_code: Some(1),
        });

        let code = cur.weather_code.unwrap_or(0);
        let cloud = cur.cloud_cover.unwrap_or(0.0);
        let rad = cur.shortwave_radiation.unwrap_or(0.0);

        // Hitung sisa jam efektif & rata-rata faktor radiasi matahari hari ini dari data hourly
        let mut remaining_rad_sum = 0.0;
        let mut remaining_hours = 0.0;
        if let Some(hourly) = parsed.hourly {
            if let Some(rads) = hourly.shortwave_radiation {
                let offset = chrono::FixedOffset::east_opt(tz_offset_min * 60)
                    .unwrap_or_else(|| chrono::FixedOffset::east_opt(7 * 3600).unwrap());
                let now_hour = chrono::Utc::now()
                    .with_timezone(&offset)
                    .format("%H")
                    .to_string()
                    .parse::<usize>()
                    .unwrap_or(12);
                for (idx, _t) in hourly.time.iter().enumerate() {
                    if idx > now_hour && idx < rads.len() {
                        let r = rads[idx];
                        if r > 50.0 {
                            remaining_rad_sum += r;
                            remaining_hours += 1.0;
                        }
                    }
                }
            }
        }

        let solar_factor = if remaining_hours > 0.0 {
            (remaining_rad_sum / (remaining_hours * 800.0)).clamp(0.15, 1.0)
        } else {
            (1.0 - (cloud / 130.0)).clamp(0.15, 1.0)
        };

        let data = WeatherData {
            temperature_c: cur.temperature_2m.unwrap_or(29.0),
            humidity_pct: cur.relative_humidity_2m.unwrap_or(70.0),
            cloud_cover_pct: cloud,
            solar_radiation_wm2: rad,
            weather_code: code,
            condition: wmo_to_text(code),
            solar_factor: (solar_factor * 100.0).round() / 100.0,
            remaining_sun_hours: remaining_hours,
        };

        self.cache.insert(key, (Instant::now(), data.clone()));
        data
    }
}

fn wmo_to_text(code: i32) -> String {
    match code {
        0 => "Cerah",
        1 => "Cerah Berawan",
        2 => "Berawan Sebagian",
        3 => "Mendung",
        45 | 48 => "Berkabut",
        51 | 53 | 55 => "Gerimis",
        61 | 63 | 65 => "Hujan",
        80..=82 => "Hujan Deras",
        95..=99 => "Badai Petir",
        _ => "Berawan",
    }
    .to_string()
}
