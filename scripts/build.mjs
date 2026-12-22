import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const rootDir = process.cwd();
const distDir = path.join(rootDir, 'dist');
const args = process.argv.slice(2);
const shouldVerify = args.includes('--verify');
const keyArgIdx = args.indexOf('--key');
const keyPathArg = keyArgIdx !== -1 ? args[keyArgIdx + 1] : null;

const RUNTIME_DIRS = ['_locales', 'data', 'mcp', 'network', 'plugins'];
const RUNTIME_FILES = ['context.js', 'worker.js', 'LICENSE'];

/* IEEE 802.3 CRC-32 */
const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let j = 0; j < 8; j += 1) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  crcTable[i] = c >>> 0;
}

const crc32 = buf => {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
};

const toDosDateTime = date => {
  const year = Math.max(1980, date.getUTCFullYear());
  const dosDate = ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate();
  const dosTime = (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | Math.floor(date.getUTCSeconds() / 2);
  return {dosDate, dosTime};
};

const listFilesRecursive = (baseDir, curDir = baseDir) => {
  const out = [];
  for (const entry of fs.readdirSync(curDir, {withFileTypes: true})) {
    const full = path.join(curDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(baseDir, full));
    }
    else if (entry.isFile()) {
      out.push({
        full,
        posix: path.relative(baseDir, full).replaceAll('\\', '/')
      });
    }
  }
  return out.sort((a, b) => a.posix.localeCompare(b.posix));
};

/* Pure Node.js deterministic ZIP writer (deflate + CRC-32 + POSIX paths) */
const buildZip = sourceDir => {
  const entries = listFilesRecursive(sourceDir);
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const {dosDate, dosTime} = toDosDateTime(new Date('2026-01-01T00:00:00Z'));

  for (const {full, posix} of entries) {
    const nameBuf = Buffer.from(posix, 'utf8');
    const raw = fs.readFileSync(full);
    const checksum = crc32(raw);
    const deflated = zlib.deflateRawSync(raw, {level: 9});
    const useDeflate = deflated.length < raw.length;
    const method = useDeflate ? 8 : 0;
    const dataBuf = useDeflate ? deflated : raw;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x0800, 6); // UTF-8 filename
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(checksum, 14);
    lfh.writeUInt32LE(dataBuf.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localParts.push(lfh, nameBuf, dataBuf);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(dosTime, 12);
    cdh.writeUInt16LE(dosDate, 14);
    cdh.writeUInt32LE(checksum, 16);
    cdh.writeUInt32LE(dataBuf.length, 20);
    cdh.writeUInt32LE(raw.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);

    centralParts.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + dataBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
};

/* Minimal protobuf helpers for CRX3 */
const encodeVarint = n => {
  const bytes = [];
  let v = n >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return Buffer.from(bytes);
};

const encodeBytesField = (fieldNumber, payload) => {
  const tag = encodeVarint((fieldNumber << 3) | 2);
  const len = encodeVarint(payload.length);
  return Buffer.concat([tag, len, payload]);
};

const readVarint = (buf, offset) => {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (pos < buf.length) {
    const byte = buf[pos++];
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return {value: result >>> 0, nextOffset: pos};
    }
    shift += 7;
  }
  throw new Error('Truncated protobuf varint');
};

const parseBytesFields = buf => {
  const fields = [];
  let pos = 0;
  while (pos < buf.length) {
    const tag = readVarint(buf, pos);
    pos = tag.nextOffset;
    const fieldNumber = tag.value >>> 3;
    const wireType = tag.value & 0x07;
    if (wireType !== 2) {
      throw new Error(`Unexpected protobuf wire type ${wireType} for field ${fieldNumber}`);
    }
    const len = readVarint(buf, pos);
    pos = len.nextOffset;
    const value = buf.subarray(pos, pos + len.value);
    pos += len.value;
    fields.push({fieldNumber, value});
  }
  return fields;
};

const uint32LE = n => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0, 0);
  return b;
};

const loadSigningKeys = () => {
  let pem = '';
  if (keyPathArg) {
    pem = fs.readFileSync(path.resolve(keyPathArg), 'utf8');
  }
  else if (process.env.CHROME_EXTENSION_KEY?.trim()) {
    const raw = process.env.CHROME_EXTENSION_KEY.trim();
    pem = raw.includes('BEGIN') ? raw : Buffer.from(raw, 'base64').toString('utf8');
  }
  if (pem) {
    const privateKey = crypto.createPrivateKey(pem);
    const publicKey = crypto.createPublicKey(privateKey);
    return {privateKey, publicKey, ephemeral: false};
  }
  const {privateKey, publicKey} = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048
  });
  return {privateKey, publicKey, ephemeral: true};
};

