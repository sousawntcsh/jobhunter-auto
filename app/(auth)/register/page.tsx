'use client'
// Tela de cadastro (Supabase Auth). Se a confirmação por e-mail estiver ligada, avisa o usuário.
import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'

export default function RegisterPage() {
  const router = useRouter()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    if (password.length < 8) return setError('A senha precisa ter pelo menos 8 caracteres.')
    setLoading(true)
    try {
      const { data, error } = await createClient().auth.signUp({
        email,
        password,
        options: { emailRedirectTo: `${window.location.origin}/auth/callback` },
      })
      if (error) throw error
      if (data.session) {
        router.push('/dashboard')
        router.refresh()
      } else {
        setNotice('Enviamos um link de confirmação para o seu e-mail. Abra-o para ativar a conta.')
      }
    } catch {
      setError('Não foi possível criar a conta. Verifique o e-mail ou tente entrar se já tem cadastro.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center px-6">
      <h1 className="text-2xl font-bold">Criar conta</h1>
      <form onSubmit={onSubmit} className="mt-6 space-y-4">
        <input className="input" type="email" required autoComplete="email" placeholder="E-mail"
          value={email} onChange={(e) => setEmail(e.target.value)} />
        <input className="input" type="password" required autoComplete="new-password" placeholder="Senha (mínimo 8 caracteres)"
          value={password} onChange={(e) => setPassword(e.target.value)} />
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        {notice && <p role="status" className="text-sm text-brand-dark">{notice}</p>}
        <button className="btn w-full" disabled={loading}>{loading ? 'Criando...' : 'Criar conta'}</button>
      </form>
      <p className="mt-6 text-sm text-ink/70">
        Já tem conta? <Link href="/login" className="font-semibold text-brand underline">Entrar</Link>
      </p>
    </main>
  )
}
