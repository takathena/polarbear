// Dekoder register — port 1:1 dari contract.rs v2.
// Format decoderJson: { input: [{i,k,t,s,o}], holding: [{i,k}] }
// t: u16|s16|u32|s32 (u32/s32 = dua register, HIGH WORD DULU),
//
//	u32r|s32r = urutan word TERBALIK (LOW WORD DULU, mis. Deye/Sunsynk),
//
// s = multiplier skala, o = offset setelah skala.
// Pembulatan 2 desimal gaya JS agar angka identik.
package main

import (
	"encoding/json"
	"math"
)

type DecoderMapEntry struct {
	I int64    `json:"i"`
	K string   `json:"k"`
	T *string  `json:"t,omitempty"`
	S *float64 `json:"s,omitempty"`
	O *float64 `json:"o,omitempty"`
}

type DecoderSpec struct {
	Input   []DecoderMapEntry `json:"input"`
	Holding []DecoderMapEntry `json:"holding,omitempty"`
}

type WritableChoice struct {
	Label string `json:"label"`
	Value int64  `json:"value"`
}

type WritableSpec struct {
	ID      string           `json:"id"`
	Label   string           `json:"label"`
	Reg     int64            `json:"reg"`
	Type    *string          `json:"type,omitempty"`
	Options []string         `json:"options,omitempty"`
	Choices []WritableChoice `json:"choices,omitempty"`
	Min     *float64         `json:"min,omitempty"`
	Max     *float64         `json:"max,omitempty"`
	Scale   *float64         `json:"scale,omitempty"`
	Danger  *bool            `json:"danger,omitempty"`
}

func u16v(v int64) int64 { return v & 0xFFFF }
func s16v(v int64) int64 {
	if v&0x8000 != 0 {
		return v - 0x10000
	}
	return v
}
func u32v(a, b int64) int64 { return (a&0xFFFF)*0x10000 + (b & 0xFFFF) }
func s32v(a, b int64) int64 {
	v := u32v(a, b)
	if v&0x80000000 != 0 {
		return v - 0x100000000
	}
	return v
}

type Decoded struct {
	Fields  map[string]float64
	Holding map[string]int64
}

func decodeRegisters(dec *DecoderSpec, inputRaw []int64, holdingRaw []int64) Decoded {
	fields := map[string]float64{}
	for _, m := range dec.Input {
		ty := ""
		if m.T != nil {
			ty = *m.T
		}
		var v int64
		switch ty {
		case "u32", "s32", "u32r", "s32r":
			if int64(len(inputRaw)) <= m.I+1 {
				continue
			}
			a := inputRaw[m.I]
			b := inputRaw[m.I+1]
			var hi, lo int64
			if ty == "u32r" || ty == "s32r" {
				hi, lo = b, a
			} else {
				hi, lo = a, b
			}
			if ty == "u32" || ty == "u32r" {
				v = u32v(hi, lo)
			} else {
				v = s32v(hi, lo)
			}
		default:
			if int64(len(inputRaw)) <= m.I {
				continue
			}
			g := inputRaw[m.I]
			if ty == "s16" {
				v = s16v(g)
			} else {
				v = u16v(g)
			}
		}
		s := 1.0
		if m.S != nil {
			s = *m.S
		}
		o := 0.0
		if m.O != nil {
			o = *m.O
		}
		fields[m.K] = jsRound((float64(v)*s+o)*100.0) / 100.0
	}
	holding := map[string]int64{}
	if holdingRaw != nil && dec.Holding != nil {
		for _, m := range dec.Holding {
			if int64(len(holdingRaw)) > m.I {
				holding[m.K] = u16v(holdingRaw[m.I])
			}
		}
	}
	return Decoded{Fields: fields, Holding: holding}
}

type DerivedReading struct {
	PvW     float64
	LoadW   float64
	BattW   float64
	Soc     float64
	GridW   float64
	TempC   float64
	Fault   int64
	Warning int64
	BatV    float64
	GridV   float64
}

// / Turunkan reading standar dari field decode (kunci gaya Growatt).
func deriveReading(f map[string]float64) DerivedReading {
	g := func(k string, d float64) float64 {
		if v, ok := f[k]; ok {
			return v
		}
		return d
	}
	pvW := math.Max(g("pv1_w", 0)+g("pv2_w", 0), 0)
	loadW := math.Max(g("out_w", 0), 0)
	battW := g("bat_w", 0)
	soc := math.Max(0, math.Min(100, g("soc", 0)))
	gridW := math.Max(g("acin_w", 0), 0)
	tempC := g("inv_temp", 28.0)
	// Sanity: sensor tidak terpasang (raw 0 pada Deye = -100 °C) atau nilai rusak.
	if math.IsNaN(tempC) || math.IsInf(tempC, 0) || tempC < -40.0 || tempC > 150.0 {
		tempC = 28.0
	}
	fault := int64(math.Max(jsRound(g("fault", 0)), 0))
	warning := int64(math.Max(jsRound(g("warning", 0)), 0))
	return DerivedReading{
		PvW: pvW, LoadW: loadW, BattW: battW, Soc: soc, GridW: gridW,
		TempC: tempC, Fault: fault, Warning: warning,
		BatV: g("bat_v", 0), GridV: g("grid_v", 0),
	}
}

// / Parse aman decoderJson dari DB.
func parseDecoder(js string) *DecoderSpec {
	var d DecoderSpec
	if err := json.Unmarshal([]byte(js), &d); err != nil {
		return &DecoderSpec{}
	}
	return &d
}

// / Parse aman writableJson dari DB.
func parseWritable(js string) []WritableSpec {
	var w []WritableSpec
	if err := json.Unmarshal([]byte(js), &w); err != nil {
		return nil
	}
	return w
}
