// 精算書PDFの試験に使う、架空の model（店名・取引先名・金額はすべて架空）。本番の値は使わない。
// 実際の発行と同じ形: settle() の結果に salesRows・varRows を足したものを s に入れる（issue.statementModel と同じ）。
import { settle } from "../supabase/functions/seisan-api/dashboard.ts";

type R = { kubun: string; item: string; amount: number; tax?: string; note?: string };
const ext = {
  "発行元_会社名": "株式会社N-style", "発行元_郵便番号": "000-0000", "発行元_住所": "東京都架空区サンプル町1-2-3 ダミービル4F",
  "発行元_電話": "00-0000-0000", "発行元_登録番号": "T0000000000000", "発行元_振込先": "架空銀行 サンプル支店 普通 0000000 カ）エヌスタイル",
};
const pick = (r: R) => ({ item: r.item, amount: r.amount, tax: r.tax ?? "", note: r.note ?? "" });

export function modelOf(o: { store: string; month: string; client: string; rep?: string; invoice?: string; rate: string; fixed: { rent?: number; ins?: number; sss?: number; f4?: number; f5?: number; adj?: number }; rows: R[]; register?: number | null; ext?: Record<string, string> }) {
  const fx = { rent: o.fixed.rent ?? 0, ins: o.fixed.ins ?? 0, sss: o.fixed.sss ?? 0, f4: o.fixed.f4 ?? 0, f5: o.fixed.f5 ?? 0 };
  const rows = [...o.rows];
  if (o.fixed.adj) rows.push({ kubun: "固定調整", item: "固定調整", amount: o.fixed.adj });
  const st = { rate_pct: Number(o.rate.replace("%", "")), rent: fx.rent, insurance: fx.ins, accounting_fee: fx.sss, fixed4: fx.f4, fixed5: fx.f5 };
  const s: any = settle(rows, o.month, st, o.register ?? null);
  s.salesRows = rows.filter((r) => r.kubun === "売上").map(pick);
  s.varRows = rows.filter((r) => !["売上", "固定ロイヤリティ", "固定調整"].includes(r.kubun)).map(pick);
  return {
    store: o.store, monthKey: o.month, stName: o.store, ci: { client: o.client, corp: "", invoice: o.invoice ?? "", rep: o.rep ?? "" },
    ext: o.ext ?? ext, rate: o.rate, fixed: { ...fx, total: fx.rent + fx.ins + fx.sss + fx.f4 + fx.f5 }, s,
  };
}

const sales = (n: number, base = 80000): R[] => Array.from({ length: n }, (_, i) => ({ kubun: "売上", item: ["現金売上", "カード売上", "QR決済売上", "予約サイト売上", "電子マネー売上", "デリバリー売上"][i % 6] + (i >= 6 ? `（${Math.floor(i / 6) + 1}）` : ""), amount: base + i * 12345, tax: i % 5 === 4 ? "8%" : "10%", note: i % 4 === 0 ? "レジ実績より" : "" }));
const vars = (n: number): R[] => Array.from({ length: n }, (_, i) => ({
  kubun: "変動費", item: ["食材仕入（株式会社サンプル商事）", "飲料仕入", "水道光熱費", "リース料（㈱ダミーリース）", "清掃委託費（㈲サンプル清掃）", "広告宣伝費（媒体A）", "備品・消耗品費", "カード手数料", "クレジット決済手数料（3.24%）"][i % 9],
  amount: 3000 + i * 4321, tax: i % 7 === 6 ? "8%" : i % 11 === 10 ? "対象外" : "10%", note: i % 3 === 0 ? "請求書番号 INV-2026-" + String(1000 + i) : i % 5 === 0 ? "前月分の精算漏れがあったため今月分に合算して計上しています（確認済み）" : "",
}));

export const SHAPES: Record<string, any> = {
  // 黒霧屋のような、明細が37行（売上14＋変動費23）の店
  "明細37行": modelOf({ store: "サンプル店A（明細多）", month: "2026-10", client: "㈱サンプルフーズ", rep: "山田 晃", invoice: "T1234567890123", rate: "5%", fixed: { rent: 250000, ins: 8000, sss: 11000, f4: 5000, f5: 3000, adj: -2000 }, rows: [...sales(14), ...vars(23)], register: 3200000 }),
  "少なめ(川崎型)": modelOf({ store: "サンプル店B（小）", month: "2026-10", client: "有限会社ダミー商会", rep: "田中 太郎", invoice: "T9876543210987", rate: "4%", fixed: { rent: 180000, sss: 11000 }, rows: [...sales(3), ...vars(5)] }),
  "中くらい+調整(新横浜型)": modelOf({ store: "サンプル店C（中）", month: "2026-10", client: "株式会社テスト", rep: "髙橋 﨑山", rate: "6%", fixed: { rent: 300000, ins: 9000, sss: 11000, f4: 4000, adj: 15000 }, rows: [...sales(6), ...vars(14)], register: 2100000 }),
  "記号と漢字(本厚木型)": modelOf({ store: "サンプル店D（記号）", month: "2026-10", client: "㈱㈲サンプル㈳法人 晃商事", rep: "晃 吉田", invoice: "T1111111111111", rate: "5.5%", fixed: { rent: 220000, ins: 7000, sss: 11000 }, rows: [...sales(5), ...vars(9)] }),
  "長い備考(秋葉原型)": modelOf({ store: "サンプル店E（長文）", month: "2026-10", client: "株式会社とても長い名前の委託先サンプルホールディングス東日本事業部", rep: "担当者 氏名", rate: "3%", fixed: { rent: 400000, ins: 12000, sss: 11000, f5: 6000 }, rows: [...sales(8), ...vars(17).map((r, i) => i % 2 ? { ...r, note: "備考の文章が長い場合の折り返しの確認用です。複数行になっても表の途中で切れず、数字が欠けないことを確かめます。" } : r)] }),
  "変動費なし(国分町型)": modelOf({ store: "サンプル店F（売上のみ）", month: "2026-10", client: "合同会社サンプル", rate: "5%", fixed: {}, rows: sales(4), ext: { "発行元_会社名": "株式会社N-style" } }),
  // 1ページに収まらない場合（2枚目へ送る確認）
  "超長(80行)": modelOf({ store: "サンプル店G（超長）", month: "2026-10", client: "株式会社サンプル", rate: "5%", fixed: { rent: 250000, ins: 8000, sss: 11000 }, rows: [...sales(30), ...vars(50)] }),
};
