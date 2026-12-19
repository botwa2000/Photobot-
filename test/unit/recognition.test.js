'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateResult, similarity, normalize, FaceSet, OBJECT_TAGS } = require('../../src/main/recognition');

const vec = (seed) => Float32Array.from({ length: 128 }, (_, i) => Math.abs(Math.sin(seed * 31 + i * (1 + seed / 7))));

test('analyzer results are validated before they are stored', () => {
  assert.equal(validateResult(null), null);
  assert.equal(validateResult({ faces: 'x', objects: [] }), null);
  const ok = validateResult({ faces: [{ box: [0.1, 0.2, 0.3, 0.4], score: 0.9, emb: vec(1) }], objects: [{ label: 'dog', score: 0.8 }] });
  assert.equal(ok.faces.length, 1);
  assert.equal(ok.objects[0].label, 'dog');
  // Wrong sizes, NaN, out-of-range boxes and floods are dropped.
  const bad = validateResult({
    faces: [
      { box: [0, 0, 1, 1], emb: new Float32Array(10) },
      { box: [5, 0, 1, 1], emb: vec(2) },
      { box: [0, 0, 1, 1], emb: Float32Array.from(vec(3), (x, i) => (i === 7 ? NaN : x)) },
      ...Array.from({ length: 100 }, () => ({ box: [0, 0, 0.1, 0.1], emb: vec(4) })),
    ],
    objects: [{ label: 'x'.repeat(100), score: 1 }, { label: 'cat', score: NaN }],
  });
  assert.ok(bad.faces.length <= 50);
  assert.ok(bad.faces.every((f) => f.emb.length === 128));
  assert.equal(bad.objects.length, 0);
});

test('face similarity behaves like a similarity', () => {
  const a = normalize(vec(1));
  const b = normalize(vec(9));
  assert.ok(Math.abs(similarity(a, a) - 1) < 1e-5);
  const s = similarity(a, b);
  assert.ok(s >= 0 && s < 1);
  assert.equal(similarity(a, b), similarity(b, a));
});

test('a person is matched against example faces, not an average', () => {
  const set = new FaceSet(3);
  const n = (x) => normalize(vec(x));
  set.add(n(1));
  set.add(n(2));
  assert.ok(set.score(n(1)) > set.score(n(50)));
  for (let i = 0; i < 10; i++) set.add(n(100 + i));
  assert.equal(set.list.length, 3, 'examples are capped');
});

test('only friendly, non-sensitive object labels become tags', () => {
  assert.equal(OBJECT_TAGS.dog, 'dog');
  assert.equal(OBJECT_TAGS.person, undefined, 'person is not a tag (faces handle people)');
  assert.equal(OBJECT_TAGS.toilet, undefined);
});
