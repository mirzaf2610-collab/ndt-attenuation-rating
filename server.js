// QC Tracker — monitoring progres QC material
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const path = require('path');
const { pool, migrate } = require('./db');
const { countWorkdays, countPaused, statusFor, todayJakarta, GREEN_MAX, YELLOW_MAX } = require('./workdays');

const app = express();
app.set('trust proxy', 1);
const jsonSmall = express.json({ limit: '1mb' });
app.use((req, res, next) => (req.path === '/api/ocr' ? next() : jsonSmall(req, res, next))); // /api/ocr: foto, batas sendiri
app.use(cookieParser());

const COOKIE = 'qct_session';
const SESSION_DAYS = 7;
const UNIT_NAME = process.env.UNIT_NAME || 'Departemen Inspeksi Teknik II';

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// ---------- Auth ----------
async function loadUser(req) {
  const token = req.cookies[COOKIE];
  if (!token) return null;
  const [rows] = await pool.query(
    `SELECT u.id, u.username, u.name, u.badge, u.role, u.bidang, u.active
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > NOW()`, [sha256(token)]);
  const u = rows[0];
  return u && u.active ? u : null;
}

const requireAuth = wrap(async (req, res, next) => {
  const u = await loadUser(req);
  if (!u) throw new HttpError(401, 'Silakan login terlebih dahulu');
  req.user = u;
  next();
});
const requireRole = (...roles) => (req, res, next) =>
  roles.includes(req.user.role) ? next() : next(new HttpError(403, 'Akses tidak diizinkan'));

const loginAttempts = new Map(); // ip -> {count, until}
function checkRate(ip) {
  const a = loginAttempts.get(ip);
  if (a && a.until > Date.now()) throw new HttpError(429, 'Terlalu banyak percobaan login. Coba lagi 10 menit lagi.');
}
function noteFail(ip) {
  const a = loginAttempts.get(ip) || { count: 0, until: 0 };
  a.count++;
  if (a.count >= 8) { a.until = Date.now() + 10 * 60 * 1000; a.count = 0; }
  loginAttempts.set(ip, a);
}

app.post('/api/login', wrap(async (req, res) => {
  checkRate(req.ip);
  const { username, password } = req.body || {};
  const [rows] = await pool.query('SELECT * FROM users WHERE username = ? AND active = 1', [String(username || '').trim()]);
  const u = rows[0];
  if (!u || !(await bcrypt.compare(String(password || ''), u.password_hash))) {
    noteFail(req.ip);
    throw new HttpError(401, 'Username atau password salah');
  }
  loginAttempts.delete(req.ip);
  const token = crypto.randomBytes(32).toString('hex');
  await pool.query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ? DAY))',
    [sha256(token), u.id, SESSION_DAYS]);
  await pool.query('DELETE FROM sessions WHERE expires_at < NOW()');
  res.cookie(COOKIE, token, {
    httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: SESSION_DAYS * 86400000,
  });
  res.json({ ok: true });
}));

app.post('/api/logout', wrap(async (req, res) => {
  const token = req.cookies[COOKIE];
  if (token) await pool.query('DELETE FROM sessions WHERE token_hash = ?', [sha256(token)]);
  res.clearCookie(COOKIE);
  res.json({ ok: true });
}));

app.get('/api/me', requireAuth, (req, res) => {
  res.json({ user: req.user, unit: UNIT_NAME, thresholds: { green: GREEN_MAX, yellow: YELLOW_MAX } });
});

app.post('/api/me/password', requireAuth, wrap(async (req, res) => {
  const { old_password, new_password } = req.body || {};
  if (!new_password || String(new_password).length < 8) throw new HttpError(400, 'Password baru minimal 8 karakter');
  const [rows] = await pool.query('SELECT password_hash FROM users WHERE id = ?', [req.user.id]);
  if (!(await bcrypt.compare(String(old_password || ''), rows[0].password_hash)))
    throw new HttpError(400, 'Password lama salah');
  await pool.query('UPDATE users SET password_hash = ? WHERE id = ?', [await bcrypt.hash(String(new_password), 10), req.user.id]);
  res.json({ ok: true });
}));

// ---------- Helpers QC ----------
async function holidaySet() {
  const [rows] = await pool.query('SELECT tanggal FROM holidays');
  return new Set(rows.map((r) => String(r.tanggal).slice(0, 10)));
}

function decorate(item, hs) {
  if (item.hasil === 'Batal') // salah register / dibatalkan: nomor tetap terpakai, tidak dihitung di statistik
    return { ...item, hari_kerja: null, warna: 'neutral', selesai: true, batal: true, perlu_kendala: false };
  const kembali = item.hasil === 'Dikembalikan';
  if (kembali && !item.tgl_keluar)
    return { ...item, hari_kerja: null, warna: 'neutral', selesai: true, perlu_kendala: false };
  // lead time efektif = aktual - hari jeda (menunggu pihak ketiga); warna & kewajiban kendala memakai yang efektif
  const aktual = countWorkdays(item.tgl_masuk, item.tgl_keluar, hs);
  const jeda = countPaused(item.tgl_masuk, item.tgl_keluar, item.holds, hs);
  const hari = Math.max(0, aktual - jeda);
  const warna = statusFor(hari);
  const selesai = !!item.tgl_keluar;
  const open = !selesai ? (item.holds || []).find((h) => !h.selesai) : null;
  return { ...item, hari_kerja: hari, hari_aktual: aktual, hari_jeda: jeda, sedang_jeda: open ? open.jenis : null, warna_aktual: statusFor(aktual), warna, selesai,
    perlu_kendala: !selesai && warna === 'merah' && !String(item.kendala || '').trim() };
}

const JENIS_JEDA = { POK: 'Analisa Lab', NDT: 'Analisa komposisi material', VALVE: 'Pengetesan valve', MOTOR: 'Pengetesan motor listrik', COMM: 'Menunggu commissioning', LAIN: 'Pihak ketiga lainnya' };
async function getHolds(ids) {
  const map = {};
  if (!ids.length) return map;
  const [rows] = await pool.query(
    `SELECT h.id, h.item_id, h.jenis, h.keterangan, h.no_pok, h.hasil, h.pok_id, h.pok_own, DATE_FORMAT(h.mulai, '%Y-%m-%d') AS mulai, DATE_FORMAT(h.selesai, '%Y-%m-%d') AS selesai, u.name AS oleh
       FROM qc_holds h LEFT JOIN users u ON u.id = h.created_by WHERE h.item_id IN (?) ORDER BY h.mulai, h.id`, [ids]);
  for (const r of rows) (map[r.item_id] ||= []).push(r);
  return map;
}

const ITEM_FIELDS = ['jenis', 'no_qc', 'no_gr', 'po_no', 'no_pr', 'vendor', 'lokasi', 'bidang', 'petugas_id',
  'tgl_masuk', 'tgl_m', 'tgl_keluar', 'tgl_barang', 'penyerahan', 'hasil', 'pok', 'kendala', 'catatan'];
const PETUGAS_FIELDS = ['kendala', 'catatan'];
const HASIL = ['Terima', 'Terima Sebagian', 'Tolak', 'Dikembalikan', 'Batal'];
const HASIL_ITEM = ['Terima', 'Terima Sebagian', 'Tolak'];
const TANPA_G = ['Dikembalikan', 'Batal'];
const PENYERAHAN = ['Final', 'Partial'];
const JENIS = ['WH', 'DC'];
const BIDANG = ['Non Rotating', 'Rotating', 'Listrik', 'Instrumen', 'Chemical', 'Karung'];
const userBidang = (u) => String((u && u.bidang) || '').split(',').map((x) => x.trim()).filter(Boolean);
const BIDANG_BEBAS = 'Karung'; // QC karung boleh ditangani petugas siapa saja
const KARUNG_RE = /karung|sack|kantong/i;
const isDate = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
};
const isInputter = (u) => u.role === 'admin' || u.role === 'tu';

function normBidang(v) {
  const s = String(v || '').toLowerCase();
  if (!s.trim()) return null;
  if (/listrik|elect/.test(s) && !/instr/.test(s)) return 'Listrik';
  if (/instr/.test(s)) return 'Instrumen';
  if (/stat|non[\s\-_]*rot|^nr$|^non[\s\-]*r$/.test(s)) return 'Non Rotating';
  if (/rotat|rotary/.test(s)) return 'Rotating';
  if (/karung|sack|kantong/.test(s) && !/chem/.test(s)) return 'Karung';
  if (/chem|kimia|oli|lube|grease|solar|benang|pelumas/.test(s)) return 'Chemical';
  return String(v).trim();
}
function normHasil(v) {
  const s = String(v || '').toLowerCase().trim();
  if (!s) return null;
  if (/batal|cancel|void|salah\s*(register|nomor|penomoran|input)/.test(s)) return 'Batal';
  if (/kembali/.test(s)) return 'Dikembalikan';
  if (/sebagian|parsial/.test(s)) return 'Terima Sebagian';
  if (/tolak|^to$|reject/.test(s)) return 'Tolak';
  if (/terima|^te$|accept|^ok$/.test(s)) return 'Terima';
  return String(v).trim();
}
const pick = (list, v) => (v ? list.find((x) => x.toLowerCase() === String(v).trim().toLowerCase()) || String(v).trim() : null);

