-- 戻し: コメント機能を外す（コメントの内容も消えます。必要なら先に取り出す）
begin;
drop function if exists public.dep_comment_resolve(uuid, boolean);
drop function if exists public.dep_comment_reply(uuid, text);
drop function if exists public.dep_comment_list(boolean, int);
drop function if exists public.settle_client_comments(text, text);
drop function if exists public.settle_client_comment_add(text, text, date, text);
drop function if exists public.settle_client_dep_ctx(text);
drop table if exists public.settle_deposit_comments;
commit;
