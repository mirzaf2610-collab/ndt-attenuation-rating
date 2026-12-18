'use strict';
// ---------- Laporan QC (menu petugas) ----------
// Header dari register TU (hanya baca). Item, checklist, lab & lampiran milik laporan.
const GRUP_LABEL = { UMUM: 'Pemeriksaan umum', SPEC: 'Spesifikasi PO', COA: 'Certificate of Analysis / hasil lab' };
// X = baris tanpa penilaian (judul, NOTE, catatan): kolom kesesuaian dikosongkan
const HASIL_BTN = [['OK', 'OK'], ['TIDAK OK', 'Not OK'], ['X', 'X']];
const lap = { id: null, data: null, items: [], labs: [], dirty: false, settings: null };

const numId = (v) => {
  if (v == null || v === '') return null;
  let s = String(v).trim();
  s = s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};
const fmtNum = (n) => (n == null ? '' : String(Math.round(n * 1000) / 1000).replace('.', ','));
const normKey = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const lapChip = (st) => `<span class="pill lap-${st || 'belum'}">${LAP_LABEL[st || 'belum']}</span>`;

// sama dengan aturan server
function hasilItemLap(it) {
  const ck = (it.checks || []).filter((c) => c.h !== 'X');
  if (ck.some((c) => c.h === 'LANJUT')) return 'Menunggu';
  const q = numId(it.qty), qt = numId(it.qty_terima), qr = numId(it.qty_tolak);
  if (qt != null || qr != null) {
    if ((qt || 0) > 0 && (qr || 0) > 0) return 'Terima Sebagian';
    if ((qr || 0) > 0) return 'Tolak';
    if ((qt || 0) > 0 || q === 0) return 'Terima';
  }
  if (ck.some((c) => c.h === 'TIDAK OK')) return 'Tolak';
  if (ck.length && ck.every((c) => c.h === 'OK')) return 'Terima';
  return '';
}
function rekomendasiLap(items) {
  const hs = items.map(hasilItemLap);
  if (!hs.length || hs.some((h) => !h || h === 'Menunggu')) return '';
  if (hs.every((h) => h === 'Terima')) return 'Terima';
  if (hs.every((h) => h === 'Tolak')) return 'Tolak';
  return 'Terima Sebagian';
}
function qtyHasil(it) {
  const h = hasilItemLap(it), q = numId(it.qty);
  let t = numId(it.qty_terima), r = numId(it.qty_tolak);
  if (t == null && r == null && q != null) { if (h === 'Terima') { t = q; r = 0; } else if (h === 'Tolak') { t = 0; r = q; } }
  return { t, r };
}
function kesimpulanLap(items) {
  const rek = rekomendasiLap(items);
  if (!items.length) return '';
  if (!rek) return items.some((i) => hasilItemLap(i) === 'Menunggu') ? 'Menunggu hasil pemeriksaan lanjut (Lab)' : '';
  if (rek === 'Terima') return 'Barang Diterima';
  if (rek === 'Tolak') return 'Barang Ditolak';
  const lines = items.map((i) => { const { t, r } = qtyHasil(i); return { hasil: hasilItemLap(i), qty_terima: fmtNum(t), qty_tolak: fmtNum(r), uom: i.uom }; });
  return 'Barang Diterima Sebagian (' + ringkasHasil(lines) + ')';
}
function umumChecks() {
  return String(lap.settings?.checklist_umum || '').split(/\n/).map((s) => s.trim()).filter(Boolean).map((k) => ({ g: 'UMUM', k, po: '', akt: '', h: '', lab: '' }));
}
function sortChecks(ck) {
  const ord = { UMUM: 0, SPEC: 1, COA: 2 };
  return ck.map((c, n) => [c, n]).sort((a, b) => ord[a[0].g] - ord[b[0].g] || a[1] - b[1]).map((x) => x[0]);
}
const specKey = (checks) => JSON.stringify((checks || []).filter((c) => c.g === 'SPEC').map((c) => [c.k, c.po]));

// ---------- daftar ----------
async function loadLaporan() {
  if (!$('#lf-bidang').options.length) {
    const mine = myBidang(), pet = state.me.role === 'petugas';
    const own = pet ? [...new Set([...mine, 'Karung'])] : state.meta.bidang;
    $('#lf-bidang').innerHTML = (mine.length ? `<option value="mine">Bidang saya (${esc(bidangLabel(state.me.bidang))})</option>` : '')
      + (pet ? '' : '<option value="">Semua bidang</option>') + own.map((b) => `<option>${esc(b)}</option>`).join('');
  }
  const p = new URLSearchParams();
  if ($('#lf-q').value.trim()) p.set('q', $('#lf-q').value.trim());
  if ($('#lf-status').value) p.set('status', $('#lf-status').value);
  if ($('#lf-bidang').value) p.set('bidang', $('#lf-bidang').value);
  const rows = await api('/api/laporan?' + p);
  $('#lap-empty').classList.toggle('hidden', rows.length > 0);
  $('#lap-body').innerHTML = rows.map((r, n) => `
    <tr class="clickable" data-id="${r.id}">
      <td class="no">${n + 1}</td>
      <td style="white-space:nowrap">${qcCell(r)}</td>
      <td>PO ${esc(r.po_no || '–')}<div class="sub">${esc(r.vendor || '')}</div></td>
      <td>${esc(r.material || '')}<div class="sub">${r.n_item ? `${r.n_item} item di laporan` : `${r.n_reg} item di register`}</div></td>
      <td>${esc(r.bidang || '–')}<div class="sub">${esc(r.petugas_nama || '')}</div></td>
      <td style="white-space:nowrap">${fmtShort(r.tgl_masuk)}</td>
      <td>${lapChip(r.lap_status)}${r.lap_update ? `<div class="sub">${fmtDateTime(r.lap_update)}${r.printed_at ? ' · dicetak' : ''}</div>` : ''}</td>
      <td>${esc(r.rekomendasi || '–')}</td>
      <td>${r.hasil ? esc(r.hasil) : '<span class="muted">Outstanding</span>'}</td>
    </tr>`).join('');
}
$('#lap-body').addEventListener('click', (e) => { const tr = e.target.closest('tr[data-id]'); if (tr) location.hash = 'laporan/' + tr.dataset.id; });
let lapT;
$('#lf-q').addEventListener('input', () => { clearTimeout(lapT); lapT = setTimeout(() => loadLaporan().catch((e) => toast(e.message)), 300); });
['#lf-status', '#lf-bidang'].forEach((s) => $(s).addEventListener('change', () => loadLaporan().catch((e) => toast(e.message))));

// ---------- lembar kerja ----------
const editable = () => !!(lap.data && lap.data.can_edit && lap.data.report?.status !== 'final');
function setDirty(v = true) { lap.dirty = v; $('#le-dirty').classList.toggle('hidden', !v); }
function lapLeaving() { return !lap.dirty || confirm('Perubahan laporan belum disimpan. Tinggalkan halaman ini?'); }
window.addEventListener('beforeunload', (e) => { if (lap.dirty && !$('#view-lapedit').classList.contains('hidden')) { e.preventDefault(); e.returnValue = ''; } });

