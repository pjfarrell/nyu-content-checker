import { useEffect, useState } from 'react'
import { Queue } from './Queue.tsx'
import { Pages } from './Pages.tsx'
import { DashboardView } from './Dashboard.tsx'

const TABS = { queue: 'Review queue', pages: 'Pages', dashboard: 'Dashboard' } as const
type Tab = keyof typeof TABS
const fromHash = (): Tab => (location.hash.slice(1).split('/')[0] as Tab) in TABS ? (location.hash.slice(1).split('/')[0] as Tab) : 'queue'

export function App() {
  const [tab, setTab] = useState<Tab>(fromHash)
  useEffect(() => {
    const on = () => setTab(fromHash())
    addEventListener('hashchange', on)
    return () => removeEventListener('hashchange', on)
  }, [])
  return (
    <>
      <header>
        <strong>NYU Content Checker</strong>
        <nav>
          {(Object.keys(TABS) as Tab[]).map(t => (
            <a key={t} href={`#${t}`} className={t === tab ? 'active' : ''}>{TABS[t]}</a>
          ))}
        </nav>
      </header>
      <main>
        {tab === 'queue' && <Queue />}
        {tab === 'pages' && <Pages />}
        {tab === 'dashboard' && <DashboardView />}
      </main>
    </>
  )
}