function cleanItem(body, fields = ITEM_FIELDS) {
  const out = {};
  for (const f of fields) {
    if (body[f] === undefined) continue;
    let v = body[f];
    if (typeof v === 'number' && f !== 'petugas_id') v = String(v);
    if (typeof v === 'string') v = v.trim();
    out[f] = v === '' ? null : v;
  }
  if (out.petugas_id != null) out.petugas_id = Number(out.petugas_id) || null;
  if ('bidang' in out) out.bidang = normBidang(out.bidang);
  if ('hasil' in out) out.hasil = normHasil(out.hasil);
  if ('penyerahan' in out) out.penyerahan = pick(PENYERAHAN, out.penyerahan);
  if ('jenis' in out) out.jenis = out.jenis ? (/dc|direct/i.test(out.jenis) ? 'DC' : 'WH') : 'WH';
  return out;
}

function normHasilItem(v) {
  const s = String(v ?? '').toLowerCase().trim();
  if (!s) return null;
  if (/sebagian|parsial/.test(s)) return 'Terima Sebagian';
  if (/tolak|reject/.test(s)) return 'Tolak';
  if (/terima|accept|ok/.test(s)) return 'Terima';
  return String(v).trim();
}
const num = (v) => { if (v == null || v === '') return null; const n = Number(String(v).replace(/\./g, '').replace(',', '.')); return Number.isFinite(n) ? n : NaN; };
// Aturan hasil per item:
//  - qty diterima + qty ditolak = qty item (bila qty berupa angka)
//  - item "Terima Sebagian" wajib punya qty diterima > 0 dan qty ditolak > 0
//  - TE/TO QC dihitung otomatis: semua Terima -> Terima, semua Tolak -> Tolak, campuran -> Terima Sebagian
function resolveLines(lines) {
  lines.forEach((l, n) => {
    const label = `Item-${n + 1}`;
    if (l.hasil && !HASIL_ITEM.includes(l.hasil)) throw new HttpError(400, `${label}: hasil "${l.hasil}" tidak dikenali (Terima, Terima Sebagian, Tolak)`);
    const q = num(l.qty); let t = num(l.qty_terima); let r = num(l.qty_tolak);
    if ([t, r].some((x) => Number.isNaN(x) || (x != null && x < 0))) throw new HttpError(400, `${label}: jumlah diterima/ditolak harus angka ≥ 0`);
    if (l.hasil === 'Terima' && t == null && r == null && q != null && !Number.isNaN(q)) { t = q; r = 0; }
    if (l.hasil === 'Tolak' && t == null && r == null && q != null && !Number.isNaN(q)) { t = 0; r = q; }
    if (t != null && r == null && q != null && !Number.isNaN(q)) r = q - t;
    if (r != null && t == null && q != null && !Number.isNaN(q)) t = q - r;
    if (t != null && r != null) {
      if (q != null && !Number.isNaN(q) && t + r !== q) throw new HttpError(400, `${label}: diterima ${t} + ditolak ${r} ≠ qty ${q}`);
      if (t < 0 || r < 0) throw new HttpError(400, `${label}: jumlah diterima/ditolak melebihi qty`);
      if (!l.hasil || l.hasil === 'Terima Sebagian') l.hasil = t > 0 && r > 0 ? 'Terima Sebagian' : r > 0 ? 'Tolak' : 'Terima';
      if (l.hasil === 'Terima' && r > 0) throw new HttpError(400, `${label}: hasil Terima tetapi ada ${r} ditolak`);
      if (l.hasil === 'Tolak' && t > 0) throw new HttpError(400, `${label}: hasil Tolak tetapi ada ${t} diterima`);
    }
    if (l.hasil === 'Terima Sebagian' && !(t > 0 && r > 0)) throw new HttpError(400, `${label}: Terima Sebagian wajib diisi jumlah diterima dan ditolak`);
    l.qty_terima = t == null ? null : String(t);
    l.qty_tolak = r == null ? null : String(r);
  });
  const hs = lines.map((l) => l.hasil).filter(Boolean);
  if (!hs.length) return null;
  if (hs.length < lines.length) return 'partial-incomplete';
  if (hs.every((h) => h === 'Terima')) return 'Terima';
  if (hs.every((h) => h === 'Tolak')) return 'Tolak';
  return 'Terima Sebagian';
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
function kesimpulanQC(lines) { return lines.some((l) => l.hasil) ? ringkasHasil(lines) : ''; }

function cleanLines(lines) {
  if (!Array.isArray(lines)) return null;
  return lines
    .map((l) => ({
      mat_code: String(l.mat_code ?? '').trim() || null,
      nama_barang: String(l.nama_barang ?? '').trim(),
      qty: String(l.qty ?? '').trim() || null,
      uom: String(l.uom ?? '').trim() || null,
      hasil: normHasilItem(l.hasil),
      qty_terima: String(l.qty_terima ?? '').trim() || null,
      qty_tolak: String(l.qty_tolak ?? '').trim() || null,
    }))
    .filter((l) => l.nama_barang)
    .slice(0, 200);
}

async function validateItem(item, lines, hs, { skipKendala = false, lenient = false } = {}) {
  if (!lines || !lines.length) throw new HttpError(400, 'Minimal satu nama barang wajib diisi');
  // hasil per item menentukan TE/TO QC
  const auto = resolveLines(lines);
  if (auto === 'partial-incomplete') throw new HttpError(400, 'Hasil per item baru sebagian diisi. Lengkapi hasil semua item, atau kosongkan semuanya.');
  if (auto && !TANPA_G.includes(item.hasil)) item.hasil = auto;
  if (item.hasil === 'Terima Sebagian' && !auto) throw new HttpError(400, 'TE/TO "Terima Sebagian": isi hasil per item pada Rincian barang (mana yang diterima/ditolak dan jumlahnya).');
  if (lines.some((l) => l.nama_barang.length > 255)) throw new HttpError(400, 'Nama barang terlalu panjang (maks. 255 karakter)');
  if (!JENIS.includes(item.jenis || 'WH')) throw new HttpError(400, 'Jenis harus WH atau DC');
  if (!isDate(item.tgl_masuk)) throw new HttpError(400, item.tgl_masuk ? `Isi kolom P "${item.tgl_masuk}" bukan tanggal` : 'Tanggal P (dokumen masuk QC) wajib diisi');
  if (item.bidang != null && !BIDANG.includes(item.bidang)) throw new HttpError(400, `Bidang harus salah satu: ${BIDANG.join(', ')}`);
  for (const [f, label] of [['tgl_m', 'M'], ['tgl_keluar', 'G']]) {
    if (item[f] == null) continue;
    if (!isDate(item[f])) throw new HttpError(400, `Isi kolom ${label} "${item[f]}" bukan tanggal`);
    if (item[f] < item.tgl_masuk) throw new HttpError(400, `Tanggal ${label} (${item[f]}) tidak boleh sebelum tanggal P (${item.tgl_masuk})`);
    if (item[f] > todayJakarta()) throw new HttpError(400, `Tanggal ${label} tidak boleh melebihi hari ini`);
  }
  if (item.tgl_masuk > todayJakarta()) throw new HttpError(400, 'Tanggal P tidak boleh melebihi hari ini');
  if (item.tgl_barang != null) {
    if (!isDate(item.tgl_barang)) throw new HttpError(400, `Tanggal penerimaan barang "${item.tgl_barang}" bukan tanggal`);
    if (item.tgl_barang > todayJakarta()) throw new HttpError(400, 'Tanggal penerimaan barang tidak boleh melebihi hari ini');
  }
  if (item.penyerahan != null && !PENYERAHAN.includes(item.penyerahan)) throw new HttpError(400, 'Penyerahan harus Final atau Partial');
  if (item.hasil != null && !HASIL.includes(item.hasil)) throw new HttpError(400, `TE/TO "${item.hasil}" tidak dikenali (harus Terima, Terima Sebagian, Tolak, Dikembalikan, atau Batal)`);
  if (lenient) return;
  if (item.tgl_keluar && !item.hasil) throw new HttpError(400, 'TE/TO wajib diisi bila tanggal G sudah diisi');
  if (item.hasil === 'Batal' && !String(item.catatan || '').trim()) throw new HttpError(400, 'Isi Keterangan alasan batal, mis. "Salah register, pindah ke Non Rotating QC 289"');
  if (item.hasil && !TANPA_G.includes(item.hasil) && !item.tgl_keluar) throw new HttpError(400, `TE/TO sudah ${item.hasil}${auto ? ' (dari hasil per item)' : ''} – isi tanggal G (kembali ke gudang) untuk menutup QC`);
  if (!skipKendala && item.tgl_keluar && !TANPA_G.includes(item.hasil)) {
    const hari = countWorkdays(item.tgl_masuk, item.tgl_keluar, hs);
    if (statusFor(hari) === 'merah' && !String(item.kendala || '').trim())
      throw new HttpError(400, `Lead time ${hari} hari kerja (merah). Kendala keterlambatan wajib diisi sebelum QC ditutup.`);
  }
}

async function getLines(ids) {
  if (!ids.length) return {};
  const [rows] = await pool.query('SELECT item_id, mat_code, nama_barang, qty, uom, hasil, qty_terima, qty_tolak FROM qc_lines WHERE item_id IN (?) ORDER BY item_id, urut, id', [ids]);
  const out = {};
  for (const r of rows) (out[r.item_id] || (out[r.item_id] = [])).push({ mat_code: r.mat_code, nama_barang: r.nama_barang, qty: r.qty, uom: r.uom, hasil: r.hasil, qty_terima: r.qty_terima, qty_tolak: r.qty_tolak });
  return out;
}

async function getItem(id) {
  const [rows] = await pool.query(
    `SELECT q.*, u.name AS petugas_nama, u.badge AS petugas_badge, r.status AS lap_status, r.rekomendasi AS lap_rekomendasi FROM qc_items q LEFT JOIN users u ON u.id = q.petugas_id LEFT JOIN qc_reports r ON r.item_id = q.id WHERE q.id = ?`, [id]);
  if (!rows[0]) throw new HttpError(404, 'Data QC tidak ditemukan');
  rows[0].lines = (await getLines([rows[0].id]))[rows[0].id] || [];
  rows[0].holds = (await getHolds([rows[0].id]))[rows[0].id] || [];
  await attachPok(rows);
  return rows[0];
}

function canUpdateProgress(user, item) {
  if (isInputter(user)) return true;
  if (user.role === 'petugas') return item.bidang === BIDANG_BEBAS || item.petugas_id === user.id || userBidang(user).includes(item.bidang);
  return false;
}

async function petugasForBidang(bidang) {
  if (!bidang || bidang === BIDANG_BEBAS) return null;
  const [r] = await pool.query("SELECT id FROM users WHERE active = 1 AND role IN ('petugas','admin') AND FIND_IN_SET(?, bidang) ORDER BY (role = 'petugas') DESC, id LIMIT 1", [bidang]);
  return r[0] ? r[0].id : null;
}

function summaryFromLines(lines) {
  const f = lines[0];
  return { material: f.nama_barang, mat_code: f.mat_code, qty: f.qty, uom: f.uom };
}

async function saveLines(conn, itemId, lines) {
  await conn.query('DELETE FROM qc_lines WHERE item_id = ?', [itemId]);
  if (lines.length)
    await conn.query('INSERT INTO qc_lines (item_id, urut, mat_code, nama_barang, qty, uom, hasil, qty_terima, qty_tolak) VALUES ?',
      [lines.map((l, n) => [itemId, n, l.mat_code, l.nama_barang, l.qty, l.uom, l.hasil || null, l.qty_terima || null, l.qty_tolak || null])]);
}

async function insertItem(item, lines, userId) {
  if (item.petugas_id == null) item.petugas_id = await petugasForBidang(item.bidang);
  const row = { ...item, ...summaryFromLines(lines), created_by: userId };
  if (!row.jenis) row.jenis = 'WH';
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const cols = Object.keys(row);
    const [r] = await conn.query(`INSERT INTO qc_items (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, cols.map((c) => row[c]));
    await saveLines(conn, r.insertId, lines);
    if (row.kendala) await conn.query('INSERT INTO qc_progress (item_id, user_id, isi) VALUES (?, ?, ?)', [r.insertId, userId, row.kendala]);
    await conn.commit();
    await syncPokProgress(r.insertId, userId);
    return r.insertId;
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
}

async function addProgress(itemId, userId, isi) {
  await pool.query('INSERT INTO qc_progress (item_id, user_id, isi) VALUES (?, ?, ?)', [itemId, userId, isi]);
}

// ---------- Penomoran QC otomatis: urut per bidang + jenis (WH/DC) + tahun P ----------
async function nextNoQc(bidang, jenis, tahun, conn = pool) {
  const [[r]] = await conn.query(
    `SELECT MAX(CAST(no_qc AS UNSIGNED)) AS mx FROM qc_items
      WHERE bidang = ? AND jenis = ? AND YEAR(tgl_masuk) = ? AND no_qc REGEXP '^[0-9]+$'`, [bidang, jenis || 'WH', Number(tahun)]);
  return String((r.mx || 0) + 1);
}
async function noQcDipakai(item, exceptId = 0) {
  if (!item.no_qc || !item.bidang || !isDate(item.tgl_masuk)) return false;
  const [r] = await pool.query(
    `SELECT id FROM qc_items WHERE no_qc = ? AND bidang = ? AND jenis = ? AND YEAR(tgl_masuk) = YEAR(?) AND id <> ? LIMIT 1`,
    [item.no_qc, item.bidang, item.jenis || 'WH', item.tgl_masuk, exceptId]);
  return r.length > 0;
}
app.get('/api/next-no-qc', requireAuth, wrap(async (req, res) => {
  const bidang = normBidang(req.query.bidang);
  if (!BIDANG.includes(bidang)) throw new HttpError(400, 'Pilih bidang terlebih dahulu');
  const jenis = req.query.jenis === 'DC' ? 'DC' : 'WH';
  const tahun = /^\d{4}$/.test(req.query.tahun || '') ? req.query.tahun : todayJakarta().slice(0, 4);
  res.json({ no_qc: await nextNoQc(bidang, jenis, tahun), bidang, jenis, tahun });
}));

// ---------- API QC ----------
app.get('/api/meta', requireAuth, (req, res) => res.json({ bidang: BIDANG, jeda: JENIS_JEDA, hasil: HASIL, penyerahan: PENYERAHAN, jenis: JENIS, pok_bidang: ['Chemical', 'Karung'], pok_status: ['Dikirim ke Lab', 'Hasil keluar', 'Batal'], pok_hasil: ['Memenuhi spesifikasi', 'Tidak memenuhi spesifikasi'] }));

app.get('/api/petugas', requireAuth, wrap(async (req, res) => {
  const [rows] = await pool.query(`SELECT id, name, badge, bidang FROM users WHERE active = 1 AND (role = 'petugas' OR (role = 'admin' AND bidang IS NOT NULL)) ORDER BY name`);
  res.json(rows);
}));

async function queryItems(qs) {
  const where = [];
  const args = [];
  if (qs.status === 'open') where.push("q.tgl_keluar IS NULL AND (q.hasil IS NULL OR q.hasil NOT IN ('Dikembalikan','Batal'))");
  if (qs.status === 'selesai') where.push("(q.tgl_keluar IS NOT NULL OR q.hasil = 'Dikembalikan') AND (q.hasil IS NULL OR q.hasil <> 'Batal')");
  if (qs.status === 'batal') where.push("q.hasil = 'Batal'");
  else if (qs.batal !== 'include') where.push("(q.hasil IS NULL OR q.hasil <> 'Batal')");
  if (qs.petugas) { where.push('q.petugas_id = ?'); args.push(Number(qs.petugas)); }
  if (qs.bidang) { where.push('q.bidang = ?'); args.push(qs.bidang); }
  if (qs.jenis && JENIS.includes(qs.jenis)) { where.push('q.jenis = ?'); args.push(qs.jenis); }
  if (qs.dari && isDate(qs.dari)) { where.push('q.tgl_masuk >= ?'); args.push(qs.dari); }
  if (qs.sampai && isDate(qs.sampai)) { where.push('q.tgl_masuk <= ?'); args.push(qs.sampai); }
  if (qs.q) {
    const like = `%${qs.q}%`;
    where.push(`(q.no_qc LIKE ? OR q.po_no LIKE ? OR q.no_gr LIKE ? OR q.no_pr LIKE ? OR q.vendor LIKE ? OR q.pok LIKE ?
      OR EXISTS (SELECT 1 FROM qc_lines l WHERE l.item_id = q.id AND (l.nama_barang LIKE ? OR l.mat_code LIKE ?))
      OR EXISTS (SELECT 1 FROM pok p WHERE p.po_no = q.po_no AND p.no_pok LIKE ?))`);
    args.push(like, like, like, like, like, like, like, like, like);
  }
  const [rows] = await pool.query(
    `SELECT q.*, u.name AS petugas_nama, r.status AS lap_status, r.rekomendasi AS lap_rekomendasi,
            (SELECT MAX(p.created_at) FROM qc_progress p WHERE p.item_id = q.id) AS update_terakhir
       FROM qc_items q LEFT JOIN users u ON u.id = q.petugas_id LEFT JOIN qc_reports r ON r.item_id = q.id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY (q.tgl_keluar IS NULL AND (q.hasil IS NULL OR q.hasil NOT IN ('Dikembalikan','Batal'))) DESC, q.tgl_masuk ASC, q.id ASC LIMIT 5000`, args);
  const hs = await holidaySet();
  const holds = await getHolds(rows.map((r) => r.id));
  for (const r of rows) r.holds = holds[r.id] || [];
  let items = rows.map((r) => decorate(r, hs));
  if (qs.warna) items = items.filter((i) => i.warna === qs.warna);
  if (qs.kendala === 'kosong') items = items.filter((i) => i.perlu_kendala);
  if (qs.with_lines !== '0') {
    const lines = await getLines(items.map((i) => i.id));
    for (const i of items) i.lines = lines[i.id] || [];
  }
  await attachPok(items);
  return items;
}

app.get('/api/items', requireAuth, wrap(async (req, res) => {
  res.json(await queryItems(req.query));
}));

app.get('/api/items/:id', requireAuth, wrap(async (req, res) => {
  const it = await getItem(req.params.id);
  const [[u]] = await pool.query('SELECT MAX(created_at) AS t FROM qc_progress WHERE item_id = ?', [it.id]);
  res.json(decorate({ ...it, update_terakhir: u.t }, await holidaySet()));
}));

app.post('/api/items', requireAuth, requireRole('admin', 'tu'), wrap(async (req, res) => {
  const body = req.body || {};
  const item = cleanItem(body);
  const lines = cleanLines(body.lines) || [];
  const hs = await holidaySet();
  await validateItem(item, lines, hs);
  if (!item.bidang) throw new HttpError(400, 'Bidang wajib dipilih (dipakai untuk penomoran QC)');
  // kunci singkat agar dua TU yang menyimpan bersamaan tidak mendapat nomor yang sama
  const [[lk]] = await pool.query("SELECT GET_LOCK('qc_no', 10) AS ok");
  if (!lk.ok) throw new HttpError(503, 'Server sibuk, coba simpan lagi');
  try {
    if (!item.no_qc) item.no_qc = await nextNoQc(item.bidang, item.jenis, item.tgl_masuk.slice(0, 4));
    else if (await noQcDipakai(item)) throw new HttpError(400, `No. QC ${item.no_qc} sudah dipakai di bidang ${item.bidang} (${item.jenis || 'WH'} ${item.tgl_masuk.slice(0, 4)}). Kosongkan No. QC agar diisi otomatis.`);
    const id = await insertItem(item, lines, req.user.id);
    res.status(201).json(decorate(await getItem(id), hs));
  } finally { await pool.query("SELECT RELEASE_LOCK('qc_no')"); }
}));

// Impor massal dari Excel TU (baris sudah dikelompokkan per QC di browser)
app.post('/api/items/import', requireAuth, requireRole('admin', 'tu'), wrap(async (req, res) => {
  const rows = Array.isArray(req.body && req.body.rows) ? req.body.rows : [];
  if (!rows.length) throw new HttpError(400, 'Tidak ada data untuk diimpor');
  if (rows.length > 3000) throw new HttpError(400, 'Maksimal 3000 QC per impor');
  const hs = await holidaySet();
  const [pv] = await pool.query("SELECT id FROM users WHERE active = 1 AND role IN ('petugas','admin')");
  const validPetugas = new Set(pv.map((u) => u.id));
  const errors = []; const warnings = []; let ok = 0; let skipped = 0;
  for (let n = 0; n < rows.length; n++) {
    const src = rows[n] || {};
    try {
      const item = cleanItem(src);
      if (item.petugas_id && !validPetugas.has(item.petugas_id)) delete item.petugas_id;
      const lines = cleanLines(src.lines) || [];
      // QC yang sudah ada di aplikasi dilewati (tidak dobel)
      if (item.no_qc && isDate(item.tgl_masuk)) {
        const [dup] = await pool.query(
          `SELECT id FROM qc_items WHERE no_qc = ? AND jenis = ? AND (bidang <=> ?) AND YEAR(tgl_masuk) = YEAR(?) LIMIT 1`,
          [item.no_qc, item.jenis || 'WH', item.bidang, item.tgl_masuk]);
        if (dup.length) { skipped++; continue; }
      }
      // Data lama TU: perbaiki yang bisa diperbaiki, catat sebagai peringatan, jangan ditolak
      const warn = [];
      const note = (t) => { item.catatan = [item.catatan, t].filter(Boolean).join(' | '); };
      if (item.hasil && !HASIL.includes(item.hasil)) {
        warn.push(`TE/TO "${item.hasil}" tidak dikenali → dikosongkan, isi asli dipindah ke Keterangan`);
        note(`TE/TO asli: ${item.hasil}`); item.hasil = null;
      }
      if (item.tgl_m && !isDate(item.tgl_m)) {
        warn.push(`isi kolom M "${item.tgl_m}" bukan tanggal → M dikosongkan, isi asli dipindah ke Keterangan`);
        note(`M asli: ${item.tgl_m}`); item.tgl_m = null;
      }
      if (isDate(item.tgl_m) && isDate(item.tgl_masuk) && item.tgl_m < item.tgl_masuk) {
        warn.push(`tanggal M (${item.tgl_m}) sebelum P (${item.tgl_masuk}) → M dikosongkan, tanggal asli dipindah ke Keterangan`);
        note(`M asli: ${item.tgl_m}`); item.tgl_m = null;
      }
      if (item.tgl_keluar && !item.hasil) warn.push('G terisi tetapi TE/TO kosong → TE/TO perlu dilengkapi');
      await validateItem(item, lines, hs, { skipKendala: true, lenient: true });
      await insertItem(item, lines, req.user.id);
      ok++;
      if (warn.length) warnings.push({ baris: src.__baris || n + 1, qc: src.no_qc || '', pesan: warn.join('; ') });
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      errors.push({ baris: src.__baris || n + 1, qc: src.no_qc || '', pesan: e.message });
    }
  }
  res.json({ ok, skipped, errors, warnings });
}));

app.put('/api/items/:id', requireAuth, requireRole('admin', 'tu', 'petugas'), wrap(async (req, res) => {
  const current = await getItem(req.params.id);
  if (!canUpdateProgress(req.user, current)) throw new HttpError(403, 'QC ini bukan bidang Anda');
  const body = req.body || {};
  const inputter = isInputter(req.user);
  const changes = cleanItem(body, inputter ? ITEM_FIELDS : PETUGAS_FIELDS);
  const newLines = inputter ? cleanLines(body.lines) : null;
  const lines = newLines || current.lines;
  const merged = { ...current, ...changes };
  const hs = await holidaySet();
  await validateItem(merged, lines, hs);
  if (inputter && merged.hasil !== (current.hasil || null) && (merged.hasil || current.hasil)) changes.hasil = merged.hasil; // TE/TO otomatis dari hasil per item
  if (['no_qc', 'bidang', 'jenis', 'tgl_masuk'].some((k) => k in changes && String(changes[k] ?? '') !== String(current[k] ?? '').slice(0, 10)) && await noQcDipakai(merged, current.id))
    throw new HttpError(400, `No. QC ${merged.no_qc} sudah dipakai di bidang ${merged.bidang} (${merged.jenis || 'WH'}).`);
  if (newLines) Object.assign(changes, summaryFromLines(newLines));
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const cols = Object.keys(changes);
    if (cols.length)
      await conn.query(`UPDATE qc_items SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...cols.map((c) => changes[c]), current.id]);
    if (newLines) await saveLines(conn, current.id, newLines);
    if (changes.kendala && changes.kendala !== (current.kendala || ''))
      await conn.query('INSERT INTO qc_progress (item_id, user_id, isi) VALUES (?, ?, ?)', [current.id, req.user.id, changes.kendala]);
    await conn.commit();
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
  if (['po_no', 'no_qc', 'bidang'].some((k) => k in changes)) await syncPokProgress(current.id, req.user.id);
  // QC ditutup: jeda yang masih berjalan otomatis berakhir di tanggal G
  if (changes.tgl_keluar) await pool.query('UPDATE qc_holds SET selesai = GREATEST(mulai, ?) WHERE item_id = ? AND selesai IS NULL', [changes.tgl_keluar, current.id]);
  res.json(decorate(await getItem(current.id), hs));
}));

