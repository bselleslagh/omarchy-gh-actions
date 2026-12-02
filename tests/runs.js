const {load} = require('./load.js');

const Model = load('Model.js');

// vm objects have another realm's prototypes, which deepEqual treats as different.
const plain = value => JSON.parse(JSON.stringify(value));

const NOW = Date.parse('2026-11-05T12:00:00Z');
const repo = 'acme/app';
const iso = ms => new Date(ms).toISOString();

// A run as it comes from GitHub: going for ten minutes, unless `fields` say otherwise.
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

module.exports = {plain, NOW, repo, iso, run, done};
