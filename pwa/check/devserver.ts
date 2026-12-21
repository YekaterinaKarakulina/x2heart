// The dev server of a check: vite on a port, relaying /.well-known/x2 to a
// gateway.
import { spawn, type ChildProcess } from 'node:child_process'
import path from 'node:path'

const PWA = path.resolve(import.meta.dirname, '..')

// Start the dev server on PORT relaying to GW; settle once it answers.
export async function DevServer(gw: string, port: string): Promise<ChildProcess> {
  const proc = spawn(path.join(PWA, 'node_modules/.bin/vite'), [], {
    cwd: PWA,
    env: { ...process.env, X2HEART_GW: gw, X2HEART_PORT: port },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  proc.stdout!.on('data', (b) => process.stdout.write(`vite: ${b}`))
  proc.stderr!.on('data', (b) => process.stdout.write(`vite: ${b}`))
  const end = Date.now() + 30000
  for (;;) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/`)).ok) {
        return proc
      }
    } catch {
      // not up yet
    }
    if (Date.now() > end || proc.exitCode !== null) {
      proc.kill()
      throw new Error(`the dev server did not answer on port ${port}`)
    }
    await new Promise((done) => setTimeout(done, 300))
  }
}
