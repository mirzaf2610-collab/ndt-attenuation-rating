'use strict';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const state = { me: null, thresholds: { green: 5, yellow: 10 }, meta: { bidang: [] }, petugas: [], holidays: new Set(), editing: null };

// ---------- util ----------
async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
  });
  if (res.status === 401 && path !== '/api/login') { showLogin(); throw new Error('Sesi berakhir, silakan masuk lagi'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || data.message || `Gagal (${res.status})`);
  return data;
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const BULAN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
function fmtDate(s) { if (!s) return '–'; const [y, m, d] = String(s).slice(0, 10).split('-'); return `${+d} ${BULAN[+m - 1]} ${y}`; }
function fmtShort(s) { if (!s) return ''; const [y, m, d] = String(s).slice(0, 10).split('-'); return `${+d}-${BULAN[+m - 1]}${y !== todayJakarta().slice(0, 4) ? '-' + y.slice(2) : ''}`; }
function fmtDateTime(s) { if (!s) return ''; const t = String(s); return `${fmtDate(t)} ${t.slice(11, 16)}`; }
const LABEL = { hijau: 'Hijau', kuning: 'Kuning', merah: 'Merah' };
const pill = (w) => `<span class="pill ${w}">${LABEL[w] || w}</span>`;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), 3000); }
function todayJakarta() { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date()); }
function countWorkdays(start, end) {
  if (!start) return 0;
  const d = new Date(start + 'T00:00:00Z'), e = new Date((end || todayJakarta()) + 'T00:00:00Z');
  let n = 0;
  while (d <= e) { const wd = d.getUTCDay(); if (wd !== 0 && wd !== 6 && !state.holidays.has(d.toISOString().slice(0, 10))) n++; d.setUTCDate(d.getUTCDate() + 1); }
  return n;
}
// hari kerja jeda (sama dengan server): mulai s.d. sehari sebelum selesai; jeda berjalan s.d. end
function countPaused(start, end, holds) {
  if (!start || !holds || !holds.length) return 0;
  const e0 = end || todayJakarta(), days = new Set();
  for (const h of holds) {
    let a = h.mulai < start ? start : h.mulai;
    let b = h.selesai ? new Date(new Date(h.selesai + 'T00:00:00Z').getTime() - 86400000).toISOString().slice(0, 10) : e0;
    if (b > e0) b = e0;
    const d = new Date(a + 'T00:00:00Z'), z = new Date(b + 'T00:00:00Z');
    while (d <= z) { const k = d.toISOString().slice(0, 10), wd = d.getUTCDay(); if (wd !== 0 && wd !== 6 && !state.holidays.has(k)) days.add(k); d.setUTCDate(d.getUTCDate() + 1); }
  }
  return days.size;
}
function statusFor(n) { return n <= state.thresholds.green ? 'hijau' : n <= state.thresholds.yellow ? 'kuning' : 'merah'; }
const myBidang = () => String(state.me?.bidang || '').split(',').filter(Boolean);
const bidangLabel = (b) => String(b || '').split(',').filter(Boolean).join(' & ');
const isInputter = () => ['admin', 'tu'].includes(state.me?.role);
const canProgress = (it) => isInputter() || (state.me.role === 'petugas' && (it.bidang === 'Karung' || it.petugas_id === state.me.id || myBidang().includes(it.bidang)));
const LAP_LABEL = { belum: 'Outstanding', draf: 'Draf', menunggu_lab: 'Menunggu lab', final: 'Final' };
const ROLE_LABEL = { admin: 'Admin', tu: 'TU QC', petugas: 'Petugas QC', viewer: 'Viewer' };
const kendalaCell = (i) => i.kendala
  ? `${esc(i.kendala)}${i.update_terakhir ? `<div class="sub">update ${fmtDate(i.update_terakhir)}</div>` : ''}`
  : i.perlu_kendala && !i.selesai ? '<span class="warn">Belum update kendala</span>' : '<span class="muted">–</span>';
