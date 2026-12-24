// Small helpers for the console's scripts, which build their rows with the DOM rather than HTML strings, so text from
// a draft or from GitHub is only ever text. The page's policy forbids style attributes, so states go in data-*.
type Child = Node | string | null | undefined | false;

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attributes: Record<string, string | boolean | undefined> = {}, ...children: Child[]) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === undefined || value === false) continue;
    element.setAttribute(name, value === true ? '' : value);
  }
  element.append(...children.filter((child): child is Node | string => !!child || child === ''));
  return element;
}

/** A link that opens in a new tab, saying so to screen readers. */
export function external(href: string, ...children: Child[]) {
  return el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, ...children, el('span', { class: 'sr-only' }, '（在新窗口打开）'));
}

/** A commit's short hash, linked to it on GitHub. */
export function commitLink(repo: string, sha: string) {
  return external(`https://github.com/${repo}/commit/${sha}`, el('code', {}, sha.slice(0, 7)));
}

/** Times as the console writes them, in the site's time zone: 12月24日 10:05. */
export function formatter(timeZone: string | undefined) {
  const day = new Intl.DateTimeFormat('zh-CN', { timeZone, month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const clock = new Intl.DateTimeFormat('zh-CN', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return { at: (time: string | number) => day.format(new Date(time)), clock: (time: string | number) => clock.format(new Date(time)) };
}

const arrows = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];

/** A radio group of buttons: only the chosen one is a Tab stop, and the arrow keys move and choose, as in a radio group. */
export function rove(group: HTMLElement, choose: (value: string) => void) {
  const radios = () => [...group.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  const sync = () => {
    const list = radios();
    const checked = list.find((radio) => radio.getAttribute('aria-checked') === 'true') ?? list[0];
    for (const radio of list) radio.tabIndex = radio === checked ? 0 : -1;
  };
  group.addEventListener('keydown', (event) => {
    if (!arrows.includes(event.key)) return;
    event.preventDefault();
    const list = radios();
    const index = list.indexOf(document.activeElement as HTMLButtonElement);
    const step = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
    const next = event.key === 'Home' ? list[0] : event.key === 'End' ? list[list.length - 1] : list[(index + step + list.length) % list.length];
    next.focus();
    choose(next.value);
  });
  sync();
  return sync;
}