// ---------- Jeda lead time (menunggu pihak ketiga) ----------
async function holdTarget(req) {
  const it = await getItem(req.params.id);
  if (!canUpdateProgress(req.user, it)) throw new HttpError(403, 'QC ini bukan bidang Anda');
  if (it.hasil === 'Batal') throw new HttpError(400, 'QC ini berstatus Batal');
  return it;
}
function cleanHold(b, it) {
  const out = {};
  if ('jenis' in b) { if (!JENIS_JEDA[b.jenis]) throw new HttpError(400, 'Jenis jeda tidak dikenal'); out.jenis = b.jenis; }
  if ('keterangan' in b) out.keterangan = String(b.keterangan || '').trim().slice(0, 255) || null;
  if ('no_pok' in b) out.no_pok = String(b.no_pok || '').trim().slice(0, 40) || null;
  if ('hasil' in b) out.hasil = String(b.hasil || '').trim().slice(0, 150) || null;
  for (const k of ['mulai', 'selesai']) if (k in b) {
    const v = b[k] ? String(b[k]).slice(0, 10) : null;
    if (v && !isDate(v)) throw new HttpError(400, `Tanggal ${k} tidak valid`);
    if (v && v > todayJakarta()) throw new HttpError(400, `Tanggal ${k} tidak boleh setelah hari ini`);
    if (v && it.tgl_keluar && v > String(it.tgl_keluar).slice(0, 10)) throw new HttpError(400, `Tanggal ${k} tidak boleh setelah tanggal G`);
    out[k] = v;
  }
  return out;
}
const jedaText = (h) => `${JENIS_JEDA[h.jenis]}${h.no_pok ? ' (POK ' + h.no_pok + ')' : ''}${h.keterangan ? ' – ' + h.keterangan : ''}`;
// jeda Lab POK sekaligus menjadi catatan POK (tabel pok) supaya tetap tersambung ke QC/laporan
// update jeda = update kendala QC (kolom "Kendala / progres terakhir"), selama QC belum ditutup
const tglId = (d) => { const [y, m, dd] = String(d).split('-'); return `${+dd} ${['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'][+m - 1]} ${y}`; };
async function kendalaJeda(itemId, deletedId = null) {
  const it = await getItem(itemId);
  if (it.tgl_keluar) return;
  const hs = it.holds;
  const open = hs.filter((h) => !h.selesai);
  let txt;
  if (open.length) txt = open.map((h) => `${h.jenis === 'COMM' ? '' : 'Menunggu '}${jedaText(h)} sejak ${tglId(h.mulai)}`).join('; ');
  else if (hs.length) {
    const last = [...hs].sort((a, b) => (a.selesai < b.selesai ? -1 : 1)).pop();
    txt = `${jedaText(last)}: hasil keluar ${tglId(last.selesai)}${last.hasil ? ' – ' + last.hasil : ''}`;
  } else if (deletedId) txt = null; else return;
  // jangan timpa kendala yang ditulis manual bila jeda dihapus dan tidak ada jeda lain
  if (txt == null) { if (/^(Menunggu |Lab |Analisa |Pengetesan |Pihak ketiga )/.test(String(it.kendala || ''))) await pool.query('UPDATE qc_items SET kendala = NULL WHERE id = ?', [itemId]); return; }
  await pool.query('UPDATE qc_items SET kendala = ? WHERE id = ?', [txt.slice(0, 1000), itemId]);
}
async function simpanPok(h, it, userId) {
  const vals = [h.no_pok, h.mulai, String(it.po_no || '-').trim(), it.no_qc ? String(it.no_qc).trim() : null,
    (h.keterangan || it.material || '').slice(0, 255) || null, h.selesai ? 'Hasil keluar' : 'Dikirim ke Lab', h.selesai || null, h.hasil ? h.hasil.slice(0, 30) : null];
  if (h.pok_id) {
    await pool.query('UPDATE pok SET no_pok = ?, tanggal = ?, po_no = ?, no_qc = ?, sampel = ?, status = ?, tgl_hasil = ?, hasil = ? WHERE id = ?', [...vals, h.pok_id]);
    return h.pok_id;
  }
  const [r] = await pool.query("INSERT INTO pok (no_pok, tanggal, po_no, no_qc, sampel, status, tgl_hasil, hasil, lab, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Lab', ?)", [...vals, userId]);
  return r.insertId;
}

