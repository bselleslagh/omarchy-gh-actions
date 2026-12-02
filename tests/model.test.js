const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {load, root} = require('./load.js');

const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const Model = load('Model.js');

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
const ctx = (extra = {}) => ({now: NOW, me: 'ben', autoWatchMine: true, ...extra});

function subscribed(rule = 'watched') {
  let state = Model.addRepo(Model.emptyState(), repo);
  if (rule !== 'watched') state.repos = [{name: repo, rule}];
  // The first fetch only sets the baseline.
  return Model.reconcile(state, repo, [], ctx()).state;
}

const kinds = result => plain(result.events.map(event => event.kind));

test('gh --include output is split into status, headers and body', () => {
  const parsed = Model.parseResponse('HTTP/2.0 200 OK\nEtag: W/"abc"\nX-Ratelimit-Remaining: 12\nX-Ratelimit-Reset: 99\n\n{"runs":[]}\n');
  assert.equal(parsed.code, 200);
  assert.equal(parsed.etag, 'W/"abc"');
  assert.equal(parsed.remaining, 12);
  assert.equal(parsed.reset, 99);
  assert.equal(parsed.body.trim(), '{"runs":[]}');
});

test('a 304 is success even though gh exits 1', () => {
  const parsed = Model.parseResponse('HTTP/2.0 304 Not Modified\nEtag: W/"abc"\n\n');
  assert.equal(parsed.code, 304);
  assert.equal(Model.classify(parsed, 1, ''), '');
});

test('failures are told apart', () => {
  assert.equal(Model.classify(Model.parseResponse(''), 127, ''), 'missing');
  assert.equal(Model.classify(Model.parseResponse('HTTP/2.0 401 Unauthorized\n\n'), 1, ''), 'auth');
  assert.equal(Model.classify(Model.parseResponse(''), 4, ''), 'auth');
  assert.equal(Model.classify(Model.parseResponse(''), 1, 'please run: gh auth login'), 'auth');
  assert.equal(Model.classify(Model.parseResponse('HTTP/2.0 404 Not Found\n\n'), 1, ''), 'notfound');
  assert.equal(Model.classify(Model.parseResponse('HTTP/2.0 403 Forbidden\nX-Ratelimit-Remaining: 0\n\n'), 1, ''), 'rate');
  assert.equal(Model.classify(Model.parseResponse('HTTP/2.0 403 Forbidden\nX-Ratelimit-Remaining: 50\n\n'), 1, ''), 'notfound');
  assert.equal(Model.classify(Model.parseResponse('HTTP/2.0 502 Bad Gateway\n\n'), 1, ''), 'network');
  assert.equal(Model.classify(Model.parseResponse(''), 1, 'dial tcp: timeout'), 'network');
});

test('rate-limit pauses are bounded', () => {
  const reset = Math.floor((NOW + 600000) / 1000);
  assert.equal(Model.pauseUntil({retryAfter: 0, remaining: 0, reset}, NOW), reset * 1000);
  assert.equal(Model.pauseUntil({retryAfter: 0, remaining: 5, reset: 0}, NOW), NOW + 60000);
  assert.equal(Model.pauseUntil({retryAfter: 999999, remaining: 0, reset: 0}, NOW), NOW + 3600000);
});

test('the etag header is only sent when there is one', () => {
  const request = Model.listRequest(repo);
  assert.equal(Model.ghArgv(request, '').includes('--header'), false);
  assert.deepEqual(plain(Model.ghArgv(request, 'W/"x"').slice(-2)), ['--header', 'If-None-Match: W/"x"']);
  assert.equal(request.path, 'repos/acme/app/actions/runs?per_page=30');
});

test('a private repo name never goes on gh\'s command line', () => {
  // Command lines are readable by every local account; the environment is not.
  const secret = 'acme-corp/secret-project';
  const requests = [Model.listRequest(secret), Model.runRequest(secret, 7), Model.jobsRequest(secret, 7),
    Model.baselineRequest(Model.normalizeRun({id: 7}, secret)), Model.repoRequest(secret)];
  for (const request of requests) {
    const argv = plain(Model.ghArgv(request, 'W/"etag"'));
    assert.equal(argv.join('\n').includes('secret'), false, argv.join(' '));
    assert.equal(argv.join('\n').includes('acme-corp'), false, argv.join(' '));
    assert.match(argv[6], /^repos\/\{owner\}\/\{repo\}(\/actions\/runs|$)/);
    assert.equal(Model.ghEnvironment(request).GH_REPO, secret);
    // The etag stays keyed by the real resource, so repos never share one.
    assert.equal(request.path === `repos/${secret}` || request.path.startsWith(`repos/${secret}/`), true);
  }
  assert.notEqual(Model.listRequest('a/one').path, Model.listRequest('a/two').path);
  // Requests that name no repo unset an inherited GH_REPO.
  assert.equal(Model.ghEnvironment(Model.meRequest()).GH_REPO, null);
  assert.equal(Model.ghEnvironment(Model.choicesRequest()).GH_REPO, null);
});

