// 発行（メール送信）の前の確認（2026-12-21・担当C）。読み取りのみ。金額は返さない。
// 精算書に入るはずなのに入っていない請求書（DB関数 settle_missing_invoices）のうち、その店・その月の「漏れ」と「承認前」を分けて返す。
// 呼べるのは本部側（本部・マスター）だけ。委託先のログインでは断る。
export type MissRow = { store_name?: string; ym?: string; vendor?: string; state?: string; invoice_short?: string };
const norm = (s: unknown) => String(s ?? "").replace(/[\s　]/g, "");

export function pick(rows: MissRow[], storeNames: string[], month: string) {
  const want = new Set(storeNames.map(norm));
  const mine = (Array.isArray(rows) ? rows : []).filter((r) => want.has(norm(r.store_name)) && r.ym === month);
  const view = (r: MissRow) => ({ vendor: String(r.vendor ?? "").slice(0, 30), invoice: String(r.invoice_short ?? "").slice(0, 8) });
  return {
    leaks: mine.filter((r) => r.state === "漏れ").map(view),       // 精算書に入っていない（承認・MF登録済み）
    pending: mine.filter((r) => r.state === "承認前(参考)").map(view), // まだ承認前（承認すると精算書に入れる対象になる）
  };
}

export type Deps = {
  rows: () => Promise<MissRow[]>;                 // settle_missing_invoices() の結果
  names: (store: string) => Promise<string[] | null>; // 精算の店名 → 店舗マスタの名前（見つからなければ null）
  deny: (msg: string) => Error;                   // 画面に出す案内つきのエラー
};

export async function run(u: { role?: string }, a: any[], d: Deps) {
  if (u.role !== "本部" && u.role !== "マスター") throw d.deny("この操作は本部アカウントのみ実行できます");
  const store = String(a[0] ?? ""), month = String(a[1] ?? "");
  if (!store || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw d.deny("店舗または月が正しくありません");
  const names = await d.names(store);
  if (!names || !names.length) throw d.deny("店舗が見つかりません: " + store);
  return { ok: true, ...pick(await d.rows(), names, month) };
}
