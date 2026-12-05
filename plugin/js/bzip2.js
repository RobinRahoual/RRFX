/* RR FX : décompression .bz2 et lecture d'une archive .tar, sans programme externe.
   Windows 10/11 fournit tar.exe, mais pas bzip2 : « tar -xf x.tar.bz2 » y échoue (« Can't initialize
   filter; unable to run program bzip2 -d »). Les modèles de sherpa-onnx sont publiés en .tar.bz2 :
   on les décompresse donc ici. Pour des archives de quelques dizaines de Mo (tout est en mémoire). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports && typeof window === 'undefined') module.exports = factory();
  else root.RRFXBzip2 = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_OUT = 256 * 1024 * 1024;

  // CRC32 de bzip2 (polynôme 0x04c11db7, bits de poids fort d'abord).
  const CRC = new Uint32Array(256);
  for (let i = 0; i < 256; i++) { let c = i << 24; for (let k = 0; k < 8; k++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1; CRC[i] = c >>> 0; }
  function crc32(a) { let c = 0xffffffff; for (let i = 0; i < a.length; i++) c = ((c << 8) ^ CRC[((c >>> 24) ^ a[i]) & 0xff]) >>> 0; return (~c) >>> 0; }

  /* bzip2 → Uint8Array. Plusieurs flux collés bout à bout sont acceptés. */
  function bunzip2(buf, maxOut) {
    const limitOut = maxOut || MAX_OUT, len = buf.length;
    let pos = 0, bitBuf = 0, bitCnt = 0;
    const bits = n => {
      while (bitCnt < n) {
        if (pos >= len) throw new Error('bzip2 : fichier tronqué');
        bitBuf = ((bitBuf << 8) | buf[pos++]) >>> 0;
        bitCnt += 8;
      }
      bitCnt -= n;
      const v = (bitBuf >>> bitCnt) & ((1 << n) - 1);
      bitBuf &= (1 << bitCnt) - 1;
      return v;
    };
    const chunks = [];
    let total = 0;

    while (pos < len) {
      if (bits(8) !== 0x42 || bits(8) !== 0x5a || bits(8) !== 0x68) {
        if (total) break; // octets de remplissage après le dernier flux
        throw new Error('bzip2 : en-tête invalide');
      }
      const level = bits(8) - 0x30;
      if (level < 1 || level > 9) throw new Error('bzip2 : niveau invalide');
      const blockMax = level * 100000;
      const tt = new Uint32Array(blockMax);

      for (;;) {
        const m1 = bits(24), m2 = bits(24);
        if (m1 === 0x177245 && m2 === 0x385090) { bits(16); bits(16); break; } // fin de flux + CRC
        if (m1 !== 0x314159 || m2 !== 0x265359) throw new Error('bzip2 : bloc invalide');
        const blockCrc = ((bits(16) << 16) | bits(16)) >>> 0;
        if (bits(1)) throw new Error('bzip2 : bloc « randomisé » non pris en charge');
        const origPtr = bits(24);

        // Octets utilisés.
        const used16 = bits(16), seqToUnseq = [];
        for (let i = 0; i < 16; i++) {
          if (used16 & (0x8000 >> i)) {
            const v = bits(16);
            for (let j = 0; j < 16; j++) if (v & (0x8000 >> j)) seqToUnseq.push(i * 16 + j);
          }
        }
        const nInUse = seqToUnseq.length;
        if (!nInUse) throw new Error('bzip2 : bloc vide');
        const alphaSize = nInUse + 2;

        // Tables de Huffman et sélecteurs.
        const nGroups = bits(3), nSelectors = bits(15);
        if (nGroups < 2 || nGroups > 6 || nSelectors < 1) throw new Error('bzip2 : tables invalides');
        const mtfG = [];
        for (let i = 0; i < nGroups; i++) mtfG.push(i);
        const selectors = new Uint8Array(nSelectors);
        for (let i = 0; i < nSelectors; i++) {
          let j = 0;
          while (bits(1)) { j++; if (j >= nGroups) throw new Error('bzip2 : sélecteur invalide'); }
          const v = mtfG[j];
          for (let k = j; k > 0; k--) mtfG[k] = mtfG[k - 1];
          mtfG[0] = v;
          selectors[i] = v;
        }
        const tables = [];
        for (let t = 0; t < nGroups; t++) {
          const lens = new Uint8Array(alphaSize);
          let curr = bits(5);
          for (let i = 0; i < alphaSize; i++) {
            for (;;) {
              if (curr < 1 || curr > 20) throw new Error('bzip2 : longueur de code invalide');
              if (!bits(1)) break;
              curr += bits(1) ? -1 : 1;
            }
            lens[i] = curr;
          }
          let minLen = 32, maxLen = 0;
          for (let i = 0; i < alphaSize; i++) { if (lens[i] > maxLen) maxLen = lens[i]; if (lens[i] < minLen) minLen = lens[i]; }
          const perm = new Int32Array(alphaSize), base = new Int32Array(24), limit = new Int32Array(24);
          let pp = 0;
          for (let l = minLen; l <= maxLen; l++) for (let s = 0; s < alphaSize; s++) if (lens[s] === l) perm[pp++] = s;
          for (let i = 0; i < alphaSize; i++) base[lens[i] + 1]++;
          for (let i = 1; i < 24; i++) base[i] += base[i - 1];
          let vec = 0;
          for (let i = minLen; i <= maxLen; i++) { vec += base[i + 1] - base[i]; limit[i] = vec - 1; vec <<= 1; }
          for (let i = minLen + 1; i <= maxLen; i++) base[i] = ((limit[i - 1] + 1) << 1) - base[i];
          tables.push({ minLen, maxLen, perm, base, limit });
        }

        // Symboles : exécutions RUNA/RUNB + « move to front ».
        const EOB = nInUse + 1, yy = new Uint8Array(nInUse), unzftab = new Int32Array(256);
        for (let i = 0; i < nInUse; i++) yy[i] = i;
        let nblock = 0, groupNo = -1, groupPos = 0, table = null;
        const getSym = () => {
          if (groupPos === 0) {
            groupNo++;
            if (groupNo >= nSelectors) throw new Error('bzip2 : trop de symboles');
            groupPos = 50;
            table = tables[selectors[groupNo]];
          }
          groupPos--;
          let zn = table.minLen, zvec = bits(zn);
          while (zvec > table.limit[zn]) {
            zn++;
            if (zn > table.maxLen) throw new Error('bzip2 : code invalide');
            zvec = (zvec << 1) | bits(1);
          }
          return table.perm[zvec - table.base[zn]];
        };
        let sym = getSym();
        while (sym !== EOB) {
          if (sym <= 1) {
            let es = 0, N = 1;
            do { es += (sym === 0 ? 1 : 2) * N; N <<= 1; sym = getSym(); } while (sym <= 1);
            const uc = seqToUnseq[yy[0]];
            if (nblock + es > blockMax) throw new Error('bzip2 : bloc trop grand');
            unzftab[uc] += es;
            tt.fill(uc, nblock, nblock + es);
            nblock += es;
          } else {
            const idx = sym - 1, v = yy[idx];
            for (let k = idx; k > 0; k--) yy[k] = yy[k - 1];
            yy[0] = v;
            const uc = seqToUnseq[v];
            if (nblock >= blockMax) throw new Error('bzip2 : bloc trop grand');
            unzftab[uc]++;
            tt[nblock++] = uc;
            sym = getSym();
          }
        }
        if (origPtr >= nblock) throw new Error('bzip2 : index invalide');

        // Transformée de Burrows-Wheeler inverse.
        const cftab = new Int32Array(257);
        for (let i = 0; i < 256; i++) cftab[i + 1] = cftab[i] + unzftab[i];
        for (let i = 0; i < nblock; i++) { const uc = tt[i] & 0xff; tt[cftab[uc]] |= i << 8; cftab[uc]++; }
        let tPos = tt[origPtr] >>> 8;

        // Sortie, avec la première passe de longueurs d'exécution (4 identiques + compteur).
        let out = new Uint8Array(Math.min(nblock + 1024, 1 << 22)), o = 0;
        const put = (b, n) => {
          if (o + n > out.length) {
            const bigger = new Uint8Array(Math.max(out.length * 2, o + n));
            bigger.set(out.subarray(0, o));
            out = bigger;
          }
          out.fill(b, o, o + n);
          o += n;
        };
        let prev = -1, run = 0;
        for (let i = 0; i < nblock; i++) {
          tPos = tt[tPos];
          const ch = tPos & 0xff;
          tPos >>>= 8;
          if (run === 4) { put(prev, ch); run = 0; prev = -1; continue; }
          if (ch === prev) run++; else { run = 1; prev = ch; }
          put(ch, 1);
        }
        if (crc32(out.subarray(0, o)) !== blockCrc) throw new Error('bzip2 : somme de contrôle incorrecte (fichier abîmé)');
        total += o;
        if (total > limitOut) throw new Error('bzip2 : contenu trop gros une fois décompressé');
        chunks.push(out.subarray(0, o));
      }
      // Fin de flux : on se cale sur l'octet suivant.
      bitBuf = 0; bitCnt = 0;
    }
    const res = new Uint8Array(total);
    let at = 0;
    chunks.forEach(c => { res.set(c, at); at += c.length; });
    return res;
  }

  /* Contenu d'une archive tar (ustar, GNU, pax) → [{ name, dir, data }]. Noms absolus ou avec « .. » refusés. */
  function untar(bytes) {
    const files = [], dec = new TextDecoder('utf8');
    const str = (o, n) => { let e = o; while (e < o + n && bytes[e]) e++; return dec.decode(bytes.subarray(o, e)); };
    let pos = 0, longName = null, paxPath = null;
    while (pos + 512 <= bytes.length) {
      if (!bytes[pos]) break; // bloc vide : fin de l'archive
      const size = parseInt(str(pos + 124, 12).trim() || '0', 8), type = String.fromCharCode(bytes[pos + 156] || 48);
      let name = str(pos, 100);
      if (/^ustar/.test(str(pos + 257, 6)) && str(pos + 345, 155)) name = str(pos + 345, 155) + '/' + name;
      const start = pos + 512, end = start + size;
      if (end > bytes.length) throw new Error('tar : archive tronquée');
      if (type === 'L') longName = str(start, size);
      else if (type === 'x') { const m = /(?:^|\n)\d+ path=([^\n]*)/.exec(dec.decode(bytes.subarray(start, end))); paxPath = m ? m[1] : null; }
      else if (type === 'g') { /* en-tête global : ignoré */ }
      else {
        if (longName) { name = longName; longName = null; }
        if (paxPath) { name = paxPath; paxPath = null; }
        const clean = name.replace(/\\/g, '/').replace(/^\.\//, '');
        if (/^\//.test(clean) || /(^|\/)\.\.(\/|$)/.test(clean) || /^[a-z]:/i.test(clean)) throw new Error('tar : chemin refusé : ' + name);
        if (type === '5' || /\/$/.test(clean)) files.push({ name: clean.replace(/\/$/, ''), dir: true, data: null });
        else if (type === '0') files.push({ name: clean, dir: false, data: bytes.subarray(start, end) });
        // liens et autres types : ignorés
      }
      pos = start + Math.ceil(size / 512) * 512;
    }
    return files;
  }

  return { bunzip2, untar };
});
