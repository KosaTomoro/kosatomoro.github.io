// A copy of src/lib/article-markdown.ts, made by scripts/sync-function-rules.mjs. Edit the original and run npm run sync:function-rules.
// Articles' Markdown, read as the site's build reads it (Astro's Sätteri processor: CommonMark, GitHub's tables, task
// lists, footnotes, strikethrough and bare links, and typographic quotes, dashes and ellipses), without any package, so
// the owner's console (its preview and its checks), the publish function (Deno) and the tests (Node) run the same code.
// It gives the body's HTML as the article page shows it (headings with the ids Astro gives them, code blocks in Shiki's
// wrapper, without the syntax colours), the headings, links and images, and every problem the build would refuse, by
// line: raw HTML and comments, an h1, h5 or h6, a link that is not a web, mail, site or in-page address, an image
// outside the article's own folder or without alternative text, and a footnote name the page cannot use as an id.
// tests/article-markdown.test.mjs compares it with Sätteri itself on every construct the site allows. It imports
// nothing, so a copy in src/lib/console-rules/ and supabase/functions/_shared/ works unchanged (npm run
// sync:function-rules).

export type ProblemCode = 'html' | 'comment' | 'heading' | 'link' | 'image' | 'alt' | 'footnote' | 'code' | 'anchor' | 'site_link' | 'image_missing';
export type MarkdownProblem = { line: number; code: ProblemCode; text: string };
export type Heading = { depth: number; id: string; text: string; line: number };
export type Rendered = {
  /** The body as the article page shows it, or, with `plain`, as Sätteri writes it before Astro's plugins. */
  html: string;
  headings: Heading[];
  links: { href: string; line: number }[];
  images: { src: string; alt: string; line: number }[];
  problems: MarkdownProblem[];
  /** How many footnotes the page lists (it adds a hidden h2 above them). */
  footnotes: number;
};
export type RenderOptions = {
  /** The article's address: its images belong under /images/posts/<slug>/. */
  slug?: string;
  /** Sätteri's own output, for comparing: no heading ids, code blocks as <pre><code class="language-…">. */
  plain?: boolean;
  /**
   * For the console's preview, whose page allows no style attributes: table cells carry data-align (the console sets
   * the alignment through the DOM) and code blocks no inline colours.
   */
  preview?: boolean;
};

// --- Characters -------------------------------------------------------------------------------------------------
const C_TAB = 9;
const C_SPACE = 32;
const isSpaceOrTab = (code: number) => code === C_SPACE || code === C_TAB;
const unicodeWhitespace = /[\t\n\f\r \u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/;
const unicodePunctuation = /[\p{P}\p{S}]/u;
const escapable = /^[!"#$%&'()*+,./:;<=>?@[\\\]^_`{|}~-]/;

export const escapeText = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const escapeAttribute = (text: string) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

// The named character references Markdown decodes. HTML has more than two thousand; these are the ones writing uses.
// One not listed stays as written in the preview, and in a link it is refused (the build could not read it either).
const entities: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '©', reg: '®', trade: '™', hellip: '…',
  mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', middot: '·',
  times: '×', divide: '÷', deg: '°', plusmn: '±', para: '¶', sect: '§', euro: '€', pound: '£', yen: '¥', cent: '¢',
  larr: '←', rarr: '→', uarr: '↑', darr: '↓', harr: '↔', lArr: '⇐', rArr: '⇒', hArr: '⇔', bull: '•', dagger: '†',
  Dagger: '‡', permil: '‰', prime: '′', Prime: '″', frac12: '½', frac14: '¼', frac34: '¾', sup2: '²', sup3: '³',
  micro: 'µ', iexcl: '¡', iquest: '¿', shy: '\u00ad', ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009', zwj: '\u200d',
  zwnj: '\u200c', le: '≤', ge: '≥', ne: '≠', asymp: '≈', infin: '∞', minus: '−', check: '✓', hearts: '♥', star: '☆',
  colon: ':', tab: '\t', newline: '\n', sol: '/', bsol: '\\', period: '.', num: '#', excl: '!', quest: '?', lpar: '(',
  rpar: ')', lsqb: '[', rsqb: ']', lbrack: '[', rbrack: ']', lcub: '{', rcub: '}', ast: '*', plus: '+', comma: ',',
  equals: '=', percnt: '%', dollar: '$', commat: '@', grave: '`', Hat: '^', lowbar: '_', verbar: '|', vert: '|',
  semi: ';', hyphen: '‐', dash: '‐',
};
const entityPattern = /&(?:#[xX]([0-9a-fA-F]{1,6})|#([0-9]{1,7})|([A-Za-z][A-Za-z0-9]{1,31}));/y;

function codePointText(value: number) {
  if (value === 0 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) return '\ufffd';
  return String.fromCodePoint(value);
}
/** A character reference at `at` (&name; or &#…;), decoded, with its length; null when there is none. */
function entityAt(text: string, at: number): { value: string; length: number; known: boolean } | null {
  entityPattern.lastIndex = at;
  const match = entityPattern.exec(text);
  if (!match) return null;
  if (match[1]) return { value: codePointText(Number.parseInt(match[1], 16)), length: match[0].length, known: true };
  if (match[2]) return { value: codePointText(Number(match[2])), length: match[0].length, known: true };
  const value = entities[match[3]];
  return value === undefined ? { value: match[0], length: match[0].length, known: false } : { value, length: match[0].length, known: true };
}
/** Backslash escapes and character references in a link destination or title, decoded. */
function unescapeString(text: string) {
  let out = '';
  let unknown = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '\\' && index + 1 < text.length && escapable.test(text[index + 1])) {
      out += text[index + 1];
      index += 1;
    } else if (char === '&') {
      const entity = entityAt(text, index);
      if (entity) {
        if (!entity.known) unknown = true;
        out += entity.value;
        index += entity.length - 1;
      } else out += char;
    } else out += char;
  }
  return { text: out, unknown };
}

/** A link's address as the page writes it: what is not allowed in an address percent-encoded (micromark's normalizeUri). */
export function normalizeUri(value: string) {
  let out = '';
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 37 && /[A-Za-z0-9]/.test(value[index + 1] ?? '') && /[A-Za-z0-9]/.test(value[index + 2] ?? '')) {
      out += value.slice(index, index + 3);
      index += 2;
    } else if (code < 128) {
      const char = value[index];
      out += /[!#$&-;=?-Z_a-z~]/.test(char) ? char : encodeURIComponent(char);
    } else if (code > 0xd7ff && code < 0xe000) {
      const next = value.charCodeAt(index + 1);
      if (code < 0xdc00 && next > 0xdbff && next < 0xe000) {
        out += encodeURIComponent(value[index] + value[index + 1]);
        index += 1;
      } else out += encodeURIComponent('\ufffd');
    } else out += encodeURIComponent(value[index]);
  }
  return out;
}

/** A label as Markdown compares labels: case folded, inner white space collapsed. */
const normalizeLabel = (label: string) => label.trim().replace(/[ \t\r\n]+/g, ' ').toLowerCase().toUpperCase();

