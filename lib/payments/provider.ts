import type { PlanId } from '@/lib/plans'
import { SyncPayProvider } from './syncpay'

export interface CheckoutCustomer {
  name: string
  cpf: string
  email: string
  phone: string
}

export interface CheckoutResult {
  pixCode: string
  externalId: string
}

export interface WebhookEvent {
  status: 'paid' | 'refunded' | 'canceled' | 'ignored'
  userId?: string
  plan?: PlanId
  externalId?: string
}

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
  createCheckout(
    userId: string,
    plan: PlanId,
    customer: CheckoutCustomer
  ): Promise<CheckoutResult>

  handleWebhook(payload: WebhookPayload): Promise<WebhookEvent>
}

export function getPaymentProvider(): PaymentProvider {
  return new SyncPayProvider()
}
