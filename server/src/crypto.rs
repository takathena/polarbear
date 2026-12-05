// Kriptografi — kompatibel dengan format v1:
// - Token device: `pb_` + 32 base62; autentikasi SHA-256; salinan AES-256-GCM (iv:tag:data hex)
// - Password: scrypt (format lama) tetap bisa diverifikasi; hash BARU memakai Argon2id (PHC)
use aes_gcm::aead::Aead;
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use rand::{Rng, RngCore};
use sha2::{Digest, Sha256};

const B62: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

pub fn sha256_hex(v: &str) -> String {
    let mut h = Sha256::new();
    h.update(v.as_bytes());
    hex::encode(h.finalize())
}

/// `pb_` + 32 karakter base62 (format identik v1, DR-32).
pub fn gen_device_token() -> String {
    let mut rng = rand::thread_rng();
    let mut s = String::from("pb_");
    for _ in 0..32 {
        s.push(B62[rng.gen_range(0..62) as usize] as char);
    }
    s
}

fn enc_key(app_secret: &str) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(app_secret.as_bytes());
    h.finalize().into()
}

/// AES-256-GCM → "iv_hex:tag_hex:data_hex" (persis format Node v1, token.ts).
pub fn encrypt_token(app_secret: &str, token: &str) -> String {
    let key = enc_key(app_secret);
    let cipher = Aes256Gcm::new((&key).into());
    let mut iv = [0u8; 12];
    rand::rngs::OsRng.fill_bytes(&mut iv);
    let ct_tag = cipher
        .encrypt(Nonce::from_slice(&iv), token.as_bytes())
        .expect("aes-gcm encrypt tidak boleh gagal");
    let (data, tag) = ct_tag.split_at(ct_tag.len() - 16);
    format!(
        "{}:{}:{}",
        hex::encode(iv),
        hex::encode(tag),
        hex::encode(data)
    )
}

/// Dekripsi salinan token; None jika APP_SECRET berubah atau data rusak.
pub fn decrypt_token(app_secret: &str, enc: &str) -> Option<String> {
    let parts: Vec<&str> = enc.split(':').collect();
    if parts.len() != 3 {
        return None;
    }
    let iv = hex::decode(parts[0]).ok()?;
    let tag = hex::decode(parts[1]).ok()?;
    let data = hex::decode(parts[2]).ok()?;
    if iv.len() != 12 {
        return None;
    }
    let key = enc_key(app_secret);
    let cipher = Aes256Gcm::new((&key).into());
    let mut ct_tag = data;
    ct_tag.extend_from_slice(&tag);
    cipher
        .decrypt(Nonce::from_slice(&iv), ct_tag.as_ref())
        .ok()
        .and_then(|v| String::from_utf8(v).ok())
}

// ---------------- password ----------------

/// Hash BARU: Argon2id (PHC string, prefix "$argon2id$...").
pub fn hash_password(pw: &str) -> String {
    use argon2::password_hash::{rand_core::OsRng, PasswordHasher, SaltString};
    use argon2::Argon2;
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(pw.as_bytes(), &salt)
        .expect("argon2 hash gagal")
        .to_string()
}

/// Verifikasi: dukung Argon2id (baru) + format scrypt$N$r$p$salt$hash (legacy v1).
pub fn verify_password(pw: &str, stored: &str) -> bool {
    if stored.starts_with("$argon2") {
        use argon2::password_hash::PasswordVerifier;
        use argon2::Argon2;
        use argon2::password_hash::PasswordHash;
        match PasswordHash::new(stored) {
            Ok(ph) => Argon2::default().verify_password(pw.as_bytes(), &ph).is_ok(),
            Err(_) => false,
        }
    } else if stored.starts_with("scrypt$") {
        verify_scrypt_legacy(pw, stored)
    } else {
        false
    }
}

/// Format legacy: scrypt$16384$8$1$salt_hex$hash_hex (node:crypto, keylen 64).
fn verify_scrypt_legacy(pw: &str, stored: &str) -> bool {
    let parts: Vec<&str> = stored.split('$').collect();
    if parts.len() != 6 {
        return false;
    }
    let n: u64 = match parts[1].parse() {
        Ok(v) => v,
        Err(_) => return false,
    };
    let r: u32 = match parts[2].parse() {
        Ok(v) => v,
        Err(_) => return false,
    };
    let p: u32 = match parts[3].parse() {
        Ok(v) => v,
        Err(_) => return false,
    };
    let salt = match hex::decode(parts[4]) {
        Ok(v) => v,
        Err(_) => return false,
    };
    let want = match hex::decode(parts[5]) {
        Ok(v) => v,
        Err(_) => return false,
    };
    let log_n = (63 - n.leading_zeros()) as u8; // N harus pangkat dua
    let params = match scrypt::Params::new(log_n, r, p, 256 * 1024 * 1024) {
        Ok(prm) => prm,
        Err(_) => return false,
    };
    let mut out = vec![0u8; want.len().max(1)];
    if scrypt::scrypt(pw.as_bytes(), &salt, &params, &mut out).is_err() {
        return false;
    }
    // timing-safe-ish compare
    if out.len() != want.len() {
        return false;
    }
    let mut diff = 0u8;
    for (a, b) in out.iter().zip(want.iter()) {
        diff |= a ^ b;
    }
    diff == 0
}
