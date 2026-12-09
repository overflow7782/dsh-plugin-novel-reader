// epub 里的图片：扩展名 ↔ MIME、字节 → data URI、src 分类。
// 纯函数，不碰 DOM，浏览器和 node --test 都能用。

/** 单张图片上限：超过这个尺寸的插图读进 IndexedDB 太占地方，直接跳过。 */
export const IMAGE_MAX_BYTES = 4 * 1024 * 1024;

/** 一本书里所有插图的总上限：data URI 比原字节大三分之一，得留个天花板。 */
export const IMAGE_BUDGET_BYTES = 24 * 1024 * 1024;

/**
 * 认的位图格式。svg 不在表里：矢量图尺寸不定、还可能带脚本，
 * 这里只渲染「像素已经定好」的图；svg 里包着的位图由 html.js 单独取出来。
 */
export const IMAGE_MIMES = Object.freeze({
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
});

const BITMAP_TYPES = new Set(Object.values(IMAGE_MIMES));
const EXT_RE = /\.([a-z0-9]+)\s*$/i;

/** 路径的小写扩展名（不带点）；没有扩展名时返回空串。 */
export function imageExtOf(path) {
  const clean = String(path ?? '').split('#')[0].split('?')[0];
  return EXT_RE.exec(clean)?.[1].toLowerCase() ?? '';
}

/** 扩展名 → MIME；认不出（含 svg）返回空串。 */
export function imageMime(path) {
  return IMAGE_MIMES[imageExtOf(path)] ?? '';
}

/** src 是什么：包内路径 / 内联 data URI / 外链 / 空。 */
export function srcKind(src) {
  const text = String(src ?? '').trim();
  if (text === '') return 'none';
  if (/^data:/i.test(text)) return 'data';
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) || text.startsWith('//')) return 'remote';
  return 'path';
}

/**
 * 这个 src 看起来是不是一张能渲染的位图：data URI 得是位图 MIME，路径 / 外链得带位图扩展名。
 * 外链要不要真的去读是上层的事（embedImages 里会丢掉），这里只管「像不像图」。
 */
export function isBlockImage(src) {
  const text = String(src ?? '').trim();
  const kind = srcKind(text);
  if (kind === 'data') return /^data:image\/(?!svg)/i.test(text);
  if (kind === 'path' || kind === 'remote') return imageMime(text) !== '';
  return false;
}

/** 按解码字节数计算内联图大小，保存时去掉多余的编码字符。 */
export function parseInlineImage(src) {
  const comma = src.indexOf(',');
  if (comma < 0) return null;
  const header = src.slice(5, comma);
  const mime = header.split(';', 1)[0].toLowerCase();
  if (!BITMAP_TYPES.has(mime)) return null;

  const data = src.slice(comma + 1).split('#', 1)[0];
  const escape = /%([0-9a-f]{2})/gi;
  if (!/;base64$/i.test(header)) {
    const bytes = new TextEncoder().encode(data.replace(escape, 'x')).length;
    return { bytes, src: 'data:' + mime + ',' + data };
  }

  const payload = data.replace(escape, (_, byte) => String.fromCharCode(parseInt(byte, 16))).replace(/[ \t\n\r\f]/g, '');
  const encoded = payload.replace(/={1,2}$/, '');
  if (/[^A-Za-z0-9+/]/.test(encoded) || encoded.length % 4 === 1) return null;
  if (encoded.length !== payload.length && payload.length % 4 !== 0) return null;
  return { bytes: Math.floor(encoded.length * 3 / 4), src: 'data:' + mime + ';base64,' + payload };
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** 字节 → base64。自己写是为了不依赖 btoa（大图会爆栈）和 Buffer（浏览器里没有）。 */
export function bytesToBase64(bytes) {
  let out = '';
  let i = 0;
  const n = bytes.length;
  for (; i + 2 < n; i += 3) {
    const v = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += B64[(v >> 18) & 63] + B64[(v >> 12) & 63] + B64[(v >> 6) & 63] + B64[v & 63];
  }
  const rest = n - i;
  if (rest === 1) {
    const v = bytes[i] << 16;
    out += B64[(v >> 18) & 63] + B64[(v >> 12) & 63] + '==';
  } else if (rest === 2) {
    const v = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out += B64[(v >> 18) & 63] + B64[(v >> 12) & 63] + B64[(v >> 6) & 63] + '=';
  }
  return out;
}

/** 按文件头嗅探位图类型；嗅不出返回空串。 */
export function sniffImageMime(bytes) {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif';
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
  if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) return 'image/avif';
  return '';
}

/** 字节 + 文件名 → data URI。文件名的扩展名优先（epub 作者按它写的），认不出再看文件头。 */
export function dataUriOf(bytes, path) {
  const mime = imageMime(path) || sniffImageMime(bytes) || 'application/octet-stream';
  return `data:${mime};base64,${bytesToBase64(bytes)}`;
}