app.post('/api/items/:id/holds', requireAuth, requireRole('admin', 'tu', 'petugas'), wrap(async (req, res) => {
  const it = await holdTarget(req);
  const body = { jenis: 'LAIN', mulai: todayJakarta(), ...(req.body || {}) };
  // POK lama (dari menu POK) dijadikan jeda
  let fromPok = null;
  if (body.from_pok) {
    fromPok = (it.pok_link || []).find((p) => p.id === Number(body.from_pok));
    if (!fromPok) throw new HttpError(404, 'POK tidak ditemukan untuk QC ini');
    if (it.holds.some((x) => x.pok_id === fromPok.id)) throw new HttpError(400, `POK ${fromPok.no_pok} sudah tercatat sebagai jeda`);
    Object.assign(body, { jenis: 'POK', no_pok: fromPok.no_pok, mulai: fromPok.tanggal, selesai: fromPok.tgl_hasil || null, hasil: fromPok.hasil || null });
    if (body.selesai && it.tgl_keluar && body.selesai > String(it.tgl_keluar).slice(0, 10)) body.selesai = String(it.tgl_keluar).slice(0, 10);
  }
  const h = cleanHold(body, it);
  if (!h.mulai) throw new HttpError(400, 'Tanggal mulai jeda wajib diisi');
  if (h.jenis === 'POK' && !h.no_pok) throw new HttpError(400, 'Nomor POK wajib diisi');
  if (h.jenis === 'POK' && !fromPok && it.holds.some((x) => x.no_pok === h.no_pok)) throw new HttpError(400, `POK ${h.no_pok} sudah tercatat`);
  if (h.selesai && h.selesai < h.mulai) throw new HttpError(400, 'Tanggal selesai jeda tidak boleh sebelum tanggal mulai');
  if (!h.selesai && it.holds.some((x) => !x.selesai)) throw new HttpError(400, 'Masih ada jeda yang berjalan. Selesaikan dulu sebelum memulai jeda baru.');
  let pokId = null, own = 0;
  if (fromPok) pokId = fromPok.id;
  else if (h.jenis === 'POK') { pokId = await simpanPok(h, it, req.user.id); own = 1; }
  await pool.query('INSERT INTO qc_holds (item_id, jenis, keterangan, no_pok, hasil, mulai, selesai, pok_id, pok_own, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [it.id, h.jenis, h.keterangan || null, h.no_pok || null, h.hasil || null, h.mulai, h.selesai || null, pokId, own, req.user.id]);
  await pool.query('INSERT INTO qc_progress (item_id, user_id, isi) VALUES (?, ?, ?)',
    [it.id, req.user.id, `Lead time dijeda (${jedaText(h)}) mulai ${h.mulai}${h.selesai ? ` s.d. ${h.selesai}` : ''}`]);
  await kendalaJeda(it.id);
  res.status(201).json(decorate(await getItem(it.id), await holidaySet()));
}));

app.put('/api/items/:id/holds/:hid', requireAuth, requireRole('admin', 'tu', 'petugas'), wrap(async (req, res) => {
  const it = await holdTarget(req);
  const cur = it.holds.find((x) => x.id === Number(req.params.hid));
  if (!cur) throw new HttpError(404, 'Data jeda tidak ditemukan');
  const ch = cleanHold(req.body || {}, it);
  const m = { ...cur, ...ch };
  if (!m.mulai) throw new HttpError(400, 'Tanggal mulai jeda wajib diisi');
  if (m.selesai && m.selesai < m.mulai) throw new HttpError(400, 'Tanggal selesai jeda tidak boleh sebelum tanggal mulai');
  if (!m.selesai && it.holds.some((x) => !x.selesai && x.id !== cur.id)) throw new HttpError(400, 'Masih ada jeda lain yang berjalan');
  if (m.jenis === 'POK' && !m.no_pok) throw new HttpError(400, 'Nomor POK wajib diisi');
  if (m.jenis === 'POK') { m.pok_id = await simpanPok(m, it, req.user.id); if (!cur.pok_id) m.pok_own = 1; }
  await pool.query('UPDATE qc_holds SET jenis = ?, keterangan = ?, no_pok = ?, hasil = ?, mulai = ?, selesai = ?, pok_id = ?, pok_own = ? WHERE id = ?',
    [m.jenis, m.keterangan || null, m.no_pok || null, m.hasil || null, m.mulai, m.selesai || null, m.pok_id || null, m.pok_own || 0, cur.id]);
  if (cur.selesai && (cur.mulai !== m.mulai || cur.selesai !== (m.selesai || null)))
    await pool.query('INSERT INTO qc_progress (item_id, user_id, isi) VALUES (?, ?, ?)',
      [it.id, req.user.id, `Data jeda diubah (${jedaText(m)}): mulai ${m.mulai}, hasil keluar ${m.selesai || 'belum'}`]);
  await kendalaJeda(it.id);
  if (!cur.selesai && m.selesai) {
    const n = countPaused(m.mulai, m.selesai, [m], await holidaySet());
    await pool.query('INSERT INTO qc_progress (item_id, user_id, isi) VALUES (?, ?, ?)',
      [it.id, req.user.id, `Jeda selesai (${jedaText(m)}): hasil keluar ${m.selesai}${m.hasil ? ' – ' + m.hasil : ''}, ${n} hari kerja tidak dihitung lead time`]);
  }
  res.json(decorate(await getItem(it.id), await holidaySet()));
}));

app.delete('/api/items/:id/holds/:hid', requireAuth, requireRole('admin', 'tu', 'petugas'), wrap(async (req, res) => {
  const it = await holdTarget(req);
  const cur = it.holds.find((x) => x.id === Number(req.params.hid));
  if (!cur) throw new HttpError(404, 'Data jeda tidak ditemukan');
  await pool.query('DELETE FROM qc_holds WHERE id = ?', [cur.id]);
  if (cur.pok_id && cur.pok_own) await pool.query('DELETE FROM pok WHERE id = ?', [cur.pok_id]);
  await kendalaJeda(it.id, cur.id);
  await pool.query('INSERT INTO qc_progress (item_id, user_id, isi) VALUES (?, ?, ?)', [it.id, req.user.id, `Data jeda dihapus (${jedaText(cur)}, mulai ${cur.mulai})`]);
  res.json(decorate(await getItem(it.id), await holidaySet()));
}));

app.get('/api/items/:id/progress', requireAuth, wrap(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT p.id, p.isi, p.created_at, u.name AS oleh FROM qc_progress p LEFT JOIN users u ON u.id = p.user_id
      WHERE p.item_id = ? ORDER BY p.created_at DESC, p.id DESC`, [req.params.id]);
  res.json(rows);
}));

app.post('/api/items/:id/progress', requireAuth, requireRole('admin', 'tu', 'petugas'), wrap(async (req, res) => {
  const current = await getItem(req.params.id);
  if (!canUpdateProgress(req.user, current)) throw new HttpError(403, 'QC ini bukan bidang Anda');
  const isi = String((req.body && req.body.isi) || '').trim();
  if (!isi) throw new HttpError(400, 'Isi update progres wajib diisi');
  if (isi.length > 2000) throw new HttpError(400, 'Update progres terlalu panjang (maks. 2000 karakter)');
  await addProgress(current.id, req.user.id, isi);
  await pool.query('UPDATE qc_items SET kendala = ? WHERE id = ?', [isi, current.id]);
  res.status(201).json({ ok: true });
}));

app.delete('/api/items/:id', requireAuth, requireRole('admin', 'tu'), wrap(async (req, res) => {
  await getItem(req.params.id);
  await pool.query('DELETE FROM qc_items WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
}));

app.get('/api/dashboard', requireAuth, wrap(async (req, res) => {
  const items = await queryItems({ with_lines: '0' });
  const open = items.filter((i) => !i.selesai);
  const done = items.filter((i) => i.selesai && i.hasil !== 'Dikembalikan'); // dok. dikembalikan tidak dihitung lead time
  const count = (arr, w) => arr.filter((i) => i.warna === w).length;
  const month = todayJakarta().slice(0, 7);
  const doneMonth = done.filter((i) => String(i.tgl_keluar).startsWith(month));
  const [pet] = await pool.query("SELECT name, bidang FROM users WHERE active = 1 AND role IN ('petugas','admin') AND bidang IS NOT NULL");
  const perBidang = {};
  for (const b of [...BIDANG, '(tanpa bidang)'])
    perBidang[b] = { bidang: b, petugas: b === BIDANG_BEBAS ? 'Semua petugas' : pet.filter((p) => userBidang(p).includes(b)).map((p) => p.name).join(', '), open: 0, hijau: 0, kuning: 0, merah: 0, perlu_kendala: 0, selesai: 0, tepat_waktu: 0, avg_lt: null, _lt: 0 };
  for (const i of items) {
    const p = perBidang[BIDANG.includes(i.bidang) ? i.bidang : '(tanpa bidang)'];
    if (!i.selesai) { p.open++; p[i.warna]++; if (i.perlu_kendala) p.perlu_kendala++; }
    else if (i.hasil !== 'Dikembalikan') { p.selesai++; p._lt += i.hari_kerja; if (i.hari_kerja <= YELLOW_MAX) p.tepat_waktu++; }
  }
  for (const p of Object.values(perBidang)) { p.avg_lt = p.selesai ? Math.round((10 * p._lt) / p.selesai) / 10 : null; delete p._lt; }
  const per_bidang = Object.values(perBidang).filter((b) => BIDANG.includes(b.bidang) || b.open || b.selesai);
  res.json({
    hari_ini: todayJakarta(),
    open: { total: open.length, hijau: count(open, 'hijau'), kuning: count(open, 'kuning'), merah: count(open, 'merah') },
    perlu_kendala: open.filter((i) => i.perlu_kendala).length,
    selesai_bulan_ini: doneMonth.length,
    tepat_waktu_bulan_ini: doneMonth.filter((i) => i.hari_kerja <= YELLOW_MAX).length,
    selesai_total: done.length,
    tepat_waktu_total: done.filter((i) => i.hari_kerja <= YELLOW_MAX).length,
    per_bidang,
    prioritas: open.filter((i) => i.warna !== 'hijau').sort((a, b) => b.hari_kerja - a.hari_kerja).slice(0, 15),
  });
}));

function csvCell(v) {
  const s = v == null ? '' : String(v);
  const safe = /^[=+\-@]/.test(s) ? "'" + s : s; // cegah formula injection di Excel
  return /[",;\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
const BULAN_ID = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

// Export mengikuti format catatan TU QC (1 baris per mat. code, data QC di baris pertama)
app.get('/api/export.csv', requireAuth, wrap(async (req, res) => {
  const items = await queryItems(req.query);
  const head = ['No', 'Bidang', 'Petugas', 'Jenis', 'Bulan', 'No. QC', 'No. GR', 'No. PO', 'No. PR', 'Mat.Code', 'Nama Barang', 'Qty', 'UOM', 'Vendor',
    'P', 'M', 'G', 'Lead Time', 'Status', 'Lead Time Aktual', 'Hari Jeda', 'Jeda Pihak Ketiga', 'Penyerahan', 'TE/TO', 'Hasil Item', 'Qty Diterima', 'Qty Ditolak', 'POK', 'Keterangan', 'Kendala/Progres Terakhir'];
  const out = [head.join(';')];
  items.forEach((i, idx) => {
    const lines = i.lines.length ? i.lines : [{}];
    lines.forEach((l, n) => {
      const first = n === 0;
      out.push([
        first ? idx + 1 : '', first ? i.bidang : '', first ? i.petugas_nama : '', first ? i.jenis : '', first ? BULAN_ID[+String(i.tgl_masuk).slice(5, 7) - 1] : '',
        first ? i.no_qc : '', first ? i.no_gr : '', first ? i.po_no : '', first ? i.no_pr : '',
        l.mat_code, l.nama_barang, l.qty, l.uom, first ? i.vendor : '',
        first ? i.tgl_masuk : '', first ? i.tgl_m : '', first ? i.tgl_keluar : '', first ? i.hari_kerja : '', first ? (i.warna === 'neutral' ? '' : i.warna.toUpperCase()) : '',
        first ? i.hari_aktual ?? '' : '', first ? i.hari_jeda || '' : '', first ? (i.holds || []).map((h) => `${jedaText(h)} ${h.mulai} s.d. ${h.selesai || 'berjalan'}`).join(' | ') : '',
        first ? i.penyerahan : '', first ? i.hasil : '', l.hasil, l.qty_terima, l.qty_tolak, first ? pokNumbers(i).join(', ') : '', first ? i.catatan : '', first ? i.kendala : '',
      ].map(csvCell).join(';'));
    });
  });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="qc-tracker-${todayJakarta()}.csv"`);
  res.send('﻿' + out.join('\r\n'));
}));