const bidangCell = (i) => `${esc(i.bidang || '–')}<div class="sub">${esc(i.petugas_nama || (i.bidang === 'Karung' ? 'semua petugas' : ''))}</div>`;
const qcCell = (i) => `<span class="tag ${i.jenis === 'DC' ? 'dc' : ''}">${esc(i.jenis || 'WH')}</span>${esc(i.no_qc || '–')}`;
// Lead time efektif (tanpa hari jeda pihak ketiga); aktual tetap ditampilkan sebagai pengingat
const ltCell = (i) => {
  if (i.hari_kerja == null) return '<span class="muted">–</span>';
  const tip = `${i.selesai ? 'P s.d. G' : 'P s.d. hari ini (outstanding)'}${i.hari_jeda ? ` · efektif ${i.hari_kerja} hk, aktual ${i.hari_aktual} hk, jeda pihak ketiga ${i.hari_jeda} hk` : ''}`;
  return `<span class="lt ${i.warna} ${i.selesai ? '' : 'running'}" title="${tip}">${i.hari_kerja}</span>`
    + (i.sedang_jeda ? `<div class="jeda-tag" title="Lead time dijeda: menunggu ${esc(jedaLabel(i.sedang_jeda))}">⏸ ${esc(jedaLabel(i.sedang_jeda))}</div>` : '')
    + (i.hari_jeda ? `<div class="sub" title="Lead time aktual (termasuk jeda)">akt. <span class="lt-akt ${i.warna_aktual}">${i.hari_aktual}</span></div>` : '');
};
const jedaLabel = (k) => (state.meta && state.meta.jeda && state.meta.jeda[k]) || k;
// Daftar jeda lead time (menunggu pihak ketiga) — dipakai di form QC dan lembar laporan
function renderHolds(box, it, canEdit, onChange) {
  const hs = it.holds || [];
  const open = hs.find((h) => !h.selesai);
  const opts = Object.entries(state.meta.jeda || {}).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
  const today = todayJakarta(), p = String(it.tgl_masuk || '').slice(0, 10), g = it.tgl_keluar ? String(it.tgl_keluar).slice(0, 10) : '';
  const maxD = g || today;
  const hk = (h) => countPaused(h.mulai, g || null, [h]);
  const oldPok = (it.pok_link || []).filter((x) => x.status !== 'Batal' && !hs.some((h) => h.pok_id === x.id));
  const item = (h) => `<li class="${h.selesai ? '' : 'open'}" data-hid="${h.id}">
      <span class="h-nama">${h.selesai ? '' : '⏸ '}<b>${esc(jedaLabel(h.jenis))}${h.no_pok ? ' · POK ' + esc(h.no_pok) : ''}</b>${h.keterangan ? ' – ' + esc(h.keterangan) : ''}${h.hasil ? `<div class="sub">Hasil: ${esc(h.hasil)}</div>` : ''}</span>
      <span class="h-tgl">Mulai <b>${fmtShort(h.mulai)}</b> · Hasil keluar <b>${h.selesai ? fmtShort(h.selesai) : '<span class="warn-soft">belum</span>'}</b>
        <span class="muted small-text">(${hk(h)} hk dijeda${h.oleh ? ' · ' + esc(h.oleh) : ''})</span></span>
      ${canEdit && !h.selesai ? `<span class="hold-end"><input type="date" class="h-sel" value="${today}" max="${maxD}" min="${h.mulai}"><input class="h-has" placeholder="Hasil (opsional)"><button type="button" class="btn small primary h-end">Hasil keluar</button></span>` : ''}
      ${canEdit ? `<span class="hold-act"><button type="button" class="btn ghost small h-edit">Ubah</button><button type="button" class="btn ghost small h-del" title="Hapus data jeda">✕</button></span>` : ''}
    </li>`;
  const editRow = (h) => `<li class="editing" data-hid="${h.id}">
      <select class="e-jenis">${Object.entries(state.meta.jeda || {}).map(([k, v]) => `<option value="${k}" ${k === h.jenis ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>
      <input class="e-pok" value="${esc(h.no_pok || '')}" placeholder="No. POK" ${h.jenis === 'POK' ? '' : 'hidden'}>
      <input class="e-ket" value="${esc(h.keterangan || '')}" placeholder="Keterangan / sampel">
      <input class="e-has" value="${esc(h.hasil || '')}" placeholder="Hasil">
      <label class="mini">Mulai<input type="date" class="e-mulai" value="${h.mulai}" max="${maxD}"></label>
      <label class="mini">Hasil keluar<input type="date" class="e-sel" value="${h.selesai || ''}" max="${maxD}"></label>
      <button type="button" class="btn small primary h-save">Simpan</button><button type="button" class="btn small h-cancel">Batal</button>
    </li>`;
  const draw = (editId) => {
    box.innerHTML = `
    <div class="holds-head"><strong>Jeda lead time (pihak ketiga)</strong>
      <span class="muted small-text">Efektif <b>${it.hari_kerja ?? '–'}</b> hk · aktual ${it.hari_aktual ?? '–'} hk${it.hari_jeda ? ` · dijeda ${it.hari_jeda} hk` : ''}</span></div>
    ${hs.length ? `<ul class="holds">${hs.map((h) => (h.id === editId ? editRow(h) : item(h))).join('')}</ul>` : ''}
    ${oldPok.length ? `<div class="old-pok"><span class="muted small-text">POK tercatat sebelumnya (belum menjeda lead time):</span>
      ${oldPok.map((x) => `<span class="chip">POK ${esc(x.no_pok)} · ${fmtShort(x.tanggal)}${x.tgl_hasil ? ' → ' + fmtShort(x.tgl_hasil) : ''} · ${esc(x.status)}${canEdit ? ` <button type="button" class="btn small h-conv" data-pok="${x.id}">Jadikan jeda</button>` : ''}</span>`).join(' ')}</div>` : ''}
    ${canEdit ? `<div class="hold-add">
        <select class="h-jenis">${opts}</select>
        <input class="h-pok" placeholder="No. POK">
        <input class="h-ket" placeholder="Keterangan / sampel (mis. Turbolube 68, tes valve di bengkel)">
        <label class="mini">Mulai / tgl kirim<input type="date" class="h-mulai" value="${open || g ? '' : today}" max="${maxD}"></label>
        <label class="mini">Hasil keluar <span class="muted">(kosongkan bila belum)</span><input type="date" class="h-selesai" max="${maxD}"></label>
        <input class="h-hasil" placeholder="Hasil (opsional)">
        <button type="button" class="btn small h-add">+ Catat jeda</button>
      </div>
      <p class="muted small-text hold-note">${open ? 'Masih ada jeda yang berjalan: jeda baru hanya bisa dicatat lengkap dengan tanggal hasil keluar.' : g ? 'QC sudah ditutup: catat jeda lengkap dengan tanggal mulai dan hasil keluar.' : 'Hari mulai s.d. sehari sebelum hasil keluar tidak dihitung lead time.'}</p>` : ''}
    ${!hs.length && !canEdit ? '<p class="muted small-text">Tidak ada jeda.</p>' : ''}`;
  };
  draw(null);
  const togglePok = () => { const j = $('.h-jenis', box); if (j) $('.h-pok', box).hidden = j.value !== 'POK'; };
  togglePok();
  box.onchange = (e) => {
    if (e.target.classList.contains('h-jenis')) togglePok();
    if (e.target.classList.contains('e-jenis')) $('.e-pok', e.target.closest('li')).hidden = e.target.value !== 'POK';
  };
  box.onclick = async (e) => {
    const li = e.target.closest('li[data-hid]');
    const hid = li && Number(li.dataset.hid);
    if (e.target.closest('.h-edit') && li) { draw(hid); togglePok(); return; }
    if (e.target.closest('.h-cancel')) { draw(null); togglePok(); return; }
    try {
      let r;
      if (e.target.closest('.h-add')) {
        const mulai = $('.h-mulai', box).value, selesai = $('.h-selesai', box).value;
        if (!mulai) { toast('Isi tanggal mulai jeda'); return; }
        if ((open || g) && !selesai) { toast('Isi tanggal hasil keluar'); return; }
        const jenis = $('.h-jenis', box).value, noPok = $('.h-pok', box).value.trim();
        if (jenis === 'POK' && !noPok) { toast('Isi nomor POK'); $('.h-pok', box).focus(); return; }
        r = await api(`/api/items/${it.id}/holds`, { method: 'POST', body: { jenis, no_pok: jenis === 'POK' ? noPok : null, keterangan: $('.h-ket', box).value, mulai, selesai: selesai || null, hasil: $('.h-hasil', box).value } });
        toast(selesai ? 'Jeda tercatat' : 'Lead time dijeda');
      } else if (e.target.closest('.h-end') && li) {
        r = await api(`/api/items/${it.id}/holds/${hid}`, { method: 'PUT', body: { selesai: $('.h-sel', li).value, ...($('.h-has', li).value.trim() ? { hasil: $('.h-has', li).value.trim() } : {}) } });
        toast('Hasil keluar tercatat, lead time berjalan lagi');
      } else if (e.target.closest('.h-save') && li) {
        r = await api(`/api/items/${it.id}/holds/${hid}`, { method: 'PUT', body: { jenis: $('.e-jenis', li).value, no_pok: $('.e-pok', li).value, keterangan: $('.e-ket', li).value, hasil: $('.e-has', li).value, mulai: $('.e-mulai', li).value, selesai: $('.e-sel', li).value || null } });
        toast('Data jeda diperbarui');
      } else if (e.target.closest('.h-conv')) {
        r = await api(`/api/items/${it.id}/holds`, { method: 'POST', body: { from_pok: Number(e.target.closest('.h-conv').dataset.pok) } });
        toast('POK dijadikan jeda lead time');
      } else if (e.target.closest('.h-del') && li) {
        if (!confirm('Hapus data jeda ini? Hari jeda akan dihitung lagi sebagai lead time.')) return;
        r = await api(`/api/items/${it.id}/holds/${hid}`, { method: 'DELETE' });
      } else return;
      onChange(r);
    } catch (err) { toast(err.message); }
  };
}

// "Item-1 diterima; Item-2 ditolak; Item-3 s/d Item-8 diterima" (gaya laporan QC)
function ringkasHasil(lines, uomOf = (l) => l.uom || '') {
  const out = []; let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (l.hasil === 'Terima Sebagian') { out.push(`Item-${i + 1}: ${l.qty_terima ?? '?'} ${uomOf(l)} diterima, ${l.qty_tolak ?? '?'} ${uomOf(l)} ditolak`.replace(/\s+/g, ' ')); i++; continue; }
    let j = i; while (j + 1 < lines.length && lines[j + 1].hasil === l.hasil && l.hasil !== 'Terima Sebagian') j++;
    const lbl = l.hasil === 'Tolak' ? 'ditolak' : l.hasil === 'Terima' ? 'diterima' : 'belum diisi';
    out.push(`${j > i ? `Item-${i + 1} s/d Item-${j + 1}` : `Item-${i + 1}`} ${lbl}`);
    i = j + 1;
  }
  return out.join('; ');
}
function kesimpulanTeks(lines) {
  const tolak = lines.map((l, n) => ({ l, n: n + 1 })).filter((x) => x.l.hasil && x.l.hasil !== 'Terima');
  return tolak.map(({ l, n }) => l.hasil === 'Tolak' ? `Item-${n} ditolak` : `Item-${n}: ${l.qty_tolak} ${l.uom || ''} ditolak`.trim()).join('; ');
}
function pokList(i) {
  const manual = String(i.pok || '').split(/[,;/]+/).map((x) => x.trim()).filter(Boolean);
  const linked = (i.pok_link || []).map((p) => p.no_pok);
  return [...new Set([...manual, ...linked])];
}
// Kolom "Pihak ke-3": jeda (Lab POK/NDT, tes valve/motor, commissioning) + POK lama yang belum dijadikan jeda
function pokCell(i) {
  const hs = i.holds || [];
  const jeda = hs.map((h) => {
    const nama = `${jedaLabel(h.jenis)}${h.no_pok ? ' · POK ' + h.no_pok : ''}`;
    const tgl = `${fmtShort(h.mulai)} → ${h.selesai ? fmtShort(h.selesai) : 'berjalan'}`;
    return `<div class="p3 ${h.selesai ? 'done' : 'open'}" title="${esc([h.keterangan, h.hasil].filter(Boolean).join(' · '))}">${h.selesai ? '✓' : '⏸'} ${esc(nama)}<span>${tgl}${h.hasil ? ' · ' + esc(h.hasil) : ''}</span></div>`;
  });
  const links = (i.pok_link || []).filter((p) => !hs.some((h) => h.pok_id === p.id || (h.no_pok && h.no_pok === p.no_pok)));
  const lama = pokList({ pok: i.pok, pok_link: links }).filter((n) => !hs.some((h) => h.no_pok === n)).map((n) => {
    const l = links.find((p) => p.no_pok === n);
    return `<span class="chip" title="${l ? esc(l.status + (l.hasil ? ' – ' + l.hasil : '')) + ' (belum dijadikan jeda)' : 'diisi manual'}">POK ${esc(n)}${l && l.status === 'Hasil keluar' ? ' ✓' : ''}</span>`;
  });
  return [...jeda, ...lama].join('') || '<span class="muted">–</span>';
}
function barangCell(i) {
  const lines = i.lines || [];
  const first = lines[0] || { nama_barang: i.material, qty: i.qty, uom: i.uom, mat_code: i.mat_code };
  const more = lines.length > 1 ? `<div class="sub">+ ${lines.length - 1} item lain</div>` : '';
  return `${esc(first.nama_barang)}<div class="sub">${esc([first.mat_code, [first.qty, first.uom].filter(Boolean).join(' ')].filter(Boolean).join(' · '))}</div>${more}`;
}

// ---------- auth ----------
function showLogin() { $('#app-view').classList.add('hidden'); $('#login-view').classList.remove('hidden'); }
$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  $('#login-error').textContent = '';
  try {
    await api('/api/login', { method: 'POST', body: { username: f.get('username'), password: f.get('password') } });
    e.target.reset();
    await boot();
  } catch (err) { $('#login-error').textContent = err.message; }
});
$('#btn-logout').addEventListener('click', async () => { await api('/api/logout', { method: 'POST' }).catch(() => {}); showLogin(); });
$('#btn-password').addEventListener('click', () => { $('#pw-form').reset(); $('#pw-error').textContent = ''; $('#pw-dialog').showModal(); });
$('#pw-form').addEventListener('submit', async (e) => {
  if (e.submitter?.value !== 'save') return;
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    await api('/api/me/password', { method: 'POST', body: { old_password: f.get('old_password'), new_password: f.get('new_password') } });
    $('#pw-dialog').close(); toast('Password berhasil diganti');
  } catch (err) { $('#pw-error').textContent = err.message; }
});

async function boot() {
  let me;
  try { me = await api('/api/me'); } catch { return showLogin(); }
  state.me = me.user; state.thresholds = me.thresholds;
  $('#unit-name').textContent = me.unit || '';
  $('#user-name').textContent = `${me.user.name} · ${ROLE_LABEL[me.user.role]}${me.user.bidang ? ' ' + bidangLabel(me.user.bidang) : ''}`;
  $$('.admin-only').forEach((el) => el.classList.toggle('hidden', me.user.role !== 'admin'));
  $$('.inputter-only').forEach((el) => el.classList.toggle('hidden', !isInputter()));
  $$('.writer-only').forEach((el) => el.classList.toggle('hidden', state.me.role === 'viewer'));
  $$('.g-max').forEach((el) => (el.textContent = state.thresholds.green));
  $$('.g-min').forEach((el) => (el.textContent = state.thresholds.green + 1));
  $$('.y-max').forEach((el) => (el.textContent = state.thresholds.yellow));
  const [meta, hol] = await Promise.all([api('/api/meta'), api('/api/holidays')]);
  state.meta = meta;
  state.holidays = new Set(hol.map((h) => String(h.tanggal).slice(0, 10)));
  const opts = meta.bidang.map((b) => `<option>${esc(b)}</option>`).join('');
  $$('.bidang-select').forEach((s) => (s.innerHTML = (s.name === 'bidang' && s.closest('#qc-form') ? '<option value="">– pilih –</option>' : '') + opts));
  $('#f-bidang').innerHTML = '<option value="">Semua bidang</option>' + opts;
  $('#uf-bidang-list').innerHTML = meta.bidang.filter((b) => b !== 'Karung').map((b) => `<label class="check small"><input type="checkbox" value="${esc(b)}">${esc(b)}</label>`).join('');
  await refreshPetugas();
  if (me.user.role === 'petugas' && myBidang().length === 1) $('#f-bidang').value = myBidang()[0];
  $('#login-view').classList.add('hidden'); $('#app-view').classList.remove('hidden');
  route();
}
async function refreshPetugas() {
  state.petugas = await api('/api/petugas');
  $('#qc-petugas').innerHTML = '<option value="">Otomatis sesuai bidang (Karung: semua petugas)</option>' + state.petugas.map((p) => `<option value="${p.id}">${esc(p.name)}${p.bidang ? ' (' + esc(bidangLabel(p.bidang)) + ')' : ''}</option>`).join('');
}

// ---------- routing ----------
function route() {
  if (!state.me) return;
  const h = location.hash.slice(1) || 'dashboard';
  // keluar dari lembar laporan yang belum disimpan
  if (state.lastHash && state.lastHash !== h && state.lastHash.startsWith('laporan/') && typeof lapLeaving === 'function' && !lapLeaving()) {
    history.replaceState(null, '', '#' + state.lastHash); return;
  }
  if (state.lastHash !== h && typeof lap !== 'undefined') lap.dirty = false;
  state.lastHash = h;
  let [r, arg] = h.split('/');
  if (r === 'admin' && state.me.role !== 'admin') r = 'dashboard';
  const loaders = { dashboard: loadDashboard, qc: loadItems, report: loadReport, admin: loadAdmin, laporan: () => (arg ? openLaporan(arg) : loadLaporan()) };
  if (!loaders[r]) r = 'dashboard';
  const view = r === 'laporan' && arg ? 'lapedit' : r;
  $$('.view').forEach((v) => v.classList.toggle('hidden', v.id !== 'view-' + view));
  $$('.topbar nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === r));
  loaders[r]().catch((e) => toast(e.message));
}
window.addEventListener('hashchange', route);

// ---------- dashboard ----------
async function loadDashboard() {
  const d = await api('/api/dashboard');
  $('#dash-date').textContent = 'Per ' + fmtDate(d.hari_ini);
  $('#t-open').textContent = d.open.total;
  $('#t-hijau').textContent = d.open.hijau;
  $('#t-kuning').textContent = d.open.kuning;
  $('#t-merah').textContent = d.open.merah;
  $('#t-ontime').textContent = d.selesai_bulan_ini ? `${Math.round((100 * d.tepat_waktu_bulan_ini) / d.selesai_bulan_ini)}%` : '–';
  $('#t-ontime').title = `${d.tepat_waktu_bulan_ini} dari ${d.selesai_bulan_ini} QC selesai ≤ ${state.thresholds.yellow} hari kerja`;
  const al = $('#alert-kendala');
  al.classList.toggle('hidden', !d.perlu_kendala);
  al.innerHTML = `<strong>${d.perlu_kendala} QC outstanding berstatus merah belum update kendala.</strong> <a href="#qc" id="lnk-kosong">Lihat daftar</a>`;
  $('#lnk-kosong')?.addEventListener('click', () => { $('#f-warna').value = 'kosong'; $('#f-status').value = 'open'; });
  $('#prio-body').innerHTML = d.prioritas.length ? d.prioritas.map((i, n) => `
    <tr class="clickable" data-id="${i.id}"><td class="no">${n + 1}</td><td>${qcCell(i)}</td><td>${esc(i.material)}<div class="sub">${esc(i.vendor || '')}</div></td>
    <td>${bidangCell(i)}</td><td class="num">${ltCell(i)}</td><td>${kendalaCell(i)}</td></tr>`).join('')
    : '<tr><td colspan="6" class="empty">Tidak ada QC kuning atau merah.</td></tr>';
  $$('#prio-body tr[data-id]').forEach((tr) => tr.addEventListener('click', () => openItemById(+tr.dataset.id)));
  $('#pet-body').innerHTML = d.per_bidang.map((p) => `
    <tr><td><strong>${esc(p.bidang)}</strong><div class="sub">${esc(p.petugas || 'belum ada petugas')}</div></td>
    <td class="num">${p.open}</td><td class="num">${p.hijau}</td><td class="num">${p.kuning}</td>
    <td class="num ${p.merah ? 'warn' : ''}">${p.merah}</td><td class="num ${p.perlu_kendala ? 'warn' : ''}">${p.perlu_kendala}</td><td class="num">${p.selesai}</td>
    <td class="num">${p.avg_lt ?? '–'}</td>
    <td class="num">${p.selesai ? Math.round((100 * p.tepat_waktu) / p.selesai) + '%' : '–'}</td></tr>`).join('');
}

// ---------- daftar QC ----------
let items = [];
function filterQuery() {
  const p = new URLSearchParams();
  const q = $('#f-q').value.trim(), s = $('#f-status').value, w = $('#f-warna').value, b = $('#f-bidang').value, j = $('#f-jenis').value;
  if (q) p.set('q', q); if (s) p.set('status', s); else p.set('batal', 'include'); if (b) p.set('bidang', b); if (j) p.set('jenis', j);
  if (w === 'kosong') p.set('kendala', 'kosong'); else if (w) p.set('warna', w);
  return p.toString();
}
async function loadItems() {
  items = await api('/api/items?' + filterQuery());
  $('#qc-empty').classList.toggle('hidden', items.length > 0);
  $('#qc-body').innerHTML = items.map((i, n) => `
    <tr class="clickable" data-id="${i.id}">
      <td class="no">${n + 1}</td>
      <td style="white-space:nowrap">${qcCell(i)}</td>
      <td>${esc(i.no_gr || '–')}<div class="sub">PO ${esc(i.po_no || '–')}${i.no_pr ? ' · PR ' + esc(i.no_pr) : ''}</div></td>
      <td>${barangCell(i)}</td>
      <td>${esc(i.vendor || '')}</td>
      <td>${bidangCell(i)}</td>
      <td style="white-space:nowrap">${fmtShort(i.tgl_masuk)}</td><td style="white-space:nowrap">${fmtShort(i.tgl_m)}</td><td style="white-space:nowrap">${fmtShort(i.tgl_keluar)}</td>
      <td class="num">${ltCell(i)}</td>
      <td>${esc(i.penyerahan || '')}</td>
      <td class="hasil-${esc((i.hasil || '').replace(' ', '-'))}">${i.hasil ? esc(i.hasil) : '<span class="pill neutral">Outstanding</span>'}${i.hasil === 'Terima Sebagian' || (i.hasil === 'Tolak' && (i.lines || []).length > 1) ? `<div class="sub">${esc(kesimpulanTeks(i.lines || []))}</div>` : ''}${i.lap_status ? `<div class="sub lap-sub">Laporan: ${LAP_LABEL[i.lap_status]}${i.lap_rekomendasi ? ' · rek. ' + esc(i.lap_rekomendasi) : ''}</div>` : ''}</td>
      <td class="pok-col">${pokCell(i)}</td>
      <td>${kendalaCell(i)}${i.catatan && i.catatan !== i.kendala ? `<div class="sub">Ket: ${esc(i.catatan)}</div>` : ''}</td>
    </tr>`).join('');
  $$('#qc-body tr').forEach((tr) => tr.addEventListener('click', () => openItemById(+tr.dataset.id)));
}
let debounce;
$('#f-q').addEventListener('input', () => { clearTimeout(debounce); debounce = setTimeout(() => loadItems().catch((e) => toast(e.message)), 300); });
['#f-status', '#f-warna', '#f-bidang', '#f-jenis'].forEach((s) => $(s).addEventListener('change', () => loadItems().catch((e) => toast(e.message))));
$('#btn-export').addEventListener('click', () => { location.href = '/api/export.csv?' + filterQuery(); });

// ---------- form QC ----------
const form = $('#qc-form');
function lineRow(l = {}, disabled = false) {
  const d = disabled ? 'disabled' : '';
  const opt = (v, t) => `<option value="${v}" ${l.hasil === v ? 'selected' : ''}>${t}</option>`;
  return `<tr><td><input data-f="mat_code" value="${esc(l.mat_code || '')}" ${d}></td>
    <td><input data-f="nama_barang" value="${esc(l.nama_barang || '')}" ${d}></td>
    <td><input data-f="qty" value="${esc(l.qty || '')}" ${d}></td>
    <td><input data-f="uom" value="${esc(l.uom || '')}" ${d}></td>
    <td><select data-f="hasil" ${d}>${opt('', '–')}${opt('Terima', 'Terima')}${opt('Terima Sebagian', 'Sebagian')}${opt('Tolak', 'Tolak')}</select></td>
    <td><input data-f="qty_terima" inputmode="decimal" value="${esc(l.qty_terima ?? '')}" ${d}></td>
    <td><input data-f="qty_tolak" inputmode="decimal" value="${esc(l.qty_tolak ?? '')}" ${d}></td>
    <td>${disabled ? '' : '<button type="button" class="btn small ghost del-line" title="Hapus baris">✕</button>'}</td></tr>`;
}
const toNum = (v) => { if (v === '' || v == null) return null; const n = Number(String(v).replace(/\./g, '').replace(',', '.')); return Number.isFinite(n) ? n : null; };
// Aturan: diterima + ditolak = qty; TE/TO QC dihitung dari hasil semua item
function syncLine(tr, changed) {
  const g = (f) => $(`[data-f=${f}]`, tr);
  const q = toNum(g('qty').value), h = g('hasil').value;
  if (changed === 'hasil' && q != null) {
    if (h === 'Terima') { g('qty_terima').value = q; g('qty_tolak').value = 0; }
    else if (h === 'Tolak') { g('qty_terima').value = 0; g('qty_tolak').value = q; }
    else if (h === 'Terima Sebagian') { g('qty_terima').value = ''; g('qty_tolak').value = ''; g('qty_terima').focus(); }
    else { g('qty_terima').value = ''; g('qty_tolak').value = ''; }
  }
  if ((changed === 'qty_terima' || changed === 'qty_tolak') && q != null) {
    const v = toNum(g(changed).value), other = changed === 'qty_terima' ? 'qty_tolak' : 'qty_terima';
    if (v != null && v <= q) g(other).value = q - v;
    const t = toNum(g('qty_terima').value), r = toNum(g('qty_tolak').value);
    if (t != null && r != null) g('hasil').value = t > 0 && r > 0 ? 'Terima Sebagian' : r > 0 ? 'Tolak' : 'Terima';
  }
  updateKesimpulan();
}
function updateKesimpulan() {
  const lines = readLines();
  const hs = lines.map((l) => l.hasil).filter(Boolean);
  const el = $('#lines-kesimpulan');
  if (!hs.length) { el.textContent = 'Hasil item diisi saat QC selesai bila ada item yang ditolak (seluruh atau sebagian). Bila semua diterima, cukup pilih TE/TO.'; return; }
  const parts = [ringkasHasil(lines)];
  let auto = '';
  if (hs.length === lines.length) {
    auto = hs.every((h) => h === 'Terima') ? 'Terima' : hs.every((h) => h === 'Tolak') ? 'Tolak' : 'Terima Sebagian';
    if (!['Dikembalikan', 'Batal'].includes(form.elements.hasil.value)) form.elements.hasil.value = auto;
  }
  el.innerHTML = `<strong>Kesimpulan QC:</strong> ${esc(parts.join('; '))}${auto ? ` → TE/TO otomatis <strong>${esc(auto)}</strong>` : ' → lengkapi hasil semua item'}`;
}
$('#lines-body').addEventListener('change', (e) => { const f = e.target.dataset.f; if (['hasil', 'qty_terima', 'qty_tolak', 'qty'].includes(f)) syncLine(e.target.closest('tr'), f === 'qty' ? 'hasil' : f); });
$('#lines-body').addEventListener('input', (e) => { const f = e.target.dataset.f; if (f === 'qty_terima' || f === 'qty_tolak') syncLine(e.target.closest('tr'), f); });
function readLines() {
  return $$('#lines-body tr').map((tr) => Object.fromEntries($$('input, select', tr).map((i) => [i.dataset.f, i.value.trim()]))).filter((l) => l.nama_barang);
}
$('#lines-body').addEventListener('click', (e) => {
  if (!e.target.classList.contains('del-line')) return;
  e.target.closest('tr').remove();
  if (!$('#lines-body tr')) $('#lines-body').insertAdjacentHTML('beforeend', lineRow());
});
$('#btn-add-line').addEventListener('click', () => { $('#lines-body').insertAdjacentHTML('beforeend', lineRow()); $('#lines-body tr:last-child input[data-f=mat_code]').focus(); });

async function openItemById(id) {
  try { openForm(await api('/api/items/' + id)); } catch (e) { toast(e.message); }
}
function openForm(it) {
  state.editing = it || null;
  form.reset();
  $('#qc-error').textContent = '';
  const inputter = isInputter();
  const progress = it ? canProgress(it) : false;
  $('#qc-dialog-title').textContent = it ? (inputter ? `Ubah QC ${it.jenis} ${it.no_qc || ''}` : progress ? `Update progres QC ${it.jenis} ${it.no_qc || ''}` : 'Detail QC') : 'QC masuk';
  const v = it || { tgl_masuk: todayJakarta(), jenis: 'WH' };
  for (const el of form.elements) {
    if (!el.name) continue;
    el.value = v[el.name] == null ? '' : String(v[el.name]).slice(0, el.type === 'date' ? 10 : undefined);
    el.disabled = !inputter;
  }
  const lines = it ? (it.lines && it.lines.length ? it.lines : [{ nama_barang: it.material, mat_code: it.mat_code, qty: it.qty, uom: it.uom }]) : [{}];
  $('#lines-body').innerHTML = lines.map((l) => lineRow(l, !inputter)).join('');
  $('#btn-add-line').classList.toggle('hidden', !inputter);
  updateKesimpulan();
  $('#qc-kendala-wrap').classList.toggle('hidden', !inputter || !!it);
  $('#qc-save').classList.toggle('hidden', !inputter);
  $('#btn-delete').classList.toggle('hidden', !it || !inputter);
  ['tgl_masuk', 'tgl_m', 'tgl_keluar'].forEach((n) => (form.elements[n].max = todayJakarta()));
  const pl = $('#qc-pok-linked');
  const links = it && it.pok_link ? it.pok_link : [];
  const isCK = it && ['Chemical', 'Karung'].includes(it.bidang);
  pl.classList.add('hidden'); // POK kini dicatat lewat jeda lead time
  pl.innerHTML = isCK ? `<strong>POK terhubung${it.po_no ? ` (No. PO ${esc(it.po_no)})` : ''}:</strong> ` +
    (links.length ? links.map((p) => `<span class="chip">${esc(p.no_pok)} · ${fmtShort(p.tanggal)} · ${esc(p.status)}${p.hasil ? ' · ' + esc(p.hasil) : ''}</span>`).join('') : '<span class="muted">belum ada</span>') +
    '' : '';
  $('#btn-qc-pok')?.addEventListener('click', () => {
    const lines = it.lines || [];
    $('#qc-dialog').close();
    openPok(null, { po_no: it.po_no, no_qc: it.no_qc || '', sampel: lines.map((l) => l.nama_barang).join('; ').slice(0, 255) || it.material });
  });
  const ll = $('#qc-lap-link');
  ll.classList.toggle('hidden', !it || it.hasil === 'Batal');
  if (it) ll.innerHTML = `<strong>Laporan QC:</strong> ${LAP_LABEL[it.lap_status || 'belum']}${it.lap_rekomendasi ? ` · rekomendasi TE/TO <b>${esc(it.lap_rekomendasi)}</b>` : ''} · <a href="#laporan/${it.id}" id="qc-lap-open">Buka laporan</a>`;
  $('#qc-lap-open')?.addEventListener('click', () => $('#qc-dialog').close());
  const hb = $('#qc-holds');
  hb.classList.toggle('hidden', !it || it.hasil === 'Batal' || it.hari_kerja == null);
  if (it && it.hasil !== 'Batal' && it.hari_kerja != null) {
    const redraw = (r) => { state.editing = r; renderHolds(hb, r, progress, redraw); loadProgress(r.id); updateLive(); state.listDirty = true; };
    renderHolds(hb, it, progress, redraw);
  }
  $('#qc-progress').classList.toggle('hidden', !it);
  $('#qc-progress-add').classList.toggle('hidden', !progress);
  $('#qc-progress-text').value = '';
  $('#qc-progress-list').innerHTML = '';
  if (it) loadProgress(it.id);
  noQcManual = false; $('#qc-no-hint').textContent = it ? '' : 'otomatis';
  form.elements.no_qc.placeholder = it ? '' : 'otomatis';
  updateLive();
  $('#qc-dialog').showModal();
}
async function loadProgress(id) {
  const rows = await api(`/api/items/${id}/progress`).catch(() => []);
  $('#qc-progress-list').innerHTML = rows.length
    ? rows.map((r) => `<li><div>${esc(r.isi)}</div><div class="meta">${fmtDateTime(r.created_at)} · ${esc(r.oleh || '–')}</div></li>`).join('')
    : '<li class="muted">Belum ada update progres.</li>';
}
// No. QC otomatis per bidang + jenis + tahun P (QC baru saja; bisa ditimpa manual)
let noQcManual = false;
async function refreshNoQc() {
  if (state.editing || noQcManual) return;
  const b = form.elements.bidang.value, j = form.elements.jenis.value, p = form.elements.tgl_masuk.value;
  if (!b) { form.elements.no_qc.value = ''; form.elements.no_qc.placeholder = 'pilih bidang dulu'; return; }
  try {
    const r = await api('/api/next-no-qc?' + new URLSearchParams({ bidang: b, jenis: j, tahun: (p || todayJakarta()).slice(0, 4) }));
    if (!noQcManual && !state.editing) { form.elements.no_qc.value = r.no_qc; $('#qc-no-hint').textContent = `otomatis (${b} ${j} ${r.tahun})`; }
  } catch (e) { /* biarkan kosong, server mengisi saat simpan */ }
}
form.elements.no_qc.addEventListener('input', () => { noQcManual = form.elements.no_qc.value.trim() !== ''; $('#qc-no-hint').textContent = noQcManual ? 'diisi manual' : ''; if (!noQcManual) refreshNoQc(); });
['bidang', 'jenis', 'tgl_masuk'].forEach((n) => form.elements[n].addEventListener('change', refreshNoQc));
function updateLive() {
  const masuk = form.elements.tgl_masuk.value, keluar = form.elements.tgl_keluar.value;
  if (!masuk) { $('#qc-live').innerHTML = ''; return; }
  if (form.elements.hasil.value === 'Batal') { $('#qc-live').innerHTML = '<span class="muted">Batal – nomor tetap terpakai, tidak dihitung di dashboard &amp; report. Tulis alasannya di Keterangan.</span>'; return; }
  if (form.elements.hasil.value === 'Dikembalikan' && !keluar) { $('#qc-live').innerHTML = '<span class="muted">Dikembalikan – tidak dihitung lead time</span>'; return; }
  const akt = countWorkdays(masuk, keluar || null), jeda = countPaused(masuk, keluar || null, state.editing?.holds), n = Math.max(0, akt - jeda), w = statusFor(n);
  $('#qc-live').innerHTML = `${pill(w)} <span>Lead time ${n} hari kerja${keluar ? '' : ' (outstanding)'}${jeda ? ` · aktual ${akt} hk, jeda pihak ketiga ${jeda} hk` : ''}</span>`;
  form.elements.hasil.required = !!keluar;
  form.elements.catatan.required = form.elements.hasil.value === 'Batal';
}
form.elements.hasil.addEventListener('change', updateLive);
['tgl_masuk', 'tgl_keluar'].forEach((n) => form.elements[n].addEventListener('change', updateLive));
$('#btn-add').addEventListener('click', () => openForm(null));
// jeda diubah dari form: segarkan daftar saat form ditutup
$('#qc-dialog').addEventListener('close', () => { if (state.listDirty) { state.listDirty = false; route(); } });
form.addEventListener('submit', async (e) => {
  if (e.submitter?.value !== 'save') return;
  e.preventDefault();
  const body = Object.fromEntries(new FormData(form));
  body.lines = readLines();
  if (state.editing) delete body.kendala; // kendala diupdate lewat riwayat progres
  try {
    // teks di kotak "Progres & kendala" yang belum dikirim ikut disimpan lebih dulu
    const pending = $('#qc-progress-text').value.trim();
    if (state.editing && pending) {
      await api(`/api/items/${state.editing.id}/progress`, { method: 'POST', body: { isi: pending } });
      $('#qc-progress-text').value = '';
    }
    const saved = state.editing ? await api('/api/items/' + state.editing.id, { method: 'PUT', body }) : await api('/api/items', { method: 'POST', body });
    $('#qc-dialog').close();
    const pk = (saved.pok_link || []).map((p) => p.no_pok);
    toast(pk.length && !state.editing ? `Data QC tersimpan dan tersambung ke POK ${pk.join(', ')}` : 'Data QC tersimpan');
    route();
  } catch (err) {
    $('#qc-error').textContent = err.message + (/kendala/i.test(err.message) && state.editing ? ' → Tulis kendalanya di kotak "Progres & kendala" di bawah, lalu klik Simpan lagi.' : '');
    if (/kendala/i.test(err.message)) $('#qc-progress-text').focus();
  }
});
$('#btn-progress').addEventListener('click', async () => {
  const isi = $('#qc-progress-text').value.trim();
  if (!isi) { $('#qc-error').textContent = 'Tulis update progres terlebih dahulu'; return; }
  try {
    await api(`/api/items/${state.editing.id}/progress`, { method: 'POST', body: { isi } });
    state.editing.kendala = isi;
    $('#qc-progress-text').value = ''; $('#qc-error').textContent = '';
    loadProgress(state.editing.id);
    toast('Update progres tersimpan');
    route();
  } catch (err) { $('#qc-error').textContent = err.message; }
});
$('#btn-delete').addEventListener('click', async () => {
  if (!state.editing) return;
  const btn = $('#btn-delete');
  if (btn.dataset.confirm !== '1') { btn.dataset.confirm = '1'; btn.textContent = 'Klik lagi untuk hapus'; setTimeout(() => { btn.dataset.confirm = ''; btn.textContent = 'Hapus'; }, 3000); return; }
  try { await api('/api/items/' + state.editing.id, { method: 'DELETE' }); $('#qc-dialog').close(); toast('Data QC dihapus'); route(); }
  catch (err) { $('#qc-error').textContent = err.message; }
  btn.dataset.confirm = ''; btn.textContent = 'Hapus';
});

// ---------- Document Transmittal (A4) ----------
// Kode bidang pada nomor QC, mis. QC / 522 / R / WH / 2026
const KODE_BIDANG = { 'Non Rotating': 'NR', 'Rotating': 'R', 'Listrik': 'L', 'Instrumen': 'I', 'Chemical': 'C', 'Karung': 'K' };
function nomorQcLengkap(v) {
  const no = String(v.no_qc || '').trim();
  if (!no) return '';
  if (no.includes('/')) return no; // sudah format lengkap
  const tahun = (v.tgl_masuk || todayJakarta()).slice(0, 4);
  return ['QC', no, KODE_BIDANG[v.bidang] || '', v.jenis || 'WH', tahun].filter(Boolean).join(' / ');
}
function transmittalHTML(v) {
  const dm = (iso) => (iso ? `${+iso.slice(8, 10)}/${+iso.slice(5, 7)}` : '');
  const kosong = Array.from({ length: 20 }, () => '<tr><td colspan="13" class="line"></td></tr>').join('');
  const stage = (n) => n === 1
    ? `<td class="chk">✓</td><td class="io"><span class="tgl">${esc(dm(v.tgl_masuk))}</span></td><td class="io"><span class="tgl">${esc(dm(v.tgl_keluar))}</span></td>`
    : '<td class="chk"></td><td class="io"></td><td class="io"></td>';
  return `<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><title>Transmittal ${esc(nomorQcLengkap(v))}</title>
<style>
  @page { size: A4 portrait; margin: 14mm 14mm 12mm; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: Arial, Helvetica, sans-serif; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .sheet { border: 1.6px solid #000; width: 100%; }
  .head { display: grid; grid-template-columns: 26mm 1fr 68mm; border-bottom: 1.2px solid #000; height: 33mm; }
  .head > div { display: flex; align-items: center; justify-content: center; text-align: center; }
  .head .logo { border-right: 1.2px solid #000; padding: 1.5mm; }
  .head .logo img { height: 27mm; max-width: 22mm; object-fit: contain; }
  .head .title { border-right: 1.2px solid #000; flex-direction: column; gap: 5mm; }
  .head .t1 { font-weight: 700; font-size: 12.5pt; }
  .head .t2 { font-weight: 700; font-size: 21pt; }
  .head .dept { font-weight: 700; font-size: 14pt; line-height: 1.25; }
  .info { padding: 3mm 2mm 8mm; font-size: 11pt; }
  .info table { border-collapse: collapse; }
  .info td { padding: 1.6mm 0; vertical-align: top; }
  .info td.k { width: 31mm; white-space: nowrap; }
  .info td.c { width: 4mm; }
  .info .bidang td { font-size: 12.5pt; padding-bottom: 4mm; }
  .info b { font-weight: 700; }
  table.dist { width: 100%; border-collapse: collapse; font-size: 11pt; }
  table.dist th, table.dist td { border: 1px solid #000; }
  table.dist th { font-weight: 700; height: 7mm; }
  table.dist .no { width: 8mm; text-align: center; font-size: 9pt; }
  table.dist .nama { font-weight: 700; padding-left: 1mm; }
  table.dist .chk { width: 9mm; text-align: center; font-size: 16pt; }
  table.dist .io { width: 9.5mm; height: 7mm; vertical-align: top; text-align: center; }
  table.dist .tgl { font-size: 8pt; }
  table.dist tr.row td { height: 14mm; }
  table.dist td.line { height: 6.75mm; border-left: none; border-right: none; }
  table.dist tr:last-child td.line { border-bottom: none; }
  .komentar { font-size: 8pt; font-weight: 700; font-style: italic; text-decoration: underline; height: 6.75mm; vertical-align: top; padding: 1mm; border-left: none !important; border-right: none !important; }
</style></head><body>
<div class="sheet">
  <div class="head">
    <div class="logo"><img src="${location.origin}/img/logo-pusri.png" onerror="this.onerror=null;this.src='${location.origin}/logo-pusri.png'" alt="PUSRI"></div>
    <div class="title"><div class="t1">DOCUMENT TRANSMITTAL</div><div class="t2">QUALITY CONTROL</div></div>
    <div class="dept">DEPARTEMEN<br>INSPEKSI TEKNIK II</div>
  </div>
  <div class="info"><table>
    <tr class="bidang"><td class="k">BIDANG</td><td class="c">:</td><td><b>${esc(String(v.bidang || '').toUpperCase())}</b></td></tr>
    <tr><td class="k">PO. NO.</td><td class="c">:</td><td>${esc(v.po_no || '')}</td></tr>
    <tr><td class="k">PR. NO.</td><td class="c">:</td><td>${esc(v.no_pr || '')}</td></tr>
    <tr><td class="k">DOC.NO GR</td><td class="c">:</td><td>${esc(v.no_gr || '')}</td></tr>
    <tr><td class="k">NOMOR QC</td><td class="c">:</td><td><b>${esc(nomorQcLengkap(v))}</b></td></tr>
  </table></div>
  <table class="dist">
    <thead>
      <tr><th rowspan="2" class="no">NO</th><th rowspan="2">DISTRIBUSI</th><th colspan="3">I</th><th colspan="3">II</th><th colspan="3">III</th><th colspan="3">IV</th></tr>
      <tr><th class="chk"></th><th class="io">In</th><th class="io">Out</th><th class="chk"></th><th class="io">In</th><th class="io">Out</th><th class="chk"></th><th class="io">In</th><th class="io">Out</th><th class="chk"></th><th class="io">In</th><th class="io">Out</th></tr>
    </thead>
    <tbody>
      <tr class="row"><td class="no">1</td><td class="nama">QC Bid. ${esc(v.bidang || '')}</td>${stage(1)}${stage(2)}${stage(3)}${stage(4)}</tr>
      <tr><td colspan="14" class="komentar">Komentar &nbsp;:</td></tr>
      ${kosong.replace(/colspan="13"/g, 'colspan="14"')}
    </tbody>
  </table>
</div>
</body></html>`;
}
function printTransmittal(v) {
  const miss = [];
  if (!v.bidang) miss.push('Bidang'); if (!v.no_qc) miss.push('No. QC'); if (!v.po_no) miss.push('No. PO');
  if (miss.length && !confirm(`${miss.join(', ')} belum diisi. Tetap cetak transmittal?`)) return;
  let f = document.getElementById('print-frame');
  if (f) f.remove();
  f = document.createElement('iframe');
  f.id = 'print-frame';
  f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  document.body.appendChild(f);
  const doc = f.contentDocument;
  doc.open(); doc.write(transmittalHTML(v)); doc.close();
  let printed = false;
  const go = () => { if (printed) return; printed = true; f.contentWindow.focus(); f.contentWindow.print(); };
  const img = doc.querySelector('img');
  if (img && !img.complete) { img.addEventListener('load', go, { once: true }); setTimeout(go, 1500); } else setTimeout(go, 50);
}
$('#btn-transmittal').addEventListener('click', () => {
  const v = Object.fromEntries(new FormData(form));
  // field yang disabled (mis. login petugas/viewer) tidak ikut FormData
  for (const el of form.elements) if (el.name && !(el.name in v)) v[el.name] = el.value;
  printTransmittal(v);
});

// ---------- impor Excel TU ----------
const COLS = {
  no_qc: ['no qc', 'nomor qc', 'no qc pok'],
  no_gr: ['no gr', 'nomor gr', 'gr'],
  po_no: ['no po', 'nomor po', 'po'],
  no_pr: ['no pr', 'nomor pr', 'pr'],
  mat_code: ['mat code', 'material code', 'matcode', 'kode material'],
  nama_barang: ['nama barang', 'nama item', 'material', 'uraian', 'deskripsi', 'description'],
  qty: ['qty', 'jumlah', 'quantity'],
  uom: ['uom', 'satuan'],
  vendor: ['vendor', 'supplier', 'rekanan'],
  tgl_masuk: ['p', 'tgl masuk', 'tanggal masuk'],
  tgl_m: ['m'],
  tgl_keluar: ['g', 'tgl keluar', 'tanggal keluar'],
  penyerahan: ['penyerahan'],
  hasil: ['te to', 'teto', 'hasil', 'hasil qc'],
  pok: ['pok', 'no pok'],
  catatan: ['keterangan', 'ket', 'catatan'],
  bidang: ['bidang'],
};
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const BLN = { jan: 1, feb: 2, mar: 3, apr: 4, mei: 5, may: 5, jun: 6, jul: 7, agu: 8, agt: 8, aug: 8, sep: 9, okt: 10, oct: 10, nov: 11, des: 12, dec: 12 };
const pad = (n) => String(n).padStart(2, '0');
function toISO(v, tahun) {
  if (v == null || v === '') return null;
  if (v instanceof Date && !isNaN(v)) { const t = new Date(v.getTime() + 12 * 3600e3); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`; }
  if (typeof v === 'number') { const d = XLSX.SSF.parse_date_code(v); return d ? `${d.y}-${pad(d.m)}-${pad(d.d)}` : null; }
  const s = String(v).trim();
  if (!s || s === '-') return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/); if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})$/); if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${pad(m[2])}-${pad(m[1])}`;
  m = s.match(/^(\d{1,2})[\s\-]+([A-Za-z]{3})[A-Za-z]*(?:[\s\-]+(\d{2,4}))?$/);
  if (m && BLN[m[2].toLowerCase()]) { const y = m[3] ? (m[3].length === 2 ? '20' + m[3] : m[3]) : tahun; return `${y}-${pad(BLN[m[2].toLowerCase()])}-${pad(m[1])}`; }
  return s;
}
const cellStr = (v) => (v instanceof Date ? '' : String(v ?? '').trim());
function bidangFromText(s) {
  const t = String(s || '').toLowerCase();
  if (/listrik|elect/.test(t) && !/instr/.test(t)) return 'Listrik';
  if (/instr/.test(t)) return 'Instrumen';
  if (/static|statik|non[\s\-_]*r(ot|\b|$)|^nr\b/.test(t)) return 'Non Rotating';
  if (/rotat/.test(t)) return 'Rotating';
  if (/karung/.test(t) && !/chem/.test(t)) return 'Karung';
  if (/chem|kimia/.test(t)) return 'Chemical';
  return null;
}

function parseWorkbook(wb, fallbackBidang, tahun) {
  const out = [];
  const info = [];
  for (const name of wb.SheetNames) {
    const aoa = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '', raw: true });
    let bidang = null, petugasNama = '', petugasId = null;
    for (const r of aoa.slice(0, 6)) for (const c of r) {
      const m = String(c).match(/petugas\s*qc\s*:?\s*(.+)/i);
      if (m) {
        petugasNama = m[1].trim();
        const p = state.petugas.find((x) => norm(x.name) === norm(petugasNama) || norm(petugasNama).includes(norm(x.name)) || norm(x.name).includes(norm(petugasNama)));
        if (p) { petugasId = p.id; const pb = String(p.bidang || '').split(',').filter(Boolean); if (pb.length === 1) bidang = pb[0]; }
      }
    }
    bidang = bidang || bidangFromText(name) || fallbackBidang;
    let jenis = 'WH', map = null, cur = null, count = 0;
    for (let r = 0; r < aoa.length; r++) {
      const row = aoa[r];
      const joined = row.map((c) => String(c)).join(' ');
      if (/direct\s*charge/i.test(joined) && !row.some((c) => norm(c) === 'nama barang')) { jenis = 'DC'; map = null; cur = null; continue; }
      if (/warehouse/i.test(joined) && !row.some((c) => norm(c) === 'nama barang')) { jenis = 'WH'; map = null; cur = null; continue; }
      if (row.some((c) => COLS.nama_barang.includes(norm(c)))) {
        map = {};
        row.forEach((c, idx) => { const n = norm(c); for (const [k, names] of Object.entries(COLS)) if (!(k in map) && names.includes(n)) map[k] = idx; });
        cur = null; continue;
      }
      if (!map) continue;
      const get = (k) => (k in map ? row[map[k]] : '');
      const nama = cellStr(get('nama_barang'));
      const head = cellStr(get('no_qc')) || cellStr(get('no_gr')) || cellStr(get('po_no'));
      if (head && nama) {
        const ket = cellStr(get('catatan'));
        cur = {
          __baris: `${name}!${r + 1}`, __sheet: name, __petugasSheet: petugasId, jenis, bidang: cellStr(get('bidang')) || bidang, petugas_id: petugasId,
          no_qc: cellStr(get('no_qc')), no_gr: cellStr(get('no_gr')), po_no: cellStr(get('po_no')), no_pr: cellStr(get('no_pr')),
          vendor: cellStr(get('vendor')), tgl_masuk: toISO(get('tgl_masuk'), tahun), tgl_m: toISO(get('tgl_m'), tahun), tgl_keluar: toISO(get('tgl_keluar'), tahun),
          penyerahan: cellStr(get('penyerahan')), hasil: cellStr(get('hasil')), pok: cellStr(get('pok')), catatan: ket,
          kendala: '', lines: [],
        };
        if (cur.no_pr === '-') cur.no_pr = '';
        out.push(cur); count++;
      }
      if (nama && cur) {
        cur.lines.push({ mat_code: cellStr(get('mat_code')), nama_barang: nama, qty: cellStr(get('qty')) || (typeof get('qty') === 'number' ? String(get('qty')) : ''), uom: cellStr(get('uom')) });
        if (!head) { const ket = cellStr(get('catatan')); if (ket && !cur.catatan.includes(ket)) cur.catatan = (cur.catatan + ' ' + ket).trim(); }
      }
    }
    if (count) info.push({ sheet: name, bidang, text: `${count} QC${petugasNama ? ` (petugas ${petugasNama})` : ''}`, rekap: /year\s*to\s*date|ytd|rekap|summary|resume|total/i.test(name) });
  }
  for (const it of out) {
    if (['Chemical', 'Karung'].includes(it.bidang) && it.lines.some((l) => /karung|sack|kantong/i.test(l.nama_barang))) { it.bidang = 'Karung'; it.petugas_id = null; }
    if (!it.tgl_keluar && !it.hasil && /pindah\s*ke|salah\s*(penomoran|nomor|register|input)|\bbatal\b/i.test(it.catatan)) it.hasil = 'Batal';
    else if (!it.tgl_keluar && !it.hasil && /dikembalikan|kembali\s*ke\s*gudang/i.test(it.catatan)) it.hasil = 'Dikembalikan';
    else if (!it.tgl_keluar && !it.hasil && it.catatan) it.kendala = it.catatan; // keterangan TU pada QC berjalan = kendala awal
  }
  return { rows: out, info };
}

let importRows = [];
let allImportRows = [];
$('#btn-import').addEventListener('click', () => {
  $('#imp-form').reset(); $('#imp-preview').innerHTML = ''; $('#imp-error').textContent = ''; $('#imp-go').disabled = true; importRows = [];
  $('#imp-tahun').value = todayJakarta().slice(0, 4);
  if (myBidang().length) $('#imp-bidang').value = myBidang()[0];
  $('#imp-dialog').showModal();
});
async function readImport() {
  const file = $('#imp-file').files[0];
  $('#imp-error').textContent = ''; $('#imp-preview').innerHTML = ''; $('#imp-go').disabled = true; importRows = [];
  if (!file) return;
  if (!window.XLSX) { $('#imp-error').textContent = 'Pustaka Excel belum termuat, muat ulang halaman lalu coba lagi.'; return; }
  try {
    const wb = XLSX.read(await file.arrayBuffer(), { cellDates: true });
    const { rows, info } = parseWorkbook(wb, $('#imp-bidang').value, $('#imp-tahun').value || todayJakarta().slice(0, 4));
    if (!rows.length) throw new Error('Tidak ditemukan data QC. Pastikan ada baris judul kolom "Nama Barang" dan kolom No. QC / No. GR / No. PO.');
    allImportRows = rows;
    $('#imp-preview').innerHTML = `<p class="small-text">Pilih sheet yang diimpor. Sheet rekap (mis. "Year to Date") yang isinya salinan sheet lain sebaiknya tidak dicentang.</p>
      <ul class="sheet-list">${info.map((t) => `<li><label class="check"><input type="checkbox" class="imp-sheet" value="${esc(t.sheet)}" ${t.rekap ? '' : 'checked'}> <strong>${esc(t.sheet)}</strong>: ${esc(t.text)}${t.rekap ? ' <span class="muted">(nama sheet mirip rekap – centang bila isinya data QC sendiri)</span>' : ''}</label>
        <span class="sheet-bidang">bidang: <select class="imp-sheet-bidang" data-sheet="${esc(t.sheet)}">${state.meta.bidang.map((b) => `<option ${b === t.bidang ? 'selected' : ''}>${esc(b)}</option>`).join('')}</select></span></li>`).join('')}</ul>
      <div id="imp-summary"></div>`;
    $$('.imp-sheet').forEach((c) => c.addEventListener('change', renderImportSummary));
    $$('.imp-sheet-bidang').forEach((sel) => sel.addEventListener('change', () => {
      for (const r of allImportRows) if (r.__sheet === sel.dataset.sheet) {
        r.bidang = sel.value;
        // barang karung di sheet Chemical tetap ke Karung
        if (sel.value === 'Chemical' && r.lines.some((l) => /karung|sack|kantong/i.test(l.nama_barang))) r.bidang = 'Karung';
        const p = state.petugas.find((x) => x.id === r.__petugasSheet);
        r.petugas_id = r.bidang !== 'Karung' && p && String(p.bidang || '').split(',').includes(r.bidang) ? p.id : null;
      }
      renderImportSummary();
    }));
    renderImportSummary();
  } catch (err) { $('#imp-error').textContent = err.message; }
}
function renderImportSummary() {
  const pick = new Set($$('.imp-sheet:checked').map((c) => c.value));
  importRows = allImportRows.filter((r) => pick.has(r.__sheet));
  const rows = importRows;
  const nLines = rows.reduce((a, r) => a + r.lines.length, 0);
  const open = rows.filter((r) => !r.tgl_keluar).length;
  $('#imp-summary').innerHTML = `<p><strong>${rows.length} QC</strong> (${nLines} baris barang) dari sheet terpilih, ${open} di antaranya masih outstanding (G kosong).</p>
    <div class="table-wrap"><table class="table"><thead><tr><th>Sheet</th><th>Jenis</th><th>No. QC</th><th>No. PO</th><th>Nama barang</th><th>Bidang</th><th>P</th><th>G</th><th>TE/TO</th></tr></thead><tbody>
    ${rows.slice(0, 10).map((r) => `<tr><td>${esc(r.__sheet)}</td><td>${r.jenis}</td><td>${esc(r.no_qc)}</td><td>${esc(r.po_no)}</td><td>${esc(r.lines[0]?.nama_barang)}${r.lines.length > 1 ? ` <span class="muted">(+${r.lines.length - 1})</span>` : ''}</td><td>${esc(r.bidang || '–')}</td><td>${esc(r.tgl_masuk || '?')}</td><td>${esc(r.tgl_keluar || '')}</td><td>${esc(r.hasil)}</td></tr>`).join('')}
    </tbody></table></div>${rows.length > 10 ? `<p class="muted">… dan ${rows.length - 10} QC lainnya</p>` : ''}`;
  $('#imp-go').disabled = !rows.length;
}
$('#imp-file').addEventListener('change', readImport);
$('#imp-bidang').addEventListener('change', readImport);
$('#imp-tahun').addEventListener('change', readImport);
$('#imp-go').addEventListener('click', async () => {
  $('#imp-go').disabled = true;
  try {
    const r = await api('/api/items/import', { method: 'POST', body: { rows: importRows } });
    $('#imp-preview').innerHTML = `<p><strong>${r.ok} QC berhasil diimpor</strong>${r.skipped ? `, ${r.skipped} dilewati karena QC tersebut sudah ada di aplikasi (tidak dimasukkan dobel)` : ''}.</p>` +
      (r.errors.length ? `<p class="warn">${r.errors.length} QC tidak diimpor (belum masuk aplikasi). Perbaiki barisnya di file TU, lalu impor ulang file yang sama:</p><ul>${r.errors.map((e) => `<li>${esc(e.baris)}${e.qc ? ' (QC ' + esc(e.qc) + ')' : ''}: ${esc(e.pesan)}</li>`).join('')}</ul>` : '') +
      (r.warnings && r.warnings.length ? `<p><strong>${r.warnings.length} QC masuk dengan catatan</strong> (data TU perlu dicek):</p><ul>${r.warnings.map((e) => `<li>${esc(e.baris)}${e.qc ? ' (QC ' + esc(e.qc) + ')' : ''}: ${esc(e.pesan)}</li>`).join('')}</ul>` : '');
    route();
  } catch (err) { $('#imp-error').textContent = err.message; $('#imp-go').disabled = false; }
});

// ---------- admin ----------
async function loadAdmin() {
  const [users, hol] = await Promise.all([api('/api/users'), api('/api/holidays')]);
  state.holidays = new Set(hol.map((h) => String(h.tanggal).slice(0, 10)));
  $('#user-body').innerHTML = users.map((u) => `
    <tr data-id="${u.id}"><td>${esc(u.name)}<div class="sub">${esc(u.badge || '')}</div></td><td>${esc(u.username)}</td>
    <td><select class="u-role" ${u.id === state.me.id ? 'disabled' : ''}>${Object.entries(ROLE_LABEL).map(([k, l]) => `<option value="${k}" ${k === u.role ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
    <td>${['petugas', 'admin'].includes(u.role) ? `<div class="u-bidang">${state.meta.bidang.filter((b) => b !== 'Karung').map((b) => `<label class="check small"><input type="checkbox" value="${esc(b)}" ${String(u.bidang || '').split(',').includes(b) ? 'checked' : ''}>${esc(b)}</label>`).join('')}</div>` : '<span class="muted">–</span>'}</td>
    <td>${u.active ? '<span class="pill hijau">Aktif</span>' : '<span class="pill neutral">Nonaktif</span>'}</td>
    <td style="white-space:nowrap"><button class="btn small u-reset">Reset password</button>${u.id === state.me.id ? '' : `<button class="btn small u-toggle">${u.active ? 'Nonaktifkan' : 'Aktifkan'}</button>`}</td></tr>`).join('');
  $$('#user-body tr').forEach((tr) => {
    const id = +tr.dataset.id, u = users.find((x) => x.id === id);
    $('.u-role', tr).addEventListener('change', (e) => updateUser(id, { role: e.target.value }));
    $('.u-bidang', tr)?.addEventListener('change', () => updateUser(id, { bidang: $$('.u-bidang input:checked', tr).map((c) => c.value).join(',') }));
    $('.u-toggle', tr)?.addEventListener('click', () => updateUser(id, { active: !u.active }));
    $('.u-reset', tr).addEventListener('click', () => {
      const pw = prompt(`Password baru untuk ${u.name} (min. 8 karakter):`);
      if (pw) updateUser(id, { password: pw });
    });
  });
  loadBidangCount().catch(() => {});
  loadAdminLaporan().catch((e) => toast(e.message));
  $('#hol-body').innerHTML = hol.length ? hol.map((h) => `<tr><td>${fmtDate(h.tanggal)}</td><td>${esc(h.keterangan)}</td><td><button class="btn small danger" data-t="${String(h.tanggal).slice(0, 10)}">Hapus</button></td></tr>`).join('')
    : '<tr><td colspan="3" class="empty">Belum ada hari libur.</td></tr>';
  $$('#hol-body button').forEach((b) => b.addEventListener('click', async () => {
    try { await api('/api/holidays/' + b.dataset.t, { method: 'DELETE' }); loadAdmin(); } catch (e) { toast(e.message); }
  }));
}
async function loadBidangCount() {
  const rows = await api('/api/admin/bidang-count');
  const opts = rows.map((r) => `<option value="${esc(r.bidang)}">${esc(r.bidang)} (${r.n} QC)</option>`).join('');
  $('#hb-bidang').innerHTML = opts; $('#pb-dari').innerHTML = opts;
}
$('#hb-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const b = $('#hb-bidang').value, k = $('#hb-konfirmasi').value.trim();
  try {
    const r = await api('/api/admin/hapus-bidang', { method: 'POST', body: { bidang: b, konfirmasi: k } });
    toast(`${r.deleted} QC bidang ${b} dihapus`); e.target.reset(); loadBidangCount();
  } catch (err) { toast(err.message); }
});
$('#pb-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const dari = $('#pb-dari').value, ke = $('#pb-ke').value;
  const btn = e.submitter || $('#pb-form button');
  if (btn.dataset.confirm !== '1') { btn.dataset.confirm = '1'; btn.textContent = `Klik lagi: pindahkan semua ${dari} → ${ke}`; setTimeout(() => { btn.dataset.confirm = ''; btn.textContent = 'Pindahkan semua QC'; }, 4000); return; }
  btn.dataset.confirm = ''; btn.textContent = 'Pindahkan semua QC';
  try { const r = await api('/api/admin/pindah-bidang', { method: 'POST', body: { dari, ke } }); toast(`${r.moved} QC dipindah dari ${dari} ke ${ke}`); loadBidangCount(); }
  catch (err) { toast(err.message); }
});
async function updateUser(id, body) {
  try { await api('/api/users/' + id, { method: 'PUT', body }); toast('Pengguna diperbarui'); } catch (e) { toast(e.message); }
  loadAdmin(); refreshPetugas();
}
$('#uf-role').addEventListener('change', (e) => $('#uf-bidang').classList.toggle('hidden', !['petugas', 'admin'].includes(e.target.value)));
$('#user-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const body = Object.fromEntries(new FormData(e.target));
    body.bidang = $$('#uf-bidang input:checked').map((c) => c.value).join(',');
    await api('/api/users', { method: 'POST', body });
    e.target.reset(); $('#uf-bidang').classList.remove('hidden'); toast('Pengguna ditambahkan'); loadAdmin(); refreshPetugas();
  } catch (err) { toast(err.message); }
});
$('#hol-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await api('/api/holidays', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); e.target.reset(); loadAdmin(); }
  catch (err) { toast(err.message); }
});

