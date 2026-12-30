const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = readFileSync(path.join(__dirname, '../offscreen/assignment.js'), 'utf8');
const assign = vm.runInNewContext(source + '\nfindBestTargetAssignment');
const match = rows => assign(rows.map(scores => ({ scores })), rows[0].length);

test('一对一匹配会避开局部最优，并计算次优分差', () => {
  const result = match([[-1, -2], [-2, -8], [-5, -4]]);
  assert.deepEqual(Array.from(result.assignments), [1, 0]);
  assert.equal(result.score, -4);
  assert.equal(result.margin, 1);
});

test('相同目标分别分配到不同候选框，等分时分差为零', () => {
  const result = match([[-1, -1], [-2, -2]]);
  assert.equal(new Set(result.assignments).size, 2);
  assert.equal(result.margin, 0);
});

test('没有目标、候选框不足或无法建立完整匹配时不返回部分结果', () => {
  assert.equal(match([[]]), null);
  assert.equal(match([[1, 2]]), null);
  assert.equal(match([[0, 0], [-Infinity, NaN]]), null);
});

test('较长的提示可以从更多候选框中按目标顺序分配位置', () => {
  const expected = [13, 0, 9, 4, 12, 3, 1, 11, 5, 8, 7, 6];
  const result = match(Array.from({ length: 14 }, (_, i) => expected.map(j => i === j ? 0 : -10)));
  assert.deepEqual(Array.from(result.assignments), expected);
  assert.equal(result.margin, 10);
});
