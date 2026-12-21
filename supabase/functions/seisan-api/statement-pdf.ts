// 精算書のPDFを、スプレッドシート（GAS）に頼らず、この関数の中だけで作る部品【下書き・未配置】。
// 今の GAS の sd_seisanHtml_（gas/SeisanDashboard.gs）と同じ項目・同じ順番・同じ数字。数字は計算し直さず model.s の値をそのまま出す。
// 外のPDF作成サービスには何も送らない（金額・取引先名が入るため）。
//
// 今のPDFからの変更は次の3つだけ（社長の指示）:
//   ① 「SSS経理処理手数料」→「経理手数料」  ② 固定経費の表に見出し「費目名／金額（税込）」
//   ③ 明細が多い店でも、できればA4 1枚に収める。入らないときは、表の途中で切らずに2枚目へ（1つの表が1ページより長いときだけ行で分け、見出しを付け直す）。
//
// 部品（pdf-lib・fontkit・フォント）は呼び出し側が渡す（この部品は通信もファイル読みもしない純粋な組版）。
// フォントに無い文字は黙って欠けさせず、エラーにする（古い・欠けたPDFが混ざるのを防ぐ）。

import { FIXED_TAX } from "./fixed-tax.ts";
import { subsetTtf } from "./font-subset.ts";

export type Fonts = { regular: Uint8Array; bold: Uint8Array };
export type Deps = { pdfLib: any; fontkit: any; fonts: Fonts; today?: string };

type Row = { h: number; ops: Op[] };
type Op =
  | { t: "rect"; x: number; y: number; w: number; h: number; fill?: string; stroke?: string; sw?: number; r?: number; rTopOnly?: boolean }
  | { t: "text"; x: number; y: number; s: string; size: number; bold?: boolean; color?: string; spacing?: number }
  | { t: "line"; x1: number; y1: number; x2: number; y2: number; w: number; color: string };
type Unit = { repeat: Row[]; rows: Row[]; keep: boolean; gapBefore: number; gapAfter: number };
type Params = { k: number; padY: number };

const PX = 0.75;
const A4W = 595.28, A4H = 841.89;
const MARGIN = (8 / 25.4) * 72; // @page margin 8mm
export const FIT_ATTEMPTS: Params[] = [
  { k: 1, padY: 2 }, { k: 1, padY: 1.5 }, { k: 1, padY: 1 },
  { k: 0.97, padY: 1 }, { k: 0.94, padY: 1 }, { k: 0.91, padY: 1 }, { k: 0.88, padY: 0.9 }, { k: 0.85, padY: 0.8 },
];