// ---------- POK ----------
let poks = [];
async function loadPok() {
  const qs = new URLSearchParams();
  if ($('#pf-q').value.trim()) qs.set('q', $('#pf-q').value.trim());
  if ($('#pf-status').value) qs.set('status', $('#pf-status').value);
  if ($('#pf-link').value) qs.set('link', $('#pf-link').value);
  poks = await api('/api/pok?' + qs);
  $('#pok-empty').classList.toggle('hidden', poks.length > 0);
  $('#pok-body').innerHTML = poks.map((p, n) => `<tr class="clickable" data-id="${p.id}">
    <td class="no">${n + 1}</td><td><strong>${esc(p.no_pok)}</strong></td><td style="white-space:nowrap">${fmtShort(p.tanggal)}</td>
    <td>${esc(p.po_no)}${p.no_qc ? `<div class="sub">QC ${esc(p.no_qc)}</div>` : ''}</td>
    <td>${esc(p.sampel || '')}</td><td>${esc(p.lab || '')}</td>
    <td class="pok-status-${esc(String(p.status).split(' ')[0])}">${esc(p.status)}${p.tgl_hasil ? `<div class="sub">${fmtShort(p.tgl_hasil)}</div>` : ''}</td>
    <td class="${p.hasil === 'Tidak memenuhi spesifikasi' ? 'hasil-tms' : ''}">${esc(p.hasil || '')}</td>
    <td>${p.qc.length ? p.qc.map((q) => `<span class="chip link" data-item="${q.id}">${esc(q.jenis)} ${esc(q.no_qc || '–')} · ${esc((q.material || '').slice(0, 28))}</span>`).join('') : '<span class="wait">⏳ Menunggu dokumen QC masuk</span><div class="sub">tersambung otomatis saat QC dengan PO ini diinput</div>'}</td></tr>`).join('');
  $$('#pok-body tr').forEach((tr) => tr.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-item]');
    if (chip) return openItemById(+chip.dataset.item);
    openPok(poks.find((x) => x.id === +tr.dataset.id));
  }));
}
let pokDeb;
$('#pf-q').addEventListener('input', () => { clearTimeout(pokDeb); pokDeb = setTimeout(() => loadPok().catch((e) => toast(e.message)), 300); });
$('#pf-status').addEventListener('change', () => loadPok().catch((e) => toast(e.message)));
$('#pf-link').addEventListener('change', () => loadPok().catch((e) => toast(e.message)));
const pokForm = $('#pok-form');
let pokEditing = null;
function openPok(p, preset = {}) {
  pokEditing = p || null;
  pokForm.reset(); $('#pok-error').textContent = '';
  const canWrite = state.me.role !== 'viewer';
  const v = p || { tanggal: todayJakarta(), status: 'Dikirim ke Lab', ...preset };
  for (const el of pokForm.elements) { if (!el.name) continue; el.value = v[el.name] == null ? '' : String(v[el.name]).slice(0, el.type === 'date' ? 10 : undefined); el.disabled = !canWrite; }
  pokForm.elements.tanggal.max = todayJakarta(); pokForm.elements.tgl_hasil.max = todayJakarta();
  $('#pok-title').textContent = p ? `POK ${p.no_pok}` : 'POK baru';
  $('#pok-save').classList.toggle('hidden', !canWrite);
  $('#btn-del-pok').classList.toggle('hidden', !p || !(isInputter() || (state.me.role === 'petugas' && p.created_by === state.me.id)));
  $('#pok-links').innerHTML = p ? (p.qc.length ? '<strong>Terhubung ke QC:</strong> ' + p.qc.map((q) => `<span class="chip">${esc(q.jenis)} ${esc(q.no_qc || '–')} · ${esc(q.material || '')}</span>`).join('') : '<span class="wait">⏳ Menunggu dokumen QC masuk.</span> POK ini akan tersambung otomatis begitu TU menginput atau mengimpor QC Chemical/Karung dengan No. PO yang sama.') : '';
  $('#pok-dialog').showModal();
}
$('#btn-add-pok').addEventListener('click', () => openPok(null));
pokForm.elements.status.addEventListener('change', (e) => { if (e.target.value === 'Hasil keluar' && !pokForm.elements.tgl_hasil.value) pokForm.elements.tgl_hasil.value = todayJakarta(); });
pokForm.addEventListener('submit', async (e) => {
  if (e.submitter?.value !== 'save') return;
  e.preventDefault();
  const body = Object.fromEntries(new FormData(pokForm));
  try {
    const r = pokEditing ? await api('/api/pok/' + pokEditing.id, { method: 'PUT', body }) : await api('/api/pok', { method: 'POST', body });
    $('#pok-dialog').close();
    toast(r.qc.length ? `POK tersimpan, terhubung ke ${r.qc.length} QC` : 'POK tersimpan – menunggu dokumen QC masuk, akan tersambung otomatis');
    route();
  } catch (err) { $('#pok-error').textContent = err.message; }
});
$('#btn-del-pok').addEventListener('click', async () => {
  const btn = $('#btn-del-pok');
  if (btn.dataset.confirm !== '1') { btn.dataset.confirm = '1'; btn.textContent = 'Klik lagi untuk hapus'; setTimeout(() => { btn.dataset.confirm = ''; btn.textContent = 'Hapus'; }, 3000); return; }
  try { await api('/api/pok/' + pokEditing.id, { method: 'DELETE' }); $('#pok-dialog').close(); toast('POK dihapus'); route(); }
  catch (err) { $('#pok-error').textContent = err.message; }
  btn.dataset.confirm = ''; btn.textContent = 'Hapus';
});

