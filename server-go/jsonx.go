// Helper JSON: body dibaca sebagai map[string]any dengan json.Number
// (angka tetap presisi), respons ditulis tanpa escape HTML.
package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
)

type Obj = map[string]any

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(body)
}

func writeApiError(w http.ResponseWriter, e *ApiError) {
	writeJSON(w, e.Status, e.Body)
}

// Res adalah hasil handler: Body Obj/map/struct → JSON; []byte/string → raw (ContentType wajib).
type Res struct {
	Status      int
	Body        any
	Header      http.Header
	ContentType string
}

func resJSON(status int, body any) *Res { return &Res{Status: status, Body: body} }
func resOk(body any) *Res               { return &Res{Status: http.StatusOK, Body: body} }

// HandlerFunc: pola semua handler routes (adapter ada di routes.go).
type HandlerFunc func(s *AppState, r *http.Request) (*Res, *ApiError)

// decodeObj membaca body JSON menjadi map. Body kosong → map kosong.
func decodeObj(r *http.Request) (Obj, error) {
	data, err := io.ReadAll(r.Body)
	if err != nil {
		return nil, err
	}
	m := Obj{}
	if len(bytes.TrimSpace(data)) == 0 {
		return m, nil
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	if err := dec.Decode(&m); err != nil {
		return nil, err
	}
	if m == nil {
		m = Obj{}
	}
	return m, nil
}

func jGet(m Obj, key string) any {
	if m == nil {
		return nil
	}
	return m[key]
}

func jStr(m Obj, key string) string {
	if s, ok := jGet(m, key).(string); ok {
		return s
	}
	return ""
}

func jStrPtr(m Obj, key string) *string {
	if s, ok := jGet(m, key).(string); ok {
		return &s
	}
	return nil
}

func jFloat(m Obj, key string) (float64, bool) {
	switch v := jGet(m, key).(type) {
	case json.Number:
		f, err := v.Float64()
		return f, err == nil
	case float64:
		return v, true
	case int64:
		return float64(v), true
	case int:
		return float64(v), true
	}
	return 0, false
}

func jFloatDef(m Obj, key string, def float64) float64 {
	if f, ok := jFloat(m, key); ok {
		return f
	}
	return def
}

func jInt(m Obj, key string) (int64, bool) {
	switch v := jGet(m, key).(type) {
	case json.Number:
		if i, err := v.Int64(); err == nil {
			return i, true
		}
		f, err := v.Float64()
		return int64(f), err == nil
	case float64:
		return int64(v), true
	case int64:
		return v, true
	}
	return 0, false
}

func jIntDef(m Obj, key string, def int64) int64 {
	if i, ok := jInt(m, key); ok {
		return i
	}
	return def
}

func jBool(m Obj, key string) bool {
	b, _ := jGet(m, key).(bool)
	return b
}

func jBoolPtr(m Obj, key string) *bool {
	if b, ok := jGet(m, key).(bool); ok {
		return &b
	}
	return nil
}

func jArr(m Obj, key string) []any {
	if a, ok := jGet(m, key).([]any); ok {
		return a
	}
	return nil
}

func jObj(m Obj, key string) Obj {
	if o, ok := jGet(m, key).(Obj); ok {
		return o
	}
	return nil
}

// numInt mengubah nilai json.Number/float64 dari array mentah menjadi int64.
func numInt(v any) (int64, bool) {
	switch x := v.(type) {
	case json.Number:
		if i, err := x.Int64(); err == nil {
			return i, true
		}
		f, err := x.Float64()
		return int64(f), err == nil
	case float64:
		return int64(x), true
	}
	return 0, false
}

func numFloat(v any) (float64, bool) {
	switch x := v.(type) {
	case json.Number:
		f, err := x.Float64()
		return f, err == nil
	case float64:
		return x, true
	}
	return 0, false
}

func atoiDef(s string, def int) int {
	if n, err := strconv.Atoi(s); err == nil {
		return n
	}
	return def
}

// pgIntOrNil: helper kecil untuk argumen pointer opsional.
func strPtrVal(p *string) any {
	if p == nil {
		return nil
	}
	return *p
}
