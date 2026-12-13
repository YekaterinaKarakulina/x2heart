// The WebSocket listener of the fake gateway (fakegw.ts): a browser's Client,
// or the dev server's /.well-known/x2 relay (X2HEART_GW), dials it as it
// dials an X2 gateway.  Each binary message carries frames of the client; each
// frame of the fake goes out as one binary message.
import { WebSocketServer } from 'ws'
import type { FakeGw } from './fakegw.ts'

// Serve GW on 127.0.0.1:PORT, 0 for a free port; settle with the port and the
// call that stops the listener.
export function ServeFake(gw: FakeGw, port: number): Promise<{ port: number; stop: () => void }> {
  const wss = new WebSocketServer({ host: '127.0.0.1', port })
  wss.on('connection', (ws) => {
    const conn = gw.accept({
      up: () => {},
      data: (bytes) => {
        if (ws.readyState === ws.OPEN) {
          ws.send(bytes)
        }
      },
      down: () => ws.close(),
    })
    ws.on('message', (data, isBinary) => {
      if (!isBinary) {
        ws.close()
        return
      }
      const parts = Array.isArray(data) ? data : [data instanceof ArrayBuffer ? Buffer.from(data) : data]
      for (const b of parts) {
        conn.send(new Uint8Array(b.buffer, b.byteOffset, b.byteLength))
      }
    })
    ws.on('close', () => conn.close())
  })
  return new Promise((done, fail) => {
    wss.once('error', fail)
    wss.once('listening', () => {
      const addr = wss.address()
      done({ port: typeof addr === 'object' && addr ? addr.port : port, stop: () => wss.close() })
    })
  })
}