// ---------- report ----------
const rp = { period: 'week', date: null, data: null };
const BULAN_PANJANG = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const addDaysISO = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
function periodLabel(p, start, end, short = false) {
  if (p === 'month') { const [y, m] = start.split('-'); return short ? `${BULAN[+m - 1]} ${y.slice(2)}` : `${BULAN_PANJANG[+m - 1]} ${y}`; }
  return short ? fmtShort(start) : `${fmtDate(start)} – ${fmtDate(end)}`;
}
function weekNo(iso) { // ISO week number
  const d = new Date(iso + 'T00:00:00Z'); const day = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - day + 3);
  const first = new Date(Date.UTC(d.getUTCFullYear(), 0, 4)); return 1 + Math.round(((d - first) / 864e5 - 3 + ((first.getUTCDay() + 6) % 7)) / 7);
}
$$('.seg-btn').forEach((b) => b.addEventListener('click', () => {
  $$('.seg-btn').forEach((x) => x.classList.toggle('active', x === b)); rp.period = b.dataset.period; loadReport().catch((e) => toast(e.message));
}));
$('#rp-date').addEventListener('change', (e) => { if (e.target.value) { rp.date = e.target.value; loadReport().catch((er) => toast(er.message)); } });
$('#rp-prev').addEventListener('click', () => { if (!rp.data) return; rp.date = addDaysISO(rp.data.start, -1); loadReport().catch((e) => toast(e.message)); });
$('#rp-next').addEventListener('click', () => { if (!rp.data) return; const n = addDaysISO(rp.data.end, 1); if (n > todayJakarta()) return toast('Periode berikutnya belum berjalan'); rp.date = n; loadReport().catch((e) => toast(e.message)); });
$('#rp-bidang').addEventListener('change', () => loadReport().catch((e) => toast(e.message)));
$('#rp-print').addEventListener('click', () => window.print());

