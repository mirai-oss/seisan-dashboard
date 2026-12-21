-- 発行前の確認用: 社内情報管理の法人の「名前と登録番号」だけを返す関数（読み取りのみ）。登録番号は公開情報。誰でも呼べないよう、サーバー(service_role)だけに許可。
create or replace function public.settle_party_owners() returns table(name text, invoice_number text)
language sql stable security definer set search_path = ''
as $$ select c.name::text, c.invoice_number::text from info.corporations c where coalesce(c.invoice_number,'') <> '' $$;
revoke all on function public.settle_party_owners() from public, anon, authenticated;
grant execute on function public.settle_party_owners() to service_role;