async function openLaporan(id) {
  $('#le-error').textContent = '';
  const d = await api('/api/laporan/' + id);
  applyLaporan(d);
}
function applyLaporan(d) {
  lap.id = d.qc.id; lap.data = d; lap.settings = d.settings;
  lap.items = d.items.map((i) => ({ ...i, checks: sortChecks(i.checks || []), _lib: null, pustaka: false }));
  lap.labs = d.labs.map((l) => ({ ...l }));
  setDirty(false);
  renderLaporan();
}
function renderLaporan() {
  const d = lap.data, q = d.qc, r = d.report, ed = editable();
  $('#le-title').textContent = `Laporan ${nomorQcLengkap(q) || 'QC'}`;
  $('#le-status').innerHTML = lapChip(r?.status);
  $$('#view-lapedit .le-edit').forEach((el) => el.classList.toggle('hidden', !ed));
  $('#le-buka').classList.toggle('hidden', !(d.can_edit && r?.status === 'final'));
  $('#le-reset').classList.toggle('hidden', !(ed && r));
  $('#le-foto-po').classList.toggle('hidden', !ed);
  const pok = (q.pok_link || []).map((p) => `<span class="chip">POK ${esc(p.no_pok)} · ${esc(p.status)}${p.hasil ? ' · ' + esc(p.hasil) : ''}</span>`).join('');
  const f = (k, v) => `<div><span>${k}</span><b>${v || '–'}</b></div>`;
  $('#le-head').innerHTML = `
    <div class="le-meta">
      ${f('No. QC', esc(nomorQcLengkap(q)))}${f('Bidang', esc(q.bidang))}${f('No. PO', esc(q.po_no))}${f('No. PR', esc(q.no_pr))}
      ${f('No. GR', esc(q.no_gr))}${f('Vendor', esc(q.vendor))}${f('Penyerahan', esc(q.penyerahan))}${f('Tgl P (permintaan QC diterima)', fmtDate(q.tgl_masuk))}
      ${f('Petugas', esc(q.petugas_nama || (q.bidang === 'Karung' ? 'semua petugas' : '')))}${f('TE/TO register', esc(q.hasil || 'Outstanding'))}
    </div>
    <div class="le-meta-foot"><span class="muted small-text">Data di atas dari register TU (diubah lewat Daftar QC).</span>
</div>
    <div class="holds-box" id="le-holds"></div>
    ${!d.can_edit ? `<p class="muted small-text" style="margin:8px 0 0">${q.hasil === 'Batal' ? 'QC ini berstatus Batal.' : 'Anda hanya dapat melihat laporan ini.'}</p>` : ''}`;
  if (q.hari_kerja != null && q.hasil !== 'Batal') {
    const redraw = (r) => { lap.data.qc = { ...lap.data.qc, ...r }; renderHolds($('#le-holds'), lap.data.qc, canProgress(lap.data.qc) && state.me.role !== 'viewer', redraw); };
    renderHolds($('#le-holds'), q, canProgress(q) && state.me.role !== 'viewer', redraw);
  } else $('#le-holds').remove();
  // tanggal penerimaan barang diisi TU di register (fallback: isian laporan lama)
  const tb = q.tgl_barang || r?.tgl_terima || '';
  $('#le-tgl').value = tb ? String(tb).slice(0, 10) : '';
  $('#le-tgl-txt').textContent = tb ? fmtDate(tb) : 'belum diisi TU';
  $('#le-lampiran').value = r?.lampiran_lain || '';
  $('#le-distribusi').value = r ? (r.distribusi || '') : (d.settings.distribusi_default || '');
  $('#le-catatan').value = r?.catatan || '';
  $$('#view-lapedit .le-in').forEach((el) => (el.disabled = !ed));
  renderItems(); renderLabs(); renderRek(); renderFoto();
}
// foto PO / spesifikasi yang diunggah (acuan saat mengetik bila baca otomatis belum aktif)
const isFotoBarang = (f) => /^image\//.test(f.mime) && /^Foto barang/i.test(f.nama);
const fotoBarang = () => (lap.data.files || []).filter(isFotoBarang);
const capFoto = (f) => f.nama.replace(/\.jpe?g$/i, '').replace(/^Foto barang\s*(\d+)?\s*[–-]?\s*/i, '');
function renderFoto() {
  const ed = editable();
  const acuan = (lap.data.files || []).filter((f) => /^image\//.test(f.mime) && /^Foto /.test(f.nama) && !isFotoBarang(f));
  const g = $('#le-foto-gal');
  g.classList.toggle('hidden', !acuan.length);
  g.innerHTML = acuan.length ? '<div class="gal-t">Foto acuan (PO / spesifikasi / CoA)</div>' + acuan.map((f) => `<figure data-fid="${f.id}"><a href="/api/files/${f.id}" target="_blank" rel="noopener"><img src="/api/files/${f.id}" alt="${esc(f.nama)}" loading="lazy"></a>
    <figcaption>${esc(f.nama.replace(/\.jpe?g$/i, ''))}${ed ? ' <button type="button" class="f-del" title="Hapus foto">✕</button>' : ''}</figcaption></figure>`).join('') : '';
  const fb = fotoBarang();
  $('#le-fb-gal').innerHTML = fb.length ? fb.map((f, n) => `<figure data-fid="${f.id}"><a href="/api/files/${f.id}" target="_blank" rel="noopener"><img src="/api/files/${f.id}" alt="Foto barang ${n + 1}" loading="lazy"></a>
    <figcaption><b>${n + 1}.</b> <input class="f-cap" value="${esc(capFoto(f))}" placeholder="Keterangan foto" ${ed ? '' : 'disabled'}>${ed ? '<button type="button" class="f-del" title="Hapus foto">✕</button>' : ''}</figcaption></figure>`).join('')
    : '<p class="muted small-text">Belum ada foto barang. Foto barang dicetak sebagai lampiran (halaman 3 dst., maks. 4 foto per halaman).</p>';
  $('#le-fb-add').classList.toggle('hidden', !ed);
  renderLampAuto();
}
$('#le-fb-add').addEventListener('click', () => { fotoTarget = { barang: true }; $('#le-file-foto').click(); });
$('#le-fb-gal').addEventListener('change', async (e) => {
  if (!e.target.classList.contains('f-cap')) return;
  const fig = e.target.closest('figure'), fid = Number(fig.dataset.fid);
  const n = fotoBarang().findIndex((f) => f.id === fid) + 1;
  const cap = e.target.value.trim();
  try {
    const r = await api('/api/files/' + fid, { method: 'PUT', body: { nama: `Foto barang ${n}${cap ? ' – ' + cap : ''}` } });
    lap.data.files = lap.data.files.map((f) => (f.id === fid ? { ...f, nama: r.nama } : f));
    toast('Keterangan foto tersimpan');
  } catch (err) { toast(err.message); }
});
$('#le-fb-gal').addEventListener('click', async (e) => {
  const b = e.target.closest('.f-del'); if (!b) return;
  e.preventDefault();
  if (!confirm('Hapus foto barang ini?')) return;
  const fid = Number(b.closest('figure').dataset.fid);
  try { await api('/api/files/' + fid, { method: 'DELETE' }); lap.data.files = lap.data.files.filter((f) => f.id !== fid); renderFoto(); } catch (err) { toast(err.message); }
});
$('#le-foto-gal').addEventListener('click', async (e) => {
  const b = e.target.closest('.f-del'); if (!b) return;
  e.preventDefault();
  if (!confirm('Hapus foto ini?')) return;
  const fid = Number(b.closest('figure').dataset.fid);
  try { await api('/api/files/' + fid, { method: 'DELETE' }); lap.data.files = lap.data.files.filter((f) => f.id !== fid); renderFoto(); } catch (err) { toast(err.message); }
});
async function unggahFile(blob, type, nama) {
  const res = await fetch(`/api/laporan/${lap.id}/files`, { method: 'POST', headers: { 'Content-Type': type, 'X-Filename': encodeURIComponent(nama) }, body: blob, credentials: 'same-origin' });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || 'Gagal mengunggah');
  lap.data.files = [...(lap.data.files || []), j];
  if (!lap.data.report) { lap.data.report = { status: 'draf' }; $('#le-status').innerHTML = lapChip('draf'); $('#le-reset').classList.toggle('hidden', !editable()); }
  return j;
}

