# GitHub Actions for Omarchy

An Omarchy bar widget that shows the GitHub Actions runs in the repos you subscribe to, and notifies you when a run you care about fails, finishes or waits for approval.

![The panel with a failing run's jobs open, next to its notifications](preview.png)

## What it does

- **Repos tab:** press `/` and type to search your GitHub, or type a full `owner/name`. Each repo has a rule for what notifies you: watched runs (the default), all failures or all runs.
- **Running tab:** a card for every active run across your repos. It shows the run's title and how long it has been going, the commit's first line when that differs from the title (else the workflow and branch), and a line with the avatar of whoever started it, the pull request (click it to open it), the short commit and the state. A running run says about how long it has left, or how far it is over its usual time, from the median of its workflow's last passing runs (on the same branch when there are three). Under that, each running job shows its current step and each failed job the step it failed at, with how far through its steps it got, up to four, failures first. Workflows started by the same commit sit next to each other.
- **Watch a run:** click it, or press Enter. You get a notification when a job first fails, when the run ends, and when it waits for approval. Runs you start are watched automatically.
- **Job details:** right-click a run, or press the right arrow. See [The expanded run](#the-expanded-run).
- **Open on GitHub:** press `o` on a run, or use the button under its jobs.
- **Recent tab:** what finished in the last 24 hours, including anything that finished while your computer was asleep.
- **Mine / All:** narrows the lists and the bar count to runs you started or watch.

The first version only reads from GitHub. It has no Re-run or Cancel.

## The expanded run

An expanded run shows its jobs and steps, and the panel widens to fit it:

- **Its jobs on one time axis.** A bar is where a job ran. A running job's bar ends at the line marking now, then runs on in shade to where the same job ended in the run it is compared with. A queued job shows only that shade. A thin line under a bar is where the same job ran in that run. Skipped jobs share one line at the end.
- **A "before" column** compares each job with the newest earlier finished run of the same workflow on the repo's default branch: `broke` (fails now, didn't then), `new` (didn't run then), `↑` slower or `↓` faster with the earlier time, or just the earlier time. Differences under 5 seconds or 15% get no colour.
- **The steps of the selected job**, with the failed step in red and skipped ones dimmed. The first failed job is selected, else the first running one, else the last that ran. Up and down move between jobs, and past the first or last job to the next run.

Logs stay on GitHub: press `o`.

| Running, with a run's jobs open | Recent |
|---|---|
| <img src="docs/screenshots/running.png" width="420" alt="Running tab with a failing run's jobs open"> | <img src="docs/screenshots/recent.png" width="420" alt="Recent tab with finished runs"> |
| **Repos and their rules** | **Notifications** |
| <img src="docs/screenshots/repos.png" width="420" alt="Repos tab with a notify rule per repo"> | <img src="docs/screenshots/notifications.png" width="420" alt="Failing, passed and waiting notifications"> |
| **Following a light theme (Catppuccin Latte)** | |
| <img src="docs/screenshots/light-theme.png" width="420" alt="The panel in the Catppuccin Latte theme"> | |

The screenshots use made-up repos.

## Bar icon

| Icon | Meaning |
|---|---|
| Dimmed | Nothing is running |
| Number | Active runs |
| Number and bell | At least one of them is a run you watch |
| Pause icon | A watched run is waiting |
| Red | A watched run failed. Clears when you open the panel |
| Warning icon | GitHub can't be reached or the sign-in lapsed. The last known runs stay visible |

## Requirements

- Omarchy with the Quattro shell (plugin support)
- The [GitHub CLI](https://cli.github.com) (`gh`), signed in. The plugin uses your existing sign-in and stores no tokens. If you're signed out, the panel offers a button that starts the browser sign-in.

## Install

```bash
omarchy plugin add https://github.com/bselleslagh/omarchy-gh-actions --enable
```

Pick where the icon goes in the bar (the right section is preselected). Then click the icon, open the Repos tab, press `/` and type a repo to subscribe to it.

To get a newer version later:

```bash
omarchy plugin update io.github.bselleslagh.gh-actions
```

## Remove

```bash
omarchy plugin remove io.github.bselleslagh.gh-actions
```

This disables the plugin, takes its icon off the bar and deletes its files. Your subscriptions and watched runs stay in `~/.local/state/omarchy/gh-actions/`. Delete that folder to remove them too.

## What it does in the background

While you have repos subscribed, the plugin checks GitHub through `gh`: every 20 seconds while runs are active (you can change this in Setup > Plugins), and every minute otherwise. Checks that find no change don't count against GitHub's rate limit, and it pauses when the limit runs low. With no repos subscribed it makes no calls.

When you expand a run, it asks that run's repo for its default branch, the first time only, and then for the jobs of the run it is compared with. Until the branch is known there is no comparison. That run has finished, so its jobs are fetched once per attempt and kept for the session, up to 50 comparisons; an older one is fetched again if you open it again.

While the panel is open, the cards load avatars from `https://avatars.githubusercontent.com`, GitHub's avatar host, at 40 pixels. Only that host is accepted, and nothing loads while the panel is closed.

Your subscriptions and watched runs are stored in `~/.local/state/omarchy/gh-actions/state.json`, in a folder only your account can open. Data goes only between the plugin and GitHub.

## Private repos

Other accounts on the same computer can read any process's command line, so nothing about your runs goes on one:

- Notifications are sent by `notify.pl`, which gets the text on stdin and calls the same `org.freedesktop.Notifications` method that `omarchy-notification-send` calls, over your own session bus. Its command line is always just `perl -- …/notify.pl`. It only uses Perl's core modules, and Perl is part of every Omarchy install.
- `gh` gets the repo through `GH_REPO` in its environment, which only your account can read. Its command line says `repos/{owner}/{repo}/…`.
- If `notify.pl` can't reach the notification daemon, you get a card that only says a run needs a look, sent with `omarchy-notification-send`.

Clicking a notification still opens the run in your browser, and the browser gets its address on its command line, like any link you open.

## Settings

Under Setup > Plugins:

- Automatically watch runs you start (on)
- Check interval while runs are active (20 seconds)
- Hide the bar icon when nothing is running (off)

## Themes

All colors come from the active Omarchy theme and change live when you switch themes. Passed and waiting states use the theme's `green` and `yellow`.

## Known limits

- A job marked `continue-on-error` can trigger the "is failing" warning even though the run later passes. The final result then replaces the warning.
- "Waiting" can also mean a wait timer rather than a needed approval, so the notification says the run may need your approval.
- github.com only. GitHub Enterprise isn't supported.

## Development

Tests cover the logic in `Model.js`, `ViewModel.js` and `Timeline.js` and run with Node's built-in test runner (`node --test tests/`). `tests/notify.test.js` also sends notifications through `notify.pl` on a private D-Bus with a stand-in daemon and checks that the helper's command line shows none of their text. It needs `dbus-run-session` and Python's `dbus` and `gi` modules, and is skipped without them.

Quickshell keeps its own copy of a plugin's files once loaded, so restart the shell to pick up code changes.

## License

[MIT](LICENSE)
