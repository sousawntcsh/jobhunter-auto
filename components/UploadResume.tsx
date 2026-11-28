'use client'
// Upload do currículo (PDF até 5 MB) direto do navegador para o bucket privado "resumes".
// O arquivo vai para <user_id>/<timestamp>.pdf (a policy do bucket exige a pasta do próprio usuário).
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'

const MAX_BYTES = 5 * 1024 * 1024

export default function UploadResume({ userId, hasResume }: { userId: string; hasResume: boolean }) {
  const router = useRouter()
  const [loading, setLoading] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  async function onChange(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.target
    const file = input.files?.[0]
    if (!file) return
    setMsg(null)
    if (file.type !== 'application/pdf') return setMsg({ ok: false, text: 'Envie um arquivo em PDF.' })
    if (file.size > MAX_BYTES) return setMsg({ ok: false, text: 'O PDF deve ter no máximo 5 MB.' })

    setLoading(true)
    try {
      const supabase = createClient()
      const path = `${userId}/${Date.now()}.pdf`
      const { error: uploadError } = await supabase.storage
        .from('resumes').upload(path, file, { contentType: 'application/pdf' })
      if (uploadError) throw uploadError

      // Guardamos o CAMINHO em file_url; o servidor gera o link assinado quando precisar.
      const { error: dbError } = await supabase.from('resumes').insert({ user_id: userId, file_url: path })
      if (dbError) throw dbError

      setMsg({ ok: true, text: 'Currículo enviado.' })
      router.refresh()
    } catch {
      setMsg({ ok: false, text: 'Não foi possível enviar o currículo. Tente novamente.' })
    } finally {
      setLoading(false)
      input.value = ''
    }
  }

  return (
    <div className="mt-3 space-y-3">
      <p className="text-sm text-ink/70">
        {hasResume ? 'Você já enviou um currículo. Envie outro PDF para substituí-lo.' : 'Envie seu currículo em PDF (até 5 MB).'}
      </p>
      <input type="file" accept="application/pdf" onChange={onChange} disabled={loading}
        className="block w-full text-sm file:mr-3 file:rounded-md file:border-0 file:bg-ink file:px-4 file:py-2 file:text-sm file:font-semibold file:text-white" />
      {loading && <p className="text-sm text-ink/60">Enviando...</p>}
      {msg && <p role={msg.ok ? 'status' : 'alert'} className={`text-sm ${msg.ok ? 'text-brand-dark' : 'text-red-700'}`}>{msg.text}</p>}
    </div>
  )
}
