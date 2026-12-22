/**
    DFWDownloader - Pure JavaScript Streaming Video + Audio Muxer
    Supports MPEG-TS (TS+TS, TS+ADTS AAC) and Fragmented MP4 (fMP4/CMAF).
    Zero external dependencies, MV3 CSP safe.
    License: MIT
*/

(() => {
  /* Sibling URL pairing (e.g. index-v1.m3u8 <-> index-a1.m3u8) */
  const isAudioOnlyUrl = url => {
    const s = String(url || '').toLowerCase();
    return /(?:^|[/._-])a\d+(?:[/._-]|$)|index-a\d+|audio[-_/]|\.m4a(?:[?#]|$)/i.test(s) &&
      !/(?:^|[/._-])v\d+.*a\d+/i.test(s);
  };

  const isVideoOnlyUrl = url => {
    const s = String(url || '').toLowerCase();
    return /(?:^|[/._-])v\d+(?:[/._-]|$)|index-v\d+|video[-_/]/i.test(s) &&
      !/(?:^|[/._-])v\d+.*a\d+/i.test(s);
  };

  const findPairedAudioUrl = (videoUrl, candidateUrls = []) => {
    if (!videoUrl || typeof videoUrl !== 'string') {
      return null;
    }
    let vParsed;
    try {
      vParsed = new URL(videoUrl);
    }
    catch (e) {
      return null;
    }
    const vPath = vParsed.pathname;
    const vDir = vPath.slice(0, vPath.lastIndexOf('/') + 1);
    const vName = vPath.slice(vPath.lastIndexOf('/') + 1);

    const patterns = [
      {re: /^(.*?)([-_/])v(\d+)([-_./].*)$/i, replace: (_, pre, sep, n, post) => `${pre}${sep}a${n}${post}`},
      {re: /^(.*?)([-_/])v(\d+)([-_./].*)$/i, replace: (_, pre, sep, _n, post) => `${pre}${sep}a1${post}`},
      {re: /^(.*?)video(.*)$/i, replace: (_, pre, post) => `${pre}audio${post}`}
    ];

    const candidates = candidateUrls.filter(u => typeof u === 'string' && u !== videoUrl);
    const mapByPath = new Map();
    for (const c of candidates) {
      try {
        const cp = new URL(c);
        if (cp.origin === vParsed.origin) {
          mapByPath.set(cp.pathname, c);
        }
      }
      catch (e) {}
    }

    // 1. Exact pattern swap on filename in same directory
    for (const {re, replace} of patterns) {
      if (re.test(vName)) {
        const targetPath = vDir + vName.replace(re, replace);
        if (mapByPath.has(targetPath)) {
          return mapByPath.get(targetPath);
        }
      }
      if (re.test(vPath)) {
        const targetPath = vPath.replace(re, replace);
        if (mapByPath.has(targetPath)) {
          return mapByPath.get(targetPath);
        }
      }
    }

    // 2. Fallback: same origin + same directory audio-only playlist (when video looks video-only)
    if (isVideoOnlyUrl(videoUrl)) {
      for (const c of candidates) {
        try {
          const cp = new URL(c);
          if (cp.origin === vParsed.origin && cp.pathname.slice(0, cp.pathname.lastIndexOf('/') + 1) === vDir && isAudioOnlyUrl(c)) {
            return c;
          }
        }
        catch (e) {}
      }

      // 3. Fallback: same origin audio-only playlist preferring matching extension (e.g. .m3u8 with .m3u8)
      const vExt = (vName.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
      let crossDirAudio = null;
      for (const c of candidates) {
        try {
          const cp = new URL(c);
          if (cp.origin === vParsed.origin && isAudioOnlyUrl(c)) {
            const cExt = (cp.pathname.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
            if (vExt && cExt === vExt) {
              return c;
            }
            if (!crossDirAudio) {
              crossDirAudio = c;
            }
          }
        }
        catch (e) {}
      }
      if (crossDirAudio) {
        return crossDirAudio;
      }
    }
    return null;
  };

  const SUBTITLE_SKIP_RE = /\.(?:vtt|webvtt|srt|ass|ssa)(?:[?#]|$)/i;
  const AD_HINT_RE = /(?:preview|thumb|sprite|trailer|sample|ad[_-])/i;
  const MANIFEST_URL_RE = /\.(?:m3u8|mpd)(?:[?#]|$)|[?&](?:format|type)=(?:m3u8|mpd|hls|dash)/i;
  const INIT_SEGMENT_RE = /(?:^|[/._-])init(?:[-_.\da-z]*)?\.(?:mp4|m4s|m4a|cmfv|cmfa)(?:[?#]|$)/i;
  const DIRECT_VIDEO_OR_AUDIO_RE = /\.(?:mp4|m4s|m4a|cmfv|cmfa)(?:[?#]|$)/i;

  const isInitSegmentUrl = url => INIT_SEGMENT_RE.test(String(url || ''));

  const getHeaderCt = entry => {
    const headers = Array.isArray(entry?.responseHeaders) ? entry.responseHeaders : [];
    const found = headers.find(h => h?.name && h.name.toLowerCase() === 'content-type');
    return String(found?.value || '').toLowerCase();
  };

  const getContentLength = entry => {
    const headers = Array.isArray(entry?.responseHeaders) ? entry.responseHeaders : [];
    const cr = headers.find(h => h?.name && h.name.toLowerCase() === 'content-range')?.value || '';
    if (cr.includes('/')) {
      const n = Number(cr.split('/')[1]);
      if (Number.isFinite(n) && n > 0) {
        return n;
      }
    }
    const cl = Number(headers.find(h => h?.name && h.name.toLowerCase() === 'content-length')?.value || 0);
    return Number.isFinite(cl) && cl > 0 ? cl : 0;
  };

  const isTinyDirectMedia = entry => {
    if (!DIRECT_VIDEO_OR_AUDIO_RE.test(String(entry?.url || ''))) {
      return false;
    }
    const len = getContentLength(entry);
    return len > 0 && len < 100 * 1024;
  };

  const detectUnifiedPair = (entriesList = []) => {
    const valid = entriesList
      .map((entry, idx) => ({entry, idx}))
      .filter(({entry}) =>
        entry &&
        typeof entry.url === 'string' &&
        /^https?:\/\//i.test(entry.url) &&
        !entry.blocked?.value &&
        !SUBTITLE_SKIP_RE.test(entry.url) &&
        !AD_HINT_RE.test(entry.url) &&
        !isInitSegmentUrl(entry.url) &&
        !isTinyDirectMedia(entry)
      );
    if (!valid.length) {
      return null;
    }

    // Keep the most recent occurrence per URL (highest timeStamp, then highest list index)
    const byUrl = new Map();
    for (const item of valid) {
      const prev = byUrl.get(item.entry.url);
      if (!prev) {
        byUrl.set(item.entry.url, item);
      }
      else {
        const prevTs = Number(prev.entry.timeStamp) || 0;
        const curTs = Number(item.entry.timeStamp) || 0;
        if (curTs > prevTs || (curTs === prevTs && item.idx >= prev.idx)) {
          byUrl.set(item.entry.url, item);
        }
      }
    }
    const allUrls = [...byUrl.keys()];

    // Priority 1: Explicit video + audio pairs — collect ALL valid pairs and pick the most recent
    const videoCandidates = [
      ...valid.filter(it => isVideoOnlyUrl(it.entry.url)),
      ...valid.filter(it =>
        !isVideoOnlyUrl(it.entry.url) &&
        !isAudioOnlyUrl(it.entry.url) &&
        !/(?:master|manifest)[^/]*\.m3u8/i.test(it.entry.url) &&
        (MANIFEST_URL_RE.test(it.entry.url) || /\.(?:mp4|mkv|webm|mov|m4v)(?:[?#]|$)/i.test(it.entry.url))
      )
    ];

    const seenPairs = new Set();
    const pairs = [];
    for (const vItem of videoCandidates) {
      const audioUrl = findPairedAudioUrl(vItem.entry.url, allUrls);
      if (!audioUrl || !byUrl.has(audioUrl)) {
        continue;
      }
      const pairKey = `${vItem.entry.url}|${audioUrl}`;
      if (seenPairs.has(pairKey)) {
        continue;
      }
      seenPairs.add(pairKey);
      const aItem = byUrl.get(audioUrl);
      const vBest = byUrl.get(vItem.entry.url) || vItem;
      pairs.push({
        videoEntry: vBest.entry,
        audioEntry: aItem.entry,
        isManifestPair: MANIFEST_URL_RE.test(vBest.entry.url),
        recencyTs: Math.max(Number(vBest.entry.timeStamp) || 0, Number(aItem.entry.timeStamp) || 0),
        recencyIdx: Math.max(vBest.idx, aItem.idx)
      });
    }

    if (pairs.length) {
      pairs.sort((a, b) => {
        if (a.isManifestPair !== b.isManifestPair) {
          return a.isManifestPair ? -1 : 1;
        }
        if (a.recencyTs > 0 && b.recencyTs > 0 && a.recencyTs !== b.recencyTs) {
          return b.recencyTs - a.recencyTs;
        }
        return b.recencyIdx - a.recencyIdx;
      });
      return {
        kind: 'pair',
        videoEntry: pairs[0].videoEntry,
        audioEntry: pairs[0].audioEntry
      };
    }

    // Priority 2: Master / playlist / DASH manifest (most recent within same manifest rank)
    const manifests = valid.filter(it => MANIFEST_URL_RE.test(it.entry.url) && !isAudioOnlyUrl(it.entry.url));
    if (manifests.length) {
      const rankManifest = url => {
        if (/(?:master|manifest)[^/]*\.m3u8/i.test(url)) {
          return 100;
        }
        if (/playlist[^/]*\.m3u8/i.test(url)) {
          return 80;
        }
        if (/\.m3u8(?:[?#]|$)|[?&](?:format|type)=(?:m3u8|hls)/i.test(url)) {
          return 60;
        }
        return 40;
      };
      manifests.sort((a, b) => {
        const diff = rankManifest(b.entry.url) - rankManifest(a.entry.url);
        if (diff !== 0) {
          return diff;
        }
        const aTs = Number(a.entry.timeStamp) || 0;
        const bTs = Number(b.entry.timeStamp) || 0;
        if (aTs > 0 && bTs > 0 && aTs !== bTs) {
          return bTs - aTs;
        }
        return b.idx - a.idx;
      });
      return {
        kind: 'manifest',
        manifestEntry: manifests[0].entry
      };
    }

    return null;
  };

  const resolveManualPair = (entryA, entryB) => {
    const aAudio = isAudioOnlyUrl(entryA?.url) || getHeaderCt(entryA).startsWith('audio/');
    const bAudio = isAudioOnlyUrl(entryB?.url) || getHeaderCt(entryB).startsWith('audio/');
    const aVideo = isVideoOnlyUrl(entryA?.url) || getHeaderCt(entryA).startsWith('video/');
    const bVideo = isVideoOnlyUrl(entryB?.url) || getHeaderCt(entryB).startsWith('video/');

    if ((aAudio && !bAudio) || (bVideo && !aVideo)) {
      return {
        kind: 'pair',
        videoEntry: entryB,
        audioEntry: entryA
      };
    }
    return {
      kind: 'pair',
      videoEntry: entryA,
      audioEntry: entryB
    };
  };

  /* ------------------------------------------------------------------ */
  /* MPEG-2 CRC-32 (ISO/IEC 13818-1, polynomial 0x04C11DB7, MSB-first)  */
  /* ------------------------------------------------------------------ */
  const mpeg2CrcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let crc = i << 24;
    for (let j = 0; j < 8; j += 1) {
      crc = (crc & 0x80000000) ? ((crc << 1) ^ 0x04c11db7) : (crc << 1);
    }
    mpeg2CrcTable[i] = crc >>> 0;
  }

  const mpeg2Crc32 = (bytes, start = 0, end = bytes.length) => {
    let crc = 0xffffffff;
    for (let i = start; i < end; i += 1) {
      crc = ((crc << 8) ^ mpeg2CrcTable[((crc >>> 24) ^ bytes[i]) & 0xff]) >>> 0;
    }
    return crc >>> 0;
  };

  /* ------------------------------------------------------------------ */
  /* MPEG-TS helpers & remuxer (TS+TS and TS+ADTS AAC)                  */
  /* ------------------------------------------------------------------ */
  const TS_SIZE = 188;
  const OUT_PAT_PID = 0x0000;
  const OUT_PMT_PID = 0x1000;
  const OUT_VIDEO_PID = 0x0100;
  const OUT_AUDIO_PID = 0x0101;
  const VIDEO_STREAM_TYPES = new Set([0x01, 0x02, 0x10, 0x1b, 0x24, 0xea]);
  const AUDIO_STREAM_TYPES = new Set([0x03, 0x04, 0x0f, 0x11, 0x81, 0x87, 0x06]);

  const findTsSyncOffset = buf => {
    const limit = Math.min(buf.length - TS_SIZE, 4096);
    for (let i = 0; i < limit; i += 1) {
      if (buf[i] === 0x47 &&
        (i + TS_SIZE >= buf.length || buf[i + TS_SIZE] === 0x47) &&
        (i + TS_SIZE * 2 >= buf.length || buf[i + TS_SIZE * 2] === 0x47)) {
        return i;
      }
    }
    return -1;
  };

  const getPayloadOffset = pkt => {
    const afc = (pkt[3] >> 4) & 0x03;
    if (afc === 0 || afc === 2) {
      return -1;
    }
    if (afc === 3) {
      const afLen = pkt[4];
      const off = 5 + afLen;
      return off < TS_SIZE ? off : -1;
    }
    return 4;
  };

  const parsePsiSection = (buf, syncOffset, targetPid) => {
    let section = null;
    let remaining = 0;
    for (let off = syncOffset; off + TS_SIZE <= buf.length; off += TS_SIZE) {
      if (buf[off] !== 0x47) {
        continue;
      }
      const pid = ((buf[off + 1] & 0x1f) << 8) | buf[off + 2];
      if (pid !== targetPid) {
        continue;
      }
      const pusi = (buf[off + 1] & 0x40) !== 0;
      const pkt = buf.subarray(off, off + TS_SIZE);
      const pOff = getPayloadOffset(pkt);
      if (pOff < 0) {
        continue;
      }
      if (pusi) {
        const ptr = pkt[pOff];
        const secStart = pOff + 1 + ptr;
        if (secStart + 3 >= TS_SIZE) {
          continue;
        }
        const secLen = ((pkt[secStart + 1] & 0x0f) << 8) | pkt[secStart + 2];
        const total = 3 + secLen;
        section = new Uint8Array(total);
        const take = Math.min(total, TS_SIZE - secStart);
        section.set(pkt.subarray(secStart, secStart + take), 0);
        remaining = total - take;
        if (remaining <= 0) {
          return section;
        }
      }
      else if (section && remaining > 0) {
        const take = Math.min(remaining, TS_SIZE - pOff);
        section.set(pkt.subarray(pOff, pOff + take), section.length - remaining);
        remaining -= take;
        if (remaining <= 0) {
          return section;
        }
      }
    }
    return null;
  };

  const parseTsInfo = buf => {
    const syncOffset = findTsSyncOffset(buf);
    if (syncOffset < 0) {
      return null;
    }
    const pat = parsePsiSection(buf, syncOffset, 0x0000);
    if (!pat || pat[0] !== 0x00 || pat.length < 12) {
      return null;
    }
    const patEnd = pat.length - 4;
    let pmtPid = -1;
    for (let i = 8; i + 4 <= patEnd; i += 4) {
      const progNum = (pat[i] << 8) | pat[i + 1];
      if (progNum !== 0) {
        pmtPid = ((pat[i + 2] & 0x1f) << 8) | pat[i + 3];
        break;
      }
    }
    if (pmtPid < 0) {
      return null;
    }
    const pmt = parsePsiSection(buf, syncOffset, pmtPid);
    if (!pmt || pmt[0] !== 0x02 || pmt.length < 16) {
      return null;
    }
    const pcrPid = ((pmt[8] & 0x1f) << 8) | pmt[9];
    const progInfoLen = ((pmt[10] & 0x0f) << 8) | pmt[11];
    const pmtEnd = pmt.length - 4;
    const streams = [];
    let pos = 12 + progInfoLen;
    while (pos + 5 <= pmtEnd) {
      const streamType = pmt[pos];
      const pid = ((pmt[pos + 1] & 0x1f) << 8) | pmt[pos + 2];
      const esInfoLen = ((pmt[pos + 3] & 0x0f) << 8) | pmt[pos + 4];
      const descriptors = pmt.slice(pos + 5, Math.min(pmtEnd, pos + 5 + esInfoLen));
      streams.push({streamType, pid, descriptors});
      pos += 5 + esInfoLen;
    }
    return {syncOffset, pmtPid, pcrPid, streams};
  };

  const readPesPts = pkt => {
    const pusi = (pkt[1] & 0x40) !== 0;
    if (!pusi) {
      return null;
    }
    const pOff = getPayloadOffset(pkt);
    if (pOff < 0 || pOff + 14 > TS_SIZE) {
      return null;
    }
    if (pkt[pOff] !== 0x00 || pkt[pOff + 1] !== 0x00 || pkt[pOff + 2] !== 0x01) {
      return null;
    }
    const ptsDtsFlags = (pkt[pOff + 7] >> 6) & 0x03;
    if ((ptsDtsFlags & 0x02) === 0) {
      return null;
    }
    const b = pkt.subarray(pOff + 9, pOff + 14);
    const high = ((b[0] >> 1) & 0x07) * 0x40000000;
    const mid = (b[1] << 22) | ((b[2] & 0xfe) << 14);
    const low = (b[3] << 7) | ((b[4] & 0xfe) >> 1);
    return high + mid + low;
  };

  const writePtsBytes = (out, off, pts, prefix) => {
    const val = Math.max(0, Math.floor(pts));
    const top = Math.floor(val / 0x40000000) & 0x07;
    const rest = val % 0x40000000;
    out[off] = (prefix << 4) | (top << 1) | 0x01;
    out[off + 1] = (rest >>> 22) & 0xff;
    out[off + 2] = (((rest >>> 15) & 0x7f) << 1) | 0x01;
    out[off + 3] = (rest >>> 7) & 0xff;
    out[off + 4] = ((rest & 0x7f) << 1) | 0x01;
  };

  const wrapPsiPacket = (pid, sectionBody, cc) => {
    const pkt = new Uint8Array(TS_SIZE);
    pkt.fill(0xff);
    pkt[0] = 0x47;
    pkt[1] = 0x40 | ((pid >> 8) & 0x1f);
    pkt[2] = pid & 0xff;
    pkt[3] = 0x10 | (cc & 0x0f);
    pkt[4] = 0x00; // pointer_field
    pkt.set(sectionBody, 5);
    const crcOff = 5 + sectionBody.length;
    const crc = mpeg2Crc32(sectionBody, 0, sectionBody.length);
    pkt[crcOff] = (crc >>> 24) & 0xff;
    pkt[crcOff + 1] = (crc >>> 16) & 0xff;
    pkt[crcOff + 2] = (crc >>> 8) & 0xff;
    pkt[crcOff + 3] = crc & 0xff;
    return pkt;
  };

  const buildPatPacket = cc => {
    const secLen = 5 + 4 + 4; // 1 program + CRC
    const body = new Uint8Array([
      0x00, // table_id PAT
      0xb0 | ((secLen >> 8) & 0x0f), secLen & 0xff,
      0x00, 0x01, // transport_stream_id
      0xc1, // version 0, current_next=1
      0x00, 0x00, // section / last_section
      0x00, 0x01, // program_number = 1
      0xe0 | ((OUT_PMT_PID >> 8) & 0x1f), OUT_PMT_PID & 0xff
    ]);
    return wrapPsiPacket(OUT_PAT_PID, body, cc);
  };

  const buildPmtPacket = (videoType, videoDesc, audioType, audioDesc, cc) => {
    const vd = videoDesc || new Uint8Array(0);
    const ad = audioDesc || new Uint8Array(0);
    const entryLen = 5 + vd.length + 5 + ad.length;
    const secLen = 5 + 4 + entryLen + 4;
    const body = new Uint8Array(3 + 5 + 4 + entryLen);
    body[0] = 0x02; // table_id PMT
    body[1] = 0xb0 | ((secLen >> 8) & 0x0f);
    body[2] = secLen & 0xff;
    body[3] = 0x00;
    body[4] = 0x01; // program_number
    body[5] = 0xc1; // version 0, current_next=1
    body[6] = 0x00;
    body[7] = 0x00;
    body[8] = 0xe0 | ((OUT_VIDEO_PID >> 8) & 0x1f);
    body[9] = OUT_VIDEO_PID & 0xff; // PCR PID = video
    body[10] = 0xf0;
    body[11] = 0x00; // program_info_length = 0

    let p = 12;
    body[p++] = videoType;
    body[p++] = 0xe0 | ((OUT_VIDEO_PID >> 8) & 0x1f);
    body[p++] = OUT_VIDEO_PID & 0xff;
    body[p++] = 0xf0 | ((vd.length >> 8) & 0x0f);
    body[p++] = vd.length & 0xff;
    if (vd.length) {
      body.set(vd, p);
      p += vd.length;
    }

    body[p++] = audioType;
    body[p++] = 0xe0 | ((OUT_AUDIO_PID >> 8) & 0x1f);
    body[p++] = OUT_AUDIO_PID & 0xff;
    body[p++] = 0xf0 | ((ad.length >> 8) & 0x0f);
    body[p++] = ad.length & 0xff;
    if (ad.length) {
      body.set(ad, p);
    }

    return wrapPsiPacket(OUT_PMT_PID, body, cc);
  };

  /* ID3v2 timestamp parser (Apple HLS ADTS AAC) */
  const parseId3Timestamp = buf => {
    let off = 0;
    let pts = null;
    while (off + 10 <= buf.length &&
      buf[off] === 0x49 && buf[off + 1] === 0x44 && buf[off + 2] === 0x33) {
      const size = ((buf[off + 6] & 0x7f) << 21) |
        ((buf[off + 7] & 0x7f) << 14) |
        ((buf[off + 8] & 0x7f) << 7) |
        (buf[off + 9] & 0x7f);
      const tagEnd = Math.min(buf.length, off + 10 + size);
      let pos = off + 10;
      while (pos + 10 <= tagEnd) {
        const frameId = String.fromCharCode(buf[pos], buf[pos + 1], buf[pos + 2], buf[pos + 3]);
        const frameSize = (buf[pos + 4] << 24) | (buf[pos + 5] << 16) | (buf[pos + 6] << 8) | buf[pos + 7];
        if (frameSize <= 0 || pos + 10 + frameSize > tagEnd) {
          break;
        }
        if (frameId === 'PRIV') {
          const payload = buf.subarray(pos + 10, pos + 10 + frameSize);
          const ownerEnd = payload.indexOf(0);
          if (ownerEnd > 0 && ownerEnd + 9 <= payload.length) {
            const owner = String.fromCharCode(...payload.subarray(0, ownerEnd));
            if (owner === 'com.apple.streaming.transportStreamTimestamp') {
              const ts = payload.subarray(ownerEnd + 1, ownerEnd + 9);
              pts = (ts[3] & 0x01) * 0x100000000 +
                ((ts[4] << 24) >>> 0) + (ts[5] << 16) + (ts[6] << 8) + ts[7];
            }
          }
        }
        pos += 10 + frameSize;
      }
      off = tagEnd;
    }
    return {offset: off, pts};
  };

  const ADTS_SAMPLE_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

  const isAdtsAudio = buf => {
    const {offset} = parseId3Timestamp(buf);
    if (offset + 7 <= buf.length && buf[offset] === 0xff && (buf[offset + 1] & 0xf0) === 0xf0) {
      return true;
    }
    return false;
  };

  const adtsToTsItems = (buf, fallbackPts = 0) => {
    const {offset: id3End, pts: id3Pts} = parseId3Timestamp(buf);
    let curPts = id3Pts !== null ? id3Pts : fallbackPts;
    const items = [];
    let off = id3End;
    let firstFrame = true;
    let totalSamples = 0;
    let sampleRate = 48000;

    while (off + 7 <= buf.length) {
      if (buf[off] !== 0xff || (buf[off + 1] & 0xf0) !== 0xf0) {
        off += 1;
        continue;
      }
      const srIdx = (buf[off + 2] >> 2) & 0x0f;
      if (srIdx < ADTS_SAMPLE_RATES.length) {
        sampleRate = ADTS_SAMPLE_RATES[srIdx];
      }
      const frameLen = ((buf[off + 3] & 0x03) << 11) | (buf[off + 4] << 3) | ((buf[off + 5] >> 5) & 0x07);
      if (frameLen < 7 || off + frameLen > buf.length) {
        break;
      }
      const adtsFrame = buf.subarray(off, off + frameLen);
      const pesLen = 8 + adtsFrame.length;
      const pes = new Uint8Array(14 + adtsFrame.length);
      pes[0] = 0x00;
      pes[1] = 0x00;
      pes[2] = 0x01;
      pes[3] = 0xc0; // audio stream 0
      pes[4] = (pesLen >> 8) & 0xff;
      pes[5] = pesLen & 0xff;
      pes[6] = 0x80;
      pes[7] = 0x80; // PTS only
      pes[8] = 0x05; // header data length
      writePtsBytes(pes, 9, curPts, 0x02);
      pes.set(adtsFrame, 14);

      let pos = 0;
      while (pos < pes.length) {
        const pkt = new Uint8Array(TS_SIZE);
        pkt[0] = 0x47;
        pkt[1] = (pos === 0 ? 0x40 : 0x00) | ((OUT_AUDIO_PID >> 8) & 0x1f);
        pkt[2] = OUT_AUDIO_PID & 0xff;
        const left = pes.length - pos;
        if (left >= TS_SIZE - 4) {
          pkt[3] = 0x10;
          pkt.set(pes.subarray(pos, pos + TS_SIZE - 4), 4);
          pos += TS_SIZE - 4;
        }
        else {
          const pad = (TS_SIZE - 4) - left;
          pkt[3] = 0x30;
          pkt[4] = pad - 1;
          if (pad >= 2) {
            pkt[5] = 0x00;
          }
          for (let i = 6; i < 4 + pad; i += 1) {
            pkt[i] = 0xff;
          }
          pkt.set(pes.subarray(pos), 4 + pad);
          pos = pes.length;
        }
        items.push({pts: curPts, pkt, isAudio: true});
      }

      if (firstFrame) {
        firstFrame = false;
      }
      totalSamples += 1024;
      curPts += (1024 * 90000) / sampleRate;
      off += frameLen;
    }

    return {items, endPts: curPts, durationSec: totalSamples / sampleRate};
  };

  class MpegTsMuxer {
    constructor() {
      this.cc = {
        [OUT_PAT_PID]: 0,
        [OUT_PMT_PID]: 0,
        [OUT_VIDEO_PID]: 0,
        [OUT_AUDIO_PID]: 0
      };
      this.videoStreamType = 0x1b; // H.264 default
      this.videoDescriptors = new Uint8Array(0);
      this.audioStreamType = 0x0f; // ADTS AAC default
      this.audioDescriptors = new Uint8Array(0);
      this.lastVideoPts = 0;
      this.lastAudioPts = 0;
      this.initialized = false;
    }

    nextCc(pid) {
      const c = this.cc[pid] & 0x0f;
      this.cc[pid] = (c + 1) & 0x0f;
      return c;
    }

    extractStreamPackets(buf, isAudio) {
      if (isAudio && findTsSyncOffset(buf) < 0 && isAdtsAudio(buf)) {
        const res = adtsToTsItems(buf, this.lastAudioPts);
        this.lastAudioPts = res.endPts;
        this.audioStreamType = 0x0f;
        return res.items;
      }

      const info = parseTsInfo(buf);
      const syncOffset = info ? info.syncOffset : findTsSyncOffset(buf);
      if (syncOffset < 0) {
        return [];
      }

      let sourcePid = -1;
      if (info) {
        const stream = info.streams.find(s =>
          isAudio ? AUDIO_STREAM_TYPES.has(s.streamType) : VIDEO_STREAM_TYPES.has(s.streamType)
        ) || info.streams[0];
        if (stream) {
          sourcePid = stream.pid;
          if (isAudio) {
            this.audioStreamType = stream.streamType;
            this.audioDescriptors = stream.descriptors;
          }
          else {
            this.videoStreamType = stream.streamType;
            this.videoDescriptors = stream.descriptors;
          }
        }
      }

      const dropPids = new Set([0x0000, 0x0010, 0x0011, 0x1fff]);
      if (info?.pmtPid >= 0) {
        dropPids.add(info.pmtPid);
      }

      const outPid = isAudio ? OUT_AUDIO_PID : OUT_VIDEO_PID;
      let curPts = isAudio ? this.lastAudioPts : this.lastVideoPts;
      const items = [];

      for (let off = syncOffset; off + TS_SIZE <= buf.length; off += TS_SIZE) {
        if (buf[off] !== 0x47) {
          continue;
        }
        const pid = ((buf[off + 1] & 0x1f) << 8) | buf[off + 2];
        if (dropPids.has(pid)) {
          continue;
        }
        if (sourcePid >= 0 && pid !== sourcePid) {
          continue;
        }
        const pkt = buf.slice(off, off + TS_SIZE);
        const pts = readPesPts(pkt);
        if (pts !== null) {
          curPts = pts;
        }
        // Remap PID in-place
        pkt[1] = (pkt[1] & 0xe0) | ((outPid >> 8) & 0x1f);
        pkt[2] = outPid & 0xff;
        items.push({pts: curPts, pkt, isAudio});
      }

      if (isAudio) {
        this.lastAudioPts = curPts;
      }
      else {
        this.lastVideoPts = curPts;
      }
      return items;
    }

    muxChunk(videoBuf, audioBufs = []) {
      const vItems = videoBuf ? this.extractStreamPackets(videoBuf, false) : [];
      const aItems = [];
      for (const ab of audioBufs) {
        if (ab && ab.byteLength) {
          aItems.push(...this.extractStreamPackets(ab, true));
        }
      }

      const outPackets = [];
      // Emit PAT + PMT at the start of every chunk for reliable seeking
      outPackets.push(buildPatPacket(this.nextCc(OUT_PAT_PID)));
      outPackets.push(buildPmtPacket(
        this.videoStreamType,
        this.videoDescriptors,
        this.audioStreamType,
        this.audioDescriptors,
        this.nextCc(OUT_PMT_PID)
      ));
      this.initialized = true;

      // Chronological PTS-ordered merge (preserves intra-stream packet order)
      let vi = 0;
      let ai = 0;
      while (vi < vItems.length || ai < aItems.length) {
        let takeVideo;
        if (vi >= vItems.length) {
          takeVideo = false;
        }
        else if (ai >= aItems.length) {
          takeVideo = true;
        }
        else {
          takeVideo = vItems[vi].pts <= aItems[ai].pts;
        }
        const item = takeVideo ? vItems[vi++] : aItems[ai++];
        const pid = takeVideo ? OUT_VIDEO_PID : OUT_AUDIO_PID;
        const pkt = item.pkt;
        const afc = (pkt[3] >> 4) & 0x03;
        if (afc & 1) {
          pkt[3] = (pkt[3] & 0xf0) | this.nextCc(pid);
        }
        else {
          pkt[3] = (pkt[3] & 0xf0) | (this.cc[pid] & 0x0f);
        }
        outPackets.push(pkt);
      }

      const total = new Uint8Array(outPackets.length * TS_SIZE);
      for (let i = 0; i < outPackets.length; i += 1) {
        total.set(outPackets[i], i * TS_SIZE);
      }
      return total;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Fragmented MP4 (fMP4 / CMAF) Init Merger & Fragment Rewriter       */
  /* ------------------------------------------------------------------ */
  const readFourCc = (buf, off) => String.fromCharCode(buf[off], buf[off + 1], buf[off + 2], buf[off + 3]);

  const parseBoxes = (buf, start = 0, end = buf.length) => {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const boxes = [];
    let pos = start;
    while (pos + 8 <= end) {
      let size = dv.getUint32(pos, false);
      const type = readFourCc(buf, pos + 4);
      let headerSize = 8;
      if (size === 1) {
        if (pos + 16 > end) {
          break;
        }
        size = Number(dv.getBigUint64(pos + 8, false));
        headerSize = 16;
      }
      else if (size === 0) {
        size = end - pos;
      }
      if (size < headerSize || pos + size > end) {
        break;
      }
      boxes.push({type, start: pos, headerSize, end: pos + size, size});
      pos += size;
    }
    return boxes;
  };

  const makeBox = (type, payloads) => {
    let bodyLen = 0;
    for (const p of payloads) {
      bodyLen += p.byteLength;
    }
    const out = new Uint8Array(8 + bodyLen);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, out.byteLength, false);
    for (let i = 0; i < 4; i += 1) {
      out[4 + i] = type.charCodeAt(i);
    }
    let off = 8;
    for (const p of payloads) {
      out.set(p, off);
      off += p.byteLength;
    }
    return out;
  };

  const setTrackIdInTrak = (trakBytes, trackId) => {
    const copy = trakBytes.slice();
    const dv = new DataView(copy.buffer);
    const children = parseBoxes(copy, 8, copy.length);
    const tkhd = children.find(b => b.type === 'tkhd');
    if (tkhd) {
      const version = copy[tkhd.start + 8];
      const idOffset = tkhd.start + 8 + (version === 1 ? 20 : 12);
      if (idOffset + 4 <= tkhd.end) {
        dv.setUint32(idOffset, trackId, false);
      }
    }
    return copy;
  };

  const setTrackIdInTrex = (trexBytes, trackId) => {
    const copy = trexBytes.slice();
    if (copy.length >= 16) {
      new DataView(copy.buffer).setUint32(12, trackId, false);
    }
    return copy;
  };

  const isFmp4Buffer = buf => {
    if (!buf || buf.length < 12) {
      return false;
    }
    const type = readFourCc(buf, 4);
    return type === 'ftyp' || type === 'styp' || type === 'moof';
  };

  const Fmp4Muxer = {
    isFmp4Buffer,
    parseBoxes,
    mergeInitSegments(videoInit, audioInit) {
      const vBoxes = parseBoxes(videoInit);
      const aBoxes = parseBoxes(audioInit);
      const ftyp = vBoxes.find(b => b.type === 'ftyp');
      const vMoov = vBoxes.find(b => b.type === 'moov');
      const aMoov = aBoxes.find(b => b.type === 'moov');
      if (!vMoov || !aMoov) {
        throw Error('INVALID_FMP4_INIT');
      }

      const vChildren = parseBoxes(videoInit, vMoov.start + vMoov.headerSize, vMoov.end);
      const aChildren = parseBoxes(audioInit, aMoov.start + aMoov.headerSize, aMoov.end);

      const mvhdBox = vChildren.find(b => b.type === 'mvhd');
      if (!mvhdBox) {
        throw Error('MISSING_MVHD');
      }
      const mvhd = videoInit.slice(mvhdBox.start, mvhdBox.end);
      const mvhdVersion = mvhd[8];
      const nextTrackOff = 8 + (mvhdVersion === 1 ? 108 : 96);
      if (nextTrackOff + 4 <= mvhd.length) {
        const dv = new DataView(mvhd.buffer);
        const curNext = dv.getUint32(nextTrackOff, false);
        dv.setUint32(nextTrackOff, Math.max(curNext, 3), false);
      }

      const vTrakBox = vChildren.find(b => b.type === 'trak');
      const aTrakBox = aChildren.find(b => b.type === 'trak');
      if (!vTrakBox || !aTrakBox) {
        throw Error('MISSING_TRAK');
      }
      const vTrak = setTrackIdInTrak(videoInit.subarray(vTrakBox.start, vTrakBox.end), 1);
      const aTrak = setTrackIdInTrak(audioInit.subarray(aTrakBox.start, aTrakBox.end), 2);

      const vMvexBox = vChildren.find(b => b.type === 'mvex');
      const aMvexBox = aChildren.find(b => b.type === 'mvex');
      const mvexPayloads = [];
      if (vMvexBox) {
        const vMvexKids = parseBoxes(videoInit, vMvexBox.start + vMvexBox.headerSize, vMvexBox.end);
        for (const k of vMvexKids) {
          if (k.type === 'trex') {
            mvexPayloads.push(setTrackIdInTrex(videoInit.subarray(k.start, k.end), 1));
          }
          else {
            mvexPayloads.push(videoInit.slice(k.start, k.end));
          }
        }
      }
      if (aMvexBox) {
        const aMvexKids = parseBoxes(audioInit, aMvexBox.start + aMvexBox.headerSize, aMvexBox.end);
        for (const k of aMvexKids) {
          if (k.type === 'trex') {
            mvexPayloads.push(setTrackIdInTrex(audioInit.subarray(k.start, k.end), 2));
          }
        }
      }

      const moovPayloads = [mvhd, vTrak, aTrak];
      if (mvexPayloads.length) {
        moovPayloads.push(makeBox('mvex', mvexPayloads));
      }
      const moov = makeBox('moov', moovPayloads);
      const ftypBytes = ftyp ? videoInit.slice(ftyp.start, ftyp.end) : new Uint8Array(0);

      const out = new Uint8Array(ftypBytes.length + moov.length);
      out.set(ftypBytes, 0);
      out.set(moov, ftypBytes.length);
      return out;
    },

    rewriteFragmentTrackId(fragmentBuf, trackId) {
      const out = fragmentBuf.slice();
      const dv = new DataView(out.buffer);
      for (const box of parseBoxes(out)) {
        if (box.type === 'moof') {
          for (const child of parseBoxes(out, box.start + box.headerSize, box.end)) {
            if (child.type === 'traf') {
              for (const tChild of parseBoxes(out, child.start + child.headerSize, child.end)) {
                if (tChild.type === 'tfhd' && tChild.start + 16 <= tChild.end) {
                  dv.setUint32(tChild.start + 12, trackId, false);
                }
              }
            }
          }
        }
      }
      return out;
    }
  };

  /* ------------------------------------------------------------------ */
  /* Streaming Segment Fetcher & Synchronized Disk Mux Pipeline         */
  /* ------------------------------------------------------------------ */
  const resolveSegmentLink = seg => {
    if (seg.resolvedUri) {
      return new URL(seg.resolvedUri || seg.uri, seg.base || undefined).href;
    }
    const u = new URL(seg.uri, seg.base || undefined);
    if (u.search === '' && seg.base) {
      try {
        const b = new URL(seg.base);
        if (b.search) {
          return u.href + b.search;
        }
      }
      catch (e) {}
    }
    return u.href;
  };

  const fetchSegmentBytes = async (seg, index, {signal, errorTolerance = 30, keyCache}) => {
    const href = resolveSegmentLink(seg);
    let lastErr = null;
    const maxTries = Math.max(2, Math.min(errorTolerance, 12));

    for (let attempt = 1; attempt <= maxTries; attempt += 1) {
      if (signal?.aborted) {
        throw signal.reason || Error('ABORTED');
      }
      try {
        const headers = new Headers();
        if (seg.range) {
          headers.set('Range', `bytes=${seg.range.start}-${seg.range.end}`);
        }
        const r = await fetch(href, {
          headers,
          signal,
          credentials: 'include',
          cache: 'no-store'
        });
        if (!r.ok) {
          throw Error(`SEGMENT_STATUS_${r.status}`);
        }
        let bytes = new Uint8Array(await r.arrayBuffer());

        // AES-128 HLS decryption
        if (seg.key && seg.key.method?.toUpperCase() === 'AES-128') {
          const keyHref = new URL(seg.key.uri, seg.base || seg.uri).href;
          let cryptoKey = keyCache.get(keyHref);
          if (!cryptoKey) {
            const kr = await fetch(keyHref, {signal, credentials: 'include'});
            if (!kr.ok) {
              throw Error(`BROKEN_KEY_STATUS_${kr.status}`);
            }
            const rawKey = await kr.arrayBuffer();
            cryptoKey = await crypto.subtle.importKey('raw', rawKey, {name: 'AES-CBC', length: 128}, false, ['decrypt']);
            keyCache.set(keyHref, cryptoKey);
          }
          let iv;
          if (seg.key.iv) {
            iv = seg.key.iv.buffer ? seg.key.iv.buffer.slice(seg.key.iv.byteOffset, seg.key.iv.byteOffset + seg.key.iv.byteLength) : seg.key.iv;
          }
          else {
            const ivArr = new Uint8Array(16);
            const seq = index + 1;
            ivArr[12] = (seq >>> 24) & 0xff;
            ivArr[13] = (seq >>> 16) & 0xff;
            ivArr[14] = (seq >>> 8) & 0xff;
            ivArr[15] = seq & 0xff;
            iv = ivArr.buffer;
          }
          const dec = await crypto.subtle.decrypt({name: 'AES-CBC', iv}, cryptoKey, bytes);
          bytes = new Uint8Array(dec);
        }
        else if (seg.key && seg.key.method && seg.key.method.toUpperCase() !== 'NONE') {
          throw Error('UNSUPPORTED_ENCRYPTION');
        }
        return bytes;
      }
      catch (e) {
        lastErr = e;
        if (signal?.aborted) {
          throw e;
        }
        if (attempt < maxTries) {
          await new Promise(r => setTimeout(r, Math.min(2500, 300 * attempt)));
        }
      }
    }
    throw lastErr || Error('SEGMENT_FETCH_FAILED');
  };

  const buildTimeline = segments => {
    let t = 0;
    return segments.map((seg, index) => {
      const dur = Number.isFinite(seg.duration) && seg.duration > 0 ? seg.duration : 4;
      const start = t;
      t += dur;
      return {seg, index, start, end: t};
    });
  };

  const dedupeSegments = segments => {
    const seen = new Set();
    return segments.filter(s => {
      const k = `${s.resolvedUri || s.uri}|${s.range?.start ?? ''}-${s.range?.end ?? ''}`;
      if (seen.has(k)) {
        return false;
      }
      seen.add(k);
      return true;
    });
  };

  const downloadMuxed = async (videoSegmentsRaw, audioSegmentsRaw, file, options = {}) => {
    const prefs = typeof chrome !== 'undefined' && chrome.storage?.local ?
      await chrome.storage.local.get({threads: 3, 'error-tolerance': 30}) :
      {threads: 3, 'error-tolerance': 30};

    const signal = options.signal || null;
    const onProgress = options.onProgress || null;
    const errorTolerance = prefs['error-tolerance'] || 30;
    const keyCache = new Map();

    const videoSegments = dedupeSegments(videoSegmentsRaw);
    const audioSegments = dedupeSegments(audioSegmentsRaw);
    if (!videoSegments.length || !audioSegments.length) {
      throw Error('EMPTY_MUX_SEGMENTS');
    }

    const vTimeline = buildTimeline(videoSegments);
    const aTimeline = buildTimeline(audioSegments);
    const totalCount = vTimeline.length + aTimeline.length;
    let doneCount = 0;
    let writtenBytes = 0;

    const emitProgress = () => {
      if (!onProgress) {
        return;
      }
      const percent = totalCount ? (doneCount / totalCount) * 100 : 0;
      onProgress({
        percent,
        fetched: writtenBytes,
        totalBytes: 0,
        current: doneCount,
        totalSegments: totalCount,
        actives: 2,
        muxed: true
      });
    };

    if (typeof self.requestPersistentStorage === 'function') {
      await self.requestPersistentStorage();
    }
    const writer = await file.createWritable();
    file.writer = writer;
    let writePos = 0;
    const writeBytes = async bytes => {
      if (!bytes || !bytes.byteLength) {
        return;
      }
      await writer.write({type: 'write', data: bytes, position: writePos});
      writePos += bytes.byteLength;
      writtenBytes = writePos;
    };

    try {
      // Check optional EXT-X-MAP init segments
      const vInitSeg = videoSegments.find(s => s.map)?.map || null;
      const aInitSeg = audioSegments.find(s => s.map)?.map || null;
      let vInitBuf = null;
      let aInitBuf = null;
      if (vInitSeg && aInitSeg) {
        const baseV = videoSegments.find(s => s.map)?.base;
        const baseA = audioSegments.find(s => s.map)?.base;
        [vInitBuf, aInitBuf] = await Promise.all([
          fetchSegmentBytes({...vInitSeg, base: baseV}, 0, {signal, errorTolerance, keyCache}),
          fetchSegmentBytes({...aInitSeg, base: baseA}, 0, {signal, errorTolerance, keyCache})
        ]);
      }

      const useFmp4 = Boolean(vInitBuf && aInitBuf && isFmp4Buffer(vInitBuf) && isFmp4Buffer(aInitBuf));
      if (useFmp4) {
        const mergedInit = Fmp4Muxer.mergeInitSegments(vInitBuf, aInitBuf);
        await writeBytes(mergedInit);
      }

      const tsMuxer = useFmp4 ? null : new MpegTsMuxer();
      let aCursor = 0;

      // Synchronized chronological window loop (keeps memory bounded to ~1 video + matching audio segments)
      for (let vi = 0; vi < vTimeline.length; vi += 1) {
        if (signal?.aborted) {
          throw signal.reason || Error('ABORTED');
        }
        const vEntry = vTimeline[vi];
        const isLastVideo = vi === vTimeline.length - 1;
        const matchingAudio = [];
        while (aCursor < aTimeline.length && (isLastVideo || aTimeline[aCursor].start < vEntry.end - 0.05)) {
          matchingAudio.push(aTimeline[aCursor]);
          aCursor += 1;
        }

        const [vBuf, ...aBufs] = await Promise.all([
          fetchSegmentBytes(vEntry.seg, vEntry.index, {signal, errorTolerance, keyCache}),
          ...matchingAudio.map(ae => fetchSegmentBytes(ae.seg, ae.index, {signal, errorTolerance, keyCache}))
        ]);

        doneCount += 1 + matchingAudio.length;

        if (useFmp4) {
          await writeBytes(Fmp4Muxer.rewriteFragmentTrackId(vBuf, 1));
          for (const ab of aBufs) {
            await writeBytes(Fmp4Muxer.rewriteFragmentTrackId(ab, 2));
          }
        }
        else {
          const muxed = tsMuxer.muxChunk(vBuf, aBufs);
          await writeBytes(muxed);
        }
        emitProgress();
      }

      await writer.close();
      if ('download' in file) {
        file.download(file.name);
      }
      return {bytes: writtenBytes, file, muxed: true};
    }
    catch (e) {
      try {
        await writer.abort?.(e);
      }
      catch (err) {}
      if (typeof self.removeOPFSFile === 'function') {
        self.removeOPFSFile(file);
      }
      throw e;
    }
  };

  self.StreamMuxer = {
    isAudioOnlyUrl,
    isVideoOnlyUrl,
    findPairedAudioUrl,
    detectUnifiedPair,
    resolveManualPair,
    mpeg2Crc32,
    findTsSyncOffset,
    parseTsInfo,
    readPesPts,
    isAdtsAudio,
    MpegTsMuxer,
    Fmp4Muxer,
    downloadMuxed
  };
})();