// github-slugger, as Astro gives headings their ids: lower case, most punctuation removed, spaces to hyphens.
const slugRemove = /[\0-\x1F!-,./:-@[-^`{-~\u00A0-\u00BF\u00D7\u00F7\u02C2-\u02C5\u02D2-\u02DF\u02E5-\u02EB\u02ED\u02EF-\u02FF\u0375\u037E\u0384\u0385\u0387\u03F6\u0482\u055A-\u055F\u0589\u058A\u058D-\u058F\u05BE\u05C0\u05C3\u05C6\u05F3\u05F4\u0600-\u060F\u061B\u061D-\u061F\u066A-\u066D\u06D4\u06DE\u06E9\u06FD\u06FE\u0700-\u070D\u07F6-\u07F9\u07FE\u07FF\u0830-\u083E\u085E\u0964\u0965\u0970\u09F2\u09F3\u09FA\u09FB\u09FD\u0A76\u0AF0\u0AF1\u0B70\u0BF3-\u0BFA\u0C77\u0C7F\u0C84\u0D4F\u0D79\u0DF4\u0E3F\u0E4F\u0E5A\u0E5B\u0F01-\u0F17\u0F1A-\u0F1F\u0F34\u0F36\u0F38\u0F3A-\u0F3D\u0F85\u0FBE-\u0FC5\u0FC7-\u0FCC\u0FCE-\u0FDA\u104A-\u104F\u109E\u109F\u10FB\u1360-\u1368\u1390-\u1399\u1400\u166D\u166E\u1680\u169B\u169C\u16EB-\u16ED\u1735\u1736\u17D4-\u17D6\u17D8-\u17DB\u1800-\u180A\u1940\u1944\u1945\u19DE-\u19FF\u1A1E\u1A1F\u1AA0-\u1AA6\u1AA8-\u1AAD\u1B5A-\u1B6A\u1B74-\u1B7E\u1BFC-\u1BFF\u1C3B-\u1C3F\u1C7E\u1C7F\u1CC0-\u1CC7\u1CD3\u1FBD\u1FBF-\u1FC1\u1FCD-\u1FCF\u1FDD-\u1FDF\u1FED-\u1FEF\u1FFD\u1FFE\u2000-\u206E\u2070\u2071\u2074-\u207E\u2080-\u208E\u20A0-\u20C0\u2100\u2101\u2103-\u2106\u2108\u2109\u2114\u2116-\u2118\u211E-\u2123\u2125\u2127\u2129\u212E\u213A\u213B\u2140-\u2144\u214A-\u214D\u214F\u218A\u218B\u2190-\u2426\u2440-\u244A\u249C-\u24E9\u2500-\u2775\u2794-\u2B73\u2B76-\u2B95\u2B97-\u2BFF\u2CE5-\u2CEA\u2CF9-\u2CFC\u2CFE\u2CFF\u2D70\u2E00-\u2E2E\u2E30-\u2E5D\u2E80-\u2E99\u2E9B-\u2EF3\u2F00-\u2FD5\u2FF0-\u2FFF\u3000-\u3004\u3008-\u3020\u3030\u3036\u3037\u303D-\u303F\u309B\u309C\u30A0\u30FB\u3190\u3191\u3196-\u319F\u31C0-\u31E3\u31EF\u3200-\u321E\u322A-\u3247\u3250\u3260-\u327F\u328A-\u32B0\u32C0-\u33FF\u4DC0-\u4DFF\uA490-\uA4C6\uA4FE\uA4FF\uA60D-\uA60F\uA673\uA67E\uA6F2-\uA6F7\uA700-\uA716\uA720\uA721\uA789\uA78A\uA828-\uA82B\uA836-\uA839\uA874-\uA877\uA8CE\uA8CF\uA8F8-\uA8FA\uA8FC\uA92E\uA92F\uA95F\uA9C1-\uA9CD\uA9DE\uA9DF\uAA5C-\uAA5F\uAA77-\uAA79\uAADE\uAADF\uAAF0\uAAF1\uAB5B\uAB6A\uAB6B\uABEB\uD800-\uDFFF\uE000-\uF8FF\uFB29\uFBB2-\uFBC2\uFD3E-\uFD4F\uFDCF\uFDFC-\uFDFF\uFE10-\uFE19\uFE30-\uFE52\uFE54-\uFE66\uFE68-\uFE6B\uFEFF\uFF01-\uFF0F\uFF1A-\uFF20\uFF3B-\uFF40\uFF5B-\uFF65\uFFE0-\uFFE6\uFFE8-\uFFEE\uFFFC\uFFFD]/g;
function slugger() {
  const seen: Record<string, number> = Object.create(null);
  return (value: string) => {
    const base = value.toLowerCase().replace(slugRemove, '').replace(/ /g, '-');
    let result = base;
    while (Object.hasOwn(seen, result)) {
      seen[base] += 1;
      result = `${base}-${seen[base]}`;
    }
    seen[result] = 0;
    return result;
  };
}

// --- Raw HTML, as CommonMark recognizes it --------------------------------------------------------------------------
const tagName = '[A-Za-z][A-Za-z0-9-]*';
const attribute = '(?:\\s+[a-zA-Z_:][a-zA-Z0-9:._-]*(?:\\s*=\\s*(?:[^"\'=<>`\\x00-\\x20]+|\'[^\']*\'|"[^"]*"))?)';
const openTag = `<${tagName}${attribute}*\\s*/?>`;
const closeTag = `</${tagName}\\s*>`;
const htmlTag = new RegExp(`^(?:${openTag}|${closeTag}|<!---?>|<!--[\\s\\S]*?-->|<[?][\\s\\S]*?[?]>|<![A-Za-z]+[^>]*>|<!\\[CDATA\\[[\\s\\S]*?\\]\\]>)`);
const htmlBlockOpen = [
  /^<(?:script|pre|textarea|style)(?:\s|>|$)/i,
  /^<!--/,
  /^<[?]/,
  /^<![A-Za-z]/,
  /^<!\[CDATA\[/,
  /^<[/]?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[123456]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:\s|[/]?[>]|$)/i,
  new RegExp(`^(?:${openTag}|${closeTag})\\s*$`, 'i'),
];
const htmlBlockClose = [/<\/(?:script|pre|textarea|style)>/i, /-->/, /\?>/, />/, /\]\]>/];

// --- Blocks ---------------------------------------------------------------------------------------------------------
type ListData = { ordered: boolean; marker: string; start: number; markerOffset: number; padding: number; tight: boolean };
type Block = {
  type: 'document' | 'quote' | 'list' | 'item' | 'footnote' | 'paragraph' | 'heading' | 'thematic' | 'code' | 'html' | 'table';
  parent: Block | null;
  children: Block[];
  open: boolean;
  line: number;
  lastLineBlank: boolean;
  /** Paragraph, code and table lines, with their source line numbers. */
  lines: string[];
  numbers: number[];
  level?: number;
  setext?: boolean;
  fence?: { char: string; length: number; offset: number } | null;
  info?: string;
  htmlType?: number;
  list?: ListData;
  task?: boolean | null;
  label?: string;
  align?: (string | null)[];
};

const newBlock = (type: Block['type'], line: number): Block => ({ type, parent: null, children: [], open: true, line, lastLineBlank: false, lines: [], numbers: [] });

