// O site chama esta função a cada poucos segundos para saber se o Pix já foi pago.
// Serve também de rede de segurança caso o webhook atrase ou falhe.
import { adminDb, confirmPayment, corsHeaders, getUser, json, UUID_RE, type Payment } from '../_shared/mistic.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Método não permitido.' }, 405);
  try {
    const db = adminDb();
    const user = await getUser(db, req);
    if (!user) return json({ error: 'Faça login novamente.', code: 'AUTH_REQUIRED' }, 401);

    const body = await req.json().catch(() => ({}));
    const id = String(body?.paymentId || '');
    if (!UUID_RE.test(id)) return json({ error: 'Pagamento inválido.' }, 400);

    const { data: pay } = await db.from('payments')
      .select('id,user_id,plan,amount,status,affiliate_code,gateway_id')
      .eq('id', id).eq('user_id', user.id).maybeSingle();
    if (!pay) return json({ error: 'Pagamento não encontrado.' }, 404);

    const status = await confirmPayment(db, pay as Payment);
    return json({ status });
  } catch (e) {
    console.error('mistic-status', e);
    return json({ status: 'pendente' });   // erro temporário: o site tenta de novo
  }
});
