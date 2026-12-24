// 試験送信 sd_sendTestMail の守りの検査（本番には接続しない・メールも送らない）。  deno test --allow-read tests/send_test_mail_test.ts
// index.ts の sd_sendTestMail の部分を取り出し、①送り先は呼んだ人のメール（u.email）だけ ②ほかの宛先・ccを受け取る口が無い ③本部・マスターだけ
// ④送り方の切替（SEISAN_MAIL_ENGINE）に依らず送れる ⑤本物の送信（sd_issueAndSend・振込完了）の分岐は変えていない、を確かめる。
const src = await Deno.readTextFile(new URL("../supabase/functions/seisan-api/index.ts", import.meta.url).pathname);
const start = src.indexOf("sd_sendTestMail: async");
const end = src.indexOf("sd_listAccessRequests", start);
const blk = src.slice(start, end);
let n = 0;
const yes = (name: string, c: boolean) => { n++; if (!c) throw new Error("NG: " + name); };
yes("ブロックが取り出せた", start > 0 && end > start);
const sendCalls = blk.match(/sendViaResend\(/g) ?? [];
yes("送る呼び出しは1つだけ", sendCalls.length === 1);
const call = blk.slice(blk.indexOf("sendViaResend("));
yes("宛先は呼んだ人のメール（u.email）", /\bto:\s*String\(u\.email\)/.test(call));
yes("ccを渡さない", !/\bcc\s*:/.test(call));
yes("試験の印（test: true）", /test:\s*true/.test(call));
yes("件名に【試験】", call.includes('"【試験】"'));
yes("宛先を引数（a[3]以降）や店の設定から取っていない", !/a\[[3-9]\]/.test(blk) && !/\bto:\s*(m|st|a)\b/.test(call) && !/\bto:\s*m\./.test(call) && !/\bto:\s*st\./.test(call));
yes("本部・マスターだけ", blk.includes('u.role !== "本部" && u.role !== "マスター"'));
yes("送り方の切替の判定を使わない", !blk.includes("useResend"));
// 本物の送信の分岐は、そのまま（振込完了と精算書は、切替の判定で分かれる）
yes("振込完了の分岐が残っている", src.includes('if (useResend()) await sendViaResend(db, { issuerCorpCode: issuerOf(d.settings), storeId: st.store_id, monthKey: a[1], kind: "transfer_done"'));
yes("精算書の分岐が残っている", src.includes("const sent = useResend()") && src.includes('await worker({ type: "mail", ...mail'));
// v8: 差出人の法人は「精算書を発行する会社」（今は N-Style のみ）。宛先は今までどおり店の設定（st.mail）。試し送りは画面の許可リストに入っている
const mail8 = await Deno.readTextFile(new URL("../supabase/functions/seisan-api/mailer.ts", import.meta.url).pathname);
const html8 = await Deno.readTextFile(new URL("../index.html", import.meta.url).pathname);
yes("送る3か所とも issuerCorpCode を渡す", (src.match(/sendViaResend\(db, \{ issuerCorpCode: issuerOf\(d\.settings\), storeId/g) ?? []).length === 3);
yes("既定の発行会社は N-Style", src.includes('|| "nstyle"'));
yes("mailer は発行会社を corp_code で引く", mail8.includes('.eq("corp_code", job.issuerCorpCode)'));
yes("発行会社が見つからなければ送らない", mail8.includes("精算書を発行する会社が見つかりません"));
yes("宛先は店の設定（st.mail）から: 精算書", src.includes("issue.statementMail(st.mail,"));
yes("宛先は店の設定（st.mail）から: 振込完了", src.includes("issue.paidMail(st,"));
yes("画面の許可リストに sendTestMail がある", /DB_FNS_=\/\^sd_\([^)]*\|sendTestMail\)\$\//.test(html8));
// v10: 試験送信（精算書）に本物と同じPDF・添付を付ける。ただし本物の発行扱いにしない（保存・発行の記録・経費の下書きを作らない）
yes("試験にPDFを付ける", /pdf:\s*testPdf/.test(call));
yes("試験に添付を付ける", /attachments:\s*testAtts/.test(call));
yes("試験は添付の一覧を読むだけ（insertしない）", blk.includes('from("settle_attachments").select(') && !/\.insert\(/.test(blk));
yes("試験は保存しない（upload・remove・delete）", !/\.(upload|remove)\(/.test(blk) && !/\.delete\(/.test(blk));
yes("試験は発行の記録を作らない", !blk.includes("settle_record_issue") && !blk.includes("settle_audit"));
yes("試験は経費の下書きを作らない", !blk.includes("notifyPortal"));
yes("試験はccもbccも付けない", !/\bb?cc\s*:/.test(blk));
yes("添付の選び方は本物と同じ（pickAttachments）", blk.includes("issue.pickAttachments("));
console.log(`OK ${n}件`);
