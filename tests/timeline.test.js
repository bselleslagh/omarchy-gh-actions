const {test} = require('node:test');
const assert = require('node:assert/strict');
const {load} = require('./load.js');

const Model = load('Model.js');
const Timeline = load('Timeline.js');

// vm objects have another realm's prototypes, which deepEqual treats as different.
const plain = value => JSON.parse(JSON.stringify(value));

const NOW = Date.parse('2026-11-05T12:00:00Z');
const repo = 'acme/app';
const iso = ms => new Date(ms).toISOString();

function run(id, fields = {}) {
  return Model.normalizeRun({
    id,
    name: 'CI',
    status: 'in_progress',
    conclusion: null,
    branch: 'main',
    actor: 'teammate',
    trigger: 'teammate',
    url: `https://github.com/${repo}/actions/runs/${id}`,
    created: iso(NOW - 600000),
    started: iso(NOW - 600000),
    updated: iso(NOW - 1000),
    attempt: 1,
    ...fields,
  }, repo);
}

const done = (id, conclusion, fields = {}) => run(id, {status: 'completed', conclusion, ...fields});

const secs = n => n * 1000;
// A job as GitHub lists it, `from` and `to` in seconds after T0.
const T0 = NOW - 600000;
const ghJob = (id, name, from, to, conclusion = 'success', extra = {}) => ({
  id, name,
  status: to === null ? (from === null ? 'queued' : 'in_progress') : 'completed',
  conclusion: to === null ? null : conclusion,
  started: from === null ? null : iso(T0 + secs(from)),
  completed: to === null ? null : iso(T0 + secs(to)),
  ...extra,
});

test('the baseline is the newest earlier finished run of the workflow on the default branch', () => {
  const created = minutesAgo => ({created: iso(NOW - minutesAgo * 60000)});
  const current = run(10, {branch: 'feature', ...created(5)});
  const page = [
    current,
    done(9, 'success', {branch: 'main', ...created(2)}),                 // after it
    done(8, 'success', {branch: 'main', name: 'Deploy', ...created(30)}), // another workflow
    run(7, {branch: 'main', ...created(40)}),                             // still running
    done(6, 'skipped', {branch: 'main', ...created(45)}),                 // did nothing
    done(5, 'failure', {branch: 'main', ...created(50)}),                 // the one
    done(4, 'success', {branch: 'dev', ...created(55)}),                  // not the default branch
    done(3, 'success', {branch: 'main', ...created(90)}),                 // older
  ];
  assert.equal(Timeline.baselineFor(current, page, 'main').id, 5);
  assert.equal(Timeline.baselineFor(current, page, 'dev').id, 4);
  assert.equal(Timeline.baselineFor(current, page, 'trunk'), null);
  assert.equal(Timeline.baselineFor(current, undefined, 'main'), null);
  // A run on the default branch is compared with the one before it, not itself.
  const onMain = done(5, 'failure', {branch: 'main', ...created(50)});
  assert.equal(Timeline.baselineFor(onMain, page, 'main').id, 3);
});

