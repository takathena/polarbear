// PolarBear profile decoder — firmware generik mengirim array mentah (DR-01, F-4)
// Format decoderJson (per profil): { input: [{i,k,t,s}], holding: [{i,k}] }
// t: u16|s16|u32|s32 (u32/s32 = dua register, high word dulu), s = scale multiplier.

export type DecoderSpec = {
  input: { i: number; k: string; t?: string; s?: number }[];
  holding?: { i: number; k: string }[];
};

function u16(v: number) { return v & 0xFFFF; }
function s16(v: number) { return (v & 0x8000) ? v - 0x10000 : v; }
function u32(a: number, b: number) { return (a & 0xFFFF) * 0x10000 + (b & 0xFFFF); }
function s32(a: number, b: number) {
  const v = u32(a, b);
  return (v & 0x80000000) ? v - 0x100000000 : v;
}

export function decodeRegisters(dec: DecoderSpec, inputRaw: number[], holdingRaw?: number[]): {
  fields: Record<string, number>;
  holding: Record<string, number>;
} {
  const fields: Record<string, number> = {};
  for (const m of dec.input ?? []) {
    const g = inputRaw;
    let v: number;
    if (m.t === "u32" || m.t === "s32") {
      if (g.length <= m.i + 1) continue;
      v = m.t === "u32" ? u32(g[m.i], g[m.i + 1]) : s32(g[m.i], g[m.i + 1]);
    } else {
      if (g.length <= m.i) continue;
      v = m.t === "s16" ? s16(g[m.i]) : u16(g[m.i]);
    }
    fields[m.k] = Math.round(v * (m.s ?? 1) * 100) / 100;
  }
  const holding: Record<string, number> = {};
  if (holdingRaw && dec.holding) {
    for (const m of dec.holding) {
      if (holdingRaw.length > m.i) holding[m.k] = u16(holdingRaw[m.i]);
    }
  }
  return { fields, holding };
}

// Turunkan field readings standar dari field decode (Growatt-style keys).
export function deriveReading(f: Record<string, number>) {
  const pvW = Math.max(0, (f.pv1_w ?? 0) + (f.pv2_w ?? 0));
  const loadW = Math.max(0, f.out_w ?? 0);
  const battW = f.bat_w ?? 0;
  const soc = Math.max(0, Math.min(100, f.soc ?? 0));
  const gridW = Math.max(0, f.acin_w ?? 0);
  const tempC = f.inv_temp ?? 28;
  const fault = Math.max(0, Math.round(f.fault ?? 0));
  const warning = Math.max(0, Math.round(f.warning ?? 0));
  return { pvW, loadW, battW, soc, gridW, tempC, fault, warning, batV: f.bat_v ?? 0, gridV: f.grid_v ?? 0 };
}
