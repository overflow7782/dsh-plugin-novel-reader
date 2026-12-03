import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { IMAGE_MAX_BYTES, IMAGE_BUDGET_BYTES, imageMime, isBlockImage, srcKind, bytesToBase64, dataUriOf, imageExtOf } from '../src/core/image.js';
import { chapterBlocks, chapterParas, htmlToBlocks, htmlToParas } from '../src/core/html.js';
import { embedImages, parseEpub } from '../src/core/epub.js';

/** 1×1 的 PNG，够真实解出文件头。 */
const PNG_BYTES = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);

/** 写一个最小 zip：每个条目可选 store / deflate。 */
function makeZip(files) {
  const enc = new TextEncoder();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, body, deflate] of files) {
    const nameBytes = enc.encode(name);
    const raw = typeof body === 'string' ? enc.encode(body) : body;
    const data = deflate ? new Uint8Array(deflateRawSync(raw)) : raw;
    const method = deflate ? 8 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const cdSize = centrals.reduce((n, b) => n + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, ...centrals, eocd]));
}

const readZipForTest = (bytes) => {
  // 复用生产实现：这里只要能按路径取字节。
  return import('../src/core/zip.js').then((m) => m.readZip(bytes));
};

// ── 图片格式与地址分类 ─────────────────────────────────────────────

test('imageMime 认常见位图扩展名，大小写与查询串都不影响', () => {
  assert.equal(imageMime('a/b/cover.JPG'), 'image/jpeg');
  assert.equal(imageMime('cover.jpeg'), 'image/jpeg');
  assert.equal(imageMime('pic.png'), 'image/png');
  assert.equal(imageMime('anim.GIF'), 'image/gif');
  assert.equal(imageMime('x.webp'), 'image/webp');
  assert.equal(imageMime('x.bmp'), 'image/bmp');
  assert.equal(imageMime('x.avif'), 'image/avif');
});

test('imageMime 对矢量图与非图片返回空串', () => {
  assert.equal(imageMime('cover.svg'), '');
  assert.equal(imageMime('text/ch1.xhtml'), '');
  assert.equal(imageMime('noext'), '');
});

test('imageExtOf 取不到扩展名时给出空串', () => {
  assert.equal(imageExtOf('A/B/Cover.PNG'), 'png');
  assert.equal(imageExtOf('noext'), '');
  assert.equal(imageExtOf(''), '');
});

test('srcKind 分清包内路径、data URI 与外链', () => {
  assert.equal(srcKind('images/a.png'), 'path');
  assert.equal(srcKind('../images/a.png'), 'path');
  assert.equal(srcKind('data:image/png;base64,AAAA'), 'data');
  assert.equal(srcKind('data:image/svg+xml;base64,AAAA'), 'data');
  assert.equal(srcKind('https://example.com/a.png'), 'remote');
  assert.equal(srcKind('http://example.com/a.png'), 'remote');
  assert.equal(srcKind('//example.com/a.png'), 'remote');
  assert.equal(srcKind(''), 'none');
  assert.equal(srcKind(undefined), 'none');
});

test('位图 data URI 才算图片，SVG data URI 不算', () => {
  assert.equal(isBlockImage('data:image/png;base64,AAAA'), true);
  assert.equal(isBlockImage('data:image/jpeg;base64,AAAA'), true);
  assert.equal(isBlockImage('data:image/svg+xml;base64,AAAA'), false);
  assert.equal(isBlockImage('cover.png'), true);
  assert.equal(isBlockImage('cover.svg'), false);
  assert.equal(isBlockImage('text.xhtml'), false);
});

test('bytesToBase64 与 Buffer 对得上，包括空和超长', () => {
  assert.equal(bytesToBase64(new Uint8Array([])), '');
  const small = Uint8Array.from([0, 1, 2, 250, 251, 252, 253, 254, 255]);
  assert.equal(bytesToBase64(small), Buffer.from(small).toString('base64'));
  const big = new Uint8Array(70000);
  for (let i = 0; i < big.length; i++) big[i] = (i * 37) & 0xff;
  assert.equal(bytesToBase64(big), Buffer.from(big).toString('base64'));
});