test('a job is compared with the same job in the baseline, ignoring small differences', () => {
  const now = T0 + secs(400);
  const one = (from, to, conclusion, extra) => Model.jobSummary({jobs: [ghJob(1, 'test', from, to, conclusion, extra)]}).jobs[0];
  const compare = (now_, then) => plain(Timeline.compareJob(now_, then, now));
  assert.deepEqual(compare(one(0, 60), null), {kind: 'new'});
  assert.deepEqual(compare(one(0, 60, 'failure'), one(0, 60)), {kind: 'broke'});
  // Failing then too is no news, and takes no colour.
  assert.deepEqual(compare(one(0, 60, 'failure'), one(0, 90, 'failure')), {kind: 'same', beforeMs: 90000});
  assert.deepEqual(compare(one(0, 300), one(0, 240)), {kind: 'slower', deltaMs: 60000, beforeMs: 240000});
  assert.deepEqual(compare(one(0, 180), one(0, 240)), {kind: 'faster', deltaMs: -60000, beforeMs: 240000});
  // Under five seconds, or under 15%, is the same.
  assert.deepEqual(compare(one(0, 9), one(0, 13)), {kind: 'same', beforeMs: 13000});
  assert.deepEqual(compare(one(0, 260), one(0, 240)), {kind: 'same', beforeMs: 240000});
  assert.deepEqual(compare(one(0, 277), one(0, 240)), {kind: 'slower', deltaMs: 37000, beforeMs: 240000});
  // Still running: only slower, and only once past the earlier time.
  assert.deepEqual(compare(one(300, null), one(0, 240)), {kind: 'same', beforeMs: 240000});
  assert.deepEqual(compare(one(100, null), one(0, 240)), {kind: 'slower', deltaMs: 60000, beforeMs: 240000});
  // Queued: its earlier time.
  assert.deepEqual(compare(one(null, null), one(0, 240)), {kind: 'same', beforeMs: 240000});
  // It ran now but not then.
  assert.deepEqual(compare(one(0, 60), one(0, 0, 'skipped')), {kind: 'new'});
});

// A running run: three jobs done, three running, one still queued.
function runningScene() {
  const current = run(20, {started: iso(T0), created: iso(T0)});
  const summary = Model.jobSummary({total: 8, jobs: [
    ghJob(1, 'changes', 0, 9),
    ghJob(2, 'rubocop', 2, 47),
    ghJob(3, 'brakeman', 2, 40),
    ghJob(4, 'test', 12, null),
    ghJob(5, 'build', 12, null),
    ghJob(6, 'cucumber', 16, null),
    ghJob(7, 'deploy', null, null),
    ghJob(8, 'notify', 0, 0, 'skipped'),
  ]});
  const B0 = T0 - 3600000;
  const at = s => iso(B0 + secs(s));
  const baseline = Model.jobSummary({jobs: [
    {id: 11, name: 'changes', status: 'completed', conclusion: 'success', started: at(0), completed: at(9)},
    {id: 12, name: 'rubocop', status: 'completed', conclusion: 'success', started: at(3), completed: at(46)},
    {id: 13, name: 'brakeman', status: 'completed', conclusion: 'success', started: at(3), completed: at(39)},
    {id: 14, name: 'test', status: 'completed', conclusion: 'success', started: at(12), completed: at(272)},
    {id: 15, name: 'build', status: 'completed', conclusion: 'success', started: at(12), completed: at(180)},
    {id: 16, name: 'cucumber', status: 'completed', conclusion: 'success', started: at(16), completed: at(308)},
    {id: 17, name: 'deploy', status: 'completed', conclusion: 'success', started: at(310), completed: at(386)},
  ]});
  return {current, summary, baseline, now: T0 + secs(191)};
}

test('the timeline puts jobs on one axis from the first start, with now and what the baseline expects', () => {
  const {current, summary, baseline, now} = runningScene();
  const line = Timeline.timeline(current, summary, baseline, now);
  const byName = Object.fromEntries(line.rows.map(row => [row.job.name, row]));
  assert.equal(line.nowMs, secs(191));
  assert.deepEqual(plain(line.skipped), ['notify']);
  assert.deepEqual(plain(line.rows.map(row => row.job.name)), ['changes', 'rubocop', 'brakeman', 'test', 'build', 'cucumber', 'deploy']);
  // Done: a solid bar where it ran.
  assert.deepEqual(plain([byName.rubocop.startMs, byName.rubocop.endMs, byName.rubocop.expectedEndMs]), [secs(2), secs(47), null]);
  // Running: solid to now, shaded on to where the same job ended before.
  assert.equal(byName.test.running, true);
  assert.deepEqual(plain([byName.test.startMs, byName.test.endMs, byName.test.expectedEndMs]), [secs(12), secs(191), secs(272)]);
  // Already past its earlier time: no shade.
  assert.equal(byName.build.expectedEndMs, null);
  assert.equal(byName.build.compare.kind, 'same');
  // Queued: shade only, from where it started before, but never before now.
  assert.equal(byName.deploy.queued, true);
  assert.deepEqual(plain([byName.deploy.startMs, byName.deploy.endMs, byName.deploy.expectedEndMs]), [secs(310), null, secs(386)]);
  // Where each job ran before, on the baseline's own clock.
  assert.deepEqual(plain(byName.test.before), {startMs: secs(12), endMs: secs(272)});
  // The axis reaches the latest end, and its marks are whole minutes.
  assert.equal(line.spanMs, secs(386));
  assert.deepEqual(plain(line.ticks.map(tick => tick.label)), ['0', '2m', '4m', '6m']);
  assert.deepEqual(plain(line.ticks.map(tick => tick.ms)), [0, 120000, 240000, 360000]);
  for (const row of line.rows) {
    assert.ok(row.startMs === null || (row.startMs >= 0 && row.startMs <= line.spanMs), row.job.name);
    assert.ok((row.endMs || 0) <= line.spanMs && (row.expectedEndMs || 0) <= line.spanMs, row.job.name);
  }
});

