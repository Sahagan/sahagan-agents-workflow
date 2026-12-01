// Synthetic font bytes for tests — generated in memory, never a real font, never committed as a binary.
// A minimal SFNT: offset table + one `name` table carrying nameID 1 (family) in UTF-16BE (platform 3).
// It is enough for header/magic validation and name-table parsing; browsers would reject it as a font.
export const syntheticFont = ({ family = 'Test Sans', magic = 0x00010000 } = {}) => {
  const str = Buffer.from(family, 'utf16le').swap16(); // UTF-16BE
  const nameTable = Buffer.alloc(6 + 12 + str.length);
  nameTable.writeUInt16BE(0, 0); // format
  nameTable.writeUInt16BE(1, 2); // count
  nameTable.writeUInt16BE(18, 4); // string storage offset
  nameTable.writeUInt16BE(3, 6); // platform: Windows
  nameTable.writeUInt16BE(1, 8); // encoding: Unicode BMP
  nameTable.writeUInt16BE(0x409, 10); // language
  nameTable.writeUInt16BE(1, 12); // nameID 1 = family
  nameTable.writeUInt16BE(str.length, 14);
  nameTable.writeUInt16BE(0, 16);
  str.copy(nameTable, 18);
  const head = Buffer.alloc(12 + 16);
  head.writeUInt32BE(magic, 0);
  head.writeUInt16BE(1, 4); // numTables
  head.write('name', 12, 'latin1');
  head.writeUInt32BE(0, 16); // checksum (unchecked)
  head.writeUInt32BE(head.length, 20); // offset
  head.writeUInt32BE(nameTable.length, 24); // length
  return Buffer.concat([head, nameTable]);
};

export const OTTO = 0x4f54544f;
export const syntheticWoff2 = () => Buffer.concat([Buffer.from('wOF2', 'latin1'), Buffer.alloc(60)]);