function checkRow(c, j, ed) {
  const dis = ed ? '' : 'disabled';
  const ph = c.g === 'COA' ? 'Hasil lab / CoA barang' : c.h === 'OK' ? 'sesuai' : '';
  return `<tr class="ck ${c.h ? 'h-' + c.h.replace(' ', '-') : ''}" data-c="${j}">
    <td class="n">${j + 1}</td>
    <td><input data-k="k" value="${esc(c.k)}" placeholder="Parameter" ${dis}></td>
    <td>${c.g === 'UMUM' ? '<span class="muted">–</span>' : `<input data-k="po" value="${esc(c.po)}" placeholder="${c.g === 'COA' ? 'Syarat / CoA vendor' : 'Spesifikasi di PO'}" ${dis}>`}</td>
    <td><input data-k="akt" value="${esc(c.akt)}" placeholder="${ph}" ${dis}></td>
    <td class="ck-h">${HASIL_BTN.map(([v, l]) => `<button type="button" class="hb ${c.h === v ? 'on' : ''}" data-h="${v}" ${dis} title="${v === 'X' ? 'Tanpa penilaian (judul / note)' : ''}">${l}</button>`).join('')}${c.h === 'LANJUT' ? '<button type="button" class="hb on" data-h="LANJUT" disabled>Lanjut</button>' : ''}
      ${c.h === 'LANJUT' ? `<select data-k="lab" ${dis}><option value="">Ke…</option><option value="POK" ${c.lab === 'POK' ? 'selected' : ''}>Analisa Lab</option><option value="NDT" ${c.lab === 'NDT' ? 'selected' : ''}>Analisa komposisi material</option></select>` : ''}</td>
    <td class="x">${ed ? '<button type="button" class="ck-del" title="Hapus baris">✕</button>' : ''}</td>
  </tr>`;
}
function itemCard(it, i) {
  const ed = editable(), dis = ed ? '' : 'disabled';
  const h = hasilItemLap(it);
  let last = '';
  const rows = it.checks.map((c, j) => {
    const head = c.g !== last ? `<tr class="ck-grp"><td colspan="6">${GRUP_LABEL[c.g]}</td></tr>` : '';
    last = c.g;
    return head + checkRow(c, j, ed);
  }).join('');
  const lib = it._lib;
  const hasSpec = it.checks.some((c) => c.g === 'SPEC');
  const libNote = !it.mat_code ? '' : lib === 'none' ? 'Mat. Code belum ada di pustaka.'
    : lib ? (lib.key === specKey(it.checks) ? `Spesifikasi sesuai pustaka (PO ${esc(lib.sumber_po || '–')}).` : `Berbeda dari pustaka (PO ${esc(lib.sumber_po || '–')}).`) : '';
  const showPustaka = ed && it.mat_code && hasSpec && !(lib && lib !== 'none' && lib.key === specKey(it.checks));
  return `<div class="card li-card" data-i="${i}">
    <div class="li-head">
      <span class="li-no">${i + 1}</span>
      <label class="w-item">Item PO<input data-f="po_item" value="${esc(it.po_item || '')}" ${dis}></label>
      <label class="w-mat">Mat. Code<input data-f="mat_code" value="${esc(it.mat_code || '')}" inputmode="numeric" ${dis}></label>
      <label class="w-nama">Nama barang<input data-f="nama" value="${esc(it.nama || '')}" ${dis}></label>
      <label class="w-q">Qty PO<input data-f="qty_po" value="${esc(it.qty_po || '')}" inputmode="decimal" ${dis}></label>
      <label class="w-q">Qty GR<input data-f="qty" value="${esc(it.qty || '')}" inputmode="decimal" ${dis}></label>
      <label class="w-u">UOM<input data-f="uom" value="${esc(it.uom || '')}" ${dis}></label>
      ${ed ? '<button type="button" class="btn ghost small li-del" title="Hapus item">✕</button>' : ''}
    </div>
    ${libNote || showPustaka ? `<div class="li-lib">${libNote ? `<span class="muted small-text">${libNote}</span>` : ''}${showPustaka ? `<label class="check small"><input type="checkbox" data-f="pustaka" ${it.pustaka !== false ? 'checked' : ''}> Simpan spesifikasi ke pustaka Mat. Code</label>` : ''}</div>` : ''}
    <div class="ck-wrap"><table class="ck-table">
      <colgroup><col style="width:34px"><col style="width:26%"><col style="width:27%"><col><col style="width:236px"><col style="width:30px"></colgroup>
      <thead><tr><th>No</th><th>Parameter</th><th>Spesifikasi PO</th><th>Aktual / catatan</th><th>Hasil</th><th></th></tr></thead>
      <tbody>${rows || '<tr><td colspan="6" class="muted small-text">Belum ada baris pemeriksaan.</td></tr>'}</tbody></table></div>
    ${ed ? `<div class="li-tools">
      <button type="button" class="btn small" data-add="SPEC">+ Spesifikasi</button>
      <button type="button" class="btn small" data-add="COA">+ CoA / hasil lab</button>
      <button type="button" class="btn small" data-foto="SPEC">📷 Foto spesifikasi</button><button type="button" class="btn small" data-foto="COA">📷 Foto CoA</button>
      <span class="spacer"></span>
      <button type="button" class="btn small" data-allok="1">Semua OK</button></div>` : ''}
    <div class="li-res">
      <label>Diterima<input data-f="qty_terima" value="${esc(it.qty_terima || '')}" inputmode="decimal" placeholder="${h === 'Terima' ? esc(it.qty || '') : ''}" ${dis}></label>
      <label>Ditolak<input data-f="qty_tolak" value="${esc(it.qty_tolak || '')}" inputmode="decimal" placeholder="${h === 'Terima' ? '0' : ''}" ${dis}></label>
      <span class="li-hasil">${hasilChip(h)}</span>
      <label class="li-cat">Catatan item<input data-f="catatan" value="${esc(it.catatan || '')}" ${dis}></label>
    </div>
  </div>`;
}
function hasilChip(h) {
  const cls = { Terima: 'hijau', 'Terima Sebagian': 'kuning', Tolak: 'merah', Menunggu: 'lap-menunggu_lab' }[h] || 'neutral';
  return `<span class="pill ${cls}">${h || 'Belum lengkap'}</span>`;
}
function renderItems() {
  $('#le-items').innerHTML = lap.items.map(itemCard).join('');
  $('#le-items-empty').classList.toggle('hidden', lap.items.length > 0);
}
function rerenderItem(i) {
  const el = $(`#le-items .li-card[data-i="${i}"]`);
  if (el) el.outerHTML = itemCard(lap.items[i], i);
  renderRek();
}
function renderRek() {
  renderLampAuto();
  const items = lap.items, rek = rekomendasiLap(items), q = lap.data.qc;
  const per = items.map((it, n) => `<li>Item-${n + 1} ${esc(it.nama || '')}: ${hasilChip(hasilItemLap(it))}</li>`).join('');
  const lanjut = items.flatMap((it) => it.checks.filter((c) => c.h === 'LANJUT').map((c) => `${esc(it.nama)} – ${esc(c.k)}${c.lab ? ` (${LAB_NAMA[c.lab]})` : ''}`));
  $('#le-rek').innerHTML = `<h2>Kesimpulan</h2>
    ${items.length ? `<ul class="rek-list">${per}</ul>` : ''}
    <p><b>${esc(kesimpulanLap(items) || 'Belum lengkap')}</b></p>
    ${lanjut.length ? `<p class="warn-soft">Menunggu pemeriksaan lanjut: ${lanjut.join('; ')}</p>` : ''}
    <p class="muted small-text">Rekomendasi TE/TO: <b>${esc(rek || '–')}</b>. TE/TO di register tetap diisi TU (register saat ini: ${esc(q.hasil || 'Outstanding')}).</p>`;
}

// ---------- event item ----------
$('#le-items').addEventListener('input', (e) => {
  const card = e.target.closest('.li-card'); if (!card) return;
  const it = lap.items[+card.dataset.i];
  const f = e.target.dataset.f, k = e.target.dataset.k;
  if (f === 'pustaka') { it.pustaka = e.target.checked; setDirty(); return; }
  if (f) {
    it[f] = e.target.value;
    const q = numId(it.qty);
    if ((f === 'qty_terima' || f === 'qty_tolak') && q != null) {
      const v = numId(e.target.value), other = f === 'qty_terima' ? 'qty_tolak' : 'qty_terima';
      if (v != null && v <= q) { it[other] = fmtNum(q - v); $(`[data-f=${other}]`, card).value = it[other]; }
      if (e.target.value === '') { it[other] = ''; $(`[data-f=${other}]`, card).value = ''; }
    }
    if (['qty_terima', 'qty_tolak', 'qty'].includes(f)) { $('.li-hasil', card).innerHTML = hasilChip(hasilItemLap(it)); renderRek(); }
  } else if (k) {
    const c = it.checks[+e.target.closest('.ck').dataset.c];
    c[k] = e.target.value;
    if (k === 'lab') renderRek();
  }
  setDirty();
});
$('#le-items').addEventListener('change', async (e) => {
  if (e.target.dataset.f !== 'mat_code') return;
  const i = +e.target.closest('.li-card').dataset.i, it = lap.items[i];
  await lookupLib(it, !it.checks.some((c) => c.g === 'SPEC'));
  rerenderItem(i);
});
$('#le-items').addEventListener('click', (e) => {
  const card = e.target.closest('.li-card'); if (!card || !editable()) return;
  const i = +card.dataset.i, it = lap.items[i];
  const hb = e.target.closest('.hb');
  if (hb) {
    const c = it.checks[+hb.closest('.ck').dataset.c];
    c.h = c.h === hb.dataset.h ? '' : hb.dataset.h;
    if (c.h !== 'LANJUT') c.lab = '';
    setDirty(); rerenderItem(i); return;
  }
  if (e.target.closest('.ck-del')) { it.checks.splice(+e.target.closest('.ck').dataset.c, 1); setDirty(); rerenderItem(i); return; }
  if (e.target.closest('.li-del')) {
    if (!confirm(`Hapus item ${it.nama || it.mat_code || i + 1} dari laporan?`)) return;
    lap.items.splice(i, 1); setDirty(); renderItems(); renderRek(); return;
  }
  const add = e.target.dataset.add;
  if (add) {
    it.checks = sortChecks([...it.checks, { g: add, k: '', po: '', akt: '', h: '', lab: '' }]);
    setDirty(); rerenderItem(i);
    const rows = $$(`#le-items .li-card[data-i="${i}"] .ck`);
    const idx = it.checks.map((c, n) => [c, n]).filter(([c]) => c.g === add).pop()[1];
    $('input[data-k=k]', rows[idx])?.focus();
    return;
  }
  if (e.target.dataset.allok) {
    const kosong = it.checks.filter((c) => !c.h);
    (kosong.length ? kosong : it.checks.filter((c) => c.h !== 'X')).forEach((c) => { if (c.h !== 'LANJUT') { c.h = c.g !== 'UMUM' && !c.po && !c.akt ? 'X' : 'OK'; c.lab = ''; } });
    setDirty(); rerenderItem(i); return;
  }
  if (e.target.dataset.foto) { fotoTarget = { i, g: e.target.dataset.foto }; $('#le-file-foto').click(); }
});

