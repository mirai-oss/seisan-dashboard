// 精算書メール・振込完了メールを Resend で送る（GASの mail 係の代わり）。法人ごとの差出人。
// 呼び出し側（index.ts）で、ログイン・role（本部／マスター）・店・件名・本文・添付は決め済み。ここは「送る」だけ。
// 守り: 宛先は呼び出し側が店の設定から決めたもの。試験は呼んだ人のメールに固定（ccなし）。送る前に記録を入れて二重送信を止める。
type SB = any;
const STALE_MIN = 10;
const lastDay = (ym: string) => { const [y, m] = ym.split("-").map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };

export type MailJob = {
  storeId: string; monthKey: string; kind: "settlement" | "transfer_done";
  to: string | string[]; cc?: string | string[]; subject: string; body: string;
  pdf?: { name: string; b64: string };
  attachments?: { name: string; url: string }[];   // 保存先の署名つきURL（サーバーが作ったもの）
  resend?: boolean;                                // 再送（すでに送った店・月・種類にもう一度送る）。前の「送信済み」を「差し替え済み」に直してから送る
  issuerCorpCode?: string;                        // 精算書を発行する会社の corp_code（差出人の法人）。index.ts が設定から決める
  test?: boolean; sentBy: string;
};

// 宛先の文字列（カンマ・読点・セミコロン・空白区切り）を配列にする。空は除き、重複も除く
export const splitAddrs = (v?: string | string[] | null): string[] =>
  [...new Set((Array.isArray(v) ? v.join(",") : String(v ?? "")).split(/[,、，;；\s]+/).map((x) => x.trim()).filter(Boolean))];
const ADDR_RE = /^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$/;
const RESEND_MAX_RECIPIENTS = 50; // to・cc・bcc 合わせて

export async function sendViaResend(db: SB, job: MailJob): Promise<{ id: string | null; attachCount: number }> {
  const key = Deno.env.get("RESEND_API_KEY"); if (!key) throw new Error("RESEND_API_KEYが未設定です");
  // 差出人の法人は「精算書を発行する会社」（今は N-Style のみ）。店の運営会社ではない。issuerCorpCode が無いときだけ、従来どおり店の運営会社
  let corp: string | null = null;
  if (job.issuerCorpCode) {
    const r = await db.from("corporations").select("id").eq("corp_code", job.issuerCorpCode).maybeSingle();
    corp = r.data?.id ?? null;
    if (!corp) throw new Error("精算書を発行する会社が見つかりません");
  } else {
    corp = (await db.rpc("store_corporation_on", { p_store: job.storeId, p_date: lastDay(job.monthKey) })).data ?? null;
    if (!corp) throw new Error("この月の法人が決まりません");
  }
  const { data: snd } = await db.from("corporation_mail_senders").select("*").eq("corporation_id", corp).eq("active", true).maybeSingle();
  if (!snd) throw new Error("この法人の差出人が未設定です");
  if (!snd.domain_verified && !job.test) throw new Error("差出人のドメイン認証が未完了です");
  const kind = job.test ? "test" : job.kind;
  const toList = splitAddrs(job.to), ccList = splitAddrs(job.cc);
  // 本物の送信（試験以外）には、社長への控え（BCC）を付ける。宛先は差出人の行（corporation_mail_senders.reply_to）の値だけ。コードにアドレスは書かない。すでに to／cc にあれば付けない
  const copyAddr = job.test ? "" : String(snd.reply_to ?? "").trim();
  const have = new Set([...toList, ...ccList].map((x) => x.toLowerCase()));
  const bccList = copyAddr && !have.has(copyAddr.toLowerCase()) ? [copyAddr] : [];
  const bad = [...toList, ...ccList, ...bccList].filter((x) => !ADDR_RE.test(x));
  const addrProblem = !toList.length ? "宛先がありません" : !job.test && !copyAddr ? "控え（BCC）の宛先がありません（差出人の返信先が未設定です）" : bad.length ? "宛先の形がおかしいものがあります（" + bad.length + "件）" : toList.length + ccList.length + bccList.length > RESEND_MAX_RECIPIENTS ? "宛先が多すぎます（上限" + RESEND_MAX_RECIPIENTS + "）" : "";
  // 送信中のまま止まった行は10分で失敗にする → 記録を先に入れる（一意索引が二重送信を止める）
  await db.from("settlement_mail_log").update({ status: "failed", error: "送信中のまま止まった（自動で失敗扱い）", updated_at: new Date().toISOString() })
    .eq("store_id", job.storeId).eq("month_key", job.monthKey).eq("kind", kind).eq("status", "sending").lt("created_at", new Date(Date.now() - STALE_MIN * 60000).toISOString());
  // 再送のとき: 前の「送信済み」を「差し替え済み」に直す。「送信中」は直さない（同時に2回押しても二重送信は索引で止まる）
  if (job.resend && !job.test) await db.from("settlement_mail_log").update({ status: "superseded", updated_at: new Date().toISOString() }).eq("store_id", job.storeId).eq("month_key", job.monthKey).eq("kind", kind).eq("status", "sent");
  const attachCount = (job.pdf ? 1 : 0) + (job.attachments?.length ?? 0);
  const { data: log, error: le } = await db.from("settlement_mail_log").insert({ corporation_id: corp, store_id: job.storeId, month_key: job.monthKey, kind, to_address: toList.join(", "), cc_address: ccList.length ? ccList.join(", ") : null, subject: job.subject, attach_count: attachCount, status: addrProblem ? "failed" : "sending", error: addrProblem || null, sent_by: job.sentBy }).select("id").single();
  if (!le && addrProblem) throw new Error(addrProblem);
  if (le) throw new Error(le.code === "23505" ? "この店・月・種類はすでに送信済み（または送信中）です" : "記録に失敗しました");
  const attachments = [
    ...(job.pdf ? [{ filename: job.pdf.name, content: job.pdf.b64 }] : []),
    ...(job.attachments ?? []).map((a) => ({ filename: a.name, path: a.url })),
  ];
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "Idempotency-Key": log.id },
    body: JSON.stringify({ from: `${snd.from_name} <${snd.from_address}>`, reply_to: snd.reply_to ?? undefined, to: toList, cc: ccList.length ? ccList : undefined, bcc: bccList.length ? bccList : undefined, subject: job.subject, text: job.body, attachments: attachments.length ? attachments : undefined }),
  });
  const j: any = await r.json().catch(() => ({}));
  const now = new Date().toISOString();
  if (!r.ok) { await db.from("settlement_mail_log").update({ status: "failed", error: String(j?.message ?? r.status).slice(0, 300), updated_at: now }).eq("id", log.id); throw new Error("メールの送信に失敗しました"); }
  await db.from("settlement_mail_log").update({ status: "sent", resend_message_id: j?.id ?? null, updated_at: now }).eq("id", log.id);
  return { id: j?.id ?? null, attachCount };
}
