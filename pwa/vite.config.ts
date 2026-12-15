// The PWA dials the X2 gateway on its own origin, at /.well-known/x2.  In dev
// this server relays that path to the gateway's HTTP port, which X2HEART_GW
// names as host:port or as a ws://, wss://, http:// or https:// URL (the
// scheme and host give the target; wss:// relays to https://), or else the first http gateway that `bin/x2cfg -p`
// prints in the x2 checkout X2ROOT names (default: ../../x2 from this
// directory) for the instance X2INITDIR names.  The nginx of deploy/ relays
// the same path in production, so every URL in a built bundle is relative.
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { spawnSync } from 'node:child_process'
import path from 'node:path'

const X2ROOT = process.env.X2ROOT ?? path.resolve(__dirname, '../../x2')

// The gateway to relay to, as http(s)://host[:port], or null when none is known.
function Gateway(): string | null {
  const named = process.env.X2HEART_GW
  const url = named ? /^(?:ws|http)(s?):\/\/([^/]+)/.exec(named) : null
  let ret: string | null = url ? `http${url[1]}://${url[2]}` : named ? `http://${named}` : null
  if (ret === null) {
    const res = spawnSync('bin/x2cfg', ['-p'], { cwd: X2ROOT, encoding: 'utf-8' })
    const vars = new Map<string, string>()
    for (const line of (res.status === 0 ? res.stdout : '').split('\n')) {
      const m = /^([a-z0-9_]+)=(.*)$/.exec(line)
      if (m) {
        vars.set(m[1], m[2])
      }
    }
    const port = [...vars.keys()].map((k) => /^http(\d+)port$/.exec(k)).find(Boolean)
    if (port) {
      const ip = vars.get(`http${port[1]}netctrlip`) || vars.get(`http${port[1]}ip`) || '127.0.0.1'
      ret = `http://${ip}:${vars.get(port[0])}`
    }
  }
  return ret
}

export default defineConfig(({ command }) => {
  const gw = command === 'serve' ? Gateway() : null
  if (command === 'serve') {
    console.log(gw ? `x2heart: relaying /.well-known/x2 to ${gw}` : 'x2heart: no gateway; set X2HEART_GW=host:port, a wss:// URL or X2INITDIR')
  }
  return {
    base: './',
    plugins: [react()],
    server: {
      strictPort: true,
      host: '127.0.0.1',
      port: Number(process.env.X2HEART_PORT ?? 5190),
      proxy: gw ? { '/.well-known/x2': { target: gw, ws: true, changeOrigin: true } } : undefined,
    },
    build: { target: 'esnext' },
  }
})
