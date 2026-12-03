import test from 'node:test';
import assert from 'node:assert/strict';
import { PAGE_RATIO, SHIFT_LINES, keyScrollTop } from '../src/core/key-step.js';

/** 一个能装 5 屏、行高 20px 的滚动容器。 */
const box = (patch = {}) => ({ line: 20, scrollTop: 200, scrollHeight: 2000, clientHeight: 400, shift: false, ...patch });

test('↓ 挪一行', () => {
  assert.equal(keyScrollTop('ArrowDown', box()), 220);
});

test('↑ 挪一行', () => {
  assert.equal(keyScrollTop('ArrowUp', box()), 180);
});

test('按住 Shift 一次挪几行', () => {
  const far = 200 + 20 * SHIFT_LINES;
  assert.equal(keyScrollTop('ArrowDown', box({ shift: true })), far);
  assert.equal(keyScrollTop('ArrowUp', box({ shift: true })), 200 - 20 * SHIFT_LINES);
});

test('↑ 挪到顶就停在 0', () => {
  assert.equal(keyScrollTop('ArrowUp', box({ scrollTop: 5 })), 0);
});

test('↓ 挪到底就停在最大滚动量', () => {
  assert.equal(keyScrollTop('ArrowDown', box({ scrollTop: 1595 })), 1600);
});

test('PageDown / PageUp 挪一屏', () => {
  const page = Math.round(400 * PAGE_RATIO);
  assert.equal(keyScrollTop('PageDown', box({ scrollTop: 500 })), 500 + page);
  assert.equal(keyScrollTop('PageUp', box({ scrollTop: 500 })), 500 - page);
});

test('PageUp 翻过头就停在章首', () => {
  assert.equal(keyScrollTop('PageUp', box({ scrollTop: 100 })), 0);
});

test('Home 到章首、End 到章尾', () => {
  assert.equal(keyScrollTop('Home', box()), 0);
  assert.equal(keyScrollTop('End', box()), 1600);
});

test('不归本模块管的键返回 null', () => {
  for (const key of ['ArrowLeft', 'ArrowRight', 'Enter', 'a', 'Escape', '']) {
    assert.equal(keyScrollTop(key, box()), null);
  }
});

test('内容比容器还短时只有一个位置 0', () => {
  assert.equal(keyScrollTop('ArrowDown', box({ scrollTop: 0, scrollHeight: 300 })), 0);
  assert.equal(keyScrollTop('End', box({ scrollTop: 0, scrollHeight: 300 })), 0);
});

test('尺寸或位置是非法值时不炸', () => {
  for (const patch of [{ line: 0 }, { line: Number.NaN }, { scrollHeight: Number.NaN }, { clientHeight: Number.NaN }, { scrollTop: Number.NaN }]) {
    const top = keyScrollTop('ArrowDown', box(patch));
    assert.ok(top === null || Number.isFinite(top), JSON.stringify(patch) + ' -> ' + top);
  }
});

test('本来就是小数像素时保留小数，不抖', () => {
  assert.equal(keyScrollTop('ArrowDown', box({ scrollTop: 200.5, line: 21.5 })), 222);
});
