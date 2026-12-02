import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyOps } from '../lib/companion.mjs';
import { studyTime, matchSubject } from '../lib/ypt.mjs';

const fixture = () => {
  const S = JSON.parse(readFileSync(new URL('../data.example.json', import.meta.url), 'utf8'));
  Object.assign(S, { sessions: [], dayPlans: {}, appOps: [], rev: 0 });
  return S;
};

test('YPT subject names find their dashboard subject', () => {
  const S = fixture();
  assert.equal(matchSubject(S, 'Further Maths'), 'fmaths');
  assert.equal(matchSubject(S, 'FM'), 'fmaths');
  assert.equal(matchSubject(S, 'maths'), 'maths');
  assert.equal(matchSubject(S, 'Physik'), 'physics');
  assert.equal(matchSubject(S, 'Comp Sci'), 'cs');
  assert.equal(matchSubject(S, 'Further Maths FP1'), 'fmaths', 'the longest name inside wins');
  assert.equal(matchSubject(S, 'Reading'), null);
});

test('ypt.import saves a day, and sending it again replaces it', async () => {
  const S = fixture();
  const day = (m) => ({ date: '2026-12-01', total: 200, subjects: [{ name: 'Maths', minutes: m }, { name: 'Physics', minutes: 60 }] });
  let out = await applyOps(S, [{ id: 'y1', type: 'ypt.import', days: [day(90)] }], { date: '2026-12-02' });
  assert.ok(out.results[0].ok, out.results[0].error);
  assert.equal(S.ypt['2026-12-01'].subjects.length, 2);
  assert.equal(S.ypt['2026-12-01'].total, 200, 'YPT day total kept when larger than the subjects');
  out = await applyOps(S, [{ id: 'y2', type: 'ypt.import', days: [day(120)] }], { date: '2026-12-02' });
  assert.equal(S.ypt['2026-12-01'].subjects.find((x) => x.subjectId === 'maths').minutes, 120);
});

test('unknown names are reported, and map files them next time', async () => {
  const S = fixture();
  const ops = (id, extra) => [{ id, type: 'ypt.import', ...extra, days: [{ date: '2026-12-01', subjects: [{ name: 'Mechanics', minutes: 30 }] }] }];
  let out = await applyOps(S, ops('a'), { date: '2026-12-02' });
  assert.deepEqual(out.results[0].unmatched, ['Mechanics']);
  out = await applyOps(S, ops('b', { map: { Mechanics: 'maths' } }), { date: '2026-12-02' });
  assert.equal(out.results[0].unmatched, undefined);
  assert.equal(S.ypt['2026-12-01'].subjects[0].subjectId, 'maths');
});

test('study time never counts an hour twice: the larger of YPT and the log, per day and subject', async () => {
  const S = fixture();
  S.sessions.push({ id: 's1', subjectId: 'maths', date: '2026-12-01', minutes: 45 },
    { id: 's2', subjectId: 'cs', date: '2026-12-01', minutes: 30 },
    { id: 's3', subjectId: 'german', date: '2026-11-20', minutes: 30 });
  await applyOps(S, [{ id: 'y', type: 'ypt.import', days: [{ date: '2026-12-01', subjects: [{ name: 'Maths', minutes: 90 }, { name: 'Physics', minutes: 20 }] }] }], { date: '2026-12-02' });
  const t = studyTime(S, { to: '2026-12-02' });
  assert.equal(t.from, '2026-11-26');
  assert.equal(t.days.length, 1, 'the German session is outside the week');
  assert.equal(t.total.minutes, 90 + 20 + 30);
  const maths = t.bySubject.find((b) => b.subjectId === 'maths');
  assert.deepEqual([maths.minutes, maths.ypt, maths.logged], [90, 90, 45]);
  assert.equal(t.lastYptDay, '2026-12-01');
});
