# JobHunter Auto

SaaS que busca vagas no Seasonal Jobs e envia seu currículo aos contratantes.
Next.js 14 (App Router) + Supabase + SyncPay + n8n.

## Rodar localmente

1. `npm install`
2. Crie um projeto em https://supabase.com e rode `supabase/schema.sql` no SQL Editor (cria tabelas, RLS e o bucket privado `resumes`).
3. No Supabase, em Auth > URL Configuration, defina Site URL `http://localhost:3000` e adicione `http://localhost:3000/auth/callback` em Redirect URLs. Para testar rápido, você pode desligar "Confirm email" em Auth > Providers > Email.
4. `cp .env.example .env.local` e preencha (Supabase em Project Settings > API).
5. `npm run dev` e abra http://localhost:3000

## Deploy na Vercel

1. Suba o projeto para um repositório no GitHub.
2. Na Vercel: Add New > Project > importe o repositório (framework Next.js é detectado sozinho).
3. Em Settings > Environment Variables, cadastre TODAS as variáveis do `.env.example`, com `NEXT_PUBLIC_APP_URL` apontando para a URL de produção.
4. Faça o deploy. Depois, atualize no Supabase o Site URL e o Redirect URL (`/auth/callback`) com o domínio de produção.
5. Cadastre na SyncPay o webhook `https://SEU-DOMINIO/api/webhooks/syncpay`.

## Contrato com o n8n

O app envia `POST N8N_WEBHOOK_URL` com o cabeçalho `x-webhook-secret` e o corpo:

```json
{ "user_id": "uuid", "resume_url": "https://...signed-url (válida por 24h)", "keywords": "garçom" }
