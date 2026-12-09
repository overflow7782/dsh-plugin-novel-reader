// EPUB 解析：container.xml → OPF（元数据 / manifest / spine）→ 目录（nav 或 NCX）→ 按 spine 读正文。
import { readZip } from './zip.js';
import { decodeEntities, htmlHeading, htmlToEmbeddedBlocks } from './html.js';
import { IMAGE_BUDGET_BYTES, IMAGE_MAX_BYTES, dataUriOf, parseInlineImage, srcKind } from './image.js';

function xmlAttr(tag, name) {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag);
  return m ? decodeEntities(m[1] ?? m[2]) : undefined;
}

function xmlText(xml, tag) {
  const m = new RegExp(`<(?:\\w+:)?${tag}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${tag}>`, 'i').exec(xml);
  return m ? decodeEntities(m[1].replace(/<[^>]*>/g, '')).trim() : '';
}

function dirOf(path) {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i + 1);
}

/** 以 base 所在目录解析相对路径，去掉 #fragment 与 ?query。 */
export function resolvePath(base, rel) {
  let href = rel.split('#')[0].split('?')[0];
  try {
    href = decodeURIComponent(href);
  } catch {
    // keep raw
  }
  const parts = (href.startsWith('/') ? href.slice(1) : dirOf(base) + href).split('/');
  const out = [];
  for (const part of parts) {
    if (part === '..') out.pop();
    else if (part !== '.' && part !== '') out.push(part);
  }
  return out.join('/');
}

/** 整章没有插图时保留 paras；已有插图的章节继续按块追加。 */
function appendBlocks(chapter, blocks) {
  if (chapter.blocks !== undefined) {
    for (const block of blocks) chapter.blocks.push(block);
  } else if (blocks.some((block) => block.type === 'image')) {
    chapter.blocks = chapter.paras.map((text) => ({ type: 'text', text })).concat(blocks);
    delete chapter.paras;
  } else {
    for (const block of blocks) chapter.paras.push(block.text);
  }
}

