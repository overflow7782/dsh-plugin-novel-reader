// 键盘滚动的步长：↑/↓ 挪行、PageUp/PageDown 挪屏、Home/End 到章首章尾。
// 纯函数，输入是一份「容器快照」，不碰 DOM，方便 node --test 直接测。

/** 一屏按多少比例算一页：留一点重叠，翻页时上一屏的末尾还看得见。 */
export const PAGE_RATIO = 0.9;

/** 按住 Shift 时 ↑/↓ 一次挪几行。 */
export const SHIFT_LINES = 5;

/** 量不到行高时按这个像素数挪，至少不会原地不动。 */
const LINE_FALLBACK = 20;

const finiteOr = (value, fallback) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);

/**
 * 按一次键之后该把 scrollTop 设成多少。不归本模块管的键返回 null，
 * 调用方据此决定要不要 preventDefault。
 * box: { line, scrollTop, scrollHeight, clientHeight, shift }
 */
export function keyScrollTop(key, box) {
  const line = finiteOr(box.line, 0) > 0 ? box.line : LINE_FALLBACK;
  const height = Math.max(0, finiteOr(box.clientHeight, 0));
  const max = Math.max(0, finiteOr(box.scrollHeight, 0) - height);
  const from = Math.min(max, Math.max(0, finiteOr(box.scrollTop, 0)));
  const unit = line * (box.shift === true ? SHIFT_LINES : 1);
  const page = height * PAGE_RATIO;
  let next;
  switch (key) {
    case 'ArrowDown':
      next = from + unit;
      break;
    case 'ArrowUp':
      next = from - unit;
      break;
    case 'PageDown':
      next = from + page;
      break;
    case 'PageUp':
      next = from - page;
      break;
    case 'Home':
      next = 0;
      break;
    case 'End':
      next = max;
      break;
    default:
      return null;
  }
  if (!Number.isFinite(next)) return from;
  return Math.min(max, Math.max(0, next));
}