const reThematic = /^(?:\*[ \t]*){3,}$|^(?:_[ \t]*){3,}$|^(?:-[ \t]*){3,}$/;
const reATX = /^#{1,6}(?:[ \t]+|$)/;
const reFence = /^`{3,}(?!.*`)|^~{3,}/;
const reClosingFence = /^(?:`{3,}|~{3,})(?=[ \t]*$)/;
const reSetext = /^(?:=+|-+)[ \t]*$/;
const reBullet = /^[*+-]/;
const reOrdered = /^(\d{1,9})([.)])/;
const reFootnoteStart = /^\[\^([^\]\s\\]+|(?:\\.|[^\]\s\\])+)\]:/;
const reTableDelimiter = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

/** Splits a table row on its unescaped pipes; a leading and a trailing pipe open and close the row. */
function tableCells(line: string) {
  let text = line.trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|') && !text.endsWith('\\|')) text = text.slice(0, -1);
  const cells: string[] = [];
  let current = '';
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '\\' && text[index + 1] === '|') {
      current += '|';
      index += 1;
    } else if (char === '\\' && index + 1 < text.length) {
      current += char + text[index + 1];
      index += 1;
    } else if (char === '|') {
      cells.push(current.trim());
      current = '';
    } else current += char;
  }
  cells.push(current.trim());
  return cells;
}
function tableAlign(line: string) {
  return tableCells(line).map((cell) => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    return left && right ? 'center' : right ? 'right' : left ? 'left' : null;
  });
}

class BlockParser {
  doc = newBlock('document', 1);
  tip: Block = this.doc;
  oldtip: Block = this.doc;
  line = '';
  lineNumber = 0;
  offset = 0;
  column = 0;
  nextNonspace = 0;
  nextNonspaceColumn = 0;
  indent = 0;
  indented = false;
  blank = false;
  partiallyConsumedTab = false;
  allClosed = true;
  lastMatchedContainer: Block = this.doc;
  lastLineLength = 0;
  references = new Map<string, { destination: string; title: string | null; line: number; unknown: boolean }>();
  footnotes = new Map<string, Block>();

  parse(source: string) {
    const lines = source.replace(/\r\n?/g, '\n').split('\n');
    if (source.endsWith('\n')) lines.pop();
    for (const line of lines) this.incorporate(line);
    while (this.tip) {
      const parent = this.tip.parent;
      this.finalize(this.tip);
      if (!parent) break;
      this.tip = parent;
    }
    return this.doc;
  }

  findNextNonspace() {
    let index = this.offset;
    let column = this.column;
    let char: string;
    while ((char = this.line.charAt(index)) !== '') {
      if (char === ' ') { index += 1; column += 1; }
      else if (char === '\t') { index += 1; column += 4 - (column % 4); }
      else break;
    }
    this.blank = char === '';
    this.nextNonspace = index;
    this.nextNonspaceColumn = column;
    this.indent = this.nextNonspaceColumn - this.column;
    this.indented = this.indent >= 4;
  }
  advanceNextNonspace() {
    this.offset = this.nextNonspace;
    this.column = this.nextNonspaceColumn;
    this.partiallyConsumedTab = false;
  }
  advanceOffset(count: number, columns: boolean) {
    let char: string;
    while (count > 0 && (char = this.line[this.offset]) !== undefined) {
      if (char === '\t') {
        const toTab = 4 - (this.column % 4);
        if (columns) {
          this.partiallyConsumedTab = toTab > count;
          const step = toTab > count ? count : toTab;
          this.column += step;
          this.offset += this.partiallyConsumedTab ? 0 : 1;
          count -= step;
        } else {
          this.partiallyConsumedTab = false;
          this.column += toTab;
          this.offset += 1;
          count -= 1;
        }
      } else {
        this.partiallyConsumedTab = false;
        this.offset += 1;
        this.column += 1;
        count -= 1;
      }
    }
  }
  /** The rest of the line from the current position, a partly consumed tab given back as spaces. */
  rest() {
    if (this.partiallyConsumedTab) {
      this.offset += 1;
      const spaces = 4 - (this.column % 4);
      return ' '.repeat(spaces) + this.line.slice(this.offset);
    }
    return this.line.slice(this.offset);
  }
  addLine() {
    this.tip.lines.push(this.rest());
    this.tip.numbers.push(this.lineNumber);
  }
  addChild(type: Block['type']) {
    while (!this.canContain(this.tip, type)) this.finalize(this.tip);
    const child = newBlock(type, this.lineNumber);
    child.parent = this.tip;
    this.tip.children.push(child);
    this.tip = child;
    return child;
  }
  canContain(parent: Block, type: Block['type']) {
    switch (parent.type) {
      case 'document': case 'quote': case 'item': case 'footnote': return type !== 'item';
      case 'list': return type === 'item';
      default: return false;
    }
  }
  acceptsLines = (block: Block) => block.type === 'paragraph' || block.type === 'code' || block.type === 'html' || block.type === 'table';

  closeUnmatched() {
    if (!this.allClosed) {
      while (this.oldtip !== this.lastMatchedContainer) {
        const parent = this.oldtip.parent!;
        this.finalize(this.oldtip);
        this.oldtip = parent;
      }
      this.allClosed = true;
    }
  }

  /** 0: the line continues the block; 1: it does not; 2: it ended the block (a closing fence). */
  continues(block: Block): 0 | 1 | 2 {
    const line = this.line;
    switch (block.type) {
      case 'document': case 'list': return 0;
      case 'quote': {
        if (!this.indented && line.charAt(this.nextNonspace) === '>') {
          this.advanceNextNonspace();
          this.advanceOffset(1, false);
          if (isSpaceOrTab(line.charCodeAt(this.offset))) this.advanceOffset(1, true);
          return 0;
        }
        return 1;
      }
      case 'item': {
        const list = block.list!;
        if (this.blank) {
          if (!block.children.length) return 1;
          this.advanceNextNonspace();
          return 0;
        }
        if (this.indent >= list.markerOffset + list.padding) {
          this.advanceOffset(list.markerOffset + list.padding, true);
          return 0;
        }
        return 1;
      }
      case 'footnote': {
        if (this.blank) {
          if (!block.children.length) return 1;
          this.advanceNextNonspace();
          return 0;
        }
        if (this.indent >= 4) {
          this.advanceOffset(4, true);
          return 0;
        }
        return 1;
      }
      case 'heading': case 'thematic': return 1;
      case 'code': {
        if (block.fence) {
          const match = this.indent <= 3 && line.charAt(this.nextNonspace) === block.fence.char && line.slice(this.nextNonspace).match(reClosingFence);
          if (match && match[0].length >= block.fence.length) {
            this.lastLineLength = this.offset + this.indent + match[0].length;
            this.finalize(block);
            return 2;
          }
          let skip = block.fence.offset;
          while (skip > 0 && isSpaceOrTab(line.charCodeAt(this.offset))) {
            this.advanceOffset(1, true);
            skip -= 1;
          }
          return 0;
        }
        if (this.indent >= 4) {
          this.advanceOffset(4, true);
          return 0;
        }
        if (this.blank) {
          this.advanceNextNonspace();
          return 0;
        }
        return 1;
      }
      case 'html': return this.blank && (block.htmlType === 6 || block.htmlType === 7) ? 1 : 0;
      case 'paragraph': case 'table': return this.blank ? 1 : 0;
    }
  }

  /** Tries the block starts on the current line: 0 none, 1 a container (look for more), 2 a leaf. */
  start(container: Block): 0 | 1 | 2 {
    const line = this.line;
    const char = line.charAt(this.nextNonspace);
    // Block quote.
    if (!this.indented && char === '>') {
      this.advanceNextNonspace();
      this.advanceOffset(1, false);
      if (isSpaceOrTab(line.charCodeAt(this.offset))) this.advanceOffset(1, true);
      this.closeUnmatched();
      this.addChild('quote');
      return 1;
    }
    // ATX heading.
    let match: RegExpMatchArray | null;
    if (!this.indented && (match = line.slice(this.nextNonspace).match(reATX))) {
      this.advanceNextNonspace();
      this.advanceOffset(match[0].length, false);
      this.closeUnmatched();
      const heading = this.addChild('heading');
      heading.level = match[0].trim().length;
      heading.lines = [line.slice(this.offset).replace(/^[ \t]*#+[ \t]*$/, '').replace(/[ \t]+#+[ \t]*$/, '')];
      heading.numbers = [this.lineNumber];
      this.advanceOffset(line.length - this.offset, false);
      return 2;
    }
    // Fenced code.
    if (!this.indented && (match = line.slice(this.nextNonspace).match(reFence))) {
      const length = match[0].length;
      this.closeUnmatched();
      const code = this.addChild('code');
      code.fence = { char: match[0][0], length, offset: this.indent };
      this.advanceNextNonspace();
      this.advanceOffset(length, false);
      code.info = unescapeString(line.slice(this.offset).trim()).text;
      this.advanceOffset(line.length - this.offset, false);
      return 2;
    }
    // HTML block: kept as a block, and reported.
    if (!this.indented && char === '<') {
      const text = line.slice(this.nextNonspace);
      for (let type = 1; type <= 7; type += 1) {
        if (htmlBlockOpen[type - 1].test(text) && (type < 7 || (container.type !== 'paragraph' && !(!this.allClosed && !this.blank && this.tip.type === 'paragraph')))) {
          this.closeUnmatched();
          const html = this.addChild('html');
          html.htmlType = type;
          return 2;
        }
      }
    }
    // Setext heading underline.
    if (!this.indented && container.type === 'paragraph' && (match = line.slice(this.nextNonspace).match(reSetext))) {
      this.closeUnmatched();
      const paragraph = container;
      const remaining = this.extractReferences(paragraph);
      if (remaining.length) {
        const heading = newBlock('heading', paragraph.line);
        heading.level = match[0][0] === '=' ? 1 : 2;
        heading.setext = true;
        heading.lines = [remaining.map((item) => item.text).join('\n')];
        heading.numbers = remaining.map((item) => item.number);
        heading.parent = paragraph.parent;
        const siblings = paragraph.parent!.children;
        siblings[siblings.indexOf(paragraph)] = heading;
        this.tip = heading;
        this.advanceOffset(line.length - this.offset, false);
        return 2;
      }
      return 0;
    }
    // Thematic break.
    if (!this.indented && reThematic.test(line.slice(this.nextNonspace))) {
      this.closeUnmatched();
      this.addChild('thematic');
      this.advanceOffset(line.length - this.offset, false);
      return 2;
    }
    // GitHub's footnote definition.
    if (!this.indented && char === '[' && (match = line.slice(this.nextNonspace).match(reFootnoteStart))) {
      this.closeUnmatched();
      this.advanceNextNonspace();
      this.advanceOffset(match[0].length, false);
      const footnote = this.addChild('footnote');
      footnote.label = match[1];
      if (isSpaceOrTab(line.charCodeAt(this.offset))) this.advanceOffset(1, true);
      return 1;
    }
    // List item.
    const data = (!this.indented || container.type === 'list') ? this.listMarker(container) : null;
    if (data) {
      this.closeUnmatched();
      if (this.tip.type !== 'list' || !container.list || !this.matchesList(container.list, data)) {
        const list = this.addChild('list');
        list.list = { ...data };
      }
      const item = this.addChild('item');
      item.list = data;
      return 1;
    }
    // Indented code.
    if (this.indented && this.tip.type !== 'paragraph' && !this.blank) {
      this.advanceOffset(4, true);
      this.closeUnmatched();
      this.addChild('code');
      return 2;
    }
    return 0;
  }

  matchesList(list: ListData, item: ListData) {
    return list.ordered === item.ordered && list.marker === item.marker;
  }

  /** A list marker at the current position, consumed with its padding; null when there is none. */
  listMarker(container: Block): ListData | null {
    if (this.indent >= 4) return null;
    const rest = this.line.slice(this.nextNonspace);
    let data: ListData;
    let match: RegExpMatchArray | null;
    if ((match = rest.match(reBullet))) {
      data = { ordered: false, marker: match[0], start: 1, markerOffset: this.indent, padding: 0, tight: true };
    } else if ((match = rest.match(reOrdered)) && (container.type !== 'paragraph' || match[1] === '1')) {
      data = { ordered: true, marker: match[2], start: Number(match[1]), markerOffset: this.indent, padding: 0, tight: true };
    } else return null;
    const next = this.line.charCodeAt(this.nextNonspace + match[0].length);
    if (!(Number.isNaN(next) || next === C_TAB || next === C_SPACE)) return null;
    if (container.type === 'paragraph' && !/[^ \t\f\v\r\n]/.test(this.line.slice(this.nextNonspace + match[0].length))) return null;
    this.advanceNextNonspace();
    this.advanceOffset(match[0].length, true);
    const spacesStartColumn = this.column;
    const spacesStartOffset = this.offset;
    do {
      this.advanceOffset(1, true);
    } while (this.column - spacesStartColumn < 5 && isSpaceOrTab(this.line.charCodeAt(this.offset)));
    const blankItem = this.line.charAt(this.offset) === '';
    const spaces = this.column - spacesStartColumn;
    if (spaces >= 5 || spaces < 1 || blankItem) {
      data.padding = match[0].length + 1;
      this.column = spacesStartColumn;
      this.offset = spacesStartOffset;
      if (isSpaceOrTab(this.line.charCodeAt(this.offset))) this.advanceOffset(1, true);
    } else data.padding = match[0].length + spaces;
    return data;
  }

  incorporate(input: string) {
    let container: Block = this.doc;
    this.oldtip = this.tip;
    this.offset = 0;
    this.column = 0;
    this.blank = false;
    this.partiallyConsumedTab = false;
    this.lineNumber += 1;
    this.line = input.includes('\0') ? input.replace(/\0/g, '\ufffd') : input;

    let last: Block | undefined;
    while ((last = container.children.at(-1)) && last.open) {
      container = last;
      this.findNextNonspace();
      const result = this.continues(container);
      if (result === 1) {
        container = container.parent!;
        break;
      }
      if (result === 2) {
        this.lastLineLength = input.length;
        return;
      }
    }
    this.allClosed = container === this.oldtip;
    this.lastMatchedContainer = container;

    let matchedLeaf = container.type !== 'paragraph' && container.type !== 'table' && this.acceptsLines(container);
    while (!matchedLeaf) {
      this.findNextNonspace();
      if (!this.indented && !/^[#`~*+_=<>0-9|[:-]/.test(this.line.slice(this.nextNonspace))) {
        this.advanceNextNonspace();
        break;
      }
      // GitHub's table: a delimiter row under a paragraph whose last line has as many cells.
      if (!this.indented && container.type === 'paragraph' && container.open && reTableDelimiter.test(this.line.slice(this.nextNonspace))
        && this.line.slice(this.nextNonspace).includes('-')) {
        const header = container.lines.at(-1) ?? '';
        const align = tableAlign(this.line.slice(this.nextNonspace));
        const looksLikeRow = header.includes('|') || this.line.slice(this.nextNonspace).includes('|');
        if (looksLikeRow && tableCells(header).length === align.length && this.allClosed) {
          // The lines before the header stay a paragraph (with any link reference definitions it starts with).
          const before = { lines: container.lines.slice(0, -1), numbers: container.numbers.slice(0, -1) };
          const headerNumber = container.numbers.at(-1)!;
          const table = newBlock('table', headerNumber);
          table.align = align;
          table.lines = [header];
          table.numbers = [headerNumber];
          table.parent = container.parent;
          const siblings = container.parent!.children;
          container.lines = before.lines;
          container.numbers = before.numbers;
          if (before.lines.length) {
            this.finalize(container);
            siblings.push(table);
          } else siblings[siblings.indexOf(container)] = table;
          this.tip = table;
          this.advanceOffset(this.line.length - this.offset, false);
          return;
        }
      }
      const result = this.start(container);
      if (result === 0) {
        this.advanceNextNonspace();
        break;
      }
      container = this.tip;
      if (result === 2) {
        matchedLeaf = true;
        break;
      }
    }

    if (!this.allClosed && !this.blank && this.tip.type === 'paragraph') {
      // Lazy continuation of a paragraph.
      this.addLine();
    } else {
      this.closeUnmatched();
      const type = container.type;
      if (this.blank && container.children.length) container.children.at(-1)!.lastLineBlank = true;
      const lastLineBlank = this.blank && !(type === 'quote' || (type === 'code' && !!container.fence) || (type === 'item' && !container.children.length && container.line === this.lineNumber));
      for (let block: Block | null = container; block; block = block.parent) block.lastLineBlank = lastLineBlank;
      if (this.acceptsLines(container)) {
        this.addLine();
        if (container.type === 'html' && container.htmlType! <= 5 && htmlBlockClose[container.htmlType! - 1].test(this.line.slice(this.offset))) {
          this.lastLineLength = input.length;
          this.finalize(container);
        }
      } else if (this.offset < this.line.length && !this.blank) {
        this.addChild('paragraph');
        this.advanceNextNonspace();
        this.addLine();
      }
    }
    this.lastLineLength = input.length;
  }

  /** Link reference definitions at the start of a paragraph, taken out of it; what is left, with line numbers. */
  extractReferences(block: Block) {
    let items = block.lines.map((text, index) => ({ text, number: block.numbers[index] }));
    for (;;) {
      const text = items.map((item) => item.text).join('\n');
      if (!text.startsWith('[')) break;
      const parsed = parseReference(text);
      if (!parsed) break;
      const label = normalizeLabel(parsed.label);
      if (!this.references.has(label)) {
        this.references.set(label, { destination: parsed.destination, title: parsed.title, line: items[0].number, unknown: parsed.unknown });
      }
      const consumedText = text.slice(0, parsed.length);
      const consumedLines = consumedText.endsWith('\n') ? consumedText.split('\n').length - 1 : consumedText.split('\n').length;
      items = items.slice(consumedLines);
      if (!items.length) break;
    }
    return items;
  }

  finalize(block: Block) {
    if (!block.open) return;
    block.open = false;
    if (block.type === 'paragraph') {
      const remaining = this.extractReferences(block);
      block.lines = remaining.map((item) => item.text);
      block.numbers = remaining.map((item) => item.number);
    } else if (block.type === 'list') {
      block.list!.tight = listTight(block);
    } else if (block.type === 'footnote') {
      const label = normalizeLabel(block.label!);
      if (!this.footnotes.has(label)) this.footnotes.set(label, block);
    }
    this.tip = block.parent ?? this.doc;
  }
}