test('a cached etag is only sent while its data is still held', () => {
  const list = Model.listRequest(repo);
  const jobs = Model.jobsRequest(repo, 1);
  const baseline = Model.baselineRequest(run(1));
  const branch = Model.repoRequest(repo);
  const etags = {[list.path]: 'L', [jobs.path]: 'J', [branch.path]: 'R'};
  const held = (extra = {}) => ({jobs: {}, baselines: {}, listed: {}, branches: {}, ...extra});
  assert.equal(Model.etagFor(list, etags, held()), '');
  assert.equal(Model.etagFor(list, etags, held({listed: {[repo]: {}}})), 'L');
  assert.equal(Model.etagFor(jobs, etags, held()), '');
  assert.equal(Model.etagFor(jobs, etags, held({jobs: {[`${repo}#1`]: {}}})), 'J');
  assert.equal(Model.etagFor({...jobs, then: {}}, etags, held({jobs: {[`${repo}#1`]: {}}})), '');
  // A baseline shares its run's jobs resource, but only its own copy counts.
  assert.equal(baseline.path, jobs.path);
  assert.equal(Model.etagFor(baseline, etags, held({jobs: {[`${repo}#1`]: {}}})), '');
  assert.equal(Model.etagFor(baseline, etags, held({baselines: {[`${repo}#1@1`]: {}}})), 'J');
  // A re-run of it is another baseline.
  assert.equal(Model.etagFor(Model.baselineRequest(run(1, {attempt: 2})), etags, held({baselines: {[`${repo}#1@1`]: {}}})), '');
  assert.equal(Model.etagFor(branch, etags, held()), '');
  assert.equal(Model.etagFor(branch, etags, held({branches: {[repo]: 'main'}})), 'R');
});

test('the default branch comes from the repo and is bounded', () => {
  const request = Model.repoRequest(repo);
  assert.equal(request.path, `repos/${repo}`);
  assert.equal(request.endpoint, 'repos/{owner}/{repo}');
  assert.equal(request.jq, '{default_branch}');
  assert.equal(Model.defaultBranch({default_branch: 'trunk'}), 'trunk');
  assert.equal(Model.defaultBranch({default_branch: 'a\nb'}), 'a b');
  assert.equal(Model.defaultBranch({default_branch: 'x'.repeat(400)}).length, 255);
  for (const bad of [null, {}, {default_branch: 7}, 'main']) assert.equal(Model.defaultBranch(bad), '');
});

test('a baseline asks for its jobs without their steps', () => {
  const baseline = Model.baselineRequest(run(9));
  assert.equal(baseline.kind, 'baseline');
  assert.notEqual(baseline.id, Model.jobsRequest(repo, 9).id);
  assert.doesNotMatch(baseline.jq, /steps:/);
});

// gh runs the filter with its built-in gojq; jq reads the same language.
const jq = require('node:child_process').spawnSync('sh', ['-c', 'command -v jq'], {encoding: 'utf8'}).stdout.trim();

test('a big run comes back small, with each failed or running step kept', {skip: !jq && 'no jq'}, () => {
  const name = 'n'.repeat(100);
  const job = (id, at, conclusion) => ({
    id, name: `job ${id}`, status: conclusion ? 'completed' : 'in_progress', conclusion,
    started_at: iso(NOW - 600000), completed_at: conclusion ? iso(NOW) : null,
    steps: Array.from({length: 200}, (_, i) => ({
      number: i + 1, name: `${name} ${i + 1}`, started_at: iso(NOW - 600000), completed_at: iso(NOW),
      status: i === at && !conclusion ? 'in_progress' : 'completed',
      conclusion: i === at ? conclusion : 'success',
    })),
  });
  const jobs = Array.from({length: 100}, (_, i) => job(i + 1, 150, i % 2 ? 'failure' : null));
  const out = require('node:child_process').spawnSync(jq, ['-c', Model.jobsRequest(repo, 9).jq],
    {input: JSON.stringify({total_count: 100, jobs}), encoding: 'utf8', maxBuffer: 64 << 20});
  assert.equal(out.status, 0, out.stderr);
  assert.ok(out.stdout.length < Model.MAX_RESPONSE_CHARS, `${out.stdout.length} chars`);
  const summary = Model.jobSummary(JSON.parse(out.stdout));
  assert.equal(summary.jobs.length, 100);
  for (const kept of summary.jobs) {
    assert.equal(kept.stepTotal, 200);
    assert.equal(kept.steps.length, 60);
    assert.ok(kept.steps.some(step => step.number === 151 && (step.state === 'failed' || step.state === 'active')));
  }
  // Short jobs come over whole.
  const small = JSON.parse(require('node:child_process').spawnSync(jq, ['-c', Model.jobsRequest(repo, 9).jq],
    {input: JSON.stringify({total_count: 1, jobs: [{...job(1, 3, 'failure'), steps: job(1, 3, 'failure').steps.slice(0, 5)}]}), encoding: 'utf8'}).stdout);
  assert.equal(small.jobs[0].stepTotal, 5);
  assert.equal(small.jobs[0].steps.length, 5);
});

test('kept baselines are bounded and leave with their repo', () => {
  let map = {};
  for (let id = 1; id <= 25; id++) map = Model.remember(map, `${repo}#${id}`, {id}, 20);
  assert.equal(Object.keys(map).length, 20);
  assert.equal(map[`${repo}#5`], undefined);
  assert.ok(map[`${repo}#25`]);
  map = Model.remember(map, 'acme/other#1', {id: 1}, 20);
  assert.deepEqual(Object.keys(Model.withoutRepoRuns(map, repo)), ['acme/other#1']);
  // `acme/app` must not take `acme/app2` with it.
  assert.deepEqual(Object.keys(Model.withoutRepoRuns({'acme/app2#1': 1}, repo)), ['acme/app2#1']);
});

test('repo names cannot escape the API path', () => {
  for (const good of ['acme/app', 'a.b/c_d-e', 'Some-Org/Repo42']) assert.equal(Model.validRepo(good), true, good);
  for (const bad of ['', 'acme', 'a/b/c', '../x', 'x/..', './x', 'a b/c', 'a/b?x=1', 'a/b#c', 42, null])
    assert.equal(Model.validRepo(bad), false, String(bad));
});

test('only plain github.com links survive', () => {
  assert.equal(Model.safeUrl('https://github.com/a/b/actions/runs/1'), 'https://github.com/a/b/actions/runs/1');
  for (const bad of ['http://github.com/a', 'https://github.com.evil.test/a', 'https://evil.test/https://github.com/',
    'javascript:alert(1)', 'https://github.com/a b', 'https://github.com/a\nb', 42, null])
    assert.equal(Model.safeUrl(bad), '', String(bad));
});