const buildCrx3 = (zipBuffer, privateKey, publicKey) => {
  const spkiDer = publicKey.export({type: 'spki', format: 'der'});
  const crxId = crypto.createHash('sha256').update(spkiDer).digest().subarray(0, 16);
  const signedHeaderData = encodeBytesField(1, crxId);

  const signaturePayload = Buffer.concat([
    Buffer.from('CRX3 SignedData\0', 'ascii'),
    uint32LE(signedHeaderData.length),
    signedHeaderData,
    zipBuffer
  ]);
  const signature = crypto.sign('sha256', signaturePayload, privateKey);

  const keyProof = Buffer.concat([
    encodeBytesField(1, spkiDer),
    encodeBytesField(2, signature)
  ]);
  const crxHeader = Buffer.concat([
    encodeBytesField(2, keyProof),
    encodeBytesField(10000, signedHeaderData)
  ]);

  return {
    crx: Buffer.concat([
      Buffer.from('Cr24', 'ascii'),
      uint32LE(3),
      uint32LE(crxHeader.length),
      crxHeader,
      zipBuffer
    ]),
    extensionId: [...crxId].map(b => String.fromCharCode(97 + (b >> 4)) + String.fromCharCode(97 + (b & 0x0f))).join('')
  };
};

/* Verification helpers */
const verifyZip = (zipPath, expectedTarget) => {
  const buf = fs.readFileSync(zipPath);
  const eocdOffset = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(eocdOffset >= 0, `Invalid ZIP (missing EOCD): ${zipPath}`);

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const entries = new Map();
  let pos = cdOffset;

  for (let i = 0; i < totalEntries; i += 1) {
    assert.equal(buf.readUInt32LE(pos), 0x02014b50, 'Invalid CDH signature');
    const method = buf.readUInt16LE(pos + 10);
    const expectedCrc = buf.readUInt32LE(pos + 16);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const lfhOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');

    assert.equal(name.includes('\\'), false, `Backslash path in ZIP: ${name}`);
    assert.equal(name.startsWith('scripts/'), false, `Dev script leaked into ZIP: ${name}`);
    assert.equal(name.startsWith('.github/'), false, `CI folder leaked into ZIP: ${name}`);
    assert.notEqual(name, 'manifest-firefox.json', 'manifest-firefox.json must not appear in built archive');

    assert.equal(buf.readUInt32LE(lfhOffset), 0x04034b50, `Invalid LFH signature for ${name}`);
    const lfhNameLen = buf.readUInt16LE(lfhOffset + 26);
    const lfhExtraLen = buf.readUInt16LE(lfhOffset + 28);
    const dataStart = lfhOffset + 30 + lfhNameLen + lfhExtraLen;
    const compData = buf.subarray(dataStart, dataStart + compSize);
    const rawData = method === 8 ? zlib.inflateRawSync(compData) : compData;

    assert.equal(rawData.length, uncompSize, `Size mismatch for ${name}`);
    assert.equal(crc32(rawData), expectedCrc, `CRC-32 mismatch for ${name}`);

    entries.set(name, rawData);
    pos += 46 + nameLen + extraLen + commentLen;
  }

  assert.ok(entries.has('manifest.json'), `manifest.json missing from ${zipPath}`);
  assert.ok(entries.has('plugins/season-pilot/core.js'), `season-pilot/core.js missing from ${zipPath}`);
  assert.ok(entries.has('data/job/season/orchestrator.js'), `season/orchestrator.js missing from ${zipPath}`);
  assert.ok(entries.has('data/job/season/page-agent.js'), `season/page-agent.js missing from ${zipPath}`);
  assert.ok(entries.has('data/job/season/picker.js'), `season/picker.js missing from ${zipPath}`);

  const manifest = JSON.parse(entries.get('manifest.json').toString('utf8'));
  if (expectedTarget === 'chrome') {
    assert.ok(manifest.background?.service_worker, 'Chrome archive manifest missing background.service_worker');
  }
  else {
    assert.ok(Array.isArray(manifest.background?.scripts), 'Firefox archive manifest missing background.scripts');
    assert.ok(manifest.browser_specific_settings?.gecko?.id, 'Firefox archive manifest missing gecko.id');
  }
  return entries.size;
};