function endsWithBlank(block: Block): boolean {
  let current: Block | undefined = block;
  while (current) {
    if (current.lastLineBlank) return true;
    if (current.type !== 'list' && current.type !== 'item') return false;
    current = current.children.at(-1);
  }
  return false;
}
function listTight(list: Block) {
  for (let index = 0; index < list.children.length; index += 1) {
    const item = list.children[index];
    if (endsWithBlank(item) && index < list.children.length - 1) return false;
    for (let child = 0; child < item.children.length; child += 1) {
      if (endsWithBlank(item.children[child]) && (index < list.children.length - 1 || child < item.children.length - 1)) return false;
    }
  }
  return true;
}

/** A link reference definition at the start of text: its label, destination, title and length; null when there is none. */
function parseReference(text: string): { label: string; destination: string; title: string | null; length: number; unknown: boolean } | null {
  const labelMatch = /^\[((?:[^\\[\]]|\\.){0,999})\]:/s.exec(text);
  if (!labelMatch || !labelMatch[1].trim() || labelMatch[1].startsWith('^')) return null;
  let at = labelMatch[0].length;
  const skipSpace = (allowNewline: boolean) => {
    let newline = false;
    while (at < text.length) {
      const char = text[at];
      if (char === ' ' || char === '\t') at += 1;
      else if (char === '\n' && allowNewline && !newline) { newline = true; at += 1; }
      else break;
    }
    return newline;
  };
  skipSpace(true);
  const destination = linkDestination(text, at);
  if (!destination || (destination.raw === '' && !destination.angle)) return null;
  at = destination.end;
  const beforeTitle = at;
  const spaced = skipSpace(true) || at > beforeTitle;
  let title: string | null = null;
  let titleEnd = beforeTitle;
  const parsedTitle = spaced ? linkTitle(text, at) : null;
  if (parsedTitle) {
    title = parsedTitle.text;
    titleEnd = parsedTitle.end;
  }
  // The rest of the line must be empty; else, try without the title.
  const lineEnd = (from: number) => {
    let index = from;
    while (index < text.length && (text[index] === ' ' || text[index] === '\t')) index += 1;
    return index >= text.length ? index : text[index] === '\n' ? index + 1 : -1;
  };
  let end = title !== null ? lineEnd(titleEnd) : -1;
  if (end === -1) {
    title = null;
    end = lineEnd(beforeTitle);
    if (end === -1) return null;
  }
  const decoded = unescapeString(destination.raw);
  const decodedTitle = title === null ? null : unescapeString(title);
  return { label: labelMatch[1], destination: decoded.text, title: decodedTitle?.text ?? null, length: end, unknown: decoded.unknown };
}

/** A link destination at `at`: <…> or a run without spaces and with balanced parentheses. */
function linkDestination(text: string, at: number): { raw: string; end: number; angle: boolean } | null {
  if (text[at] === '<') {
    let index = at + 1;
    while (index < text.length) {
      const char = text[index];
      if (char === '\\' && index + 1 < text.length && escapable.test(text[index + 1])) { index += 2; continue; }
      if (char === '>') return { raw: text.slice(at + 1, index), end: index + 1, angle: true };
      if (char === '<' || char === '\n') return null;
      index += 1;
    }
    return null;
  }
  let index = at;
  let depth = 0;
  while (index < text.length) {
    const char = text[index];
    const code = text.charCodeAt(index);
    if (char === '\\' && index + 1 < text.length && escapable.test(text[index + 1])) { index += 2; continue; }
    if (char === '(') { depth += 1; if (depth > 32) return null; }
    else if (char === ')') { if (depth === 0) break; depth -= 1; }
    else if (code <= 0x20 || code === 0x7f) break;
    index += 1;
  }
  if (depth !== 0) return null;
  return { raw: text.slice(at, index), end: index, angle: false };
}
/** A link title at `at`: "…", '…' or (…). */
function linkTitle(text: string, at: number): { text: string; end: number } | null {
  const open = text[at];
  const close = open === '"' ? '"' : open === "'" ? "'" : open === '(' ? ')' : null;
  if (!close) return null;
  let index = at + 1;
  while (index < text.length) {
    const char = text[index];
    if (char === '\\' && index + 1 < text.length && escapable.test(text[index + 1])) { index += 2; continue; }
    if (char === close) return { text: text.slice(at + 1, index), end: index + 1 };
    if (open === '(' && char === '(') return null;
    if (char === '\n' && text[index + 1] === '\n') return null;
    index += 1;
  }
  return null;
}

