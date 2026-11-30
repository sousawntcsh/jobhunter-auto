
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import UploadResume from '@/components/UploadResume'
import StartSearchButton from '@/components/StartSearchButton'

export const dynamic = 'force-dynamic'

export default async function DashboardPage() {
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const [{ data: profile }, { data: resume }, { data: runs }] = await Promise.all([
    supabase.from('profiles').select('subscription_active, plan_type').eq('id', user.id).maybeSingle(),
    supabase.from('resumes').select('uploaded_at').eq('user_id', user.id)
      .order('uploaded_at', { ascending: false }).limit(1).maybeSingle(),
    supabase.from('job_runs').select('id, n8n_job_id, status, keywords, created_at').eq('user_id', user.id)
      .order('created_at', { ascending: false }).limit(5),
  ])

  const active = profile?.subscription_active === true

  return (
    <main className="mx-auto max-w-2xl space-y-6 px-6 py-10">
      <header className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">Painel</h1>
          <p className="text-sm text-ink/60">{user.email}</p>
        </div>
        <form action="/auth/signout" method="post">
          <button className="btn-ghost">Sair</button>
        </form>
      </header>

      {!active && (
        <section className="panel border-brand/40">
          <p className="font-semibold">Sua assinatura não está ativa.</p>
          <p className="mt-1 text-sm text-ink/70">Assine um plano para liberar a busca automática de vagas.</p>
          <Link href="/dashboard/plans" className="btn mt-4">Ver planos</Link>
        </section>
      )}

      <section className="panel">
        <h2 className="text-lg font-semibold">1. Seu currículo</h2>
        <UploadResume userId={user.id} hasResume={!!resume} />
      </section>

      <section className="panel">
        <h2 className="text-lg font-semibold">2. Busca de vagas</h2>
        <StartSearchButton enabled={active} hasResume={!!resume} />
      </section>

      <section className="panel">
        <h2 className="text-lg font-semibold">3. Configurações da automação</h2>
        <p className="mt-1 text-sm text-ink/70">
          Configure seu Gmail, preferências de vagas e controle os envios.
        </p>
        <Link href="/api/jobhunter/painel" className="btn mt-4">
          Configurar automação
        </Link>
      </section>

      {runs && runs.length > 0 && (
        <section className="panel">
          <h2 className="text-lg font-semibold">Últimas buscas</h2>
          <ul className="mt-3 divide-y divide-line text-sm">
            {runs.map((r) => (
              <li key={r.id} className="flex justify-between gap-4 py-2">
                <span className="truncate">{r.keywords}</span>
                <span className="shrink-0 text-ink/60">
                  {r.status}, {new Date(r.created_at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  )
}