test('run data is bounded and invalid runs are dropped', () => {
  const long = 'x'.repeat(1000);
  assert.equal(run(1, {name: long}).name.length, 200);
  assert.equal(run(1, {name: 'a\n\tb'}).name, 'a b');
  assert.equal(run(1, {name: null, title: 'Fallback'}).name, 'Fallback');
  assert.equal(run(1, {url: 'https://evil.test/'}).url, '');
  assert.equal(Model.normalizeRun({id: 'nope'}, repo), null);
  assert.equal(Model.normalizeRun({id: -1}, repo), null);
  assert.equal(Model.normalizeRuns({runs: [{id: 1}, {id: 'x'}, null]}, repo).length, 1);
  assert.equal(Model.normalizeRuns('nonsense', repo).length, 0);
});

test('only a full lowercase commit is kept from GitHub', () => {
  const sha = 'c0ffee'.repeat(6) + 'abcd';
  assert.equal(Model.normalizeRun({id: 1, sha}, repo).sha, sha);
  for (const bad of [sha.toUpperCase(), sha.slice(1), 'x'.repeat(40), 7, null])
    assert.equal(Model.normalizeRun({id: 1, sha: bad}, repo).sha, '', String(bad));
  assert.equal(Model.parseState(JSON.stringify({recent: [{repo, id: 1, sha: 'nope'}]})).recent[0].sha, '');
});

test('phases follow GitHub status and conclusion', () => {
  const cases = [
    ['queued', null, 'queued'], ['requested', null, 'queued'], ['pending', null, 'queued'],
    ['in_progress', null, 'running'], ['waiting', null, 'waiting'],
    ['completed', 'success', 'passed'], ['completed', 'failure', 'failed'], ['completed', 'timed_out', 'failed'],
    ['completed', 'startup_failure', 'failed'], ['completed', 'cancelled', 'cancelled'],
    ['completed', 'action_required', 'waiting'], ['completed', 'skipped', 'other'], ['completed', 'neutral', 'other'],
  ];
  for (const [status, conclusion, want] of cases)
    assert.equal(Model.phase(run(1, {status, conclusion})), want, `${status}/${conclusion}`);
});

test('job summary counts finished, failed and remaining jobs', () => {
  const summary = Model.jobSummary({total: 4, jobs: [
    {name: 'a', status: 'completed', conclusion: 'success'},
    {name: 'b', status: 'completed', conclusion: 'failure', step: 'Push schema'},
    {name: 'c', status: 'in_progress', conclusion: null},
    {name: 'd', status: 'queued', conclusion: null},
  ]});
  assert.deepEqual(plain(summary.segments), ['done', 'failed', 'active', 'idle']);
  assert.equal(summary.finished, 2);
  assert.equal(summary.left, 2);
  assert.deepEqual(plain(summary.failed), ['b']);
  assert.equal(summary.jobs[1].step, 'Push schema');
});

test('jobs keep their id and steps, bounded and validated', () => {
  const steps = Array.from({length: 80}, (_, i) => ({
    number: i + 1, name: `step ${i + 1}`, status: 'completed', conclusion: 'success',
    started: iso(NOW - 60000), completed: iso(NOW - 50000),
  }));
  steps[2] = {...steps[2], conclusion: 'failure'};
  steps[3] = {...steps[3], conclusion: 'skipped'};
  steps[4] = {...steps[4], status: 'in_progress', conclusion: null, completed: null};
  steps[5] = {...steps[5], status: 'queued', conclusion: null, started: null, completed: null};
  steps[6] = {number: 'x', name: '<b>x</b>\n', status: 7};
  const summary = Model.jobSummary({jobs: [
    {id: 143210078176, name: 'test', status: 'in_progress', conclusion: null, step: 'step 3', steps},
    {id: 'nope', name: 'lint', status: 'queued', conclusion: null},
  ]});
  const [job, lint] = summary.jobs;
  assert.equal(job.id, 143210078176);
  assert.equal(lint.id, 0);
  assert.deepEqual(plain(lint.steps), []);
  assert.equal(job.steps.length, 60);
  assert.equal(job.stepTotal, 80);
  assert.deepEqual(plain(job.steps.slice(0, 6).map(step => step.state)), ['done', 'done', 'failed', 'skipped', 'active', 'idle']);
  assert.deepEqual(plain(job.steps[0]), {
    number: 1, name: 'step 1', status: 'completed', conclusion: 'success',
    started: NOW - 60000, completed: NOW - 50000, state: 'done',
  });
  // Bad fields fall back; markup stays text for the view to show as plain text.
  assert.deepEqual(plain(job.steps[6]), {number: 7, name: '<b>x</b>', status: '', conclusion: '', started: 0, completed: 0, state: 'idle'});
  // The first failed step is still what a notification names.
  assert.equal(job.step, 'step 3');
});

test('a job with more than 60 steps keeps the 60 around its failed one', () => {
  const steps = Array.from({length: 61}, (_, i) => ({
    number: i + 1, name: `step ${i + 1}`, status: 'completed', conclusion: i === 60 ? 'failure' : 'success',
  }));
  const [job] = Model.jobSummary({jobs: [{id: 1, name: 'test', status: 'completed', conclusion: 'failure', steps}]}).jobs;
  assert.equal(job.steps.length, 60);
  assert.equal(job.stepTotal, 61);
  assert.equal(job.steps[0].number, 2);
  assert.deepEqual(plain(job.steps[59]), {number: 61, name: 'step 61', status: 'completed', conclusion: 'failure', started: 0, completed: 0, state: 'failed'});
  // Else around the running one, else the first 60.
  steps[60] = {...steps[60], status: 'in_progress', conclusion: null};
  assert.equal(Model.jobSummary({jobs: [{steps}]}).jobs[0].steps.at(-1).state, 'active');
  steps[60] = {...steps[60], status: 'completed', conclusion: 'success'};
  assert.equal(Model.jobSummary({jobs: [{steps}]}).jobs[0].steps[0].number, 1);
});

