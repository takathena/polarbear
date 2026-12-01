use dashmap::DashMap;
use serde::Serialize;
use std::collections::VecDeque;
use std::time::{Duration, Instant};
use uuid::Uuid;

#[derive(Clone, Default, Serialize)]
pub struct GatewayTrafficStats {
    pub accepted: u64,
    pub rate_limited: u64,
    pub dropped_by_mode: u64,
}

#[derive(Default)]
pub struct RateLimiter {
    gateway_windows: DashMap<Uuid, VecDeque<Instant>>,
    ip_windows: DashMap<String, VecDeque<Instant>>,
    stats: DashMap<Uuid, GatewayTrafficStats>,
}

impl RateLimiter {
    /// Mengecek sliding window 60 detik untuk satu gateway.
    /// Jika `max_per_min <= 0`, semua request di-drop.
    pub fn check_gateway(&self, gateway_id: Uuid, max_per_min: i32) -> bool {
        if max_per_min <= 0 {
            self.record_rate_limited(gateway_id);
            return false;
        }
        let now = Instant::now();
        let window = Duration::from_secs(60);
        let mut entry = self.gateway_windows.entry(gateway_id).or_default();
        while let Some(&front) = entry.front() {
            if now.duration_since(front) >= window {
                entry.pop_front();
            } else {
                break;
            }
        }
        if entry.len() >= max_per_min as usize {
            drop(entry);
            self.record_rate_limited(gateway_id);
            return false;
        }
        entry.push_back(now);
        drop(entry);
        self.record_accepted(gateway_id);
        true
    }

    /// Sliding window 60 detik berbasis IP (untuk proteksi bruteforce login / token tidak dikenal).
    pub fn check_ip(&self, key: &str, max_per_min: usize) -> bool {
        let now = Instant::now();
        let window = Duration::from_secs(60);
        let mut entry = self.ip_windows.entry(key.to_string()).or_default();
        while let Some(&front) = entry.front() {
            if now.duration_since(front) >= window {
                entry.pop_front();
            } else {
                break;
            }
        }
        if entry.len() >= max_per_min {
            return false;
        }
        entry.push_back(now);
        true
    }

    pub fn record_accepted(&self, gateway_id: Uuid) {
        self.stats.entry(gateway_id).or_default().accepted += 1;
    }

    pub fn record_rate_limited(&self, gateway_id: Uuid) {
        self.stats.entry(gateway_id).or_default().rate_limited += 1;
    }

    pub fn record_dropped(&self, gateway_id: Uuid) {
        self.stats.entry(gateway_id).or_default().dropped_by_mode += 1;
    }

    pub fn get_stats(&self, gateway_id: Uuid) -> GatewayTrafficStats {
        self.stats
            .get(&gateway_id)
            .map(|s| s.clone())
            .unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gateway_and_ip_rate_limit() {
        let rl = RateLimiter::default();
        let gw = Uuid::new_v4();
        assert!(rl.check_gateway(gw, 2));
        assert!(rl.check_gateway(gw, 2));
        assert!(!rl.check_gateway(gw, 2));
        assert_eq!(rl.get_stats(gw).accepted, 2);
        assert_eq!(rl.get_stats(gw).rate_limited, 1);

        assert!(rl.check_ip("login:1.2.3.4", 1));
        assert!(!rl.check_ip("login:1.2.3.4", 1));
    }
}
