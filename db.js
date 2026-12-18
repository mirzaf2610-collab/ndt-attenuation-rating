// Koneksi & skema database MySQL
const mysql = require('mysql2/promise');

function connectionConfig() {
  const url = process.env.MYSQL_URL || process.env.DATABASE_URL;
  if (url) return { uri: url };
  return {
    host: process.env.DB_HOST || process.env.MYSQLHOST || 'localhost',
    port: Number(process.env.DB_PORT || process.env.MYSQLPORT || 3306),
    user: process.env.DB_USER || process.env.MYSQLUSER || 'root',
    password: process.env.DB_PASSWORD || process.env.MYSQLPASSWORD || '',
    database: process.env.DB_NAME || process.env.MYSQLDATABASE || 'qc_tracker',
  };
}

const cfg = connectionConfig();
const pool = cfg.uri
  ? mysql.createPool({ uri: cfg.uri, connectionLimit: 10, dateStrings: true, timezone: '+07:00' })
  : mysql.createPool({ ...cfg, connectionLimit: 10, dateStrings: true, timezone: '+07:00' });

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
     id INT AUTO_INCREMENT PRIMARY KEY,
     username VARCHAR(50) NOT NULL UNIQUE,
     name VARCHAR(100) NOT NULL,
     badge VARCHAR(30) NULL,
     role ENUM('admin','tu','petugas','viewer') NOT NULL DEFAULT 'petugas',
     bidang VARCHAR(120) NULL,
     password_hash VARCHAR(100) NOT NULL,
     active TINYINT(1) NOT NULL DEFAULT 1,
     created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
   ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS sessions (
     token_hash CHAR(64) PRIMARY KEY,
     user_id INT NOT NULL,
     expires_at DATETIME NOT NULL,
     INDEX (user_id),
     FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
   ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS holidays (
     tanggal DATE PRIMARY KEY,
     keterangan VARCHAR(150) NOT NULL
   ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS qc_items (
     id INT AUTO_INCREMENT PRIMARY KEY,
     no_qc VARCHAR(40) NULL,
     material VARCHAR(255) NOT NULL,
     po_no VARCHAR(40) NULL,
     vendor VARCHAR(150) NULL,
     qty VARCHAR(60) NULL,
     lokasi VARCHAR(100) NULL,
     bidang VARCHAR(30) NULL,
     jenis VARCHAR(2) NOT NULL DEFAULT 'WH',
     no_gr VARCHAR(40) NULL,
     no_pr VARCHAR(40) NULL,
     mat_code VARCHAR(40) NULL,
     uom VARCHAR(20) NULL,
     tgl_m DATE NULL,
     penyerahan VARCHAR(10) NULL,
     pok VARCHAR(60) NULL,
     petugas_id INT NULL,
     tgl_masuk DATE NOT NULL,
     tgl_keluar DATE NULL,
     hasil VARCHAR(30) NULL,
     kendala TEXT NULL,
     catatan TEXT NULL,
     created_by INT NULL,
     created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
     updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
     INDEX (petugas_id), INDEX (tgl_masuk), INDEX (tgl_keluar),
     FOREIGN KEY (petugas_id) REFERENCES users(id) ON DELETE SET NULL
   ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS qc_lines (
     id INT AUTO_INCREMENT PRIMARY KEY,
     item_id INT NOT NULL,
     urut INT NOT NULL DEFAULT 0,
     mat_code VARCHAR(40) NULL,
     nama_barang VARCHAR(255) NOT NULL,
     qty VARCHAR(30) NULL,
     uom VARCHAR(20) NULL,
     hasil VARCHAR(20) NULL,
     qty_terima VARCHAR(30) NULL,
     qty_tolak VARCHAR(30) NULL,
     INDEX (item_id),
     FOREIGN KEY (item_id) REFERENCES qc_items(id) ON DELETE CASCADE
   ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  // ---------- Laporan QC (dibuat petugas; 1 nomor QC register = 1 laporan) ----------
  `CREATE TABLE IF NOT EXISTS qc_reports (
     id INT AUTO_INCREMENT PRIMARY KEY,
     item_id INT NOT NULL UNIQUE,
     status VARCHAR(20) NOT NULL DEFAULT 'draf',
     rekomendasi VARCHAR(30) NULL,
     tgl_terima DATE NULL,
     lampiran_lain TEXT NULL,
     distribusi TEXT NULL,
     catatan TEXT NULL,
     created_by INT NULL,
     updated_by INT NULL,
     final_by INT NULL,
     final_at DATETIME NULL,
     printed_at DATETIME NULL,
     created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
     updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
     FOREIGN KEY (item_id) REFERENCES qc_items(id) ON DELETE CASCADE
   ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS report_items (
     id INT AUTO_INCREMENT PRIMARY KEY,
     report_id INT NOT NULL,
     urut INT NOT NULL DEFAULT 0,
     po_item VARCHAR(10) NULL,
     mat_code VARCHAR(40) NULL,
     nama VARCHAR(255) NOT NULL,
     qty_po VARCHAR(30) NULL,
     qty VARCHAR(30) NULL,
     uom VARCHAR(20) NULL,
     hasil VARCHAR(20) NULL,
     qty_terima VARCHAR(30) NULL,
     qty_tolak VARCHAR(30) NULL,
     checks MEDIUMTEXT NULL,
     catatan VARCHAR(500) NULL,
     FOREIGN KEY (report_id) REFERENCES qc_reports(id) ON DELETE CASCADE
   ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS report_files (
     id INT AUTO_INCREMENT PRIMARY KEY,
     report_id INT NOT NULL,
     nama VARCHAR(200) NOT NULL,
     mime VARCHAR(80) NOT NULL,
     size INT NOT NULL,
     disk_name VARCHAR(80) NOT NULL,
     created_by INT NULL,
     created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
     FOREIGN KEY (report_id) REFERENCES qc_reports(id) ON DELETE CASCADE
   ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS report_labs (
     id INT AUTO_INCREMENT PRIMARY KEY,
     report_id INT NOT NULL,
     urut INT NOT NULL DEFAULT 0,
     jenis VARCHAR(10) NOT NULL,
     nomor VARCHAR(80) NULL,
     ringkasan VARCHAR(500) NULL,
     file_id INT NULL,
     FOREIGN KEY (report_id) REFERENCES qc_reports(id) ON DELETE CASCADE
   ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS matcode_lib (
     mat_code VARCHAR(40) PRIMARY KEY,
     nama VARCHAR(255) NULL,
     uom VARCHAR(20) NULL,
     spec MEDIUMTEXT NULL,
     sumber_po VARCHAR(40) NULL,
     updated_by INT NULL,
     updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
   ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  // Jeda lead time: QC menunggu pihak ketiga (Lab POK, Lab NDT, tes valve/motor, commissioning)
  `CREATE TABLE IF NOT EXISTS qc_holds (
     id INT AUTO_INCREMENT PRIMARY KEY,
     item_id INT NOT NULL,
     jenis VARCHAR(20) NOT NULL,
     keterangan VARCHAR(255) NULL,
     mulai DATE NOT NULL,
     selesai DATE NULL,
     created_by INT NULL,
     created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
     INDEX (item_id),
     FOREIGN KEY (item_id) REFERENCES qc_items(id) ON DELETE CASCADE
   ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS settings (
     k VARCHAR(60) PRIMARY KEY,
     v TEXT NULL
   ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS pok (
     id INT AUTO_INCREMENT PRIMARY KEY,
     no_pok VARCHAR(40) NOT NULL,
     tanggal DATE NOT NULL,
     po_no VARCHAR(40) NOT NULL,
     no_qc VARCHAR(40) NULL,
     sampel VARCHAR(255) NULL,
     lab VARCHAR(100) NULL,
     status VARCHAR(20) NOT NULL DEFAULT 'Dikirim ke Lab',
     tgl_hasil DATE NULL,
     hasil VARCHAR(30) NULL,
     catatan TEXT NULL,
     created_by INT NULL,
     created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
     updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
     INDEX (po_no),
     INDEX (no_pok)
   ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS qc_progress (
     id INT AUTO_INCREMENT PRIMARY KEY,
     item_id INT NOT NULL,
     user_id INT NULL,
     isi TEXT NOT NULL,
     created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
     INDEX (item_id),
     FOREIGN KEY (item_id) REFERENCES qc_items(id) ON DELETE CASCADE,
     FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
   ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
];

// Upgrade database versi lama (aman dijalankan berulang)
async function columnExists(table, column) {
  const [r] = await pool.query(
    'SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?', [table, column]);
  return r.length > 0;
}
async function upgrade() {
  await pool.query("ALTER TABLE users MODIFY role ENUM('admin','tu','petugas','viewer') NOT NULL DEFAULT 'petugas'");
  if (!(await columnExists('users', 'bidang'))) await pool.query('ALTER TABLE users ADD COLUMN bidang VARCHAR(30) NULL AFTER role');
  const add = [
    ['bidang', 'VARCHAR(30) NULL'], ['jenis', "VARCHAR(2) NOT NULL DEFAULT 'WH'"], ['no_gr', 'VARCHAR(40) NULL'], ['no_pr', 'VARCHAR(40) NULL'],
    ['mat_code', 'VARCHAR(40) NULL'], ['uom', 'VARCHAR(20) NULL'], ['tgl_m', 'DATE NULL'], ['penyerahan', 'VARCHAR(10) NULL'], ['pok', 'VARCHAR(60) NULL'],
  ];
  for (const [col, def] of add)
    if (!(await columnExists('qc_items', col))) await pool.query(`ALTER TABLE qc_items ADD COLUMN ${col} ${def}`);
  await pool.query('ALTER TABLE qc_items MODIFY bidang VARCHAR(30) NULL, MODIFY hasil VARCHAR(30) NULL');
  // istilah lama -> istilah TU QC
  await pool.query("UPDATE qc_items SET hasil = 'Terima' WHERE hasil IN ('Diterima','Diterima dengan catatan')");
  await pool.query("UPDATE qc_items SET hasil = 'Tolak' WHERE hasil = 'Ditolak'");
  // Bidang "Listrik & Instrumen" dipisah menjadi Listrik dan Instrumen (penomoran sendiri-sendiri).
  // Petugas tetap sama: akun petugas memegang kedua bidang (disimpan "Listrik,Instrumen").
  await pool.query('ALTER TABLE users MODIFY bidang VARCHAR(120) NULL');
  await pool.query("UPDATE users SET bidang = 'Listrik,Instrumen' WHERE bidang = 'Listrik & Instrumen'");
  await pool.query("UPDATE qc_items SET bidang = 'Instrumen' WHERE bidang = 'Listrik & Instrumen'");
  // Bidang "Chemical & Karung" dipisah: karung -> Karung (petugas siapa saja), sisanya -> Chemical
  await pool.query(`UPDATE qc_items q SET q.bidang = 'Karung', q.petugas_id = NULL
     WHERE q.bidang = 'Chemical & Karung' AND (q.material REGEXP 'karung|sack|kantong'
       OR EXISTS (SELECT 1 FROM qc_lines l WHERE l.item_id = q.id AND l.nama_barang REGEXP 'karung|sack|kantong'))`);
  await pool.query("UPDATE qc_items SET bidang = 'Chemical' WHERE bidang = 'Chemical & Karung'");
  await pool.query("UPDATE users SET bidang = 'Chemical' WHERE bidang = 'Chemical & Karung'");
  // Bidang "Static" berganti nama menjadi "Non Rotating" (kode NR)
  await pool.query("UPDATE qc_items SET bidang = 'Non Rotating' WHERE bidang = 'Static'");
  await pool.query("UPDATE users SET bidang = TRIM(BOTH ',' FROM REPLACE(CONCAT(',', bidang, ','), ',Static,', ',Non Rotating,')) WHERE FIND_IN_SET('Static', bidang)");
  // Hasil QC per item (diterima/ditolak sebagian)
  for (const [col, def] of [['hasil', 'VARCHAR(20) NULL'], ['qty_terima', 'VARCHAR(30) NULL'], ['qty_tolak', 'VARCHAR(30) NULL']])
    if (!(await columnExists('qc_lines', col))) await pool.query(`ALTER TABLE qc_lines ADD COLUMN ${col} ${def}`);
  // jeda POK = catatan POK (menu POK terpisah ditiadakan)
  for (const [col, def] of [['no_pok', 'VARCHAR(40) NULL'], ['hasil', 'VARCHAR(150) NULL'], ['pok_id', 'INT NULL'], ['pok_own', 'TINYINT NOT NULL DEFAULT 0']])
    if (!(await columnExists('qc_holds', col))) await pool.query(`ALTER TABLE qc_holds ADD COLUMN ${col} ${def}`);
  // tanggal penerimaan / kedatangan barang diisi TU saat register
  if (!(await columnExists('qc_items', 'tgl_barang'))) await pool.query('ALTER TABLE qc_items ADD COLUMN tgl_barang DATE NULL');
  // nomor POK lama yang diketik di register (kolom POK) dikosongkan sekali jalan; POK kini dicatat lewat jeda lead time
  const [[migPokReg]] = await pool.query("SELECT v FROM settings WHERE k = 'mig_hapus_pok_register'");
  if (!migPokReg) {
    const [r] = await pool.query("UPDATE qc_items SET pok = NULL WHERE pok IS NOT NULL AND pok <> ''");
    console.log(`[QC Tracker] nomor POK lama di ${r.affectedRows} QC register dikosongkan`);
    await pool.query("INSERT INTO settings (k, v) VALUES ('mig_hapus_pok_register', '1')");
  }
  // penandatangan laporan QC (diisi bila masih kosong)
  for (const [k, v] of [['diperiksa_nama', 'Riza Affandi'], ['diperiksa_badge', '040220'], ['disetujui_nama', 'Achmad Gunawan'], ['disetujui_badge', '080060']])
    await pool.query("INSERT INTO settings (k, v) VALUES (?, ?) ON DUPLICATE KEY UPDATE v = IF(v IS NULL OR v = '', VALUES(v), v)", [k, v]);
  // POK dari menu POK lama dihapus (sekali jalan); POK yang sudah tercatat sebagai jeda lead time tetap
  const [[migPok]] = await pool.query("SELECT v FROM settings WHERE k = 'mig_hapus_pok_lama'");
  if (!migPok) {
    const [r] = await pool.query('DELETE FROM pok WHERE id NOT IN (SELECT pok_id FROM qc_holds WHERE pok_id IS NOT NULL)');
    console.log(`[QC Tracker] ${r.affectedRows} POK dari menu lama dihapus`);
    await pool.query("INSERT INTO settings (k, v) VALUES ('mig_hapus_pok_lama', '1')");
  }
  // perbaikan nama akun petugas Listrik & Instrumen (sekali jalan)
  const [[mig]] = await pool.query("SELECT v FROM settings WHERE k = 'mig_nama_yuni'");
  if (!mig) {
    const [r] = await pool.query("UPDATE users SET name = 'Yuni Puji Riyanto' WHERE name LIKE 'Yuni%' AND name <> 'Yuni Puji Riyanto'");
    if (r.affectedRows) console.log(`[QC Tracker] nama akun Yuni diperbaiki (${r.affectedRows} akun)`);
    await pool.query("INSERT INTO settings (k, v) VALUES ('mig_nama_yuni', '1')");
  }
  // QC lama tanpa rincian barang -> buat 1 baris rincian dari kolom material
  await pool.query(`INSERT INTO qc_lines (item_id, urut, mat_code, nama_barang, qty, uom)
    SELECT q.id, 0, q.mat_code, q.material, q.qty, q.uom FROM qc_items q
     WHERE NOT EXISTS (SELECT 1 FROM qc_lines l WHERE l.item_id = q.id)`);
}

async function migrate() {
  for (const sql of SCHEMA) await pool.query(sql);
  await upgrade();
}

module.exports = { pool, migrate };
