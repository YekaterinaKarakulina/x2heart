// The X2 the simulator writes to: a local cluster it starts, an instance a
// directory names, a gateway and token the options name, or the fake gateway
// (fakegw.ts); and the link of each member to it.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Client, type WebSocketCtor } from '../lib_x2cli/client'
import { FakeGw } from './fakegw.ts'
import type { Link } from './gym.ts'

// The x2 checkout whose bin/x2sup starts a cluster: X2ROOT, else ../../x2
// from pwa/.
export const X2ROOT = process.env.X2ROOT ?? path.resolve(import.meta.dirname, '../../../x2')

// Where a member's client dials and how it logs in.
export type Target = { gw: string; token?: string; env?: string } | { fake: FakeGw }

// The attributes of each line of an ssim file whose head is HEAD.
function Ssim(file: string, head: string): Map<string, string>[] {
  const text = existsSync(file) ? readFileSync(file, 'utf-8') : ''
  return text
    .split('\n')
    .filter((l) => l.startsWith(head + ' '))
    .map((l) => new Map([...l.matchAll(/(\w+):("(?:[^"\\]|\\.)*"|\S*)/g)].map((m) => [m[1], m[2].replace(/^"(.*)"$/, '$1')])))
}

// The gateway and the root token of the instance in DIR: its http gateway
// from data/atfdb/var.ssim and root's token from data/atfdb/token.ssim.
export function InstanceTarget(dir: string, user = 'root'): Target {
  const vars = new Map(Ssim(path.join(dir, 'data/atfdb/var.ssim'), 'atfdb.var').map((a) => [a.get('var')!, a.get('value') ?? '']))
  const port = vars.get('httpport')
  if (!port) {
    throw new Error(`${dir}: no instance: data/atfdb/var.ssim names no httpport`)
  }
  const token = Ssim(path.join(dir, 'data/atfdb/token.ssim'), 'x2db.token').find((a) => a.get('user') === user)?.get('token')
  return { gw: `${vars.get('httpip') || '127.0.0.1'}:${port}`, token, env: vars.get('x2env') }
}

// A local cluster this process started in a temporary instance directory.
export type Cluster = { dir: string; stop: () => void }

// Start a local cluster with bin/x2sup -temp -daemon of X2ROOT; throw with
// the end of its log when it does not come up.
export function StartCluster(log: (line: string) => void): Cluster {
  const dir = mkdtempSync(path.join(tmpdir(), 'x2heart-sim-'))
  const env = { ...process.env, X2INITDIR: dir }
  log(`sim.cluster  x2root:${X2ROOT}  initdir:${dir}`)
  const res = spawnSync('bin/x2sup', ['-temp', '-daemon'], { cwd: X2ROOT, env, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 300000 })
  const stop = () => {
    spawnSync('bin/x2sup', ['-stop'], { cwd: X2ROOT, env, stdio: 'ignore', timeout: 60000 })
    rmSync(dir, { recursive: true, force: true })
  }
  if (res.status !== 0 || !existsSync(path.join(dir, 'data/atfdb/var.ssim')) || /daemon_not_ready|x2sup\.error/.test(res.stdout + res.stderr)) {
    const logs = path.join(dir, 'dev1.x2sup-0-0.log')
    const tail = existsSync(logs) ? readFileSync(logs, 'utf-8').split('\n').slice(-8).join('\n') : ''
    stop()
    throw new Error(`bin/x2sup -temp -daemon failed:\n${res.stdout}${res.stderr}${tail}`)
  }
  return { dir, stop }
}

// A WebSocket class whose result's drop() closes the last socket it made,
// which the Client hears as a lost connection.
function Droppable(): { ctor: WebSocketCtor; drop: () => boolean } {
  let last: WebSocket | null = null
  class Ws extends WebSocket {
    constructor(url: string) {
      super(url)
      last = this
    }
  }
  return {
    ctor: Ws as unknown as WebSocketCtor,
    drop: () => {
      const up = last?.readyState === WebSocket.OPEN
      if (up) {
        last!.close()
      }
      return up
    },
  }
}

// Make and start the client of one member on TARGET.
export function MakeLink(target: Target): Link {
  let client: Client
  let drop: () => boolean
  if ('fake' in target) {
    const d = target.fake.dialer()
    // the fake sends no heartbeats, so the client asks for none
    client = new Client({ gw: 'fake:1', hb: false, backoff: 500 }, d.dialer)
    drop = d.drop
  } else {
    const d = Droppable()
    client = new Client({ gw: target.gw, token: target.token, env: target.env, backoff: 500, WebSocket: d.ctor })
    drop = d.drop
  }
  const ready = client.next((ev) => ev.kind === 'authok' || ev.kind === 'ended').then((ev) => {
    if (ev.kind === 'ended') {
      throw new Error(`x2 client: ended before the login: reason ${ev.reason} ${ev.error}`)
    }
  })
  client.start()
  return { client, ready, drop }
}
