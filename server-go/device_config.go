// GET /api/device/config — kompatibilitas firmware gateway eksternal (InverterHub):
// mengembalikan profil baca sesuai token device agar firmware tidak terjebak cache lama.
// Firmware PolarBear tidak memakai endpoint ini (profil dari server via DB).
package main

import (
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

func deviceConfigHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	token := strings.TrimSpace(r.Header.Get("X-Device-Token"))
	if token == "" {
		return nil, newApiError(http.StatusUnauthorized, "missing_token")
	}
	var devID, name, profileKey, decoderJSON, writableJSON string
	var baud int
	err := s.Pool.QueryRow(r.Context(),
		`SELECT d.id, d.name, d.profile_key, p.baudrate, p.decoder_json::text, p.writable_json::text
		 FROM devices d JOIN profiles p ON p.key = d.profile_key
		 WHERE d.token_hash = $1`, sha256Hex(token)).
		Scan(&devID, &name, &profileKey, &baud, &decoderJSON, &writableJSON)
	if err == pgx.ErrNoRows {
		return nil, newApiError(http.StatusUnauthorized, "invalid_token")
	}
	if err != nil {
		return nil, errDB(err)
	}

	dec := parseDecoder(decoderJSON)
	inputNeed := 0
	for _, e := range dec.Input {
		need := int(e.I) + 1
		if e.T != nil {
			switch *e.T {
			case "u32", "s32", "u32r", "s32r":
				need = int(e.I) + 2
			}
		}
		if need > inputNeed {
			inputNeed = need
		}
	}
	writableMax := 0
	for _, w := range parseWritable(writableJSON) {
		if int(w.Reg)+1 > writableMax {
			writableMax = int(w.Reg) + 1
		}
	}

	var inputSize, holdingSize int
	var blocks []any
	if strings.HasPrefix(profileKey, "deye") {
		// Deye/Sunsynk: semua di FC03, satu blok dikirim sebagai input+holding.
		size := inputNeed
		if writableMax > size {
			size = writableMax
		}
		if size <= 0 {
			size = 280
		}
		inputSize, holdingSize = size, size
		blocks = []any{Obj{"fc": 3, "start": 0, "count": size, "target": "both"}}
	} else {
		inputSize = inputNeed
		if inputSize <= 0 {
			inputSize = 90
		}
		holdingSize = writableMax
		if holdingSize <= 0 {
			holdingSize = 45
		}
		blocks = []any{
			Obj{"fc": 4, "start": 0, "count": inputSize, "target": "input"},
			Obj{"fc": 3, "start": 0, "count": holdingSize, "target": "holding"},
		}
	}

	return resOk(Obj{
		"ok": true,
		"device": Obj{
			"id": devID, "name": name, "profileKey": profileKey,
		},
		"profile": Obj{
			"key":          profileKey,
			"baudrate":     baud,
			"slaveDefault": 1,
			"inputSize":    inputSize,
			"holdingSize":  holdingSize,
			"read":         Obj{"blocks": blocks},
		},
		"serverTime": time.Now().UTC().Unix(),
	}), nil
}