async function loadReport() {
  if (!rp.date) rp.date = todayJakarta();
  if (!$('#rp-bidang').options.length || $('#rp-bidang').options.length === 1)
    $('#rp-bidang').innerHTML = '<option value="">Semua bidang</option>' + state.meta.bidang.map((b) => `<option>${esc(b)}</option>`).join('');
  const qs = new URLSearchParams({ period: rp.period, date: rp.date });
  if ($('#rp-bidang').value) qs.set('bidang', $('#rp-bidang').value);
  const d = await api('/api/report?' + qs);
  rp.data = d;
  $('#rp-date').value = rp.date; $('#rp-date').max = todayJakarta();
  $('#rp-unit').textContent = $('#unit-name').textContent;
  const bid = $('#rp-bidang').value;
  $('#rp-title').textContent = (d.period === 'month' ? 'Report Bulanan · ' : `Report Mingguan · Minggu ke-${weekNo(d.start)} · `) + periodLabel(d.period, d.start, d.end) + (bid ? ` · ${bid}` : '');
  $('#rp-range').textContent = `${fmtDate(d.start)} s.d. ${fmtDate(d.end)}${d.end > d.today ? ` (berjalan, data s.d. ${fmtDate(d.today)})` : ''}`;
  const s = d.selesai, o = d.outstanding;
  $('#rp-masuk').textContent = d.masuk;
  $('#rp-selesai').textContent = s.n;
  $('#rp-selesai-sub').textContent = `Terima ${s.terima}${s.sebagian ? ` · Sebagian ${s.sebagian}` : ''} · Tolak ${s.tolak}${d.dikembalikan ? ` · Dikembalikan ${d.dikembalikan}` : ''}`;
  $('#rp-pct').textContent = s.pct_tepat == null ? '–' : s.pct_tepat + '%';
  $('#rp-pct-sub').textContent = s.n ? `${s.tepat_waktu} tepat · ${s.terlambat} terlambat` : 'belum ada QC selesai';
  $('#rp-avg').textContent = s.avg_lt == null ? '–' : `${s.avg_lt} hari`;
  $('#rp-avg-sub').textContent = s.max_lt == null ? '' : `terlama ${s.max_lt} hari kerja`;
  $('#rp-out').textContent = o.n;
  $('#rp-out-sub').textContent = `H ${o.hijau} · K ${o.kuning} · M ${o.merah}${o.belum_update ? ` · ${o.belum_update} belum update kendala` : ''}`;
  $('#rp-bidang-body').innerHTML = d.per_bidang.map((b) => `<tr><td><strong>${esc(b.bidang)}</strong></td>
    <td class="num">${b.masuk}</td><td class="num">${b.selesai.n}</td><td class="num">${b.selesai.tepat_waktu}</td>
    <td class="num ${b.selesai.terlambat ? 'warn' : ''}">${b.selesai.terlambat}</td><td class="num">${b.selesai.pct_tepat == null ? '–' : b.selesai.pct_tepat + '%'}</td>
    <td class="num">${b.selesai.avg_lt ?? '–'}</td><td class="num">${b.selesai.tolak}</td><td class="num">${b.dikembalikan}</td>
    <td class="num">${b.outstanding.n}</td><td class="num">${b.outstanding.hijau} / ${b.outstanding.kuning} / <span class="${b.outstanding.merah ? 'warn' : ''}">${b.outstanding.merah}</span></td>
    <td class="num ${b.outstanding.belum_update ? 'warn' : ''}">${b.outstanding.belum_update}</td></tr>`).join('') +
    `<tr class="total"><td><strong>Total</strong></td><td class="num"><strong>${d.masuk}</strong></td><td class="num"><strong>${s.n}</strong></td><td class="num">${s.tepat_waktu}</td><td class="num">${s.terlambat}</td>
    <td class="num"><strong>${s.pct_tepat == null ? '–' : s.pct_tepat + '%'}</strong></td><td class="num">${s.avg_lt ?? '–'}</td><td class="num">${s.tolak}</td><td class="num">${d.dikembalikan}</td>
    <td class="num"><strong>${o.n}</strong></td><td class="num">${o.hijau} / ${o.kuning} / ${o.merah}</td><td class="num">${o.belum_update}</td></tr>`;
  const qcTxt = (i) => `<span class="tag ${i.jenis === 'DC' ? 'dc' : ''}">${esc(i.jenis)}</span>${esc(i.no_qc || '–')}`;
  const ltB = (n, akt) => `<span class="lt ${statusFor(n)}">${n}</span>${akt != null && akt !== n ? `<div class="sub">akt. ${akt}</div>` : ''}`;
  const empty = (c, t) => `<tr><td colspan="${c}" class="empty">${t}</td></tr>`;
  $('#rp-late-body').innerHTML = d.terlambat.length ? d.terlambat.map((i, n) => `<tr class="clickable" data-id="${i.id}"><td class="no">${n + 1}</td><td>${qcTxt(i)}</td><td>${esc(i.material)}</td><td>${esc(i.vendor || '')}</td><td>${esc(i.bidang || '–')}<div class="sub">${esc(i.petugas_nama || '')}</div></td><td>${fmtShort(i.tgl_masuk)}</td><td>${fmtShort(i.tgl_keluar)}</td><td class="num">${ltB(i.lt, i.lt_aktual)}</td><td class="hasil-${esc(i.hasil)}">${esc(i.hasil || '')}</td><td>${esc(i.kendala || '–')}</td></tr>`).join('') : empty(10, 'Tidak ada QC selesai yang terlambat di periode ini.');
  $('#rp-red-body').innerHTML = d.outstanding_merah.length ? d.outstanding_merah.map((i, n) => `<tr class="clickable" data-id="${i.id}"><td class="no">${n + 1}</td><td>${qcTxt(i)}</td><td>${esc(i.material)}</td><td>${esc(i.vendor || '')}</td><td>${esc(i.bidang || '–')}<div class="sub">${esc(i.petugas_nama || '')}</div></td><td>${fmtShort(i.tgl_masuk)}</td><td class="num">${ltB(i.lt, i.lt_aktual)}</td><td>${i.kendala ? esc(i.kendala) : '<span class="warn">Belum update kendala</span>'}</td></tr>`).join('') : empty(8, 'Tidak ada QC outstanding merah.');
  $('#rp-tolak-body').innerHTML = d.ditolak.length ? d.ditolak.map((i, n) => `<tr class="clickable" data-id="${i.id}"><td class="no">${n + 1}</td><td>${qcTxt(i)}</td><td>${esc(i.material)}</td><td>${esc(i.vendor || '')}</td><td>${esc(i.bidang || '–')}</td><td>${fmtShort(i.tgl_keluar)}</td><td class="hasil-${esc(i.hasil.replace(' ', '-'))}">${esc(i.hasil)}</td><td>${esc(i.kesimpulan || i.catatan || '')}</td></tr>`).join('') : empty(8, 'Tidak ada QC ditolak atau diterima sebagian di periode ini.');
  $$('#view-report tr[data-id]').forEach((tr) => tr.addEventListener('click', () => openItemById(+tr.dataset.id)));
  $('#rp-trend-label').textContent = `${d.trend.length} ${d.period === 'month' ? 'bulan' : 'minggu'} terakhir s.d. periode terpilih.`;
  drawCountChart(d); drawPctChart(d);
}