test('a queued job is not shaded before now, and nothing is without a baseline', () => {
  const {current, summary, baseline} = runningScene();
  const late = Timeline.timeline(current, summary, baseline, T0 + secs(350));
  const deploy = late.rows.find(row => row.job.name === 'deploy');
  assert.deepEqual(plain([deploy.startMs, deploy.expectedEndMs]), [secs(350), secs(426)]);
  const alone = Timeline.timeline(current, summary, null, T0 + secs(191));
  for (const row of alone.rows) {
    assert.equal(row.compare, null);
    assert.equal(row.expectedEndMs, null);
    assert.equal(row.before, null);
  }
  const queued = alone.rows.find(row => row.job.name === 'deploy');
  assert.deepEqual(plain([queued.startMs, queued.endMs]), [null, null]);
  assert.equal(alone.spanMs, secs(191));
});

test('a finished run has no now, and its jobs end where they ended', () => {
  const current = done(21, 'failure', {started: iso(T0)});
  const summary = Model.jobSummary({jobs: [ghJob(1, 'test', 5, 152, 'failure'), ghJob(2, 'build', 5, 254)]});
  const line = Timeline.timeline(current, summary, null, NOW + 3600000);
  assert.equal(line.nowMs, null);
  assert.deepEqual(plain(line.rows.map(row => [row.startMs, row.endMs])), [[0, secs(147)], [0, secs(249)]]);
  assert.equal(line.spanMs, secs(249));
  // No jobs yet: an empty axis from the run's start.
  const empty = Timeline.timeline(run(22, {started: iso(NOW - 30000)}), null, null, NOW);
  assert.deepEqual(plain(empty.rows), []);
  assert.equal(empty.nowMs, 30000);
});

test('the time axis has at most five marks, at round steps', () => {
  const labels = ms => plain(Timeline.ticks(ms).map(tick => tick.label));
  assert.deepEqual(labels(45000), ['0', '10s', '20s', '30s', '40s']);
  assert.deepEqual(labels(10000), ['0', '5s', '10s']);
  assert.deepEqual(labels(90000), ['0', '30s', '1m', '1m 30s']);
  assert.deepEqual(labels(50 * 60000), ['0', '15m', '30m', '45m']);
  assert.deepEqual(labels(90 * 60000), ['0', '30m', '1h', '1h 30m']);
  assert.deepEqual(labels(3 * 3600000), ['0', '1h', '2h', '3h']);
  for (const span of [1000, 59000, 61000, 299000, 1234567, 7200000, 30 * 3600000])
    assert.ok(Timeline.ticks(span).length <= 5, String(span));
});

