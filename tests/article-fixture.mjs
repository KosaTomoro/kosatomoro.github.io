// An article that uses every construct the site allows, in Chinese and in English with the same headings, as the
// owner would write one in the console: for tests/article-markdown.test.mjs (the console's reading of it against
// Sätteri's), scripts/test-content.mjs (published through the publish function, then built) and the browser test. Not
// named *.test.mjs, so `node --test` does not run it alone.

/** The body, in one language, its images named as given (WebP, JPEG and GIF in the article's own folder). */
export function fixtureBody(slug, images, language = 'en') {
  const zh = language === 'zh';
  return `
${zh ? '第一段，有**粗体**、*斜体*、~~删除线~~和`行内代码`，一个' : 'A first paragraph with **bold**, *italic*, ~~struck~~ and `inline code`, a'} [${zh ? '链接' : 'link'}](https://example.com "A title"),
${zh ? '一个' : 'a'} [${zh ? '站内链接' : 'site link'}](/blog/), [${zh ? '邮件' : 'mail'}](mailto:someone@example.com), ${zh ? '和“引号”——破折号……省略号。' : 'and “quotes” -- dashes --- and ellipses... it\'s fine.'}

## ${zh ? '二级标题' : 'A second-level heading'}

${zh ? '标题下面的文字，有一个脚注' : 'Text under it, with a footnote'}[^1]${zh ? '和另一个' : ' and another'}[^note].

### ${zh ? '三级标题' : 'A third-level heading'}

#### ${zh ? '四级标题' : 'A fourth-level heading'}

- ${zh ? '一' : 'one'}
- ${zh ? '二' : 'two'}
  - ${zh ? '嵌套' : 'nested'}
- ${zh ? '三' : 'three'}

1. ${zh ? '第一' : 'first'}
2. ${zh ? '第二' : 'second'}

3) ${zh ? '第三，另起一个列表' : 'third, starting a new list'}

- [ ] ${zh ? '一项任务' : 'a task'}
- [x] ${zh ? '完成的任务' : 'a finished task'}

> ${zh ? '一段引用' : 'A quotation'}
> ${zh ? '继续。' : 'that goes on.'}

| ${zh ? '左' : 'Left'} | ${zh ? '中' : 'Centre'} | ${zh ? '右' : 'Right'} |
|:-----|:------:|------:|
| a    | b      | c     |
| \`x\` | **y** | [w](https://example.com) |

\`\`\`js
const answer = 42;
console.log(\`<b>\${answer}</b>\`);
\`\`\`

    indented code

---

![${zh ? '一张图' : 'A picture'}](/images/posts/${slug}/${images.webp})

![${zh ? '一张照片' : 'A photo'}](/images/posts/${slug}/${images.jpg} "${zh ? '标题' : 'A title'}")

![${zh ? '会动的图' : 'A moving picture'}](/images/posts/${slug}/${images.gif})

${zh ? '裸链接' : 'A bare link'}: https://example.com/path ${zh ? '和' : 'and'} www.example.com, ${zh ? '邮件' : 'an e-mail'}: someone@example.com.

${zh ? '页内链接回到' : 'An in-page link back to'} [${zh ? '二级标题' : 'the heading'}](#${zh ? '二级标题' : 'a-second-level-heading'}).

[^1]: ${zh ? '第一个脚注。' : 'The first footnote.'}
[^note]: ${zh ? '有名字的脚注，带' : 'A named footnote with'} \`code\`.
`;
}
