const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const studentsApi = require('../server/students-api');
const { mergeDuplicateStudents } = studentsApi;

const base = {
  cohort: '58기',
  name: '마우현',
  housing_type: '생애최초',
  seed_amount: 50000,
  credit_amount: 0,
  loan_available: 'unknown',
  transfer_available: 'N',
  investment_purpose: 'unknown',
  note: ''
};

test('엑셀 일괄 등록: 설문 내용이 같은 사람은 건너뜀, 바뀐 사람은 추가', async () => {
  let db = { students: [{ ...base, id: 1, flags: [] }], nextId: 2 };
  const app = express();
  app.use(express.json());
  app.use('/api', studentsApi({ readDB: () => JSON.parse(JSON.stringify(db)), writeDB: d => (db = d) }));
  const srv = await new Promise(ok => {
    const s = app.listen(0, () => ok(s));
  });
  try {
    const url = `http://127.0.0.1:${srv.address().port}/api/students/bulk`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        students: [base, base, { ...base, seed_amount: 60000 }, { ...base, name: '김앵두', seed_amount: 1500 }]
      })
    });
    const body = await res.json();
    assert.deepEqual([body.inserted, body.skipped], [2, 2]);
    assert.equal(db.students.length, 3);
    assert.equal(new Set(db.students.map(s => s.id)).size, 3);
  } finally {
    srv.close();
  }
});

test('기존 중복 합치기: 먼저 등록된 사람만 남기고 추천물건·플래그는 옮김', () => {
  const db = {
    students: [
      { ...base, id: 5, flags: ['기대출'] },
      { ...base, id: 9, flags: ['명의활용'] },
      { ...base, id: 7, flags: [], seed_amount: 60000 },
      { ...base, id: 3, flags: [] }
    ],
    recommendations: [
      { id: 1, student_id: 5 },
      { id: 2, student_id: 9 },
      { id: 3, student_id: 7 }
    ]
  };
  assert.equal(mergeDuplicateStudents(db), 2);
  assert.deepEqual(db.students.map(s => s.id).sort(), [3, 7]);
  assert.deepEqual(db.students.find(s => s.id === 3).flags.sort(), ['기대출', '명의활용']);
  assert.deepEqual(
    db.recommendations.map(r => r.student_id),
    [3, 3, 7]
  );
  assert.equal(mergeDuplicateStudents(db), 0);
});