test('a failure in a huge matrix still shows in the compressed blocks', () => {
  const states = Array(100).fill('done');
  states[57] = 'failed';
  const out = Model.segments(states, 14);
  assert.equal(out.length, 14);
  assert.equal(out.filter(state => state === 'failed').length, 1);
  assert.equal(Model.segments(['done', 'idle'], 14).length, 2);
});

test('clicking watches a run, clicking again stops and stays stopped', () => {
  const mine = run(1, {actor: 'ben'});
  let state = Model.toggleWatch(subscribed(), mine);
  assert.ok(state.watched[mine.key]);
  state = Model.toggleWatch(state, mine);
  assert.equal(state.watched[mine.key], undefined);
  // Auto-watch must not take back a run the user chose to stop watching.
  const result = Model.reconcile(state, repo, [mine], ctx());
  assert.equal(result.state.watched[mine.key], undefined);
  const finished = Model.reconcile(result.state, repo, [done(1, 'success', {actor: 'ben'})], ctx());
  assert.deepEqual(kinds(finished), []);
});

test('runs you start are watched automatically, unless turned off', () => {
  const mine = run(1, {actor: 'ben'});
  assert.ok(Model.reconcile(subscribed(), repo, [mine], ctx()).state.watched[mine.key]);
  assert.equal(Model.reconcile(subscribed(), repo, [mine], ctx({autoWatchMine: false})).state.watched[mine.key], undefined);
  assert.equal(Model.reconcile(subscribed(), repo, [run(2)], ctx()).state.watched[`${repo}#2`], undefined);
  // A re-run you trigger on someone else's run counts as yours.
  const rerun = run(3, {trigger: 'ben'});
  assert.ok(Model.reconcile(subscribed(), repo, [rerun], ctx()).state.watched[rerun.key]);
});

test('a watched run notifies once when it finishes and is then dropped', () => {
  let state = Model.toggleWatch(subscribed(), run(1));
  let result = Model.reconcile(state, repo, [done(1, 'success')], ctx());
  assert.deepEqual(kinds(result), ['passed']);
  assert.equal(result.events[0].final, true);
  assert.equal(result.state.watched[`${repo}#1`], undefined);
  result = Model.reconcile(result.state, repo, [done(1, 'success')], ctx());
  assert.deepEqual(kinds(result), []);
});

test('a failed watched run counts as unseen until acknowledged', () => {
  const state = Model.toggleWatch(subscribed(), run(1));
  const result = Model.reconcile(state, repo, [done(1, 'failure')], ctx());
  assert.deepEqual(kinds(result), ['failed']);
  assert.ok(result.state.unseen[`${repo}#1`]);
  assert.equal(Object.keys(Model.acknowledge(result.state).unseen).length, 0);
});

test('repo rules decide about runs you did not click', () => {
  const finished = [done(1, 'failure')];
  const passed = [done(2, 'success')];
  assert.deepEqual(kinds(Model.reconcile(subscribed('watched'), repo, finished, ctx())), []);
  assert.deepEqual(kinds(Model.reconcile(subscribed('failures'), repo, finished, ctx())), ['failed']);
  assert.deepEqual(kinds(Model.reconcile(subscribed('failures'), repo, passed, ctx())), []);
  assert.deepEqual(kinds(Model.reconcile(subscribed('all'), repo, passed, ctx())), ['passed']);
});

test('subscribing does not replay history', () => {
  const state = Model.addRepo(Model.emptyState(), repo);
  state.repos = [{name: repo, rule: 'all'}];
  const result = Model.reconcile(state, repo, [done(1, 'failure'), done(2, 'success')], ctx());
  assert.deepEqual(kinds(result), []);
  assert.equal(result.state.recent.length, 2);
  // Those two are handled, so the next fetch stays quiet too.
  assert.deepEqual(kinds(Model.reconcile(result.state, repo, [done(1, 'failure')], ctx())), []);
});

test('a run you started that finished between two fetches still notifies', () => {
  const result = Model.reconcile(subscribed(), repo, [done(1, 'failure', {actor: 'ben'})], ctx());
  assert.deepEqual(kinds(result), ['failed']);
});

test('what finished during a restart or sleep is reported on return', () => {
  const state = Model.toggleWatch(subscribed(), run(1));
  const back = Model.parseState(JSON.stringify(state));
  const later = NOW + 3 * 24 * 3600 * 1000;
  const result = Model.reconcile(back, repo, [done(1, 'success')], {now: later, me: 'ben', autoWatchMine: true});
  // A watched run is always reported, however long ago it finished.
  assert.deepEqual(kinds(result), ['passed']);
});

test('old runs nobody watched never notify, even under the all-runs rule', () => {
  const old = done(1, 'failure', {updated: iso(NOW - 3 * 24 * 3600 * 1000)});
  const result = Model.reconcile(subscribed('all'), repo, [old], ctx());
  assert.deepEqual(kinds(result), []);
  assert.equal(result.state.recent.length, 0);
});

test('a run that is re-run is a new attempt and can notify again', () => {
  let state = Model.toggleWatch(subscribed(), run(1));
  state = Model.reconcile(state, repo, [done(1, 'failure')], ctx()).state;
  state = Model.toggleWatch(state, run(1, {attempt: 2}));
  const result = Model.reconcile(state, repo, [done(1, 'success', {attempt: 2})], ctx());
  assert.deepEqual(kinds(result), ['passed']);
});

