// A stand-in for GitHub Actions' runs of "Check and deploy blog" on main as time passes, and for the anonymous hour's
// allowance, for scripts/test-browser-follow.mjs: the console follows a publish's commit through runs that take their time.
//
// Every commit on main gets a run a moment after it lands. Runs share deploy.yml's concurrency group (pages-main, never
// cancelling a run under way): a run waits for the one before it to end, and a run still waiting is replaced by a newer
// one, which ends it as cancelled. A run that starts does build, then deploy, then sign-in-check, for as long as
// `timing` says, and ends as `plan` says: success; failure (the checks); guard (the console guard holds it back at its
// first step); deploy (the deploy job fails); signin (the sign-in check fails after the deploy). The site serves the
// commit of the last deploy that succeeded. Times are milliseconds since 1970; `now` can be any clock.

const guardStep = 'Check that a console push changes only console content';

/**
 * commits: () => main's commits, oldest first ({ oid, message, date }). timing(commit): seconds for build, deploy and
 * signIn. plan(commit): how its run ends.
 */
export function createActionsStandIn({ repository, commits, timing = () => ({ build: 240, deploy: 40, signIn: 20 }), plan = () => 'success', now = () => Date.now(), firstId = 5000 }) {
  const runs = [];
  const seen = new Set();
  let nextId = firstId;

  /** Gives each commit main has gained its run. */
  function sync() {
    for (const commit of commits()) {
      if (seen.has(commit.oid)) continue;
      seen.add(commit.oid);
      runs.push({
        id: nextId++, sha: commit.oid, title: commit.message.split('\n')[0], created: Date.parse(commit.date) + 1000,
        plan: plan(commit), timing: timing(commit),
      });
    }
  }

  // Each run's course, worked out from the start: when it starts or is replaced, and when each job begins and ends.
  function course(at) {
    const known = runs.filter((run) => run.created <= at).sort((a, b) => a.created - b.created);
    let free = 0;
    return known.map((run, index) => {
      const start = Math.max(run.created + 2000, free);
      const replacer = known.slice(index + 1).find((other) => other.created < start);
      if (replacer) return { run, cancelled: replacer.created };
      const seconds = (value) => value * 1000;
      const jobs = [];
      let clock = start + 3000;
      const add = (name, length, fails, step) => {
        const job = { name, started: clock, ended: clock + length, conclusion: fails ? 'failure' : 'success', failedStep: fails ? step : null };
        jobs.push(job);
        clock = job.ended + 2000;
        return !fails;
      };
      const ok = add('build', run.plan === 'guard' ? Math.min(seconds(run.timing.build), 12_000) : seconds(run.timing.build), run.plan === 'failure' || run.plan === 'guard',
        run.plan === 'guard' ? guardStep : 'Run npm run verify')
        && add('deploy', seconds(run.timing.deploy), run.plan === 'deploy', 'Deploy to GitHub Pages')
        && add('sign-in-check', seconds(run.timing.signIn), run.plan === 'signin', 'Check the live sign-in settings');
      const end = jobs.at(-1).ended;
      for (const name of ['build', 'deploy', 'sign-in-check'].slice(jobs.length)) jobs.push({ name, started: null, ended: end, conclusion: 'skipped', failedStep: null });
      free = end;
      return { run, start, jobs, end, ok };
    });
  }

  const iso = (time) => new Date(time).toISOString();
  const restJob = (job, at) => {
    const done = job.ended <= at;
    const running = job.started !== null && job.started <= at && !done;
    return {
      name: job.name, status: done ? 'completed' : running ? 'in_progress' : 'queued', conclusion: done ? job.conclusion : null,
      started_at: job.started !== null && job.started <= at ? iso(job.started) : null, completed_at: done ? iso(job.ended) : null,
      steps: [{ name: 'Set up job', conclusion: job.started !== null && job.started <= at ? 'success' : null },
        { name: job.failedStep ?? 'Run the job', conclusion: done ? job.conclusion : null }],
    };
  };

  /** The runs list as GitHub's REST API gives it now, newest first. */
  function list(at = now()) {
    sync();
    return course(at).map((entry) => {
      const { run } = entry;
      const base = { id: run.id, display_title: run.title, head_sha: run.sha, event: 'push', created_at: iso(run.created), html_url: `https://github.com/${repository}/actions/runs/${run.id}`, run_attempt: 1 };
      if (entry.cancelled) return { ...base, status: entry.cancelled <= at ? 'completed' : 'pending', conclusion: entry.cancelled <= at ? 'cancelled' : null, updated_at: iso(Math.min(entry.cancelled, at)) };
      if (at < entry.start) return { ...base, status: at < run.created + 2000 ? 'queued' : 'pending', conclusion: null, updated_at: iso(run.created) };
      if (at < entry.end) return { ...base, status: 'in_progress', conclusion: null, updated_at: iso(at) };
      return { ...base, status: 'completed', conclusion: entry.jobs.some((job) => job.conclusion === 'failure') ? 'failure' : 'success', updated_at: iso(entry.end) };
    }).reverse();
  }

  /** A run's jobs as GitHub's REST API gives them now (none while it waits, or once it was replaced). */
  function jobs(id, at = now()) {
    sync();
    const entry = course(at).find((item) => item.run.id === Number(id));
    if (!entry || entry.cancelled || at < entry.start) return [];
    return entry.jobs.map((job) => restJob(job, at));
  }

  /** The commit the site serves now: that of the last deploy that succeeded, or null before any. */
  function deployed(at = now()) {
    sync();
    let best = null;
    for (const entry of course(at)) {
      const deploy = entry.jobs?.find((job) => job.name === 'deploy' && job.conclusion === 'success' && job.ended <= at);
      if (deploy && (!best || deploy.ended > best.ended)) best = { sha: entry.run.sha, ended: deploy.ended };
    }
    return best?.sha ?? null;
  }

  /** When the run of a commit deploys (or null if it will not), as things stand: for waiting in a test. */
  function deployEnd(sha) {
    sync();
    const entry = course(Infinity).find((item) => item.run.sha === sha && !item.cancelled);
    return entry?.jobs.find((job) => job.name === 'deploy' && job.conclusion === 'success')?.ended ?? null;
  }

  return { sync, list, jobs, deployed, deployEnd, runs };
}

/** GitHub's anonymous allowance: `limit` requests an hour from the first one, then 403 until the hour resets. */
export function createAllowance({ limit = 60, now = () => Date.now() } = {}) {
  const state = { limit, start: null, used: 0 };
  return {
    state,
    /** Counts one request: whether it is answered, and the headers GitHub would send. */
    take() {
      const at = now();
      if (state.start === null || at >= state.start + 3_600_000) Object.assign(state, { start: at, used: 0 });
      const reset = Math.floor((state.start + 3_600_000) / 1000);
      if (state.used >= state.limit) return { ok: false, remaining: 0, reset };
      state.used += 1;
      return { ok: true, remaining: state.limit - state.used, reset };
    },
  };
}