test('dataUriOf 按扩展名给 mime，认不出的按字节嗅探', () => {
  assert.equal(dataUriOf(PNG_BYTES, 'cover.png'), 'data:image/png;base64,' + Buffer.from(PNG_BYTES).toString('base64'));
  assert.equal(dataUriOf(PNG_BYTES, 'cover.webp').startsWith('data:image/webp;base64,'), true);
  // 没扩展名 / 扩展名与内容不一致时看文件头
  assert.equal(dataUriOf(PNG_BYTES, 'blob').startsWith('data:image/png;base64,'), true);
  assert.equal(dataUriOf(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]), 'blob').startsWith('data:image/jpeg;base64,'), true);
  assert.equal(dataUriOf(Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]), 'blob').startsWith('data:image/gif;base64,'), true);
});

test('体积上限是理性值：单图 ≤ 4MB，整本 ≤ 24MB', () => {
  assert.equal(IMAGE_MAX_BYTES, 4 * 1024 * 1024);
  assert.equal(IMAGE_BUDGET_BYTES, 24 * 1024 * 1024);
});

// ── HTML 切块 ────────────────────────────────────────────────────

const xhtml = (body) => `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title></head><body>${body}</body></html>`;

test('htmlToBlocks 把段落与图片按出现顺序切开', () => {
  const blocks = htmlToBlocks(xhtml('<p>前文</p><div class="pic"><img src="images/a.png" alt="插图"/></div><p>后文</p>'));
  assert.deepEqual(blocks, [
    { type: 'text', text: '前文' },
    { type: 'image', path: 'images/a.png', alt: '插图' },
    { type: 'text', text: '后文' },
  ]);
});

test('htmlToBlocks 认得 <svg><image href> 这种封面写法', () => {
  const blocks = htmlToBlocks(xhtml('<svg viewBox="0 0 100 150"><image xlink:href="cover.jpg" width="100"/></svg>'));
  assert.deepEqual(blocks, [{ type: 'image', path: 'cover.jpg', alt: '' }]);
});

test('htmlToBlocks 对没有正文的纯图片页也给出图片块', () => {
  const blocks = htmlToBlocks(xhtml('<img src="cover.png"/>'));
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, 'image');
});

test('htmlToBlocks 丢掉不是位图的 src：图省事但有代价的写法不认', () => {
  assert.deepEqual(htmlToBlocks(xhtml('<img src="cover.svg"/>')), []);
  assert.deepEqual(htmlToBlocks(xhtml('<img/>')), []);
});

test('htmlToBlocks 保留 data URI 图片，原样不落地', () => {
  const blocks = htmlToBlocks(xhtml('<img src="data:image/png;base64,AAAA"/>'));
  assert.deepEqual(blocks, [{ type: 'image', path: 'data:image/png;base64,AAAA', alt: '' }]);
});

test('htmlToBlocks 把外链图片也留成路径，交给上层判断丢不丢', () => {
  assert.deepEqual(htmlToBlocks(xhtml('<img src="https://x.test/a.png"/>')), [{ type: 'image', path: 'https://x.test/a.png', alt: '' }]);
});

test('htmlToBlocks 连续文字块之间不会被图片撑开空段', () => {
  const blocks = htmlToBlocks(xhtml('<p>一</p><p>二</p><img src="a.png"/><p>三</p>'));
  assert.deepEqual(blocks, [
    { type: 'text', text: '一' },
    { type: 'text', text: '二' },
    { type: 'image', path: 'a.png', alt: '' },
    { type: 'text', text: '三' },
  ]);
});

test('htmlToParas 是 htmlToBlocks 的纯文本投影，语义不变', () => {
  const html = xhtml('<h1>标题</h1><p>　a &amp; b</p><div>c<br/>d</div><script>x()</script><img src="a.png"/>');
  assert.deepEqual(htmlToParas(html), ['标题', 'a & b', 'c', 'd']);
});

// ── 老书兼容：只有 paras 的章节 ───────────────────────────────────

test('chapterParas / chapterBlocks 认得只有 paras 的老章节', () => {
  const legacy = { title: '旧章', paras: ['一', '二'] };
  assert.deepEqual(chapterParas(legacy), ['一', '二']);
  assert.deepEqual(chapterBlocks(legacy), [
    { type: 'text', text: '一' },
    { type: 'text', text: '二' },
  ]);
});

