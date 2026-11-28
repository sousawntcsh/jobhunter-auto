// Layout raiz: HTML base, idioma pt-BR e estilos globais.
import type { Metadata } from 'next'
import './globals.css'

export const metadata: Metadata = {
  title: 'JobHunter Auto',
  description: 'Encontre vagas sazonais e envie seu currículo automaticamente.',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR">
      <body className="min-h-screen bg-paper font-sans text-ink antialiased">{children}</body>
    </html>
  )
}
