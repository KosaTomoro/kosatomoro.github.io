// How scripts/build-cards.mjs sets a title and draws a card, on titles of its own. It reads no site, so
// scripts/test-content.mjs leaves it out of the runs on its fixture sites; tests/sharing.test.mjs checks each page's card.
import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { articleCard, drawable, homeCard, pieces } from '../scripts/build-cards.mjs';

test('a title breaks where a reader would, and any title makes a card', async () => {
  const lines = (title) => pieces(title).map(({ text }) => text);
  assert.deepEqual(lines('Don’t panic: a well-known trick'), ['Don’t', 'panic:', 'a', 'well-', 'known', 'trick']);
  for (const piece of lines('读《悉达多》，“想明白”的事：上、下')) {
    assert.doesNotMatch(piece, /^[，。、：；？！》”）]/u, 'no line starts with closing punctuation');
    assert.doesNotMatch(piece, /[《“（]$/u, 'no line ends with opening punctuation');
  }
  assert.equal(drawable('发布 🎉  了'), '发布 了');
  assert.equal(drawable('𠮷野家'), '〓野家', 'a letter the font lacks leaves the printer\'s mark for a missing one');
  const words = { site: 'Kosa Tomoro', address: 'example.com', category: '技术', reading: '约 9 分钟' };
  const titles = ['工作这段时间，我在高压里想明白的几件事', 'What Working Under Pressure Taught Me', '🎉', '长'.repeat(60), 'W'.repeat(120), 'A long title of short words, '.repeat(5)];
  // Several at once, as the build draws them, and each again alone: the same bytes, so nothing is lost when they overlap.
  const together = await Promise.all(titles.map((title) => articleCard({ ...words, title })));
  for (const [index, title] of titles.entries()) assert.ok(together[index].equals(await articleCard({ ...words, title })), `“${title.slice(0, 20)}” drawn twice`);
  assert.ok(together[0].length > together[2].length, 'the title is on the card');
  // The longest lines the rules allow stay clear of the edges: the outermost pixels are all paper.
  const wide = await homeCard({ ...words, tagline: 'W'.repeat(32), line: 'W'.repeat(60) });
  for (const card of [...together, wide]) {
    const { data, info } = await sharp(card).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    for (let y = 0; y < info.height; y++) {
      for (const x of [0, 40, info.width - 41, info.width - 1]) assert.deepEqual([...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)], [245, 240, 230], `${x}, ${y} should be paper`);
    }
  }
});
