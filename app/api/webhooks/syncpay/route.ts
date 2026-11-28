// POST /api/webhooks/syncpay — a SyncPay avisa aqui quando o pagamento muda de status.
// TODO: cadastre esta URL no painel da SyncPay: <NEXT_PUBLIC_APP_URL>/api/webhooks/syncpay
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/server'
import { getPaymentProvider, WebhookSignatureError } from '@/lib/payments/provider'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  try {
    const rawBody = await request.text() // texto cru: necessário para validar a assinatura
    const event = await getPaymentProvider().handleWebhook({ rawBody, headers: request.headers })

    if (event.status === 'ignored' || !event.userId) return NextResponse.json({ ok: true, ignored: true })

    const paid = event.status === 'paid'
    // Service role: o usuário não tem permissão de alterar o próprio subscription_active.
    const { error } = await createAdminClient()
      .from('profiles')
      .update({ subscription_active: paid, plan_type: paid ? event.plan : null })
      .eq('id', event.userId)
    if (error) throw error

    return NextResponse.json({ ok: true })
  } catch (err) {
    if (err instanceof WebhookSignatureError) {
      return NextResponse.json({ error: 'Assinatura inválida.' }, { status: 401 })
    }
    console.error('syncpay webhook error:', err)
    return NextResponse.json({ error: 'Erro ao processar webhook.' }, { status: 500 })
  }
}
