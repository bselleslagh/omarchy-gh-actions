.pragma library
.import "Model.js" as Model

// What the views show, worked out from the service's state: the rows of each
// tab, each running run's card, and the bar's state and label. Pure functions
// over plain data, so they can be tested with node.

var MAX_CARD_JOBS = 4

// A running job with its current step and how many steps are done, or a failed
// one with the step it failed at and that step's place among them.
function cardJob(job) {
  if (job.state === "active")
    return { state: "active", name: job.name, step: job.stepNow, done: job.stepsDone, total: job.stepTotal }
  var at = job.steps.filter(function(step) { return step.state === "failed" })[0] || null
  return { state: "failed", name: job.name, step: at ? at.name : job.step,
           done: at ? at.number : job.stepsDone, total: job.stepTotal }
}

// A card is only for an active run, so it is running, queued or waiting, or
// failing once one of its jobs has failed.
function cardState(run, summary) {
  if (summary && summary.failed.length > 0) return "failing"
  var phase = Model.phase(run)
  return phase === "running" || phase === "waiting" ? phase : "queued"
}

// What a run's card in the Running tab shows. `eta` is Model.estimate()'s
// answer for it, or null, and shows only while the run is running. The title
// is the run's, and the line under it is its commit when that says something
// else, else its workflow and branch. Failed jobs come first, so a failure
// never hides behind "+N more".
function runCard(run, summary, now, eta) {
  var state = cardState(run, summary)
  var title = run.title || run.name
  var commit = run.commit && run.commit !== title ? run.commit : ""
  var jobs = summary ? summary.jobs.filter(function(job) { return job.state === "failed" }) : []
  if (summary) jobs = jobs.concat(summary.jobs.filter(function(job) { return job.state === "active" }))
  return {
    state: state,
    title: title,
    elapsedMs: Math.max(0, now - run.started),
    subtitle: commit || Model.joinParts([run.name, run.branch]),
    workflow: commit ? run.name : "",
    pr: run.pr,
    sha: run.sha.slice(0, 7),
    avatar: run.avatar,
    eta: state === "running" ? eta || null : null,
    jobs: jobs.slice(0, MAX_CARD_JOBS).map(cardJob),
    more: Math.max(0, jobs.length - MAX_CARD_JOBS)
  }
}

function activeRuns(state, live) {
  var out = []
  for (var i = 0; i < state.repos.length; i++) {
    var runs = live[state.repos[i].name] || []
    for (var j = 0; j < runs.length; j++)
      if (!state.mineOnly || Model.isMine(runs[j], state.me) || state.watched[runs[j].key]) out.push(runs[j])
  }
  return out
}

// Runs of one commit sit together, in the order its first run came.
function runRows(state, live, jobs, expandedKey) {
  var rows = []
  function addRun(run) {
    var summary = jobs[run.key] || null
    var open = expandedKey === run.key
    rows.push({ type: "run", key: run.key, run: run, summary: summary, open: open, watched: !!state.watched[run.key] })
    if (!open) return
    rows.push({ type: "detail", key: run.key + ":detail", run: run, summary: summary })
    rows.push({ type: "actions", key: run.key + ":actions", run: run })
  }
  for (var i = 0; i < state.repos.length; i++) {
    var repo = state.repos[i].name
    var runs = activeRuns({ repos: [state.repos[i]], mineOnly: state.mineOnly, me: state.me, watched: state.watched }, live)
    if (runs.length === 0) continue
    rows.push({ type: "header", key: "header:" + repo, title: repo, count: String(runs.length) })
    var bySha = {}
    for (var j = 0; j < runs.length; j++)
      if (runs[j].sha) (bySha[runs[j].sha] = bySha[runs[j].sha] || []).push(runs[j])
    for (var r = 0; r < runs.length; r++) {
      var group = bySha[runs[r].sha] || [runs[r]]
      if (group[0] === runs[r]) group.forEach(addRun)
    }
  }
  return rows
}

// The run's pull request on GitHub, or "" when it has none.
function pullUrl(run) {
  return run.pr > 0 ? Model.safeUrl("https://github.com/" + run.repo + "/pull/" + run.pr) : ""
}

function recentRows(state) {
  var rows = state.recent.filter(function(row) { return !state.mineOnly || Model.isMine(row, state.me) })
  return rows.map(function(row) { return { type: "recent", key: "recent:" + row.key + ":" + row.finished, recent: row } })
}

function repoRows(state, choices, filter, errors) {
  var query = String(filter || "").trim().toLowerCase()
  var subscribed = {}
  for (var i = 0; i < state.repos.length; i++) subscribed[state.repos[i].name.toLowerCase()] = true
  if (!query) {
    return state.repos.map(function(repo) {
      return { type: "repo", key: "repo:" + repo.name, repo: repo.name, rule: repo.rule, error: errors[repo.name] || "" }
    })
  }
  var picks = (choices || []).filter(function(name) {
    return !subscribed[name.toLowerCase()] && name.toLowerCase().indexOf(query) >= 0
  }).slice(0, 10)
  // A repo outside your recent list can still be added by its full name.
  var typed = String(filter).trim()
  if (Model.validRepo(typed) && !subscribed[query] && picks.map(function(n) { return n.toLowerCase() }).indexOf(query) < 0)
    picks.unshift(typed)
  return picks.map(function(name) { return { type: "choice", key: "choice:" + name, repo: name } })
}

function barState(input) {
  if (input.unseen > 0) return { state: "failed", count: input.unseen }
  if (input.waiting > 0) return { state: "waiting", count: input.waiting }
  if (input.problem) return { state: "problem", count: 0 }
  if (input.active > 0) return { state: input.watchedActive > 0 ? "watching" : "running", count: input.active }
  return { state: "quiet", count: 0 }
}

function barLabel(bar, vertical) {
  var glyph = bar.state === "failed" ? Model.GLYPHS.failed
    : bar.state === "waiting" ? Model.GLYPHS.waiting
    : bar.state === "problem" ? Model.GLYPHS.problem
    : Model.GLYPHS.idle
  if (vertical || bar.count === 0) return glyph
  return glyph + " " + bar.count + (bar.state === "watching" ? " " + Model.GLYPHS.bell : "")
}
