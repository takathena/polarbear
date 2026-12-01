use argon2::{
    password_hash::{rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
    Argon2,
};
use axum::http::HeaderMap;
use chrono::{DateTime, Duration, Utc};
use dashmap::DashMap;
use rand::RngCore;
use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Row};
use std::net::SocketAddr;
use uuid::Uuid;

pub const SESSION_COOKIE: &str = "hyperbola_session";

#[derive(Clone, Debug)]
pub enum SessionRole {
    SuperAdmin,
    User { user_id: Uuid, username: String },
}

#[derive(Clone, Debug)]
pub struct SessionInfo {
    pub role: SessionRole,
    pub expires_at: DateTime<Utc>,
}

#[derive(Serialize)]
pub struct SessionListItem {
    pub ip_addr: String,
    pub user_agent: String,
    pub created_at: DateTime<Utc>,
    pub expires_at: DateTime<Utc>,
}

#[derive(Default)]
pub struct SessionStore {
    cache: DashMap<String, SessionInfo>,
}

impl SessionStore {
    pub async fn create_db(
        &self,
        db: &PgPool,
        role: SessionRole,
        ip_addr: &str,
        user_agent: &str,
    ) -> String {
        let mut bytes = [0u8; 24];
        OsRng.fill_bytes(&mut bytes);
        let raw_token = hex::encode(bytes);
        let token_hash = hash_token(&raw_token);
        let expires_at = Utc::now() + Duration::days(7);

        let (role_str, user_id, username) = match &role {
            SessionRole::SuperAdmin => ("super_admin", None, "admin".to_string()),
            SessionRole::User { user_id, username } => ("user", Some(*user_id), username.clone()),
        };

        let _ = sqlx::query(
            r#"
            INSERT INTO sessions (token_hash, role, user_id, username, ip_addr, user_agent, expires_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            "#,
        )
        .bind(&token_hash)
        .bind(role_str)
        .bind(user_id)
        .bind(&username)
        .bind(ip_addr)
        .bind(user_agent)
        .bind(expires_at)
        .execute(db)
        .await;

        self.cache.insert(token_hash, SessionInfo { role, expires_at });
        raw_token
    }

    pub async fn get_db(&self, db: &PgPool, raw_token: &str) -> Option<SessionInfo> {
        let token_hash = hash_token(raw_token);
        if let Some(cached) = self.cache.get(&token_hash) {
            if cached.expires_at > Utc::now() {
                return Some(cached.clone());
            }
            drop(cached);
            self.cache.remove(&token_hash);
        }

        let row = sqlx::query(
            "SELECT role, user_id, username, expires_at FROM sessions WHERE token_hash = $1 AND expires_at > NOW()",
        )
        .bind(&token_hash)
        .fetch_optional(db)
        .await
        .ok()
        .flatten()?;

        let role_str: String = row.get("role");
        let expires_at: DateTime<Utc> = row.get("expires_at");
        let role = if role_str == "super_admin" {
            SessionRole::SuperAdmin
        } else {
            let user_id: Uuid = row.get("user_id");
            let username: String = row.get("username");
            SessionRole::User { user_id, username }
        };
        let info = SessionInfo { role, expires_at };
        self.cache.insert(token_hash, info.clone());
        Some(info)
    }

    pub async fn remove_db(&self, db: &PgPool, raw_token: &str) {
        let token_hash = hash_token(raw_token);
        self.cache.remove(&token_hash);
        let _ = sqlx::query("DELETE FROM sessions WHERE token_hash = $1")
            .bind(&token_hash)
            .execute(db)
            .await;
    }

    pub async fn logout_all_user(&self, db: &PgPool, user_id: Uuid) {
        self.cache.retain(|_, v| match v.role {
            SessionRole::User { user_id: uid, .. } => uid != user_id,
            _ => true,
        });
        let _ = sqlx::query("DELETE FROM sessions WHERE user_id = $1")
            .bind(user_id)
            .execute(db)
            .await;
    }

    pub async fn list_user_sessions(&self, db: &PgPool, user_id: Uuid) -> Vec<SessionListItem> {
        let rows = sqlx::query(
            "SELECT ip_addr, user_agent, created_at, expires_at FROM sessions WHERE user_id = $1 AND expires_at > NOW() ORDER BY created_at DESC LIMIT 20",
        )
        .bind(user_id)
        .fetch_all(db)
        .await
        .unwrap_or_default();

        rows.into_iter()
            .map(|r| SessionListItem {
                ip_addr: r.get("ip_addr"),
                user_agent: r.get("user_agent"),
                created_at: r.get("created_at"),
                expires_at: r.get("expires_at"),
            })
            .collect()
    }

    pub async fn cleanup_expired(&self, db: &PgPool) {
        let now = Utc::now();
        self.cache.retain(|_, v| v.expires_at > now);
        let _ = sqlx::query("DELETE FROM sessions WHERE expires_at <= NOW()")
            .execute(db)
            .await;
    }
}

pub fn extract_cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    let cookie_hdr = headers.get(axum::http::header::COOKIE)?.to_str().ok()?;
    for part in cookie_hdr.split(';') {
        let trimmed = part.trim();
        if let Some((k, v)) = trimmed.split_once('=') {
            if k.trim() == name {
                return Some(v.trim().to_string());
            }
        }
    }
    None
}

pub fn extract_client_ip(headers: &HeaderMap, peer: SocketAddr, trust_proxy: bool) -> String {
    if trust_proxy {
        if let Some(xff) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
            if let Some(first) = xff.split(',').next() {
                let ip = first.trim();
                if !ip.is_empty() {
                    return ip.to_string();
                }
            }
        }
        if let Some(xri) = headers.get("x-real-ip").and_then(|v| v.to_str().ok()) {
            let ip = xri.trim();
            if !ip.is_empty() {
                return ip.to_string();
            }
        }
    }
    peer.ip().to_string()
}

pub fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn hash_password(password: &str) -> Result<String, String> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| e.to_string())
}

pub fn verify_password(password: &str, hash: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(hash) else {
        return false;
    };
    Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok()
}

pub fn generate_gateway_token() -> (String, String, String) {
    let mut bytes = [0u8; 24];
    OsRng.fill_bytes(&mut bytes);
    let raw = format!("hyp_live_{}", hex::encode(bytes));
    let hash = hash_token(&raw);
    let prefix = raw.chars().take(16).collect::<String>();
    (raw, hash, prefix)
}

pub fn hash_token(raw: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(raw.as_bytes());
    hex::encode(hasher.finalize())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn password_hash_and_verify() {
        let h = hash_password("rahasia123").unwrap();
        assert!(verify_password("rahasia123", &h));
        assert!(!verify_password("salah", &h));
    }

    #[test]
    fn gateway_token_format_and_hash() {
        let (raw, hash, prefix) = generate_gateway_token();
        assert!(raw.starts_with("hyp_live_"));
        assert_eq!(hash, hash_token(&raw));
        assert_eq!(prefix, &raw[..16]);
    }

    #[test]
    fn constant_time_compare() {
        assert!(constant_time_eq("admin", "admin"));
        assert!(!constant_time_eq("admin", "admi"));
        assert!(!constant_time_eq("admin", "admix"));
    }
}