// Grafik batang berkelompok (masuk vs selesai) – satu sumbu, warna kategori tetap
const C_MASUK = '#257de0', C_SELESAI = '#f47230';
function chartFrame(el, W, H) { el.innerHTML = ''; el.style.position = 'relative'; const tip = document.createElement('div'); tip.className = 'chart-tip hidden'; return tip; }
function niceMax(v) { if (v <= 5) return 5; const p = Math.pow(10, Math.floor(Math.log10(v))); return Math.ceil(v / p * 2) / 2 * p; }
function showTip(el, tip, x, y, html) { tip.innerHTML = html; tip.style.left = x + 'px'; tip.style.top = y + 'px'; tip.classList.remove('hidden'); }
function drawCountChart(d) {
  const el = $('#rp-chart-count'), W = 560, H = 230, m = { l: 34, r: 8, t: 8, b: 26 };
  const tip = chartFrame(el);
  const t = d.trend, n = t.length, iw = W - m.l - m.r, ih = H - m.t - m.b;
  const max = niceMax(Math.max(1, ...t.map((p) => Math.max(p.masuk, p.selesai.n))));
  const y = (v) => m.t + ih - (v / max) * ih, band = iw / n, bw = Math.max(3, Math.min(14, band / 2 - 3));
  const ticks = [0, max / 2, max];
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="QC masuk dan selesai per periode">`;
  svg += `<g class="grid">${ticks.map((v) => `<line x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}"/>`).join('')}</g>`;
  svg += `<g class="axis">${ticks.map((v) => `<text x="${m.l - 6}" y="${y(v) + 4}" text-anchor="end">${Math.round(v)}</text>`).join('')}`;
  t.forEach((p, k) => { if (n <= 12 || k % 2 === 0) svg += `<text x="${m.l + band * k + band / 2}" y="${H - 8}" text-anchor="middle">${periodLabel(d.period, p.start, p.end, true)}</text>`; });
  svg += '</g>';
  const bar = (x, v, c) => { const h = Math.max(0, m.t + ih - y(v)); if (!h) return ''; const r = Math.min(4, bw / 2, h);
    return `<path d="M${x},${m.t + ih} V${y(v) + r} Q${x},${y(v)} ${x + r},${y(v)} H${x + bw - r} Q${x + bw},${y(v)} ${x + bw},${y(v) + r} V${m.t + ih} Z" fill="${c}"/>`; };
  t.forEach((p, k) => { const cx = m.l + band * k + band / 2; svg += bar(cx - bw - 1, p.masuk, C_MASUK) + bar(cx + 1, p.selesai.n, C_SELESAI);
    svg += `<rect class="hit" data-k="${k}" x="${m.l + band * k}" y="${m.t}" width="${band}" height="${ih}" fill="transparent"/>`; });
  svg += '</svg>';
  el.innerHTML = `<div class="legend"><span><i style="background:${C_MASUK}"></i>QC masuk</span><span><i style="background:${C_SELESAI}"></i>QC selesai</span></div>` + svg;
  el.appendChild(tip);
  $$('.hit', el).forEach((r) => {
    r.addEventListener('mousemove', (e) => { const p = t[+r.dataset.k], box = el.getBoundingClientRect();
      showTip(el, tip, e.clientX - box.left, e.clientY - box.top, `<strong>${periodLabel(d.period, p.start, p.end)}</strong><br>Masuk ${p.masuk} · Selesai ${p.selesai.n}<br>Outstanding akhir ${p.outstanding.n}`); });
    r.addEventListener('mouseleave', () => tip.classList.add('hidden'));
  });
}
function drawPctChart(d) {
  const el = $('#rp-chart-pct'), W = 560, H = 230, m = { l: 40, r: 28, t: 12, b: 26 };
  const tip = chartFrame(el);
  const t = d.trend, n = t.length, iw = W - m.l - m.r, ih = H - m.t - m.b;
  const x = (k) => m.l + (n === 1 ? iw / 2 : (iw * k) / (n - 1)), y = (v) => m.t + ih - (v / 100) * ih;
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Persentase tepat waktu per periode">`;
  svg += `<g class="grid">${[0, 50, 100].map((v) => `<line x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}"/>`).join('')}</g>`;
  svg += `<g class="axis">${[0, 50, 100].map((v) => `<text x="${m.l - 6}" y="${y(v) + 4}" text-anchor="end">${v}%</text>`).join('')}`;
  t.forEach((p, k) => { if (n <= 12 || k % 2 === 0) svg += `<text x="${x(k)}" y="${H - 8}" text-anchor="middle">${periodLabel(d.period, p.start, p.end, true)}</text>`; });
  svg += '</g>';
  // garis putus bila periode tanpa QC selesai
  let path = '', pen = false;
  t.forEach((p, k) => { const v = p.selesai.pct_tepat; if (v == null) { pen = false; return; } path += `${pen ? 'L' : 'M'}${x(k)},${y(v)} `; pen = true; });
  svg += `<path d="${path}" fill="none" stroke="${C_MASUK}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
  t.forEach((p, k) => { const v = p.selesai.pct_tepat; if (v != null) svg += `<circle cx="${x(k)}" cy="${y(v)}" r="4" fill="${C_MASUK}" stroke="#fff" stroke-width="2"/>`; });
  const last = [...t].reverse().find((p) => p.selesai.pct_tepat != null);
  if (last) { const k = t.indexOf(last); svg += `<text x="${Math.min(x(k), W - m.r - 4)}" y="${y(last.selesai.pct_tepat) - 10}" text-anchor="end" font-size="12" fill="#1d2a26" font-weight="600">${last.selesai.pct_tepat}%</text>`; }
  const band = iw / Math.max(1, n - 1);
  t.forEach((p, k) => { svg += `<rect class="hit" data-k="${k}" x="${x(k) - band / 2}" y="${m.t}" width="${band}" height="${ih}" fill="transparent"/>`; });
  svg += '</svg>';
  el.innerHTML = svg; el.appendChild(tip);
  $$('.hit', el).forEach((r) => {
    r.addEventListener('mousemove', (e) => { const p = t[+r.dataset.k], box = el.getBoundingClientRect(), s = p.selesai;
      showTip(el, tip, e.clientX - box.left, e.clientY - box.top, `<strong>${periodLabel(d.period, p.start, p.end)}</strong><br>${s.n ? `${s.pct_tepat}% tepat waktu (${s.tepat_waktu}/${s.n})<br>Rata² LT ${s.avg_lt} hari` : 'Belum ada QC selesai'}`); });
    r.addEventListener('mouseleave', () => tip.classList.add('hidden'));
  });
}

$('#rp-csv').addEventListener('click', () => {
  const d = rp.data; if (!d) return;
  const c = (v) => { const s = v == null ? '' : String(v); const safe = /^[=+\-@]/.test(s) ? "'" + s : s; return /[",;\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };
  const row = (a) => a.map(c).join(';');
  const L = [row([$('#rp-title').textContent]), row([`Periode: ${d.start} s.d. ${d.end}`]), '',
    row(['Bidang', 'Masuk', 'Selesai', 'Tepat waktu', 'Terlambat', '% tepat', 'Rata2 LT', 'Tolak', 'Dikembalikan', 'Outstanding', 'Hijau', 'Kuning', 'Merah', 'Belum update kendala'])];
  for (const b of d.per_bidang) L.push(row([b.bidang, b.masuk, b.selesai.n, b.selesai.tepat_waktu, b.selesai.terlambat, b.selesai.pct_tepat, b.selesai.avg_lt, b.selesai.tolak, b.dikembalikan, b.outstanding.n, b.outstanding.hijau, b.outstanding.kuning, b.outstanding.merah, b.outstanding.belum_update]));
  L.push(row(['Total', d.masuk, d.selesai.n, d.selesai.tepat_waktu, d.selesai.terlambat, d.selesai.pct_tepat, d.selesai.avg_lt, d.selesai.tolak, d.dikembalikan, d.outstanding.n, d.outstanding.hijau, d.outstanding.kuning, d.outstanding.merah, d.outstanding.belum_update]));
  L.push('', row(['QC selesai terlambat']), row(['Jenis', 'No. QC', 'No. PO', 'Nama barang', 'Vendor', 'Bidang', 'Petugas', 'P', 'G', 'LT', 'TE/TO', 'Kendala']));
  for (const i of d.terlambat) L.push(row([i.jenis, i.no_qc, i.po_no, i.material, i.vendor, i.bidang, i.petugas_nama, i.tgl_masuk, i.tgl_keluar, i.lt, i.hasil, i.kendala]));
  L.push('', row(['QC outstanding merah per akhir periode']), row(['Jenis', 'No. QC', 'No. PO', 'Nama barang', 'Vendor', 'Bidang', 'Petugas', 'P', 'LT', 'Kendala']));
  for (const i of d.outstanding_merah) L.push(row([i.jenis, i.no_qc, i.po_no, i.material, i.vendor, i.bidang, i.petugas_nama, i.tgl_masuk, i.lt, i.kendala]));
  L.push('', row(['Tren']), row(['Periode mulai', 'Periode akhir', 'Masuk', 'Selesai', '% tepat', 'Rata2 LT', 'Outstanding akhir']));
  for (const p of d.trend) L.push(row([p.start, p.end, p.masuk, p.selesai.n, p.selesai.pct_tepat, p.selesai.avg_lt, p.outstanding.n]));
  const blob = new Blob(['﻿' + L.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
  a.download = `report-qc-${d.period === 'month' ? 'bulanan' : 'mingguan'}-${d.start}.csv`; a.click(); URL.revokeObjectURL(a.href);
});

boot();
