import crypto from 'crypto'
import { PLANS, type PlanId } from '@/lib/plans'
import {
  WebhookSignatureError,
  type CheckoutCustomer,
  type CheckoutResult,
  type PaymentProvider,
  type WebhookEvent,
  type WebhookPayload,
} from './provider'

const API_URL = 'https://api.syncpayments.com.br/api/partner/v1'

let cachedToken: string | null = null
let tokenExpiresAt = 0

async function getAccessToken(): Promise<string> {
  const clientId = process.env.SYNCPAY_CLIENT_ID
  const clientSecret = process.env.SYNCPAY_CLIENT_SECRET

  if (!clientId || !clientSecret) {
    throw new Error('Credenciais da SyncPay não configuradas.')
  }

  if (cachedToken && Date.now() < tokenExpiresAt) {
    return cachedToken
  }

  const response = await fetch(`${API_URL}/auth-token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
    }),
    signal: AbortSignal.timeout(15000),
  })

  const data = await response.json()

  if (!response.ok || !data.access_token) {
    console.error('Erro de autenticação SyncPay:', data)
    throw new Error('Não foi possível autenticar na SyncPay.')
  }

  const accessToken = String(data.access_token)

  cachedToken = accessToken
  tokenExpiresAt =
    Date.now() + (Number(data.expires_in || 3600) - 60) * 1000

  return accessToken
}

export class SyncPayProvider implements PaymentProvider {
  async createCheckout(
    userId: string,
    plan: PlanId,
    customer: CheckoutCustomer
  ): Promise<CheckoutResult> {
    const token = await getAccessToken()

    const response = await fetch(`${API_URL}/cash-in`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        amount: PLANS[plan].priceCents / 100,
        description: `JobHunter Auto - Plano ${PLANS[plan].name}`,
        client: {
          name: customer.name,
          email: customer.email,
          cpf: customer.cpf,
          phone: customer.phone,
        },
      }),
      signal: AbortSignal.timeout(20000),
    })

    const data = await response.json()

    if (!response.ok) {
      console.error('Erro ao criar PIX na SyncPay:', data)
      throw new Error('A SyncPay não conseguiu gerar o PIX. Tente novamente.')
    }

    const pixCode = data.pix_code
    const externalId = data.identifier

    if (!pixCode || !externalId) {
      console.error('Resposta inesperada da SyncPay:', data)
      throw new Error('A SyncPay retornou uma resposta inesperada.')
    }

    return {
      pixCode: String(pixCode),
      externalId: String(externalId),
    }
  }

  async handleWebhook({
    rawBody,
    headers,
  }: WebhookPayload): Promise<WebhookEvent> {
    const secret = process.env.SYNCPAY_WEBHOOK_SECRET

    if (!secret) {
      throw new WebhookSignatureError(
        'Segredo do webhook não configurado.'
      )
    }

    const received = headers.get('x-syncpay-signature')

    if (!received) {
      throw new WebhookSignatureError()
    }

    const signature = received.replace(/^sha256=/i, '')

    const expected = crypto
      .createHmac('sha256', secret)
      .update(rawBody)
      .digest('hex')

    const a = Buffer.from(signature)
    const b = Buffer.from(expected)

    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new WebhookSignatureError()
    }

    let body: any

    try {
      body = JSON.parse(rawBody)
    } catch {
      throw new Error('Payload inválido.')
    }

    const transaction = body.transaction ?? {}
    const status = String(transaction.status ?? '').toLowerCase()

    let mappedStatus: WebhookEvent['status'] = 'ignored'

    if (status === 'completed') {
      mappedStatus = 'paid'
    } else if (status === 'refunded') {
      mappedStatus = 'refunded'
    } else if (
      status === 'canceled' ||
      status === 'cancelled' ||
      status === 'expired'
    ) {
      mappedStatus = 'canceled'
    }

    return {
      status: mappedStatus,
      externalId: transaction.reference_id
        ? String(transaction.reference_id)
        : undefined,
    }
  }
}
