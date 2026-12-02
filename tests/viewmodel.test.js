const {test} = require('node:test');
const assert = require('node:assert/strict');
const {load} = require('./load.js');
const {plain, NOW, repo, run} = require('./runs.js');

const Model = load('Model.js');
const ViewModel = load('ViewModel.js');

test('rows are grouped by repo and Mine narrows them', () => {
  let state = Model.addRepo(Model.addRepo(Model.emptyState(), repo), 'acme/other');
  state.me = 'ben';
  const live = {[repo]: [run(1, {actor: 'ben'}), run(2)], 'acme/other': [Model.normalizeRun({id: 3, status: 'queued'}, 'acme/other')]};
  assert.deepEqual(plain(ViewModel.runRows(state, live, {}, '').map(row => row.type)), ['header', 'run', 'run', 'header', 'run']);
  state = {...state, mineOnly: true};
  assert.deepEqual(plain(ViewModel.runRows(state, live, {}, '').map(row => row.key)), [`header:${repo}`, `${repo}#1`]);
  // A run you clicked is yours to see, whoever started it.
  state = Model.toggleWatch(state, run(2));
  assert.equal(ViewModel.runRows(state, live, {}, '').length, 3);
});

test('runs of one commit sit together', () => {
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  let state = Model.addRepo(Model.emptyState(), repo);
  const runs = [
    run(1, {sha: a, title: 'Fix the login', name: 'CI'}), run(2, {sha: b}), run(3, {sha: a, name: 'Deploy'}),
    run(4), run(5), run(6, {sha: a, name: 'Lint'}),
  ];
  const rows = ViewModel.runRows(state, {[repo]: runs}, {}, `${repo}#3`);
  assert.deepEqual(plain(rows.map(row => row.key)), [
    `header:${repo}`, `${repo}#1`, `${repo}#3`, `${repo}#3:detail`, `${repo}#3:actions`, `${repo}#6`,
    `${repo}#2`, `${repo}#4`, `${repo}#5`,
  ]);
  assert.equal(rows[0].count, '6');
  // Each card names its own commit, so no row names the commit.
  assert.deepEqual(plain([...new Set(rows.map(row => row.type))]), ['header', 'run', 'detail', 'actions']);
  // Watching stays per run.
  state = Model.toggleWatch(state, runs[0]);
  assert.deepEqual(plain(ViewModel.runRows(state, {[repo]: runs}, {}, '').filter(row => row.watched).map(row => row.key)), [`${repo}#1`]);
});

test('a run row carries its jobs, and opening it adds its details', () => {
  const state = Model.addRepo(Model.emptyState(), repo);
  const key = `${repo}#1`;
  const summary = Model.jobSummary({jobs: [{name: 'x', status: 'completed', conclusion: 'failure'}]});
  const rows = ViewModel.runRows(state, {[repo]: [run(1)]}, {[key]: summary}, key);
  assert.deepEqual(plain(rows.map(row => row.type)), ['header', 'run', 'detail', 'actions']);
  assert.equal(rows[1].summary, summary);
  assert.equal(rows[2].summary, summary);
});

test('a card\'s pull request opens on the run\'s own repo', () => {
  assert.equal(ViewModel.pullUrl(run(1, {pr: 278})), `https://github.com/${repo}/pull/278`);
  assert.equal(ViewModel.pullUrl(run(1)), '');
});

// A job in a card's summary: `steps` as [name, state] pairs.
function cardSummary(jobs) {
  return Model.jobSummary({jobs: jobs.map(([name, status, conclusion, steps = []], i) => ({
    id: i + 1, name, status, conclusion, stepTotal: steps.length,
    steps: steps.map(([step, state], n) => ({
      number: n + 1, name: step,
      status: state === 'running' ? 'in_progress' : state === 'queued' ? 'queued' : 'completed',
      conclusion: state === 'running' || state === 'queued' ? null : state,
    })),
  }))});
}

test('a card titles the run and shows its commit only when that says something else', () => {
  const card = fields => ViewModel.runCard(run(1, fields), null, NOW, null);
  const pr = card({title: 'test(e2e): wait for the first selection', commit: 'Merge pull request #278 from x/y',
    sha: '143876a'.padEnd(40, '0'), avatar: 'https://avatars.githubusercontent.com/u/1?v=4'});
  assert.equal(pr.title, 'test(e2e): wait for the first selection');
  assert.equal(pr.subtitle, 'Merge pull request #278 from x/y');
  assert.equal(pr.workflow, 'CI');
  assert.equal(pr.pr, 278);
  assert.equal(pr.sha, '143876a');
  assert.equal(pr.avatar, 'https://avatars.githubusercontent.com/u/1?v=4&s=40');
  assert.equal(pr.elapsedMs, 600000);
  // A push titles the run with its commit: the line under it names the workflow instead.
  const push = card({title: 'Fix the login', commit: 'Fix the login'});
  assert.equal(push.subtitle, 'CI · main');
  assert.equal(push.workflow, '');
  const untitled = card({title: '', commit: ''});
  assert.equal(untitled.title, 'CI');
  assert.equal(untitled.subtitle, 'CI · main');
  assert.equal(untitled.pr, 0);
  assert.equal(untitled.sha, '');
});

