// 两种阅读面共用的 hooks 与小组件。React / h 由构建前言提供（宿主的 react）。
/* global React, h */
import { readerStore, importFiles, reportProgress, initReader } from './state.js';
import { fracAt, scrollTopFor } from '../core/scroll-frac.js';
import { chapterBlocks } from '../core/html.js';
import { settingsStore } from './settings.js';
import { t } from './i18n.js';
import { PlusIcon } from './icons.js';

export function useReader() {
  return React.useSyncExternalStore(readerStore.subscribe, readerStore.get);
}

export function useSettings() {
  return React.useSyncExternalStore(settingsStore.subscribe, settingsStore.get);
}

export function useInitReader() {
  React.useEffect(() => {
    void initReader();
  }, []);
}

/**
 * 打开系统文件选择框。input 不挂在 React 树上：悬停窗在对话框弹出时会因鼠标移开而卸载，
 * 挂在树上的 input 会跟着丢掉 change 事件。
 */
export function pickFiles() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.txt,.epub';
  input.multiple = true;
  input.onchange = () => {
    if (input.files && input.files.length > 0) void importFiles(input.files);
  };
  input.click();
}

/** 元素是否在可视区（侧栏页签被切走、侧栏收起时为 false）。 */
export function useVisible(ref) {
  const [visible, setVisible] = React.useState(true);
  React.useEffect(() => {
    const el = ref.current;
    if (el === null || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => setVisible(entries.some((entry) => entry.isIntersecting)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return visible;
}

/** 只有文字块参与进度定位：图片块没有 data-i，跳段时跳过它们。 */
function paraNodes(el) {
  return el.querySelectorAll('p[data-i]');
}

function scrollToPara(el, para, frac) {
  if (para <= 0 && !(frac > 0)) {
    el.scrollTop = 0;
    return;
  }
  const node = el.querySelector(`p[data-i="${para}"]`);
  el.scrollTop = node === null ? el.scrollHeight : scrollTopFor(node.offsetTop, node.offsetHeight, frac);
}

/** 二分找视口顶部的第一个段落，顺带算出滚进了这段的多少。 */
function topSpot(el) {
  const nodes = paraNodes(el);
  if (nodes.length === 0) return { para: 0, frac: 0 };
  if (el.scrollTop + el.clientHeight >= el.scrollHeight - 2) return { para: nodes.length - 1, frac: 1 };
  const top = el.scrollTop + 4;
  let lo = 0;
  let hi = nodes.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const node = nodes[mid];
    if (node.offsetTop + node.offsetHeight > top) hi = mid;
    else lo = mid + 1;
  }
  const node = nodes[lo];
  return { para: lo, frac: fracAt(node.offsetTop, node.offsetHeight, el.scrollTop) };
}

/**
 * 章节滚动容器：显式跳转 / 换书 / 重新可见时定位到当前进度，滚动时回报进度。
 * @returns onScroll 处理函数
 */
export function useChapterScroll(ref, reader, visible) {
  const { book, progress, jump } = reader;
  React.useLayoutEffect(() => {
    if (!visible || book === null || ref.current === null) return;
    const spot = readerStore.get().progress;
    scrollToPara(ref.current, spot.para, spot.frac);
  }, [book, jump, progress.chapter, visible]);
  const frame = React.useRef(0);
  return React.useCallback(() => {
    if (frame.current !== 0) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const el = ref.current;
      const current = readerStore.get();
      if (el !== null && current.book !== null) {
        const spot = topSpot(el);
        reportProgress(current.progress.chapter, spot.para, spot.frac);
      }
    });
  }, []);
}

/**
 * 章节正文。epub 里的插图按原顺序插在段落之间；老书只有 paras，走文字块这条分支。
 * data-i 只给文字块：进度按「第几段字」记，插图多少张都不影响已存的阅读进度。
 */
export const ChapterText = React.memo(function ChapterText({ chapter }) {
  const blocks = chapterBlocks(chapter);
  let para = -1;
  const children = blocks.map((block, i) => {
    if (block.type === 'image') {
      return h('img', {
        key: `i${i}`,
        className: 'nr-img',
        src: block.src,
        alt: block.alt ?? '',
        loading: 'lazy',
        decoding: 'async',
        // 图裂了就藏起来，不留一个空白框。不直接 remove：那会让 React 下次 diff 找不到节点。
        onError: (event) => {
          event.currentTarget.style.display = 'none';
        },
      });
    }
    para += 1;
    return h('p', { key: `p${i}`, className: 'nr-para', 'data-i': para }, block.text);
  });
  return h(React.Fragment, null, h('h2', { className: 'nr-chapter-title' }, chapter.title), children);
});

/** 点击或拖入导入。拖放会 stopPropagation，避免被 DSH 当成会话附件。 */
export function ImportZone() {
  const reader = useReader();
  const [over, setOver] = React.useState(false);
  const stop = (event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  return h(
    'div',
    {
      className: 'nr-drop nr-muted',
      role: 'button',
      tabIndex: 0,
      'data-over': over || undefined,
      onClick: pickFiles,
      onKeyDown: (event) => {
        if (event.key === 'Enter' || event.key === ' ') pickFiles();
      },
      onDragEnter: (event) => {
        stop(event);
        setOver(true);
      },
      onDragOver: stop,
      onDragLeave: (event) => {
        stop(event);
        setOver(false);
      },
      onDrop: (event) => {
        stop(event);
        setOver(false);
        if (event.dataTransfer?.files?.length) void importFiles(event.dataTransfer.files);
      },
    },
    h(PlusIcon, { size: 18 }),
    h('span', null, reader.busy === 'import' ? t('importing') : t('importHint')),
  );
}

/** 渲染出错时只吞掉本插件的那一块，不影响宿主界面。 */
export class Boundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error) {
    console.error('[novel-reader] render failed', error);
  }
  render() {
    return this.state.failed ? (this.props.fallback ?? null) : this.props.children;
  }
}