test('chapterBlocks 优先用 blocks，文字块投影与 blocks 一致', () => {
  const chapter = {
    title: '新章',
    blocks: [
      { type: 'text', text: '前' },
      { type: 'image', src: 'data:image/png;base64,AAAA', alt: '' },
      { type: 'text', text: '后' },
    ],
  };
  assert.deepEqual(chapterParas(chapter), ['前', '后']);
  assert.equal(chapterBlocks(chapter).length, 3);
});

test('章节对象缺字段时不炸', () => {
  for (const value of [undefined, null, {}, { paras: undefined }, { blocks: undefined }]) {
    assert.deepEqual(chapterParas(value), []);
    assert.deepEqual(chapterBlocks(value), []);
  }
});

// ── 从 epub 里把图片取出来 ────────────────────────────────────────

const opf = (extraItems) => `<package><metadata><dc:title>图册</dc:title></metadata><manifest>
  <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
  <item id="c1" href="Text/ch1.xhtml" media-type="application/xhtml+xml"/>
  ${extraItems}
</manifest><spine><itemref idref="c1"/></spine></package>`;

function imageEpub(body, files = []) {
  return makeZip([
    ['mimetype', 'application/epub+zip', false],
    ['META-INF/container.xml', '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>', true],
    ['OEBPS/content.opf', opf('<item id="i1" href="Images/a.png" media-type="image/png"/>'), true],
    ['OEBPS/nav.xhtml', xhtml('<nav epub:type="toc"><ol><li><a href="Text/ch1.xhtml">插图章</a></li></ol></nav>'), true],
    ['OEBPS/Text/ch1.xhtml', xhtml(body), true],
    ...files,
  ]);
}

test('没有插图的章节仍然只存 paras，老书与 books 表不用迁移', async () => {
  const book = await parseEpub(imageEpub('<p>纯文字一章</p>'));
  assert.deepEqual(book.chapters[0], { title: '插图章', paras: ['纯文字一章'] });
});

test('有插图的章节改存 blocks，图片按原顺序插在段落之间', async () => {
  const bytes = imageEpub('<p>前</p><img src="../Images/a.png"/><p>后</p>', [['OEBPS/Images/a.png', PNG_BYTES, false]]);
  const book = await parseEpub(bytes);
  const blocks = book.chapters[0].blocks;
  assert.equal(blocks.length, 3);
  assert.deepEqual(blocks.map((b) => b.type), ['text', 'image', 'text']);
  assert.ok(blocks[1].src.startsWith('data:image/png;base64,'));
  assert.equal(book.chapters[0].paras, undefined, '有图时不再重复存一份文字');
});

test('封面写成 <svg><image> 时也能取到里面的位图', async () => {
  const cover = xhtml('<div><svg viewBox="0 0 600 800" preserveAspectRatio="xMidYMid meet"><image width="600" height="800" xlink:href="cover.jpg"/></svg></div>');
  const blocks = htmlToBlocks(cover);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, 'image');
  assert.equal(blocks[0].path, 'cover.jpg');

  const book = await parseEpub(imageEpub('<div><svg><image xlink:href="../Images/a.png"/></svg></div>', [['OEBPS/Images/a.png', PNG_BYTES, false]]));
  assert.equal(book.chapters[0].blocks.length, 1);
  assert.ok(book.chapters[0].blocks[0].src.startsWith('data:image/png;base64,'));
});

test('embedImages 把相对路径的图片读成 data URI', async () => {
  const bytes = imageEpub('<p>看图</p><img src="../Images/a.png" alt="图一"/>', [['OEBPS/Images/a.png', PNG_BYTES, false]]);
  const zip = await readZipForTest(bytes);
  const source = 'OEBPS/Text/ch1.xhtml';
  const blocks = await embedImages(htmlToBlocks(xhtml('<p>看图</p><img src="../Images/a.png" alt="图一"/>')), source, zip);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].type, 'text');
  assert.equal(blocks[1].type, 'image');
  assert.equal(blocks[1].src, 'data:image/png;base64,' + Buffer.from(PNG_BYTES).toString('base64'));
  assert.equal(blocks[1].alt, '图一');
  assert.equal(blocks[1].path, undefined, '落地成 data URI 后不再保留 zip 路径');
});

