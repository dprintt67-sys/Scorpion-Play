// Recebe o aviso da MisticPay. O corpo NÃO é assinado, então ele só serve para saber qual
// pagamento olhar; quem confirma é a consulta à API (confirmPayment).
import { adminDb, confirmPayment, json, UUID_RE, type Payment } from '../_shared/mistic.ts';

function sameToken(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'Método não permitido.' }, 405);

  const expected = Deno.env.get('MISTIC_WEBHOOK_TOKEN') || '';
  const given = new URL(req.url).searchParams.get('token') || '';
  if (!expected || !sameToken(given, expected)) return json({ error: 'unauthorized' }, 401);

  let body: any;
  try { body = await req.json(); } catch { return json({ ok: true }); }

  const tid = String(body?.transactionId ?? '');
  if (!tid) return json({ ok: true });

  const db = adminDb();
  const q = db.from('payments').select('id,user_id,plan,amount,status,affiliate_code,gateway_id');
  const { data: pay } = await (UUID_RE.test(tid) ? q.eq('id', tid) : q.eq('gateway_id', tid)).maybeSingle();
  if (!pay) { console.warn('webhook de transação desconhecida', tid); return json({ ok: true }); }

  try {
    const status = String(body?.status || '').toUpperCase();
    if ((status === 'DEVOLVIDO' || status === 'DEVOLVIDO_PARCIAL') && body?.refund?.status !== 'RECUSADO') {
      // Só marca. Tirar o acesso do cliente é decisão do admin.
      await db.from('payments').update({ status: 'devolvido' }).eq('id', pay.id).eq('status', 'pago');
      return json({ ok: true });
    }
    await confirmPayment(db, pay as Payment);
    return json({ ok: true });
  } catch (e) {
    console.error('mistic-webhook', e);
    return json({ error: 'internal' }, 500);   // a MisticPay pode tentar de novo
  }
});
