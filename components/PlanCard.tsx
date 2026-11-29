'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import type { PlanId } from '@/lib/plans'

interface Props {
  id: PlanId
  name: string
  priceLabel: string
  features: string[]
}

export default function PlanCard({ id, name, priceLabel, features }: Props) {
  const router = useRouter()
  const [loading, setLoading] = useState(false)

  function subscribe() {
    setLoading(true)
    router.push(`/dashboard/plans/checkout?plan=${id}`)
  }

  return (
    <div className="panel flex flex-col">
      <h2 className="text-lg font-semibold">{name}</h2>
      <p className="mt-1 text-2xl font-bold">{priceLabel}</p>

      <ul className="mt-4 flex-1 space-y-1.5 text-sm text-ink/80">
        {features.map((f) => (
          <li key={f}>{f}</li>
        ))}
      </ul>

      <button
        className="btn mt-5"
        onClick={subscribe}
        disabled={loading}
      >
        {loading ? 'Abrindo...' : 'Assinar'}
      </button>
    </div>
  )
}