test('embedImages 丢掉指向包外的外链，插件不联网', async () => {
  const zip = await readZipForTest(imageEpub('<img src="https://example.com/x.png"/>'));
  const blocks = await embedImages(htmlToBlocks(xhtml('<img src="https://example.com/x.png"/>')), 'OEBPS/Text/ch1.xhtml', zip);
  assert.deepEqual(blocks, []);
});

test('embedImages 丢掉包里没有的图片，不抛错', async () => {
  const zip = await readZipForTest(imageEpub('<img src="../Images/missing.png"/>'));
  const blocks = await embedImages(htmlToBlocks(xhtml('<img src="../Images/missing.png"/>')), 'OEBPS/Text/ch1.xhtml', zip);
  assert.deepEqual(blocks, []);
});

test('embedImages 原样透传已经内联的 data URI', async () => {
  const zip = await readZipForTest(imageEpub(''));
  const src = 'data:image/png;base64,' + Buffer.from(PNG_BYTES).toString('base64');
  const blocks = await embedImages(htmlToBlocks(xhtml(`<img src="${src}"/>`)), 'OEBPS/Text/ch1.xhtml', zip);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].src, src);
});

test('embedImages 把超大字号的图片和超预算的图片丢掉', async () => {
  const huge = new Uint8Array(IMAGE_MAX_BYTES + 1);
  const zip = await readZipForTest(imageEpub('<img src="../Images/huge.png"/><img src="../Images/a.png"/>', [
    ['OEBPS/Images/huge.png', huge, false],
    ['OEBPS/Images/a.png', PNG_BYTES, false],
  ]));
  const blocks = await embedImages(
    htmlToBlocks(xhtml('<img src="../Images/huge.png"/><img src="../Images/a.png"/>')),
    'OEBPS/Text/ch1.xhtml',
    zip,
    { remaining: IMAGE_BUDGET_BYTES },
  );
  assert.equal(blocks.length, 1, '超限的被丢掉，剩下的那张还在');
  assert.ok(blocks[0].src.startsWith('data:image/png;base64,'));
});

test('embedImages 的配额跨章共用，一本大图书不会撑爆存储', async () => {
  const budget = { remaining: 120 };
  const zip = await readZipForTest(imageEpub('<img src="../Images/a.png"/><img src="../Images/a.png"/>', [['OEBPS/Images/a.png', PNG_BYTES, false]]));
  const one = await embedImages(htmlToBlocks(xhtml('<img src="../Images/a.png"/>')), 'OEBPS/Text/ch1.xhtml', zip, budget);
  assert.equal(one.length, 1);
  assert.equal(budget.remaining, 120 - PNG_BYTES.length);
  budget.remaining = 1;
  const two = await embedImages(htmlToBlocks(xhtml('<img src="../Images/a.png"/>')), 'OEBPS/Text/ch1.xhtml', zip, budget);
  assert.deepEqual(two, [], '配额用完后再读到图片就跳过');
});

test('同一张图跨章节出现时不重复读、不重复扣配额', async () => {
  const budget = { remaining: 1000 };
  const cache = new Map();
  const zip = await readZipForTest(imageEpub('', [['OEBPS/Images/a.png', PNG_BYTES, false]]));
  const one = await embedImages(htmlToBlocks(xhtml('<img src="../Images/a.png"/>')), 'OEBPS/Text/ch1.xhtml', zip, budget, cache);
  const two = await embedImages(htmlToBlocks(xhtml('<img src="../Images/a.png"/>')), 'OEBPS/Text/ch2.xhtml', zip, budget, cache);
  assert.equal(one.length, 1);
  assert.equal(two.length, 1);
  assert.equal(one[0].src, two[0].src);
  assert.equal(budget.remaining, 1000 - PNG_BYTES.length, '只扣一次');
});

test('同一个图片在正文里出现两次只扣一次配额', async () => {
  const budget = { remaining: 1000 };
  const zip = await readZipForTest(imageEpub('', [['OEBPS/Images/a.png', PNG_BYTES, false]]));
  const html = htmlToBlocks(xhtml('<img src="../Images/a.png"/><img src="../Images/a.png"/>'));
  const blocks = await embedImages(html, 'OEBPS/Text/ch1.xhtml', zip, budget);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].src, blocks[1].src);
  assert.equal(budget.remaining, 1000 - PNG_BYTES.length);
});
