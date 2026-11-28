// POST /api/automation/start  body: { keywords }  ->  { job_id }
// Valida login e assinatura NO SERVIDOR (não confie no botão desabilitado do front),
// chama o webhook do n8n e registra a execução em job_runs.
import { NextResponse } from 'next/server'
import { createClient, createAdminClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const fail = (error: string, status: number) => NextResponse.json({ error }, { status })

export async function POST(request: Request) {
  try {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return fail('Faça login para continuar.', 401)

    const body = await request.json().catch(() => ({}))
    const keywords = typeof body.keywords === 'string' ? body.keywords.trim() : ''
    if (keywords.length < 2 || keywords.length > 200) {
      return fail('Digite palavras-chave com 2 a 200 caracteres.', 400)
    }

    const { data: profile } = await supabase
      .from('profiles').select('subscription_active').eq('id', user.id).maybeSingle()
    if (!profile?.subscription_active) return fail('Sua assinatura não está ativa.', 403)

    const { data: resume } = await supabase
      .from('resumes').select('file_url').eq('user_id', user.id)
      .order('uploaded_at', { ascending: false }).limit(1).maybeSingle()
    if (!resume) return fail('Envie seu currículo antes de iniciar a busca.', 400)

    // Bucket privado: gera um link temporário (24h) para o n8n baixar o PDF.
    const { data: signed, error: signError } = await supabase.storage
      .from('resumes').createSignedUrl(resume.file_url, 60 * 60 * 24)
    if (signError || !signed) throw new Error('Falha ao gerar o link do currículo.')

    const n8nUrl = process.env.N8N_WEBHOOK_URL // TODO: URL do nó Webhook do seu workflow
    if (!n8nUrl) return fail('Automação não configurada. Fale com o suporte.', 500)

    const n8nRes = await fetch(n8nUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': process.env.N8N_WEBHOOK_SECRET ?? '', // TODO: mesmo segredo do Header Auth no n8n
      },
      body: JSON.stringify({ user_id: user.id, resume_url: signed.signedUrl, keywords }),
      // Na Vercel Hobby a função tem tempo curto: o n8n deve responder logo (veja o README).
      signal: AbortSignal.timeout(8000),
    })
    if (!n8nRes.ok) {
      console.error('n8n respondeu', n8nRes.status, await n8nRes.text())
      return fail('A automação não respondeu. Tente novamente em instantes.', 502)
    }

    const data = await n8nRes.json().catch(() => null)
    const jobId = data?.job_id ? String(data.job_id) : null
    if (!jobId) return fail('A automação não retornou um job_id.', 502)

    const { error: insertError } = await createAdminClient()
      .from('job_runs')
      .insert({ user_id: user.id, n8n_job_id: jobId, status: 'started', keywords })
    if (insertError) console.error('job_runs insert:', insertError) // a busca já começou; não falha para o usuário

    return NextResponse.json({ job_id: jobId })
  } catch (err) {
    console.error('automation/start error:', err)
    return fail('Erro ao iniciar a busca. Tente novamente.', 500)
  }
}
