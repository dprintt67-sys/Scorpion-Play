// Cria a cobrança Pix na MisticPay. O preço vem do banco (nunca do navegador).
import { adminDb, corsHeaders, getUser, json, misticPost, PLANS, planPrice, validCpf } from '../_shared/mistic.ts';

const FRIENDLY_CONFIG_ERRORS = ['INVALID_API_CREDENTIAL', 'API_SCOPE_DENIED', 'IP_NOT_ALLOWED', 'API_CREDENTIAL_REQUIRED'];

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Método não permitido.' }, 405);

  try {
    const db = adminDb();
    const user = await getUser(db, req);
    if (!user) return json({ error: 'Entre na sua conta para assinar.', code: 'AUTH_REQUIRED' }, 401);

    let body: any;
    try { body = await req.json(); } catch { return json({ error: 'Pedido inválido.' }, 400); }

    const plan = String(body.plan || '');
    const name = String(body.name || '').trim().slice(0, 100);
    const cpf = String(body.cpf || '').replace(/\D/g, '');
    if (!PLANS[plan]) return json({ error: 'Plano inválido.' }, 400);
    if (name.length < 3 || name.split(/\s+/).length < 2) return json({ error: 'Informe seu nome completo.' }, 400);
    if (!validCpf(cpf)) return json({ error: 'Informe um CPF válido.' }, 400);

    // Limite: no máximo 5 cobranças pendentes nos últimos 10 min por cliente
    const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const { count } = await db.from('payments').select('id', { count: 'exact', head: true })
      .eq('user_id', user.id).eq('status', 'pendente').gte('created_at', since);
    if ((count ?? 0) >= 5) return json({ error: 'Muitas tentativas. Aguarde alguns minutos e tente de novo.' }, 429);

    // Afiliado: vem do cadastro do cliente no banco, não do navegador
    const { data: prof } = await db.from('profiles').select('referred_by').eq('id', user.id).maybeSingle();
    const amount = await planPrice(db, plan);

    const { data: pay, error: insErr } = await db.from('payments').insert({
      user_id: user.id, plan, amount, affiliate_code: (prof as any)?.referred_by || null,
    }).select('id').single();
    if (insErr || !pay) { console.error('insert payment', insErr); return json({ error: 'Não foi possível iniciar o pagamento.' }, 500); }

    const hookToken = Deno.env.get('MISTIC_WEBHOOK_TOKEN');
    const webhook = hookToken
      ? `${Deno.env.get('SUPABASE_URL')}/functions/v1/mistic-webhook?token=${encodeURIComponent(hookToken)}`
      : undefined;

    const r = await misticPost('/transactions/create', {
      amount,
      payerName: name,
      payerDocument: cpf,
      transactionId: pay.id,
      description: `Plano ${PLANS[plan].name} IPTV`,
      ...(webhook ? { projectWebhook: webhook } : {}),
    });

    if (!r.ok) {
      const e: any = r.data || {};
      console.error('MisticPay create falhou', r.status, e.code, e.message, e.requestId);
      await db.from('payments').update({ status: 'falha' }).eq('id', pay.id);
      const config = FRIENDLY_CONFIG_ERRORS.includes(e.code);
      return json({
        error: config
          ? 'Pagamento indisponível no momento. Fale com o suporte.'
          : 'Não foi possível gerar o Pix agora. Tente novamente em instantes.',
        code: e.code || 'GATEWAY_ERROR',
      }, 502);
    }

    const d: any = (r.data as any)?.data ?? r.data;
    const copyPaste = d.copyPaste || '';
    if (!copyPaste && !d.qrCodeBase64 && !d.qrcodeUrl) {
      await db.from('payments').update({ status: 'falha' }).eq('id', pay.id);
      return json({ error: 'A MisticPay não retornou o código Pix.', code: 'EMPTY_RESPONSE' }, 502);
    }

    await db.from('payments').update({
      gateway_id: d.transactionId != null ? String(d.transactionId) : null,
      pix_copy_paste: copyPaste || null,
      pix_qr_base64: d.qrCodeBase64 || null,
      pix_qr_url: d.qrcodeUrl || null,
    }).eq('id', pay.id);

    return json({ paymentId: pay.id, amount, copyPaste, qrCodeBase64: d.qrCodeBase64 || '', qrcodeUrl: d.qrcodeUrl || '' });
  } catch (e) {
    console.error('mistic-checkout', e);
    const missing = String((e as Error)?.message) === 'MISTIC_CREDENTIALS_MISSING';
    return json({ error: missing ? 'Pagamento indisponível no momento. Fale com o suporte.' : 'Erro inesperado. Tente novamente.', code: missing ? 'MISTIC_CREDENTIALS_MISSING' : 'INTERNAL' }, 500);
  }
});