test('a failing job warns once, while the run is still going', () => {
  const key = `${repo}#1`;
  const summary = Model.jobSummary({jobs: [
    {name: 'build', status: 'completed', conclusion: 'failure'},
    {name: 'test', status: 'in_progress', conclusion: null},
  ]});
  let result = Model.applyJobs(Model.toggleWatch(subscribed(), run(1)), key, summary);
  assert.deepEqual(kinds(result), ['failing']);
  assert.ok(result.state.unseen[key]);
  result = Model.applyJobs(result.state, key, summary);
  assert.deepEqual(kinds(result), []);
  // Nobody asked about this run, so it stays quiet.
  assert.deepEqual(kinds(Model.applyJobs(subscribed(), key, summary)), []);
});

test('the final result replaces the early warning', () => {
  const key = `${repo}#1`;
  let state = Model.toggleWatch(subscribed(), run(1));
  state = Model.setNotifId(state, key, 77);
  const result = Model.reconcile(state, repo, [done(1, 'failure')], ctx());
  assert.equal(result.events[0].replaceId, 77);
});

test('a re-run resets the warnings', () => {
  const key = `${repo}#1`;
  const summary = Model.jobSummary({jobs: [{name: 'x', status: 'completed', conclusion: 'failure'}]});
  let state = Model.applyJobs(Model.toggleWatch(subscribed(), run(1)), key, summary).state;
  state = Model.reconcile(state, repo, [run(1, {attempt: 2})], ctx()).state;
  assert.equal(state.watched[key].failingSent, false);
  assert.deepEqual(kinds(Model.applyJobs(state, key, summary)), ['failing']);
});

test('a run waiting for approval notifies once per wait', () => {
  let state = Model.toggleWatch(subscribed(), run(1));
  let result = Model.reconcile(state, repo, [run(1, {status: 'waiting'})], ctx());
  assert.deepEqual(kinds(result), ['waiting']);
  result = Model.reconcile(result.state, repo, [run(1, {status: 'waiting'})], ctx());
  assert.deepEqual(kinds(result), []);
  state = Model.reconcile(result.state, repo, [run(1)], ctx()).state;
  assert.deepEqual(kinds(Model.reconcile(state, repo, [run(1, {status: 'waiting'})], ctx())), ['waiting']);
});

test('removing a repo removes everything about it', () => {
  let state = Model.toggleWatch(subscribed(), run(1));
  state = Model.reconcile(state, repo, [done(2, 'failure')], ctx({autoWatchMine: false})).state;
  state = Model.removeRepo(state, repo);
  assert.equal(state.repos.length, 0);
  assert.equal(Object.keys(state.watched).length, 0);
  assert.equal(Object.keys(state.seen).length, 0);
  assert.equal(state.recent.length, 0);
  assert.equal(state.baselined[repo], undefined);
});

test('repos are not added twice, and rules cycle', () => {
  let state = Model.addRepo(Model.emptyState(), repo);
  assert.equal(Model.addRepo(state, 'ACME/App').repos.length, 1);
  assert.equal(Model.addRepo(state, '../bad').repos.length, 1);
  assert.equal(state.repos[0].rule, 'watched');
  state = Model.cycleRule(state, repo);
  assert.equal(state.repos[0].rule, 'failures');
  state = Model.cycleRule(state, repo);
  assert.equal(state.repos[0].rule, 'all');
  state = Model.cycleRule(state, repo);
  assert.equal(state.repos[0].rule, 'watched');
});

test('state on disk is validated and bad content falls back to empty', () => {
  assert.deepEqual(plain(Model.parseState('not json')), plain(Model.emptyState()));
  assert.deepEqual(plain(Model.parseState('null')), plain(Model.emptyState()));
  const parsed = Model.parseState(JSON.stringify({
    repos: [{name: '../evil', rule: 'watched'}, {name: 'a/b', rule: 'bogus'}],
    watched: {
      'a/b#1': {repo: 'a/b', id: 1, name: 'ok', url: 'https://evil.test/'},
      'mismatch': {repo: 'a/b', id: 2},
    },
  }));
  assert.deepEqual(plain(parsed.repos), [{name: 'a/b', rule: 'watched'}]);
  assert.deepEqual(Object.keys(parsed.watched), ['a/b#1']);
  assert.equal(parsed.watched['a/b#1'].url, '');
});

test('state survives a save and load', () => {
  let state = Model.toggleWatch(subscribed(), run(1));
  state = Model.reconcile(state, repo, [done(2, 'success')], ctx()).state;
  assert.deepEqual(plain(Model.parseState(JSON.stringify(state))), plain(state));
});

test('watched runs that aged out of the fetched page stay listed', () => {
  const previous = [run(1), run(2)];
  const watched = {[`${repo}#1`]: {}};
  const merged = Model.mergeActive(previous, [run(3), done(4, 'success')], watched);
  assert.deepEqual(plain(merged.map(item => item.id)), [3, 1]);
});

test('rows are grouped by repo and Mine narrows them', () => {
  let state = Model.addRepo(Model.addRepo(Model.emptyState(), repo), 'acme/other');
  state.me = 'ben';
  const live = {[repo]: [run(1, {actor: 'ben'}), run(2)], 'acme/other': [Model.normalizeRun({id: 3, status: 'queued'}, 'acme/other')]};
  assert.deepEqual(plain(Model.runRows(state, live, {}, '').map(row => row.type)), ['header', 'run', 'run', 'header', 'run']);
  state = {...state, mineOnly: true};
  assert.deepEqual(plain(Model.runRows(state, live, {}, '').map(row => row.key)), [`header:${repo}`, `${repo}#1`]);
  // A run you clicked is yours to see, whoever started it.
  state = Model.toggleWatch(state, run(2));
  assert.equal(Model.runRows(state, live, {}, '').length, 3);
});

