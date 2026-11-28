// Landing page (Server Component). TODO: troque textos e nome do produto.
import Link from 'next/link'

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center px-6 py-16">
      <h1 className="text-4xl font-bold leading-tight sm:text-5xl">
        Seu currículo chega aos contratantes antes de você terminar o café.
      </h1>
      <p className="mt-5 max-w-xl text-lg text-ink/70">
        O JobHunter Auto procura vagas sazonais pelas palavras-chave que você escolher e envia seu
        currículo em PDF para cada contratante, sem você abrir um e-mail.
      </p>
      <ol className="mt-8 space-y-2 text-ink/80">
        <li>1. Crie sua conta e envie seu currículo.</li>
        <li>2. Assine um plano.</li>
        <li>3. Digite o tipo de vaga que procura e inicie a busca.</li>
      </ol>
      <div className="mt-10 flex flex-wrap gap-3">
        <Link href="/register" className="btn">Criar conta</Link>
        <Link href="/login" className="btn-ghost">Já tenho conta</Link>
      </div>
    </main>
  )
}
