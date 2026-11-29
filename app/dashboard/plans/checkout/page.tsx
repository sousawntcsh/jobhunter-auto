'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import type { PlanId } from '@/lib/plans'
import { PLANS, isPlanId } from '@/lib/plans'

export default function CheckoutPage() {
  const [plan, setPlan] = useState<PlanId | null>(null)
  const [name, setName] = useState('')
  const [cpf, setCpf] = useState('')
  const [phone, setPhone] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [pixCode, setPixCode] = useState('')

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const selectedPlan = params.get('plan')

    if (isPlanId(selectedPlan)) {
      setPlan(selectedPlan)
    }
  }, [])

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setError('')
    setPixCode('')
    setLoading(true)

    try {
      const response = await fetch('/api/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          plan,
          name,
          cpf: cpf.replace(/\D/g, ''),
          phone: phone.replace(/\D/g, ''),
        }),
      })

      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.error || 'Não foi possível gerar o PIX.')
      }

      if (!data.pix_code) {
        throw new Error('A resposta do pagamento não contém o código PIX.')
      }

      setPixCode(data.pix_code)
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Erro ao iniciar o pagamento.'
      )
    } finally {
      setLoading(false)
    }
  }

  if (!plan) {
    return (
      <main className="mx-auto max-w-lg px-6 py-10">
        <p>Plano inválido ou não selecionado.</p>
        <Link href="/dashboard/plans" className="text-brand underline">
          Voltar aos planos
        </Link>
      </main>
    )
  }

  const selectedPlan = PLANS[plan]

  return (
    <main className="mx-auto max-w-lg px-6 py-10">
      <Link
        href="/dashboard/plans"
        className="text-sm text-brand underline"
      >
        Voltar aos planos
      </Link>

      <h1 className="mt-5 text-2xl font-bold">
        Finalizar assinatura
      </h1>

      <div className="panel mt-5">
        <h2 className="text-lg font-semibold">
          Plano {selectedPlan.name}
        </h2>

        <p className="mt-1 text-xl font-bold">
          {selectedPlan.priceLabel}
        </p>
      </div>

      {!pixCode ? (
        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div>
            <label className="mb-1 block text-sm font-medium">
              Nome completo
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              minLength={3}
              autoComplete="name"
              className="w-full rounded-lg border border-gray-300 p-3"
              placeholder="Seu nome completo"
            />
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium">
              CPF
            </label>
            <input
              type="text"
              value={cpf}
              onChange={(e) => setCpf(e.target.value)}
              required
              maxLength={14}
              autoComplete="off"
              className="w-full rounded-lg border border-gray-300 p-3"
              placeholder="000.000.000-00"
            />
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium">
              Telefone com DDD
            </label>
            <input
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              required
              maxLength={15}
              autoComplete="tel"
              className="w-full rounded-lg border border-gray-300 p-3"
              placeholder="(11) 99999-9999"
            />
          </div>

          {error && (
            <p role="alert" className="text-sm text-red-600">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={loading}
            className="btn w-full"
          >
            {loading ? 'Gerando PIX...' : 'Gerar pagamento PIX'}
          </button>
        </form>
      ) : (
        <div className="panel mt-6">
          <h2 className="text-lg font-bold">
            PIX gerado!
          </h2>

          <p className="mt-2 text-sm">
            Copie o código abaixo para realizar o pagamento:
          </p>

          <textarea
            readOnly
            value={pixCode}
            className="mt-3 w-full rounded-lg border border-gray-300 p-3 text-sm"
            rows={5}
          />

          <button
            type="button"
            className="btn mt-3 w-full"
            onClick={() => navigator.clipboard.writeText(pixCode)}
          >
            Copiar código PIX
          </button>
        </div>
      )}
    </main>
  )
}
