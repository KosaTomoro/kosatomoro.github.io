// Loaded on first use only. Keep navigation, theme persistence and language switching
// with the existing controls, including the current query and unavailable translations.
import { findMatches, warmSearch } from './search.js';

let palette;
export async function openPalette(trigger) {
  if (!palette) palette = createPalette(trigger);
  const open = await palette;
  open();
}

async function createPalette(trigger) {
  const config = await (await fetch('/commands.json')).json();
  const t = document.documentElement.lang === 'en' ? config.en : config.zh;
  const sheet = document.createElement('link');
  sheet.rel = 'stylesheet';
  sheet.href = config.sheet;
  await new Promise((resolve, reject) => {
    sheet.onload = resolve;
    sheet.onerror = reject;
    document.head.append(sheet);
  });

  const dialog = document.createElement('dialog');
  dialog.id = 'palette';
  dialog.setAttribute('aria-label', trigger.getAttribute('aria-label'));
  const header = document.createElement('header');
  const input = document.createElement('input');
  input.role = 'combobox';
  input.placeholder = t.prompt;
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('aria-label', t.prompt);
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', 'palette-list');
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = 'Esc';
  close.setAttribute('aria-label', t.close);
  header.append(input, close);
  const list = document.createElement('div');
  list.id = 'palette-list';
  list.role = 'listbox';
  list.setAttribute('aria-label', trigger.getAttribute('aria-label'));
  const status = document.createElement('p');
  status.role = 'status';
  const footer = document.createElement('footer');
  const hint = document.createElement('span');
  hint.textContent = t.help;
  footer.append(trigger.getAttribute('aria-label'), hint);
  dialog.append(header, list, status, footer);
  document.body.append(dialog);

  function commands() {
    const items = [];
    for (const link of document.querySelectorAll('.site-header [data-key], .footer-links a[href$="/rss.xml"]')) {
      const label = link.getAttribute('aria-label') || link.querySelector('span')?.textContent || link.textContent;
      const key = document.querySelector('.shortcut-toggle')?.ariaPressed === 'true' ? link.dataset.key : '';
      items.push({ label, key, run: () => link.click() });
    }
    const theme = document.querySelector('.theme-toggle');
    items.push({ label: theme.title, run: () => theme.click() });
    const language = document.querySelector('a.language-switch');
    if (language) items.push({ label: t.language, run: () => language.click() });
    return items;
  }

  let items = [];
  let selected = -1;
  let timer;
  let version = 0;
  let composing = false;

  function select(index, scroll = true) {
    if (!items.length) return;
    const next = (index + items.length) % items.length;
    list.children[selected]?.setAttribute('aria-selected', 'false');
    selected = next;
    const option = list.children[selected];
    option.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', option.id);
    if (scroll) option.scrollIntoView({ block: 'nearest' });
  }

  function execute(index) {
    const item = items[index];
    if (!item) return;
    if (!item.retry) dialog.close();
    else input.focus();
    item.run();
  }

  function render(rows, active = 0) {
    items = rows;
    selected = -1;
    input.removeAttribute('aria-activedescendant');
    input.setAttribute('aria-expanded', String(items.length > 0));
    list.replaceChildren(...items.map(({ label, key, kind }, index) => {
      const option = document.createElement('div');
      option.role = 'option';
      option.id = 'palette-option-' + index;
      option.textContent = label;
      option.setAttribute('aria-selected', 'false');
      if (kind || key) {
        const detail = document.createElement(kind ? 'span' : 'kbd');
        detail.textContent = kind || key.toUpperCase();
        option.append(detail);
      }
      option.addEventListener('pointermove', () => select(index, false));
      option.addEventListener('mousedown', event => event.preventDefault());
      option.addEventListener('click', () => execute(index));
      return option;
    }));
    select(active);
  }

  function refresh() {
    const request = ++version;
    clearTimeout(timer);
    status.textContent = '';
    const query = input.value.trim();
    const actions = commands().filter(({ label }) => label.toLowerCase().includes(query.toLowerCase()));
    render(actions);
    if (!query) return;
    status.textContent = t.searching;
    timer = setTimeout(async () => {
      try {
        const { matches } = await findMatches(query, 10);
        if (request !== version || !dialog.open) return;
        const results = matches.map(({ meta, url }) => ({
          label: meta.title, kind: meta.kind === 'fact' ? t.fact : t.post, run: () => location.assign(url),
        }));
        status.textContent = actions.length || results.length ? '' : t.none.replace('{query}', () => query);
        render([...actions, ...results], Math.max(0, selected));
      } catch {
        if (request !== version || !dialog.open) return;
        status.textContent = '';
        render([...actions, { label: t.failure, retry: true, run: refresh }], Math.max(0, selected));
      }
    }, 80);
  }

  input.addEventListener('compositionstart', () => {
    composing = true;
    ++version;
    clearTimeout(timer);
  });
  input.addEventListener('compositionend', () => { composing = false; refresh(); });
  input.addEventListener('input', () => { if (!composing) refresh(); });
  input.addEventListener('keydown', event => {
    // Safari may end composition before delivering the IME's final Enter (legacy code 229).
    if (composing || event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey) return;
    if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Enter') execute(selected);
    else select(selected + (event.key === 'ArrowDown' ? 1 : -1));
  });
  dialog.addEventListener('cancel', event => { if (composing) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    ++version;
    clearTimeout(timer);
    composing = false;
  });
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.close();
  });

  return () => {
    if (document.querySelector('dialog[open]')) return;
    composing = false;
    input.value = '';
    dialog.showModal();
    input.focus();
    warmSearch();
    refresh();
  };
}
