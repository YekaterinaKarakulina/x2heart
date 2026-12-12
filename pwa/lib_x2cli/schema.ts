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
// Source: ts/lib_x2cli/schema.ts
//

// The schema loader of an app that reads fields of app messages, as
// lib_x2cli's schema.cpp loads them, and the field reader, as its field.cpp
// reads one.
//
// A record of an app message carries the cluster's type number of its layout.
// /sys/schema keeps the x2db.appmsg row of each number under appmsg/<type>, and
// the row names the layout's id, under which /sys/schema keeps the layout's
// text.  A reader that meets a number it has not met asks /sys/schema for the
// row, then for the layout, with one key query each, and holds back the records
// that need them until both settle.
//
// The loader runs beside the app, as Admin does; the contract of the x2cli
// library leaves schemas out (txt/x2/x2cli.md, Out of scope).  The app hands it
// every event, and acts on the events it returns: the event itself, none while
// the event waits behind a record that needs a schema, or the events a settled
// schema releases, in the order they came.  A field read looks through the X2
// wrappers around the payload: @key of a keyed message, @<name> of a header.
// An app's openacr message reads by its layout.  A JSON or Avro body is not
// decoded here yet, and reads as unparsed.
//
// A writer picks the type numbers and ids its records name, so the loader caps
// what they can grow, as lib_x2cli's schema.cpp does: while maxSchemaMiss key
// queries are out or queued, a schema to ask for gets no entry, and the record
// that names it waits for room (lib_x2cli's zd_park_room) until a query
// settles; past maxSchemaMiss entries settled unknown that no parked record
// pins, the oldest is deleted (lib_x2cli's SchemaUnknownKeep) and asked for
// again when met again.  So a writer grows at most maxSchemaMiss such entries,
// plus those the parked records name.

import * as x2 from "../gen/x2_gen";
import { FldtypeEnum } from "../gen/algo_gen";
import { AbsentEnum, FieldkindEnum, FieldkindEnumName, type Fieldval } from "../gen/lib_x2cli_gen";
import { Double, ReadTuple, ReadUuid } from "./algo_lib";
import { SsimVal } from "./index";
import {
  AppmsgKeyMaybe,
  GetAppmsgKey,
  GetAppmsgSchemaId,
  GetSchemaId,
  IndexfldBytesQ,
  IndexfldIdMaybe,
  IndexfldIntQ,
  IndexfldKeyMaybe,
  MsgfieldMsg,
  MsgfieldName,
  OpenacrMsgMaybe,
  ReadAppmsgType,
  ReadMsgfield,
  SchemaIdText,
  type Msg,
  type Msgfield,
} from "./lib_x2prot";
import type { Client, ClientEvent } from "./client";

type State = "ask" | "asked" | "known" | "unknown";

// One schema the loader knows of (lib_x2cli's FSchema): a layout filed by its
// own id, or the record of a cluster type number APPTYPE, filed by
// GetAppmsgSchemaId of the number.  Each key is the id as it prints.
interface Entry {
  id: string;
  apptype: number;
  state: State;
  unknownAt: number; // when the entry last settled unknown, in ms of Date.now
  answered: boolean; // the gateway answered the key query (lib_x2cli's FSchema.answered)
  pins: number; // parked events whose last walk names the entry (the size of lib_x2cli's FSchema.zd_pin)
  settling: boolean; // settle hands on its parks (lib_x2cli's FSchema.settling)
  ask: bigint | null;
  layoutId: string;
  msg: Msg | null;
  fields: Msgfield[];
  waiting: string[];
}

// The frames BUF holds back to back, up to the first that does not frame.
function Frames(buf: Uint8Array): Uint8Array[] {
  const ret: Uint8Array[] = [];
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let pos = 0;
  while (buf.length - pos >= 8) {
    const n = view.getUint32(pos + 4, true);
    if (n < 8 || n > buf.length - pos) {
      break;
    }
    ret.push(buf.subarray(pos, pos + n));
    pos += n;
  }
  return ret;
}

// The type of the message at the head of BUF, or 0.
function MsgType(buf: Uint8Array): number {
  return buf.length < 8 ? 0 : new DataView(buf.buffer, buf.byteOffset).getUint32(0, true);
}

// DEC's decode of BUF, or null when BUF does not decode.
function Decode<T>(dec: (view: DataView, offset: number) => T, buf: Uint8Array): T | null {
  try {
    return dec(new DataView(buf.buffer, buf.byteOffset, buf.byteLength), 0);
  } catch {
    return null;
  }
}

