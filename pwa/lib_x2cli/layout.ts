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
// Source: ts/lib_x2cli/layout.ts
//

// LayoutStore stores the openacr layouts of an app's messages on /sys/schema
// and registers each with the cluster, as x2write -payload:layout does.  The
// office gives a layout a type number only once /sys/schema holds it, so the
// store waits for its records to commit at the cluster's acklevel before it
// registers them.  Writing /sys/schema is an operator's grant, so a store
// whose principal the gateway refuses the write registers the layouts that an
// operator stored, without publishing.  The app then hears "appmsg" for each
// layout, and publishes its messages once the layout has its number.

import * as x2 from "../gen/x2_gen";
import { GetOpenacrFirstRow, GetSchemaId, ReadMsg, SchemaIdText } from "./lib_x2prot";
import type { Client, ClientEvent } from "./client";
const enc = new TextEncoder();

// Stores layouts on /sys/schema and registers them.  Hand it every event of
// the client (handle) ahead of the app, and act on the events it returns.
export class LayoutStore {
  #texts: string[];
  #records: Uint8Array[] = [];
  #open: bigint | null = null;
  #sid: bigint | null = null;
  #acklevel = 0; // the cluster's acklevel, from the login
  // each fetch of the store that has not ended, and whether it delivered its record
  #fetch = new Map<bigint, boolean>();
  #wrote = false; // the open answered for write
  #registered = false;

  // Make a store of the layouts TEXTS, each the canonical text of an openacr
  // layout, such as the <Ctype>_Openacr constant of a message of the codecs.
  // Throws an Error when a text's first row is no gendb.msg row.
  constructor(...texts: string[]) {
    this.#texts = texts;
    for (const t of texts) {
      const msg = ReadMsg(GetOpenacrFirstRow(t));
      if (msg === null) {
        throw new Error("x2 client: a layout's first row is no gendb.msg row");
      }
      const text = enc.encode(t);
      const schema = new x2.SchemaMsg(new x2.Schemakind(x2.SchemakindEnum.openacr), msg.ctype, text);
      const sbuf = new Uint8Array(64 + 3 * msg.ctype.length + text.length);
      const sn = x2.SchemaMsg_Encode(new DataView(sbuf.buffer), 0, schema);
      const key = SchemaIdText(GetSchemaId(x2.SchemakindEnum.openacr, msg.ctype, t));
      const keyed = new x2.KeyedMsg(undefined, undefined, key, sbuf.subarray(0, sn));
      const kbuf = new Uint8Array(64 + key.length + sn);
      const kn = x2.KeyedMsg_Encode(new DataView(kbuf.buffer), 0, keyed);
      this.#records.push(kbuf.slice(0, kn));
    }
  }

  // Register every layout with client C, once.
  #register(c: Client) {
    this.#registered = true;
    for (const t of this.#texts) {
      c.appmsgRegister(t);
    }
  }

  // Take event E of client C, and return the events the app acts on.  The
  // store's own events -- the open of /sys/schema, its sync, the records, gaps
  // and ends of its fetches, and its close -- return none.  The first login
  // opens /sys/schema in lane mode.  An open that ends with no write answer,
  // as the gateway ends the open of a principal not granted w on /sys/schema,
  // registers every layout without publishing, and the gateway's refusal of
  // the open is the store's own.  Each write answer of the open publishes every layout from the eof it
  // gives, and syncs.  A sync answer says only that the records are
  // sequenced, and the office reads a layout through a key query that finds
  // committed records.  So each sync answer with eof E fetches [E-1, E) at the
  // cluster's acklevel, and the gateway delivers that record once it commits
  // at that level.  The fetch's end with retcode 0, after its record came,
  // registers every layout once, and the store lets /sys/schema go.  A fetch
  // that ends otherwise registers nothing, and the reopen that the client
  // makes publishes, syncs and fetches again.
  handle(c: Client, e: ClientEvent): ClientEvent[] {
    const mine = "rid" in e && this.#open !== null && e.rid === this.#open;
    const stream = "sid" in e && this.#sid !== null && e.sid === this.#sid;
    const rid = e.kind === "records" || e.kind === "gap" || e.kind === "fetchend" || e.kind === "gwerror" ? e.rid : null;
    const fetch = rid !== null && this.#fetch.has(rid);
    let ret: ClientEvent[] = [];
    if (e.kind === "authok") {
      this.#acklevel = e.acklevel;
      if (this.#open === null) {
        const rid = c.open("/sys/schema", { mode: "lane" });
        this.#open = typeof rid === "bigint" ? rid : null;
      }
      ret = [e];
    } else if (e.kind === "opened" && mine) {
      if (e.write && !this.#registered) {
        this.#wrote = true;
        this.#sid = e.sid;
        c.publish(e.sid, e.eof, this.#records);
        c.sync(e.sid);
      }
    } else if (e.kind === "openend" && mine) {
      if (!this.#wrote && !this.#registered) {
        // an operator stored the layouts, or the office refuses them
        this.#register(c);
      }
    } else if ((e.kind === "gwerror" || e.kind === "writeend") && mine) {
      // the store's own
    } else if (e.kind === "syncend" && stream) {
      if (e.why === x2.UASyncEndMsg_why_Enum.answered && !this.#registered && e.eof === 0n) {
        // /sys/schema holds nothing after the publish, so the gateway took no
        // record; registering lets the office's refusal reach the app
        this.#register(c);
        c.closeOpen(this.#open!);
      } else if (e.why === x2.UASyncEndMsg_why_Enum.answered && !this.#registered) {
        const flags = new x2.FetchFlags();
        flags.acklevel = this.#acklevel;
        const rid = c.read(e.sid, e.eof - 1n, e.eof, flags);
        if (typeof rid === "bigint") {
          this.#fetch.set(rid, false);
        }
      }
    } else if (e.kind === "records" && fetch) {
      // the range holds one position, so the record is the one at E-1
      this.#fetch.set(e.rid, true);
    } else if (e.kind === "gap" && fetch) {
      // the store's own
    } else if (e.kind === "gwerror" && fetch) {
      // the gateway refused the fetch, and the error is its end: it registers
      // nothing, and the next sync answer fetches again
      this.#fetch.delete(rid!);
    } else if (e.kind === "fetchend" && fetch) {
      const delivered = this.#fetch.get(e.rid);
      this.#fetch.delete(e.rid);
      if (e.retcode === 0 && delivered && !this.#registered) {
        this.#register(c);
        c.closeOpen(this.#open!);
      }
    } else if ((e.kind === "closed" || e.kind === "rejected") && stream) {
      // the store's own
    } else {
      ret = [e];
    }
    return ret;
  }
}
