// Callback do link de confirmação de e-mail do Supabase: troca o code por sessão.
// TODO: no Supabase, adicione <NEXT_PUBLIC_APP_URL>/auth/callback em Auth > URL Configuration > Redirect URLs.
import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url)
  const code = searchParams.get('code')
  if (code) {
    const { error } = await createClient().auth.exchangeCodeForSession(code)
    if (!error) return NextResponse.redirect(`${origin}/dashboard`)
  }
  return NextResponse.redirect(`${origin}/login`)
}
