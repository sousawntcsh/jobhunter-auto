import { NextResponse } from 'next/server'
import {
  createClient,
  createAdminClient,
} from '@/lib/supabase/server'
import { getPaymentProvider } from '@/lib/payments/provider'
import { isPlanId, PLANS } from '@/lib/plans'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  try {
    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()

    if (!user) {
      return NextResponse.json(
        { error: 'Faça login para continuar.' },
        { status: 401 }
      )
    }

    const body = await request.json().catch(() => ({}))

    const selectedPlan = body.plan

    if (!isPlanId(selectedPlan)) {
      return NextResponse.json(
        { error: 'Plano inválido.' },
        { status: 400 }
      )
    }

    const name = String(body.name ?? '').trim()
    const cpf = String(body.cpf ?? '').replace(/\D/g, '')
    const phone = String(body.phone ?? '').replace(/\D/g, '')
    const email = user.email

    if (
      !name ||
      name.length < 3 ||
      cpf.length !== 11 ||
      !phone ||
      ![10, 11].includes(phone.length) ||
      !email
    ) {
      return NextResponse.json(
        { error: 'Confira seu nome, CPF e telefone.' },
        { status: 400 }
      )
    }

    const payment = await getPaymentProvider().createCheckout(
      user.id,
      selectedPlan,
      {
        name,
        cpf,
        phone,
        email,
      }
    )

    const { error } = await createAdminClient()
      .from('pix_payments')
      .insert({
        user_id: user.id,
        plan_type: selectedPlan,
        amount_cents: PLANS[selectedPlan].priceCents,
        syncpay_identifier: payment.externalId,
        pix_code: payment.pixCode,
        status: 'pending',
      })

    if (error) {
      console.error('Erro ao salvar pagamento:', error)

      throw new Error(
        'A cobrança foi criada, mas não foi possível registrá-la. Entre em contato com o suporte.'
      )
    }

    return NextResponse.json({
      pix_code: payment.pixCode,
      identifier: payment.externalId,
    })
  } catch (err) {
    console.error('checkout error:', err)

    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : 'Erro ao iniciar o pagamento.',
      },
      { status: 500 }
    )
  }
}