// --- Inlines --------------------------------------------------------------------------------------------------------
type Inline =
  | { type: 'text'; value: string; line: number; smart?: boolean }
  | { type: 'softbreak' }
  | { type: 'linebreak' }
  | { type: 'code'; value: string }
  | { type: 'html'; value: string; line: number }
  | { type: 'emphasis' | 'strong' | 'delete'; children: Inline[] }
  | { type: 'link'; href: string; title: string | null; children: Inline[]; line: number; unknown: boolean; auto?: boolean }
  | { type: 'image'; src: string; title: string | null; children: Inline[]; line: number; unknown: boolean }
  | { type: 'footnote'; label: string; line: number };

type Delimiter = {
  char: string; count: number; original: number; node: { type: 'text'; value: string; line: number; smart?: boolean };
  index: number; canOpen: boolean; canClose: boolean; previous: Delimiter | null; next: Delimiter | null; active: boolean;
};
type Bracket = { index: number; image: boolean; active: boolean; previous: Bracket | null; delimiter: Delimiter | null; bracketAfter: boolean; position: number };

type Context = {
  references: BlockParser['references'];
  footnoteLabels: Set<string>;
};

class InlineParser {
  subject = '';
  pos = 0;
  lines: number[] = [];
  nodes: Inline[] = [];
  delimiters: Delimiter | null = null;
  brackets: Bracket | null = null;
  context: Context;
  constructor(context: Context) {
    this.context = context;
  }

