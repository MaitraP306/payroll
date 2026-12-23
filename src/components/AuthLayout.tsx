import { ArrowUpRight, ShieldCheck } from 'lucide-react'
import type { ReactNode } from 'react'

export default function AuthLayout({ children, eyebrow, title, description }: {
  children: ReactNode; eyebrow: string; title: string; description: string
}) {
  return (
    <main className="auth-shell">
      <aside className="brand-panel">
        <div className="brand-lockup"><span className="brand-mark">n.</span><span>northstar</span></div>
        <div className="brand-copy">
          <span className="overline">A quieter way forward</span>
          <h2>Make room for<br /><em>what matters.</em></h2>
          <p>A focused space for the work ahead. Nothing more, nothing less.</p>
        </div>
        <div className="brand-bottom">
          <div className="trust-note"><ShieldCheck size={16} strokeWidth={1.8} /><span>Your account, protected.</span></div>
          <span className="panel-index">01 <span /> 03</span>
        </div>
        <div className="orbit orbit-one" /><div className="orbit orbit-two" /><div className="orbit-dot" />
      </aside>
      <section className="form-panel">
        <div className="mobile-brand"><span className="brand-mark">n.</span><span>northstar</span></div>
        <div className="form-wrap">
          <div className="form-heading">
            <span className="overline blue-overline">{eyebrow}</span>
            <h1>{title}</h1>
            <p>{description}</p>
          </div>
          {children}
        </div>
        <footer className="form-footer"><span>© {new Date().getFullYear()} Northstar</span><a href="mailto:hello@example.com">Need a hand? <ArrowUpRight size={13} /></a></footer>
      </section>
    </main>
  )
}
