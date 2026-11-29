import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/server'
import {
  getPaymentProvider,
  WebhookSignatureError,
} from '@/lib/payments/provider'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  try {
    const rawBody = await request.text()

    const event = await getPaymentProvider().handleWebhook({
      rawBody,
      headers: request.headers,
    })

    if (event.status === 'ignored' || !event.externalId) {
      return NextResponse.json({ ok: true, ignored: true })
    }

    const admin = createAdminClient()

    const { data: payment, error: findError } = await admin
      .from('pix_payments')
      .select('id, user_id')
      .eq('syncpay_identifier', event.externalId)
      .single()

    if (findError || !payment) {
      throw new Error('Pagamento não encontrado.')
    }

    const paymentStatus = event.status

    const { error: updateError } = await admin
      .from('pix_payments')
      .update({
        status: paymentStatus,
        updated_at: new Date().toISOString(),
        ...(paymentStatus === 'paid'
          ? { paid_at: new Date().toISOString() }
          : {}),
      })
      .eq('id', payment.id)

    if (updateError) throw updateError

    const { data: latestPayment, error: latestError } = await admin
      .from('pix_payments')
      .select('plan_type')
      .eq('user_id', payment.user_id)
      .eq('status', 'paid')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    if (latestError) throw latestError

    const { error: profileError } = await admin
      .from('profiles')
      .update({
        subscription_active: Boolean(latestPayment),
        plan_type: latestPayment?.plan_type ?? null,
      })
      .eq('id', payment.user_id)

    if (profileError) throw profileError

    return NextResponse.json({ ok: true })
  } catch (err) {
    if (err instanceof WebhookSignatureError) {
      return NextResponse.json(
        { error: 'Assinatura inválida.' },
        { status: 401 }
      )
    }

    console.error('syncpay webhook error:', err)

    return NextResponse.json(
      { error: 'Erro ao processar webhook.' },
      { status: 500 }
    )
  }
}
