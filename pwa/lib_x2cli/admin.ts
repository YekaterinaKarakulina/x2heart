// Copyright (C) 2026 AlgoX2 Corp
//
// License: Apache
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
//
// Target: tslib_x2cli (custom) -- The TypeScript client of X2: the x2cli library, its loop, its tools and its tests
// Source: ts/lib_x2cli/admin.ts
//

// The Admin, a helper over the Client (client.ts) that creates path entries and
// edits their ACLs with the cluster commands that x2cli sends, path -create and
// acl.  It runs inside the event loop as the Writer (writer.ts) does, and uses
// the Client's public API alone.  It is unstable for now.
//
//   Admin           sends one command per call and settles it with the
//                   gateway's verdict: createStream(), createDir(),
//                   createPart(), aclAdd() and aclDel()
//   AdminError      the cluster refused a command
//   AdminLostError  the connection was lost before a command ended
import * as x2 from "../gen/x2_gen";
import { SsimVal, WsSendCmd } from "./index";
import { type Client } from "./client";
import { RefusedError, Waits } from "./writer";

// A command that the cluster refused, as a call of an Admin rejects with it.
// LINE is the command line that the Admin sent, STATUS the status of the
// command's x2rest.Cmdstat footer, and TEXT what the cluster printed on stderr.
export class AdminError extends Error {
  line: string;
  status: number;
  text: string;
  constructor(line: string, status: number, text: string) {
    super(`x2 client: ${line}: status ${status}: ${text.trim()}`);
    this.line = line;
    this.status = status;
    this.text = text;
  }
}

// A command whose connection was lost before the gateway answered, which the
// gateway drops with the connection.  The command may have run, and a create or
// an ACL edit is safe to send again.
export class AdminLostError extends Error {
  line: string;
  constructor(line: string) {
    super(`x2 client: the connection was lost before the command ended: ${line}`);
    this.line = line;
  }
}

// The status attribute of LINE when it is an x2rest.Cmdstat tuple, -1 when the
// attribute does not read as an integer, or null for any other line.
function CmdstatStatus(line: string): number | null {
  const tok: string[] = line.match(/"(?:[^"\\]|\\.)*"|\S+/g) ?? [];
  let ret: number | null = null;
  if (tok[0] === "x2rest.Cmdstat") {
    const attr = tok.find((t) => t.startsWith("status:"));
    const val = attr === undefined ? "" : attr.slice("status:".length);
    ret = /^[+-]?\d+$/.test(val) ? Number(val) : -1;
  }
  return ret;
}

// A command in flight: its line, the stderr text the gateway returned for it,
// the status of its footer, and how to settle its call.
type Held = {
  line: string;
  stderr: string;
  status: number;
  resolve: () => void;
  reject: (err: Error) => void;
};

// Creates path entries and edits ACLs over a Client.  Each call sends one
// command through Client.send under a request id of its own, and returns a
// promise that settles when the gateway ends the command.  A create of a name
// that is already there succeeds, so an app whose token may create can create
// its streams on every "authok"; a read-only token is refused even then.  The constructor listens to the Client until close().
export class Admin {
  readonly client: Client;
  #held = new Map<bigint, Held>();
  #off: () => void;

