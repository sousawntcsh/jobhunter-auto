// Interface de pagamento. O resto do app só conhece ESTE arquivo;
// trocar de gateway = escrever outra implementação e mudar getPaymentProvider().
import type { PlanId } from '@/lib/plans'
import { SyncPayProvider } from './syncpay'

export interface CheckoutResult {
  checkoutUrl: string // para onde redirecionar o usuário
  externalId: string // id da cobrança no gateway
}

export interface WebhookEvent {
  status: 'paid' | 'refunded' | 'canceled' | 'ignored'
  userId?: string
  plan?: PlanId
  externalId?: string
}

// rawBody (texto cru) é necessário para validar a assinatura HMAC; headers traz a assinatura.
export interface WebhookPayload {
  rawBody: string
  headers: Headers
}

export class WebhookSignatureError extends Error {
  constructor(message = 'Assinatura do webhook inválida.') {
    super(message)
    this.name = 'WebhookSignatureError'
  }
}

export interface PaymentProvider {
  createCheckout(userId: string, plan: PlanId): Promise<CheckoutResult>
  handleWebhook(payload: WebhookPayload): Promise<WebhookEvent>
}

export function getPaymentProvider(): PaymentProvider {
  return new SyncPayProvider()
}
