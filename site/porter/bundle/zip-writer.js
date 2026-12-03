// A minimal ZIP writer (stored entries, no compression), so the browser can download a
// converted site without a third-party library. Fixed timestamps keep output repeatable.

/** Builds a ZIP archive in memory. */
export class ZipWriter {
  static CRC_TABLE = ZipWriter.makeCrcTable();
  // 1980-01-01 00:00, the earliest DOS date.
  static DOS_TIME = 0;
  static DOS_DATE = (0 << 9) | (1 << 5) | 1;

  constructor() {
    this.entries = [];
    this.encoder = new TextEncoder();
  }

  add(path, content) {
    const data = typeof content === "string" ? this.encoder.encode(content) : content;
    this.entries.push({ name: this.encoder.encode(path), data: data, crc: ZipWriter.crc32(data) });
  }

  toBytes() {
    const chunks = [];
    const central = [];
    let offset = 0;
    for (const entry of this.entries) {
      const local = this.header(0x04034b50, entry, null);
      chunks.push(local, entry.data);
      central.push(this.header(0x02014b50, entry, offset));
      offset += local.length + entry.data.length;
    }
    const centralSize = central.reduce((sum, chunk) => sum + chunk.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, this.entries.length, true);
    end.setUint16(10, this.entries.length, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);
    return ZipWriter.concat([...chunks, ...central, new Uint8Array(end.buffer)]);
  }

  /** Write a local file header (offset null) or a central directory header. */
  header(signature, entry, offset) {
    const centralHeader = offset !== null;
    const size = centralHeader ? 46 : 30;
    const view = new DataView(new ArrayBuffer(size));
    let at = 0;
    const u16 = (value) => { view.setUint16(at, value, true); at += 2; };
    const u32 = (value) => { view.setUint32(at, value, true); at += 4; };
    u32(signature);
    if (centralHeader) {
      u16(20);
    }
    u16(20);
    u16(0x0800);
    u16(0);
    u16(ZipWriter.DOS_TIME);
    u16(ZipWriter.DOS_DATE);
    u32(entry.crc);
    u32(entry.data.length);
    u32(entry.data.length);
    u16(entry.name.length);
    u16(0);
    if (centralHeader) {
      u16(0);
      u16(0);
      u16(0);
      u32(0);
      u32(offset);
    }
    return ZipWriter.concat([new Uint8Array(view.buffer), entry.name]);
  }

  static concat(chunks) {
    const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
    let at = 0;
    for (const chunk of chunks) {
      out.set(chunk, at);
      at += chunk.length;
    }
    return out;
  }

  static makeCrcTable() {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      table[n] = c >>> 0;
    }
    return table;
  }

  static crc32(data) {
    let crc = 0xffffffff;
    for (const byte of data) {
      crc = ZipWriter.CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }
}
