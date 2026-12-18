// Perhitungan hari kerja (Senin–Jumat, di luar hari libur)
// Hari masuk dihitung sebagai hari kerja ke-1 (bila jatuh di hari kerja).

const GREEN_MAX = Number(process.env.GREEN_MAX || 5);
const YELLOW_MAX = Number(process.env.YELLOW_MAX || 10);

function toUTCDate(s) {
  const [y, m, d] = String(s).slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
function fmt(d) {
  return d.toISOString().slice(0, 10);
}
function todayJakarta() {
  const now = new Date(Date.now() + 7 * 3600 * 1000);
  return now.toISOString().slice(0, 10);
}

function countWorkdays(start, end, holidaySet) {
  if (!start) return 0;
  let a = toUTCDate(start);
  const b = toUTCDate(end || todayJakarta());
  if (b < a) return 0;
  let n = 0;
  for (let d = a; d <= b; d = new Date(d.getTime() + 86400000)) {
    const dow = d.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    if (holidaySet.has(fmt(d))) continue;
    n++;
  }
  return n;
}

// Hari kerja jeda (menunggu pihak ketiga) di dalam rentang [start, end].
// Jeda dihitung dari tanggal mulai s.d. sehari sebelum tanggal selesai (hari hasil keluar dihitung kerja lagi);
// jeda yang masih berjalan dihitung s.d. end. Jeda yang tumpang tindih tidak dihitung dua kali.
function countPaused(start, end, holds, holidaySet) {
  if (!start || !holds || !holds.length) return 0;
  const s = toUTCDate(start), e = toUTCDate(end || todayJakarta());
  const days = new Set();
  for (const h of holds) {
    if (!h.mulai) continue;
    let a = toUTCDate(h.mulai);
    let b = h.selesai ? new Date(toUTCDate(h.selesai).getTime() - 86400000) : e;
    if (a < s) a = s;
    if (b > e) b = e;
    for (let d = a; d <= b; d = new Date(d.getTime() + 86400000)) {
      const dow = d.getUTCDay();
      if (dow === 0 || dow === 6 || holidaySet.has(fmt(d))) continue;
      days.add(fmt(d));
    }
  }
  return days.size;
}

function statusFor(days) {
  if (days <= GREEN_MAX) return 'hijau';
  if (days <= YELLOW_MAX) return 'kuning';
  return 'merah';
}

module.exports = { countWorkdays, countPaused, statusFor, todayJakarta, GREEN_MAX, YELLOW_MAX };
