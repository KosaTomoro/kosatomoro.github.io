// The console guard (see tests/console-guard.test.mjs) on articles: their files, their new images and new tag names
// pass, as the publish function writes them; deleting goes only as a whole article, and nothing else passes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { postImages } from '../supabase/functions/console-publish/config.ts';
import { gif, jpeg, postImageName, webp } from './console-stand-ins.mjs';
import { deployed, repository } from './console-guard-helpers.mjs';

test('articles, their new images and new tag names pass; deleting goes only as a whole article', async () => {
  const zh = (slug, draft = false) => `---\ntitle: "${slug}"\ndescription: "d"\ndate: "2026-12-20"\ncategory: 技术\ntags: []\ndraft: ${draft}\n---\n\nText\n`;
  const en = (slug) => `---\ntitle: "${slug}"\ndescription: "d"\ndraft: false\n---\n\nText\n`;
  const picture = webp(800, 600, { length: 3000 });
  const photo = jpeg(640, 480, 3000);
  const moving = gif(40, 30, 500);
  const image = (slug, bytes, extension) => `${postImages.folder}/${slug}/${postImageName(bytes, extension)}`;
  const tags = '{\n  "新标签": {\n    "name": "New tag",\n    "slug": "new-tag"\n  }\n}\n';
  // Allowed: a new article with images of each type and tag names, an edit, an English version taken away alone, and
  // an article taken offline and then deleted with its folder.
  {
    const repo = repository();
    try {
      repo.commit('Hand-made article (#3)', { 'src/data/tags.json': '{}\n', 'src/content/blog/old-post.md': zh('old-post'), 'src/content/en/old-post.md': en('old-post'), 'public/images/posts/old-post/figure.png': Buffer.from('a hand-made image') });
      deployed([repo.git('rev-parse', 'HEAD')]);
      repo.commit('Publish from console: 1 change', {
        'src/content/blog/new-post.md': zh('new-post'), 'src/content/en/new-post.md': en('new-post'), 'src/data/tags.json': tags,
        [image('new-post', picture, 'webp')]: picture, [image('new-post', photo, 'jpg')]: photo, [image('new-post', moving, 'gif')]: moving,
      });
      repo.commit('Publish from console: 1 change', { 'src/content/blog/new-post.md': zh('new-post').replace('Text', 'Edited') });
      repo.commit('Undo console publish: 1 change', { 'src/content/en/new-post.md': null });
      repo.commit('Publish from console: 1 change', { 'src/content/blog/old-post.md': zh('old-post', true) });
      const deleted = repo.commit('Publish from console: 1 change', { 'src/content/blog/old-post.md': null, 'src/content/en/old-post.md': null, 'public/images/posts/old-post/figure.png': null });
      const result = await repo.guard(deleted);
      assert.ok(result.passed, result.output);
      // The undo of the deletion brings the hand-made image back, byte for byte, at its place: allowed too.
      const back = repo.commit('Undo console publish: 1 change', { 'src/content/blog/old-post.md': zh('old-post', true), 'src/content/en/old-post.md': en('old-post'), 'public/images/posts/old-post/figure.png': Buffer.from('a hand-made image') });
      const restored = await repo.guard(back);
      assert.ok(restored.passed, restored.output);
      // And the undo of the article added: it leaves with its whole folder.
      const gone = repo.commit('Undo console publish: 1 change', {
        'src/content/blog/new-post.md': null, [image('new-post', picture, 'webp')]: null, [image('new-post', photo, 'jpg')]: null, [image('new-post', moving, 'gif')]: null,
      });
      assert.ok((await repo.guard(gone)).passed);
    } finally {
      repo.done();
    }
  }
  const fake = Buffer.from('<svg onload="alert(1)"></svg>'.padEnd(64, ' '));
  const cases = {
    'an image changed': (repo) => repo.commit('Change', { [image('live-post', picture, 'webp')]: webp(800, 600, { length: 3100 }) }),
    'an image removed without its article': (repo) => repo.commit('Remove', { [image('live-post', picture, 'webp')]: null }),
    'every image removed without the article': (repo) => repo.commit('Empty', { [image('live-post', picture, 'webp')]: null, 'public/images/posts/live-post/figure.png': null }),
    'an article deleted while one image stays': (repo) => repo.commit('Partly', { 'src/content/blog/live-post.md': null, 'src/content/en/live-post.md': null }),
    'an article deleted while its English version stays': (repo) => repo.commit('Half', { 'src/content/blog/live-post.md': null, [image('live-post', picture, 'webp')]: null }),
    'an article and its folder deleted while its English version stays': (repo) => repo.commit('Half', {
      'src/content/blog/live-post.md': null, [image('live-post', picture, 'webp')]: null, 'public/images/posts/live-post/figure.png': null,
    }),
    'another article\'s images deleted with one': (repo) => repo.commit('Both', {
      'src/content/blog/other-post.md': null, [image('live-post', picture, 'webp')]: null,
    }),
    'an article not named after an address': (repo) => repo.commit('Name', { 'src/content/blog/Bad_Name.md': zh('bad') }),
    'an article at a reserved address': (repo) => repo.commit('Reserved', { 'src/content/blog/page.md': zh('page') }),
    'an article in a folder below': (repo) => repo.commit('Nested', { 'src/content/blog/more/deep.md': zh('deep') }),
    'an article with an address too long': (repo) => repo.commit('Long', { [`src/content/blog/a${'b'.repeat(60)}.md`]: zh('long') }),
    'an article that is executable': (repo) => {
      repo.write('src/content/blog/exec-post.md', zh('exec-post'));
      chmodSync(join(repo.folder, 'src/content/blog/exec-post.md'), 0o755);
      return repo.commit('Executable');
    },
    'an article that is a link': (repo) => {
      symlinkSync('../../../README.md', join(repo.folder, 'src/content/blog/link-post.md'));
      return repo.commit('Link');
    },
    'the tag names added as a new file': (repo) => repo.commit('Tags', { 'src/data/tags.json': null }) && repo.commit('Tags back', { 'src/data/tags.json': tags }),
    'the tag names removed': (repo) => repo.commit('Tags', { 'src/data/tags.json': null }),
    'an image misnamed': (repo) => repo.commit('Mine', { 'public/images/posts/live-post/mine.webp': picture }),
    'an image of another type': (repo) => repo.commit('PNG', { [image('live-post', picture, 'png')]: picture }),
    'an image in a folder below': (repo) => repo.commit('Deeper', { [`public/images/posts/live-post/more/${postImageName(picture)}`]: picture }),
    'an image over 500 KB': (repo) => { const big = webp(4000, 3000, { length: 512001 }); return repo.commit('Big', { [image('live-post', big, 'webp')]: big }); },
    'an SVG named as a GIF': (repo) => repo.commit('Fake', { [image('live-post', fake, 'gif')]: fake }),
    'a GIF cut short': (repo) => { const short = moving.subarray(0, 300); return repo.commit('Short', { [image('live-post', short, 'gif')]: short }); },
    'an old image brought back at another place': (repo) => repo.commit('Move', { 'public/images/posts/other-post/figure.png': Buffer.from('a hand-made image') }),
    'an image for an address that cannot be one': (repo) => repo.commit('Bad', { [image('Bad', picture, 'webp')]: picture }),
  };
  for (const [label, push] of Object.entries(cases)) {
    const repo = repository();
    try {
      repo.commit('Articles on the site (#4)', {
        'src/data/tags.json': '{}\n', 'src/content/blog/live-post.md': zh('live-post', true), 'src/content/en/live-post.md': en('live-post'),
        [image('live-post', picture, 'webp')]: picture, 'src/content/blog/other-post.md': zh('other-post', true), 'public/images/posts/live-post/figure.png': Buffer.from('a hand-made image'),
      });
      repo.git('tag', 'deployed');
      const after = push(repo);
      deployed([repo.git('rev-parse', 'deployed')]);
      const result = await repo.guard(after);
      assert.equal(result.passed, false, `${label}: ${result.output}`);
      assert.match(result.output, /::error title=Console guard::.*may not deploy/, label);
    } finally {
      repo.done();
    }
  }
});
