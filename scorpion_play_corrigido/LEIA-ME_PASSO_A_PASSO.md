# Scorpion Play: o que você precisa fazer (nessa ordem)

Nomes dos arquivos no seu site: `Scorpion_Play.html`, `Painel_Admin.html`, `Painel_Afiliado.html` (todos na mesma pasta/hospedagem).

## 1. MisticPay: criar a chave de acesso
A chave antiga `ci_`/`cs_` **parou de funcionar em 30/09/2026**. Se o seu amigo usou ela, esse é o motivo do Pix não sair.
1. Painel da MisticPay → **API → Chaves de Acesso → Criar Chave de Acesso** (pede código 2FA).
2. Marque **só** `TRANSACTION_CREATE` e `TRANSACTION_READ`.
3. Copie o `pk_...` e o `sk_...` na hora (o `sk_` só aparece uma vez).
4. Em **API → IPs autorizados**, deixe a lista **vazia** (os IPs do Supabase mudam; com lista preenchida a MisticPay recusa).

## 2. Supabase: criar a tabela de pagamentos
SQL Editor → cole todo o conteúdo de `supabase/migrations/20261203_payments.sql` → Run.

## 3. Supabase: guardar as chaves (secrets)
Invente um texto longo e aleatório para `MISTIC_WEBHOOK_TOKEN` (ex.: rode `openssl rand -hex 32`).
```
supabase link --project-ref plgbxadtnfomfywkanwp
supabase secrets set MISTIC_CLIENT_ID=pk_xxx MISTIC_CLIENT_SECRET=sk_xxx MISTIC_WEBHOOK_TOKEN=seu_texto_aleatorio
```
(ou pelo painel: Edge Functions → Secrets). Opcional: `ALLOWED_ORIGIN=https://seu-dominio.com` para só o seu site poder chamar as funções.
**Nunca** coloque essas chaves em arquivo HTML.

## 4. Supabase: publicar as 3 funções
Copie a pasta `supabase/` para o seu projeto e rode:
```
supabase functions deploy mistic-checkout --no-verify-jwt
supabase functions deploy mistic-status   --no-verify-jwt
supabase functions deploy mistic-webhook  --no-verify-jwt
```
`--no-verify-jwt` é obrigatório (o webhook da MisticPay não manda login, e as funções já validam o cliente por dentro).
Você não precisa cadastrar o webhook no painel da MisticPay: a função manda a URL junto de cada cobrança.

## 5. Subir os 3 HTMLs corrigidos

## 6. Testar de verdade (a MisticPay não tem sandbox)
1. No admin → Configurações, ponha o plano Mensal no **menor valor aceito** (ex.: R$ 1,00) por um momento.
2. No site: crie uma conta, clique em Assinar, gere o Pix e pague com o seu próprio Pix.
3. Esperado em ~5–15 s: a tela vira "Pagamento confirmado!", o cliente aparece ativo no admin com vencimento novo, a venda entra como "Pix MisticPay" e, se veio de link de afiliado, a comissão é creditada.
4. Volte o preço ao normal.
Se algo falhar: Supabase → Edge Functions → Logs. O campo `code` do erro diz o motivo (`API_SCOPE_DENIED` = faltou escopo, `INVALID_API_CREDENTIAL` = chave errada, `IP_NOT_ALLOWED` = lista de IPs).

## 7. Me mande (para eu fechar a parte de segurança)
No SQL Editor, rode e cole aqui o resultado:
```sql
select tablename, policyname, cmd, roles, qual, with_check from pg_policies where schemaname='public' order by tablename;

select proname, pg_get_functiondef(oid) from pg_proc
where pronamespace='public'::regnamespace
  and proname in ('handle_new_user','is_admin','track_click','request_withdrawal','affiliate_update_pix','admin_delete_user','affiliate_statement');

select table_name, column_name, data_type from information_schema.columns
where table_schema='public' and table_name in ('profiles','sales','affiliates','settings') order by 1,2;
```
