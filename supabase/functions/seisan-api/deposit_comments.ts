// 委託先の入金コメント（sd_getDepositComments / sd_addDepositComment）。判定は全て DB 関数（サービスロール専用）。
// ここは ①入力の検査（引数は決まった個数・型だけ。店舗ID・委託先IDを受け取る口は無い） ②DB の結果を許可リストの項目だけに絞って返す、だけ。
// 本文・トークンはログに出さない。本文は「信用しない入力」＝画面は必ず文字として出す。
import type { Rpc, Reply } from './deposits.ts';

const YM = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ok = (result: unknown): Reply => ({ status: 200, body: { ok: true, result } });
const err = (error: string, status = 200): Reply => ({ status, body: { ok: false, error } });
const text = (v: unknown) => String(v ?? '');

export const COMMENT_ERRORS = {
  denied: 'DEPOSIT_DENIED', relogin: 'DEPOSIT_RELOGIN',
  rate: 'COMMENT_RATE',     // 24時間に20件まで
  bad: 'COMMENT_BAD',       // 1〜500文字・日付や店舗が不正
} as const;

function statusError(s: unknown): Reply | null {
  switch (s) {
    case 'ok': return null;
    case 'auth': return err('AUTH', 401);
    case 'denied': return err(COMMENT_ERRORS.denied);
    case 'relogin': return err(COMMENT_ERRORS.relogin);
    case 'rate': return err(COMMENT_ERRORS.rate, 429);
    case 'bad': return err(COMMENT_ERRORS.bad);
    default: throw new Error('comment status');
  }
}

export async function getComments(body: Record<string, unknown>, args: unknown[], rpc: Rpc): Promise<Reply> {
  if (Object.keys(body ?? {}).some((k) => k !== 'fn' && k !== 'args')) return err('リクエストの形式が不正です', 400);
  if (args.length !== 2 || typeof args[0] !== 'string' || typeof args[1] !== 'string') return err('リクエストの形式が不正です', 400);
  const [token, month] = args as [string, string];
  if (!YM.test(month)) return err('対象月の形式が不正です');
  const r: any = await rpc('settle_client_comments', { p_token: token, p_month: month });
  const e = statusError(r?.status); if (e) return e;
  const comments = (Array.isArray(r.comments) ? r.comments : []).filter((x: any) => DATE.test(text(x?.date))).map((x: any) => ({
    id: text(x.id), store: text(x.store), date: text(x.date), side: x.side === 'hq' ? 'hq' : 'client', body: text(x.body).slice(0, 1000),
    at: text(x.at), parent: x.parent ? text(x.parent) : null, resolved: x.resolved === true,
  }));
  return ok({ month: YM.test(text(r.month)) ? r.month : month, comments });
}

export type Notify = (commentId: string) => void;   // 保存に成功した直後の通知（失敗しても保存は成功のまま・本文は渡さない）

export async function addComment(body: Record<string, unknown>, args: unknown[], rpc: Rpc, notify?: Notify): Promise<Reply> {
  if (Object.keys(body ?? {}).some((k) => k !== 'fn' && k !== 'args')) return err('リクエストの形式が不正です', 400);
  if (args.length !== 4 || args.some((a) => typeof a !== 'string')) return err('リクエストの形式が不正です', 400);
  const [token, store, date, text0] = args as [string, string, string, string];
  if (!DATE.test(date)) return err(COMMENT_ERRORS.bad);
  const t = text0.trim();
  if (t.length < 1 || t.length > 500 || store.length < 1 || store.length > 100) return err(COMMENT_ERRORS.bad);
  const r: any = await rpc('settle_client_comment_add', { p_token: token, p_store: store, p_date: date, p_body: t });
  const e = statusError(r?.status); if (e) return e;
  try { if (notify && r.id) notify(text(r.id)); } catch { /* 通知の失敗でコメントの保存は止めない */ }
  return ok({ id: text(r.id) });
}
