// Implementação da SyncPay. ATENÇÃO: a API real NÃO foi inventada aqui.
// Tudo marcado com "TODO" precisa ser conferido na documentação oficial da SyncPay.
import crypto from 'crypto'
import { PLANS, isPlanId, type PlanId } from '@/lib/plans'
import {
  WebhookSignatureError,
  type CheckoutResult,
  type PaymentProvider,
  type WebhookEvent,
  type WebhookPayload,
} from './provider'

// TODO: confirmar o nome do cabeçalho da assinatura enviado pela SyncPay.
const SIGNATURE_HEADER = 'x-syncpay-signature'

export class SyncPayProvider implements PaymentProvider {
  async createCheckout(userId: string, plan: PlanId): Promise<CheckoutResult> {
    const apiUrl = process.env.SYNCPAY_API_URL // TODO: URL base real (sandbox/produção)
    const apiKey = process.env.SYNCPAY_API_KEY // TODO: chave real
    const appUrl = process.env.NEXT_PUBLIC_APP_URL
    if (!apiUrl || !apiKey) throw new Error('SyncPay não configurada (SYNCPAY_API_URL / SYNCPAY_API_KEY).')

    const res = await fetch(`${apiUrl}/TODO-endpoint-de-criar-cobranca`, {
      // TODO: substituir pelo endpoint e método reais
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`, // TODO: confirmar o esquema de autenticação (Bearer? header próprio?)
      },
      // TODO: ajustar nomes dos campos e unidade do valor (centavos ou reais?) ao formato oficial.
      body: JSON.stringify({
        amount: PLANS[plan].priceCents,
        description: `JobHunter Auto - plano ${PLANS[plan].name}`,
        external_reference: `${userId}:${plan}`, // devolvido no webhook; é como identificamos o usuário
        callback_url: `${appUrl}/api/webhooks/syncpay`,
        return_url: `${appUrl}/dashboard?checkout=success`,
      }),
      signal: AbortSignal.timeout(8000),
    })

    if (!res.ok) {
      console.error('SyncPay createCheckout falhou:', res.status, await res.text())
      throw new Error('Não foi possível criar o pagamento. Tente novamente.')
    }

    const data = await res.json()
    // TODO: ajustar os caminhos dos campos da resposta (link de pagamento / id da cobrança).
    const checkoutUrl: string | undefined = data.checkout_url ?? data.payment_url
    const externalId: string | undefined = data.id
    if (!checkoutUrl || !externalId) throw new Error('Resposta inesperada da SyncPay.')
    return { checkoutUrl, externalId }
  }

  async handleWebhook({ rawBody, headers }: WebhookPayload): Promise<WebhookEvent> {
    // 1) Validar assinatura. Falha FECHADA: sem segredo configurado, nada é aceito.
    const secret = process.env.SYNCPAY_WEBHOOK_SECRET // TODO: segredo real
    if (!secret) throw new WebhookSignatureError('SYNCPAY_WEBHOOK_SECRET não configurado.')

    const received = headers.get(SIGNATURE_HEADER)
    // TODO: confirmar algoritmo/codificação (HMAC-SHA256 em hex? base64? timestamp no payload?).
    const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex')
    if (!received || !safeEqual(received, expected)) throw new WebhookSignatureError()

    // 2) Interpretar o payload.
    const body = JSON.parse(rawBody)
    // TODO: ajustar os nomes dos campos de status e referência ao formato oficial.
    const status = mapStatus(String(body.status ?? ''))
    const [userId, plan] = String(body.external_reference ?? '').split(':')
    if (status === 'ignored' || !userId || !isPlanId(plan)) return { status: 'ignored' }

    return { status, userId, plan, externalId: body.id ? String(body.id) : undefined }
  }
}

function mapStatus(raw: string): WebhookEvent['status'] {
  // TODO: mapear os status reais da SyncPay.
  switch (raw.toLowerCase()) {
    case 'paid':
    case 'approved':
    case 'completed':
      return 'paid'
    case 'refunded':
      return 'refunded'
    case 'canceled':
    case 'cancelled':
    case 'expired':
      return 'canceled'
    default:
      return 'ignored'
  }
}

function safeEqual(a: string, b: string) {
  const ba = Buffer.from(a)
  const bb = Buffer.from(b)
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb)
}