test('the job shown first is the first failed, else running, else the last that ran', () => {
  const summary = jobs => Model.jobSummary({jobs});
  assert.equal(Timeline.defaultJob(summary([ghJob(1, 'a', 0, 9), ghJob(2, 'b', 0, null), ghJob(3, 'c', 0, 9, 'failure'), ghJob(4, 'd', 0, 9, 'failure')])), 3);
  assert.equal(Timeline.defaultJob(summary([ghJob(1, 'a', 0, 9), ghJob(2, 'b', 0, null), ghJob(3, 'c', 0, null)])), 2);
  assert.equal(Timeline.defaultJob(summary([ghJob(1, 'a', 0, 9), ghJob(2, 'b', 0, 9), ghJob(3, 'c', 0, 0, 'skipped')])), 2);
  assert.equal(Timeline.defaultJob(summary([ghJob(1, 'a', null, null)])), 0);
  assert.equal(Timeline.defaultJob(null), 0);
});

test('arrow keys move between the timeline\'s jobs and leave the run past either end', () => {
  const rows = [1, 2, 3].map(id => ({job: {id}}));
  assert.equal(Timeline.nextJob(rows, 2, 1), 3);
  assert.equal(Timeline.nextJob(rows, 2, -1), 1);
  assert.equal(Timeline.nextJob(rows, 3, 1), null);
  assert.equal(Timeline.nextJob(rows, 1, -1), null);
  assert.equal(Timeline.nextJob(rows, 0, 1), 1);
  assert.equal(Timeline.nextJob(rows, 0, -1), 3);
  assert.equal(Timeline.nextJob([], 0, 1), null);
});

