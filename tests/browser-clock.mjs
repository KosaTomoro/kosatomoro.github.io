// A clock the browser tests drive, so a step that waits on the console's own timing (a look every 15 seconds, a
// request's 15-second limit, a run that deploys after minutes) takes a moment of real time instead.
//
// clockScript goes into a page before its own scripts (Page.addScriptToEvaluateOnNewDocument). From then on the page's
// timers, Date, performance.now and AbortSignal.timeout follow real time plus an offset that the test moves forward
// with window.__clock.warp(ms): the timers that fall due run, in order of their due times as far as one step allows,
// and requests, rendering and everything else go on as they would. The offset is kept in localStorage, so a reload
// keeps the time; the test keeps the same offset for its stand-ins (createClock), so both sides agree on the time.
// window.__clock.skew(ms) makes Date and performance.now lag the timers by ms, as when the computer's time is put back
// while a timer is pending.

export const clockKey = 'test:clock';

/** The page's side, run before anything else in the page. */
function install(key) {
  const RealDate = Date;
  const realNow = () => RealDate.now();
  const realPerf = performance.now.bind(performance);
  const realSet = window.setTimeout.bind(window);
  const realClear = window.clearTimeout.bind(window);
  // A page with no storage of its own (about:blank) keeps its time to itself.
  const stored = { get: () => { try { return Number(localStorage.getItem(key)) || 0; } catch { return 0; } }, set: (value) => { try { localStorage.setItem(key, String(value)); } catch {} } };
  let offset = stored.get();
  let skew = 0;
  // The timers' clock; what the page reads (Date, performance.now) can lag it by skew.
  const base = () => realNow() + offset;
  const timers = new Map();
  let ids = 0;
  const arm = (id) => {
    const timer = timers.get(id);
    if (!timer) return;
    realClear(timer.handle);
    timer.handle = realSet(() => fire(id), Math.max(0, timer.due - base()));
  };
  const fire = (id) => {
    const timer = timers.get(id);
    if (!timer) return;
    if (timer.due > base()) return arm(id);
    if (timer.every) {
      timer.due += timer.every;
      arm(id);
    } else timers.delete(id);
    timer.callback(...timer.args);
  };
  const add = (callback, delay, args, repeat) => {
    const wait = Math.max(repeat ? 1 : 0, Number(delay) || 0);
    const id = ++ids;
    timers.set(id, { callback: typeof callback === 'function' ? callback : () => {}, args, due: base() + wait, every: repeat ? wait : 0 });
    arm(id);
    return id;
  };
  window.setTimeout = (callback, delay, ...args) => add(callback, delay, args, false);
  window.setInterval = (callback, delay, ...args) => add(callback, delay, args, true);
  window.clearTimeout = window.clearInterval = (id) => {
    const timer = timers.get(id);
    if (!timer) return;
    realClear(timer.handle);
    timers.delete(id);
  };
  const now = () => base() - skew;
  function FakeDate(...args) {
    if (!new.target) return new RealDate(now()).toString();
    return Reflect.construct(RealDate, args.length ? args : [now()], new.target);
  }
  FakeDate.prototype = RealDate.prototype;
  FakeDate.now = now;
  FakeDate.parse = RealDate.parse;
  FakeDate.UTC = RealDate.UTC;
  window.Date = FakeDate;
  performance.now = () => realPerf() + offset - skew;
  AbortSignal.timeout = (ms) => {
    const controller = new AbortController();
    add(() => controller.abort(new DOMException('signal timed out', 'TimeoutError')), ms, [], false);
    return controller.signal;
  };
  window.__clock = {
    // Moves the time forward: the timers that fall due run next, on the page's own event loop, in order of their due
    // times (timers armed with no wait run in the order they were armed).
    warp(ms) {
      offset += ms;
      stored.set(offset);
      for (const [id] of [...timers].sort(([, a], [, b]) => a.due - b.due)) arm(id);
    },
    skew(ms) { skew = ms; },
  };
}

export const clockScript = `(${install})(${JSON.stringify(clockKey)});`;

/** The test's side: the same offset for the stand-ins, moved forward together with the page's. */
export function createClock() {
  const clock = {
    offset: 0,
    now: () => Date.now() + clock.offset,
  };
  return clock;
}
