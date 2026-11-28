'use client'
// Cartão de plano. "Assinar" chama /api/checkout e redireciona para o checkout da SyncPay.
import { useState } from 'react'
import type { PlanId } from '@/lib/plans'

interface Props {
  id: PlanId
  name: string
  priceLabel: string
  features: string[]
}

export default function PlanCard({ id, name, priceLabel, features }: Props) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function subscribe() {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plan: id }),
      })
      const data = await res.json()
      if (!res.ok || !data.url) throw new Error(data.error ?? 'Erro ao iniciar o pagamento.')
      window.location.href = data.url
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao iniciar o pagamento.')
      setLoading(false)
    }
  }

  return (
    <div className="panel flex flex-col">
      <h2 className="text-lg font-semibold">{name}</h2>
      <p className="mt-1 text-2xl font-bold">{priceLabel}</p>
      <ul className="mt-4 flex-1 space-y-1.5 text-sm text-ink/80">
        {features.map((f) => <li key={f}>{f}</li>)}
      </ul>
      {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
      <button className="btn mt-5" onClick={subscribe} disabled={loading}>
        {loading ? 'Abrindo pagamento...' : 'Assinar'}
      </button>
    </div>
  )
}