// ---------- POK (sampel ke Lab) ----------
const POK_BIDANG = ['Chemical', 'Karung'];
const POK_STATUS = ['Dikirim ke Lab', 'Hasil keluar', 'Batal'];
const POK_HASIL = ['Memenuhi spesifikasi', 'Tidak memenuhi spesifikasi'];
const pokMatches = (p, i) => POK_BIDANG.includes(i.bidang) && i.po_no && p.po_no === String(i.po_no).trim() && (!p.no_qc || p.no_qc === String(i.no_qc || '').trim());
async function attachPok(items) {
  const pos = [...new Set(items.filter((i) => POK_BIDANG.includes(i.bidang) && i.po_no).map((i) => String(i.po_no).trim()))];
  const list = pos.length ? (await pool.query("SELECT id, no_pok, DATE_FORMAT(tanggal, '%Y-%m-%d') AS tanggal, po_no, no_qc, status, hasil, DATE_FORMAT(tgl_hasil, '%Y-%m-%d') AS tgl_hasil FROM pok WHERE po_no IN (?) ORDER BY tanggal, id", [pos]))[0] : [];
  for (const i of items) i.pok_link = list.filter((p) => pokMatches(p, i)).map(({ id, no_pok, tanggal, status, hasil, tgl_hasil }) => ({ id, no_pok, tanggal, status, hasil, tgl_hasil }));
}
function pokNumbers(i) {
  const manual = String(i.pok || '').split(/[,;/]+/).map((x) => x.trim()).filter(Boolean);
  return [...new Set([...manual, ...(i.pok_link || []).map((p) => p.no_pok)])];
}
async function linkedItems(p) {
  const [rows] = await pool.query(
    `SELECT q.id, q.jenis, q.no_qc, q.material, q.bidang, q.tgl_masuk, q.tgl_keluar, q.hasil, u.name AS petugas_nama
       FROM qc_items q LEFT JOIN users u ON u.id = q.petugas_id
      WHERE q.po_no = ? AND q.bidang IN (?) ${p.no_qc ? 'AND q.no_qc = ?' : ''} ORDER BY q.tgl_masuk`,
    p.no_qc ? [p.po_no, POK_BIDANG, p.no_qc] : [p.po_no, POK_BIDANG]);
  return rows;
}
function cleanPok(b) {
  const t = (v) => (v == null ? null : String(v).trim() || null);
  const o = { no_pok: t(b.no_pok), tanggal: t(b.tanggal), po_no: t(b.po_no), no_qc: t(b.no_qc), sampel: t(b.sampel), lab: t(b.lab),
    status: t(b.status) || 'Dikirim ke Lab', tgl_hasil: t(b.tgl_hasil), hasil: t(b.hasil), catatan: t(b.catatan) };
  if (!o.no_pok) throw new HttpError(400, 'No. POK wajib diisi');
  if (!isDate(o.tanggal)) throw new HttpError(400, 'Tanggal POK wajib diisi');
  if (!o.po_no) throw new HttpError(400, 'No. PO wajib diisi (dipakai untuk menghubungkan ke QC)');
  if (!POK_STATUS.includes(o.status)) throw new HttpError(400, `Status harus: ${POK_STATUS.join(', ')}`);
  if (o.tgl_hasil && !isDate(o.tgl_hasil)) throw new HttpError(400, 'Format tanggal hasil tidak valid');
  if (o.tgl_hasil && o.tgl_hasil < o.tanggal) throw new HttpError(400, 'Tanggal hasil tidak boleh sebelum tanggal POK');
  if (o.hasil && !POK_HASIL.includes(o.hasil)) throw new HttpError(400, 'Hasil lab tidak valid');
  if (o.status === 'Hasil keluar' && !o.tgl_hasil) throw new HttpError(400, 'Isi tanggal hasil bila status "Hasil keluar"');
  for (const [k, max] of [['no_pok', 40], ['po_no', 40], ['no_qc', 40], ['sampel', 255], ['lab', 100]])
    if (o[k] && o[k].length > max) throw new HttpError(400, `Isian ${k} terlalu panjang`);
  return o;
}
// catat ke riwayat progres QC outstanding yang terhubung
async function logPokToItems(p, userId, text) {
  for (const it of await linkedItems(p)) {
    if (it.tgl_keluar || it.hasil) continue;
    await pool.query('INSERT INTO qc_progress (item_id, user_id, isi) VALUES (?, ?, ?)', [it.id, userId, text]);
    await pool.query('UPDATE qc_items SET kendala = ? WHERE id = ?', [text, it.id]);
  }
}
// QC yang baru masuk (atau PO-nya baru dilengkapi) setelah POK dibuat: salin status POK ke riwayat progres
async function syncPokProgress(itemId, userId) {
  const [[it]] = await pool.query('SELECT id, po_no, no_qc, bidang, tgl_keluar, hasil FROM qc_items WHERE id = ?', [itemId]);
  if (!it || !it.po_no || !POK_BIDANG.includes(it.bidang) || it.tgl_keluar || it.hasil) return [];
  const [poks] = await pool.query('SELECT * FROM pok WHERE po_no = ? ORDER BY tanggal, id', [String(it.po_no).trim()]);
  const match = poks.filter((p) => pokMatches(p, it) && p.status !== 'Batal');
  const [log] = await pool.query('SELECT isi FROM qc_progress WHERE item_id = ?', [it.id]);
  let last = null;
  for (const p of match) {
    if (log.some((l) => l.isi.includes(`POK ${p.no_pok}`))) continue;
    const sent = `Sampel dikirim ke Lab sebelum dokumen QC masuk (POK ${p.no_pok}, ${p.tanggal}${p.sampel ? ', ' + p.sampel : ''})`;
    last = p.status === 'Hasil keluar' ? `${sent}; hasil keluar ${p.tgl_hasil || ''}${p.hasil ? ': ' + p.hasil : ''}` : `${sent}, menunggu hasil analisa`;
    await pool.query('INSERT INTO qc_progress (item_id, user_id, isi) VALUES (?, ?, ?)', [it.id, userId, last]);
  }
  if (last) await pool.query('UPDATE qc_items SET kendala = ? WHERE id = ?', [last, it.id]);
  return match;
}
const pokText = (p) => p.status === 'Hasil keluar'
  ? `Hasil lab POK ${p.no_pok} keluar${p.tgl_hasil ? ' ' + p.tgl_hasil : ''}${p.hasil ? ': ' + p.hasil : ''}`
  : `Sampel dikirim ke Lab (POK ${p.no_pok}${p.sampel ? ', ' + p.sampel : ''}), menunggu hasil analisa`;

