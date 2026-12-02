/* Study time from YPT (Yeolpumta), the study timer.

   YPT has no public API and no data export, and its private API is not ours to
   call with the student's password. What it does have is a stats screen: daily
   and weekly totals per subject, as pictures. So Claude reads those (a
   screenshot in chat, or a photo uploaded to the companion app) and sends the
   numbers here with apply_changes `ypt.import`. get_study_time reads them back,
   next to the time the dashboard logged itself.

   Stored as S.ypt[date] = { total, subjects: [{ name, subjectId, minutes }], at }.
   A day sent again replaces the day: the stats screen always shows the whole
   day so far, so the newest reading is the right one.

   YPT time and dashboard sessions often describe the same hour (the timer runs
   while a study period is ticked off), so they are never added together. For
   each day and subject the larger of the two counts.                         */

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const str = (v, max = 60) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const mins = (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= 0 ? Math.min(n, 24 * 60) : null; };
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// YPT subject names are whatever the student typed ("Further maths", "FM", "Physik").
const ALIASES = { fm: 'fmaths', furthermaths: 'fmaths', further: 'fmaths', fmath: 'fmaths', math: 'maths', mathe: 'maths',
  mathematics: 'maths', phys: 'physics', physik: 'physics', computerscience: 'cs', compsci: 'cs', computing: 'cs',
  informatik: 'cs', deutsch: 'german', de: 'german' };

export function matchSubject(S, name, given) {
  const subjects = S.subjects || [];
  if (given && subjects.some((s) => s.id === given)) return given;
  const n = norm(name);
  if (!n) return null;
  const own = S.settings?.yptMap?.[n];
  if (own && subjects.some((s) => s.id === own)) return own;
  const exact = subjects.find((s) => norm(s.id) === n || norm(s.name) === n || norm(s.short) === n);
  if (exact) return exact.id;
  if (ALIASES[n] && subjects.some((s) => s.id === ALIASES[n])) return ALIASES[n];
  // "Further Maths P1" before "Maths": the longest subject name inside the label wins
  const inside = subjects.filter((s) => norm(s.name) && n.includes(norm(s.name)))
    .sort((a, b) => norm(b.name).length - norm(a.name).length)[0];
  return inside?.id || null;
}

// apply_changes op: ypt.import {days: [{date, total?, subjects: [{name, minutes, subjectId?}]}], map?: {name: subjectId}}
export function importYpt(S, op) {
  if (!S.ypt || typeof S.ypt !== 'object' || Array.isArray(S.ypt)) S.ypt = {};
  if (op.map && typeof op.map === 'object') {
    S.settings ||= {};
    S.settings.yptMap ||= {};
    for (const [k, v] of Object.entries(op.map)) {
      if ((S.subjects || []).some((s) => s.id === v)) S.settings.yptMap[norm(k)] = v;
    }
  }
  const days = Array.isArray(op.days) ? op.days : [];
  if (!days.length && !op.map) throw new Error('ypt.import needs days: [{date, subjects: [{name, minutes}]}]');
  if (days.length > 62) throw new Error('at most 62 days at a time');
  const saved = [], unmatched = new Set();
  for (const d of days) {
    if (!ISO.test(d?.date || '')) throw new Error(`not a date: ${d?.date}`);
    const merged = new Map();
    for (const x of Array.isArray(d.subjects) ? d.subjects : []) {
      const m = mins(x?.minutes);
      const name = str(x?.name) || str(x?.subjectId);
      if (m === null || !name) continue;
      const subjectId = matchSubject(S, name, x.subjectId);
      if (!subjectId) unmatched.add(name);
      const key = subjectId || 'other:' + norm(name);
      const had = merged.get(key);
      merged.set(key, { name: had ? had.name : name, subjectId, minutes: (had?.minutes || 0) + m });
    }
    const subjects = [...merged.values()];
    const sum = subjects.reduce((a, x) => a + x.minutes, 0);
    const total = Math.max(sum, mins(d.total) ?? 0);
    S.ypt[d.date] = { total, subjects, at: new Date().toISOString() };
    saved.push({ date: d.date, total, subjects: subjects.length });
  }
  return { saved, ...(unmatched.size ? { unmatched: [...unmatched],
    hint: 'counted under other; send map: {"YPT name": subjectId} to file them' } : {}) };
}

