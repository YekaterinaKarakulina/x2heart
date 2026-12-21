// The PWA's link to X2: one Client for the whole app, which dials the gateway
// on the page's own origin and reports the state of its link.
import { useEffect, useState } from 'react'
import { Client } from '../lib_x2cli/client'

// The gateway at /.well-known/x2 of the page's origin, which the dev server or
// the nginx of deploy/ relays.
export function SameOriginGw(): string {
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/.well-known/x2`
}

// The state of the link: dialing before the first login, live after a login,
// offline after a lost connection while the Client dials again, ended when the
// Client gave up for good.
export type LinkState = 'dialing' | 'live' | 'offline' | 'ended'

// What the app shell gives each page: the Client and the state of its link.
export type PageProps = { client: Client | null; link: LinkState }

// Run one Client on the same-origin gateway while the calling component is
// mounted, and return it with the state of its link.  It logs in with the
// token localStorage holds under "x2heart.token", else with no credentials.
// TODO: the account service (accounts/) issues the token.
export function useX2(): { client: Client | null; link: LinkState } {
  const [client, setClient] = useState<Client | null>(null)
  const [link, setLink] = useState<LinkState>('dialing')
  useEffect(() => {
    const cli = new Client({ gw: SameOriginGw(), hb: true, token: localStorage.getItem('x2heart.token') ?? undefined })
    const stop = cli.on((ev) => {
      if (ev.kind === 'authok') {
        setLink('live')
      } else if (ev.kind === 'disconnected') {
        setLink('offline')
      } else if (ev.kind === 'ended') {
        setLink('ended')
      }
    })
    cli.start()
    setClient(cli)
    return () => {
      stop()
      cli.leave()
    }
  }, [])
  return { client, link }
}