const verifyCrx3 = (crxPath, expectedZipBuf) => {
  const buf = fs.readFileSync(crxPath);
  assert.equal(buf.subarray(0, 4).toString('ascii'), 'Cr24', 'Invalid CRX magic');
  assert.equal(buf.readUInt32LE(4), 3, 'CRX version must be 3');
  const headerLen = buf.readUInt32LE(8);
  const headerBuf = buf.subarray(12, 12 + headerLen);
  const zipPayload = buf.subarray(12 + headerLen);
  assert.ok(zipPayload.equals(expectedZipBuf), 'CRX embedded ZIP payload does not match chrome.zip');

  const headerFields = parseBytesFields(headerBuf);
  const proofField = headerFields.find(f => f.fieldNumber === 2);
  const signedField = headerFields.find(f => f.fieldNumber === 10000);
  assert.ok(proofField && signedField, 'CRX3 header missing required fields');

  const proofFields = parseBytesFields(proofField.value);
  const pubKeyDer = proofFields.find(f => f.fieldNumber === 1)?.value;
  const signature = proofFields.find(f => f.fieldNumber === 2)?.value;
  assert.ok(pubKeyDer && signature, 'CRX3 AsymmetricKeyProof missing key or signature');

  const pubKey = crypto.createPublicKey({key: pubKeyDer, format: 'der', type: 'spki'});
  const verifyPayload = Buffer.concat([
    Buffer.from('CRX3 SignedData\0', 'ascii'),
    uint32LE(signedField.value.length),
    signedField.value,
    zipPayload
  ]);
  const valid = crypto.verify('sha256', verifyPayload, pubKey, signature);
  assert.equal(valid, true, 'CRX3 RSA-SHA256 signature verification failed');
};

const copyTarget = (targetDir, manifestFileName) => {
  fs.mkdirSync(targetDir, {recursive: true});
  for (const dir of RUNTIME_DIRS) {
    const src = path.join(rootDir, dir);
    if (fs.existsSync(src)) {
      fs.cpSync(src, path.join(targetDir, dir), {recursive: true});
    }
  }
  for (const file of RUNTIME_FILES) {
    const src = path.join(rootDir, file);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(targetDir, file));
    }
  }
  fs.copyFileSync(path.join(rootDir, manifestFileName), path.join(targetDir, 'manifest.json'));
};

// Run build
const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'manifest.json'), 'utf8'));
const version = manifest.version;
const prefix = `DFWDownloader-v${version}`;

fs.rmSync(distDir, {recursive: true, force: true});
const chromeDir = path.join(distDir, 'chrome');
const firefoxDir = path.join(distDir, 'firefox');

copyTarget(chromeDir, 'manifest.json');
copyTarget(firefoxDir, 'manifest-firefox.json');

const chromeZipBuf = buildZip(chromeDir);
const firefoxZipBuf = buildZip(firefoxDir);

const chromeZipPath = path.join(distDir, `${prefix}-chrome.zip`);
const chromeCrxPath = path.join(distDir, `${prefix}-chrome.crx`);
const firefoxZipPath = path.join(distDir, `${prefix}-firefox.zip`);
const firefoxXpiPath = path.join(distDir, `${prefix}-firefox.xpi`);

fs.writeFileSync(chromeZipPath, chromeZipBuf);
fs.writeFileSync(firefoxZipPath, firefoxZipBuf);
fs.writeFileSync(firefoxXpiPath, firefoxZipBuf);

const {privateKey, publicKey, ephemeral} = loadSigningKeys();
const {crx, extensionId} = buildCrx3(chromeZipBuf, privateKey, publicKey);
fs.writeFileSync(chromeCrxPath, crx);

const fmtKb = bytes => `${(bytes / 1024).toFixed(1)} KB`;
console.log(`Built ${prefix}:`);
console.log(`  dist/chrome/ (unpacked)`);
console.log(`  dist/firefox/ (unpacked)`);
console.log(`  dist/${path.basename(chromeZipPath)} (${fmtKb(chromeZipBuf.length)})`);
console.log(`  dist/${path.basename(chromeCrxPath)} (${fmtKb(crx.length)}, id=${extensionId})`);
console.log(`  dist/${path.basename(firefoxZipPath)} (${fmtKb(firefoxZipBuf.length)})`);
console.log(`  dist/${path.basename(firefoxXpiPath)} (${fmtKb(firefoxZipBuf.length)})`);

if (ephemeral) {
  console.log('Note: Generated ephemeral RSA-2048 key for CRX3. Set CHROME_EXTENSION_KEY secret for a stable extension ID.');
}

if (shouldVerify) {
  const cCount = verifyZip(chromeZipPath, 'chrome');
  const fCount = verifyZip(firefoxZipPath, 'firefox');
  const xCount = verifyZip(firefoxXpiPath, 'firefox');
  verifyCrx3(chromeCrxPath, chromeZipBuf);
  console.log(`Verified: chrome.zip (${cCount} entries), firefox.zip (${fCount} entries), firefox.xpi (${xCount} entries), chrome.crx (CRX3 RSA-SHA256 OK)`);
}
