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

// ---- 2026-12-21 追加: 宛名・代表者・登録番号・宛先メールの確認 ----
export type Ci = { client?: string; rep?: string; invoice?: string };
export type Owner = { name: string; invoice_number: string | null };
const digits = (s: unknown) => String(s ?? "").replace(/\D/g, "");
const nn = (s: unknown) => String(s ?? "").normalize("NFKC").replace(/株式会社|有限会社|合同会社|\(株\)|㈱|[\s　]/g, "").toLowerCase();

export type PartyCheck = { key: "client" | "rep" | "invoice" | "mail"; label: string; status: "ok" | "ng" | "unknown"; detail: string };
export function checkParties(ci: Ci, mailTo: string | null | undefined, owners: Owner[], prev?: Ci | null): PartyCheck[] {
  const out: PartyCheck[] = [];
  const same = (a: unknown, b: unknown) => nn(a) === nn(b);
  const cl = String(ci.client ?? "").trim(), rp = String(ci.rep ?? "").trim();
  out.push({ key: "client", label: "宛名（委託先）", status: !cl ? "ng" : prev?.client && !same(prev.client, cl) ? "ng" : "ok", detail: !cl ? "宛名が空です" : prev?.client && !same(prev.client, cl) ? "前の月の設定から変わっています（運営の切り替えなら正しい）" : cl });
  out.push({ key: "rep", label: "代表者", status: !rp ? "ng" : prev?.rep && !same(prev.rep, rp) ? "ng" : "ok", detail: !rp ? "代表者が空です" : prev?.rep && !same(prev.rep, rp) ? "前の月の設定から変わっています（運営の切り替えなら正しい）" : rp });
  const num = digits(ci.invoice), formOk = /T\d{13}/.test(String(ci.invoice ?? "").normalize("NFKC"));
  if (!String(ci.invoice ?? "").trim() || !formOk) out.push({ key: "invoice", label: "登録番号", status: "ng", detail: "登録番号が空、またはT＋13桁の形ではありません" });
  else {
    const holders = owners.filter((o) => digits(o.invoice_number) && digits(o.invoice_number) === num);
    if (!holders.length) {
      // 持ち主を確認できない委託先は、前に発行したときの番号と比べる（同じ＝ok／変わった＝知らせる／前の発行が無い＝確認できない）
      const pn = digits(prev?.invoice);
      if (pn && pn === num) out.push({ key: "invoice", label: "登録番号", status: "ok", detail: "前の月の設定と同じ番号（持ち主は社内情報管理で確認できません）" });
      else if (pn) out.push({ key: "invoice", label: "登録番号", status: "ng", detail: "前の月の設定の番号から変わっています（持ち主は確認できません）" });
      else out.push({ key: "invoice", label: "登録番号", status: "unknown", detail: "この番号の持ち主を社内情報管理で確認できません（前の月の設定も無し）" });
    }
    else if (holders.some((h) => nn(ci.client) && (nn(ci.client).includes(nn(h.name)) || nn(h.name).includes(nn(ci.client))))) out.push({ key: "invoice", label: "登録番号", status: "ok", detail: "番号の持ち主＝宛名（" + holders[0].name + "）" });
    else out.push({ key: "invoice", label: "登録番号", status: "ng", detail: "番号の持ち主（" + holders.map((h) => h.name).join("・") + "）が宛名と違います" });
  }
  out.push({ key: "mail", label: "宛先メール", status: String(mailTo ?? "").replace(/[\s,;]/g, "") ? "ok" : "ng", detail: String(mailTo ?? "").replace(/[\s,;]/g, "") ? "宛先あり" : "宛先が空です" });
  return out;
}

export type Deps = {
  rows: () => Promise<MissRow[]>;                 // settle_missing_invoices() の結果
  names: (store: string) => Promise<string[] | null>; // 精算の店名 → 店舗マスタの名前（見つからなければ null）
  deny: (msg: string) => Error;                   // 画面に出す案内つきのエラー
  // 追加（任意）: 発行する月と、前に発行した月の宛名・代表者・登録番号、メール設定の宛先、社内情報管理の法人（名前と登録番号）
  parties?: (store: string, month: string) => Promise<{ ci: Ci; prev: Ci | null; mailTo: string | null; owners: Owner[] } | null>;
};

export async function run(u: { role?: string }, a: any[], d: Deps) {
  if (u.role !== "本部" && u.role !== "マスター") throw d.deny("この操作は本部アカウントのみ実行できます");
  const store = String(a[0] ?? ""), month = String(a[1] ?? "");
  if (!store || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw d.deny("店舗または月が正しくありません");
  const names = await d.names(store);
  if (!names || !names.length) throw d.deny("店舗が見つかりません: " + store);
  // 宛名・登録番号の確認が失敗しても、今ある「漏れ」の確認は止めない（失敗は parties_failed で知らせる）
  let extra: Record<string, unknown> = {};
  if (d.parties) {
    try { const p = await d.parties(store, month); extra = p ? { parties: checkParties(p.ci, p.mailTo, p.owners, p.prev) } : { parties_failed: true }; } catch { extra = { parties_failed: true }; }
  }
  return { ok: true, ...pick(await d.rows(), names, month), ...extra };
}
