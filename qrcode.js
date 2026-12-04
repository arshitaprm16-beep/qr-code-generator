// QR code encoder (ISO/IEC 18004, byte mode, versions 1-40). No dependencies.
//
// encodeQR(text) -> { size, version, level, isDark(x, y) }, or null if the text is too long.
// It picks the smallest code that fits at level M or better, then raises the error
// correction as far as that size allows. Level L is used only when nothing else fits.
//
// encodeQR(text, { strongest: true }) always uses level H, so that part of the code can
// be covered by a logo and still scan.
const encodeQR = (() => {
  // Indexed by version; index 0 is unused.
  const LEVELS = {
    L: {
      formatBits: 1,
      eccPerBlock: [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
      blocks: [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
    },
    M: {
      formatBits: 0,
      eccPerBlock: [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
      blocks: [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
    },
    Q: {
      formatBits: 3,
      eccPerBlock: [0, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
      blocks: [0, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
    },
    H: {
      formatBits: 2,
      eccPerBlock: [0, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
      blocks: [0, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
    },
  };

  const MASKS = [
    (x, y) => (x + y) % 2 === 0,
    (x, y) => y % 2 === 0,
    (x, y) => x % 3 === 0,
    (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
    (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
    (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
    (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
  ];

  // ---- Capacity ----

  // Modules left for data and error correction once the fixed patterns are placed.
  function rawModules(version) {
    let n = (16 * version + 128) * version + 64;
    if (version >= 2) {
      const align = Math.floor(version / 7) + 2;
      n -= (25 * align - 10) * align - 55;
      if (version >= 7) n -= 36;
    }
    return n;
  }

  function dataCodewords(version, level) {
    const { eccPerBlock, blocks } = LEVELS[level];
    return Math.floor(rawModules(version) / 8) - eccPerBlock[version] * blocks[version];
  }

  const lengthBits = (version) => (version <= 9 ? 8 : 16);

  function fits(byteCount, version, level) {
    return 4 + lengthBits(version) + byteCount * 8 <= dataCodewords(version, level) * 8;
  }

  function chooseSize(byteCount, strongest) {
    for (const minimum of strongest ? ["H"] : ["M", "L"]) {
      for (let version = 1; version <= 40; version++) {
        if (!fits(byteCount, version, minimum)) continue;
        const level = ["H", "Q"].find((l) => minimum === "M" && fits(byteCount, version, l)) || minimum;
        return { version, level };
      }
    }
    return null;
  }

  // ---- Reed-Solomon error correction over GF(256) ----

  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  for (let i = 0, value = 1; i < 255; i++) {
    EXP[i] = EXP[i + 255] = value;
    LOG[value] = i;
    value = (value << 1) ^ (value & 0x80 ? 0x11d : 0);
  }
  const multiply = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

  // Generator polynomial coefficients, highest power first, leading 1 omitted.
  function generator(degree) {
    const poly = new Uint8Array(degree);
    poly[degree - 1] = 1;
    for (let i = 0; i < degree; i++) {
      for (let j = 0; j < degree; j++) {
        poly[j] = multiply(poly[j], EXP[i]) ^ (j + 1 < degree ? poly[j + 1] : 0);
      }
    }
    return poly;
  }

  function errorCorrection(data, poly) {
    const remainder = new Array(poly.length).fill(0);
    for (const byte of data) {
      const factor = byte ^ remainder.shift();
      remainder.push(0);
      poly.forEach((coefficient, i) => (remainder[i] ^= multiply(coefficient, factor)));
    }
    return remainder;
  }

  // ---- Codewords ----

  function buildCodewords(bytes, version, level) {
    const capacity = dataCodewords(version, level);
    const bits = [];
    const push = (value, count) => {
      for (let i = count - 1; i >= 0; i--) bits.push((value >>> i) & 1);
    };
    push(0b0100, 4); // byte mode
    push(bytes.length, lengthBits(version));
    bytes.forEach((byte) => push(byte, 8));
    push(0, Math.min(4, capacity * 8 - bits.length));
    push(0, (8 - (bits.length % 8)) % 8);

    const data = [];
    for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(""), 2));
    for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) data.push(pad);

    // Split into blocks, add error correction to each, then interleave them.
    const blockCount = LEVELS[level].blocks[version];
    const eccLength = LEVELS[level].eccPerBlock[version];
    const total = Math.floor(rawModules(version) / 8);
    const shortBlocks = blockCount - (total % blockCount);
    const shortLength = Math.floor(total / blockCount) - eccLength;
    const poly = generator(eccLength);

    const dataBlocks = [];
    for (let i = 0, start = 0; i < blockCount; i++) {
      const length = shortLength + (i < shortBlocks ? 0 : 1);
      dataBlocks.push(data.slice(start, start + length));
      start += length;
    }
    const eccBlocks = dataBlocks.map((block) => errorCorrection(block, poly));

    const result = [];
    for (let i = 0; i <= shortLength; i++) {
      for (const block of dataBlocks) if (i < block.length) result.push(block[i]);
    }
    for (let i = 0; i < eccLength; i++) {
      for (const block of eccBlocks) result.push(block[i]);
    }
    return result;
  }

  // ---- Drawing ----

  function alignmentPositions(version) {
    if (version === 1) return [];
    const count = Math.floor(version / 7) + 2;
    const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
    const positions = [6];
    for (let p = version * 4 + 10; positions.length < count; p -= step) positions.splice(1, 0, p);
    return positions;
  }

  function drawFixedPatterns(grid, version) {
    const { size, set } = grid;

    for (let i = 0; i < size; i++) {
      set(6, i, i % 2 === 0);
      set(i, 6, i % 2 === 0);
    }

    for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
      for (let dy = -4; dy <= 4; dy++) {
        for (let dx = -4; dx <= 4; dx++) {
          const x = cx + dx;
          const y = cy + dy;
          const ring = Math.max(Math.abs(dx), Math.abs(dy));
          if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, ring !== 2 && ring !== 4);
        }
      }
    }

    const positions = alignmentPositions(version);
    const last = positions.length - 1;
    positions.forEach((cx, i) =>
      positions.forEach((cy, j) => {
        const onFinder = (i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0);
        if (onFinder) return;
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
          }
        }
      })
    );

    if (version >= 7) {
      let remainder = version;
      for (let i = 0; i < 12; i++) remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25);
      const bits = (version << 12) | remainder;
      for (let i = 0; i < 18; i++) {
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        set(a, b, (bits >>> i) & 1);
        set(b, a, (bits >>> i) & 1);
      }
    }
  }

  function drawFormat({ size, set }, level, mask) {
    const data = (LEVELS[level].formatBits << 3) | mask;
    let remainder = data;
    for (let i = 0; i < 10; i++) remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
    const bits = ((data << 10) | remainder) ^ 0x5412;
    const bit = (i) => (bits >>> i) & 1;

    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6));
    set(8, 8, bit(7));
    set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));

    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, 1);
  }

  function drawCodewords({ size, cells, fixed }, codewords) {
    let i = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5; // skip the vertical timing pattern
      const upward = ((right + 1) & 2) === 0;
      for (let step = 0; step < size; step++) {
        const y = upward ? size - 1 - step : step;
        for (const x of [right, right - 1]) {
          if (fixed[y * size + x] || i >= codewords.length * 8) continue;
          cells[y * size + x] = (codewords[i >>> 3] >>> (7 - (i & 7))) & 1;
          i++;
        }
      }
    }
  }

  function applyMask({ size, cells, fixed }, mask) {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (!fixed[y * size + x] && MASKS[mask](x, y)) cells[y * size + x] ^= 1;
      }
    }
  }

  // Lower is easier for scanners to read.
  function penalty({ size, cells }) {
    let score = 0;
    const lines = [];
    for (let i = 0; i < size; i++) {
      let row = "";
      let column = "";
      for (let j = 0; j < size; j++) {
        row += cells[i * size + j];
        column += cells[j * size + i];
      }
      lines.push(row, column);
    }
    for (const line of lines) {
      for (const run of line.match(/0{5,}|1{5,}/g) || []) score += run.length - 2;
      score += 40 * (line.match(/(?=10111010000|00001011101)/g) || []).length;
    }
    for (let y = 0; y < size - 1; y++) {
      for (let x = 0; x < size - 1; x++) {
        const i = y * size + x;
        const sum = cells[i] + cells[i + 1] + cells[i + size] + cells[i + size + 1];
        if (sum === 0 || sum === 4) score += 3;
      }
    }
    const dark = cells.reduce((total, cell) => total + cell, 0);
    return score + 10 * Math.floor(Math.abs((dark * 100) / cells.length - 50) / 5);
  }

  return function encodeQR(text, { strongest = false } = {}) {
    const bytes = new TextEncoder().encode(text);
    const choice = chooseSize(bytes.length, strongest);
    if (!choice) return null;

    const { version, level } = choice;
    const size = version * 4 + 17;
    const cells = new Uint8Array(size * size);
    const fixed = new Uint8Array(size * size);
    const set = (x, y, dark) => {
      cells[y * size + x] = dark ? 1 : 0;
      fixed[y * size + x] = 1;
    };
    const grid = { size, cells, fixed, set };

    drawFixedPatterns(grid, version);
    drawFormat(grid, level, 0); // reserves the format area before data is placed
    drawCodewords(grid, buildCodewords(bytes, version, level));

    let best = 0;
    let bestScore = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      applyMask(grid, mask);
      drawFormat(grid, level, mask);
      const score = penalty(grid);
      if (score < bestScore) {
        best = mask;
        bestScore = score;
      }
      applyMask(grid, mask); // masking twice restores the original
    }
    applyMask(grid, best);
    drawFormat(grid, level, best);

    return { size, version, level, isDark: (x, y) => cells[y * size + x] === 1 };
  };
})();
