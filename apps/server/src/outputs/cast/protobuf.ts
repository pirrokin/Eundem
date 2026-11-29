/**
 * Encodeur / décodeur protobuf minimal pour le message CASTV2 `CastMessage` (cast_channel.proto), sans dépendance :
 *   1 protocol_version (enum, 0 = CASTV2_1_0)   2 source_id   3 destination_id   4 namespace
 *   5 payload_type (enum, 0 = STRING, 1 = BINARY)   6 payload_utf8   7 payload_binary
 * Sur le fil, chaque message est précédé de sa longueur (uint32 big-endian).
 */

export interface CastMessage {
  protocolVersion: number;
  sourceId: string;
  destinationId: string;
  namespace: string;
  /** 0 = STRING (payloadUtf8), 1 = BINARY (payloadBinary). */
  payloadType: number;
  payloadUtf8?: string;
  payloadBinary?: Uint8Array;
}

/** Garde-fou contre une longueur de trame aberrante (les messages Cast font quelques Kio). */
export const MAX_FRAME_BYTES = 1024 * 1024;

const WIRE_VARINT = 0;
const WIRE_FIXED64 = 1;
const WIRE_LENGTH = 2;
const WIRE_FIXED32 = 5;

function varint(value: number): Buffer {
  if (!Number.isInteger(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) {
    throw new RangeError(`varint invalide : ${value}`);
  }
  const bytes: number[] = [];
  let v = value;
  while (v > 0x7f) {
    bytes.push((v % 128) | 0x80);
    v = Math.floor(v / 128);
  }
  bytes.push(v);
  return Buffer.from(bytes);
}

function key(field: number, wire: number): Buffer {
  return varint(field * 8 + wire);
}

function lengthDelimited(field: number, data: Uint8Array): Buffer[] {
  return [key(field, WIRE_LENGTH), varint(data.length), Buffer.from(data.buffer, data.byteOffset, data.byteLength)];
}

/** Encode un CastMessage (sans l'en-tête de longueur). */
export function encodeCastMessage(msg: CastMessage): Buffer {
  const parts: Buffer[] = [
    key(1, WIRE_VARINT),
    varint(msg.protocolVersion),
    ...lengthDelimited(2, Buffer.from(msg.sourceId, 'utf8')),
    ...lengthDelimited(3, Buffer.from(msg.destinationId, 'utf8')),
    ...lengthDelimited(4, Buffer.from(msg.namespace, 'utf8')),
    key(5, WIRE_VARINT),
    varint(msg.payloadType),
  ];
  if (msg.payloadUtf8 !== undefined) parts.push(...lengthDelimited(6, Buffer.from(msg.payloadUtf8, 'utf8')));
  if (msg.payloadBinary !== undefined) parts.push(...lengthDelimited(7, msg.payloadBinary));
  return Buffer.concat(parts);
}

/** Décode un CastMessage ; les champs inconnus sont ignorés. Lève une erreur si le message est tronqué. */
export function decodeCastMessage(buf: Uint8Array): CastMessage {
  const view = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  let pos = 0;

  const readVarint = (): number => {
    let result = 0;
    let factor = 1;
    for (;;) {
      if (pos >= view.length) throw new Error('CastMessage tronqué (varint)');
      const b = view[pos++]!;
      result += (b & 0x7f) * factor;
      if ((b & 0x80) === 0) return result;
      factor *= 128;
      if (factor > 2 ** 63) throw new Error('CastMessage invalide (varint trop long)');
    }
  };

  const msg: CastMessage = { protocolVersion: 0, sourceId: '', destinationId: '', namespace: '', payloadType: 0 };
  while (pos < view.length) {
    const k = readVarint();
    const field = Math.floor(k / 8);
    const wire = k % 8;
    switch (wire) {
      case WIRE_VARINT: {
        const v = readVarint();
        if (field === 1) msg.protocolVersion = v;
        else if (field === 5) msg.payloadType = v;
        break;
      }
      case WIRE_LENGTH: {
        const len = readVarint();
        if (pos + len > view.length) throw new Error('CastMessage tronqué (champ)');
        const bytes = view.subarray(pos, pos + len);
        pos += len;
        if (field === 2) msg.sourceId = bytes.toString('utf8');
        else if (field === 3) msg.destinationId = bytes.toString('utf8');
        else if (field === 4) msg.namespace = bytes.toString('utf8');
        else if (field === 6) msg.payloadUtf8 = bytes.toString('utf8');
        else if (field === 7) msg.payloadBinary = Uint8Array.from(bytes);
        break;
      }
      case WIRE_FIXED64:
        pos += 8;
        break;
      case WIRE_FIXED32:
        pos += 4;
        break;
      default:
        throw new Error(`CastMessage invalide (type de champ ${wire})`);
    }
    if (pos > view.length) throw new Error('CastMessage tronqué');
  }
  return msg;
}

/** Message prêt à envoyer : en-tête de longueur + CastMessage. */
export function encodeFrame(msg: CastMessage): Buffer {
  const body = encodeCastMessage(msg);
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length, 0);
  return Buffer.concat([header, body]);
}

/** Message JSON (payload_type STRING), le cas de tous les espaces de noms utilisés ici. */
export function jsonMessage(namespace: string, sourceId: string, destinationId: string, payload: unknown): CastMessage {
  return {
    protocolVersion: 0,
    sourceId,
    destinationId,
    namespace,
    payloadType: 0,
    payloadUtf8: JSON.stringify(payload),
  };
}

/** Réassemble les trames d'un flux TCP/TLS découpé arbitrairement. */
export class FrameDecoder {
  private buffer: Buffer = Buffer.alloc(0);

  push(chunk: Uint8Array): CastMessage[] {
    const data = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    this.buffer = this.buffer.length > 0 ? Buffer.concat([this.buffer, data]) : Buffer.from(data);
    const out: CastMessage[] = [];
    while (this.buffer.length >= 4) {
      const len = this.buffer.readUInt32BE(0);
      if (len > MAX_FRAME_BYTES) throw new Error(`Trame CASTV2 trop grande (${len} octets)`);
      if (this.buffer.length < 4 + len) break;
      out.push(decodeCastMessage(this.buffer.subarray(4, 4 + len)));
      this.buffer = this.buffer.subarray(4 + len);
    }
    return out;
  }

  /** Octets en attente d'une trame complète. */
  get pending(): number {
    return this.buffer.length;
  }
}
