// A clock the browser tests drive, so a step that waits on the console's own timing (a look every 15 seconds, a
// request's 15-second limit, a run that deploys after minutes) takes a moment of real time instead.
//
// clockScript(start) goes into a page before its own scripts (Page.addScriptToEvaluateOnNewDocument). From then on the
// page's time stands still unless the test moves it: Date, performance.now, the timers and AbortSignal.timeout all
// follow a time that starts at `start` and moves only with window.__clock.warp(ms), after which the timers that fell
// due run in order of their due times. Requests, rendering and everything else go on as they would. The time is kept in
// localStorage, so a reload keeps it; the test's own clock (createClock) moves with it, for the stand-ins, so the two
// sides agree and a slow machine changes how long a step takes, never what it sees. window.__clock.skew(ms) makes Date
// and performance.now lag the timers by ms, as when the computer's time is put back while a timer is pending.

export const clockKey = 'test:clock';

/** The page's side, run before anything else in the page. */
function install(key, start) {
  const RealDate = Date;
  const realPerf = performance.now.bind(performance);
  const realSet = window.setTimeout.bind(window);
  const realClear = window.clearTimeout.bind(window);
  // A page with no storage of its own (about:blank) keeps its time to itself.
  const stored = {
    get() { try { return Number(localStorage.getItem(key)) || start; } catch { return start; } },
    set(value) { try { localStorage.setItem(key, String(value)); } catch {} },
  };
  let time = stored.get();
  let skew = 0;
  const installedAt = time;
  const perfAt = realPerf();
  const timers = new Map();
  let ids = 0;
  // A timer runs once the time has reached it, on the page's own event loop.
  const arm = (id) => {
    const timer = timers.get(id);
    if (!timer || timer.due > time) return;
    realClear(timer.handle);
    timer.handle = realSet(() => fire(id), 0);
  };
  const fire = (id) => {
    const timer = timers.get(id);
    if (!timer || timer.due > time) return;
    if (timer.every) {
      timer.due += timer.every;
      arm(id);
    } else timers.delete(id);
    timer.callback(...timer.args);
  };
  const add = (callback, delay, args, repeat) => {
    const wait = Math.max(repeat ? 1 : 0, Number(delay) || 0);
    const id = ++ids;
    timers.set(id, { callback: typeof callback === 'function' ? callback : () => {}, args, due: time + wait, every: repeat ? wait : 0 });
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
  const now = () => time - skew;
  function FakeDate(...args) {
    if (!new.target) return new RealDate(now()).toString();
    return Reflect.construct(RealDate, args.length ? args : [now()], new.target);
  }
  FakeDate.prototype = RealDate.prototype;
  FakeDate.now = now;
  FakeDate.parse = RealDate.parse;
  FakeDate.UTC = RealDate.UTC;
  window.Date = FakeDate;
  performance.now = () => perfAt + time - installedAt - skew;
  AbortSignal.timeout = (ms) => {
    const controller = new AbortController();
    add(() => controller.abort(new DOMException('signal timed out', 'TimeoutError')), ms, [], false);
    return controller.signal;
  };
  window.__clock = {
    // Moves the time forward: the timers that fall due run next, in order of their due times.
    warp(ms) {
      time += ms;
      stored.set(time);
      for (const [id] of [...timers].sort(([, a], [, b]) => a.due - b.due)) arm(id);
    },
    skew(ms) { skew = ms; },
  };
}

/** The script that gives a page the clock, its time starting at `start` (milliseconds since 1970). */
export const clockScript = (start) => `(${install})(${JSON.stringify(clockKey)}, ${Number(start)});`;

/** The test's side: the same time for the stand-ins, moved forward together with the page's. */
export function createClock(start = Date.now()) {
  const clock = {
    start,
    time: start,
    now: () => clock.time,
  };
  return clock;
}