// A Fieldval absent for the AbsentEnum value ABSENT.
function Absent(absent: number): Fieldval {
  return { kind: { value: FieldkindEnum.any }, absent: { value: absent }, i: 0n, d: 0, str: "" };
}

// A Fieldval that holds the string TEXT.
function Str(text: string): Fieldval {
  return { kind: { value: FieldkindEnum.string }, absent: { value: AbsentEnum.none }, i: 0n, d: 0, str: text };
}

// A Fieldval that holds the value V of KIND.
function Val(kind: number, i: bigint, d = 0): Fieldval {
  return { kind: { value: kind }, absent: { value: AbsentEnum.none }, i, d, str: "" };
}

// VAL as the C++ code prints a lib_x2cli.Fieldval row, as x2read -field prints
// it.
export function FieldvalText(val: Fieldval): string {
  const kv = (k: string, v: string) => `  ${k}:${SsimVal(v)}`;
  return (
    "lib_x2cli.Fieldval" +
    kv("kind", FieldkindEnumName[val.kind.value] ?? String(val.kind.value)) +
    kv("absent", AbsentEnum[val.absent.value] ?? String(val.absent.value)) +
    kv("i", String(val.i)) +
    kv("d", Double(val.d)) +
    kv("str", val.str)
  );
}

const dec = new TextDecoder();

// The header block of MSG, a HeadersMsg frame, as the bytes the frame holds:
// hdr_end bytes after the 12-byte header, whose last u32 is hdr_end.  The
// block is binary, so the loader reads it from the frame as it lies there.
function HeaderBlock(msg: Uint8Array): Uint8Array {
  const end = msg.length >= 12 ? new DataView(msg.buffer, msg.byteOffset, msg.byteLength).getUint32(8, true) : 0;
  return msg.subarray(12, 12 + Math.min(end, Math.max(msg.length - 12, 0)));
}

// Whether the bytes A and B are equal without regard to ASCII case.
function AsciiCaseEqualQ(a: Uint8Array, b: Uint8Array): boolean {
  const fold = (x: number) => (x >= 0x41 && x <= 0x5a ? x + 0x20 : x);
  return a.length === b.length && a.every((x, i) => fold(x) === fold(b[i]));
}

// The value of the header named NAME in HDR, a canonical header block of
// repeated u16 name-len, name, u32 value-len and value, or null.  Names compare
// without regard to ASCII case, and a repeated name reads as its first.
function FindHeader(hdr: Uint8Array, name: string): string | null {
  const view = new DataView(hdr.buffer, hdr.byteOffset, hdr.byteLength);
  const want = new TextEncoder().encode(name);
  let pos = 0;
  while (hdr.length - pos >= 2) {
    const nl = view.getUint16(pos, true);
    if (hdr.length - pos < 2 + nl + 4) {
      break;
    }
    const vl = view.getUint32(pos + 2 + nl, true);
    if (hdr.length - pos < 2 + nl + 4 + vl) {
      break;
    }
    if (AsciiCaseEqualQ(hdr.subarray(pos + 2, pos + 2 + nl), want)) {
      return dec.decode(hdr.subarray(pos + 2 + nl + 4, pos + 2 + nl + 4 + vl));
    }
    pos += 2 + nl + 4 + vl;
  }
  return null;
}

// Whether a schema to ask for found no room, set by #get and #miss (the ROOM of
// lib_x2cli's SchemaGet and SchemaMiss).
interface Room {
  full: boolean;
}

// An event held on a park, with the entries its last walk pinned (lib_x2cli's
// FParked and its zd_pin), oldest first.  ARRIVED is when the event came, in ms
// of Date.now (lib_x2cli's FParked.arrived_at), for #staleQ.
interface Held {
  e: ClientEvent;
  arrived: number;
  pins: Entry[];
}

// The key a park holds the events of request RID under.
function ParkKey(rid: bigint | null): string {
  return String(rid);
}

// Loads the openacr layouts of the app messages an app reads, from
// /sys/schema, and reads their fields (field).  Hand it every event of the
// client (handle), and act on the events it returns.  Its requests take ids
// from the client, as the app's do.
export class Schema {
  #open: bigint | null = null;
  #sid: bigint | null = null;
  #refused = false;
  #entries = new Map<string, Entry>();
  #asks: string[] = [];
  #askBy = new Map<bigint, string>();
  #parks = new Map<string, Held[]>();
  #out: ClientEvent[] = [];
  // Most unknown entries that no parked event pins, plus those the parked
  // events name, and most key queries outstanding or queued (lib_x2cli's
  // FDb.max_schema_miss).
  maxSchemaMiss: number;
  // Schemas settled unknown, oldest first (lib_x2cli's zd_schema_unknown).
  #unknown = new Map<string, Entry>();
  // The keys of the parks that wait for room, oldest first (lib_x2cli's
  // zd_park_room).
  #room: string[] = [];
  // Records that found no room for their schema (lib_x2cli's trace
  // n_schema_ask_full) and unknown entries deleted past the cap
  // (n_schema_evict).
  nSchemaAskFull = 0;
  nSchemaEvict = 0;

