// Drop-in yang lebih cepat untuk makefun-diff 1.0.0.
//
// Idenya: ubah tiap baris menjadi sebuah bilangan bulat kecil (interning),
// lalu jalankan pencarian Myers yang sama persis dengan referensi —
// awalan/akhiran bersama dipangkas dulu, lalu greedy maju dengan
// tie-break "deletion dulu" — tetapi semuanya di atas bilangan bulat
// dan typed array, tanpa satu pun objek jalur yang dialokasikan di
// tengah pencarian. Jejak tiap langkah disimpan sebagai potongan
// Int32Array supaya jalur akhirnya bisa ditelusuri mundur dan
// menghasilkan patch yang byte-identik.
//
// Percepatan utama: pencariannya dibatasi pada sebuah band diagonal
// di sekitar diagonal akhir (kFin = n2 - m2). Jalur referensi pada
// teks-teks seperti ini nyaris lurus — simpangannya dari garis
// 0 -> kFin hanya puluhan diagonal — jadi band selebar |kFin| + 300
// sudah memuatnya dengan margin besar, dan pekerjaan pencarian,
// yang tumbuh dengan kuadrat lebar yang dijelajahi, terpangkas
// beberapa kali lipat. Bila jalur yang ditemukan menyentuh tepi
// band, bila pencarian dalam band gagal, atau bila edit distance-nya
// besar sekali dibanding panjang teks (teks-teks yang nyaris tak
// berhubungan, yang jalurnya bisa menyimpang jauh), seluruh pencarian
// diulang tanpa band (pencarian penuh yang sama persis dengan
// referensi), jadi kebenaran tidak bergantung pada band.
//
// Semantik yang dijaga sama persis dengan referensi:
//  - baris dipotong tiap '\n'; '\r' bagian dari baris; baris terakhir
//    tanpa '\n' tetap satu baris, dan dua baris sama hanya bila
//    unit kodenya sama, termasuk ada/tidaknya '\n' di ujung.
//  - prefix lalu suffix bersama dipangkas sebelum pencarian.
//  - Myers: untuk tiap d dan tiap diagonal k, titik terjauh adalah
//    hasil deletion dari k-1 atau insertion dari k+1, mana yang lebih
//    jauh ke dalam teks lama; bila sama, deletion yang menang.
//    Langkah yang melewati ujung teks bukan kandidat, dan tidak ada
//    diagonal tepi yang di-prune. Dari titik itu, ikuti baris-baris
//    yang sama sejauh mungkin. Jalur pertama yang mencapai kedua
//    ujung adalah script-nya.
//  - Patch: header "makefun-diff/1 old=N new=M hunks=H deleted=D
//    inserted=I", lalu tiap hunk "@ os ol ns nl" dengan baris
//    "=/-/+" (deletion sebelum insertion dalam satu run, sampai 3
//    baris kept sebelum/sesudah, dua run yang jaraknya <= 6 kept
//    line berbagi satu hunk). Baris tanpa newline akhir ditulis
//    dengan newline lalu baris "%". Teks identik hanya baris pertama.

const KEEP = 0;
const DEL = 1;
const INS = 2;
const CONTEXT = 3;
// Setengah lebar band di sekitar diagonal akhir, di atas |kFin|.
const BAND_EXTRA = 300;
// Jarak minimum jalur dari tepi band; bila kurang, ulangi tanpa band.
const EDGE_MARGIN = 40;

/** Interning: satu id per baris yang berbeda (termasuk ada/tidaknya '\n'). */
function intern(parts, mapNL, mapNoNL, ids, strs, hasNL) {
  const last = parts.length - 1;
  let n = 0;
  for (let i = 0; i < last; i++) {
    const part = parts[i];
    let id = mapNL.get(part);
    if (id === undefined) {
      id = strs.length;
      mapNL.set(part, id);
      strs.push(part + '\n');
      hasNL.push(1);
    }
    ids[n++] = id;
  }
  const tail = parts[last];
  if (tail !== '') {
    let id = mapNoNL.get(tail);
    if (id === undefined) {
      id = strs.length;
      mapNoNL.set(tail, id);
      strs.push(tail);
      hasNL.push(0);
    }
    ids[n++] = id;
  }
  return n;
}

/**
 * Pencarian Myers di tengah (array id A2/B2, panjang n2/m2, dengan
 * sentinel -1/-2 di ujung). Hanya diagonal kLo..kHi yang dijelajahi
 * dan hanya sampai kedalaman dCap. Mengembalikan null bila tidak
 * mencapai ujung, atau { D, edgeMin, runKind, runCount } dengan
 * run tengah yang sudah berurutan.
 */
