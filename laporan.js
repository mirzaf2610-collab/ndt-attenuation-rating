// Laporan QC — dibuat petugas QC, terpisah dari register TU.
// Header (No. QC, PO, PR, GR, vendor, tanggal) selalu dibaca dari register; item laporan berdiri sendiri.
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, 'data', 'uploads');
const MAX_FILE = 15 * 1024 * 1024;
const MIME_OK = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };
const GRUP = ['UMUM', 'SPEC', 'COA'];
// X = baris tanpa penilaian (judul, NOTE, catatan): tidak dicetak OK/NOT OK
const HASIL_CEK = ['OK', 'TIDAK OK', 'X', 'LANJUT'];
const LAB = ['POK', 'NDT'];
const JENIS_LAB = ['POK', 'NDT', 'COA', 'LAIN'];
const SETTING_KEYS = ['diperiksa_nama', 'diperiksa_badge', 'disetujui_nama', 'disetujui_badge', 'distribusi_default', 'checklist_umum', 'ocr_enabled'];

module.exports = function mountLaporan(app, d) {
  const { pool, wrap, HttpError, requireAuth, requireRole, getItem, decorate, holidaySet, canUpdateProgress, userBidang, BIDANG_BEBAS } = d;

  // ---------- helpers ----------
  const t = (v, max) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s ? s.slice(0, max) : null; };
  const tl = (v, max) => { const s = String(v ?? '').replace(/\r/g, '').trim(); return s ? s.slice(0, max) : null; };
  const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(s));
  const num = (v) => {
    if (v == null || v === '') return null;
    let s = String(v).trim();
    s = s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  };

  function cleanChecks(arr) {
    if (!Array.isArray(arr)) return [];
    if (arr.length > 150) throw new HttpError(400, 'Maksimal 150 baris pemeriksaan per item');
    return arr.map((c) => ({
      g: GRUP.includes(c && c.g) ? c.g : 'SPEC',
      k: t(c && c.k, 200) || '',
      po: t(c && c.po, 300) || '',
      akt: t(c && c.akt, 300) || '',
      h: HASIL_CEK.includes(c && c.h) ? c.h : '',
      lab: c && c.h === 'LANJUT' && LAB.includes(c.lab) ? c.lab : '',
    })).filter((c) => c.k || c.po || c.akt);
  }
  function cleanItems(arr) {
    if (!Array.isArray(arr)) return [];
    if (arr.length > 100) throw new HttpError(400, 'Maksimal 100 item per laporan');
    return arr.map((i) => ({
      po_item: t(i.po_item, 10), mat_code: t(i.mat_code, 40), nama: t(i.nama, 255) || '',
      qty_po: t(i.qty_po, 30), qty: t(i.qty, 30), uom: t(i.uom, 20),
      qty_terima: t(i.qty_terima, 30), qty_tolak: t(i.qty_tolak, 30), catatan: t(i.catatan, 500),
      checks: cleanChecks(i.checks), pustaka: !!i.pustaka,
    })).filter((i) => i.nama || i.mat_code);
  }
  // Hasil per item: Menunggu (masih ada poin "Lanjut"), Terima / Terima Sebagian / Tolak, '' = belum lengkap
  function hasilItem(it) {
    const ck = it.checks.filter((c) => c.h !== 'X');
    if (ck.some((c) => c.h === 'LANJUT')) return 'Menunggu';
    const q = num(it.qty), qt = num(it.qty_terima), qr = num(it.qty_tolak);
    if (qt != null || qr != null) {
      if ((qt || 0) > 0 && (qr || 0) > 0) return 'Terima Sebagian';
      if ((qr || 0) > 0) return 'Tolak';
      if ((qt || 0) > 0 || q === 0) return 'Terima';
    }
    if (ck.some((c) => c.h === 'TIDAK OK')) return 'Tolak';
    if (ck.length && ck.every((c) => c.h === 'OK')) return 'Terima';
    return '';
  }
  function rekomendasi(items) {
    const hs = items.map((i) => i.hasil);
    if (!hs.length || hs.some((h) => !h || h === 'Menunggu')) return null;
    if (hs.every((h) => h === 'Terima')) return 'Terima';
    if (hs.every((h) => h === 'Tolak')) return 'Tolak';
    return 'Terima Sebagian';
  }

  async function getSettings() {
    const [rows] = await pool.query('SELECT k, v FROM settings');
    const s = Object.fromEntries(SETTING_KEYS.map((k) => [k, (rows.find((r) => r.k === k) || {}).v ?? '']));
    s.ocr_key = !!process.env.ANTHROPIC_API_KEY;
    s.ocr_available = s.ocr_key && s.ocr_enabled === '1';
    return s;
  }

  const canEdit = (user, qc) => qc.hasil !== 'Batal' && (user.role === 'admin' || (user.role === 'petugas' && canUpdateProgress(user, qc)));

  async function loadReport(itemId, user) {
    const qc = decorate(await getItem(itemId), await holidaySet());
    // petugas QC: dari register; bila kosong, akun petugas yang terdaftar untuk bidang QC ini
    if (!qc.petugas_nama && qc.bidang) {
      const [ps] = await pool.query("SELECT name, badge FROM users WHERE role IN ('petugas', 'admin') AND active = 1 AND FIND_IN_SET(?, REPLACE(bidang, ', ', ',')) ORDER BY role = 'petugas' DESC, id", [qc.bidang]);
      if (ps.length) { qc.petugas_nama = ps[0].name; qc.petugas_badge = ps[0].badge; qc.petugas_auto = true; }
    }
    const [[r]] = await pool.query('SELECT r.*, u.name AS updated_nama FROM qc_reports r LEFT JOIN users u ON u.id = r.updated_by WHERE r.item_id = ?', [qc.id]);
    let items = [], labs = [], files = [];
    if (r) {
      const [ri] = await pool.query('SELECT * FROM report_items WHERE report_id = ? ORDER BY urut, id', [r.id]);
      items = ri.map((i) => ({ ...i, checks: i.checks ? JSON.parse(i.checks) : [] }));
      [labs] = await pool.query('SELECT id, jenis, nomor, ringkasan, file_id FROM report_labs WHERE report_id = ? ORDER BY urut, id', [r.id]);
      [files] = await pool.query('SELECT id, nama, mime, size, created_at FROM report_files WHERE report_id = ? ORDER BY id', [r.id]);
    }
    return { qc, report: r || null, items, labs, files, can_edit: canEdit(user, qc), settings: await getSettings() };
  }

  async function ensureReport(conn, itemId, userId) {
    await conn.query('INSERT IGNORE INTO qc_reports (item_id, created_by, updated_by) VALUES (?, ?, ?)', [itemId, userId, userId]);
    const [[r]] = await conn.query('SELECT * FROM qc_reports WHERE item_id = ? FOR UPDATE', [itemId]);
    return r;
  }

  async function editable(req) {
    const qc = await getItem(req.params.id);
    if (!canEdit(req.user, qc)) throw new HttpError(403, qc.hasil === 'Batal' ? 'QC ini berstatus Batal' : 'Laporan ini bukan bidang Anda');
    return qc;
  }

  // ---------- daftar laporan ----------
  app.get('/api/laporan', requireAuth, wrap(async (req, res) => {
    // QC yang sudah ditutup di register (TE/TO terisi: Terima, Sebagian, Tolak, Dikembalikan, Batal) dianggap selesai
    const where = ['q.hasil IS NULL', 'q.tgl_keluar IS NULL'], args = [];
    const qs = req.query;
    const mine = userBidang(req.user);
    if (req.user.role === 'petugas') {
      // petugas: hanya bidang sendiri (+ Karung yang boleh ditangani siapa saja)
      where.push('(q.bidang IN (?) OR q.petugas_id = ?)'); args.push([...mine, BIDANG_BEBAS], req.user.id);
      if (qs.bidang && qs.bidang !== 'mine') { where.push('q.bidang = ?'); args.push(qs.bidang); }
    } else if (qs.bidang === 'mine' && mine.length) { where.push('q.bidang IN (?)'); args.push(mine); }
    else if (qs.bidang && qs.bidang !== 'mine') { where.push('q.bidang = ?'); args.push(qs.bidang); }
    if (qs.status === 'belum') where.push('r.id IS NULL');
    else if (['draf', 'menunggu_lab', 'final'].includes(qs.status)) { where.push('r.status = ?'); args.push(qs.status); }
    else where.push("(r.id IS NULL OR r.status <> 'final')");
    if (qs.q) {
      const like = `%${String(qs.q).slice(0, 80)}%`;
      where.push(`(q.no_qc LIKE ? OR q.po_no LIKE ? OR q.no_gr LIKE ? OR q.vendor LIKE ?
        OR EXISTS (SELECT 1 FROM qc_lines l WHERE l.item_id = q.id AND (l.nama_barang LIKE ? OR l.mat_code LIKE ?))
        OR EXISTS (SELECT 1 FROM report_items ri WHERE ri.report_id = r.id AND (ri.nama LIKE ? OR ri.mat_code LIKE ?)))`);
      args.push(like, like, like, like, like, like, like, like);
    }
    const [rows] = await pool.query(
      `SELECT q.id, q.no_qc, q.jenis, q.bidang, q.po_no, q.no_gr, q.vendor, q.tgl_masuk, q.tgl_keluar, q.hasil, q.material,
              u.name AS petugas_nama, r.status AS lap_status, r.rekomendasi, r.updated_at AS lap_update, r.printed_at,
              (SELECT COUNT(*) FROM report_items ri WHERE ri.report_id = r.id) AS n_item,
              (SELECT COUNT(*) FROM qc_lines l WHERE l.item_id = q.id) AS n_reg
         FROM qc_items q LEFT JOIN users u ON u.id = q.petugas_id LEFT JOIN qc_reports r ON r.item_id = q.id
        WHERE ${where.join(' AND ')}
        ORDER BY (r.status = 'final') ASC, q.tgl_masuk DESC, q.id DESC LIMIT 1000`, args);
    res.json(rows);
  }));

  app.get('/api/laporan/:id', requireAuth, wrap(async (req, res) => res.json(await loadReport(req.params.id, req.user))));

  // ---------- simpan laporan ----------
  app.put('/api/laporan/:id', requireAuth, requireRole('admin', 'petugas'), wrap(async (req, res) => {
    const qc = await editable(req);
    const b = req.body || {};
    const items = cleanItems(b.items);
    for (const it of items) {
      if (!it.nama) throw new HttpError(400, `Item dengan Mat. Code ${it.mat_code} belum diberi nama barang`);
      const q = num(it.qty), qt = num(it.qty_terima), qr = num(it.qty_tolak);
      if (q != null && qt != null && qr != null && Math.abs(qt + qr - q) > 1e-9)
        throw new HttpError(400, `${it.nama}: diterima (${it.qty_terima}) + ditolak (${it.qty_tolak}) harus sama dengan qty (${it.qty})`);
      it.hasil = hasilItem(it);
    }
    const labs = (Array.isArray(b.labs) ? b.labs : []).slice(0, 30).map((l) => ({
      jenis: JENIS_LAB.includes(l.jenis) ? l.jenis : 'LAIN', nomor: t(l.nomor, 80), ringkasan: t(l.ringkasan, 500), file_id: Number(l.file_id) || null,
    })).filter((l) => l.nomor || l.ringkasan || l.file_id);
    const tgl = b.tgl_terima ? String(b.tgl_terima).slice(0, 10) : null;
    if (tgl && !isDate(tgl)) throw new HttpError(400, 'Tanggal penerimaan barang tidak valid');

    let status = items.some((i) => i.hasil === 'Menunggu') ? 'menunggu_lab' : 'draf';
    const rek = rekomendasi(items);
    if (b.final) {
      if (!items.length) throw new HttpError(400, 'Laporan belum berisi item barang');
      const belum = items.filter((i) => !i.checks.length || i.checks.some((c) => !c.h));
      if (status === 'menunggu_lab') throw new HttpError(400, 'Masih ada poin "Lanjut" (menunggu hasil Analisa Lab / Analisa komposisi material). Ubah ke OK / Tidak OK setelah hasil lab keluar.');
      if (belum.length) throw new HttpError(400, `Hasil pemeriksaan belum lengkap pada: ${belum.map((i) => i.nama).slice(0, 3).join('; ')}`);
      if (!rek) throw new HttpError(400, 'Hasil item belum lengkap');
      status = 'final';
    }

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const r = await ensureReport(conn, qc.id, req.user.id);
      // file lab harus milik laporan ini
      const [own] = await conn.query('SELECT id FROM report_files WHERE report_id = ?', [r.id]);
      const ownIds = new Set(own.map((x) => x.id));
      for (const l of labs) if (l.file_id && !ownIds.has(l.file_id)) l.file_id = null;
      await conn.query(
        // final_by/final_at dihitung dulu dari status lama (MySQL menilai SET dari kiri ke kanan)
        `UPDATE qc_reports SET final_by = IF(? = 'final', IF(status = 'final', final_by, ?), NULL), final_at = IF(? = 'final', IF(status = 'final', final_at, NOW()), NULL),
           status = ?, rekomendasi = ?, tgl_terima = ?, lampiran_lain = ?, distribusi = ?, catatan = ?, updated_by = ?
         WHERE id = ?`,
        [status, req.user.id, status, status, rek, tgl, tl(b.lampiran_lain, 2000), tl(b.distribusi, 2000), tl(b.catatan, 2000), req.user.id, r.id]);
      await conn.query('DELETE FROM report_items WHERE report_id = ?', [r.id]);
      if (items.length)
        await conn.query('INSERT INTO report_items (report_id, urut, po_item, mat_code, nama, qty_po, qty, uom, hasil, qty_terima, qty_tolak, checks, catatan) VALUES ?',
          [items.map((i, n) => [r.id, n, i.po_item, i.mat_code, i.nama, i.qty_po, i.qty, i.uom, i.hasil || null, i.qty_terima, i.qty_tolak, JSON.stringify(i.checks), i.catatan])]);
      await conn.query('DELETE FROM report_labs WHERE report_id = ?', [r.id]);
      if (labs.length)
        await conn.query('INSERT INTO report_labs (report_id, urut, jenis, nomor, ringkasan, file_id) VALUES ?',
          [labs.map((l, n) => [r.id, n, l.jenis, l.nomor, l.ringkasan, l.file_id])]);
      // pustaka spesifikasi per Mat. Code (baris pemeriksaan umum tidak disimpan)
      for (const i of items) {
        if (!i.pustaka || !i.mat_code) continue;
        const spec = i.checks.filter((c) => c.g === 'SPEC').map((c) => ({ k: c.k, po: c.po }));
        if (!spec.length) continue;
        await conn.query(
          `INSERT INTO matcode_lib (mat_code, nama, uom, spec, sumber_po, updated_by) VALUES (?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE nama = VALUES(nama), uom = VALUES(uom), spec = VALUES(spec), sumber_po = VALUES(sumber_po), updated_by = VALUES(updated_by)`,
          [i.mat_code, i.nama, i.uom, JSON.stringify(spec), qc.po_no || null, req.user.id]);
      }
      await conn.commit();
    } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
    res.json(await loadReport(qc.id, req.user));
  }));

  app.post('/api/laporan/:id/buka', requireAuth, requireRole('admin', 'petugas'), wrap(async (req, res) => {
    const qc = await editable(req);
    await pool.query("UPDATE qc_reports SET status = 'draf', final_by = NULL, final_at = NULL, updated_by = ? WHERE item_id = ? AND status = 'final'", [req.user.id, qc.id]);
    res.json(await loadReport(qc.id, req.user));
  }));

  // reset: laporan uji coba / salah buat dihapus, status kembali Outstanding (belum dibuat)
  app.delete('/api/laporan/:id', requireAuth, requireRole('admin', 'petugas'), wrap(async (req, res) => {
    const qc = await editable(req);
    const [[r]] = await pool.query('SELECT id, status FROM qc_reports WHERE item_id = ?', [qc.id]);
    if (!r) return res.json(await loadReport(qc.id, req.user));
    if (r.status === 'final') throw new HttpError(400, 'Laporan sudah final. Buka kembali dulu sebelum direset.');
    const [files] = await pool.query('SELECT disk_name FROM report_files WHERE report_id = ?', [r.id]);
    await pool.query('DELETE FROM qc_reports WHERE id = ?', [r.id]);
    for (const f of files) fs.promises.unlink(path.join(UPLOAD_DIR, f.disk_name)).catch(() => {});
    res.json(await loadReport(qc.id, req.user));
  }));

  app.post('/api/laporan/:id/dicetak', requireAuth, wrap(async (req, res) => {
    await pool.query('UPDATE qc_reports SET printed_at = NOW() WHERE item_id = ?', [Number(req.params.id) || 0]);
    res.json({ ok: true });
  }));

  // ---------- lampiran file (laporan Lab POK / NDT, CoA, foto) ----------
  app.post('/api/laporan/:id/files', requireAuth, requireRole('admin', 'petugas'),
    express.raw({ type: () => true, limit: MAX_FILE }), wrap(async (req, res) => {
      const qc = await editable(req);
      const mime = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (!MIME_OK[mime]) throw new HttpError(400, 'File harus PDF, JPG, PNG, atau WEBP');
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'File kosong');
      let nama = 'lampiran';
      try { nama = decodeURIComponent(String(req.headers['x-filename'] || 'lampiran')); } catch { /* nama bawaan */ }
      nama = nama.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 200) || 'lampiran';
      const disk = crypto.randomBytes(16).toString('hex') + MIME_OK[mime];
      await fs.promises.mkdir(UPLOAD_DIR, { recursive: true });
      await fs.promises.writeFile(path.join(UPLOAD_DIR, disk), req.body);
      const conn = await pool.getConnection();
      let id;
      try {
        await conn.beginTransaction();
        const r = await ensureReport(conn, qc.id, req.user.id);
        const [ins] = await conn.query('INSERT INTO report_files (report_id, nama, mime, size, disk_name, created_by) VALUES (?, ?, ?, ?, ?, ?)',
          [r.id, nama, mime, req.body.length, disk, req.user.id]);
        id = ins.insertId;
        await conn.commit();
      } catch (e) { await conn.rollback(); fs.promises.unlink(path.join(UPLOAD_DIR, disk)).catch(() => {}); throw e; } finally { conn.release(); }
      res.json({ id, nama, mime, size: req.body.length });
    }));

  app.get('/api/files/:fid', requireAuth, wrap(async (req, res) => {
    const [[f]] = await pool.query('SELECT * FROM report_files WHERE id = ?', [Number(req.params.fid) || 0]);
    if (!f) throw new HttpError(404, 'File tidak ditemukan');
    const p = path.join(UPLOAD_DIR, f.disk_name);
    if (!fs.existsSync(p)) throw new HttpError(404, 'File tidak ada di penyimpanan server');
    res.setHeader('Content-Type', f.mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(f.nama)}`);
    fs.createReadStream(p).pipe(res);
  }));

  // ganti keterangan foto (mis. "Foto barang – drum penyok")
  app.put('/api/files/:fid', requireAuth, requireRole('admin', 'petugas'), wrap(async (req, res) => {
    const [[f]] = await pool.query('SELECT f.*, r.item_id FROM report_files f JOIN qc_reports r ON r.id = f.report_id WHERE f.id = ?', [Number(req.params.fid) || 0]);
    if (!f) throw new HttpError(404, 'File tidak ditemukan');
    req.params.id = f.item_id;
    await editable(req);
    const nama = String(req.body?.nama || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim().slice(0, 200);
    if (!nama) throw new HttpError(400, 'Keterangan foto kosong');
    await pool.query('UPDATE report_files SET nama = ? WHERE id = ?', [nama, f.id]);
    res.json({ id: f.id, nama, mime: f.mime, size: f.size });
  }));

  app.delete('/api/files/:fid', requireAuth, requireRole('admin', 'petugas'), wrap(async (req, res) => {
    const [[f]] = await pool.query('SELECT f.*, r.item_id FROM report_files f JOIN qc_reports r ON r.id = f.report_id WHERE f.id = ?', [Number(req.params.fid) || 0]);
    if (!f) throw new HttpError(404, 'File tidak ditemukan');
    req.params.id = f.item_id;
    await editable(req);
    await pool.query('UPDATE report_labs SET file_id = NULL WHERE file_id = ?', [f.id]);
    await pool.query('DELETE FROM report_files WHERE id = ?', [f.id]);
    fs.promises.unlink(path.join(UPLOAD_DIR, f.disk_name)).catch(() => {});
    res.json({ ok: true });
  }));

  // ---------- pustaka Mat. Code ----------
  app.get('/api/matcode', requireAuth, wrap(async (req, res) => {
    const q = `%${String(req.query.q || '').slice(0, 80)}%`;
    const [rows] = await pool.query(
      `SELECT m.mat_code, m.nama, m.uom, m.sumber_po, m.updated_at, u.name AS updated_nama, JSON_LENGTH(m.spec) AS n_spec
         FROM matcode_lib m LEFT JOIN users u ON u.id = m.updated_by
        WHERE m.mat_code LIKE ? OR m.nama LIKE ? ORDER BY m.updated_at DESC LIMIT 300`, [q, q]);
    res.json(rows);
  }));
  app.get('/api/matcode/:code', requireAuth, wrap(async (req, res) => {
    const [[m]] = await pool.query('SELECT mat_code, nama, uom, spec, sumber_po, updated_at FROM matcode_lib WHERE mat_code = ?', [String(req.params.code).trim()]);
    if (!m) throw new HttpError(404, 'Mat. Code belum ada di pustaka');
    res.json({ ...m, spec: m.spec ? JSON.parse(m.spec) : [] });
  }));
  app.delete('/api/matcode/:code', requireAuth, requireRole('admin'), wrap(async (req, res) => {
    await pool.query('DELETE FROM matcode_lib WHERE mat_code = ?', [String(req.params.code).trim()]);
    res.json({ ok: true });
  }));

  // ---------- pengaturan laporan ----------
  app.get('/api/settings', requireAuth, wrap(async (req, res) => res.json(await getSettings())));
  app.put('/api/settings', requireAuth, requireRole('admin'), wrap(async (req, res) => {
    const b = req.body || {};
    for (const k of SETTING_KEYS) if (k in b)
      await pool.query('INSERT INTO settings (k, v) VALUES (?, ?) ON DUPLICATE KEY UPDATE v = VALUES(v)', [k, String(b[k] ?? '').trim().slice(0, 2000)]);
    res.json(await getSettings());
  }));

  // ---------- baca foto PO / spesifikasi (uji coba, Anthropic API) ----------
  const PROMPT_PO = `Foto-foto ini adalah halaman ORDER PEMBELIAN (PO) PT Pupuk Sriwidjaja Palembang (bisa lebih dari satu halaman, urut).
Ekstrak data berikut dan kembalikan HANYA JSON tanpa teks lain:
{"po_no":"","pr_no":"","vendor":"","items":[{"po_item":"10","mat_code":"4002489","nama":"LUBE OIL,TURBINE:ISO 68;107 VI;DRUM/200L","qty":"53","uom":"DR","spec":[{"k":"VISCOSITY GRADE","v":"ISO 68"}]}]}
Aturan:
- items: setiap baris item PO (No item, Kode Material, Deskripsi, Qty, UOM). Deskripsi yang terpotong beberapa baris digabung jadi satu.
- spec: SELURUH baris teks di bawah baris item tersebut sampai baris item berikutnya, LENGKAP dan urut persis seperti tercetak, termasuk judul tanpa nilai (SPECIFICATION, REFERENCE, ===LUBRICATING OIL,GEAR===, == N O T E ==) dan kalimat catatan (mis. PADA SAAT SUPPLY BARANG WAJIB MELAMPIRKAN CERTIFICATE OF ANALYSIS.). Jangan ada baris yang dilewati atau diringkas.
  Baris berformat "PARAMETER : NILAI" -> {"k":"PARAMETER","v":"NILAI"}. Baris tanpa titik dua (judul / catatan) -> {"k":"<seluruh baris>","v":""}.
- Spesifikasi item yang berlanjut ke halaman berikutnya tetap dimasukkan ke item yang sama.
- qty tanpa desimal ",00" bila nol. Jangan sertakan harga, mata uang, atau jumlah harga.
- Salin teks persis seperti tercetak (huruf besar), jangan mengarang. Bagian yang tidak terbaca tulis [?].
- pr_no biasanya di kaki halaman "PR no:". vendor = nama perusahaan di bagian "Kepada".`;
  const PROMPT_SPEC = `Foto ini berisi spesifikasi barang, Certificate of Analysis (CoA), atau laporan hasil lab.
Ekstrak setiap parameter dan nilainya. Kembalikan HANYA JSON tanpa teks lain:
{"rows":[{"k":"DENSITY @15 C, KG/L","v":"0,8665"}]}
Untuk tabel CoA: k = nama parameter (beserta metode uji/satuan bila ada), v = hasil/result. Salin persis seperti tercetak, jangan mengarang; tidak terbaca tulis [?].`;

  function parseJsonLoose(text) {
    const s = String(text || ''), a = s.indexOf('{'), z = s.lastIndexOf('}');
    if (a < 0 || z <= a) throw new HttpError(502, 'Hasil baca foto tidak bisa diproses. Coba foto ulang lebih jelas.');
    try { return JSON.parse(s.slice(a, z + 1)); } catch { throw new HttpError(502, 'Hasil baca foto tidak bisa diproses. Coba foto ulang lebih jelas.'); }
  }

  app.post('/api/ocr', requireAuth, requireRole('admin', 'petugas'), express.json({ limit: '30mb' }), wrap(async (req, res) => {
    const st = await getSettings();
    if (!st.ocr_key) throw new HttpError(400, 'Fitur baca foto belum aktif: ANTHROPIC_API_KEY belum diisi di server.');
    if (!st.ocr_available) throw new HttpError(400, 'Fitur baca foto sedang dimatikan admin.');
    const mode = req.body?.mode === 'spec' ? 'spec' : 'po';
    const imgs = Array.isArray(req.body?.images) ? req.body.images.slice(0, 6) : [];
    if (!imgs.length) throw new HttpError(400, 'Belum ada foto');
    const content = imgs.map((data) => {
      const m = String(data).match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/);
      if (!m) throw new HttpError(400, 'Format foto tidak dikenali');
      return { type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } };
    });
    content.push({ type: 'text', text: mode === 'po' ? PROMPT_PO : PROMPT_SPEC });
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 150000);
    let out;
    try {
      const r = await fetch(`${process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com'}/v1/messages`, {
        method: 'POST', signal: ctl.signal,
        headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5', max_tokens: 8000, messages: [{ role: 'user', content }] }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        console.error('[ocr]', r.status, j?.error?.message);
        throw new HttpError(502, r.status === 401 ? 'API key baca foto tidak valid' : `Layanan baca foto gagal (${r.status}). Coba lagi.`);
      }
      out = parseJsonLoose((j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join(''));
    } catch (e) {
      if (e.name === 'AbortError') throw new HttpError(504, 'Baca foto terlalu lama. Coba kirim lebih sedikit halaman.');
      throw e;
    } finally { clearTimeout(timer); }
    if (mode === 'spec') {
      return res.json({ rows: (Array.isArray(out.rows) ? out.rows : []).slice(0, 150).map((r) => ({ k: t(r.k, 200) || '', v: t(r.v, 300) || '' })).filter((r) => r.k || r.v) });
    }
    res.json({
      po_no: t(out.po_no, 40), pr_no: t(out.pr_no, 40), vendor: t(out.vendor, 150),
      items: (Array.isArray(out.items) ? out.items : []).slice(0, 100).map((i) => ({
        po_item: t(i.po_item, 10), mat_code: t(i.mat_code, 40), nama: t(i.nama, 255) || '', qty: t(i.qty, 30), uom: t(i.uom, 20),
        spec: (Array.isArray(i.spec) ? i.spec : []).slice(0, 150).map((s) => ({ k: t(s.k, 200) || '', v: t(s.v, 300) || '' })).filter((s) => s.k || s.v),
      })),
    });
  }));
};
