// Utilidades compartilhadas das funções da MisticPay.
// Docs oficiais: https://docs.misticpay.com  (API v1, base https://api.misticpay.com/api)
import { createClient } from 'npm:@supabase/supabase-js@2';

export const MISTIC_BASE = 'https://api.misticpay.com/api';

// Preço de segurança caso o admin ainda não tenha definido preços em "Configurações".
// Mantenha igual ao que está no site (config.plans).
export const PLANS: Record<string, { name: string; fallback: number }> = {
  mensal: { name: 'Mensal', fallback: 19.9 },
  trimestral: { name: 'Trimestral', fallback: 54.9 },
  anual: { name: 'Anual', fallback: 189.9 },
};

const ORIGIN = Deno.env.get('ALLOWED_ORIGIN') || '*';
export const corsHeaders = {
  'Access-Control-Allow-Origin': ORIGIN,
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Vary': 'Origin',
};

export function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

// Cliente com poder total (ignora RLS). SÓ roda aqui no servidor.
export function adminDb() {
  return createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

// Descobre quem é o cliente logado a partir do token enviado pelo site.
export async function getUser(db: ReturnType<typeof adminDb>, req: Request) {
  const h = req.headers.get('Authorization') || '';
  const token = h.replace(/^Bearer\s+/i, '').trim();
  if (!token) return null;
  const { data, error } = await db.auth.getUser(token);
  if (error || !data?.user) return null;
  return data.user;
}

function basicAuth() {
  const id = Deno.env.get('MISTIC_CLIENT_ID');
  const secret = Deno.env.get('MISTIC_CLIENT_SECRET');
  if (!id || !secret) throw new Error('MISTIC_CREDENTIALS_MISSING');
  return 'Basic ' + btoa(`${id}:${secret}`);
}

export async function misticPost(path: string, body: unknown) {
  const res = await fetch(MISTIC_BASE + path, {
    method: 'POST',
    headers: { Authorization: basicAuth(), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

export async function planPrice(db: ReturnType<typeof adminDb>, plan: string): Promise<number> {
  const { data } = await db.from('settings').select('data').eq('id', 1).maybeSingle();
  const p = Number((data as any)?.data?.prices?.[plan]);
  return p > 0 ? Math.round(p * 100) / 100 : PLANS[plan].fallback;
}

export function validCpf(value: string): boolean {
  const cpf = String(value || '').replace(/\D/g, '');
  if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += Number(cpf[i]) * (10 - i);
  let d1 = (sum * 10) % 11; if (d1 === 10) d1 = 0;
  if (d1 !== Number(cpf[9])) return false;
  sum = 0;
  for (let j = 0; j < 10; j++) sum += Number(cpf[j]) * (11 - j);
  let d2 = (sum * 10) % 11; if (d2 === 10) d2 = 0;
  return d2 === Number(cpf[10]);
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Payment = {
  id: string; user_id: string | null; plan: string; amount: number; status: string;
  affiliate_code: string | null; gateway_id: string | null;
};

/**
 * Confirma um pagamento PENDENTE perguntando direto à MisticPay (o webhook deles NÃO é assinado,
 * então nunca confiamos no que ele diz: ele só serve de gatilho).
 * Se estiver pago e o valor bater, ativa o plano (SQL apply_paid_payment, idempotente).
 */
export async function confirmPayment(db: ReturnType<typeof adminDb>, pay: Payment): Promise<string> {
  if (pay.status !== 'pendente') return pay.status;

  let r = await misticPost('/transactions/check', { transactionId: pay.id });
  if (!r.ok && pay.gateway_id) r = await misticPost('/transactions/check', { transactionId: pay.gateway_id });
  if (!r.ok) {
    console.error('check falhou', r.status, JSON.stringify(r.data));
    return 'pendente';
  }

  const tx = (r.data as any)?.transaction ?? (r.data as any)?.data ?? {};
  const state = String(tx.transactionState || '').toUpperCase();

  if (state === 'COMPLETO') {
    if (tx.transactionType && String(tx.transactionType).toUpperCase() !== 'DEPOSITO') return 'pendente';
    // A doc mostra valores ora em reais, ora em centavos: aceitamos as duas formas (com ou sem taxa).
    const v = Number(tx.value), fee = Number(tx.fee) || 0;
    const cands = [v, v / 100, v + fee, (v + fee) / 100];
    const okValue = cands.some((c) => Math.abs(c - pay.amount) < 0.011);
    if (!okValue) {
      console.error('valor nao confere', { esperado: pay.amount, recebido: tx.value, fee: tx.fee, id: pay.id });
      return 'pendente';
    }
    const { error } = await db.rpc('apply_paid_payment', { p_id: pay.id });
    if (error) {
      console.error('apply_paid_payment falhou', error);
      throw new Error('APPLY_FAILED');
    }
    return 'pago';
  }

  if (state === 'FALHA' || state === 'CANCELADO') {
    await db.from('payments').update({ status: 'falha' }).eq('id', pay.id).eq('status', 'pendente');
    return 'falha';
  }
  return 'pendente';
}
