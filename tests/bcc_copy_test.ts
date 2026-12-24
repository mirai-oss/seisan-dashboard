// 本物の精算書・振込完了メールの「控え（BCC）」の検査。本番には接続しない・メールも送らない（DBと送信先は模擬）。
//   deno test --allow-read --allow-env tests/bcc_copy_test.ts
import { sendViaResend } from "../supabase/functions/seisan-api/mailer.ts";
let n = 0;
const yes = (name: string, c: boolean) => { n++; if (!c) throw new Error("NG: " + name); };
const mkDb = (snd: any) => ({
  rpc: async () => ({ data: "corp1" }),
  from: (t: string) => {
    const b: any = {};
    for (const m of ["select", "eq", "lt", "update", "insert"]) b[m] = () => b;
    b.maybeSingle = async () => ({ data: t === "corporation_mail_senders" ? snd : null });
    b.single = async () => ({ data: { id: "log1" }, error: null });
    b.then = (res: any) => res({ data: null, error: null });
    return b;
  },
});
let sent: any = null;
globalThis.fetch = (async (_u: unknown, init: any) => { sent = JSON.parse(init.body); return new Response(JSON.stringify({ id: "m1" }), { status: 200 }); }) as any;
Deno.env.set("RESEND_API_KEY", "test-key");
const SND = { from_name: "法人", from_address: "from@example.com", reply_to: "copy@example.com", domain_verified: true };
const job = (o: any = {}) => ({ storeId: "s1", monthKey: "2026-11", kind: "settlement" as const, to: "a@example.com", subject: "件名", body: "本文", sentBy: "u", ...o });
const run = async (snd: any, o: any = {}) => { sent = null; try { await sendViaResend(mkDb(snd), job(o)); return { ok: true }; } catch (e) { return { ok: false, msg: String((e as Error).message) }; } };

let r = await run(SND);
yes("本物: 送れる", r.ok); yes("本物: BCCに控え1つ", JSON.stringify(sent.bcc) === '["copy@example.com"]');
yes("本物: to は変わらない", JSON.stringify(sent.to) === '["a@example.com"]'); yes("本物: reply_to は今までどおり", sent.reply_to === "copy@example.com");
r = await run(SND, { test: true });
yes("試験: 送れる", r.ok); yes("試験: BCCなし", sent.bcc === undefined);
r = await run(SND, { to: "Copy@Example.com" });
yes("すでに宛先にあれば付けない（大文字小文字も同じ扱い）", r.ok && sent.bcc === undefined);
r = await run(SND, { cc: "copy@example.com" });
yes("ccにあれば付けない", r.ok && sent.bcc === undefined);
r = await run({ ...SND, reply_to: null });
yes("本物: 返信先が無ければ送らない", !r.ok && sent === null && String(r.msg).includes("控え"));
r = await run({ ...SND, reply_to: null }, { test: true });
yes("試験: 返信先が無くても送れる", r.ok);
r = await run({ ...SND, reply_to: "bad address" });
yes("控えの形が変なら送らない", !r.ok && sent === null);
const many = (k: number) => Array.from({ length: k }, (_, i) => `x${i}@example.com`).join(",");
r = await run(SND, { to: many(49), cc: "c@example.com" });
yes("to49+cc1+bcc1=51 は送らない", !r.ok && sent === null);
r = await run(SND, { to: many(48), cc: "c@example.com" });
yes("to48+cc1+bcc1=50 は送れる", r.ok && sent.bcc.length === 1);
r = await run(SND, { to: many(50) });
yes("to50+bcc1=51 は送らない", !r.ok && sent === null);
console.log(`OK ${n}件`);