  constructor(maxSchemaMiss = 1024) {
    this.maxSchemaMiss = maxSchemaMiss;
  }

  // Whether maxSchemaMiss key queries are out or queued, so that a schema to
  // ask for waits for room (lib_x2cli's SchemaFullQ).  A refused /sys/schema
  // asks nothing, and a maxSchemaMiss of 0 frees no room, so neither waits.
  #fullQ(): boolean {
    const n = this.#asks.length + this.#askBy.size;
    return !this.#refused && n > 0 && n >= this.maxSchemaMiss;
  }

  // Whether entry E, unknown, settled so long ago for a record that arrived at
  // SINCE that a walk of the record asks for it again: it settled before SINCE,
  // and a second ago or more (lib_x2cli's StaleQ).  A schema that settled while
  // the record waited is the answer to the record's own query, so each schema
  // is asked again at most once for a record, and its walk ends.
  #staleQ(e: Entry, since: number): boolean {
    return e.state === "unknown" && e.unknownAt < since && Date.now() >= e.unknownAt + 1000;
  }

  // Put E, unknown, last on the list of unknown entries unless a parked event
  // pins it, and delete the oldest past maxSchemaMiss (lib_x2cli's
  // SchemaUnknownList).  A writer picks the ids its records name, so the
  // unknown entries are the rows a writer can grow, up to maxSchemaMiss that no
  // parked event pins plus those the parked events name.  A pinned entry stays
  // off the list, so a record that names more unknown schemas than maxSchemaMiss
  // keeps them all until it goes out.  An entry that settles stays off the list
  // too, since settle reads it after the delivery.  The caller holds E: it
  // stays, so a maxSchemaMiss of 0 keeps one unknown entry.
  #unknownList(e: Entry) {
    this.#unknown.delete(e.id);
    if (e.pins === 0 && !e.settling) {
      this.#unknown.set(e.id, e);
    }
    while (this.#unknown.size > this.maxSchemaMiss && this.#unknown.keys().next().value !== e.id) {
      const oldest = this.#unknown.keys().next().value!;
      this.#unknown.delete(oldest);
      this.#entries.delete(oldest);
      this.nSchemaEvict++;
    }
  }

  // Keep E, just settled unknown, and stamp the time (lib_x2cli's
  // SchemaUnknownKeep).
  #unknownKeep(e: Entry) {
    e.unknownAt = Date.now();
    this.#unknownList(e);
  }

  // Pin E for event HELD, whose walk names it, so it is not forgotten while
  // HELD waits (lib_x2cli's SchemaPin).  A pinned entry is never on the list of
  // unknown entries, so the first pin takes E off it.
  #pin(held: Held, e: Entry) {
    e.pins++;
    held.pins.push(e);
    if (e.pins === 1) {
      this.#unknown.delete(e.id);
    }
  }

  // Drop the N oldest pins of HELD, those of a walk before the last (lib_x2cli's
  // ParkedUnpin).  An unknown entry that no parked event pins any more goes
  // back on the list of unknown entries.
  #unpin(held: Held, n: number) {
    for (const e of held.pins.splice(0, n)) {
      e.pins--;
      if (e.pins === 0 && e.state === "unknown") {
        this.#unknownList(e);
      }
    }
  }

  // E, pinned for PINNER when both are set (lib_x2cli's SchemaPinMaybe).
  #pinMaybe(pinner: Held | null, e: Entry | undefined): Entry | undefined {
    if (pinner && e) {
      this.#pin(pinner, e);
    }
    return e;
  }

  // The entry of schema ID, made unasked when no record named it before
  // (lib_x2cli's SchemaFind).  APPTYPE, when not 0, makes it the record of that
  // type number, which /sys/schema keeps under appmsg/<type>.
  #find(id: string, apptype: number): Entry {
    let e = this.#entries.get(id);
    if (e === undefined) {
      e = { id, apptype, state: "ask", unknownAt: 0, answered: false, pins: 0, settling: false, ask: null, layoutId: "", msg: null, fields: [], waiting: [] };
      this.#entries.set(id, e);
    }
    return e;
  }

  // Ask /sys/schema for entry E now, or settle it unknown when the gateway
  // refused the loader /sys/schema or maxSchemaMiss queries are already out,
  // which #get and #miss let happen only while maxSchemaMiss is 0 (lib_x2cli's
  // SchemaAsk).
  #ask(c: Client, e: Entry) {
    const full = this.#asks.length + this.#askBy.size >= this.maxSchemaMiss;
    this.#unknown.delete(e.id);
    e.state = this.#refused || full ? "unknown" : "ask";
    e.answered = false;
    if (e.state === "unknown") {
      this.#unknownKeep(e);
    } else {
      this.#asks.push(e.id);
      this.#askDrain(c);
    }
  }

  // The entry of schema ID, made when no record named it before, and then
  // asked for at once (lib_x2cli's SchemaGet).  An entry that settled unknown
  // with no answer (its query was not sent or failed) is asked for again when a
  // record that arrived at SINCE names it (#staleQ), unless /sys/schema was
  // refused; one the gateway answered unknown stays so.  A schema to ask for
  // while maxSchemaMiss queries are out returns undefined and sets ROOM, and
  // gets no entry.  APPTYPE is as for #find.
  #get(c: Client, id: string, apptype: number, room: Room, since: number): Entry | undefined {
    const old = this.#entries.get(id);
    const again = old !== undefined && !old.answered && !this.#refused && this.#staleQ(old, since);
    const ask = old === undefined || again;
    const wait = ask && this.#fullQ();
    this.nSchemaAskFull += wait ? 1 : 0;
    room.full = room.full || wait;
    if (wait) {
      return undefined;
    }
    const e = this.#find(id, apptype);
    if (ask) {
      this.#ask(c, e);
    }
    return e;
  }

  // Send the key query of every schema waiting to be asked for, once
  // /sys/schema is open (lib_x2cli's SchemaAskDrain).
  #askDrain(c: Client) {
    while (this.#sid !== null && this.#asks.length > 0) {
      const e = this.#entries.get(this.#asks.shift()!)!;
      const rid = c.requestId();
      e.ask = rid.value;
      e.state = "asked";
      this.#askBy.set(rid.value, e.id);
      const key = new x2.Key(e.apptype ? GetAppmsgKey(e.apptype) : e.id);
      const kbuf = new Uint8Array(16 + 3 * key.key.length);
      const kn = x2.Key_Encode(new DataView(kbuf.buffer), 0, key);
      const q = new x2.UGQueryKeyMsg(rid, new x2.StreamId(this.#sid), kbuf.subarray(0, kn));
      const buf = new Uint8Array(64 + kn);
      const n = x2.UGQueryKeyMsg_Encode(new DataView(buf.buffer), 0, q);
      c.send(buf.subarray(0, n));
    }
  }

  // Settle entry E in STATE, and hand on every park that waited for it, and
  // every park that waits for the room it frees (lib_x2cli's SchemaSettle).  An
  // unknown entry takes its settle time before the delivery, so #miss reads it
  // settled for a second.  ANSWERED says the gateway answered; a failed or
  // unsent query settles unknown with no answer.  While the parks go on, E is
  // settling and stays off the list of unknown entries, so no eviction in the
  // delivery deletes it.
  #settle(c: Client, e: Entry, state: State, answered: boolean) {
    e.state = state;
    e.answered = answered;
    if (state === "unknown") {
      e.unknownAt = Date.now();
    }
    this.#unknown.delete(e.id);
    if (e.ask !== null) {
      this.#askBy.delete(e.ask);
      e.ask = null;
    }
    this.#asks = this.#asks.filter((a) => a !== e.id);
    const waiting = e.waiting;
    e.waiting = [];
    e.settling = true;
    for (const key of waiting) {
      this.#deliver(c, key);
    }
    e.settling = false;
    if (state === "unknown") {
      this.#unknownKeep(e);
    }
    this.#roomDrain(c);
  }

  // Deliver the parks that wait for room, oldest first, while fewer than
  // maxSchemaMiss key queries are out or queued; a park whose event still finds
  // no room waits again (lib_x2cli's SchemaRoomDrain).
  #roomDrain(c: Client) {
    while (this.#room.length > 0 && !this.#fullQ()) {
      this.#deliver(c, this.#room.shift()!);
    }
  }

  // Settle schema ID unknown when it is still asked for: a key query that found
  // nothing (ANSWERED), or failed (lib_x2cli's SchemaMissed).  An id /sys/schema
  // does not hold now it never will, so an answered id is not asked for again; a
  // failed query leaves it not answered, and #get asks again for a record that
  // arrives later (#staleQ).
  #missed(c: Client, id: string, answered: boolean) {
    const e = this.#entries.get(id);
    if (e && e.state !== "known" && e.state !== "unknown") {
      this.#settle(c, e, "unknown", answered);
    }
  }

  // The first schema the messages of the Txnmsg frame TXN need that has not
  // settled, or null when every schema it needs is settled or waits for room,
  // which sets ROOM (lib_x2cli's SchemaMiss).  PINNER, when not null, is the
  // held event the walk is of: it pins every entry the walk names, so none is
  // forgotten before the record goes out (#unknownList).  SINCE is when the
  // record arrived, in ms of Date.now (#staleQ).
  #miss(c: Client, txn: Uint8Array, room: Room, pinner: Held | null, since: number): Entry | null {
    const t = Decode(x2.Txnmsg_Decode, txn);
    let ret: Entry | null = null;
    for (const msg of t ? Frames(t.payload) : []) {
      const apptype = c.appmsgClusterType(msg);
      if (!apptype) {
        continue;
      }
      const record = this.#pinMaybe(pinner, this.#get(c, SchemaIdText(GetAppmsgSchemaId(apptype)), apptype, room, since));
      // A number is known to its app once its record is acked, but the
      // loader's key query can reach a committer that does not hold the record
      // yet.  So a number that settled unknown is asked again by a later record
      // that arrived after it settled (#staleQ).
      const again = record !== undefined && this.#staleQ(record, since);
      const full = again && this.#fullQ();
      room.full = room.full || full;
      if (record && again && !full) {
        this.#ask(c, record);
      }
      const layout = record && record.state === "known" ? this.#pinMaybe(pinner, this.#get(c, record.layoutId, 0, room, since)) : undefined;
      const settled = (e: Entry) => e.state === "known" || e.state === "unknown";
      const miss = record && !settled(record) ? record : layout && !settled(layout) ? layout : null;
      ret = ret ?? miss;
    }
    return ret;
  }

  // The first schema that event E needs and that has not settled, or null
  // (lib_x2cli's ParkedMiss).  ROOM, PINNER and SINCE are as for #miss.
  #parkedMiss(c: Client, e: ClientEvent, room: Room, pinner: Held | null, since: number): Entry | null {
    let ret: Entry | null = null;
    if (e.kind === "records") {
      ret = this.#miss(c, e.txn, room, pinner, since);
    } else if (e.kind === "gwmsg") {
      const answer = MsgType(e.msg) === x2.x2_Msgtype.GUQueryRecMsg ? Decode(x2.GUQueryRecMsg_Decode, e.msg) : null;
      for (const rec of answer ? Frames(answer.rec) : []) {
        const m = MsgType(rec) === x2.x2_Msgtype.Txnmsg ? this.#miss(c, rec, room, pinner, since) : null;
        ret = ret ?? m;
      }
    }
    return ret;
  }

  // Put event E of request KEY behind the events held for KEY, making a park
  // that waits for MISS, or for room when ROOM and MISS is null, when none
  // holds any, and return whether it did.  A held record keeps a copy of its
  // bytes (lib_x2cli's ParkMsg).  ARRIVED is when E came, in ms of Date.now.
  #park(key: string, e: ClientEvent, miss: Entry | null, room: boolean, arrived: number): boolean {
    let p = this.#parks.get(key);
    if (p === undefined && (miss || room)) {
      p = [];
      if (miss) {
        miss.waiting.push(key);
      } else {
        this.#room.push(key);
      }
      this.#parks.set(key, p);
    }
    if (p !== undefined) {
      p.push({ e: e.kind === "records" ? { ...e, txn: e.txn.slice(), records: e.records.map((r) => r.slice()) } : e, arrived, pins: [] });
    }
    return p !== undefined;
  }

  // Hand on the events of park KEY in order, up to the first that needs a
  // schema still missing, which the park then waits for, or that finds no room
  // for its schema, which the park then waits for (lib_x2cli's ParkDeliver).
  // The walk of an event pins the entries it names before it unpins those of
  // its walk before, so an entry both walks name is never forgotten in between.
  #deliver(c: Client, key: string) {
    const p = this.#parks.get(key) ?? [];
    while (p.length > 0) {
      const room: Room = { full: false };
      const nold = p[0].pins.length;
      const miss = this.#parkedMiss(c, p[0].e, room, p[0], p[0].arrived);
      this.#unpin(p[0], nold);
      if (miss) {
        miss.waiting.push(key);
        return;
      }
      if (room.full) {
        this.#room.push(key);
        return;
      }
      const held = p.shift()!;
      this.#out.push(held.e);
      this.#unpin(held, held.pins.length);
    }
    this.#parks.delete(key);
  }

  // Learn KEYED, the /sys/schema record of the type number APPTYPE
  // (lib_x2cli's AppmsgLearn).  The record settles the number known, and one
  // that names another number, or no row, settles it unknown.  A record that
  // no record of the app named before is learned, and never asked for.
  #learnAppmsg(c: Client, apptype: number, keyed: x2.KeyedMsg) {
    const ssim = keyed.flags.del ? null : Decode(x2.SsimMsg_Decode, keyed.payload);
    const tup = ReadTuple(ssim ? ssim.data : "");
    const layout = ReadUuid(tup.get("appmsg"));
    const read = tup.head === "x2db.appmsg" && layout !== null && ReadAppmsgType(tup.get("type")) === apptype;
    const record = this.#find(SchemaIdText(GetAppmsgSchemaId(apptype)), apptype);
    if (read) {
      record.layoutId = SchemaIdText(layout!);
    }
    this.#settle(c, record, read ? "known" : "unknown", true);
  }

  // Learn MSG, the schema /sys/schema holds under key ID (SchemaLearn).  A
  // schema whose key is not the id of its own text settles unknown.  A schema
  // that no record named before is learned, and never asked for.  An id
  // already settled stays as it is.
  #learnSchema(c: Client, id: string, msg: x2.SchemaMsg) {
    const e = this.#find(id, 0);
    if (e.state === "known" || e.state === "unknown") {
      return;
    }
    const badid = SchemaIdText(GetSchemaId(msg.kind.value, msg.name, msg.text)) !== id;
    if (!badid && msg.kind.value === x2.SchemakindEnum.openacr) {
      const text = dec.decode(msg.text);
      const [layout, why] = OpenacrMsgMaybe(msg.name, text);
      const fields: Msgfield[] = [];
      let bad = why !== "";
      for (const line of text.split("\n").slice(1)) {
        const row = !bad && line !== "" ? ReadMsgfield(line) : null;
        if (!bad && line !== "" && (row === null || MsgfieldMsg(row) !== layout!.ctype)) {
          bad = true;
        } else if (row) {
          fields.push(row);
        }
      }
      if (!bad) {
        e.msg = layout;
        e.fields = fields;
      }
    }
    this.#settle(c, e, badid ? "unknown" : "known", true);
  }

  // Learn each record of REC, the records of an answer to a key query of the
  // loader's.
  #learnAnswer(c: Client, rec: Uint8Array) {
    for (const r of Frames(rec)) {
      const t = MsgType(r) === x2.x2_Msgtype.Txnmsg ? Decode(x2.Txnmsg_Decode, r) : null;
      const keyeds = t ? Frames(t.payload) : MsgType(r) === x2.x2_Msgtype.KeyedMsg ? [r] : [];
      for (const k of keyeds) {
        const keyed = MsgType(k) === x2.x2_Msgtype.KeyedMsg ? Decode(x2.KeyedMsg_Decode, k) : null;
        if (!keyed) {
          continue;
        }
        const apptype = AppmsgKeyMaybe(keyed.key);
        const id = ReadUuid(keyed.key);
        const schema = keyed.flags.del || MsgType(keyed.payload) !== x2.x2_Msgtype.SchemaMsg ? null : Decode(x2.SchemaMsg_Decode, keyed.payload);
        if (apptype !== null) {
          this.#learnAppmsg(c, apptype, keyed);
        } else if (id && schema) {
          this.#learnSchema(c, SchemaIdText(id), schema);
        } else if (id) {
          this.#missed(c, SchemaIdText(id), true);
        }
      }
    }
  }

  // Take event E of client C, and return the events the app acts on, in
  // order.  The loader's own events -- the open of /sys/schema, its key queries
  // and their answers -- return none.  A fetched record, or a query answer, that
  // needs a schema not settled yet is held back with every later event of its
  // request, and the events a settled schema releases return with the event
  // that settled it.  The first login opens /sys/schema for read; the client
  // opens it again after a lost connection.
  handle(c: Client, e: ClientEvent): ClientEvent[] {
    this.#out = [];
    if (e.kind === "authok") {
      if (this.#open === null) {
        const rid = c.open("/sys/schema", { mode: "read" });
        this.#open = typeof rid === "bigint" ? rid : null;
      }
      this.#out.push(e);
    } else if (e.kind === "opened" && e.rid === this.#open) {
      this.#sid = e.sid;
      this.#askDrain(c);
    } else if (e.kind === "openend" && e.rid === this.#open) {
      // the loader's own
    } else if (e.kind === "disconnected") {
      // a key query out on the lost connection is answered nowhere, so it is
      // asked again once /sys/schema opens again
      for (const id of this.#askBy.values()) {
        const a = this.#entries.get(id)!;
        a.ask = null;
        a.state = "ask";
        this.#asks.push(id);
      }
      this.#askBy.clear();
      this.#sid = null;
      this.#out.push(e);
    } else if (e.kind === "gwerror" && this.#open !== null && e.rid === this.#open) {
      this.#refused = true;
      for (const id of [...this.#asks, ...this.#askBy.values()]) {
        this.#missed(c, id, false);
      }
    } else if (e.kind === "gwerror" && e.rid !== null && this.#askBy.has(e.rid)) {
      this.#missed(c, this.#askBy.get(e.rid)!, false);
    } else if (e.kind === "gwmsg") {
      this.#gwMsg(c, e);
    } else if (e.kind === "records") {
      const room: Room = { full: false };
      const now = Date.now();
      const miss = this.#miss(c, e.txn, room, null, now);
      if (!this.#park(ParkKey(e.rid), e, miss, room.full, now)) {
        this.#out.push(e);
      }
    } else if (e.kind === "fetchend" || e.kind === "gap") {
      if (!this.#park(ParkKey(e.rid), e, null, false, Date.now())) {
        this.#out.push(e);
      }
    } else {
      this.#out.push(e);
    }
    return this.#out;
  }

  // Take the gateway message event E.  An answer to a key query of the
  // loader's is the loader's, and so is its end, which settles a schema still
  // asked unknown.  An answer to the app's query is held back while one of its
  // records needs a schema, and its end behind it (SchemaQueryEnd).
  #gwMsg(c: Client, e: Extract<ClientEvent, { kind: "gwmsg" }>) {
    const typ = MsgType(e.msg);
    const answer = typ === x2.x2_Msgtype.GUQueryRecMsg ? Decode(x2.GUQueryRecMsg_Decode, e.msg) : null;
    const end = typ === x2.x2_Msgtype.GUEndRequestMsg ? Decode(x2.GUEndRequestMsg_Decode, e.msg) : null;
    const rid = (answer ?? end)?.request_id.value ?? null;
    const ours = rid !== null ? this.#askBy.get(rid) : undefined;
    if (ours !== undefined && answer) {
      this.#learnAnswer(c, answer.rec);
    } else if (ours !== undefined) {
      this.#missed(c, ours, true);
    } else if (answer || end) {
      const held = { ...e, msg: e.msg.slice() };
      const room: Room = { full: false };
      const now = Date.now();
      const miss = answer ? this.#parkedMiss(c, held, room, null, now) : null;
      if (!this.#park(ParkKey(rid), held, miss, room.full, now)) {
        this.#out.push(e);
      }
    } else {
      this.#out.push(e);
    }
  }

  // The field at PATH of MSG, the bytes of a message the app read on client C,
  // a payload or a wrapper around one, with the value as WANT, a FieldkindEnum
  // value, asks for it (lib_x2cli's FieldGet).  A field reads as absent, with
  // the reason, when no field is at the path, when its value is of another type
  // or is no scalar, and when the payload does not decode.
  field(c: Client, msg: Uint8Array, path: string, want: number = FieldkindEnum.any): Fieldval {
    const ret = this.#findField(c, msg, path);
    return ret.absent.value === AbsentEnum.none && want !== FieldkindEnum.any && ret.kind.value !== want
      ? Absent(AbsentEnum.mismatch)
      : ret;
  }

  // Read PATH out of MSG on client C, looking through every wrapper on the way
  // (lib_x2cli's FindField).
  #findField(c: Client, msg: Uint8Array, path: string): Fieldval {
    const attr = path.startsWith("@") ? path.slice(1) : null;
    const T = x2.x2_Msgtype;
    for (;;) {
      if (msg.length < 8) {
        return Absent(AbsentEnum.missing);
      }
      const typ = MsgType(msg);
      let payload: Uint8Array;
      if (typ === T.KeyedMsg || typ === T.HeadersMsg || typ === T.EventTimeMsg) {
        const keyed = typ === T.KeyedMsg ? Decode(x2.KeyedMsg_Decode, msg) : null;
        const headers = typ === T.HeadersMsg ? Decode(x2.HeadersMsg_Decode, msg) : null;
        const dated = typ === T.EventTimeMsg ? Decode(x2.EventTimeMsg_Decode, msg) : null;
        const wrapper = keyed ?? headers ?? dated;
        if (!wrapper) {
          return Absent(AbsentEnum.unparsed);
        }
        if (keyed && attr === "key") {
          return Str(keyed.key);
        }
        const value = headers && attr !== null ? FindHeader(HeaderBlock(msg), attr) : null;
        if (value !== null) {
          return Str(value);
        }
        payload = wrapper.payload;
      } else if (attr !== null) {
        return Absent(AbsentEnum.missing);
      } else if (typ === T.RawMsg || typ === T.TextMsg) {
        const text = typ === T.RawMsg ? Decode(x2.RawMsg_Decode, msg) : Decode(x2.TextMsg_Decode, msg);
        const data = text === null ? "" : typeof text.data === "string" ? text.data : dec.decode(text.data);
        return text === null ? Absent(AbsentEnum.unparsed) : path === "" ? Str(data) : Absent(AbsentEnum.missing);
      } else {
        const apptype = c.appmsgClusterType(msg);
        if (!apptype) {
          // a JSON, Avro or protobuf body is not decoded here, and every other
          // message is no payload format a field read reads
          return Absent(AbsentEnum.unparsed);
        }
        // an app's message: its type number names a record on /sys/schema, and
        // the record names the layout
        const record = this.#entries.get(SchemaIdText(GetAppmsgSchemaId(apptype)));
        const layout = record && record.state === "known" ? this.#entries.get(record.layoutId) : undefined;
        return OpenacrField(msg, apptype, layout, path);
      }
      const inner = Frames(payload);
      if (inner.length === 0) {
        return Absent(AbsentEnum.missing);
      }
      msg = inner[0];
    }
  }
}