async function lookupLib(it, fill) {
  it._lib = null;
  if (!it.mat_code) return;
  try {
    const m = await api('/api/matcode/' + encodeURIComponent(it.mat_code));
    const spec = (m.spec || []).map((s) => ({ g: 'SPEC', k: s.k, po: s.po, akt: '', h: '', lab: '' }));
    if (fill) {
      if (!it.nama) it.nama = m.nama || '';
      if (!it.uom) it.uom = m.uom || '';
      it.checks = sortChecks([...it.checks.filter((c) => c.g !== 'SPEC'), ...spec]);
      setDirty();
    }
    it._lib = { sumber_po: m.sumber_po, key: specKey(spec) };
  } catch { it._lib = 'none'; }
}
function newItem(o = {}) {
  return { po_item: '', mat_code: '', nama: '', qty_po: '', qty: '', uom: '', qty_terima: '', qty_tolak: '', catatan: '', ...o, checks: sortChecks([...(o.checks || [])]), pustaka: o.pustaka ?? true, _lib: o._lib ?? null };
}
$('#le-add-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = $('#le-add-mat').value.trim();
  const rl = (lap.data.qc.lines || []).find((l) => code && String(l.mat_code || '').trim() === code);
  const it = newItem({ mat_code: code, ...(rl ? { nama: rl.nama_barang || '', qty: rl.qty || '', uom: rl.uom || '' } : {}) });
  if (code) await lookupLib(it, true);
  lap.items.push(it); $('#le-add-mat').value = '';
  setDirty(); renderItems(); renderRek();
  $(`#le-items .li-card[data-i="${lap.items.length - 1}"] input[data-f=${it.nama ? 'qty' : 'nama'}]`)?.focus();
});
$('#le-dari-reg').addEventListener('click', async () => {
  const lines = lap.data.qc.lines || [];
  if (!lines.length) { toast('Register belum punya rincian barang'); return; }
  if (lap.items.length && !confirm('Tambahkan rincian barang dari register ke laporan?')) return;
  for (const l of lines) {
    const it = newItem({ mat_code: l.mat_code || '', nama: l.nama_barang || '', qty: l.qty || '', uom: l.uom || '' });
    await lookupLib(it, true);
    lap.items.push(it);
  }
  setDirty(); renderItems(); renderRek();
  toast(`${lines.length} item disalin dari register`);
});

