const express = require('express');

/*
 * 수강생 API (/api 아래, 로그인 필요)
 * - 목록·추가·수정·삭제, 기수 목록, 분석 뷰 통계, 엑셀 일괄 등록
 * - onDeleteStudent: 수강생을 지울 때 추천물건·이미지도 함께 정리 (recommend-api)
 */
// 설문 내용(이 값들이 모두 같으면 같은 사람·같은 설문으로 봄). 플래그·상담 메모 등 사이트에서 붙인 값은 제외
const SURVEY_KEYS = [
  'cohort',
  'name',
  'housing_type',
  'seed_amount',
  'credit_amount',
  'loan_available',
  'transfer_available',
  'investment_purpose',
  'note'
];
function surveyKey(s) {
  return JSON.stringify(SURVEY_KEYS.map(k => (typeof s[k] === 'number' ? s[k] : String(s[k] ?? '').trim())));
}
// 설문 내용이 같은 중복 수강생을 하나로 합침: 가장 먼저 등록된 사람을 남기고,
// 나머지의 추천물건은 남는 사람에게 옮기고 플래그는 합친 뒤 삭제. 합친 사람 수를 돌려줌
function mergeDuplicateStudents(db) {
  const keep = new Map();
  const drop = [];
  for (const s of [...db.students].sort((a, b) => a.id - b.id)) {
    const k = surveyKey(s);
    const first = keep.get(k);
    if (!first) {
      keep.set(k, s);
      continue;
    }
    first.flags = [...new Set([...(first.flags || []), ...(s.flags || [])])];
    for (const r of db.recommendations || []) if (r.student_id === s.id) r.student_id = first.id;
    drop.push(s.id);
  }
  if (drop.length) db.students = db.students.filter(s => !drop.includes(s.id));
  return drop.length;
}

function studentsApi({ readDB, writeDB, onDeleteStudent = () => {} }) {
  const router = express.Router();

  /* ── 수강생 목록 조회 ── */
  router.get('/students', (req, res) => {
    try {
      const db = readDB();
      let list = db.students;
      const { cohort, housing_type, status, search } = req.query;
      if (cohort) list = list.filter(s => s.cohort === cohort);
      if (housing_type) list = list.filter(s => s.housing_type === housing_type);
      if (status) list = list.filter(s => s.status === status);
      if (search) list = list.filter(s => s.name && s.name.includes(search));
      res.json(list);
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  /* ── 수강생 추가 ── */
  router.post('/students', (req, res) => {
    try {
      const db = readDB();
      const student = { ...req.body, id: db.nextId++ };
      db.students.push(student);
      writeDB(db);
      res.status(201).json(student);
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  /* ── 수강생 수정 ── */
  router.put('/students/:id', (req, res) => {
    try {
      const db = readDB();
      const id = parseInt(req.params.id);
      const idx = db.students.findIndex(s => s.id === id);
      if (idx === -1) return res.status(404).json({ error: '수강생을 찾을 수 없습니다.' });
      db.students[idx] = { ...db.students[idx], ...req.body, id };
      writeDB(db);
      res.json(db.students[idx]);
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  /* ── 수강생 삭제 ── */
  router.delete('/students/:id', (req, res) => {
    try {
      const db = readDB();
      const id = parseInt(req.params.id);
      const idx = db.students.findIndex(s => s.id === id);
      if (idx === -1) return res.status(404).json({ error: '수강생을 찾을 수 없습니다.' });
      db.students.splice(idx, 1);
      onDeleteStudent(db, id);
      writeDB(db);
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  /* ── 기수 목록 ── */
  router.get('/cohorts', (req, res) => {
    try {
      const db = readDB();
      const cohorts = [...new Set(db.students.map(s => s.cohort))].sort();
      res.json(cohorts);
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  /* ── 통계 ── */
  router.get('/stats', (req, res) => {
    try {
      const db = readDB();
      const s = db.students;
      const total = s.length;
      const avgSeed = total ? Math.round(s.reduce((a, x) => a + (x.seed_amount || 0), 0) / total) : 0;
      const byHousing = [...new Set(s.map(x => x.housing_type))].map(h => ({
        housing_type: h,
        n: s.filter(x => x.housing_type === h).length
      }));
      const cohorts = [...new Set(s.map(x => x.cohort))].sort();
      const byCohort = cohorts.map(c => {
        const g = s.filter(x => x.cohort === c);
        const n = h => g.filter(x => h.includes(x.housing_type)).length;
        return {
          cohort: c,
          total: g.length,
          noHouse: n(['생애최초', '무주택']),
          oneHouse: n(['1주택']),
          multi: n(['다주택']),
          avg_seed: g.length ? Math.round(g.reduce((a, x) => a + (x.seed_amount || 0), 0) / g.length) : 0
        };
      });
      const avgTotal = total
        ? Math.round(s.reduce((a, x) => a + (x.seed_amount || 0) + (x.credit_amount || 0), 0) / total)
        : 0;
      res.json({ total, avgSeed, avgTotal, byHousing, byCohort });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  /* ── 수강생 일괄 등록 ── */
  router.post('/students/bulk', (req, res) => {
    try {
      const db = readDB();
      const { students } = req.body;
      if (!Array.isArray(students) || students.length === 0)
        return res.status(400).json({ error: '등록할 수강생이 없습니다.' });
      const newStudents = students.map(s => ({
        id: db.nextId++,
        cohort: s.cohort || '',
        name: s.name || '',
        housing_type: s.housing_type || '무주택',
        seed_amount: parseInt(s.seed_amount) || 0,
        credit_amount: parseInt(s.credit_amount) || 0,
        loan_available: s.loan_available || 'unknown',
        transfer_available: s.transfer_available || 'unknown',
        investment_purpose: s.investment_purpose || 'unknown',
        note: s.note || '',
        consult_note: '',
        consult_date: '',
        status: '대기',
        flags: []
      }));
      // 설문 내용이 이미 있는 사람(또는 같은 파일 안에서 겹치는 줄)은 건너뜀 → 같은 파일을 다시 올려도 중복 없음
      const seen = new Set(db.students.map(surveyKey));
      const added = newStudents.filter(st => {
        const k = surveyKey(st);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
      db.students.push(...added);
      writeDB(db);
      res.json({ ok: true, inserted: added.length, skipped: newStudents.length - added.length });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  router.post('/seed', (req, res) => {
    try {
      const db = readDB();
      if (db.students.length > 0) return res.json({ skipped: true, count: db.students.length });
      const { students } = req.body;
      if (!Array.isArray(students)) return res.status(400).json({ error: '잘못된 형식' });
      let nextId = 1;
      db.students = students.map(s => ({ ...s, id: nextId++ }));
      db.nextId = nextId;
      writeDB(db);
      res.json({ ok: true, inserted: students.length });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  return router;
}

module.exports = studentsApi;
module.exports.mergeDuplicateStudents = mergeDuplicateStudents;
module.exports.surveyKey = surveyKey;