app.get('/api/pok', requireAuth, wrap(async (req, res) => {
  const args = []; let where = '';
  if (req.query.q) { const l = `%${req.query.q}%`; where = 'WHERE p.no_pok LIKE ? OR p.po_no LIKE ? OR p.sampel LIKE ? OR p.no_qc LIKE ?'; args.push(l, l, l, l); }
  if (req.query.status) { where += (where ? ' AND ' : 'WHERE ') + 'p.status = ?'; args.push(req.query.status); }
  const [rows] = await pool.query(`SELECT p.*, u.name AS dibuat_oleh FROM pok p LEFT JOIN users u ON u.id = p.created_by ${where} ORDER BY p.tanggal DESC, p.id DESC LIMIT 2000`, args);
  const pos = [...new Set(rows.map((r) => r.po_no))];
  const qcs = pos.length ? (await pool.query(
    `SELECT q.id, q.jenis, q.no_qc, q.po_no, q.material, q.bidang, q.tgl_keluar, q.hasil FROM qc_items q WHERE q.po_no IN (?) AND q.bidang IN (?)`, [pos, POK_BIDANG]))[0] : [];
  for (const r of rows) r.qc = qcs.filter((q) => q.po_no === r.po_no && (!r.no_qc || r.no_qc === String(q.no_qc || '')));
  res.json(req.query.link === 'menunggu' ? rows.filter((r) => !r.qc.length) : req.query.link === 'terhubung' ? rows.filter((r) => r.qc.length) : rows);
}));
app.post('/api/pok', requireAuth, requireRole('admin', 'tu', 'petugas'), wrap(async (req, res) => {
  const o = cleanPok(req.body || {});
  const cols = Object.keys(o);
  const [r] = await pool.query(`INSERT INTO pok (${cols.join(',')}, created_by) VALUES (${cols.map(() => '?').join(',')}, ?)`, [...cols.map((c) => o[c]), req.user.id]);
  await logPokToItems(o, req.user.id, pokText(o));
  res.status(201).json({ id: r.insertId, qc: await linkedItems(o) });
}));
app.put('/api/pok/:id', requireAuth, requireRole('admin', 'tu', 'petugas'), wrap(async (req, res) => {
  const [[cur]] = await pool.query('SELECT * FROM pok WHERE id = ?', [req.params.id]);
  if (!cur) throw new HttpError(404, 'POK tidak ditemukan');
  const o = cleanPok({ ...cur, ...req.body });
  const cols = Object.keys(o);
  await pool.query(`UPDATE pok SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...cols.map((c) => o[c]), cur.id]);
  if (o.status !== cur.status && o.status === 'Hasil keluar') await logPokToItems(o, req.user.id, pokText(o));
  res.json({ ok: true, qc: await linkedItems(o) });
}));
app.delete('/api/pok/:id', requireAuth, requireRole('admin', 'tu', 'petugas'), wrap(async (req, res) => {
  const [[cur]] = await pool.query('SELECT id, created_by FROM pok WHERE id = ?', [req.params.id]);
  if (!cur) throw new HttpError(404, 'POK tidak ditemukan');
  if (req.user.role === 'petugas' && cur.created_by !== req.user.id) throw new HttpError(403, 'Hanya pembuat POK, TU, atau admin yang bisa menghapus');
  await pool.query('DELETE FROM pok WHERE id = ?', [cur.id]);
  res.json({ ok: true });
}));

// ---------- Admin: hapus massal per bidang (mis. sebelum impor ulang) ----------
app.get('/api/admin/bidang-count', requireAuth, requireRole('admin'), wrap(async (req, res) => {
  const [rows] = await pool.query('SELECT COALESCE(bidang, \'(kosong)\') AS bidang, COUNT(*) AS n FROM qc_items GROUP BY bidang ORDER BY bidang');
  res.json(rows);
}));
app.post('/api/admin/hapus-bidang', requireAuth, requireRole('admin'), wrap(async (req, res) => {
  const { bidang, konfirmasi } = req.body || {};
  if (!bidang) throw new HttpError(400, 'Pilih bidang');
  if (konfirmasi !== 'HAPUS') throw new HttpError(400, 'Ketik HAPUS untuk konfirmasi');
  const [r] = bidang === '(kosong)'
    ? await pool.query('DELETE FROM qc_items WHERE bidang IS NULL')
    : await pool.query('DELETE FROM qc_items WHERE bidang = ?', [bidang]);
  console.log(`[QC Tracker] ${req.user.username} menghapus ${r.affectedRows} QC bidang ${bidang}`);
  res.json({ deleted: r.affectedRows });
}));

// Pindah bidang massal (mis. QC Listrik yang terlanjur tercatat sebagai Instrumen)
app.post('/api/admin/pindah-bidang', requireAuth, requireRole('admin'), wrap(async (req, res) => {
  const dari = req.body && req.body.dari;
  const ke = normBidang(req.body && req.body.ke);
  if (!dari) throw new HttpError(400, 'Pilih bidang asal');
  if (!BIDANG.includes(ke)) throw new HttpError(400, 'Pilih bidang tujuan');
  if (dari === ke) throw new HttpError(400, 'Bidang asal dan tujuan sama');
  // nomor QC tidak boleh bentrok dengan QC yang sudah ada di bidang tujuan
  const [bentrok] = await pool.query(
    `SELECT a.jenis, a.no_qc, YEAR(a.tgl_masuk) AS tahun FROM qc_items a
       JOIN qc_items b ON b.bidang = ? AND b.no_qc = a.no_qc AND b.jenis = a.jenis AND YEAR(b.tgl_masuk) = YEAR(a.tgl_masuk)
      WHERE a.bidang = ? AND a.no_qc IS NOT NULL LIMIT 20`, [ke, dari]);
  if (bentrok.length)
    throw new HttpError(400, `Dibatalkan: ${bentrok.length >= 20 ? '20+' : bentrok.length} No. QC sudah ada di bidang ${ke} (mis. ${bentrok.slice(0, 5).map((r) => `${r.jenis} ${r.no_qc}/${r.tahun}`).join(', ')}). Hapus atau pindahkan dulu QC tersebut.`);
  const [pt] = await pool.query("SELECT id FROM users WHERE active = 1 AND role IN ('petugas','admin') AND FIND_IN_SET(?, bidang) ORDER BY (role = 'petugas') DESC, id LIMIT 1", [ke]);
  const petugasBaru = ke === BIDANG_BEBAS ? null : pt[0] ? pt[0].id : null;
  // petugas ikut diganti hanya bila petugas lama tidak memegang bidang tujuan
  const [r] = await pool.query(
    `UPDATE qc_items q LEFT JOIN users u ON u.id = q.petugas_id
        SET q.petugas_id = CASE WHEN u.id IS NOT NULL AND FIND_IN_SET(?, u.bidang) THEN q.petugas_id ELSE ? END, q.bidang = ?
      WHERE q.bidang = ?`, [ke, petugasBaru, ke, dari]);
  console.log(`[QC Tracker] ${req.user.username} memindah ${r.affectedRows} QC dari ${dari} ke ${ke}`);
  res.json({ moved: r.affectedRows });
}));

// ---------- Report mingguan / bulanan ----------
const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
function periodRange(type, date) {
  if (type === 'month') {
    const [y, m] = date.split('-').map(Number);
    const start = `${y}-${String(m).padStart(2, '0')}-01`;
    const end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    return { start, end };
  }
  const wd = (new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7; // Senin = 0
  const start = addDays(date, -wd);
  return { start, end: addDays(start, 6) };
}
function prevPeriodDate(type, start) { return type === 'month' ? addDays(start, -1) : addDays(start, -7); }

function summarize(items, start, end, hs, withLists) {
  const today = todayJakarta();
  const cut = end < today ? end : today;
  const inR = (d) => d && d >= start && d <= end;
  const masuk = items.filter((i) => inR(i.tgl_masuk));
  const kembali = items.filter((i) => i.hasil === 'Dikembalikan' && (inR(i.tgl_keluar) || (!i.tgl_keluar && inR(i.tgl_masuk))));
  const selesai = items.filter((i) => i.hasil !== 'Dikembalikan' && inR(i.tgl_keluar));
  const outstanding = items
    .filter((i) => i.tgl_masuk <= cut && (!i.tgl_keluar || i.tgl_keluar > cut) && !(i.hasil === 'Dikembalikan' && !i.tgl_keluar))
    .map((i) => {
      const akt = countWorkdays(i.tgl_masuk, cut, hs), lt = Math.max(0, akt - countPaused(i.tgl_masuk, cut, i.holds, hs));
      return { ...i, lt_akhir: lt, lt_aktual: akt, warna_akhir: statusFor(lt) };
    });
  const stat = (arr) => {
    const n = arr.length;
    const tepat = arr.filter((i) => i.hari_kerja <= YELLOW_MAX).length;
    return {
      n, tepat_waktu: tepat, terlambat: n - tepat,
      pct_tepat: n ? Math.round((100 * tepat) / n) : null,
      avg_lt: n ? Math.round((10 * arr.reduce((a, i) => a + i.hari_kerja, 0)) / n) / 10 : null,
      max_lt: n ? Math.max(...arr.map((i) => i.hari_kerja)) : null,
      terima: arr.filter((i) => i.hasil === 'Terima').length,
      sebagian: arr.filter((i) => i.hasil === 'Terima Sebagian').length,
      tolak: arr.filter((i) => i.hasil === 'Tolak').length,
    };
  };
  const outStat = (arr) => ({
    n: arr.length,
    hijau: arr.filter((i) => i.warna_akhir === 'hijau').length,
    kuning: arr.filter((i) => i.warna_akhir === 'kuning').length,
    merah: arr.filter((i) => i.warna_akhir === 'merah').length,
    belum_update: arr.filter((i) => i.warna_akhir === 'merah' && !String(i.kendala || '').trim()).length,
  });
  const res = { start, end, masuk: masuk.length, dikembalikan: kembali.length, selesai: stat(selesai), outstanding: outStat(outstanding) };
  if (!withLists) return res;
  res.per_bidang = [...BIDANG, '(tanpa bidang)'].map((b) => {
    const f = (i) => (b === '(tanpa bidang)' ? !BIDANG.includes(i.bidang) : i.bidang === b);
    return { bidang: b, masuk: masuk.filter(f).length, dikembalikan: kembali.filter(f).length, selesai: stat(selesai.filter(f)), outstanding: outStat(outstanding.filter(f)) };
  }).filter((r) => r.bidang !== '(tanpa bidang)' || r.masuk || r.selesai.n || r.outstanding.n);
  const brief = (i) => ({ id: i.id, jenis: i.jenis, no_qc: i.no_qc, po_no: i.po_no, material: i.material, vendor: i.vendor, bidang: i.bidang,
    petugas_nama: i.petugas_nama, tgl_masuk: i.tgl_masuk, tgl_keluar: i.tgl_keluar, hasil: i.hasil, kendala: i.kendala });
  res.terlambat = selesai.filter((i) => i.hari_kerja > YELLOW_MAX).sort((a, b) => b.hari_kerja - a.hari_kerja)
    .map((i) => ({ ...brief(i), lt: i.hari_kerja, lt_aktual: i.hari_aktual }));
  res.outstanding_merah = outstanding.filter((i) => i.warna_akhir === 'merah').sort((a, b) => b.lt_akhir - a.lt_akhir)
    .map((i) => ({ ...brief(i), lt: i.lt_akhir, lt_aktual: i.lt_aktual }));
  res.ditolak = selesai.filter((i) => i.hasil === 'Tolak' || i.hasil === 'Terima Sebagian').map((i) => ({ ...brief(i), lt: i.hari_kerja, catatan: i.catatan }));
  return res;
}

app.get('/api/report', requireAuth, wrap(async (req, res) => {
  const type = req.query.period === 'month' ? 'month' : 'week';
  const date = isDate(req.query.date) ? req.query.date : todayJakarta();
  const items = await queryItems({ with_lines: '0', ...(req.query.bidang ? { bidang: req.query.bidang } : {}) });
  const hs = await holidaySet();
  const { start, end } = periodRange(type, date);
  const report = summarize(items, start, end, hs, true);
  const lk = await getLines(report.ditolak.map((i) => i.id));
  for (const i of report.ditolak) i.kesimpulan = kesimpulanQC(lk[i.id] || []);
  const trend = [];
  let d = date;
  for (let k = 0; k < 12; k++) {
    const r = periodRange(type, d);
    trend.unshift(summarize(items, r.start, r.end, hs, false));
    d = prevPeriodDate(type, r.start);
  }
  res.json({ period: type, today: todayJakarta(), thresholds: { green: GREEN_MAX, yellow: YELLOW_MAX }, ...report, trend });
}));

// ---------- Admin: users ----------
app.get('/api/users', requireAuth, requireRole('admin'), wrap(async (req, res) => {
  const [rows] = await pool.query('SELECT id, username, name, badge, role, bidang, active, created_at FROM users ORDER BY active DESC, name');
  res.json(rows);
}));

const ROLES = ['admin', 'tu', 'petugas', 'viewer'];
// bidang akun petugas bisa lebih dari satu (mis. Listrik + Instrumen)
const cleanBidang = (b) => {
  const parts = (Array.isArray(b) ? b : String(b || '').split(','))
    .flatMap((x) => (/listrik/i.test(x) && /instr/i.test(x) ? ['Listrik', 'Instrumen'] : [normBidang(x)]))
    .filter((x) => BIDANG.includes(x));
  const uniq = BIDANG.filter((x) => parts.includes(x));
  return uniq.length ? uniq.join(',') : null;
};
app.post('/api/users', requireAuth, requireRole('admin'), wrap(async (req, res) => {
  const { username, name, badge, role, password, bidang } = req.body || {};
  if (!/^[a-zA-Z0-9._-]{3,50}$/.test(String(username || ''))) throw new HttpError(400, 'Username 3–50 karakter (huruf, angka, titik, garis)');
  if (!name) throw new HttpError(400, 'Nama wajib diisi');
  if (!ROLES.includes(role)) throw new HttpError(400, 'Peran tidak valid');
  if (!password || String(password).length < 8) throw new HttpError(400, 'Password minimal 8 karakter');
  try {
    await pool.query('INSERT INTO users (username, name, badge, role, bidang, password_hash) VALUES (?, ?, ?, ?, ?, ?)',
      [username.trim(), name.trim(), badge || null, role, ['petugas', 'admin'].includes(role) ? cleanBidang(bidang) : null, await bcrypt.hash(String(password), 10)]);
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') throw new HttpError(400, 'Username sudah dipakai');
    throw e;
  }
  res.status(201).json({ ok: true });
}));

app.put('/api/users/:id', requireAuth, requireRole('admin'), wrap(async (req, res) => {
  const id = Number(req.params.id);
  const { name, badge, role, active, password, bidang } = req.body || {};
  if (role && !ROLES.includes(role)) throw new HttpError(400, 'Peran tidak valid');
  if (id === req.user.id && (role && role !== 'admin' || active === false || active === 0))
    throw new HttpError(400, 'Tidak dapat menurunkan peran atau menonaktifkan akun sendiri');
  const sets = []; const args = [];
  if (name) { sets.push('name = ?'); args.push(name); }
  if (badge !== undefined) { sets.push('badge = ?'); args.push(badge || null); }
  if (role) { sets.push('role = ?'); args.push(role); }
  if (bidang !== undefined) { sets.push('bidang = ?'); args.push(cleanBidang(bidang)); }
  if (active !== undefined) { sets.push('active = ?'); args.push(active ? 1 : 0); }
  if (password) {
    if (String(password).length < 8) throw new HttpError(400, 'Password minimal 8 karakter');
    sets.push('password_hash = ?'); args.push(await bcrypt.hash(String(password), 10));
  }
  if (sets.length) await pool.query(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, [...args, id]);
  if (active === false || active === 0 || password) await pool.query('DELETE FROM sessions WHERE user_id = ?', [id]);
  res.json({ ok: true });
}));

// ---------- Admin: hari libur ----------
app.get('/api/holidays', requireAuth, wrap(async (req, res) => {
  const [rows] = await pool.query('SELECT tanggal, keterangan FROM holidays ORDER BY tanggal');
  res.json(rows);
}));
app.post('/api/holidays', requireAuth, requireRole('admin'), wrap(async (req, res) => {
  const { tanggal, keterangan } = req.body || {};
  if (!isDate(tanggal) || !keterangan) throw new HttpError(400, 'Tanggal dan keterangan wajib diisi');
  await pool.query('REPLACE INTO holidays (tanggal, keterangan) VALUES (?, ?)', [tanggal, keterangan]);
  res.status(201).json({ ok: true });
}));
app.delete('/api/holidays/:tanggal', requireAuth, requireRole('admin'), wrap(async (req, res) => {
  await pool.query('DELETE FROM holidays WHERE tanggal = ?', [req.params.tanggal]);
  res.json({ ok: true });
}));

// ---------- Laporan QC ----------
require('./laporan')(app, { pool, wrap, HttpError, requireAuth, requireRole, getItem, decorate, holidaySet, canUpdateProgress, userBidang, BIDANG_BEBAS });

// ---------- Static & errors ----------
app.get('/healthz', wrap(async (req, res) => {
  await pool.query('SELECT 1');
  res.json({ ok: true });
}));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.use('/api', (req, res) => res.status(404).json({ error: 'Tidak ditemukan' }));

app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Terjadi kesalahan server' : err.message });
});

// ---------- Start ----------
async function seedAdmin() {
  const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM users');
  if (n > 0) return;
  const username = process.env.ADMIN_USERNAME || 'admin';
  let password = process.env.ADMIN_PASSWORD;
  if (!password) {
    password = crypto.randomBytes(9).toString('base64url');
    console.log(`[QC Tracker] ADMIN_PASSWORD tidak diisi. Password admin sementara: ${password}`);
  }
  await pool.query('INSERT INTO users (username, name, role, password_hash) VALUES (?, ?, ?, ?)',
    [username, process.env.ADMIN_NAME || 'Administrator', 'admin', await bcrypt.hash(password, 10)]);
  console.log(`[QC Tracker] Akun admin dibuat: ${username}`);
}

async function start() {
  let tries = 0;
  for (;;) {
    try { await migrate(); break; } catch (e) {
      if (++tries > 10) throw e;
      console.log(`Menunggu database... (${e.code || e.message})`);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  await seedAdmin();
  const port = Number(process.env.PORT || 3000);
  app.listen(port, () => console.log(`QC Tracker berjalan di port ${port}`));
}

if (require.main === module) start().catch((e) => { console.error(e); process.exit(1); });
module.exports = { app };
