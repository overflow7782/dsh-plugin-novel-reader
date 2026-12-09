// XHTML → 正文块序列（文字段 + 图片）。正则实现，不依赖 DOMParser，Node 测试里也能跑。
import { isBlockImage } from './image.js';

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', middot: '·', copy: '©' };
const BLOCK_TAGS = 'p|div|h[1-6]|li|blockquote|tr|section|article|header|footer|aside|pre|dd|dt|figcaption|table|ul|ol';

/** <img> 和 svg 里的 <image>（封面常见写法）都算图片位置。 */
const IMAGE_TAG_RE = /<(?:[a-z_][\w.-]*:)?(img|image)\b([^>]*)>/gi;

export function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : match;
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? match;
  });
}

/** 取一个属性值；带命名空间前缀的（xlink:href）也能按后缀取到。 */
function attrOf(attrs, name) {
  const m = new RegExp(`(?:^|\\s)(?:[\\w.-]+:)?${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(attrs);
  if (!m) return '';
  return decodeEntities(m[1] ?? m[2] ?? m[3] ?? '');
}

function imageOf(tagName, attrs) {
  const src = tagName.toLowerCase() === 'img' ? attrOf(attrs, 'src') : attrOf(attrs, 'href') || attrOf(attrs, 'src');
  return { src: src.trim(), alt: attrOf(attrs, 'alt').trim() };
}

function splitLines(text) {
  return decodeEntities(text)
    .split('\n')
    .map((line) => line.replace(/^[\s　 ]+|[\s　 ]+$/g, '').replace(/[ \t]+/g, ' '))
    .filter(Boolean);
}

/** 一段没有图片的 HTML → 文字行。 */
function segmentToLines(html) {
  const text = html
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, '')
    .replace(/<rt\b[\s\S]*?<\/rt>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(new RegExp(`</?(?:${BLOCK_TAGS})\\b[^>]*>`, 'gi'), '\n')
    .replace(/<[^>]*>/g, '');
  return splitLines(text);
}

function inlineText(html) {
  return decodeEntities(html.replace(/<[^>]*>/g, '')).replace(/[\s　 ]+/g, ' ').trim();
}

/** 读取第一个 h1–h3 作为候选章节标题。 */
export function htmlHeading(html) {
  const m = /<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1>/i.exec(html);
  if (!m) return '';
  const text = inlineText(m[2]);
  return text.length <= 60 ? text : '';
}

function bodyOf(html) {
  const body = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html;
  return body.replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
}

function* imageMatches(source) {
  for (const match of source.matchAll(IMAGE_TAG_RE)) {
    const { src, alt } = imageOf(match[1], match[2]);
    if (!isBlockImage(src)) continue;
    yield { start: match.index, end: match.index + match[0].length, image: { type: 'image', path: src, alt } };
  }
}

function blocksFrom(source, images) {
  const blocks = [];
  let cursor = 0;
  const pushText = (fragment) => {
    for (const line of segmentToLines(fragment)) blocks.push({ type: 'text', text: line });
  };
  for (const { start, end, image } of images) {
    pushText(source.slice(cursor, start));
    blocks.push(image);
    cursor = end;
  }
  pushText(source.slice(cursor));
  return blocks;
}

/** XHTML → 按原顺序排列的文字段和待解析的图片。 */
export function htmlToBlocks(html) {
  const source = bodyOf(html);
  return blocksFrom(source, imageMatches(source));
}

/** 图片能渲染时才分割正文，跳过的标签仍按普通标签剥掉。 */
export async function htmlToEmbeddedBlocks(html, embed) {
  const source = bodyOf(html);
  const images = [];
  for (const match of imageMatches(source)) {
    const image = await embed(match.image);
    if (image !== undefined) images.push({ start: match.start, end: match.end, image });
  }
  return blocksFrom(source, images);
}

/** @returns {string[]} 忽略图片的正文段落。 */
export function htmlToParas(html) {
  return segmentToLines(bodyOf(html));
}

/** 章节里的文字行；老版本存下的书只有 paras，这里一并兼容。 */
export function chapterParas(chapter) {
  if (Array.isArray(chapter?.blocks)) return chapter.blocks.filter((b) => b.type === 'text').map((b) => b.text);
  return Array.isArray(chapter?.paras) ? chapter.paras : [];
}

/** 章节的块序列；老书没有 blocks 时把 paras 包成文字块。 */
export function chapterBlocks(chapter) {
  if (Array.isArray(chapter?.blocks)) return chapter.blocks;
  return chapterParas(chapter).map((text) => ({ type: 'text', text }));
}