// ---------- foto (PO / spesifikasi / CoA) ----------
let fotoTarget = null; // null = foto PO; {i, g} = foto spesifikasi/CoA item ke-i
async function shrinkImage(file, max = 2000, q = 0.85) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, no) => { const im = new Image(); im.onload = () => ok(im); im.onerror = () => no(new Error(`Foto ${file.name} tidak bisa dibaca`)); im.src = url; });
    const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', q);
  } finally { URL.revokeObjectURL(url); }
}
function busy(on, text = 'Memproses…') { $('#busy-text').textContent = text; $('#busy').classList.toggle('hidden', !on); }
$('#le-foto-po').addEventListener('click', () => { fotoTarget = null; $('#le-file-foto').click(); });
$('#le-file-foto').addEventListener('change', async (e) => {
  const files = [...e.target.files].slice(0, 6); e.target.value = '';
  if (!files.length) return;
  const target = fotoTarget;
  try {
    busy(true, 'Menyiapkan foto…');
    const images = [];
    for (const f of files) images.push(await shrinkImage(f));
    if (target && target.barang) {
      const ada = fotoBarang().length;
      for (let n = 0; n < images.length; n++) {
        busy(true, `Mengunggah foto barang ${n + 1}/${images.length}…`);
        await unggahFile(await (await fetch(images[n])).blob(), 'image/jpeg', `Foto barang ${ada + n + 1}.jpg`);
      }
      busy(false); renderFoto();
      toast(`${images.length} foto barang tersimpan. Isi keterangan di bawah foto bila perlu.`);
      return;
    }
    if (!lap.settings.ocr_available) {
      // baca otomatis belum aktif: foto disimpan sebagai acuan, spesifikasi diketik manual
      const label = target ? `Foto ${target.g === 'COA' ? 'CoA' : 'spesifikasi'} – ${lap.items[target.i]?.nama || 'item'}` : 'Foto PO';
      const ada = (lap.data.files || []).filter((f) => f.nama.startsWith(label)).length;
      for (let n = 0; n < images.length; n++) {
        busy(true, `Mengunggah foto ${n + 1}/${images.length}…`);
        await unggahFile(await (await fetch(images[n])).blob(), 'image/jpeg', `${label}${ada + n ? ' ' + (ada + n + 1) : ''}.jpg`);
      }
      busy(false); renderFoto();
      toast('Foto tersimpan sebagai acuan. Ketik spesifikasi per baris sambil melihat foto (klik foto untuk memperbesar).');
      return;
    }
    busy(true, `Membaca ${target ? (target.g === 'COA' ? 'CoA' : 'spesifikasi') : 'PO'} (${files.length} foto)… bisa sampai 1 menit`);
    if ($('#ocr-dialog').open) { $('#ocr-info').textContent = 'Membaca halaman tambahan… bisa sampai 1 menit'; $('#ocr-go').disabled = $('#ocr-more').disabled = true; }
    const out = await api('/api/ocr', { method: 'POST', body: { mode: target ? 'spec' : 'po', images } });
    busy(false);
    if (target) masukkanSpec(target, out.rows || []);
    else bukaHasilPO(out);
  } catch (err) { busy(false); ocrMerge = false; if ($('#ocr-dialog').open) $('#ocr-error').textContent = err.message; else toast(err.message); }
  finally { $('#ocr-go').disabled = $('#ocr-more').disabled = false; }
});
function masukkanSpec({ i, g }, rows) {
  const it = lap.items[i];
  if (!it || !rows.length) { toast('Tidak ada parameter yang terbaca'); return; }
  let isi = 0, baru = 0;
  for (const r of rows) {
    if (g === 'COA') {
      const ada = it.checks.find((c) => c.g === 'COA' && normKey(c.k) === normKey(r.k));
      if (ada) { ada.akt = r.v; isi++; } else { it.checks.push({ g: 'COA', k: r.k, po: '', akt: r.v, h: '', lab: '' }); baru++; }
    } else {
      const ada = it.checks.find((c) => c.g === 'SPEC' && normKey(c.k) === normKey(r.k));
      if (ada) { ada.po = r.v; isi++; } else { it.checks.push({ g: 'SPEC', k: r.k, po: r.v, akt: '', h: '', lab: '' }); baru++; }
    }
  }
  it.checks = sortChecks(it.checks);
  setDirty(); rerenderItem(i);
  toast(`${baru} baris baru${isi ? `, ${isi} baris diperbarui` : ''}. Periksa kembali hasil bacaan.`);
}
let ocrOut = null, ocrMerge = false;
const specText = (spec) => spec.map((x) => (x.v ? `${x.k} : ${x.v}` : x.k)).join('\n');
const parseSpecText = (t) => String(t || '').split(/\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
  const m = l.match(/^(.*?)\s*:\s*(.*)$/);
  return m ? { k: m[1].trim(), v: m[2].trim() } : { k: l, v: '' };
});
// simpan koreksi di dialog ke ocrOut sebelum digambar ulang / dimasukkan
function ocrSync() {
  if (!ocrOut) return;
  $$('#ocr-body tr.o-row').forEach((tr) => {
    const it = ocrOut.items[+tr.dataset.n], v = (c) => $(c, tr).value.trim();
    Object.assign(it, { _on: $('.o-on', tr).checked, po_item: v('.o-item'), mat_code: v('.o-mat'), nama: v('.o-nama'), qty: v('.o-qpo'), qty_gr: v('.o-qty'), uom: v('.o-uom') });
    it.spec = parseSpecText($(`#ocr-body tr.o-spec[data-n="${tr.dataset.n}"] textarea`).value);
  });
}
function drawOcr() {
  const items = ocrOut.items;
  $('#ocr-body').innerHTML = items.map((it, n) => `
    <tr class="o-row" data-n="${n}"><td><input type="checkbox" class="o-on" ${it._on ? 'checked' : ''}></td>
      <td><input class="o-item" value="${esc(it.po_item || '')}"></td><td><input class="o-mat" value="${esc(it.mat_code || '')}"></td>
      <td><input class="o-nama" value="${esc(it.nama)}"></td><td><input class="o-qpo" value="${esc(it.qty || '')}"></td>
      <td><input class="o-qty" value="${esc(it.qty_gr ?? '')}" placeholder="isi"></td><td><input class="o-uom" value="${esc(it.uom || '')}"></td></tr>
    <tr class="o-spec" data-n="${n}"><td></td><td colspan="6">
      <div class="o-spec-h">Spesifikasi (<span class="o-cnt">${it.spec.length}</span> baris)</div>
      <textarea rows="${Math.min(Math.max(it.spec.length, 1), 14)}" placeholder="Tidak ada spesifikasi terbaca. Ketik manual: PARAMETER : NILAI">${esc(specText(it.spec))}</textarea></td></tr>`).join('')
    || '<tr><td colspan="7" class="empty">Tidak ada item yang terbaca. Coba foto ulang lebih dekat dan terang.</td></tr>';
  $('#ocr-all').checked = items.length > 0 && items.every((i) => i._on);
}
function bukaHasilPO(out) {
  const q = lap.data.qc, reg = q.lines || [];
  const regQty = new Map(reg.filter((l) => l.mat_code).map((l) => [String(l.mat_code).trim(), l.qty]));
  if (ocrMerge && ocrOut) {
    // halaman tambahan: gabungkan dengan hasil sebelumnya (item sama -> spesifikasi ditambahkan)
    ocrSync();
    for (const it of out.items) {
      const ada = ocrOut.items.find((x) => (it.mat_code && x.mat_code === it.mat_code) || (it.po_item && x.po_item === it.po_item));
      if (ada) {
        for (const sp of it.spec) if (!ada.spec.some((x) => x.k.toUpperCase() === sp.k.toUpperCase())) ada.spec.push(sp);
        if (!ada.nama && it.nama) ada.nama = it.nama;
      } else ocrOut.items.push({ ...it, _on: true, qty_gr: regQty.get(String(it.mat_code || '').trim()) || '' });
    }
    for (const k of ['po_no', 'pr_no', 'vendor']) if (!ocrOut[k] && out[k]) ocrOut[k] = out[k];
  } else {
    const adaReg = out.items.some((it) => regQty.has(String(it.mat_code || '').trim()));
    ocrOut = { ...out, items: out.items.map((it) => {
      const onReg = regQty.has(String(it.mat_code || '').trim());
      return { ...it, _on: adaReg ? onReg : true, qty_gr: onReg ? regQty.get(String(it.mat_code).trim()) || '' : '' };
    }) };
    $('#ocr-replace').checked = false;
  }
  ocrMerge = false;
  const warn = [];
  if (ocrOut.po_no && q.po_no && ocrOut.po_no.replace(/\D/g, '') !== String(q.po_no).replace(/\D/g, '')) warn.push(`No. PO di foto (${ocrOut.po_no}) berbeda dengan register (${q.po_no}).`);
  $('#ocr-warn').innerHTML = warn.map(esc).join('<br>');
  $('#ocr-warn').classList.toggle('hidden', !warn.length);
  const nSpec = ocrOut.items.reduce((a, i) => a + i.spec.length, 0);
  $('#ocr-info').textContent = `${ocrOut.items.length} item, ${nSpec} baris spesifikasi terbaca${ocrOut.po_no ? ' · PO ' + ocrOut.po_no : ''}${ocrOut.pr_no ? ' · PR ' + ocrOut.pr_no : ''}${ocrOut.vendor ? ' · ' + ocrOut.vendor : ''}.`;
  $('#ocr-error').textContent = '';
  drawOcr();
  if (!$('#ocr-dialog').open) $('#ocr-dialog').showModal();
}
$('#ocr-all').addEventListener('change', (e) => $$('#ocr-body .o-on').forEach((c) => (c.checked = e.target.checked)));
$('#ocr-body').addEventListener('input', (e) => {
  if (e.target.tagName === 'TEXTAREA') {
    const tr = e.target.closest('tr');
    $('.o-cnt', tr).textContent = parseSpecText(e.target.value).length;
  }
  if (e.target.classList.contains('o-on')) $('#ocr-all').checked = $$('#ocr-body .o-on').every((c) => c.checked);
  $('#ocr-error').textContent = '';
});
$('#ocr-more').addEventListener('click', () => { ocrSync(); ocrMerge = true; fotoTarget = null; $('#le-file-foto').click(); });
$('#ocr-go').addEventListener('click', () => {
  ocrSync();
  const pilih = ocrOut ? ocrOut.items.filter((i) => i._on) : [];
  if (!pilih.length) { $('#ocr-error').textContent = 'Belum ada item yang dicentang. Centang item yang datang pada GR ini (atau centang kotak di judul kolom untuk memilih semua).'; return; }
  const baru = pilih.map((i) => newItem({
    po_item: i.po_item, mat_code: i.mat_code, nama: i.nama, qty_po: i.qty, qty: i.qty_gr, uom: i.uom,
    checks: i.spec.map((sp) => ({ g: 'SPEC', k: sp.k, po: sp.v, akt: '', h: sp.v ? '' : 'X', lab: '' })),
  }));
  if ($('#ocr-replace').checked) lap.items = [];
  lap.items.push(...baru);
  $('#ocr-dialog').close('ok');
  ocrOut = null;
  setDirty(); renderItems(); renderRek();
  Promise.all(baru.map((it) => lookupLib(it, false))).then(renderItems);
  toast(`${baru.length} item dimasukkan dengan ${baru.reduce((a, i) => a + i.checks.filter((c) => c.g === 'SPEC').length, 0)} baris spesifikasi. Periksa kembali lalu Simpan.`);
});