// The field at PATH of BODY, an app's openacr message whose type number on the
// cluster is MSGTYPE, read by the entry LAYOUT (lib_x2cli's OpenacrField).
function OpenacrField(body: Uint8Array, msgtype: number, layout: Entry | undefined, path: string): Fieldval {
  if (!layout || layout.msg === null) {
    return Absent(AbsentEnum.unparsed);
  }
  const row = layout.fields.find((f) => MsgfieldName(f) === path);
  if (!row) {
    return Absent(AbsentEnum.missing);
  }
  // the reads check the header's type against the field's, and a record
  // reaches the app under the app's own number
  const msg = body.slice();
  const view = new DataView(msg.buffer);
  view.setUint32(0, msgtype, true);
  const fld = { ...row, msgtype };
  const len = Math.min(view.getUint32(4, true), msg.length);
  const fixed = fld.fldtype === FldtypeEnum.fixed;
  const inside = fld.offset >= 0 && fld.width >= 0 && fld.offset + fld.width <= len;
  const unparsed = Absent(AbsentEnum.unparsed);
  if (IndexfldIntQ(fld)) {
    const v = IndexfldIdMaybe(fld, msg);
    return v === null ? unparsed : Val(FieldkindEnum.int_, BigInt.asIntN(64, v));
  }
  if (fixed && ["i8", "i16", "i32", "i64"].includes(fld.arg) && fld.width >= 1 && fld.width <= 8) {
    if (!inside) {
      return unparsed;
    }
    let raw = 0n;
    for (let i = 0; i < fld.width; i++) {
      raw |= BigInt(msg[fld.offset + i]) << BigInt(8 * i);
    }
    return Val(FieldkindEnum.int_, BigInt.asIntN(8 * fld.width, raw));
  }
  if (fixed && fld.arg === "bool" && fld.width === 1) {
    return inside ? Val(FieldkindEnum.bool_, msg[fld.offset] !== 0 ? 1n : 0n) : unparsed;
  }
  if (fixed && ["f32", "float", "f64", "double"].includes(fld.arg) && (fld.width === 4 || fld.width === 8)) {
    if (!inside) {
      return unparsed;
    }
    const d = fld.width === 4 ? view.getFloat32(fld.offset, true) : view.getFloat64(fld.offset, true);
    return Val(FieldkindEnum.float_, 0n, d);
  }
  if (IndexfldBytesQ(fld)) {
    const key = IndexfldKeyMaybe(fld, msg);
    return key === null ? unparsed : Str(dec.decode(key));
  }
  return Absent(AbsentEnum.mismatch);
}
