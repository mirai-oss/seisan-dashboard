// TrueType フォントから、使う文字の字形だけを残した小さなフォントを作る【下書き・未配置】。
// 理由: pdf-lib の標準の「使う文字だけ埋め込む」（fontkit の subset）は、BIZ UDPゴシックでは多くの字形が欠ける（2026-12-21 実測。PDFium・macOS の両方で）。
// 方法: 字形の番号（GID）は変えない。使わない字形は長さ0にするだけなので、番号の付け替えが無く、文字→字形の対応表（cmap）もそのまま使える。
//   glyf（字形データ）と loca（その位置表）だけを作り直し、PDFに要らない表（GSUB・DSIG・縦書き用など）は外す。
// 合成字形（部品を組み合わせた字形）は、部品も一緒に残す。

const KEEP = ["OS/2", "cmap", "cvt ", "fpgm", "gasp", "glyf", "head", "hhea", "hmtx", "loca", "maxp", "name", "post", "prep"];

const u16 = (d: DataView, o: number) => d.getUint16(o);
const u32 = (d: DataView, o: number) => d.getUint32(o);

function checksum(b: Uint8Array): number {
  let sum = 0;
  const n = b.length;
  for (let i = 0; i < n; i += 4) {
    sum = (sum + (((b[i] << 24) | ((b[i + 1] ?? 0) << 16) | ((b[i + 2] ?? 0) << 8) | (b[i + 3] ?? 0)) >>> 0)) >>> 0;
  }
  return sum >>> 0;
}

export function subsetTtf(font: Uint8Array, gids: Iterable<number>): Uint8Array {
  const d = new DataView(font.buffer, font.byteOffset, font.byteLength);
  if (u32(d, 0) !== 0x00010000) throw new Error("TrueType（glyf）形式のフォントではありません");
  const numTables = u16(d, 4);
  const tables = new Map<string, { off: number; len: number }>();
  for (let i = 0; i < numTables; i++) {
    const p = 12 + 16 * i;
    const tag = String.fromCharCode(font[p], font[p + 1], font[p + 2], font[p + 3]);
    tables.set(tag, { off: u32(d, p + 8), len: u32(d, p + 12) });
  }
  const need = (t: string) => { const v = tables.get(t); if (!v) throw new Error(`フォントに ${t} 表がありません`); return v; };
  const head = need("head"), maxp = need("maxp"), loca = need("loca"), glyf = need("glyf");
  const locFmt = d.getInt16(head.off + 50);
  const numGlyphs = u16(d, maxp.off + 4);
  const range = (g: number): [number, number] => locFmt === 0
    ? [u16(d, loca.off + 2 * g) * 2, u16(d, loca.off + 2 * g + 2) * 2]
    : [u32(d, loca.off + 4 * g), u32(d, loca.off + 4 * g + 4)];

  // 使う字形＋合成字形の部品（0番=「無い字」の字形は必ず残す）
  const want = new Set<number>([0]);
  const stack = [...gids];
  while (stack.length) {
    const g = stack.pop()!;
    if (g < 0 || g >= numGlyphs || want.has(g)) continue;
    want.add(g);
    const [s, e] = range(g);
    if (e - s < 10) continue;
    const o = glyf.off + s;
    if (d.getInt16(o) >= 0) continue; // 単純な字形
    let p = o + 10, flags: number;
    do {
      flags = u16(d, p);
      const comp = u16(d, p + 2);
      if (!want.has(comp)) stack.push(comp);
      p += 4 + (flags & 0x0001 ? 4 : 2);
      if (flags & 0x0008) p += 2; else if (flags & 0x0040) p += 4; else if (flags & 0x0080) p += 8;
    } while (flags & 0x0020);
  }

  // glyf と loca（長い形式）を作り直す
  const parts: Uint8Array[] = [];
  const newLoca = new Uint8Array(4 * (numGlyphs + 1));
  const ld = new DataView(newLoca.buffer);
  let pos = 0;
  for (let g = 0; g < numGlyphs; g++) {
    ld.setUint32(4 * g, pos);
    if (want.has(g)) {
      const [s, e] = range(g);
      const len = e - s;
      if (len > 0) {
        const padded = (len + 3) & ~3;
        const chunk = new Uint8Array(padded);
        chunk.set(font.subarray(glyf.off + s, glyf.off + e));
        parts.push(chunk);
        pos += padded;
      }
    }
  }
  ld.setUint32(4 * numGlyphs, pos);
  const newGlyf = new Uint8Array(pos);
  let w = 0;
  for (const c of parts) { newGlyf.set(c, w); w += c.length; }

  // 残す表を集める（head は loca の形式を長い形式に直し、checkSumAdjustment を 0 にしておく）
  const out: { tag: string; data: Uint8Array }[] = [];
  for (const tag of KEEP) {
    const t = tables.get(tag);
    if (!t) continue;
    let data: Uint8Array;
    if (tag === "glyf") data = newGlyf;
    else if (tag === "loca") data = newLoca;
    else {
      data = font.slice(t.off, t.off + t.len);
      if (tag === "head") { const hd = new DataView(data.buffer); hd.setUint32(8, 0); hd.setInt16(50, 1); }
    }
    out.push({ tag, data });
  }
  out.sort((a, b) => (a.tag < b.tag ? -1 : 1));

  const n = out.length;
  const headerLen = 12 + 16 * n;
  let total = headerLen;
  for (const t of out) total += (t.data.length + 3) & ~3;
  const buf = new Uint8Array(total);
  const bd = new DataView(buf.buffer);
  bd.setUint32(0, 0x00010000);
  bd.setUint16(4, n);
  let sr = 1, es = 0;
  while (sr * 2 <= n) { sr *= 2; es++; }
  bd.setUint16(6, sr * 16); bd.setUint16(8, es); bd.setUint16(10, n * 16 - sr * 16);
  let off = headerLen, headOff = -1;
  out.forEach((t, i) => {
    const p = 12 + 16 * i;
    for (let k = 0; k < 4; k++) buf[p + k] = t.tag.charCodeAt(k);
    bd.setUint32(p + 4, checksum(t.data));
    bd.setUint32(p + 8, off);
    bd.setUint32(p + 12, t.data.length);
    buf.set(t.data, off);
    if (t.tag === "head") headOff = off;
    off += (t.data.length + 3) & ~3;
  });
  if (headOff >= 0) bd.setUint32(headOff + 8, (0xB1B0AFBA - checksum(buf)) >>> 0);
  return buf;
}