// Minutes per day and subject: from YPT, from the dashboard's own sessions, and combined.
export function studyTime(S, { from, to, date } = {}) {
  const today = ISO.test(date || '') ? date : new Date().toISOString().slice(0, 10);
  const end = ISO.test(to || '') ? to : today;
  const start = ISO.test(from || '') ? from : addDays(end, -6);
  if (start > end) throw new Error('from is after to');
  if (daysBetween(start, end) > 366) throw new Error('at most a year at a time');

  const logged = {};                                // date -> subjectId -> minutes
  for (const s of S.sessions || []) {
    if (!s?.date || s.date < start || s.date > end) continue;
    const day = (logged[s.date] ||= {});
    day[s.subjectId || 'other'] = (day[s.subjectId || 'other'] || 0) + (Number(s.minutes) || 0);
  }
  const name = (id) => (S.subjects || []).find((s) => s.id === id)?.name || (id.startsWith('other:') ? id.slice(6) : 'Other');
  const days = [], bySubject = {};
  let total = 0, yptTotal = 0, loggedTotal = 0;
  for (let d = start; d <= end; d = addDays(d, 1)) {
    const y = S.ypt?.[d];
    const yp = {};
    for (const x of y?.subjects || []) yp[x.subjectId || 'other:' + norm(x.name)] = x.minutes;
    const lg = logged[d] || {};
    const ids = new Set([...Object.keys(yp), ...Object.keys(lg)]);
    if (!ids.size && !y) continue;
    const subjects = [...ids].map((id) => {
      const m = Math.max(yp[id] || 0, lg[id] || 0);
      const b = (bySubject[id] ||= { subjectId: id.startsWith('other') ? null : id, name: name(id), minutes: 0, ypt: 0, logged: 0 });
      b.minutes += m; b.ypt += yp[id] || 0; b.logged += lg[id] || 0;
      return { subjectId: id.startsWith('other') ? null : id, name: name(id), minutes: m, ypt: yp[id] || 0, logged: lg[id] || 0 };
    }).sort((a, b) => b.minutes - a.minutes);
    // YPT's day total can include time on no subject; keep it when it is the larger
    const daySum = subjects.reduce((a, x) => a + x.minutes, 0);
    const dayMin = Math.max(daySum, y?.total || 0);
    total += dayMin; yptTotal += y?.total || 0; loggedTotal += Object.values(lg).reduce((a, x) => a + x, 0);
    days.push({ date: d, minutes: dayMin, hours: +(dayMin / 60).toFixed(1), ypt: y ? y.total : null, subjects });
  }
  const yptDays = Object.keys(S.ypt || {}).sort();
  return {
    from: start, to: end,
    total: { minutes: total, hours: +(total / 60).toFixed(1), ypt: yptTotal, logged: loggedTotal },
    bySubject: Object.values(bySubject).sort((a, b) => b.minutes - a.minutes)
      .map((b) => ({ ...b, hours: +(b.minutes / 60).toFixed(1) })),
    days,
    lastYptDay: yptDays.at(-1) || null,
    note: 'minutes = the larger of YPT and the dashboard\'s own log, per day and subject, so one hour is never counted twice',
  };
}

// The week's hours on the dashboard: the same rule, Monday to today.
export function minutesSince(S, from, to) {
  return studyTime(S, { from, to }).total.minutes;
}

function addDays(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function daysBetween(a, b) {
  return Math.round((new Date(b + 'T12:00:00Z') - new Date(a + 'T12:00:00Z')) / 864e5);
}