test('runs of one commit sit together under a row naming it', () => {
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  let state = Model.addRepo(Model.emptyState(), repo);
  const runs = [
    run(1, {sha: a, title: 'Fix the login', name: 'CI'}), run(2, {sha: b}), run(3, {sha: a, name: 'Deploy'}),
    run(4), run(5), run(6, {sha: a, name: 'Lint'}),
  ];
  const rows = Model.runRows(state, {[repo]: runs}, {}, `${repo}#3`);
  assert.deepEqual(plain(rows.map(row => row.key)), [
    `header:${repo}`, `commit:${repo}@${a}`, `${repo}#1`, `${repo}#3`, `${repo}#3:detail`, `${repo}#3:actions`, `${repo}#6`,
    `${repo}#2`, `${repo}#4`, `${repo}#5`,
  ]);
  assert.deepEqual(plain({...rows[1], key: undefined}), {type: 'commit', sha: 'aaaaaaa', title: 'Fix the login', count: 3});
  assert.equal(rows[0].count, '6');
  // A commit with one run, or runs with no commit, look as they always did.
  const plainRows = Model.runRows(state, {[repo]: [run(2, {sha: b}), run(4), run(5)]}, {}, '');
  assert.deepEqual(plain(plainRows.map(row => row.type)), ['header', 'run', 'run', 'run']);
  // Watching stays per run.
  state = Model.toggleWatch(state, runs[0]);
  assert.deepEqual(plain(Model.runRows(state, {[repo]: runs}, {}, '').filter(row => row.watched).map(row => row.key)), [`${repo}#1`]);
});

test('a failing job marks the run row and opening a run adds its details', () => {
  const state = Model.addRepo(Model.emptyState(), repo);
  const key = `${repo}#1`;
  const summary = Model.jobSummary({jobs: [{name: 'x', status: 'completed', conclusion: 'failure'}]});
  const rows = Model.runRows(state, {[repo]: [run(1)]}, {[key]: summary}, key);
  assert.deepEqual(plain(rows.map(row => row.type)), ['header', 'run', 'detail', 'actions']);
  assert.equal(rows[1].display, 'failed');
  assert.equal(rows[2].summary, summary);
});

test('repo search finds your repos, hides subscribed ones and accepts a full name', () => {
  const state = Model.addRepo(Model.emptyState(), 'acme/app');
  const choices = ['acme/app', 'acme/api', 'other/thing'];
  assert.deepEqual(plain(Model.repoRows(state, choices, 'acme', {}).map(row => row.repo)), ['acme/api']);
  assert.deepEqual(plain(Model.repoRows(state, choices, 'x/y', {}).map(row => row.repo)), ['x/y']);
  assert.deepEqual(plain(Model.repoRows(state, choices, 'acme/app', {})), []);
  assert.deepEqual(plain(Model.repoRows(state, [], '', {'acme/app': 'notfound'})[0].error), 'notfound');
});

test('bar state picks the most urgent thing', () => {
  const base = {unseen: 0, waiting: 0, problem: '', active: 0, watchedActive: 0};
  const state = input => Model.barState({...base, ...input}).state;
  assert.equal(state({}), 'quiet');
  assert.equal(state({active: 5}), 'running');
  assert.equal(state({active: 5, watchedActive: 1}), 'watching');
  assert.equal(state({active: 5, problem: 'network'}), 'problem');
  assert.equal(state({active: 5, waiting: 1, problem: 'network'}), 'waiting');
  assert.equal(state({active: 5, waiting: 1, unseen: 2}), 'failed');
  assert.equal(Model.barState({...base, unseen: 2}).count, 2);
});

test('the bar label stays a single glyph when vertical or empty', () => {
  const running = {state: 'running', count: 5};
  assert.equal(Model.barLabel(running, true), Model.GLYPHS.idle);
  assert.equal(Model.barLabel({state: 'quiet', count: 0}, false), Model.GLYPHS.idle);
  assert.equal(Model.barLabel(running, false), `${Model.GLYPHS.idle} 5`);
  assert.equal(Model.barLabel({state: 'watching', count: 5}, false), `${Model.GLYPHS.idle} 5 ${Model.GLYPHS.bell}`);
});

test('times read as you would expect', () => {
  assert.equal(Model.clock(167000), '02:47');
  assert.equal(Model.clock(3723000), '1:02:03');
  assert.equal(Model.span(401000), '6m 41s');
  assert.equal(Model.span(180000), '3m');
  assert.equal(Model.span(3723000), '1h 2m');
  assert.equal(Model.ago(720000), '12m');
});

test('only first attempts that passed count towards how long a run takes', () => {
  const took = (id, minutes, fields = {}) => done(id, 'success', {
    started: iso(NOW - 3600000), updated: iso(NOW - 3600000 + minutes * 60000), ...fields});
  const samples = Model.durations([
    took(1, 4), took(2, 5, {branch: 'dev', name: 'Lint'}), done(3, 'failure'), took(4, 9, {attempt: 2}),
    took(5, 0), run(6), took(7, 6, {updated: 'never'}), took(8, 6, {started: 'never', created: 'never'}),
  ]);
  assert.deepEqual(plain(samples), [{name: 'CI', branch: 'main', ms: 240000}, {name: 'Lint', branch: 'dev', ms: 300000}]);
});

