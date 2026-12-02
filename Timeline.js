.pragma library

// An expanded run: the run it is compared with, its jobs on one time axis
// against that run's, and the steps of the selected job.
// Pure functions over the data Model.js normalized, so node can test them.

// ---------- Comparing with the default branch ----------

// What an expanded run is compared with: the newest finished run of the same
// workflow on the default branch that was created before it. None while that
// branch is not known ("").
function baselineFor(run, runs, defaultBranch) {
  if (!defaultBranch) return null
  var found = null
  var list = runs || []
  for (var i = 0; i < list.length; i++) {
    var other = list[i]
    if (other.key === run.key || other.name !== run.name || other.branch !== defaultBranch) continue
    if (other.status !== "completed" || other.conclusion === "skipped" || !(other.created < run.created)) continue
    if (!found || other.created > found.created) found = other
  }
  return found
}

// How long a job ran, or -1 when it did not.
function took(job) {
  if (!(job.started > 0) || job.completed < job.started || job.conclusion === "skipped") return -1
  return job.completed - job.started
}

// Under five seconds or 15% is noise.
function notable(nowMs, thenMs) {
  return Math.abs(nowMs - thenMs) > Math.max(5000, thenMs * 0.15)
}

// One job against the same job in the baseline. A job still running only counts
// as slower once it is past the earlier time; a job that did not run then is new.
function compareJob(job, before, now) {
  if (!before) return { kind: "new" }
  if (job.state === "failed" && before.state !== "failed") return { kind: "broke" }
  var thenMs = took(before)
  if (thenMs < 0) return { kind: "new" }
  var running = job.status === "in_progress" && job.started > 0
  var nowMs = running ? now - job.started : took(job)
  var comparable = (job.state === "done" || running) && before.state === "done" && nowMs >= 0
  if (comparable && notable(nowMs, thenMs) && (nowMs > thenMs || !running))
    return { kind: nowMs > thenMs ? "slower" : "faster", deltaMs: nowMs - thenMs, beforeMs: thenMs }
  return { kind: "same", beforeMs: thenMs }
}

// ---------- The expanded run ----------

var TICK_STEPS_MS = [5000, 10000, 15000, 30000, 60000, 120000, 300000, 600000, 900000,
                     1800000, 3600000, 7200000, 14400000]
var MAX_TICKS = 5

function tickLabel(ms) {
  var seconds = Math.round(ms / 1000)
  if (seconds === 0) return "0"
  if (seconds < 60) return seconds + "s"
  var minutes = Math.floor(seconds / 60)
  if (minutes < 60) return minutes + "m" + (seconds % 60 ? " " + (seconds % 60) + "s" : "")
  return Math.floor(minutes / 60) + "h" + (minutes % 60 ? " " + (minutes % 60) + "m" : "")
}

function ticks(spanMs) {
  // Past the last step, as on a self-hosted runner: whole hours that fit.
  var step = Math.ceil(spanMs / (MAX_TICKS - 1) / 3600000) * 3600000
  for (var i = 0; i < TICK_STEPS_MS.length; i++) {
    if (Math.floor(spanMs / TICK_STEPS_MS[i]) < MAX_TICKS) {
      step = TICK_STEPS_MS[i]
      break
    }
  }
  var out = []
  for (var ms = 0; ms <= spanMs; ms += step) out.push({ ms: ms, label: tickLabel(ms) })
  return out
}

function waitingToStart(job) {
  return job.status !== "completed" && job.status !== "in_progress"
}

// Where the earliest job that ran started.
function origin(jobs) {
  var at = 0
  for (var i = 0; i < jobs.length; i++) {
    var job = jobs[i]
    if (job.started > 0 && !waitingToStart(job) && job.conclusion !== "skipped" && (!at || job.started < at)) at = job.started
  }
  return at
}

// The jobs of a run on one time axis, in ms from when its first job started.
// A running job ends now, and runs on in shade to when the same job ended in
// the baseline. A queued job has only that shade, where the baseline had it.
// `baseline` is the baseline's job summary, or null.
function timeline(run, summary, baseline, now) {
  var jobs = summary ? summary.jobs : []
  var start = origin(jobs) || run.started || now
  var active = run.status !== "completed"
  var nowMs = active ? Math.max(0, now - start) : null
  var before = null
  var beforeStart = 0
  if (baseline) {
    before = {}
    for (var b = 0; b < baseline.jobs.length; b++) before[baseline.jobs[b].name] = baseline.jobs[b]
    beforeStart = origin(baseline.jobs)
  }
  var rows = []
  var skipped = []
  var end = nowMs || 0
  for (var i = 0; i < jobs.length; i++) {
    var job = jobs[i]
    if (job.conclusion === "skipped") {
      skipped.push(job.name)
      continue
    }
    var was = before ? before[job.name] || null : null
    var wasMs = was ? took(was) : -1
    var row = { job: job, startMs: null, endMs: null, running: job.status === "in_progress",
                queued: waitingToStart(job), expectedEndMs: null, before: null,
                compare: before ? compareJob(job, was, now) : null }
    if (wasMs >= 0) row.before = { startMs: was.started - beforeStart, endMs: was.completed - beforeStart }
    if (!row.queued && job.started > 0) {
      row.startMs = job.started - start
      row.endMs = Math.max(row.startMs, (row.running ? now : job.completed) - start)
      if (row.running && wasMs >= 0 && row.startMs + wasMs > row.endMs) row.expectedEndMs = row.startMs + wasMs
    } else if (row.queued && wasMs >= 0) {
      row.startMs = Math.max(nowMs || 0, row.before.startMs)
      row.expectedEndMs = row.startMs + wasMs
    }
    end = Math.max(end, row.endMs || 0, row.expectedEndMs || 0, row.before ? row.before.endMs : 0)
    rows.push(row)
  }
  var spanMs = Math.max(end, 10000)
  return { spanMs: spanMs, nowMs: nowMs, ticks: ticks(spanMs), rows: rows, skipped: skipped }
}

// The job whose steps show first: the first that failed, else the first still
// running, else the last that did any work. 0 when there is none.
function defaultJob(summary) {
  var jobs = summary ? summary.jobs : []
  var running = 0
  var last = 0
  for (var i = 0; i < jobs.length; i++) {
    var job = jobs[i]
    if (job.state === "failed") return job.id
    if (!running && job.state === "active") running = job.id
    if (job.status === "completed" && job.conclusion !== "skipped" && job.started > 0) last = job.id
  }
  return running || last
}

// The job an arrow key moves to among the timeline's rows, or null past either
// end, where the cursor leaves the run.
function nextJob(rows, selectedId, delta) {
  var index = -1
  for (var i = 0; i < rows.length; i++)
    if (rows[i].job.id === selectedId) index = i
  var next = index < 0 ? (delta > 0 ? 0 : rows.length - 1) : index + delta
  return next >= 0 && next < rows.length ? rows[next].job.id : null
}

// At most `max` steps, with the first failed (else running) one in view.
function stepWindow(steps, max) {
  var list = steps || []
  if (list.length <= max) return { from: 0, steps: list }
  var focus = -1
  for (var i = 0; i < list.length && focus < 0; i++) if (list[i].state === "failed") focus = i
  for (var j = 0; j < list.length && focus < 0; j++) if (list[j].state === "active") focus = j
  var from = focus < 0 ? 0 : Math.max(0, Math.min(list.length - max, focus - Math.floor(max / 2)))
  return { from: from, steps: list.slice(from, from + max) }
}
