// Catálogo de planos, compartilhado entre a tela de planos e o checkout.

export type PlanId = 'normal' | 'premium'

export interface Plan {
  id: PlanId
  name: string
  priceCents: number
  promotionalPriceCents: number
  promotionalWindowHours: number
  priceLabel: string
  dailyEmailLimit: number
  priority: boolean
  features: string[]
}

export const PLANS: Record<PlanId, Plan> = {
  normal: {
    id: 'normal',
    name: 'Normal',
    priceCents: 2000,
    promotionalPriceCents: 1500,
    promotionalWindowHours: 2,
    priceLabel: 'R$ 20,00',
    dailyEmailLimit: 200,
    priority: false,
    features: [
      'Acesso permanente',
      'Até 200 e-mails enviados a cada 24 horas',
      'Envio automático com seu currículo',
      'Filtros personalizados de vagas',
      'Histórico de envios',
    ],
  },

  premium: {
    id: 'premium',
    name: 'Premium',
    priceCents: 3000,
    promotionalPriceCents: 2500,
    promotionalWindowHours: 2,
    priceLabel: 'R$ 30,00',
    dailyEmailLimit: 400,
    priority: true,
    features: [
      'Acesso permanente',
      'Até 400 e-mails enviados a cada 24 horas',
      'Tudo do plano Normal',
      'Prioridade na fila de processamento',
    ],
  },
}

export const isPlanId = (v: unknown): v is PlanId =>
  typeof v === 'string' && Object.prototype.hasOwnProperty.call(PLANS, v)