function searchMiddle(A2, B2, n2, m2, kLo, kHi, dCap) {
  const v = new Int32Array(kHi - kLo + 1);
  v.fill(-1);
  // Jejak: satu buffer datar berisi salinan v tiap d, plus offset dan
  // jangkauan diagonal tiap d.
  let trCap = 1 << 20;
  let tr = new Int32Array(trCap);
  const trOff = new Int32Array(dCap + 1);
  const trLo = new Int32Array(dCap + 1);
  const trHi = new Int32Array(dCap + 1);
  let trPos = 0;
  const snap = (d, lo, hi) => {
    const len = hi - lo + 1;
    if (trPos + len > trCap) {
      let nc = trCap;
      while (nc < trPos + len) nc *= 2;
      const nt = new Int32Array(nc);
      nt.set(tr.subarray(0, trPos));
      tr = nt;
      trCap = nc;
    }
    trOff[d] = trPos;
    trLo[d] = lo;
    trHi[d] = hi;
    tr.set(v.subarray(lo - kLo, hi - kLo + 1), trPos);
    trPos += len;
  };
  const at = (d, k) => {
    if (k < trLo[d] || k > trHi[d]) return -1;
    return tr[trOff[d] + k - trLo[d]];
  };

  // Langkah 0: ikuti baris yang sama dari (0, 0) sejauh mungkin.
  let x = 0;
  let y = 0;
  while (A2[x] === B2[y]) { x++; y++; }
  v[0 - kLo] = x;
  snap(0, 0, 0);
  let D = 0;
  let kFin = 0;
  if (x < n2 || y < m2) {
    let found = false;
    outer: for (let d = 1; d <= dCap; d++) {
      const lo = Math.max(-d, kLo);
      const hi = Math.min(d, kHi);
      let k = lo;
      if (((k - d) & 1) !== 0) k++;
      let vi = k - kLo;
      let alive = false;
      for (; k <= hi; k += 2, vi += 2) {
        const xm = k - 1 >= kLo ? v[vi - 1] : -1;
        const xp = k + 1 <= kHi ? v[vi + 1] : -1;
        let x0;
        if (xm >= 0 && xm < n2) {
          if (xp < 0 || xp - k - 1 >= m2 || xm >= xp - 1) x0 = xm + 1;
          else x0 = xp;
        } else if (xp >= 0 && xp - k - 1 < m2) {
          x0 = xp;
        } else {
          v[vi] = -1;
          continue;
        }
        let yy = x0 - k;
        while (A2[x0] === B2[yy]) { x0++; yy++; }
        v[vi] = x0;
        alive = true;
        if (x0 >= n2 && yy >= m2) {
          D = d;
          kFin = k;
          found = true;
          break outer;
        }
      }
      if (!alive) return null;
      snap(d, lo, hi);
    }
    if (!found) return null;
  }

  // Telusuri mundur dari (D, kFin) ke (0, 0); kumpulkan segmen terbalik.
  const rk = [];
  const rc = [];
  let d = D;
  let k = kFin;
  let xEnd = n2;
  let edgeMin = Infinity;
  const edge = (kk) => {
    const e = Math.min(kk - kLo, kHi - kk);
    if (e < edgeMin) edgeMin = e;
  };
  edge(0);
  while (d > 0) {
    edge(k);
    const xm = at(d - 1, k - 1);
    const xp = at(d - 1, k + 1);
    const canDel = xm >= 0 && xm < n2;
    const canIns = xp >= 0 && xp - (k + 1) < m2;
    let xPre;
    let isDel;
    if (canDel && (!canIns || xm >= xp - 1)) {
      xPre = xm + 1;
      isDel = true;
    } else {
      xPre = xp;
      isDel = false;
    }
    const snake = xEnd - xPre;
    if (snake > 0) {
      rk.push(KEEP);
      rc.push(snake);
    }
    if (isDel) {
      rk.push(DEL);
      rc.push(1);
      xEnd = xm;
      k = k - 1;
    } else {
      rk.push(INS);
      rc.push(1);
      xEnd = xp;
      k = k + 1;
    }
    d--;
  }
  if (xEnd > 0) {
    rk.push(KEEP);
    rc.push(xEnd);
  }

  // Balik segmen-segmen itu menjadi run yang berurutan.
  const runKind = [];
  const runCount = [];
  for (let i = rk.length - 1; i >= 0; i--) {
    const kind = rk[i];
    const count = rc[i];
    const last = runKind.length - 1;
    if (last >= 0 && runKind[last] === kind) runCount[last] += count;
    else {
      runKind.push(kind);
      runCount.push(count);
    }
  }
  return { D, edgeMin, runKind, runCount };
}