function tocFromNav(html, navPath) {
  const nav = /<nav\b[^>]*(?:epub:)?type\s*=\s*["'][^"']*\btoc\b[^"']*["'][^>]*>([\s\S]*?)<\/nav>/i.exec(html)?.[1] ?? html;
  const toc = [];
  for (const m of nav.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = xmlAttr(m[1], 'href');
    const label = decodeEntities(m[2].replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
    if (href && label) toc.push({ path: resolvePath(navPath, href), label });
  }
  return toc;
}

function tocFromNcx(xml, ncxPath) {
  const toc = [];
  for (const m of xml.matchAll(/<navLabel\b[^>]*>\s*<text\b[^>]*>([\s\S]*?)<\/text>[\s\S]*?<content\b([^>]*)\/?>/gi)) {
    const src = xmlAttr(m[2], 'src');
    const label = decodeEntities(m[1].replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
    if (src && label) toc.push({ path: resolvePath(ncxPath, src), label });
  }
  return toc;
}

async function readImage(path, zip, budget) {
  const read = zip.get(path);
  if (read === undefined) return undefined;
  let bytes;
  try {
    bytes = await read(Math.min(IMAGE_MAX_BYTES, budget.remaining));
  } catch {
    return undefined;
  }
  budget.remaining -= bytes.length;
  return dataUriOf(bytes, path);
}

async function embedImage(block, basePath, zip, budget, cache) {
  const kind = srcKind(block.path);
  // 插件不联网：外链一律不读。
  if (kind === 'remote' || kind === 'none') return undefined;
  if (kind === 'data') {
    const image = parseInlineImage(block.path);
    if (image === null || image.bytes === 0 || image.bytes > IMAGE_MAX_BYTES || image.bytes > budget.remaining) return undefined;
    budget.remaining -= image.bytes;
    return { type: 'image', src: image.src, alt: block.alt };
  }

  const path = resolvePath(basePath, block.path);
  if (!cache.has(path)) cache.set(path, readImage(path, zip, budget));
  const src = await cache.get(path);
  if (src === undefined) return undefined;
  return { type: 'image', src, alt: block.alt };
}

/** 把已切分正文中的图片解析为 data URI。 */
export async function embedImages(blocks, basePath, zip, budget = { remaining: IMAGE_BUDGET_BYTES }, cache = new Map()) {
  const out = [];
  for (const block of blocks) {
    const embedded = block.type === 'image' ? await embedImage(block, basePath, zip, budget, cache) : block;
    if (embedded !== undefined) out.push(embedded);
  }
  return out;
}

/**
 * @param {Uint8Array} bytes
 * @returns {Promise<{ title: string, author: string, chapters: ({ title: string, paras: string[] } | { title: string, blocks: { type: string, [key: string]: any }[] })[] }>}
 */
export async function parseEpub(bytes) {
  const zip = readZip(bytes);
  const utf8 = new TextDecoder('utf-8');
  const readText = async (path) => {
    const read = zip.get(path);
    if (read === undefined) throw new Error(`epub 缺少文件：${path}`);
    return utf8.decode(await read());
  };

  const container = await readText('META-INF/container.xml');
  const rootTag = /<rootfile\b[^>]*>/i.exec(container)?.[0];
  const opfPath = rootTag ? xmlAttr(rootTag, 'full-path') : undefined;
  if (!opfPath) throw new Error('epub 缺少 OPF 声明');
  const opf = await readText(opfPath);

  const manifest = new Map();
  for (const m of opf.matchAll(/<(?:\w+:)?item\b[^>]*>/gi)) {
    const id = xmlAttr(m[0], 'id');
    const href = xmlAttr(m[0], 'href');
    if (id && href) manifest.set(id, { path: resolvePath(opfPath, href), type: xmlAttr(m[0], 'media-type') ?? '', props: xmlAttr(m[0], 'properties') ?? '' });
  }
  const spineTag = /<(?:\w+:)?spine\b[^>]*>/i.exec(opf)?.[0] ?? '';
  const spine = [...opf.matchAll(/<(?:\w+:)?itemref\b[^>]*>/gi)]
    .filter((m) => xmlAttr(m[0], 'linear') !== 'no')
    .map((m) => manifest.get(xmlAttr(m[0], 'idref') ?? ''))
    .filter((item) => item !== undefined && /html|xml/i.test(item.type || 'html'));

  let toc = [];
  const navItem = [...manifest.values()].find((item) => /\bnav\b/.test(item.props));
  const ncxItem = manifest.get(xmlAttr(spineTag, 'toc') ?? '') ?? [...manifest.values()].find((item) => item.type === 'application/x-dtbncx+xml');
  try {
    if (navItem) toc = tocFromNav(await readText(navItem.path), navItem.path);
    if (toc.length === 0 && ncxItem) toc = tocFromNcx(await readText(ncxItem.path), ncxItem.path);
  } catch {
    toc = [];
  }
  const labelOf = new Map();
  for (const entry of toc) if (!labelOf.has(entry.path)) labelOf.set(entry.path, entry.label);

  const chapters = [];
  // 插图配额和缓存都在整本书里共用：同一张图换个章节再出现时不再读一遍 zip、也不再扣一次配额。
  const budget = { remaining: IMAGE_BUDGET_BYTES };
  const imageCache = new Map();
  for (const item of spine) {
    if (navItem && item.path === navItem.path) continue;
    let html;
    try {
      html = await readText(item.path);
    } catch {
      continue;
    }
    const blocks = await htmlToEmbeddedBlocks(html, (block) => embedImage(block, item.path, zip, budget, imageCache));
    if (blocks.length === 0) continue;
    const label = labelOf.get(item.path);
    const prev = chapters[chapters.length - 1];
    if (label === undefined && labelOf.size > 0 && prev !== undefined) {
      appendBlocks(prev, blocks);
      continue;
    }
    const title = label ?? (htmlHeading(html) || `第 ${chapters.length + 1} 节`);
    // 首段正好是章节标题时去掉，免得标题重复一遍。
    if (blocks[0]?.type === 'text' && blocks[0].text === title) blocks.shift();
    const chapter = { title, paras: [] };
    appendBlocks(chapter, blocks);
    chapters.push(chapter);
  }
  if (chapters.length === 0) throw new Error('epub 中没有可读的正文');
  return { title: xmlText(opf, 'title'), author: xmlText(opf, 'creator'), chapters };
}
