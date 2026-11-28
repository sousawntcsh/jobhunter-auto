// Clientes Supabase para o SERVIDOR (Server Components e API Routes).
// - createClient(): atua como o usuário logado (respeita RLS), lendo a sessão dos cookies.
// - createAdminClient(): usa a service role (ignora RLS). Use SÓ em código de servidor confiável.
import { createServerClient, type CookieOptions } from '@supabase/ssr'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { cookies } from 'next/headers'

export function createClient() {
  const cookieStore = cookies()
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll()
        },
        setAll(list: { name: string; value: string; options: CookieOptions }[]) {
          try {
            list.forEach(({ name, value, options }) => cookieStore.set(name, value, options))
          } catch {
            // Chamado de um Server Component (somente leitura): o middleware renova a sessão.
          }
        },
      },
    }
  )
}

export function createAdminClient() {
  return createSupabaseClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!, // TODO: defina no .env.local e na Vercel
    { auth: { persistSession: false, autoRefreshToken: false } }
  )
}
