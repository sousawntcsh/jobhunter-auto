'use client'
// Campo de palavras-chave + botão "Iniciar busca". Só habilita com assinatura ativa e currículo enviado.
// (O servidor valida de novo em /api/automation/start; aqui é só experiência de uso.)
import { useState } from 'react'
import { useRouter } from 'next/navigation'

export default function StartSearchButton({ enabled, hasResume }: { enabled: boolean; hasResume: boolean }) {
  const router = useRouter()
  const [keywords, setKeywords] = useState('')
  const [loading, setLoading] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const canStart = enabled && hasResume && keywords.trim().length >= 2 && !loading

  async function start() {
    setLoading(true)
    setMsg(null)
    try {
      const res = await fetch('/api/automation/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keywords }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Erro ao iniciar a busca.')
      setMsg({ ok: true, text: `Busca iniciada. Código de acompanhamento: ${data.job_id}` })
      setKeywords('')
      router.refresh()
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Erro ao iniciar a busca.' })
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="mt-3 space-y-3">
      <input className="input" placeholder="Ex.: garçom, cozinheiro, jardineiro" value={keywords}
        onChange={(e) => setKeywords(e.target.value)} disabled={!enabled || loading} maxLength={200}
        aria-label="Palavras-chave da busca" />
      <button className="btn" onClick={start} disabled={!canStart}>
        {loading ? 'Iniciando...' : 'Iniciar busca'}
      </button>
      {!enabled && <p className="text-sm text-ink/60">Assine um plano para liberar a busca.</p>}
      {enabled && !hasResume && <p className="text-sm text-ink/60">Envie seu currículo para liberar a busca.</p>}
      {msg && <p role={msg.ok ? 'status' : 'alert'} className={`text-sm ${msg.ok ? 'text-brand-dark' : 'text-red-700'}`}>{msg.text}</p>}
    </div>
  )
}