test('a long job shows a window of its steps with the failed one in it', () => {
  const steps = state => Array.from({length: 20}, (_, i) => ({number: i + 1, state: i === 14 ? state : 'done'}));
  const numbers = window => plain(window.steps.map(step => step.number));
  const failed = Timeline.stepWindow(steps('failed'), 12);
  assert.equal(failed.from, 8);
  assert.deepEqual(numbers(failed), [9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  assert.equal(Timeline.stepWindow(steps('active'), 12).from, 8);
  assert.equal(Timeline.stepWindow(steps('done'), 12).from, 0);
  const early = Array.from({length: 20}, (_, i) => ({number: i + 1, state: i === 2 ? 'failed' : 'done'}));
  assert.equal(Timeline.stepWindow(early, 12).from, 0);
  assert.equal(Timeline.stepWindow(early.slice(0, 5), 12).steps.length, 5);
  assert.deepEqual(plain(Timeline.stepWindow(undefined, 12)), {from: 0, steps: []});
});

// ---------- Comparing over a session ----------
//
// The panel picks the baseline on the repo's list page and default branch and
// asks the service for what it lacks; the service queues that request. This
// plays both sides with the functions they call, so the requests can be counted.
function session(page) {
  const s = {queue: [], current: null, pages: {[repo]: page}, branches: {}, baselines: {}};
  const pick = run => Timeline.baselineFor(run, s.pages[run.repo], s.branches[run.repo] || '');
  // Expanding a run, reopening the panel on it, or its baseline changing.
  s.expand = run => {
    const request = Model.comparisonRequest(run.repo, s.branches[run.repo] || '', pick(run), s.baselines);
    if (request) Model.enqueue(s.queue, s.current, request, true);
  };
  // What the panel compares with: the baseline's jobs, or null.
  s.compared = run => {
    const baseline = pick(run);
    return baseline ? s.baselines[Model.baselineKey(baseline)] || null : null;
  };
  s.ids = () => plain(s.queue.map(request => request.id));
  // GitHub answers the next request, null for a failure, kept as the service keeps it.
  s.answer = body => {
    const request = s.queue.shift();
    if (request.kind === 'repo' && Model.defaultBranch(body)) s.branches[request.repo] = Model.defaultBranch(body);
    if (request.kind === 'baseline' && body)
      s.baselines = Model.remember(s.baselines, request.baseline, Model.jobSummary(body), Model.MAX_BASELINES);
  };
  s.removeRepo = name => {
    delete s.pages[name];
    s.queue = s.queue.filter(request => request.repo !== name);
    s.branches = Model.withoutKey(s.branches, name);
    s.baselines = Model.withoutRepoRuns(s.baselines, name);
  };
  return s;
}

const minutesAgo = minutes => iso(NOW - minutes * 60000);
const current = run(10, {branch: 'feature', created: minutesAgo(5)});
const onMain = done(5, 'success', {branch: 'main', created: minutesAgo(50)});
const onTrunk = done(6, 'success', {branch: 'trunk', created: minutesAgo(40)});
const baselineJobs = {jobs: [ghJob(1, 'test', 0, 60)]};

test('while the default branch is unknown, nothing is compared and only the branch is asked for', () => {
  const s = session([current, onMain, onTrunk]);
  s.expand(current);
  assert.deepEqual(s.ids(), [`repo:${repo}`]);
  assert.equal(s.compared(current), null);
  // A run with no branch is not taken for one on an unknown default branch.
  assert.equal(Timeline.baselineFor(current, [done(4, 'success', {branch: '', created: minutesAgo(60)})], ''), null);
  // The branch request fails: still nothing to compare with, and no column for it.
  s.answer(null);
  assert.equal(s.compared(current), null);
  const line = Timeline.timeline(current, Model.jobSummary(baselineJobs), s.compared(current), NOW);
  assert.equal(line.rows[0].compare, null);
  // Expanding again asks again.
  s.expand(current);
  assert.deepEqual(s.ids(), [`repo:${repo}`]);
});

test('once the default branch arrives, the run on that branch is fetched and compared', () => {
  const s = session([current, onMain, onTrunk]);
  s.expand(current);
  s.answer({default_branch: 'trunk'});
  s.expand(current);
  assert.deepEqual(s.ids(), [`baseline:${repo}#6@1`]);
  s.answer(baselineJobs);
  assert.deepEqual(plain(s.compared(current).jobs.map(job => job.name)), ['test']);
  // Held: expanding it again asks for nothing.
  s.expand(current);
  assert.deepEqual(s.ids(), []);
});

test('expanding a run again while its baseline is on its way asks only once', () => {
  const s = session([current, onMain]);
  s.branches[repo] = 'main';
  s.expand(current);
  s.expand(current);
  assert.deepEqual(s.ids(), [`baseline:${repo}#5@1`]);
  s.current = s.queue.shift();
  s.expand(current);
  assert.deepEqual(s.ids(), []);
});

test('a baseline that is re-run is fetched again once the new attempt finishes', () => {
  const s = session([current, onMain]);
  s.branches[repo] = 'main';
  s.expand(current);
  s.answer(baselineJobs);
  assert.ok(s.compared(current));
  // Re-running: the run is going again, so there is nothing finished to compare with.
  s.pages[repo] = [current, run(5, {branch: 'main', created: minutesAgo(50), attempt: 2})];
  assert.equal(s.compared(current), null);
  s.pages[repo] = [current, done(5, 'failure', {branch: 'main', created: minutesAgo(50), attempt: 2})];
  assert.equal(s.compared(current), null);
  s.expand(current);
  assert.deepEqual(s.ids(), [`baseline:${repo}#5@2`]);
});

test('comparisons are kept for the session up to a bound, and older ones are fetched again', () => {
  const s = session([current, onMain]);
  s.branches[repo] = 'main';
  s.expand(current);
  s.answer(baselineJobs);
  for (let id = 100; id < 100 + Model.MAX_BASELINES; id++)
    s.baselines = Model.remember(s.baselines, `acme/other#${id}@1`, {jobs: []}, Model.MAX_BASELINES);
  assert.equal(Model.MAX_BASELINES, 50);
  assert.equal(s.compared(current), null);
  s.expand(current);
  assert.deepEqual(s.ids(), [`baseline:${repo}#5@1`]);
});

test('removing a repo leaves nothing of its comparisons behind', () => {
  const s = session([current, onMain]);
  s.expand(current);
  s.answer({default_branch: 'main'});
  s.expand(current);
  s.answer(baselineJobs);
  assert.ok(s.compared(current));
  s.removeRepo(repo);
  assert.equal(s.compared(current), null);
  assert.deepEqual(plain(s.baselines), {});
  // Added again, it starts over with the branch.
  s.pages[repo] = [current, onMain];
  s.expand(current);
  assert.deepEqual(s.ids(), [`repo:${repo}`]);
});