  // Make the Admin of CLIENT.  It hears each event before the app's listeners.
  constructor(client: Client) {
    this.client = client;
    this.#off = client.on((ev) => {
      if (ev.kind === "gwmsg") {
        this.#gwmsg(ev.msg);
      } else if (ev.kind === "disconnected" || ev.kind === "ended") {
        this.#lose();
      }
    }, true);
  }

  // Create the stream PATH.
  createStream(path: string): Promise<void> {
    return this.#send(`path ${SsimVal(path)} -create`);
  }

  // Create the directory PATH.
  createDir(path: string): Promise<void> {
    return this.#send(`path ${SsimVal(path)} -create -t:dir`);
  }

  // Create the directory PATH holding NPART partition streams, which a
  // directory open reads as one partitioned stream.  Rejects with RangeError
  // when NPART is not an integer that a u32 holds.
  createPart(path: string, npart: number): Promise<void> {
    return Number.isInteger(npart) && npart >= 0 && npart <= 0xffffffff
      ? this.#send(`path ${SsimVal(path)} -create -npart:${npart}`)
      : Promise.reject(new RangeError(`x2 client: npart is not a u32: ${npart}`));
  }

  // Declare the index ADDR, a stream and its index name as <stream>:<index>,
  // over each field of FIELDS.  A field of an app's message is
  // <schemaid>/<field>, the id of its layout and the field's name.  A keyed
  // index is declared on a stream that holds no record yet.
  createIndex(addr: string, ...fields: string[]): Promise<void> {
    return this.#send(`index ${SsimVal(addr)} -create${fields.map((f) => ` -field:${SsimVal(f)}`).join("")}`);
  }

  // Set the rule of principal USER on PATH to PERM.  PERM adds bits with + and
  // takes them away with -, as "+rw" or "-c".  A % in PATH names every entry
  // the pattern matches.
  aclAdd(path: string, user: string, perm: string): Promise<void> {
    return this.#send(`acl ${SsimVal(path)} -addperm:${SsimVal(user + ":" + perm)}`);
  }

  // Remove the rule of principal USER from PATH.
  aclDel(path: string, user: string): Promise<void> {
    return this.#send(`acl ${SsimVal(path)} -delperm:${SsimVal(user)}`);
  }

  // Stop listening, and reject every command in flight with AdminLostError.
  close() {
    this.#off();
    this.#lose();
  }

  // Send LINE as a command under a fresh request id, and hold it until the
  // gateway ends it.  Rejects with RefusedError when the Client refuses the
  // send, and then holds nothing.
  #send(line: string): Promise<void> {
    return new Promise((done, fail) => {
      const { wait, finish } = Waits(this.client);
      let frame = new Uint8Array(0);
      const rid = this.client.requestId();
      WsSendCmd({ send: (data) => (frame = data.slice()) }, rid, line);
      const ref = this.client.send(frame);
      if (ref) {
        fail(new RefusedError(ref.why, ref.seq));
      } else {
        this.#held.set(rid.value, {
          line,
          stderr: "",
          status: 0,
          resolve: () => {
            finish();
            done();
          },
          reject: (err) => {
            finish();
            fail(err);
          },
        });
        // while the command waits, a full Reader of the Client holds no input
        // back (Client.beginWait), since the answer may be behind its records
        wait();
      }
    });
  }

  // Read the gateway frame FRAME when it answers a held command.
  #gwmsg(frame: Uint8Array) {
    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    const type = view.getUint32(0, true);
    if (type === x2.x2_Msgtype.GUCmdOutputMsg) {
      const out = x2.GUCmdOutputMsg_Decode(view, 0);
      const cmd = this.#held.get(out.request_id.value);
      if (cmd && out.logcat === "stderr") {
        cmd.stderr += out.text;
      } else if (cmd && out.logcat === "stdout") {
        for (const line of out.text.split("\n")) {
          cmd.status = CmdstatStatus(line) ?? cmd.status;
        }
      }
    } else if (type === x2.x2_Msgtype.GUEndRequestMsg) {
      const end = x2.GUEndRequestMsg_Decode(view, 0);
      const cmd = this.#held.get(end.request_id.value);
      if (cmd) {
        this.#held.delete(end.request_id.value);
        if (cmd.status === 0) {
          cmd.resolve();
        } else {
          cmd.reject(new AdminError(cmd.line, cmd.status, cmd.stderr));
        }
      }
    }
  }

  // End every command in flight with AdminLostError.
  #lose() {
    const held = [...this.#held.values()];
    this.#held.clear();
    for (const cmd of held) {
      cmd.reject(new AdminLostError(cmd.line));
    }
  }
}
