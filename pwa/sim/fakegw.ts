// The fake gateway: an X2 gateway in the simulator's own process, for a run
// where no cluster starts, as in a sandbox that refuses /dev/shm.  It speaks
// the frames lib_x2cli sends over a Dialer (lib_x2cli/client.ts) and holds the
// streams in memory:
// - a command `path <p> -create` makes a stream, with -t:dir a directory;
// - an open names one stream by its exact path; an append open writes the
//   stream itself, and each lane open gets a lane of its own;
// - a Seqmsg at the writer's eof lands, one below it drops as a duplicate, and
//   one past it gets a Future_seqno ack;
// - a sync answers the writer's eof, and a fetch answers the records of a range.
// Each connection takes the frames the client sends after a latency, and
// drop() loses the frames still in flight with the connection, as a network
// does.  The gateway admits every token.  It is a test double: what X2
// promises about a write in append mode comes from x2 txt/x2/idempotency.md,
// and the simulator's check against a cluster checks the same function.
import * as algo from '../gen/algo_gen'
import * as ams from '../gen/ams_gen'
import * as x2 from '../gen/x2_gen'
import type { Conn, ConnSink, Dialer } from '../lib_x2cli/client'

type FakeStream = { num: number; records: Uint8Array[]; lanes: Map<number, number> }

function Enc<T>(enc: (view: DataView, offset: number, msg: T) => number, msg: T, cap = 4096): Uint8Array {
  const buf = new Uint8Array(cap)
  const n = enc(new DataView(buf.buffer), 0, msg)
  return buf.subarray(0, n)
}

// The id of stream NUM, with LANE when given.
function Sid(num: number, lane?: number): x2.StreamId {
  const s = new x2.StreamId()
  s.part = 0
  s.stream = num
  if (lane !== undefined) {
    s.lane = lane
  }
  return s
}

export class FakeGw {
  readonly streams = new Map<string, FakeStream>()
  readonly dirs = new Set<string>(['/'])
  latencyMs: number
  private byNum: FakeStream[] = []
  private nlane = 2 // lane 1 is the append writer's

  constructor(latencyMs = 500) {
    this.latencyMs = latencyMs
  }

  // A dialer whose connections the result's drop() can lose.
  dialer(): { dialer: Dialer; drop: () => boolean } {
    let conn: FakeConn | null = null
    return {
      dialer: (_url, sink) => {
        conn = new FakeConn(this, sink)
        const c = conn
        setTimeout(() => c.alive && sink.up(), 0)
        return c
      },
      drop: () => conn?.drop() ?? false,
    }
  }

  // The record frames of stream PATH.
  records(path: string): Uint8Array[] {
    return this.streams.get(path)?.records ?? []
  }

  create(path: string, dir: boolean): void {
    if (dir) {
      this.dirs.add(path)
    } else if (!this.streams.has(path)) {
      const s: FakeStream = { num: this.byNum.length + 1, records: [], lanes: new Map() }
      this.byNum.push(s)
      this.streams.set(path, s)
    }
  }

  stream(num: bigint): FakeStream | undefined {
    return this.byNum[Number(num) - 1]
  }

  lane(): number {
    return this.nlane++
  }
}

class FakeConn implements Conn {
  alive = true
  private gw: FakeGw
  private sink: ConnSink
  private inflight = new Set<ReturnType<typeof setTimeout>>()

  constructor(gw: FakeGw, sink: ConnSink) {
    this.gw = gw
    this.sink = sink
  }

  close(): void {
    this.alive = false
    this.Lose()
  }

  // Lose the connection and the frames in flight; false when it was down.
  drop(): boolean {
    const ret = this.alive
    if (this.alive) {
      this.alive = false
      this.Lose()
      this.sink.down('fake gateway: dropped')
    }
    return ret
  }

  send(frame: Uint8Array): void {
    if (this.alive) {
      const copy = frame.slice()
      const timer = setTimeout(() => {
        this.inflight.delete(timer)
        if (this.alive) {
          this.Take(copy)
        }
      }, this.gw.latencyMs)
      this.inflight.add(timer)
    }
  }

  private Lose(): void {
    for (const t of this.inflight) {
      clearTimeout(t)
    }
    this.inflight.clear()
  }

  private Out(bytes: Uint8Array): void {
    setTimeout(() => this.alive && this.sink.data(bytes), 0)
  }

  private End(rid: x2.RequestId, retcode = 0, text = ''): void {
    this.Out(Enc(x2.GUEndRequestMsg_Encode, new x2.GUEndRequestMsg(rid, new ams.ProcId(), retcode, text)))
  }

