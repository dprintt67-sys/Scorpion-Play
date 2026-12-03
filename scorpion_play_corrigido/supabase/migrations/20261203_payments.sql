-- Pagamentos Pix (MisticPay). Rode inteiro no Supabase > SQL Editor.
-- Pode rodar mais de uma vez sem problema.

create table if not exists public.payments (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid references auth.users(id) on delete set null,
  plan            text not null check (plan in ('mensal','trimestral','anual')),
  amount          numeric(10,2) not null check (amount > 0),
  status          text not null default 'pendente' check (status in ('pendente','pago','falha','devolvido')),
  affiliate_code  text,
  gateway_id      text,
  pix_copy_paste  text,
  pix_qr_base64   text,
  pix_qr_url      text,
  created_at      timestamptz not null default now(),
  paid_at         timestamptz
);

create index if not exists payments_user_idx    on public.payments (user_id, created_at desc);
create index if not exists payments_gateway_idx on public.payments (gateway_id);

alter table public.payments enable row level security;

-- Cliente só enxerga os próprios pagamentos. Ninguém escreve pelo navegador: só as funções (service_role).
drop policy if exists payments_select_own on public.payments;
create policy payments_select_own on public.payments for select to authenticated using (user_id = auth.uid());

do $$
begin
  if to_regprocedure('public.is_admin()') is not null then
    execute 'drop policy if exists payments_select_admin on public.payments';
    execute 'create policy payments_select_admin on public.payments for select to authenticated using (public.is_admin())';
  end if;
end $$;

revoke all on public.payments from anon;
revoke insert, update, delete on public.payments from authenticated;

-- Ativa o plano, registra a venda e credita o afiliado. Idempotente: pagamento já 'pago' não repete.
create or replace function public.apply_paid_payment(p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  pay   public.payments%rowtype;
  prof  public.profiles%rowtype;
  aff   public.affiliates%rowtype;
  days  int;
  base  timestamptz;
  rate  numeric;
  dflt  numeric;
begin
  select * into pay from public.payments where id = p_id for update;
  if not found or pay.status = 'pago' then return false; end if;

  update public.payments set status = 'pago', paid_at = now() where id = p_id;

  days := case pay.plan when 'mensal' then 30 when 'trimestral' then 90 else 365 end;

  select * into prof from public.profiles where id = pay.user_id for update;
  if found then
    base := greatest(now(), coalesce(prof.expires_at, now()));
    update public.profiles
       set plan = pay.plan, expires_at = base + make_interval(days => days)
     where id = prof.id;
  end if;

  insert into public.sales (id, user_id, user_name, plan, amount, method, affiliate_code, date)
  values (gen_random_uuid(), pay.user_id, prof.name, pay.plan, pay.amount, 'Pix MisticPay', pay.affiliate_code, now());

  if pay.affiliate_code is not null then
    select * into aff from public.affiliates where lower(code) = lower(pay.affiliate_code) limit 1;
    if found then
      select nullif(data->>'commission','')::numeric into dflt from public.settings where id = 1;
      rate := coalesce(aff.commission, dflt, 20);
      update public.affiliates
         set sales   = coalesce(sales, 0) + 1,
             balance = round(coalesce(balance, 0) + pay.amount * rate / 100, 2)
       where id = aff.id;
    end if;
  end if;

  return true;
end $$;

revoke all on function public.apply_paid_payment(uuid) from public, anon, authenticated;
grant execute on function public.apply_paid_payment(uuid) to service_role;