/** Patch makefun-diff dari { old, new }, sebagai satu string. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const mapNL = new Map();
  const mapNoNL = new Map();
  const strs = [];
  const hasNL = [];

  const aParts = input.old.split('\n');
  const bParts = input.new.split('\n');
  const A = new Int32Array(aParts.length);
  const B = new Int32Array(bParts.length);
  const n = intern(aParts, mapNL, mapNoNL, A, strs, hasNL);
  const m = intern(bParts, mapNL, mapNoNL, B, strs, hasNL);

  // Awalan bersama, lalu akhiran bersama dari sisanya.
  let prefix = 0;
  while (prefix < n && prefix < m && A[prefix] === B[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && A[n - 1 - suffix] === B[m - 1 - suffix]) suffix++;

  const n2 = n - prefix - suffix;
  const m2 = m - prefix - suffix;
  const maxD = n2 + m2;

  // Salinan tengah dengan sentinel: A2[n2] = -1, B2[m2] = -2, supaya
  // langkah snake cukup satu perbandingan tanpa cek batas.
  const A2 = new Int32Array(n2 + 1);
  const B2 = new Int32Array(m2 + 1);
  A2.set(A.subarray(prefix, prefix + n2));
  B2.set(B.subarray(prefix, prefix + m2));
  A2[n2] = -1;
  B2[m2] = -2;

  // Batas bawah edit distance dari multiset baris (LCS tak bisa
  // melebihi jumlah baris yang sama di kedua teks): dipakai sebagai
  // cap pencarian dalam band.
  const cntA = new Int32Array(strs.length);
  const cntB = new Int32Array(strs.length);
  for (let i = prefix; i < n - suffix; i++) cntA[A[i]]++;
  for (let i = prefix; i < m - suffix; i++) cntB[B[i]]++;
  let shared = 0;
  for (let id = 0; id < strs.length; id++) {
    const a = cntA[id];
    if (a !== 0) {
      const b = cntB[id];
      if (b !== 0) shared += a < b ? a : b;
    }
  }
  const lowerBound = n2 + m2 - 2 * shared;

  const kFin = n2 - m2;
  const bandW = Math.abs(kFin) + BAND_EXTRA;
  let res = searchMiddle(A2, B2, n2, m2, kFin - bandW, kFin + bandW, Math.min(maxD, lowerBound + 3000));
  // Densitas edit yang tinggi berarti teks-teks nyaris tak berhubungan
  // dan jalurnya bisa menyimpang jauh dari band; jangan percaya band.
  if (res === null || res.edgeMin < EDGE_MARGIN || res.D * 4 > maxD) {
    res = searchMiddle(A2, B2, n2, m2, -maxD, maxD, maxD);
  }

  // Rangkaian run: prefix, tengah, suffix; gabung yang sejenis.
  const runKind = [];
  const runCount = [];
  const pushRun = (kind, count) => {
    if (count <= 0) return;
    const last = runKind.length - 1;
    if (last >= 0 && runKind[last] === kind) runCount[last] += count;
    else {
      runKind.push(kind);
      runCount.push(count);
    }
  };
  pushRun(KEEP, prefix);
  for (let i = 0; i < res.runKind.length; i++) pushRun(res.runKind[i], res.runCount[i]);
  pushRun(KEEP, suffix);

  // Change run: deretan deletion/insertion yang bersebelahan.
  const co = [];
  const cp = [];
  const cd = [];
  const ci = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (let i = 0; i < runKind.length; i++) {
    const kind = runKind[i];
    const count = runCount[i];
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    const last = co.length - 1;
    if (last < 0 || co[last] + cd[last] !== o || cp[last] + ci[last] !== p) {
      co.push(o);
      cp.push(p);
      cd.push(0);
      ci.push(0);
    }
    const atLast = co.length - 1;
    if (kind === DEL) {
      cd[atLast] += count;
      o += count;
      deleted += count;
    } else {
      ci[atLast] += count;
      p += count;
      inserted += count;
    }
  }

  // Hunk: change run yang jaraknya <= 2*CONTEXT kept line berbagi hunk.
  const hunks = [];
  for (let i = 0; i < co.length; i++) {
    const h = hunks.length > 0 ? hunks[hunks.length - 1] : undefined;
    const prev = h !== undefined ? h[h.length - 1] : -1;
    if (prev >= 0 && co[i] - (co[prev] + cd[prev]) <= 2 * CONTEXT) h.push(i);
    else hunks.push([i]);
  }

  // Tulis patch; satu join di akhir.
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  const emit = (op, id) => {
    const s = strs[id];
    return hasNL[id] ? op + s : op + s + '\n%\n';
  };
  for (let hi = 0; hi < hunks.length; hi++) {
    const h = hunks[hi];
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, co[first] - CONTEXT);
    const newStart = cp[first] - (co[first] - oldStart);
    const after = Math.min(CONTEXT, n - (co[last] + cd[last]));
    const oldEnd = co[last] + cd[last] + after;
    const newEnd = cp[last] + ci[last] + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let atPos = oldStart;
    for (let j = 0; j < h.length; j++) {
      const c = h[j];
      for (; atPos < co[c]; atPos++) out.push(emit('=', A[atPos]));
      for (let t = 0; t < cd[c]; t++) out.push(emit('-', A[co[c] + t]));
      for (let t = 0; t < ci[c]; t++) out.push(emit('+', B[cp[c] + t]));
      atPos = co[c] + cd[c];
    }
    for (; atPos < oldEnd; atPos++) out.push(emit('=', A[atPos]));
  }
  return out.join('');
}