  /** The source line of a position in the subject. */
  lineAt(position: number) {
    let low = 0;
    let high = this.lines.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.starts[middle] <= position) low = middle;
      else high = middle - 1;
    }
    return this.lines[low] ?? 1;
  }
  starts: number[] = [];

  parse(text: string, lines: number[]): Inline[] {
    this.subject = text;
    this.pos = 0;
    this.nodes = [];
    this.delimiters = null;
    this.brackets = null;
    this.lines = lines;
    this.starts = [0];
    for (let index = 0; index < text.length; index += 1) if (text[index] === '\n') this.starts.push(index + 1);
    while (this.pos < this.subject.length) this.parseInline();
    this.processEmphasis(null);
    return this.nodes;
  }

  text(value: string, smart = true) {
    const node = { type: 'text' as const, value, line: this.lineAt(this.pos), smart };
    this.nodes.push(node);
    return node;
  }

  parseInline() {
    const char = this.subject[this.pos];
    switch (char) {
      case '\n': return this.parseNewline();
      case '\\': return this.parseBackslash();
      case '`': return this.parseBackticks();
      case '*': case '_': case '~': case "'": case '"': return this.handleDelim(char);
      case '[': return this.parseOpenBracket();
      case '!': return this.parseBang();
      case ']': return this.parseCloseBracket();
      case '<': return this.parseAutolink() || this.parseHtml() || (this.text('<'), this.pos += 1);
      case '&': return this.parseEntity();
      default: return this.parseString();
    }
  }

  parseString() {
    const match = /^[^\n`[\]\\!<&*_~'"]+/.exec(this.subject.slice(this.pos));
    if (!match) {
      this.text(this.subject[this.pos]);
      this.pos += 1;
      return;
    }
    let run = match[0];
    // A bare http(s):// address starts after anything but a letter, a www. one at the start or after a space or a
    // punctuation mark.
    for (let index = 0; index < run.length; index += 1) {
      const before = index ? run[index - 1] : this.pos ? this.subject[this.pos - 1] : ' ';
      const char = run[index];
      if (!(/[hH]/.test(char) && !/[A-Za-z]/.test(before)) && !(/[wW]/.test(char) && (unicodeWhitespace.test(before) || unicodePunctuation.test(before)))) continue;
      const link = bareAddress(this.subject, this.pos + index);
      if (!link) continue;
      if (index) {
        run = run.slice(0, index);
        break;
      }
      this.nodes.push({ type: 'link', href: link.href, title: null, children: [{ type: 'text', value: link.text, line: this.lineAt(this.pos), smart: false }], line: this.lineAt(this.pos), unknown: false, auto: true });
      this.pos += link.text.length;
      return;
    }
    this.text(run);
    this.pos += run.length;
  }

  parseNewline() {
    this.pos += 1;
    const last = this.nodes.at(-1);
    if (last && last.type === 'text' && last.value.endsWith(' ')) {
      const hard = last.value.endsWith('  ');
      last.value = last.value.replace(/ +$/, '');
      this.nodes.push({ type: hard ? 'linebreak' : 'softbreak' });
    } else this.nodes.push({ type: 'softbreak' });
    while (this.subject[this.pos] === ' ') this.pos += 1;
  }

  parseBackslash() {
    const next = this.subject[this.pos + 1];
    if (next === '\n') {
      this.pos += 2;
      this.nodes.push({ type: 'linebreak' });
      while (this.subject[this.pos] === ' ') this.pos += 1;
    } else if (next !== undefined && escapable.test(next)) {
      this.text(next, false);
      this.pos += 2;
    } else {
      this.text('\\');
      this.pos += 1;
    }
  }

  parseBackticks() {
    const ticks = /^`+/.exec(this.subject.slice(this.pos))![0];
    const after = this.pos + ticks.length;
    let search = after;
    let match: RegExpExecArray | null;
    const pattern = /`+/g;
    pattern.lastIndex = search;
    while ((match = pattern.exec(this.subject))) {
      if (match[0].length === ticks.length) {
        let contents = this.subject.slice(after, match.index).replace(/\n/g, ' ');
        if (contents.length > 0 && /[^ ]/.test(contents) && contents[0] === ' ' && contents.at(-1) === ' ') contents = contents.slice(1, -1);
        this.nodes.push({ type: 'code', value: contents });
        this.pos = match.index + ticks.length;
        return;
      }
      search = pattern.lastIndex;
    }
    this.text(ticks, false);
    this.pos = after;
  }

  scanDelims(char: string) {
    const start = this.pos;
    let count = 0;
    if (char === "'" || char === '"') {
      count = 1;
      this.pos += 1;
    } else {
      while (this.subject[this.pos] === char) {
        count += 1;
        this.pos += 1;
      }
    }
    const before = start === 0 ? '\n' : charBefore(this.subject, start);
    const after = this.pos >= this.subject.length ? '\n' : charAt(this.subject, this.pos);
    const afterWhite = unicodeWhitespace.test(after);
    const afterPunct = unicodePunctuation.test(after);
    const beforeWhite = unicodeWhitespace.test(before);
    const beforePunct = unicodePunctuation.test(before);
    let leftFlanking = !afterWhite && (!afterPunct || beforeWhite || beforePunct);
    let rightFlanking = !beforeWhite && (!beforePunct || afterWhite || afterPunct);
    // micromark lets a run next to another emphasis marker open or close (*_a_*), as Sätteri does.
    if (char === '*' || char === '_') {
      if (/[*_~]/.test(after)) leftFlanking = true;
      if (/[*_~]/.test(before)) rightFlanking = true;
    }
    let canOpen: boolean;
    let canClose: boolean;
    if (char === '_') {
      canOpen = leftFlanking && (!rightFlanking || beforePunct || beforeWhite);
      canClose = rightFlanking && (!leftFlanking || afterPunct || afterWhite);
    } else if (char === "'") {
      // An apostrophe inside a word (it's, rock'n'roll) neither opens nor closes a quotation.
      canOpen = leftFlanking && !rightFlanking;
      canClose = rightFlanking && !leftFlanking;
    } else {
      canOpen = leftFlanking;
      canClose = rightFlanking;
    }
    this.pos = start;
    return { count, canOpen, canClose };
  }

  handleDelim(char: string) {
    const { count, canOpen, canClose } = this.scanDelims(char);
    if (count < 1) return;
    const start = this.pos;
    this.pos += count;
    const value = char === "'" ? '\u2019' : char === '"' ? '\u201C' : this.subject.slice(start, this.pos);
    const node = this.text(value, false);
    if ((canOpen || canClose) && (char !== '~' || count <= 2)) {
      this.delimiters = { char, count, original: count, node, index: this.nodes.length - 1, canOpen, canClose, previous: this.delimiters, next: null, active: true };
      if (this.delimiters.previous) this.delimiters.previous.next = this.delimiters;
    }
  }

  removeDelimiter(delimiter: Delimiter) {
    if (delimiter.previous) delimiter.previous.next = delimiter.next;
    if (delimiter.next) delimiter.next.previous = delimiter.previous;
    else this.delimiters = delimiter.previous;
  }

  processEmphasis(bottom: Delimiter | null) {
    const openersBottom: Record<string, Delimiter | null> = {};
    let closer = this.delimiters;
    while (closer && closer.previous !== bottom) closer = closer.previous;
    while (closer) {
      if (!closer.canClose) {
        closer = closer.next;
        continue;
      }
      const char = closer.char;
      const key = `${char}${closer.canOpen ? 1 : 0}${closer.original % 3}`;
      let opener = closer.previous;
      let found = false;
      while (opener && opener !== bottom && opener !== (openersBottom[key] ?? null)) {
        const oddMatch = (closer.canOpen || opener.canClose) && closer.original % 3 !== 0 && (opener.original + closer.original) % 3 === 0;
        if (opener.char === char && opener.canOpen && (char === '~' ? opener.count === closer.count : !oddMatch || char === "'" || char === '"')) {
          found = true;
          break;
        }
        opener = opener.previous;
      }
      const oldCloser = closer;
      if (char === '*' || char === '_' || char === '~') {
        if (!found) closer = closer.next;
        else {
          const use = char === '~' ? closer.count : closer.count >= 2 && opener!.count >= 2 ? 2 : 1;
          opener!.count -= use;
          closer.count -= use;
          opener!.node.value = opener!.node.value.slice(0, opener!.node.value.length - use);
          closer.node.value = closer.node.value.slice(0, closer.node.value.length - use);
          const openerIndex = this.nodes.indexOf(opener!.node);
          const closerIndex = this.nodes.indexOf(closer.node);
          const inner = this.nodes.splice(openerIndex + 1, closerIndex - openerIndex - 1);
          const wrapped: Inline = { type: char === '~' ? 'delete' : use === 1 ? 'emphasis' : 'strong', children: inner };
          this.nodes.splice(openerIndex + 1, 0, wrapped);
          // Delimiters between the opener and the closer are gone.
          let between = closer.previous;
          while (between && between !== opener) {
            const previous = between.previous;
            this.removeDelimiter(between);
            between = previous;
          }
          if (opener!.count === 0) {
            this.nodes.splice(this.nodes.indexOf(opener!.node), 1);
            this.removeDelimiter(opener!);
          }
          if (closer.count === 0) {
            this.nodes.splice(this.nodes.indexOf(closer.node), 1);
            const next = closer.next;
            this.removeDelimiter(closer);
            closer = next;
          }
        }
      } else {
        // A quotation mark that found its opening mark closes it; one that could open as well waits as an opening mark.
        if (found) {
          opener!.node.value = char === "'" ? '\u2018' : '\u201C';
          closer.node.value = char === "'" ? '\u2019' : '\u201D';
        } else if (!closer.canOpen) closer.node.value = char === "'" ? '\u2019' : '\u201D';
        closer = closer.next;
      }
      if (!found) {
        openersBottom[key] = oldCloser.previous;
        if (!oldCloser.canOpen) this.removeDelimiter(oldCloser);
      } else if (char === "'" || char === '"') {
        // A matched pair of quotes leaves the stack.
        this.removeDelimiter(opener!);
        this.removeDelimiter(oldCloser);
      }
    }
    while (this.delimiters && this.delimiters !== bottom) this.removeDelimiter(this.delimiters);
  }

  parseOpenBracket() {
    const start = this.pos;
    this.pos += 1;
    // GitHub's footnote reference: [^label] with a definition.
    if (this.subject[this.pos] === '^') {
      const match = /^\^([^\]\s\\]+|(?:\\.|[^\]\s\\])+)\]/.exec(this.subject.slice(this.pos));
      if (match && this.context.footnoteLabels.has(normalizeLabel(match[1]))) {
        this.pos += match[0].length;
        this.nodes.push({ type: 'footnote', label: match[1], line: this.lineAt(start) });
        return;
      }
    }
    this.text('[', false);
    this.brackets = { index: this.nodes.length - 1, image: false, active: true, previous: this.brackets, delimiter: this.delimiters, bracketAfter: false, position: start + 1 };
    if (this.brackets.previous) this.brackets.previous.bracketAfter = true;
  }

  parseBang() {
    const start = this.pos;
    this.pos += 1;
    if (this.subject[this.pos] === '[') {
      this.pos += 1;
      this.text('![', false);
      this.brackets = { index: this.nodes.length - 1, image: true, active: true, previous: this.brackets, delimiter: this.delimiters, bracketAfter: false, position: start + 2 };
      if (this.brackets.previous) this.brackets.previous.bracketAfter = true;
    } else this.text('!');
  }

  parseCloseBracket() {
    const start = this.pos;
    this.pos += 1;
    const opener = this.brackets;
    if (!opener) {
      this.text(']');
      return;
    }
    if (!opener.active) {
      this.text(']');
      this.brackets = opener.previous;
      return;
    }
    const image = opener.image;
    let destination: string | null = null;
    let title: string | null = null;
    let unknown = false;
    let matched = false;
    const save = this.pos;
    // Inline link: (destination "title").
    if (this.subject[this.pos] === '(') {
      this.pos += 1;
      this.spnl();
      const parsed = linkDestination(this.subject, this.pos);
      if (parsed) {
        this.pos = parsed.end;
        const beforeTitle = this.pos;
        const spaced = this.spnl();
        let parsedTitle: ReturnType<typeof linkTitle> = null;
        if (spaced && this.pos > beforeTitle) parsedTitle = linkTitle(this.subject, this.pos);
        if (parsedTitle) this.pos = parsedTitle.end;
        this.spnl();
        if (this.subject[this.pos] === ')') {
          this.pos += 1;
          const decoded = unescapeString(parsed.raw);
          destination = decoded.text;
          unknown = decoded.unknown;
          title = parsedTitle ? unescapeString(parsedTitle.text).text : null;
          matched = true;
        } else this.pos = save;
      } else this.pos = save;
    }
    if (!matched) {
      // Reference link: [text][label], [text][] or [text].
      const before = this.pos;
      const label = this.parseLinkLabel();
      let reference: string | null = null;
      if (label > 2) reference = this.subject.slice(before + 1, before + label - 1);
      else if (!opener.bracketAfter) reference = this.subject.slice(opener.position, start);
      if (label === 0) this.pos = save;
      if (reference !== null) {
        const found = this.context.references.get(normalizeLabel(reference));
        if (found && reference.trim()) {
          destination = found.destination;
          title = found.title;
          unknown = found.unknown;
          matched = true;
        } else if (label > 0) this.pos = save;
      }
    }
    if (!matched) {
      this.pos = save;
      this.brackets = opener.previous;
      this.text(']');
      return;
    }
    const children = this.nodes.splice(opener.index + 1);
    const line = this.lineAt(opener.position);
    this.nodes.pop();
    const node: Inline = image
      ? { type: 'image', src: destination!, title, children, line, unknown }
      : { type: 'link', href: destination!, title, children, line, unknown };
    this.nodes.push(node);
    // The delimiters inside the link are processed within it.
    this.processEmphasisWithin(node, opener.delimiter);
    this.brackets = opener.previous;
    if (!image) {
      for (let bracket = this.brackets; bracket; bracket = bracket.previous) if (!bracket.image) bracket.active = false;
    }
  }

  /** Processes the emphasis inside a link's children: the delimiters after `bottom` belong to them. */
  processEmphasisWithin(node: { children: Inline[] }, bottom: Delimiter | null) {
    const saved = this.nodes;
    this.nodes = node.children;
    this.processEmphasis(bottom);
    node.children = this.nodes;
    this.nodes = saved;
  }

  spnl() {
    const start = this.pos;
    let newline = false;
    while (this.pos < this.subject.length) {
      const char = this.subject[this.pos];
      if (char === ' ' || char === '\t') this.pos += 1;
      else if (char === '\n' && !newline) { newline = true; this.pos += 1; }
      else break;
    }
    return this.pos > start;
  }

  /** The length of a link label at the current position ([…], at most 999 characters), or 0. */
  parseLinkLabel() {
    const match = /^\[(?:[^\\[\]]|\\.){0,1000}\]/s.exec(this.subject.slice(this.pos));
    if (!match || match[0].length > 1001) return 0;
    this.pos += match[0].length;
    return match[0].length;
  }

  parseAutolink() {
    const rest = this.subject.slice(this.pos);
    const email = /^<([a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*)>/.exec(rest);
    if (email) {
      this.nodes.push({ type: 'link', href: `mailto:${email[1]}`, title: null, children: [{ type: 'text', value: email[1], line: this.lineAt(this.pos), smart: false }], line: this.lineAt(this.pos), unknown: false, auto: true });
      this.pos += email[0].length;
      return true;
    }
    const uri = /^<([A-Za-z][A-Za-z0-9.+-]{1,31}:[^<>\x00-\x20]*)>/.exec(rest);
    if (uri) {
      this.nodes.push({ type: 'link', href: uri[1], title: null, children: [{ type: 'text', value: uri[1], line: this.lineAt(this.pos), smart: false }], line: this.lineAt(this.pos), unknown: false, auto: true });
      this.pos += uri[0].length;
      return true;
    }
    return false;
  }

  parseHtml() {
    const match = htmlTag.exec(this.subject.slice(this.pos));
    if (!match) return false;
    this.nodes.push({ type: 'html', value: match[0], line: this.lineAt(this.pos) });
    this.pos += match[0].length;
    return true;
  }

  parseEntity() {
    const entity = entityAt(this.subject, this.pos);
    if (entity && entity.known) {
      this.text(entity.value, false);
      this.pos += entity.length;
    } else {
      this.text('&');
      this.pos += 1;
    }
  }
}

function charAt(text: string, index: number) {
  const code = text.codePointAt(index)!;
  return String.fromCodePoint(code);
}
function charBefore(text: string, index: number) {
  const code = text.charCodeAt(index - 1);
  if (code >= 0xdc00 && code <= 0xdfff && index >= 2) {
    const high = text.charCodeAt(index - 2);
    if (high >= 0xd800 && high <= 0xdbff) return text.slice(index - 2, index);
  }
  return text[index - 1];
}

// Typographic dashes and ellipses in plain text, as CommonMark's "smart" option writes them.
function smartDashes(text: string) {
  return text.replace(/\.\.\./g, '\u2026').replace(/--+/g, (run) => {
    const count = run.length;
    let em = 0;
    let en = 0;
    if (count % 3 === 0) em = count / 3;
    else if (count % 2 === 0) en = count / 2;
    else if (count % 3 === 2) { em = (count - 2) / 3; en = 1; }
    else { em = (count - 4) / 3; en = 2; }
    return '\u2014'.repeat(em) + '\u2013'.repeat(en);
  });
}

// GitHub's bare links: www.…, http(s)://… and e-mail addresses in text, not inside a link.
const domainPart = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*/;
function trimAutolink(link: string) {
  let end = link.length;
  for (;;) {
    const char = link[end - 1];
    if (/[!"'*,.:?\]_~]/.test(char ?? '')) { end -= 1; continue; }
    if (char === ')') {
      const text = link.slice(0, end);
      const open = (text.match(/\(/g) ?? []).length;
      const close = (text.match(/\)/g) ?? []).length;
      if (close > open) { end -= 1; continue; }
    }
    if (char === ';') {
      const entity = /&[A-Za-z0-9]+;$/.exec(link.slice(0, end));
      if (entity) { end -= entity[0].length; continue; }
    }
    break;
  }
  return link.slice(0, end);
}
function validDomain(domain: string) {
  const parts = domain.split('.');
  if (parts.length < 2 || parts.some((part) => !part)) return false;
  return !parts.slice(-2).some((part) => part.includes('_'));
}
/** A bare www. or http(s):// address at `at` (GitHub's rule): its text and the address it links to; null when there is none. */
function bareAddress(subject: string, at: number): { text: string; href: string } | null {
  const rest = subject.slice(at);
  const scheme = /^https?:\/\//i.exec(rest)?.[0] ?? '';
  if (!scheme && !/^www\./i.test(rest)) return null;
  const domain = domainPart.exec(rest.slice(scheme.length))?.[0] ?? '';
  if (!domain || !validDomain(domain)) return null;
  // The address ends at white space or <, and, so that it never swallows a link or an image Markdown would make, at a
  // bracket or at ! before one.
  const link = trimAutolink(/^(?:[^\s<[\]!]|!(?!\[))*/.exec(rest)![0]);
  if (link.length < scheme.length + domain.length) return null;
  return { text: link, href: scheme ? link : `http://${link}` };
}
function autolinkText(node: { value: string; line: number }): Inline[] {
  const text = node.value;
  const out: Inline[] = [];
  let last = 0;
  let index = 0;
  const push = (end: number) => { if (end > last) out.push({ type: 'text', value: text.slice(last, end), line: node.line, smart: true }); };
  while (index < text.length) {
    const before = index === 0 ? ' ' : text[index - 1];
    const rest = text.slice(index);
    let found: string | null = null;
    if (/[A-Za-z0-9.+_-]/.test(text[index]) && !/[A-Za-z0-9.+_-]/.test(before)) {
      const email = /^[A-Za-z0-9.+_-]+@[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+/.exec(rest);
      if (email) {
        let link = email[0];
        while (link.endsWith('.')) link = link.slice(0, -1);
        if (!/[-_]$/.test(link) && link.slice(link.indexOf('@') + 1).includes('.')) found = link;
      }
    }
    if (found) {
      push(index);
      out.push({ type: 'link', href: `mailto:${found}`, title: null, children: [{ type: 'text', value: found, line: node.line, smart: false }], line: node.line, unknown: false, auto: true });
      index += found.length;
      last = index;
    } else index += 1;
  }
  push(text.length);
  return out;
}

/** Merges neighbouring text, links bare addresses and turns dashes and ellipses typographic, outside links. */
function finishInlines(nodes: Inline[], inLink = false): Inline[] {
  const merged: Inline[] = [];
  for (const node of nodes) {
    const last = merged.at(-1);
    if (node.type === 'text' && last?.type === 'text' && (last.smart ?? true) === (node.smart ?? true)) last.value += node.value;
    else merged.push(node.type === 'text' ? { ...node } : node);
  }
  const out: Inline[] = [];
  for (const node of merged) {
    if (node.type === 'text') {
      const pieces = inLink || node.smart === false ? [node] : autolinkText(node);
      for (const piece of pieces) {
        if (piece.type === 'text' && piece.smart !== false) piece.value = smartDashes(piece.value);
        out.push(piece);
      }
    } else if (node.type === 'emphasis' || node.type === 'strong' || node.type === 'delete') {
      out.push({ ...node, children: finishInlines(node.children, inLink) });
    } else if (node.type === 'link' && node.auto && inLink) {
      // A bare address inside a link's text is that text: links do not nest.
      out.push({ type: 'text', value: plainText(node.children), line: node.line, smart: false });
    } else if (node.type === 'link' || node.type === 'image') {
      out.push({ ...node, children: node.type === 'link' && node.auto ? node.children : finishInlines(node.children, true) });
    } else out.push(node);
  }
  // Text pieces next to each other again (a dash or an escaped character between them) read as one.
  const final: Inline[] = [];
  for (const node of out) {
    const last = final.at(-1);
    if (node.type === 'text' && last?.type === 'text') last.value += node.value;
    else final.push(node);
  }
  return final;
}

// --- Checks ---------------------------------------------------------------------------------------------------------
/** Why the build would refuse a link's address, or '' when it accepts it (scripts/check-article-html.mjs). */
export function linkProblem(href: string) {
  const plain = href.replace(/[\u0000-\u0020\u007f]/g, '').toLowerCase();
  if (/^(?:https?:\/\/|mailto:)/.test(plain) || plain.startsWith('#')) return '';
  if (plain.startsWith('/') && !/^\/[/\\]/.test(plain)) return '';
  return 'address';
}
/** Whether an image's address is one of the article's own (scripts/check-article-html.mjs). */
export function imageAllowed(src: string, slug: string) {
  return src.startsWith(`/images/posts/${slug}/`) && !/(?:^|\/)\.\.?(?:\/|$)|[?#\\]/.test(src) && /\.(?:png|jpe?g|gif|webp|avif|svg)$/i.test(src);
}

// --- Rendering ------------------------------------------------------------------------------------------------------
const plainText = (nodes: Inline[]): string => nodes.map((node) => {
  switch (node.type) {
    case 'text': return node.value;
    case 'code': return node.value;
    case 'softbreak': return '\n';
    case 'linebreak': return '\n';
    case 'emphasis': case 'strong': case 'delete': case 'link': case 'image': return plainText(node.children);
    case 'footnote': return '';
    case 'html': return '';
  }
}).join('');

class Renderer {
  options: RenderOptions;
  parser: BlockParser;
  inline: InlineParser;
  problems: MarkdownProblem[] = [];
  headings: Heading[] = [];
  links: Rendered['links'] = [];
  images: Rendered['images'] = [];
  slug = slugger();
  footnoteOrder: string[] = [];
  footnoteCalls = new Map<string, number>();
  constructor(parser: BlockParser, options: RenderOptions) {
    this.options = options;
    this.parser = parser;
    this.inline = new InlineParser({ references: parser.references, footnoteLabels: new Set(parser.footnotes.keys()) });
  }

  problem(line: number, code: ProblemCode, text: string) {
    if (!this.problems.some((item) => item.line === line && item.code === code && item.text === text)) this.problems.push({ line, code, text });
  }

  inlines(lines: string[], numbers: number[]) {
    const text = lines.join('\n').replace(/[ \t]+$/, '');
    return finishInlines(this.inline.parse(text, numbers));
  }

  renderInlines(nodes: Inline[]): string {
    let out = '';
    for (const node of nodes) {
      switch (node.type) {
        case 'text': out += escapeText(node.value); break;
        case 'softbreak': out += '\n'; break;
        case 'linebreak': out += '<br>\n'; break;
        case 'code': out += `<code>${escapeText(node.value)}</code>`; break;
        case 'html':
          this.problem(node.line, node.value.startsWith('<!--') ? 'comment' : 'html', node.value.slice(0, 60));
          out += escapeText(node.value);
          break;
        case 'emphasis': out += `<em>${this.renderInlines(node.children)}</em>`; break;
        case 'strong': out += `<strong>${this.renderInlines(node.children)}</strong>`; break;
        case 'delete': out += `<del>${this.renderInlines(node.children)}</del>`; break;
        case 'link': {
          const href = normalizeUri(node.href);
          this.links.push({ href: node.href, line: node.line });
          if (node.unknown) this.problem(node.line, 'link', node.href);
          else if (linkProblem(node.href)) this.problem(node.line, 'link', node.href);
          out += `<a href="${escapeAttribute(href)}"${node.title !== null ? ` title="${escapeAttribute(node.title)}"` : ''}>${this.renderInlines(node.children)}</a>`;
          break;
        }
        case 'image': {
          const src = normalizeUri(node.src);
          const alt = plainText(node.children);
          this.images.push({ src: node.src, alt, line: node.line });
          if (node.unknown || !imageAllowed(node.src, this.options.slug ?? '')) this.problem(node.line, 'image', node.src);
          if (!alt.trim()) this.problem(node.line, 'alt', node.src);
          out += `<img src="${escapeAttribute(src)}" alt="${escapeAttribute(alt)}"${node.title !== null ? ` title="${escapeAttribute(node.title)}"` : ''}>`;
          break;
        }
        case 'footnote': {
          const label = normalizeLabel(node.label);
          if (!this.footnoteOrder.includes(label)) this.footnoteOrder.push(label);
          const number = this.footnoteOrder.indexOf(label) + 1;
          const calls = (this.footnoteCalls.get(label) ?? 0) + 1;
          this.footnoteCalls.set(label, calls);
          const id = footnoteId(node.label);
          if (!/^[\w-]+$/.test(id)) this.problem(node.line, 'footnote', node.label);
          out += `<sup><a href="#user-content-fn-${id}" id="user-content-fnref-${id}${calls > 1 ? `-${calls}` : ''}" data-footnote-ref aria-describedby="footnote-label">${number}</a></sup>`;
          break;
        }
      }
    }
    return out;
  }

  block(block: Block, tight = false): string {
    switch (block.type) {
      case 'document': return this.blocks(block.children);
      case 'paragraph': {
        if (!block.lines.length) return '';
        const content = this.renderInlines(this.inlines(block.lines, block.numbers));
        return tight ? content : `<p>${content}</p>\n`;
      }
      case 'heading': {
        const nodes = this.inlines(block.lines, block.numbers);
        const content = this.renderInlines(nodes);
        const text = plainText(nodes);
        const id = this.slug(text);
        this.headings.push({ depth: block.level!, id, text, line: block.numbers[0] ?? block.line });
        if (block.level === 1 || block.level! > 4) this.problem(block.numbers[0] ?? block.line, 'heading', String(block.level));
        return `<h${block.level}${this.options.plain ? '' : ` id="${escapeAttribute(id)}"`}>${content}</h${block.level}>\n`;
      }
      case 'thematic': return '<hr>\n';
      case 'code': return this.code(block);
      case 'html': {
        const text = block.lines.join('\n');
        this.problem(block.line, text.trimStart().startsWith('<!--') ? 'comment' : 'html', text.trim().slice(0, 60));
        return `<p>${escapeText(text)}</p>\n`;
      }
      case 'quote': return `<blockquote>\n${this.blocks(block.children)}</blockquote>\n`;
      case 'list': return this.list(block);
      case 'table': return this.table(block);
      case 'footnote': return '';
      case 'item': return '';
    }
  }

  blocks(blocks: Block[], tight = false) {
    return blocks.map((child) => this.block(child, tight)).join('');
  }

  code(block: Block) {
    let lines = block.lines;
    if (!block.fence) {
      // An indented block ends at its last line that is not blank.
      while (lines.length && !/\S/.test(lines.at(-1)!)) lines = lines.slice(0, -1);
    } else lines = lines.slice(1);
    const text = lines.length ? `${lines.join('\n')}\n` : '';
    const language = (block.info ?? '').split(/\s+/)[0];
    // Astro leaves math blocks unhighlighted, and the build refuses the class Markdown gives them.
    if (language === 'math') this.problem(block.line, 'code', language);
    if (this.options.plain) return `<pre><code${language ? ` class="language-${escapeAttribute(language)}"` : ''}>${escapeText(text)}</code></pre>\n`;
    // Shiki's wrapper, as the page has it, with the text in the foreground colour (the preview has no syntax colours).
    const shown = text.replace(/\n$/, '').split('\n').map((line) => `<span class="line">${escapeText(line)}</span>`).join('\n');
    const style = this.options.preview ? '' : ' style="background-color:var(--astro-code-background);color:var(--astro-code-foreground); overflow-x: auto;"';
    return `<pre class="astro-code css-variables"${style} tabindex="0" data-language="${escapeAttribute(language || 'plaintext')}"><code>${shown}</code></pre>\n`;
  }

  list(block: Block) {
    const data = block.list!;
    const tight = data.tight;
    const task = block.children.some((item) => this.taskOf(item) !== null);
    const tag = data.ordered ? 'ol' : 'ul';
    const start = data.ordered && data.start !== 1 ? ` start="${data.start}"` : '';
    const items = block.children.map((item) => this.item(item, tight)).join('');
    return `<${tag}${start}${task ? ' class="contains-task-list"' : ''}>\n${items}</${tag}>\n`;
  }

  /** Whether a list item is a task: [ ] or [x] and a space at the start of its first paragraph; null when it is not. */
  taskOf(item: Block): boolean | null {
    const first = item.children[0];
    if (!first || first.type !== 'paragraph' || !first.lines.length) return null;
    const match = /^\[([ xX])\][ \t]+\S/.exec(first.lines.join('\n'));
    if (!match) return null;
    return match[1] !== ' ';
  }

  item(item: Block, tight: boolean) {
    const task = this.taskOf(item);
    let children = item.children;
    let checkbox = '';
    if (task !== null) {
      const first = children[0];
      const text = first.lines.join('\n').replace(/^\[[ xX]\]/, '');
      const replaced = { ...first, lines: text.split('\n') };
      children = [replaced, ...children.slice(1)];
      checkbox = `<input type="checkbox"${task ? ' checked' : ''} disabled>`;
    }
    const attributes = task !== null ? ' class="task-list-item"' : '';
    if (!children.length) return `<li${attributes}>${checkbox}</li>\n`;
    if (tight) {
      let out = '';
      children.forEach((child, index) => {
        if (child.type === 'paragraph') {
          out += (index === 0 ? checkbox : '') + this.block(child, true);
          if (index < children.length - 1) out += '\n';
        } else {
          if (index === 0) out += checkbox + '\n';
          out += this.block(child);
        }
      });
      return `<li${attributes}>${out}</li>\n`;
    }
    const inner = children.map((child, index) => {
      if (index === 0 && checkbox && child.type === 'paragraph') return `<p>${checkbox}${this.block(child, true)}</p>\n`;
      return this.block(child);
    }).join('');
    return `<li${attributes}>\n${inner}</li>\n`;
  }

  table(block: Block) {
    const align = block.align!;
    const cell = (tag: string, text: string, index: number, number: number) => {
      const style = !align[index] ? '' : this.options.preview ? ` data-align="${align[index]}"` : ` style="text-align: ${align[index]}"`;
      return `<${tag}${style}>${this.renderInlines(finishInlines(this.inline.parse(text, [number])))}</${tag}>\n`;
    };
    const header = tableCells(block.lines[0]);
    let out = '<table>\n<thead>\n<tr>\n';
    out += header.map((text, index) => cell('th', text, index, block.numbers[0])).join('');
    out += '</tr>\n</thead>\n';
    const rows = block.lines.slice(1);
    if (rows.length) {
      out += '<tbody>\n';
      rows.forEach((row, rowIndex) => {
        const cells = tableCells(row);
        out += '<tr>\n';
        for (let index = 0; index < align.length; index += 1) out += cell('td', cells[index] ?? '', index, block.numbers[rowIndex + 1]);
        out += '</tr>\n';
      });
      out += '</tbody>\n';
    }
    return `${out}</table>\n`;
  }

  footnoteSection() {
    if (!this.footnoteOrder.length) return '';
    let out = '<section data-footnotes class="footnotes"><h2 class="sr-only" id="footnote-label">Footnotes</h2>\n<ol>\n';
    // A footnote's own references can call further footnotes, which join the list.
    for (let index = 0; index < this.footnoteOrder.length; index += 1) {
      const label = this.footnoteOrder[index];
      const definition = this.parser.footnotes.get(label)!;
      const id = footnoteId(definition.label!);
      const calls = this.footnoteCalls.get(label) ?? 1;
      const backrefs = Array.from({ length: calls }, (_, call) => {
        const suffix = call ? `-${call + 1}` : '';
        return `<a href="#user-content-fnref-${id}${suffix}" data-footnote-backref="" aria-label="Back to reference ${index + 1}${suffix}" class="data-footnote-backref">↩${call ? `<sup>${call + 1}</sup>` : ''}</a>`;
      }).join(' ');
      const children = definition.children;
      let inner = this.blocks(children);
      const last = children.at(-1);
      if (last?.type === 'paragraph' && inner.endsWith('</p>\n')) inner = `${inner.slice(0, -5)} ${backrefs}</p>\n`;
      else inner += `${backrefs}\n`;
      out += `<li id="user-content-fn-${id}">\n${inner}</li>\n`;
    }
    return `${out}</ol>\n</section>\n`;
  }
}

/** The id GitHub's footnotes give a label: lower case, percent-encoded where it is not plain ASCII. */
function footnoteId(label: string) {
  return normalizeUri(normalizeLabel(label).toLowerCase());
}

/** The body rendered as the article page shows it, with what the page would refuse. */
export function renderMarkdown(source: string, options: RenderOptions = {}): Rendered {
  const parser = new BlockParser();
  const doc = parser.parse(source);
  const renderer = new Renderer(parser, options);
  let html = renderer.block(doc);
  html += renderer.footnoteSection();
  const problems = renderer.problems.sort((a, b) => a.line - b.line);
  return { html, headings: renderer.headings, links: renderer.links, images: renderer.images, problems, footnotes: renderer.footnoteOrder.length };
}