  // Answer one frame of the client.
  private Take(frame: Uint8Array): void {
    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength)
    const T = x2.x2_Msgtype
    const gw = this.gw
    switch (view.getUint32(0, true)) {
      case T.UGConnectMsg: {
        const m = x2.UGConnectMsg_Decode(view, 0)
        this.Out(Enc(x2.GUConnectMsg_Encode, new x2.GUConnectMsg(m.heartbeat, 10, m.signature, m.protover, new algo.Uuid())))
        break
      }
      case T.UGAuthMsg:
        this.Out(Enc(x2.GUAuthMsg_Encode, new x2.GUAuthMsg(new x2.AuthStatus(x2.AuthStatusEnum.success), '', '', 'sim')))
        break
      case T.UGOpenStreamMsg: {
        const m = x2.UGOpenStreamMsg_Decode(view, 0)
        const s = gw.streams.get(m.name)
        if (!s) {
          const err = new x2.GUErrorMsg(m.request_id, new x2.Reason(x2.ReasonEnum.Bad_stream_name), 'no such stream')
          this.Out(Enc(x2.GUErrorMsg_Encode, err))
        } else {
          const mode = m.mode.value
          let sid = Sid(s.num)
          let eof = BigInt(s.records.length)
          if (mode === x2.OpenmodeEnum.append) {
            sid = Sid(s.num, 1)
          } else if (mode === x2.OpenmodeEnum.lane) {
            const lane = gw.lane()
            s.lanes.set(lane, 0)
            sid = Sid(s.num, lane)
            eof = 0n
          }
          const resp = new x2.GUOpenStreamResponseMsg(m.request_id, sid, eof, 0n, 0n, false, new ams.ProcId(), new ams.ProcId(), m.name)
          this.Out(Enc(x2.GUOpenStreamResponseMsg_Encode, resp))
        }
        this.End(m.request_id)
        break
      }
      case T.Seqmsg: {
        const m = x2.Seqmsg_Decode(view, 0)
        const s = gw.stream(m.stream_id.stream)
        const lane = m.stream_id.lane
        if (s) {
          const eof = BigInt(lane === 1 ? s.records.length : (s.lanes.get(lane) ?? 0))
          if (m.seq === eof) {
            s.records.push(m.payload.slice())
            if (lane !== 1) {
              s.lanes.set(lane, Number(eof) + 1)
            }
          } else if (m.seq > eof) {
            const ack = new x2.GUAckMsg(new ams.ProcId(), new x2.RequestId(), m.stream_id, m.seq, m.seq + 1n)
            ack.reason = new x2.Reason(x2.ReasonEnum.Future_seqno)
            this.Out(Enc(x2.GUAckMsg_Encode, ack))
          }
        }
        break
      }
      case T.UGSyncMsg: {
        const m = x2.UGSyncMsg_Decode(view, 0)
        const s = gw.stream(m.stream_id.stream)
        const lane = m.stream_id.lane
        const eof = !s ? 0 : lane === 1 ? s.records.length : (s.lanes.get(lane) ?? 0)
        this.Out(Enc(x2.GUSyncMsg_Encode, new x2.GUSyncMsg(Sid(s?.num ?? 0), BigInt(eof))))
        break
      }
      case T.UGFetchMsg: {
        const m = x2.UGFetchMsg_Decode(view, 0)
        const s = gw.stream(m.stream_id.stream)
        const recs = s?.records ?? []
        const end = Math.min(recs.length, Number(BigInt.asUintN(64, m.end_seq) > BigInt(recs.length) ? BigInt(recs.length) : m.end_seq))
        for (let i = Number(m.beg_seq); i < end; i++) {
          const ts = new algo.UnTime(BigInt(i))
          const rec = new x2.Txnmsg(Sid(s!.num), BigInt(i), BigInt(i), BigInt(i), 1, 1, ts, ts, 1, recs[i])
          this.Out(Enc(x2.Txnmsg_Encode, rec, 128 + recs[i].length))
        }
        this.End(m.request_id)
        break
      }
      case T.UGCloseStreamMsg: {
        const m = x2.UGCloseStreamMsg_Decode(view, 0)
        this.Out(Enc(x2.GUCloseStreamMsg_Encode, new x2.GUCloseStreamMsg(Sid(Number(m.stream_id.stream)), new x2.Closereason(x2.ClosereasonEnum.userreq))))
        break
      }
      case T.UGEndRequestMsg: {
        const m = x2.UGEndRequestMsg_Decode(view, 0)
        this.End(m.request_id, 1, m.text)
        break
      }
      case T.UGCmdMsg: {
        const m = x2.UGCmdMsg_Decode(view, 0)
        const mm = /^path (\S+) -create( -t:dir)?/.exec(m.payload)
        if (mm) {
          gw.create(mm[1].replace(/^"(.*)"$/, '$1'), Boolean(mm[2]))
        }
        const footer = `x2rest.Cmdstat  lines:0  status:${mm ? 0 : 1}  benign:N\n`
        this.Out(Enc(x2.GUCmdOutputMsg_Encode, new x2.GUCmdOutputMsg(m.request_id, undefined, undefined, 'stdout', footer)))
        this.End(m.request_id)
        break
      }
      default:
        break
    }
  }
}
