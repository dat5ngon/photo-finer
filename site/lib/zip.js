// Store-only ZIP writer: JPEG and WebP are already compressed, so deflate would gain nothing.
// Parts stay well under the 4 GB and 65,535-entry limits of plain ZIP, so ZIP64 is never needed.
const MAX_PART_BYTES = 1.5 * 1024 ** 3;
const MAX_ENTRIES = 60_000;
const UTF8_FLAG = 0x0800;

export class ZipBuilder {
  #parts = [];
  #central = [];
  #centralSize = 0;
  #offset = 0;
  count = 0;

  /** True when one more entry of this size still fits in this part. */
  fits(byteLength) {
    return this.count === 0 || (this.count < MAX_ENTRIES && this.#offset + byteLength + 64 * 1024 < MAX_PART_BYTES);
  }

  /** @param {string} name @param {Blob} blob @param {number} crc CRC-32 of the blob's bytes */
  add(name, blob, crc, date = new Date()) {
    const nameBytes = new TextEncoder().encode(name);
    const { time, day } = dosDateTime(date);

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, UTF8_FLAG, true);
    local.setUint16(8, 0, true);
    local.setUint16(10, time, true);
    local.setUint16(12, day, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, blob.size, true);
    local.setUint32(22, blob.size, true);
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true);
    this.#parts.push(local.buffer, nameBytes, blob);

    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    central.setUint16(6, 20, true);
    central.setUint16(8, UTF8_FLAG, true);
    central.setUint16(10, 0, true);
    central.setUint16(12, time, true);
    central.setUint16(14, day, true);
    central.setUint32(16, crc, true);
    central.setUint32(20, blob.size, true);
    central.setUint32(24, blob.size, true);
    central.setUint16(28, nameBytes.length, true);
    // Extra, comment, disk, internal and external attributes stay 0.
    central.setUint32(42, this.#offset, true);
    this.#central.push(central.buffer, nameBytes);
    this.#centralSize += 46 + nameBytes.length;

    this.#offset += 30 + nameBytes.length + blob.size;
    this.count++;
  }

  /** @returns {Blob} the finished archive */
  finish() {
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, this.count, true);
    end.setUint16(10, this.count, true);
    end.setUint32(12, this.#centralSize, true);
    end.setUint32(16, this.#offset, true);
    return new Blob([...this.#parts, ...this.#central, end.buffer], { type: 'application/zip' });
  }
}

function dosDateTime(date) {
  const year = Math.max(1980, date.getFullYear());
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    day: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}
