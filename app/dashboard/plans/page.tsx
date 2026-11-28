// Tela de planos (Server Component). O clique em "Assinar" é tratado pelo PlanCard (Client Component).
import Link from 'next/link'
import PlanCard from '@/components/PlanCard'
import { PLANS } from '@/lib/plans'

export default function PlansPage() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-10">
      <Link href="/dashboard" className="text-sm text-brand underline">Voltar ao painel</Link>
      <h1 className="mt-4 text-2xl font-bold">Escolha seu plano</h1>
      <p className="mt-1 text-ink/70">O pagamento é feito na página segura da SyncPay (Pix ou cartão).</p>
      <div className="mt-8 grid gap-4 sm:grid-cols-2">
        {Object.values(PLANS).map((p) => (
          <PlanCard key={p.id} id={p.id} name={p.name} priceLabel={p.priceLabel} features={p.features} />
        ))}
      </div>
    </main>
  )
}