test('a card says what its run is doing, with the time left only while it runs', () => {
  const eta = {remainingMs: 180000, typicalMs: 600000, over: false};
  const card = (fields, summary = null) => ViewModel.runCard(run(1, fields), summary, NOW, eta);
  assert.equal(card({}).state, 'running');
  assert.deepEqual(plain(card({}).eta), eta);
  assert.equal(ViewModel.runCard(run(1), null, NOW, null).eta, null);
  for (const [status, want] of [['queued', 'queued'], ['requested', 'queued'], ['waiting', 'waiting']]) {
    assert.equal(card({status}).state, want);
    assert.equal(card({status}).eta, null);
  }
  // A failed job makes a running run failing, and its time left stops mattering.
  const failing = card({}, cardSummary([['lint', 'completed', 'failure']]));
  assert.equal(failing.state, 'failing');
  assert.equal(failing.eta, null);
});

test('a card lists running and failed jobs with their step, failures first, up to four', () => {
  const summary = cardSummary([
    ['changes', 'completed', 'success', [['Set up job', 'success']]],
    ['Typecheck, tests, build', 'in_progress', null,
      [...Array(7).fill(['done', 'success']), ['Run unit tests', 'running'], ...Array(7).fill(['later', 'queued'])]],
    ['deploy', 'queued', null],
    ['E2E', 'completed', 'failure', [['Set up job', 'success'], ['Run E2E', 'failure'], ['Post', 'skipped']]],
  ]);
  const card = ViewModel.runCard(run(1), summary, NOW, null);
  assert.deepEqual(plain(card.jobs), [
    {state: 'failed', name: 'E2E', step: 'Run E2E', done: 2, total: 3},
    {state: 'active', name: 'Typecheck, tests, build', step: 'Run unit tests', done: 7, total: 15},
  ]);
  assert.equal(card.more, 0);
  // Only queued and finished jobs: no job lines.
  const quiet = cardSummary([['a', 'completed', 'success'], ['b', 'queued', null], ['c', 'completed', 'cancelled']]);
  assert.deepEqual(plain(ViewModel.runCard(run(1), quiet, NOW, null).jobs), []);
  assert.deepEqual(plain(ViewModel.runCard(run(1), null, NOW, null).jobs), []);
  // Past four, the rest are counted; a failure late in the list still shows.
  const many = cardSummary([
    ...Array.from({length: 6}, (_, i) => [`shard ${i + 1}`, 'in_progress', null]),
    ['shard 7', 'completed', 'timed_out'],
  ]);
  const crowded = ViewModel.runCard(run(1), many, NOW, null);
  assert.deepEqual(plain(crowded.jobs.map(job => job.name)), ['shard 7', 'shard 1', 'shard 2', 'shard 3']);
  assert.equal(crowded.more, 3);
  // A failed job with no failed step names none and counts its steps.
  assert.deepEqual(plain(crowded.jobs[0]), {state: 'failed', name: 'shard 7', step: '', done: 0, total: 0});
});

test('repo search finds your repos, hides subscribed ones and accepts a full name', () => {
  const state = Model.addRepo(Model.emptyState(), 'acme/app');
  const choices = ['acme/app', 'acme/api', 'other/thing'];
  assert.deepEqual(plain(ViewModel.repoRows(state, choices, 'acme', {}).map(row => row.repo)), ['acme/api']);
  assert.deepEqual(plain(ViewModel.repoRows(state, choices, 'x/y', {}).map(row => row.repo)), ['x/y']);
  assert.deepEqual(plain(ViewModel.repoRows(state, choices, 'acme/app', {})), []);
  assert.deepEqual(plain(ViewModel.repoRows(state, [], '', {'acme/app': 'notfound'})[0].error), 'notfound');
});

test('bar state picks the most urgent thing', () => {
  const base = {unseen: 0, waiting: 0, problem: '', active: 0, watchedActive: 0};
  const state = input => ViewModel.barState({...base, ...input}).state;
  assert.equal(state({}), 'quiet');
  assert.equal(state({active: 5}), 'running');
  assert.equal(state({active: 5, watchedActive: 1}), 'watching');
  assert.equal(state({active: 5, problem: 'network'}), 'problem');
  assert.equal(state({active: 5, waiting: 1, problem: 'network'}), 'waiting');
  assert.equal(state({active: 5, waiting: 1, unseen: 2}), 'failed');
  assert.equal(ViewModel.barState({...base, unseen: 2}).count, 2);
});

test('the bar label stays a single glyph when vertical or empty', () => {
  const running = {state: 'running', count: 5};
  assert.equal(ViewModel.barLabel(running, true), Model.GLYPHS.idle);
  assert.equal(ViewModel.barLabel({state: 'quiet', count: 0}, false), Model.GLYPHS.idle);
  assert.equal(ViewModel.barLabel(running, false), `${Model.GLYPHS.idle} 5`);
  assert.equal(ViewModel.barLabel({state: 'watching', count: 5}, false), `${Model.GLYPHS.idle} 5 ${Model.GLYPHS.bell}`);
});