test('time left is the median of recent passes of the same workflow', () => {
  const sample = (minutes, fields = {}) => ({name: 'CI', branch: 'main', ms: minutes * 60000, ...fields});
  const going = run(1, {started: iso(NOW - 120000)});
  assert.equal(Model.estimate(going, [sample(5), sample(6)], NOW), null);
  assert.equal(Model.estimate(going, [sample(5), sample(6), sample(7, {name: 'Lint'})], NOW), null);
  assert.deepEqual(plain(Model.estimate(going, [sample(5), sample(9), sample(6)], NOW)),
    {remainingMs: 240000, typicalMs: 360000, over: false});
  // Only the latest six count, and an even count takes the middle two.
  const many = [4, 4, 6, 8, 10, 10, 60, 60].map(minutes => sample(minutes));
  assert.equal(Model.estimate(going, many, NOW).typicalMs, 420000);
  // The same branch wins once it has three; until then, any branch.
  const mixed = [sample(20, {branch: 'dev'}), sample(3), sample(3), sample(20, {branch: 'dev'}), sample(20, {branch: 'dev'})];
  assert.equal(Model.estimate(run(1, {branch: 'dev'}), mixed, NOW).typicalMs, 1200000);
  assert.equal(Model.estimate(run(1, {branch: 'feature'}), mixed, NOW).typicalMs, 1200000);
  assert.equal(Model.estimate(going, mixed, NOW).typicalMs, 1200000);
  // Past the usual time it says how far past.
  const late = Model.estimate(run(1, {started: iso(NOW - 480000)}), [sample(5), sample(5), sample(5)], NOW);
  assert.deepEqual(plain(late), {remainingMs: 180000, typicalMs: 300000, over: true});
  assert.equal(Model.estimate(going, undefined, NOW), null);
  // A re-run may run only the jobs that failed, so full runs say nothing about it.
  assert.equal(Model.estimate(run(1, {started: iso(NOW - 60000), attempt: 2}), [sample(10), sample(10), sample(10)], NOW), null);
});

test('estimates are rounded to what they are worth', () => {
  assert.equal(Model.roughly(0), '10s');
  assert.equal(Model.roughly(44000), '40s');
  assert.equal(Model.roughly(95000), '1m 40s');
  assert.equal(Model.roughly(116000), '2m');
  assert.equal(Model.roughly(194000), '3m');
  assert.equal(Model.roughly(3725000), '1h 2m');
});

const strings = JSON.parse(read('i18n/en.json'));
// As the service passes it: a plural entry needs a count, English needs one and other.
const t = (key, count) => {
  const value = strings[key];
  if (count === undefined) {
    assert.equal(typeof value, 'string', key);
    return value;
  }
  assert.equal(typeof value, 'object', key);
  return count === 1 ? value.one : value.other;
};

test('notifications say what happened and link to the run', () => {
  const summary = Model.jobSummary({total: 8, jobs: [
    {name: 'deploy_convex', status: 'completed', conclusion: 'failure'},
    {name: 'deploy_web', status: 'completed', conclusion: 'failure'},
  ]});
  const failed = Model.notificationFor({kind: 'failed', run: done(1, 'failure')}, summary, t);
  assert.equal(failed.title, 'CI failed');
  assert.equal(failed.urgency, 'critical');
  assert.equal(failed.body, `2 of 8 failed: deploy_convex, deploy_web\n${repo} · main`);
  const passed = Model.notificationFor({kind: 'passed', run: done(1, 'success')}, Model.jobSummary({total: 3, jobs: []}), t);
  assert.equal(passed.urgency, 'normal');
  assert.equal(passed.detail, 'All 3 jobs passed');
  for (const kind of ['failing', 'waiting', 'cancelled', 'other'])
    assert.ok(Model.notificationFor({kind, run: run(1)}, null, t).title, kind);
});

test('the early warning names the step a job failed at and how many jobs are left', () => {
  const summary = Model.jobSummary({total: 5, jobs: [
    {name: 'lint', status: 'completed', conclusion: 'success'},
    {name: 'typecheck', status: 'completed', conclusion: 'failure', step: 'Run tests'},
    {name: 'e2e', status: 'in_progress', conclusion: null},
  ]});
  const failing = Model.notificationFor({kind: 'failing', run: run(1)}, summary, t);
  assert.equal(failing.title, 'CI is failing');
  assert.equal(failing.detail, 'typecheck failed at Run tests · 3 jobs left');
  assert.equal(failing.body, `typecheck failed at Run tests · 3 jobs left\n${repo} · main`);
  // The step is the failed job's own, even when an earlier failed job has none.
  const second = Model.jobSummary({total: 3, jobs: [
    {name: 'a', status: 'completed', conclusion: 'failure'},
    {name: 'b', status: 'completed', conclusion: 'failure', step: 'Deploy'},
    {name: 'c', status: 'in_progress', conclusion: null},
  ]});
  assert.equal(Model.notificationFor({kind: 'failing', run: run(1)}, second, t).detail, 'b failed at Deploy · 1 job left');
  // Without a known step it lists the failed jobs.
  const unnamed = Model.jobSummary({total: 3, jobs: [
    {name: 'a', status: 'completed', conclusion: 'failure'},
    {name: 'b', status: 'completed', conclusion: 'timed_out'},
  ]});
  assert.equal(Model.notificationFor({kind: 'failing', run: run(1)}, unnamed, t).detail, 'a, b failed · 1 job left');
  // A step named like markup reaches the card without it.
  const hostile = Model.jobSummary({total: 1, jobs: [{name: 'x', status: 'completed', conclusion: 'failure', step: '<img src=x>'}]});
  assert.doesNotMatch(Model.notificationFor({kind: 'failing', run: run(1)}, hostile, t).body, /[<>]/);
});

test('notification text cannot carry markup or pose as an option', () => {
  const hostile = run(1, {name: '--exec=rm <img src="https://evil.test/x">', branch: '<b>x</b>'});
  const note = Model.notificationFor({kind: 'failed', run: hostile}, null, t);
  assert.doesNotMatch(note.title, /[<>]/);
  assert.doesNotMatch(note.body, /[<>]/);
  assert.match(note.title, /^[^-]/);
  assert.equal(JSON.parse(Model.notifyPayload(note, 0)).summary, note.title);
});

