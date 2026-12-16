// Kriptografi — kompatibel dengan format v1/Rust:
// - Token device: `pb_` + 32 base62; autentikasi SHA-256; salinan AES-256-GCM (iv:tag:data hex)
// - Password: scrypt (format lama) tetap bisa diverifikasi; hash BARU memakai Argon2id (PHC)
package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"strconv"
	"strings"

	"golang.org/x/crypto/argon2"
	"golang.org/x/crypto/scrypt"
)

const b62alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"

func sha256Hex(v string) string {
	h := sha256.Sum256([]byte(v))
	return hex.EncodeToString(h[:])
}

// `pb_` + 32 karakter base62 (format identik v1, DR-32).
func genDeviceToken() string {
	var sb strings.Builder
	sb.WriteString("pb_")
	for i := 0; i < 32; i++ {
		var b [1]byte
		rand.Read(b[:])
		sb.WriteByte(b62alphabet[int(b[0])%62])
	}
	return sb.String()
}

func encKey(appSecret string) []byte {
	h := sha256.Sum256([]byte(appSecret))
	return h[:]
}

// AES-256-GCM → "iv_hex:tag_hex:data_hex" (persis format Node v1 & Rust).
func encryptToken(appSecret, token string) string {
	key := encKey(appSecret)
	block, err := aes.NewCipher(key)
	if err != nil {
		panic(err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		panic(err)
	}
	iv := make([]byte, 12)
	rand.Read(iv)
	ctTag := gcm.Seal(nil, iv, []byte(token), nil)
	data := ctTag[:len(ctTag)-16]
	tag := ctTag[len(ctTag)-16:]
	return fmt.Sprintf("%s:%s:%s", hex.EncodeToString(iv), hex.EncodeToString(tag), hex.EncodeToString(data))
}

// Dekripsi salinan token; "" bila APP_SECRET berubah atau data rusak.
func decryptToken(appSecret, enc string) string {
	parts := strings.Split(enc, ":")
	if len(parts) != 3 {
		return ""
	}
	iv, err1 := hex.DecodeString(parts[0])
	tag, err2 := hex.DecodeString(parts[1])
	data, err3 := hex.DecodeString(parts[2])
	if err1 != nil || err2 != nil || err3 != nil || len(iv) != 12 {
		return ""
	}
	key := encKey(appSecret)
	block, err := aes.NewCipher(key)
	if err != nil {
		return ""
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return ""
	}
	ctTag := append(append([]byte{}, data...), tag...)
	pt, err := gcm.Open(nil, iv, ctTag, nil)
	if err != nil {
		return ""
	}
	return string(pt)
}

// ---------------- password ----------------

// Hash BARU: Argon2id (PHC string "$argon2id$v=19$m=19456,t=2,p=1$...", parameter default crate argon2/Rust).
func hashPassword(pw string) string {
	salt := make([]byte, 16)
	rand.Read(salt)
	key := argon2.IDKey([]byte(pw), salt, 2, 19456, 1, 32)
	enc := base64.RawStdEncoding
	return fmt.Sprintf("$argon2id$v=19$m=19456,t=2,p=1$%s$%s", enc.EncodeToString(salt), enc.EncodeToString(key))
}

// Verifikasi: dukung Argon2id (baru) + format scrypt$N$r$p$salt$hash (legacy v1).
func verifyPassword(pw, stored string) bool {
	if strings.HasPrefix(stored, "$argon2") {
		return verifyArgon2id(pw, stored)
	} else if strings.HasPrefix(stored, "scrypt$") {
		return verifyScryptLegacy(pw, stored)
	}
	return false
}

func verifyArgon2id(pw, stored string) bool {
	// $argon2id$v=19$m=...,t=...,p=...$salt_b64$hash_b64 (PHC, b64 tanpa padding)
	parts := strings.Split(stored, "$")
	// ["", "argon2id", "v=19", "m=...,t=...,p=...", salt, hash]
	if len(parts) < 6 {
		return false
	}
	if parts[1] != "argon2id" && parts[1] != "argon2i" {
		return false
	}
	var mCost, tCost uint32
	var parallelism uint8
	for _, kv := range strings.Split(parts[3], ",") {
		switch {
		case strings.HasPrefix(kv, "m="):
			n, err := strconv.ParseUint(kv[2:], 10, 32)
			if err != nil {
				return false
			}
			mCost = uint32(n)
		case strings.HasPrefix(kv, "t="):
			n, err := strconv.ParseUint(kv[2:], 10, 32)
			if err != nil {
				return false
			}
			tCost = uint32(n)
		case strings.HasPrefix(kv, "p="):
			n, err := strconv.ParseUint(kv[2:], 10, 32)
			if err != nil {
				return false
			}
			parallelism = uint8(n)
		}
	}
	enc := base64.RawStdEncoding
	salt, err := enc.DecodeString(parts[4])
	if err != nil {
		return false
	}
	want, err := enc.DecodeString(parts[5])
	if err != nil {
		return false
	}
	var got []byte
	if parts[1] == "argon2id" {
		got = argon2.IDKey([]byte(pw), salt, tCost, mCost, parallelism, uint32(len(want)))
	} else {
		got = argon2.Key([]byte(pw), salt, tCost, mCost, parallelism, uint32(len(want)))
	}
	return subtle.ConstantTimeCompare(got, want) == 1
}

// Format legacy: scrypt$16384$8$1$salt_hex$hash_hex (node:crypto, keylen 64).
func verifyScryptLegacy(pw, stored string) bool {
	parts := strings.Split(stored, "$")
	if len(parts) != 6 {
		return false
	}
	n, err1 := strconv.Atoi(parts[1])
	r, err2 := strconv.Atoi(parts[2])
	p, err3 := strconv.Atoi(parts[3])
	if err1 != nil || err2 != nil || err3 != nil {
		return false
	}
	salt, err := hex.DecodeString(parts[4])
	if err != nil {
		return false
	}
	want, err := hex.DecodeString(parts[5])
	if err != nil {
		return false
	}
	out, err := scrypt.Key([]byte(pw), salt, n, r, p, len(want))
	if err != nil {
		return false
	}
	if len(out) != len(want) {
		return false
	}
	diff := 0
	for i := range out {
		diff |= int(out[i] ^ want[i])
	}
	return diff == 0
}
