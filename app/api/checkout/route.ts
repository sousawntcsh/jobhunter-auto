// POST /api/checkout  body: { plan }  ->  { url }  (link de pagamento da SyncPay)
import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getPaymentProvider } from '@/lib/payments/provider'
import { isPlanId } from '@/lib/plans'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  try {
    const { data: { user } } = await createClient().auth.getUser()
    if (!user) return NextResponse.json({ error: 'Faça login para assinar.' }, { status: 401 })

    const body = await request.json().catch(() => ({}))
    if (!isPlanId(body.plan)) return NextResponse.json({ error: 'Plano inválido.' }, { status: 400 })

    const { checkoutUrl } = await getPaymentProvider().createCheckout(user.id, body.plan)
    return NextResponse.json({ url: checkoutUrl })
  } catch (err) {
    console.error('checkout error:', err)
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Erro ao iniciar o pagamento.' },
      { status: 500 }
    )
  }
}
