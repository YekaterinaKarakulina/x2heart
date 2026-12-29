// The app shell: a bar with the pages and the state of the X2 link, and the
// page the location hash names: #/trainer, the trainer screen, #/sensor, the
// sensor page, or #/member, the member's workouts and progress, each with options
// after a ? (#/trainer?club=sever).  An unknown hash shows the trainer screen.
import { useEffect, useState } from 'react'
import { MemberPage } from './pages/member'
import { SensorPage } from './pages/sensor'
import { TrainerPage } from './pages/trainer'
import { useX2, type LinkState } from './x2'

const PAGES = [
  { hash: '#/trainer', title: 'Trainer', page: TrainerPage },
  { hash: '#/sensor', title: 'Sensor', page: SensorPage },
  { hash: '#/member', title: 'Member', page: MemberPage },
]

const LINK_TEXT: Record<LinkState, string> = {
  dialing: 'X2: connecting',
  live: 'X2: online',
  offline: 'X2: offline',
  ended: 'X2: disconnected',
}

function useHash(): string {
  const [hash, setHash] = useState(location.hash)
  useEffect(() => {
    const onHash = () => setHash(location.hash)
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])
  return hash
}

export function App() {
  const hash = useHash()
  const { client, link } = useX2()
  const cur = PAGES.find((p) => p.hash === hash.split('?')[0]) ?? PAGES[0]
  const Page = cur.page
  return (
    <>
      <nav className="bar">
        <span className="brand">x2heart</span>
        {PAGES.map((p) => (
          <a key={p.hash} href={p.hash} className={p === cur ? 'cur' : undefined}>
            {p.title}
          </a>
        ))}
        <span className={`link ${link}`}>{LINK_TEXT[link]}</span>
      </nav>
      <main>
        <Page client={client} link={link} />
      </main>
    </>
  )
}