const yen = (n: unknown) => "¥" + Math.round(Number(n) || 0).toLocaleString("en-US");
const norm = (s: unknown) => String(s ?? "").replace(/[\s　]+/g, "").replace(/％/g, "%");
const taxDisp = (t: unknown) => norm(t) || "10%";
const clean = (s: unknown) => String(s ?? "").replace(/[\r\n\t\u2028\u2029]+/g, " ").replace(/[\u200B-\u200D\uFEFF\u00AD]/g, "");
const jstToday = () => {
  const d = new Date(Date.now() + 9 * 3600_000);
  return `${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
};
const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255) as [number, number, number];
const CLOSERS = new Set("、。，．）」』】〕％%,.!?:;）］｝”’".split(""));
const WORD = /^[A-Za-z0-9.,%¥$#@&/_+\-:;]+$/;

export class Layout {
  private widthCache = [new Map<string, number>(), new Map<string, number>()];
  missing = new Set<number>();
  private fk: any[];
  constructor(fkRegular: any, fkBold: any) { this.fk = [fkRegular, fkBold]; }

  /** 1文字の幅（フォント1000単位あたり）。フォントに無い文字は missing に溜める */
  private cw(ch: string, bold: boolean): number {
    const m = this.widthCache[bold ? 1 : 0];
    let v = m.get(ch);
    if (v !== undefined) return v;
    const cp = ch.codePointAt(0)!;
    const f = this.fk[bold ? 1 : 0];
    if (!f.hasGlyphForCodePoint(cp)) { this.missing.add(cp); v = 1000; }
    else v = (f.glyphForCodePoint(cp).advanceWidth * 1000) / f.unitsPerEm;
    m.set(ch, v);
    return v;
  }
  gid(ch: string, bold: boolean): number { return this.fk[bold ? 1 : 0].glyphForCodePoint(ch.codePointAt(0)!).id; }
  width(text: string, size: number, bold = false, spacing = 0): number {
    let w = 0, n = 0;
    for (const ch of text) { w += this.cw(ch, bold); n++; }
    return (w * size) / 1000 + spacing * n;
  }
  wrap(text: string, size: number, bold: boolean, maxW: number): string[] {
    const t = clean(text);
    if (t === "") return [""];
    const toks = t.match(/[A-Za-z0-9.,%¥$#@&/_+\-:;]+|\s+|./gsu) ?? [];
    const out: string[] = [];
    let line = "", lw = 0;
    const push = () => { out.push(line.replace(/\s+$/, "")); line = ""; lw = 0; };
    const addChars = (tok: string) => {
      for (const ch of tok) {
        const w = this.width(ch, size, bold);
        if (lw + w > maxW && line !== "" && !(CLOSERS.has(ch) && lw + w <= maxW * 1.08)) push();
        line += ch; lw += w;
      }
    };
    for (const tok of toks) {
      if (/^\s+$/.test(tok)) {
        if (line === "") continue;
        const w = this.width(tok, size, bold);
        if (lw + w > maxW) push(); else { line += tok; lw += w; }
        continue;
      }
      const w = this.width(tok, size, bold);
      if (lw + w <= maxW) { line += tok; lw += w; continue; }
      if (line === "") { addChars(tok); continue; }
      if (tok.length === 1 && CLOSERS.has(tok)) { line += tok; lw += w; continue; } // 行頭に来ない約物はぶら下げる
      push();
      if (w <= maxW) { line = tok; lw = w; } else addChars(tok);
    }
    if (line !== "" || out.length === 0) push();
    return out;
  }
}

type Cell = { t: string; span?: number; align?: "l" | "r" | "c"; bold?: boolean; color?: string; size?: number; nowrap?: boolean };
type RowKind = "head" | "body" | "sum";
type Spec = { kind: RowKind; cells: Cell[] };

/** 表（枠線つき）。1行ずつの Row（高さと描画命令）にして返す */
function gridRows(L: Layout, P: Params, x: number, w: number, colW: number[], specs: Spec[], opt: { fs: number; hfs: number }): Row[] {
  const u = PX * P.k, bw = PX * P.k;
  const padX = 5 * u, padY = P.padY * u;
  const lhk = 1.35;
  const rows: Row[] = [];
  for (const sp of specs) {
    const head = sp.kind === "head", sum = sp.kind === "sum";
    const fs = (head ? opt.hfs : opt.fs) * u;
    const bg = head ? "#eef1f5" : sum ? "#f7f9fc" : undefined;
    const bc = head ? "#d7dce4" : "#e3e6ec";
    const cells: { x: number; w: number; lines: string[]; c: Cell; bold: boolean; size: number }[] = [];
    let ci = 0, cx = 0, maxLines = 1;
    for (const c of sp.cells) {
      const span = c.span ?? 1;
      const cwid = colW.slice(ci, ci + span).reduce((a, b) => a + b, 0);
      const bold = c.bold ?? (head || sum);
      const size = (c.size ? c.size * u : fs);
      const lines = c.nowrap ? [clean(c.t)] : L.wrap(c.t, size, bold, Math.max(10, cwid - 2 * padX));
      maxLines = Math.max(maxLines, lines.length);
      cells.push({ x: cx, w: cwid, lines, c, bold, size });
      cx += cwid; ci += span;
    }
    const lh = fs * lhk;
    const h = maxLines * lh + 2 * padY + bw;
    const ops: Op[] = [];
    for (const k of cells) {
      ops.push({ t: "rect", x: x + k.x, y: 0, w: k.w, h, fill: bg, stroke: bc, sw: bw });
      const align = k.c.align ?? "l";
      const tlh = k.size * lhk;
      k.lines.forEach((ln, i) => {
        const tw = L.width(ln, k.size, k.bold);
        const tx = align === "r" ? x + k.x + k.w - padX - tw : align === "c" ? x + k.x + (k.w - tw) / 2 : x + k.x + padX;
        ops.push({ t: "text", x: tx, y: padY + i * tlh + tlh / 2 + k.size * 0.36, s: ln, size: k.size, bold: k.bold, color: k.c.color ?? "#1a1a1a" });
      });
    }
    rows.push({ h, ops });
  }
  return rows;
}

/** 売上・変動費の明細表の列の幅（ブラウザの自動配分と同じ考え方: 中身の幅に比例） */
function detailColW(L: Layout, P: Params, w: number, list: { item: string; amount: unknown; tax: unknown; note: string }[], sumAmt: string): number[] {
  const u = PX * P.k, padX = 5 * u, fs = 9 * u, hfs = 8.5 * u;
  const amtW = Math.max(L.width("金額（税込）", hfs, true), L.width(sumAmt, fs, true), ...list.map((r) => L.width(yen(r.amount), fs))) + 2 * padX + 2 * u;
  const taxW = Math.max(L.width("税率", hfs, true), ...list.map((r) => L.width(taxDisp(r.tax), fs))) + 2 * padX + 2 * u;
  const rest = w - amtW - taxW;
  const natItem = Math.max(L.width("費目名", hfs, true), L.width("変動費 合計", fs, true), L.width("売上合計", fs, true), ...list.map((r) => L.width(clean(r.item), fs))) + 2 * padX;
  const natNote = Math.max(L.width("備考", hfs, true), ...list.map((r) => L.width(clean(r.note || ""), fs))) + 2 * padX;
  const min = 40 * u;
  let item = (rest * natItem) / (natItem + natNote);
  item = Math.min(Math.max(item, Math.min(min, natItem)), rest - Math.min(min, natNote));
  return [item, amtW, taxW, rest - item];
}

const FK = new WeakMap<Uint8Array, any>();

export async function renderStatementPdf(model: any, deps: Deps): Promise<{ b64: string; pages: number; fit: Params }> {
  const m = model || {};
  if (!m.store || !m.s || !/^\d{4}-\d{2}$/.test(String(m.monthKey || ""))) throw new Error("精算書の内容が不足しています");
  const { PDFDocument, rgb } = deps.pdfLib;
  const doc = await PDFDocument.create();
  doc.registerFontkit(deps.fontkit);
  // フォントの読み込み（文字の幅・収録の確認用）。同じフォントなら2回目以降は読み直さない
  const fkOf = (bytes: Uint8Array) => { let f = FK.get(bytes); if (!f) { f = deps.fontkit.create(bytes); FK.set(bytes, f); } return f; };
  const L = new Layout(fkOf(deps.fonts.regular), fkOf(deps.fonts.bold));

  const today = deps.today ?? jstToday();
  const [yy, mm] = String(m.monthKey).split("-").map(Number);
  const monthLabel = `${yy}年${mm}月`;
  const s = m.s, ext = m.ext || {}, ci = m.ci || {};
  const salesRows: any[] = Array.isArray(s.salesRows) ? s.salesRows : [];
  const varRows: any[] = Array.isArray(s.varRows) ? s.varRows : [];
  const f = m.fixed || {};
  const innerW = A4W - 2 * MARGIN, innerH = A4H - 2 * MARGIN;

  const build = (P: Params): Unit[] => {
    const u = PX * P.k;
    const W = innerW;
    const units: Unit[] = [];
    const single = (rows: Row[], gapBefore = 0, gapAfter = 0): Unit => ({ repeat: [], rows, keep: true, gapBefore, gapAfter });
    const textRow = (txt: string, x: number, w: number, size: number, o: { bold?: boolean; color?: string; align?: "l" | "r" | "c"; lh?: number; spacing?: number } = {}): Row => {
      const lh = size * (o.lh ?? 1.35);
      const lines = L.wrap(txt, size, !!o.bold, w);
      const ops: Op[] = lines.map((ln, i) => {
        const tw = L.width(ln, size, !!o.bold, o.spacing ?? 0);
        const tx = o.align === "c" ? x + (w - tw) / 2 : o.align === "r" ? x + w - tw : x;
        return { t: "text", x: tx, y: i * lh + lh / 2 + size * 0.36, s: ln, size, bold: o.bold, color: o.color ?? "#1a1a1a", spacing: o.spacing };
      });
      return { h: lines.length * lh, ops };
    };

    // タイトル
    const t1 = textRow("業 務 委 託 精 算 書", 0, W, 16 * u, { bold: true, align: "c", spacing: 2 * u });
    const t2 = textRow(`${clean(m.store)}　${monthLabel}分`, 0, W, 11 * u, { color: "#555555", align: "c" });
    t1.h += 3 * u; t2.h += 8 * u;
    units.push(single([t1, t2]));

    // 宛先と発行元（2列・各 padding 0 6px・行の高さ1.5）
    {
      const cw = W / 2, pad = 6 * u, tw = cw - 2 * pad, fs = 9.5 * u, lh15 = 1.5;
      const left: Op[] = []; let ly = 0;
      const toFs = 12 * u;
      const toLines = L.wrap(`${clean(ci.client)}　御中`, toFs, true, tw);
      const toLh = toFs * 1.35;
      toLines.forEach((ln, i) => left.push({ t: "text", x: pad, y: i * toLh + toLh / 2 + toFs * 0.36, s: ln, size: toFs, bold: true, color: "#1a1a1a" }));
      ly = toLines.length * toLh + 2 * u;
      left.push({ t: "line", x1: pad, y1: ly, x2: pad + tw, y2: ly, w: u, color: "#333333" });
      ly += u + 3 * u;
      const addL = (ops: Op[], yy0: number, txt: string, o: { bold?: boolean; align?: "l" | "r" } = {}, x0 = pad): number => {
        const r = textRow(txt, 0, tw, fs, { ...o, lh: lh15 });
        for (const op of r.ops) if (op.t === "text") ops.push({ ...op, x: x0 + op.x, y: yy0 + op.y });
        return yy0 + r.h;
      };
      if (m.stName) ly = addL(left, ly, String(m.stName));
      if (ci.rep) ly = addL(left, ly, `${clean(ci.rep)}　様`);
      if (ci.invoice) ly = addL(left, ly, String(ci.invoice));
      const right: Op[] = []; let ry = 0;
      ry = addL(right, ry, `発行日：${today}`, { align: "r" }, cw + pad);
      ry = addL(right, ry, String(ext["発行元_会社名"] || "株式会社N-style"), { bold: true }, cw + pad);
      if (ext["発行元_郵便番号"]) ry = addL(right, ry, `〒${clean(ext["発行元_郵便番号"])}`, {}, cw + pad);
      if (ext["発行元_住所"]) ry = addL(right, ry, String(ext["発行元_住所"]), {}, cw + pad);
      if (ext["発行元_電話"]) ry = addL(right, ry, `電話：${clean(ext["発行元_電話"])}`, {}, cw + pad);
      if (ext["発行元_登録番号"]) ry = addL(right, ry, `登録番号：${clean(ext["発行元_登録番号"])}`, {}, cw + pad);
      units.push(single([{ h: Math.max(ly, ry) + 8 * u, ops: [...left, ...right] }]));
    }
    units.push(single([textRow("下記のとおり清算のご報告を申し上げます。", 0, W, 9.5 * u)].map((r) => ({ ...r, h: r.h + 4 * u }))));

    // 振込金額の枠
    {
      const lab = 10 * u, amt = 22 * u, bwid = 1.5 * u, pad = 7 * u;
      const lh1 = lab * 1.35, lh2 = amt * 1.35;
      const h = 2 * bwid + 2 * pad + lh1 + lh2;
      const ops: Op[] = [{ t: "rect", x: 0, y: 6 * u, w: W, h, fill: "#f0f4fb", stroke: "#2f6fed", sw: bwid, r: 5 * u }];
      const lt = "業務委託費（消費税込）　振込金額", at = yen(s.transfer);
      ops.push({ t: "text", x: (W - L.width(lt, lab, false)) / 2, y: 6 * u + bwid + pad + lh1 / 2 + lab * 0.36, s: lt, size: lab, color: "#333333" });
      ops.push({ t: "text", x: (W - L.width(at, amt, true, u)) / 2, y: 6 * u + bwid + pad + lh1 + lh2 / 2 + amt * 0.36, s: at, size: amt, bold: true, color: "#12336e", spacing: u });
      units.push(single([{ h: h + 6 * u + 10 * u, ops }]));
    }

    // h2 の帯
    const h2 = (txt: string, x: number, w: number): Row => {
      const fs = 10 * u, lh = fs * 1.35, pv = 3 * u, h = lh + 2 * pv;
      return { h, ops: [{ t: "rect", x, y: 0, w, h, fill: "#2f3a4d", r: 3 * u, rTopOnly: true }, { t: "text", x: x + 6 * u, y: pv + lh / 2 + fs * 0.36, s: txt, size: fs, bold: true, color: "#ffffff" }] };
    };
    const withTop = (r: Row, top: number): Row => ({ h: r.h + top, ops: r.ops.map((o) => shift(o, top)) });

    // 売上・変動費の明細
    const detail = (title: string, list: any[], sumLabel: string, sumVal: number, empty: boolean): Unit => {
      const cols = detailColW(L, P, W, list, yen(sumVal));
      const head: Spec = { kind: "head", cells: [{ t: "費目名" }, { t: "金額（税込）", align: "r" }, { t: "税率", align: "c" }, { t: "備考" }] };
      const body: Spec[] = list.map((r) => ({ kind: "body", cells: [{ t: String(r.item ?? "") }, { t: yen(r.amount), align: "r", nowrap: true }, { t: taxDisp(r.tax), align: "c" }, { t: String(r.note || "") }] }));
      if (empty) body.push({ kind: "body", cells: [{ t: "なし", span: 4 }] });
      const sum: Spec = { kind: "sum", cells: [{ t: sumLabel }, { t: yen(sumVal), align: "r", nowrap: true }, { t: "" }, { t: "" }] };
      const rows = gridRows(L, P, 0, W, cols, [head, ...body, sum], { fs: 9, hfs: 8.5 });
      return { repeat: [withTop(h2(title, 0, W), 8 * u), rows[0]], rows: rows.slice(1), keep: true, gapBefore: 0, gapAfter: 2 * u };
    };
    units.push(detail("売上（預かり金）", salesRows, "売上合計", Number(s.sales), false));
    units.push(detail("変動費明細（入力データから自動）", varRows, "変動費 合計", Number(s.varCost) + Number(s.royVarDb), varRows.length === 0));

    // 固定経費（左）と精算集計（右）
    {
      const gap = 10 * u, cw = (W - gap) / 2;
      const T = FIXED_TAX; // 行ごとの税率（画面と同じ1か所の表）
      const fixedSpecs: Spec[] = [{ kind: "head", cells: [{ t: "費目名" }, { t: "金額（税込）", align: "r" }, { t: "税率", align: "c" }] }];
      const fr = (label: string, v: unknown, tax: string) => { if (v) fixedSpecs.push({ kind: "body", cells: [{ t: label }, { t: yen(v), align: "r", nowrap: true }, { t: tax, align: "c" }] }); };
      fr("家賃", f.rent, T.rent); fr("物件保険料", f.ins, T.ins); fr("経理手数料", f.sss, T.sss); fr("固定④", f.f4, T.f4); fr("固定⑤", f.f5, T.f5);
      fr("固定調整額", s.adj, T.adj);
      if (fixedSpecs.length === 1) fixedSpecs.push({ kind: "body", cells: [{ t: "なし", span: 3 }] });
      fixedSpecs.push({ kind: "sum", cells: [{ t: "固定経費 小計" }, { t: yen(s.fixedSub), align: "r", nowrap: true }, { t: "" }] });
      const amtW = Math.max(L.width("金額（税込）", 8.5 * u, true), ...fixedSpecs.map((sp) => L.width(sp.cells[1]?.t ?? "", 9 * u, sp.kind === "sum"))) + 12 * u;
      const taxW = Math.max(L.width("税率", 8.5 * u, true), ...Object.values(T).map((t) => L.width(t, 9 * u))) + 12 * u;
      const fRows = gridRows(L, P, 0, cw, [cw - amtW - taxW, amtW, taxW], fixedSpecs, { fs: 9, hfs: 8.5 });
      const left: Row[] = [h2("固定経費（店舗設定マスターから自動）", 0, cw), ...fRows];

      // 精算集計: 横線だけの表（padding 3px 6px・下線 #e3e6ec）
      const sfs = 9.5 * u, spv = 3 * u, spx = 6 * u;
      const sumItems: { l: string; v?: string; grand?: boolean; note?: string }[] = [
        { l: "売上（預かり金）", v: yen(s.sales) }, { l: "固定経費 小計", v: yen(s.fixedSub) }, { l: "変動費 合計", v: yen(Number(s.varCost) + Number(s.royVarDb)) },
        { l: "固定ロイヤリティ", v: yen(s.royF) }, { l: `ロイヤリティ（変動 ${clean(m.rate)}）`, v: yen(s.royV) },
      ];
      if (s.royBaseActual) sumItems.push({ l: "", note: `※変動ロイヤリティは、売上シート（レジ実績）の月間売上 ${yen(s.royBase)} × ${clean(m.rate)} で計算` });
      sumItems.push({ l: "経費合計", v: yen(s.costTotal) }, { l: "業務委託費（税抜）", v: yen(s.transferEx) }, { l: "消費税（10%）", v: yen(s.tax) }, { l: "振込金額（税込）", v: yen(s.transfer), grand: true });
      const right: Row[] = [h2("精算集計", 0, cw)];
      for (const it of sumItems) {
        const fs = it.grand ? 13 * u : it.note ? 9 * u : sfs, lh = fs * 1.35, bd = it.grand ? 2 * u : u;
        const lines = it.note ? L.wrap(it.note, fs, false, cw - 2 * spx) : [it.l];
        const h = lines.length * lh + 2 * spv + (it.grand ? 2 * u : u);
        const ops: Op[] = [];
        if (it.grand) { ops.push({ t: "rect", x: 0, y: 0, w: cw, h, fill: "#f0f4fb" }, { t: "line", x1: 0, y1: u, x2: cw, y2: u, w: 2 * u, color: "#2f3a4d" }); }
        else ops.push({ t: "line", x1: 0, y1: h - u / 2, x2: cw, y2: h - u / 2, w: u, color: "#e3e6ec" });
        const col = it.grand ? "#12336e" : it.note ? "#666666" : "#1a1a1a";
        lines.forEach((ln, i) => ops.push({ t: "text", x: spx, y: spv + (it.grand ? 2 * u : 0) + i * lh + lh / 2 + fs * 0.36, s: ln, size: fs, bold: !!it.grand, color: col }));
        if (it.v) ops.push({ t: "text", x: cw - spx - L.width(it.v, fs, !!it.grand), y: spv + (it.grand ? 2 * u : 0) + lh / 2 + fs * 0.36, s: it.v, size: fs, bold: !!it.grand, color: col });
        right.push({ h, ops });
      }
      const lh = left.reduce((a, r) => a + r.h, 0), rh = right.reduce((a, r) => a + r.h, 0);
      const ops: Op[] = [];
      let yy0 = 8 * u; // h2 の上の余白
      for (const r of left) { for (const o of r.ops) ops.push(shift(o, yy0)); yy0 += r.h; }
      yy0 = 8 * u;
      for (const r of right) { for (const o of r.ops) ops.push(shiftX(shift(o, yy0), cw + gap)); yy0 += r.h; }
      units.push(single([{ h: 8 * u + Math.max(lh, rh), ops }]));
    }
    if (ext["発行元_振込先"]) units.push(single([textRow(`お振込先：${clean(ext["発行元_振込先"])}`, 0, W, 9.5 * u)].map((r) => ({ ...r, h: r.h + 6 * u, ops: r.ops.map((o) => shift(o, 6 * u)) }))));
    units.push(single([textRow(`本精算書は精算ダッシュボードから自動発行されました（${today}）`, 0, W, 8 * u, { color: "#888888", align: "r" })].map((r) => ({ ...r, h: r.h + 10 * u, ops: r.ops.map((o) => shift(o, 10 * u)) }))));
    return units;
  };

  const heightOf = (units: Unit[]) => units.reduce((a, un) => a + un.gapBefore + un.repeat.reduce((x, r) => x + r.h, 0) + un.rows.reduce((x, r) => x + r.h, 0) + un.gapAfter, 0);

  // ① 1枚に収まる設定を探す
  let chosen: Params = FIT_ATTEMPTS[0], units = build(chosen), fitsOne = false;
  for (const P of FIT_ATTEMPTS) {
    const us = build(P);
    if (heightOf(us) <= innerH) { chosen = P; units = us; fitsOne = true; break; }
  }
  if (!fitsOne) { chosen = FIT_ATTEMPTS[0]; units = build(chosen); }
  L.width(`${clean(m.store)}　${monthLabel}分　精算書（続き）`, 7, false); // 続きページの見出しの文字も、欠け確認の対象に入れる
  if (L.missing.size) {
    const list = [...L.missing].slice(0, 20).map((cp) => `U+${cp.toString(16).toUpperCase()}「${String.fromCodePoint(cp)}」`).join(" ");
    throw new Error("PDFのフォントに無い文字があります: " + list);
  }

  // ② ページに流し込む（表の途中では切らない。1つの表が1ページより長いときだけ行で分け、見出しを付け直す）
  const pages: { rows: { y: number; row: Row }[] }[] = [{ rows: [] }];
  let y = 0;
  const cur = () => pages[pages.length - 1];
  const newPage = () => { pages.push({ rows: [] }); y = 0; };
  const put = (r: Row) => { cur().rows.push({ y, row: r }); y += r.h; };
  for (const un of units) {
    const total = un.gapBefore + un.repeat.reduce((a, r) => a + r.h, 0) + un.rows.reduce((a, r) => a + r.h, 0) + un.gapAfter;
    if (y > 0 && y + total > innerH) newPage();
    if (total <= innerH) { y += un.gapBefore; un.repeat.forEach(put); un.rows.forEach(put); y += un.gapAfter; continue; }
    // 1ページより長い表: 行で分ける
    const rep = un.repeat.reduce((a, r) => a + r.h, 0);
    if (y + rep > innerH) newPage();
    un.repeat.forEach(put);
    for (const r of un.rows) {
      if (y + r.h > innerH) { newPage(); un.repeat.forEach(put); } // 続きのページにも、帯と見出し行を付け直す
      put(r);
    }
  }

  // ③ 使う字形を集めて、その分だけのフォントを作って埋め込む（字形の番号は変えない）
  const used: [Set<number>, Set<number>] = [new Set(), new Set()];
  const useText = (str: string, b: boolean) => { for (const ch of str) used[b ? 1 : 0].add(L.gid(ch, b)); };
  for (const pg of pages) {
    useText(`${clean(m.store)}　${monthLabel}分　精算書（続き）`, false);
    for (const { row } of pg.rows) for (const op of row.ops) if (op.t === "text") useText(op.s, !!op.bold);
  }
  const regular = await doc.embedFont(subsetTtf(deps.fonts.regular, used[0]), { subset: false });
  const bold = await doc.embedFont(subsetTtf(deps.fonts.bold, used[1]), { subset: false });

  // ④ 描画
  const colorOf = (c?: string) => { const [r, g, b] = hex(c ?? "#000000"); return rgb(r, g, b); };
  pages.forEach((pg, pi) => {
    const page = doc.addPage([A4W, A4H]);
    const X0 = MARGIN, Y0 = A4H - MARGIN;
    if (pi > 0) {
      const t = `${clean(m.store)}　${monthLabel}分　精算書（続き）`;
      page.drawText(t, { x: X0, y: Y0 + 6, size: 7, font: regular, color: colorOf("#888888") });
    }
    for (const { y: ry, row } of pg.rows) {
      for (const op of row.ops) {
        const oy = ry;
        if (op.t === "rect") {
          const top = Y0 - (oy + op.y);
          if (op.r) {
            const r = op.r, w = op.w, h = op.h;
            const d = op.rTopOnly
              ? `M ${r},0 H ${w - r} A ${r},${r} 0 0 1 ${w},${r} V ${h} H 0 V ${r} A ${r},${r} 0 0 1 ${r},0 Z`
              : `M ${r},0 H ${w - r} A ${r},${r} 0 0 1 ${w},${r} V ${h - r} A ${r},${r} 0 0 1 ${w - r},${h} H ${r} A ${r},${r} 0 0 1 0,${h - r} V ${r} A ${r},${r} 0 0 1 ${r},0 Z`;
            page.drawSvgPath(d, { x: X0 + op.x, y: top, color: op.fill ? colorOf(op.fill) : undefined, borderColor: op.stroke ? colorOf(op.stroke) : undefined, borderWidth: op.stroke ? op.sw : 0 });
          } else {
            page.drawRectangle({ x: X0 + op.x, y: top - op.h, width: op.w, height: op.h, color: op.fill ? colorOf(op.fill) : undefined, borderColor: op.stroke ? colorOf(op.stroke) : undefined, borderWidth: op.stroke ? op.sw : 0 });
          }
        } else if (op.t === "line") {
          page.drawLine({ start: { x: X0 + op.x1, y: Y0 - (oy + op.y1) }, end: { x: X0 + op.x2, y: Y0 - (oy + op.y2) }, thickness: op.w, color: colorOf(op.color) });
        } else {
          const font = op.bold ? bold : regular;
          const yb = Y0 - (oy + op.y);
          if (op.spacing) {
            let cx = X0 + op.x;
            for (const ch of op.s) { page.drawText(ch, { x: cx, y: yb, size: op.size, font, color: colorOf(op.color) }); cx += L.width(ch, op.size, !!op.bold) + op.spacing; }
          } else if (op.s !== "") page.drawText(op.s, { x: X0 + op.x, y: yb, size: op.size, font, color: colorOf(op.color) });
        }
      }
    }
  });
  doc.setTitle(`精算書 ${clean(m.store)} ${monthLabel}分`);
  doc.setProducer("N-Style 精算ダッシュボード");
  doc.setCreator("N-Style 精算ダッシュボード");
  const b64: string = await doc.saveAsBase64();
  return { b64, pages: pages.length, fit: chosen };
}

function shift(o: Op, dy: number): Op {
  if (o.t === "line") return { ...o, y1: o.y1 + dy, y2: o.y2 + dy };
  return { ...o, y: o.y + dy } as Op;
}
function shiftX(o: Op, dx: number): Op {
  if (o.t === "line") return { ...o, x1: o.x1 + dx, x2: o.x2 + dx };
  return { ...o, x: o.x + dx } as Op;
}