test('the notification only opens a validated link', () => {
  const note = Model.notificationFor({kind: 'passed', run: run(1)}, null, t);
  const payload = JSON.parse(Model.notifyPayload(note, 9));
  assert.equal(payload.replaceId, 9);
  assert.deepEqual(JSON.parse(payload.hints['omarchy-actions']), [{label: 'Open run', argv: ['xdg-open', note.url]}]);
  assert.deepEqual(JSON.parse(payload.hints['omarchy-exec-argv']), ['xdg-open', note.url]);
  const unsafe = Model.notificationFor({kind: 'passed', run: run(1, {url: 'https://evil.test/'})}, null, t);
  const hints = JSON.parse(Model.notifyPayload(unsafe, 0)).hints;
  assert.equal('omarchy-actions' in hints || 'omarchy-exec-argv' in hints, false);
});

// The marketplace review of 3bd7562: workflow, branch and job names from a
// private repo went on omarchy-notification-send's command line, which any
// local account can read.
test('nothing a notification says goes on a command line', () => {
  const secrets = ['SecretWorkflow', 'secret-branch', 'secret-org', 'secret-repo', 'secret_job_a', 'secret_job_b'];
  const privateRun = run(5, {
    name: 'SecretWorkflow', branch: 'secret-branch', status: 'completed', conclusion: 'failure',
    url: 'https://github.com/secret-org/secret-repo/actions/runs/5',
  });
  privateRun.repo = 'secret-org/secret-repo';
  const summary = Model.jobSummary({total: 3, jobs: [
    {name: 'secret_job_a', status: 'completed', conclusion: 'failure'},
    {name: 'secret_job_b', status: 'in_progress', conclusion: null},
  ]});
  const helperArgv = plain(Model.notifyHelperArgv('/home/u/.config/omarchy/plugins/x/notify.pl'));
  const fallbackArgv = plain(Model.notifyFallbackArgv(t('notify.fallback'), t('notify.fallbackBody')));
  assert.deepEqual(helperArgv, ['env', 'perl', '--', '/home/u/.config/omarchy/plugins/x/notify.pl']);
  for (const kind of ['failing', 'failed', 'passed', 'cancelled', 'waiting', 'other']) {
    const note = Model.notificationFor({kind, run: privateRun}, summary, t);
    const payload = Model.notifyPayload(note, 3);
    // It all still reaches the card, through the helper's stdin.
    assert.match(payload, /SecretWorkflow/, kind);
    assert.match(payload, /secret-org\/secret-repo/, kind);
    assert.equal(payload.endsWith('\n') && payload.indexOf('\n') === payload.length - 1, true, 'one line');
    for (const argv of [helperArgv, fallbackArgv])
      for (const secret of secrets)
        assert.equal(argv.join('\n').includes(secret), false, `${kind}: ${secret} in ${argv.join(' ')}`);
  }
  // The fallback says nothing about the run.
  assert.equal(fallbackArgv.slice(-2).join(' '), `${t('notify.fallback')} ${t('notify.fallbackBody')}`);
  assert.equal(Model.notifyFailed(0), false);
  assert.equal(Model.notifyFailed(3), false);
  assert.equal(Model.notifyFailed(1), true);
  assert.equal(Model.notifyFailed(127), true);
});

test('the service only starts notification commands that carry no run data', () => {
  const code = read('Service.qml').replace(/^\s*\/\/.*$/gm, '');
  // The helper's command is fixed and the payload is written to its stdin.
  assert.match(code, /command:\s*Model\.notifyHelperArgv\(service\.notifyHelper\)/);
  assert.match(code, /stdinEnabled:\s*true/);
  assert.match(code, /onStarted:\s*if \(service\.notifying\) write\(service\.notifying\.payload\)/);
  assert.equal(/notifyProcess\.command\s*=/.test(code), false, 'the notify command is never reassigned');
  assert.doesNotMatch(code, /omarchy-notification-send|notify-send|busctl|gdbus|dbus-send/);
  // Every other command it starts is built from fixed strings only.
  const detached = [...code.matchAll(/execDetached\(([^\n]*)\)\s*$/gm)].map(m => m[1]);
  assert.ok(detached.length >= 1);
  for (const args of detached)
    assert.doesNotMatch(args, /\b(note|event|run|summary|sent\.payload|payload)\b/, args);
  const shell = read('Model.js');
  assert.equal((shell.match(/omarchy-notification-send"/g) || []).length, 1, 'only the fixed fallback uses the CLI');
});

test('theme colors come from the active theme and fall back when missing', () => {
  const colors = Model.themeColors('accent = "#111111"\ngreen = "#9ece6a"\nyellow="#e0af68"\n');
  assert.deepEqual(plain(colors), {green: '#9ece6a', yellow: '#e0af68'});
  assert.deepEqual(plain(Model.themeColors('color2 = "#00ff00"\ncolor3 = "#ffff00"\n')), {green: '#00ff00', yellow: '#ffff00'});
  assert.deepEqual(plain(Model.themeColors('')), {green: '', yellow: ''});
});

test('no shipped QML can render GitHub data as rich text or hardcode a color', () => {
  const stripComments = source => source.replace(/^\s*\/\/.*$/gm, '');
  for (const file of fs.readdirSync(root).filter(name => name.endsWith('.qml'))) {
    const code = stripComments(read(file));
    assert.doesNotMatch(code, /#[0-9a-fA-F]{3,8}\b/, `${file} hardcodes a color`);
    const parts = code.split(/(?:^|\s)Text\s*\{/);
    for (const part of parts.slice(1))
      assert.match(part.slice(0, 200), /textFormat:\s*Text\.PlainText/, `${file} has a Text without PlainText`);
  }
});

test('no QML property reuses a name every Item already has', () => {
  // A child item reading such a name gets its own built-in one: a segment bar
  // named its input "states" and its Repeater drew nothing.
  for (const file of fs.readdirSync(root).filter(name => name.endsWith('.qml'))) {
    const clash = read(file).match(/\bproperty\s+\S+\s+(states|state|data|children|resources|transitions)\s*:/);
    assert.equal(clash, null, `${file} declares a property named "${clash && clash[1]}"`);
  }
});
