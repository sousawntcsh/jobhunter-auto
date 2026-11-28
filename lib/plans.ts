// Catálogo de planos, compartilhado entre a tela de planos (UI) e o checkout (servidor).
// TODO: ajuste nomes, preços (em centavos) e benefícios.
export type PlanId = 'monthly' | 'quarterly'

export interface Plan {
  id: PlanId
  name: string
  priceCents: number
  priceLabel: string
  features: string[]
}

export const PLANS: Record<PlanId, Plan> = {
  monthly: {
    id: 'monthly',
    name: 'Mensal',
    priceCents: 4990,
    priceLabel: 'R$ 49,90 por mês',
    features: ['Buscas de vagas ilimitadas', 'Envio automático com seu currículo', 'Cancele quando quiser'],
  },
  quarterly: {
    id: 'quarterly',
    name: 'Trimestral',
    priceCents: 11990,
    priceLabel: 'R$ 119,90 a cada 3 meses',
    features: ['Tudo do plano mensal', 'Economia de 20%', 'Prioridade na fila de buscas'],
  },
}

export const isPlanId = (v: unknown): v is PlanId => typeof v === 'string' && v in PLANS