// ---------- lab & lampiran ----------
const LAB_NAMA = { POK: 'Analisa Lab', NDT: 'Analisa komposisi material' };
const JENIS_LAB = { POK: 'Analisa Lab', NDT: 'Analisa komposisi material', COA: 'CoA vendor', LAIN: 'Lainnya' };
function renderLabs() {
  const ed = editable(), dis = ed ? '' : 'disabled';
  const files = new Map((lap.data.files || []).map((f) => [f.id, f]));
  $('#le-labs').innerHTML = lap.labs.map((l, n) => {
    const f = l.file_id ? files.get(l.file_id) : null;
    return `<div class="lab-row" data-n="${n}">
      <select data-l="jenis" ${dis}>${Object.entries(JENIS_LAB).map(([k, v]) => `<option value="${k}" ${l.jenis === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
      <input data-l="nomor" value="${esc(l.nomor || '')}" placeholder="No. laporan / POK" ${dis}>
      <input data-l="ringkasan" value="${esc(l.ringkasan || '')}" placeholder="Ringkasan hasil" ${dis}>
      <span class="lab-file">${f ? `<a href="/api/files/${f.id}" target="_blank" rel="noopener">${esc(f.nama)}</a>` : '<span class="muted small-text">belum ada file</span>'}</span>
      ${ed ? `<button type="button" class="btn small lab-up">${f ? 'Ganti file' : 'Unggah file'}</button><button type="button" class="btn ghost small lab-del">✕</button>` : ''}
    </div>`;
  }).join('') || '<p class="muted small-text">Belum ada laporan lab / CoA.</p>';
  renderLampAuto();
}
$('#le-add-lab').addEventListener('click', () => {
  // usulkan POK/NDT dari jeda lead time yang belum masuk daftar lab
  const q = lap.data.qc;
  const cand = [...(q.holds || []).filter((h) => ['POK', 'NDT'].includes(h.jenis)).map((h) => ({ jenis: h.jenis, nomor: h.no_pok || h.keterangan || '', ringkasan: h.hasil || '' })),
    ...(q.pok_link || []).map((p) => ({ jenis: 'POK', nomor: p.no_pok, ringkasan: p.hasil || '' }))];
  const next = cand.find((c) => c.nomor && !lap.labs.some((l) => l.jenis === c.jenis && l.nomor === c.nomor));
  lap.labs.push(next ? { ...next, file_id: null } : { jenis: 'POK', nomor: '', ringkasan: '', file_id: null });
  setDirty(); renderLabs();
});
$('#le-labs').addEventListener('input', (e) => {
  const row = e.target.closest('.lab-row'); if (!row || !e.target.dataset.l) return;
  lap.labs[+row.dataset.n][e.target.dataset.l] = e.target.value; setDirty(); renderLampAuto();
});
let labTarget = null;
$('#le-labs').addEventListener('click', (e) => {
  const row = e.target.closest('.lab-row'); if (!row) return;
  const n = +row.dataset.n;
  if (e.target.closest('.lab-del')) { lap.labs.splice(n, 1); setDirty(); renderLabs(); return; }
  if (e.target.closest('.lab-up')) { labTarget = n; $('#le-file-lab').click(); }
});
$('#le-file-lab').addEventListener('change', async (e) => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file || labTarget == null) return;
  try {
    busy(true, 'Mengunggah file…');
    let blob = file, type = file.type;
    if (/^image\//.test(type)) { blob = await (await fetch(await shrinkImage(file, 2400, 0.85))).blob(); type = 'image/jpeg'; }
    if (blob.size > 15 * 1024 * 1024) throw new Error('File terlalu besar (maks. 15 MB)');
    const j = await unggahFile(blob, type, file.name);
    lap.labs[labTarget].file_id = j.id;
    setDirty(); renderLabs();
    toast('File terunggah. Klik Simpan untuk menautkannya ke laporan.');
  } catch (err) { toast(err.message); } finally { busy(false); }
});
['#le-lampiran', '#le-distribusi', '#le-catatan'].forEach((s) => $(s).addEventListener('input', () => setDirty()));

// ---------- simpan / final ----------
function bodyLaporan(final = false) {
  return {
    final,
    tgl_terima: $('#le-tgl').value || null, lampiran_lain: $('#le-lampiran').value, distribusi: $('#le-distribusi').value, catatan: $('#le-catatan').value,
    items: lap.items.map((it) => ({ ...it, pustaka: it.pustaka !== false && !(it._lib && it._lib !== 'none' && it._lib.key === specKey(it.checks)), _lib: undefined })),
    labs: lap.labs,
  };
}
async function simpanLaporan(final = false) {
  $('#le-error').textContent = '';
  try {
    const d = await api('/api/laporan/' + lap.id, { method: 'PUT', body: bodyLaporan(final) });
    applyLaporan(d);
    toast(final ? 'Laporan difinalkan' : 'Tersimpan sebagai draft');
    return true;
  } catch (err) { $('#le-error').textContent = err.message; window.scrollTo({ top: 0, behavior: 'smooth' }); return false; }
}
$('#le-save').addEventListener('click', () => simpanLaporan(false));
$('#le-back').addEventListener('click', async () => {
  if (lap.dirty && editable()) {
    if (confirm('Perubahan belum disimpan. Simpan sebagai draft sebelum kembali?')) { if (!(await simpanLaporan(false))) return; }
    else if (!confirm('Kembali tanpa menyimpan? Perubahan akan hilang.')) return;
  }
  setDirty(false);
  location.hash = 'laporan';
});
$('#le-final').addEventListener('click', () => {
  if (confirm('Finalkan laporan? Setelah final, laporan terkunci (bisa dibuka kembali bila perlu koreksi).')) simpanLaporan(true);
});
$('#le-reset').addEventListener('click', async () => {
  if (!confirm('Reset laporan ini? Semua item, checklist, data lab, dan file lampiran laporan akan dihapus, status kembali Outstanding.')) return;
  try { applyLaporan(await api(`/api/laporan/${lap.id}`, { method: 'DELETE' })); toast('Laporan direset, status kembali Outstanding'); } catch (err) { toast(err.message); }
});
$('#le-buka').addEventListener('click', async () => {
  if (!confirm('Buka kembali laporan final untuk dikoreksi?')) return;
  try { applyLaporan(await api(`/api/laporan/${lap.id}/buka`, { method: 'POST' })); toast('Laporan dibuka kembali (draf)'); } catch (err) { toast(err.message); }
});

// ---------- cetak ----------
function renderLampAuto() {
  const a = lampiranList(false);
  $('#le-lamp-auto').innerHTML = a.length ? a.map((x) => '- ' + esc(x)).join('<br>') : '–';
}
function lampiranList(manual = true) {
  const out = [];
  const coa = lap.items.some((i) => i.checks.some((c) => c.g === 'COA')) || lap.labs.some((l) => l.jenis === 'COA');
  if (coa) out.push('Certificate of Analysis');
  if (fotoBarang().length) out.push(`Foto barang (${fotoBarang().length} foto)`);
  for (const l of lap.labs) {
    if (l.jenis === 'POK') out.push(`Laporan Analisa Lab${l.nomor ? ' (POK ' + l.nomor + ')' : ''}`);
    else if (l.jenis === 'NDT') out.push(`Laporan Analisa komposisi material${l.nomor ? ' No. ' + l.nomor : ''}`);
    else if (l.jenis === 'LAIN' && (l.nomor || l.ringkasan)) out.push([l.nomor, l.ringkasan].filter(Boolean).join(' – '));
  }
  if (manual) for (const s of $('#le-lampiran').value.split('\n')) { const x = s.replace(/^\s*-\s*/, '').trim(); if (x && !out.includes(x)) out.push(x); }
  return [...new Set(out)];
}
function laporanPrintHTML() {
  // Mengikuti format laporan QC Pusri (A4, margin kiri 2,5 / kanan 1,5 / atas-bawah 2 cm; isi 170 mm). Hal. 2: checklist kesesuaian, portrait.
  const q = lap.data.qc, st = lap.settings, items = lap.items, final = lap.data.report?.status === 'final';
  const noQc = nomorQcLengkap(q), kes = kesimpulanLap(items);
  const logoSrc = `${location.origin}/img/logo-pusri.png`, logoFb = `this.onerror=null;this.src='${location.origin}/logo-pusri.png'`;
  const nl = (x) => esc(x || '').replace(/\n/g, '<br>');
  const tgl = (iso) => (iso ? `${String(iso).slice(8, 10)}.${String(iso).slice(5, 7)}.${String(iso).slice(0, 4)}` : '');
  const qtyTxt = (n, u) => (n == null || n === '' ? '' : `${n} ${u || ''}`.trim());
  // petugas QC terdaftar (register / akun petugas bidang ini); Karung tanpa petugas -> pengguna petugas yang mencetak
  const pencetak = ['petugas', 'admin'].includes(state.me.role);
  const petNama = q.petugas_nama || (pencetak ? state.me.name : '');
  const petBadge = q.petugas_nama ? q.petugas_badge : (pencetak ? state.me.badge : '');
  const badge = (b) => `Badge : ${b ? esc(b) : ''}`;
  const tglCetak = tgl(todayJakarta());
  const lamp = lampiranList();
  const fld = (k, v) => `<tr><td class="fk">${k}</td><td class="fc">:</td><td class="fv">${v}</td></tr>`;
  const sig = (judul, nama, b, first, tanggal = '') => `<div class="row sh ${first ? 'first' : ''}">${judul}</div>
    <div class="row sg"><div class="c1">${esc(nama || '')}</div><div class="c2">${badge(b)}</div><div class="c3">Tanggal : ${esc(tanggal)}</div><div class="c4"></div></div>`;

  // ----- halaman 2: baris tabel -----
  const KES = { OK: 'OK', 'TIDAK OK': 'NOT OK', LANJUT: '', X: '' };
  const kesItem = { Terima: 'OK', Tolak: 'NOT OK', 'Terima Sebagian': 'OK / NOT OK', Menunggu: '' };
  const GRP2 = { UMUM: 'PEMERIKSAAN UMUM', SPEC: 'SPECIFICATION', COA: 'CERTIFICATE OF ANALYSIS' };
  const blank = '<tr class="bl"><td></td><td colspan="2"></td><td></td><td></td><td></td></tr>';
  const body2 = items.map((it, n) => {
    const h = hasilItemLap(it), { t, r } = qtyHasil(it);
    const ketItem = [h === 'Terima Sebagian' ? `Diterima ${qtyTxt(fmtNum(t), it.uom)}, ditolak ${qtyTxt(fmtNum(r), it.uom)}` : h === 'Tolak' ? `Ditolak ${qtyTxt(fmtNum(r), it.uom)}` : '', it.catatan || '']
      .filter(Boolean).join('; ');
    let out = (n ? blank : '') + blank + `<tr class="it"><td class="no">${n + 1}</td><td colspan="2">${it.mat_code ? `<b>${esc(it.mat_code)}</b> &nbsp; ` : ''}${esc(it.nama)}</td><td class="qt">${esc(qtyTxt(it.qty, it.uom).replace(' ', ''))}</td>
      <td class="ks ${h === 'Tolak' ? 'nok' : ''}">${kesItem[h] || ''}</td><td class="kt">${esc(ketItem)}</td></tr>`;
    let last = '';
    for (const c of it.checks) {
      // spesifikasi PO dicetak utuh seperti di PO (judul SPECIFICATION/REFERENCE/NOTE ikut dari teks PO)
      if (c.g !== last) { out += blank + (c.g === 'SPEC' ? '' : `<tr><td></td><td colspan="2">${GRP2[c.g]}</td><td></td><td></td><td></td></tr>`); last = c.g; }
      const lab = c.h === 'LANJUT' ? `Menunggu ${LAB_NAMA[c.lab] || 'pemeriksaan lanjut'}` : '';
      let ket = '';
      if (c.g === 'SPEC') ket = c.akt && !/^sesuai$/i.test(c.akt) ? c.akt : '';
      if (c.g === 'UMUM') ket = c.akt && !/^sesuai$/i.test(c.akt) ? c.akt : '';
      if (c.g === 'COA') ket = c.po ? `Syarat/CoA vendor: ${c.po}` : '';
      ket = [ket, lab].filter(Boolean).join('; ');
      const val = c.g === 'COA' ? (c.akt || c.po) : c.g === 'SPEC' ? c.po : '';
      const kv = c.g === 'COA'
        ? `<td colspan="2">${esc(c.k)}${val ? ' : ' + esc(val) : ''}</td>`
        : val ? `<td class="pk">${esc(c.k)}</td><td class="pv">: ${esc(val)}</td>` : `<td colspan="2">${esc(c.k)}</td>`;
      out += `<tr>${'<td></td>'}${kv}<td></td><td class="ks ${c.h === 'TIDAK OK' ? 'nok' : ''}">${KES[c.h] || ''}</td><td class="kt">${esc(ket)}</td></tr>`;
    }
    return out;
  }).join('') + blank;

  // stempel halaman 2: QC APPROVED / QC NOT APPROVED (laporan final); draf tetap bertanda DRAF
  const rek = rekomendasiLap(items);
  const stamp = !final || !rek ? '' : rek === 'Tolak' ? '<div class="stamp nok"><span>QC NOT APPROVED</span></div>' : '<div class="stamp ok"><span>QC APPROVED</span></div>';
  // ----- halaman 3 dst.: lampiran foto barang, maks. 4 foto per halaman -----
  const fb = fotoBarang();
  const fotoPages = Array.from({ length: Math.ceil(fb.length / 4) }, (_, p) => `
<section class="p3f">
  <div class="h2"><img src="${logoSrc}" onerror="${logoFb}" alt="PUSRI"><div class="t">DEPARTEMEN INSPEKSI TEKNIK II<br>KELOMPOK QUALITY CONTROL</div></div>
  <div class="h2b">QUALITY CONTROL</div>
  <table class="mt"><tr><td class="k">PO. No.</td><td>: ${esc(q.po_no)}</td></tr><tr><td class="k">Document No.</td><td>: ${esc(noQc)}</td></tr></table>
  <div class="ft-title">LAMPIRAN FOTO BARANG${fb.length > 4 ? ` (${p + 1}/${Math.ceil(fb.length / 4)})` : ''}</div>
  <div class="fgrid">${fb.slice(p * 4, p * 4 + 4).map((f, k) => `<figure><div class="fi"><img src="${location.origin}/api/files/${f.id}" alt=""></div>
    <figcaption>Foto ${p * 4 + k + 1}${capFoto(f) ? ' – ' + esc(capFoto(f)) : ''}</figcaption></figure>`).join('')}</div>
</section>`).join('');

  return `<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><title>Laporan QC ${esc(noQc)}</title>
<style>
  .p3f { break-before: page; width: 100%; }
  .ft-title { text-align: center; font-weight: 700; font-size: 11pt; margin: 1mm 0 3mm; }
  .fgrid { display: grid; grid-template-columns: 1fr 1fr; grid-auto-rows: 101mm; gap: 4mm; }
  .fgrid figure { margin: 0; border: .75pt solid #000; display: flex; flex-direction: column; break-inside: avoid; }
  .fgrid .fi { flex: 1; display: flex; align-items: center; justify-content: center; overflow: hidden; padding: 2mm; }
  .fgrid img { max-width: 100%; max-height: 90mm; object-fit: contain; }
  .fgrid figcaption { border-top: .75pt solid #000; padding: 1.2mm 2mm; font-size: 8.5pt; min-height: 6mm; }
  @page { size: A4 portrait; margin: 20mm 15mm 20mm 25mm; @top-right { content: "PAGE " counter(page) " OF " counter(pages); font: 6.5pt Arial, sans-serif; vertical-align: bottom; padding-bottom: 1mm; } }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: Arial, Helvetica, sans-serif; color: #000; font-size: 9.5pt; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  ${final ? '' : '.wm { position: fixed; top: 40%; left: 0; right: 0; text-align: center; font-size: 100pt; font-weight: 700; color: rgba(200,0,0,.10); transform: rotate(-30deg); z-index: -1; }'}
  /* ---- halaman 1 ---- */
  .frame { width: 100%; border: .75pt solid #000; }
  .hdr { display: grid; grid-template-columns: 16.3mm 69.2mm 1fr; height: 20.6mm; border-bottom: .75pt solid #000; }
  .hdr > div + div { border-left: .75pt solid #000; }
  .hdr .lg { display: flex; justify-content: center; padding-top: 2.6mm; } .hdr .lg img { max-width: 12.6mm; max-height: 16mm; height: auto; align-self: flex-start; }
  .hdr .tt, .hdr .dp { display: flex; align-items: center; justify-content: center; text-align: center; font-weight: 700; }
  .hdr .tt { font-size: 13pt; } .hdr .dp { font-size: 11pt; line-height: 1.2; }
  .bd { padding: 5mm 0 9mm; border-bottom: .75pt solid #000; }
  .bd .no { text-align: center; font-weight: 700; margin-bottom: 6.2mm; }
  table.fl { border-collapse: collapse; margin-left: 16.9mm; width: calc(100% - 16.9mm); }
  table.fl td { padding: 0; height: 5.1mm; vertical-align: top; line-height: 5.1mm; }
  .fk { width: 66.4mm; } .fc { width: 2.7mm; } .fv { padding-left: .3mm !important; }
  table.fl tr.gap td { height: 13mm; }
  .row { border-bottom: .75pt solid #000; }
  .row:last-child { border-bottom: 0; }
  .vk { display: grid; grid-template-columns: 83.6mm 1fr; align-items: center; font-weight: 700; padding-left: 4.2mm; }
  .vk.v { min-height: 12.4mm; } .vk.k { min-height: 11.3mm; padding-top: 1mm; padding-bottom: 1mm; } .vk span { padding-right: 2mm; }
  .vk .val::before { content: ": "; }
  .ld { display: grid; grid-template-columns: 85.5mm 1fr; min-height: 20.8mm; }
  .ld > div { padding: 1.8mm 4.2mm; } .ld > div + div { border-left: .75pt solid #000; padding-left: 1.2mm; }
  .ld b { display: block; margin-bottom: .8mm; } .ld ul { margin: 0; padding: 0; list-style: none; } .ld li::before { content: "- "; }
  .tg { padding: .6mm 0 .6mm 4.2mm; font-weight: 700; min-height: 9mm; }
  .tg div { display: grid; grid-template-columns: 79.4mm 3mm 1fr; line-height: 3.9mm; }
  .tg span:nth-child(3) { font-weight: 400; }
  .sh { text-align: center; font-weight: 700; height: 10.4mm; display: flex; align-items: center; justify-content: center; }
  .sh.first { height: 6mm; }
  .sg { display: grid; grid-template-columns: 41.7mm 43.8mm 35.7mm 1fr; min-height: 12.2mm; }
  .sg > div { padding: 3.2mm 4.2mm 0; } .sg > div + div { border-left: .75pt solid #000; }
  .sg .c2 { padding-left: 7mm; } .sg .c3 { padding: 3.6mm 1mm 0; }
  /* ---- halaman 2 ---- */
  .p2 { break-before: page; width: 100%; position: relative; }
  .stamp { position: absolute; left: 0; right: 0; top: 95mm; text-align: center; z-index: 5; pointer-events: none; }
  .stamp span { display: inline-block; transform: rotate(-24deg); font-size: 46pt; font-weight: 800; letter-spacing: 2pt; padding: 3mm 8mm;
    border: 2.5mm double currentColor; border-radius: 4mm; opacity: .28; white-space: nowrap; }
  .stamp.ok span { color: #0a7a3c; } .stamp.nok span { color: #c00; }
  .h2 { display: grid; grid-template-columns: 15mm 1fr; align-items: center; column-gap: 3mm; }
  .h2 img { width: 12mm; } .h2 .t { font-weight: 700; font-size: 12.5pt; line-height: 1.2; }
  .h2b { text-align: right; font-weight: 700; font-size: 9.5pt; margin: -1mm 0 1.5mm; padding-right: 22mm; }
  table.mt { border-collapse: collapse; font-size: 10pt; margin-bottom: 2.5mm; }
  table.mt td { padding: .3mm 0; } table.mt td.k { width: 61mm; }
  table.sp { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 7.6pt; border: .75pt solid #000; }
  table.sp thead { display: table-header-group; }
  table.sp th { font-weight: 400; font-size: 9pt; border: .75pt solid #000; padding: .8mm .5mm; line-height: 1.25; }
  table.sp td { border-left: .75pt solid #000; border-right: .75pt solid #000; border-bottom: .4pt solid #8a8a8a; padding: .45mm 1mm; height: 4mm; vertical-align: middle; word-wrap: break-word; }
  table.sp td.pk { border-right: 0; } table.sp td.pv { border-left: 0; }
  table.sp tr { break-inside: avoid; }
  table.sp tr.bl td { height: 3mm; padding: 0; }
  table.sp td.no, table.sp td.qt, table.sp td.ks { text-align: center; }
  table.sp td.kt { font-size: 7pt; } table.sp .nok { color: #c00; font-weight: 700; }
  table.sp tr.ft td { border-top: .75pt solid #000; border-bottom: 0; vertical-align: top; padding: 2mm; font-size: 9pt; height: auto; }
</style></head><body>
${final ? '' : '<div class="wm">DRAF</div>'}
<div class="frame">
  <div class="hdr"><div class="lg"><img src="${logoSrc}" onerror="${logoFb}" alt="PUSRI"></div><div class="tt">QUALITY CONTROL</div><div class="dp">DEPARTEMEN INSPEKSI TEKNIK II<br>KELOMPOK QUALITY CONTROL</div></div>
  <div class="bd">
    <div class="no">${esc(noQc)}</div>
    <table class="fl">
      ${fld('Nomor Order Pembelian (PO No.)', esc(q.po_no))}
      ${fld('Nomor Permintaan Pembelian (PR No.)', esc(q.no_pr))}
      ${fld('Cara Penyerahan', esc(String(q.penyerahan || '').toUpperCase()))}
      ${fld('No. Code Material (Mat. Code)', esc(items.map((i) => i.mat_code).filter(Boolean).join(', ')) + (items.some((i) => i.mat_code) ? ',' : ''))}
      ${fld('Nama Part ( Name of Part )', items.map((i) => esc(i.nama)).join('<br>'))}
      ${fld('Jumlah Item / Quantity', `${items.length} Item;&nbsp; ${esc(items.map((i) => qtyTxt(i.qty, i.uom)).filter(Boolean).join(', '))}`)}
    </table>
  </div>
  <div class="row vk v"><span>Vendor</span><span class="val">${esc(q.vendor)}</span></div>
  <div class="row vk k"><span>Kesimpulan Quality Control</span><span class="val">${esc(kes)}</span></div>
  <div class="row ld"><div><b>Lampiran :</b><ul>${lamp.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div><div><b>Keterangan :</b>${nl($('#le-distribusi').value)}</div></div>
  <div class="row tg">
    <div><span>Tanggal Penerimaan / Kedatangan Barang</span><span>:</span><span>${esc(tgl($('#le-tgl').value))}</span></div>
    <div><span>Tanggal&nbsp; Permintaan QC diterima</span><span>:</span><span>${esc(tgl(q.tgl_masuk))}</span></div>
  </div>
  ${sig('Petugas Quality Control oleh :', petNama, petBadge, true, tglCetak)}
  ${sig('Diperiksa oleh :', st.diperiksa_nama, st.diperiksa_badge)}
  ${sig('Disetujui oleh :', st.disetujui_nama, st.disetujui_badge)}
</div>

<section class="p2">
  ${stamp}
  <div class="h2"><img src="${logoSrc}" onerror="${logoFb}" alt="PUSRI"><div class="t">DEPARTEMEN INSPEKSI TEKNIK II<br>KELOMPOK QUALITY CONTROL</div></div>
  <div class="h2b">QUALITY CONTROL</div>
  <table class="mt"><tr><td class="k">PO. No.</td><td>: ${esc(q.po_no)}</td></tr><tr><td class="k">PR. No.</td><td>: ${esc(q.no_pr)}</td></tr><tr><td class="k">Document No.</td><td>: ${esc(noQc)}</td></tr></table>
  <table class="sp">
    <colgroup><col style="width:9mm"><col style="width:45mm"><col style="width:44mm"><col style="width:14mm"><col style="width:24mm"><col></colgroup>
    <thead><tr><th>NO</th><th colspan="2">SPESIFIKASI<br>PADA ORDER PEMBELIAN (PO)</th><th>QTY</th><th>KESESUAIAN<br>(OK / NOT OK)</th><th>KETERANGAN</th></tr></thead>
    <tbody>${body2}
      <tr class="ft"><td colspan="3"><b>Keterangan :</b><br>${nl($('#le-catatan').value)}</td><td colspan="3"><b>Kesimpulan :</b> ${esc(kes)}<br><br>Oleh : ${esc(petNama || '')}${petBadge ? ', Badge ' + esc(petBadge) : ''}</td></tr>
    </tbody>
  </table>
</section>
${fotoPages}
</body></html>`;
}
$('#le-print').addEventListener('click', async () => {
  if (!lap.items.length) { toast('Laporan belum berisi item'); return; }
  if (lap.data.report?.status !== 'final' && !confirm('Laporan belum final, akan dicetak dengan tanda DRAF. Lanjutkan?')) return;
  printHTML(laporanPrintHTML());
  if (lap.data.report?.status === 'final') api(`/api/laporan/${lap.id}/dicetak`, { method: 'POST' }).catch(() => {});
});
function printHTML(html) {
  let f = document.getElementById('print-frame');
  if (f) f.remove();
  f = document.createElement('iframe');
  f.id = 'print-frame';
  f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  document.body.appendChild(f);
  const doc = f.contentDocument;
  doc.open(); doc.write(html); doc.close();
  let printed = false;
  const go = () => { if (printed) return; printed = true; f.contentWindow.focus(); f.contentWindow.print(); };
  const imgs = [...doc.images].filter((i) => !i.complete);
  if (!imgs.length) { setTimeout(go, 50); return; }
  let sisa = imgs.length;
  imgs.forEach((i) => { const done = () => { if (--sisa <= 0) go(); }; i.addEventListener('load', done, { once: true }); i.addEventListener('error', done, { once: true }); });
  setTimeout(go, 8000);
}

// ---------- admin: pengaturan laporan & pustaka ----------
async function loadAdminLaporan() {
  const st = await api('/api/settings');
  const f = $('#set-form');
  for (const k of ['diperiksa_nama', 'diperiksa_badge', 'disetujui_nama', 'disetujui_badge', 'distribusi_default']) f.elements[k].value = st[k] || '';
  f.elements.ocr_enabled.checked = st.ocr_enabled === '1';
  $('#ocr-note').textContent = st.ocr_key ? '' : '(ANTHROPIC_API_KEY belum diisi di variabel Railway)';
  loadMatcode();
}
async function loadMatcode() {
  const rows = await api('/api/matcode?q=' + encodeURIComponent($('#ml-q').value.trim()));
  $('#ml-body').innerHTML = rows.map((m) => `<tr><td>${esc(m.mat_code)}</td><td>${esc(m.nama || '')}</td><td class="num">${m.n_spec ?? 0}</td><td>${m.sumber_po ? 'PO ' + esc(m.sumber_po) : ''}<div class="sub">${esc(m.updated_nama || '')} · ${fmtDate(m.updated_at)}</div></td>
    <td><button class="btn small danger" data-del="${esc(m.mat_code)}">Hapus</button></td></tr>`).join('') || '<tr><td colspan="5" class="empty">Pustaka masih kosong. Terisi otomatis saat laporan disimpan.</td></tr>';
}
let mlT;
$('#ml-q').addEventListener('input', () => { clearTimeout(mlT); mlT = setTimeout(() => loadMatcode().catch((e) => toast(e.message)), 300); });
$('#ml-body').addEventListener('click', async (e) => {
  const code = e.target.dataset.del; if (!code) return;
  if (!confirm(`Hapus Mat. Code ${code} dari pustaka?`)) return;
  try { await api('/api/matcode/' + encodeURIComponent(code), { method: 'DELETE' }); loadMatcode(); } catch (err) { toast(err.message); }
});
$('#set-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const b = Object.fromEntries(new FormData(e.target));
  b.ocr_enabled = e.target.elements.ocr_enabled.checked ? '1' : '0';
  try { await api('/api/settings', { method: 'PUT', body: b }); toast('Pengaturan laporan tersimpan'); } catch (err) { toast(err.message); }
});
