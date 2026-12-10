<p align="center">
  <img src="docs/brand/cezar-icon-black.svg" alt="" width="104" />
</p>

<div align="center">
  <h1>Cezar - orchestrate hundreds of AI coding agents, 24/7.</h1>
</div>

This project is an independent, modified fork of Cezar by Patryk Lewczuk. It is not an official release of the upstream project. See [Based on Cezar](#based-on-cezar).

<p align="center">
  <a href="https://www.youtube.com/watch?v=nNLJm9gArnE">Demo</a>&nbsp;·
  <a href="#quick-start">Quick start</a>&nbsp;·
  <a href="docs/reference.md">Docs</a>&nbsp;·
  <a href="https://github.com/mzhernosek/cezar/issues">Fork issues</a>
</p>

<p align="center">
  English | <a href="README.ru.md">Русский</a> | <a href="README.zh-CN.md">简体中文</a> | <a href="README.zh-TW.md">繁體中文</a>
</p>

> Compatibility note: GitHub list rows may omit `body` in the next minor release. Consumers should
> hydrate full text from `/api/v1/github/comments/:kind/:number` (`detail.body`) now.

<div align="center">
  <h2>
    One control center for Claude Code, Codex, OpenCode and other coding agents.<br />
    Route each task to the right agent, automate review into <code>dev</code>,<br />
    and keep production releases under human control.
  </h2>
</div>

<p align="center">
  <a href="https://github.com/mzhernosek/cezar">
    <img alt="GitHub: mzhernosek/cezar" src="https://img.shields.io/badge/GitHub-mzhernosek%2Fcezar-181717?logo=github" /></a>
  <a href="LICENSE">
    <img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue.svg" /></a>
  <img alt="Node 20+" src="https://img.shields.io/badge/node-20%2B-339933" />
  <a href="https://github.com/mzhernosek/cezar/pulls">
    <img alt="PRs welcome!" src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg?style=flat" /></a>
</p>


<div align="center">
  <a href="https://www.youtube.com/watch?v=nNLJm9gArnE" target="_blank" rel="noopener">
    <img src="docs/screenshots/video-thumbnail.jpg" alt="Meet Cezar, your new parallel coding tool (video)" width="720" />
  </a>
  <p align="center"><em>▶ Watch the video: Meet cezar, your new parallel coding tool.</em></p>
</div>

## Features

- 💯&nbsp;Free and open source.
- 🖥️&nbsp;Uses your own `claude`, `codex`, `copilot`, `cursor`, `agy` (Antigravity), `gemini`, `junie`, `kimi` (Kimi Code), `omp`, `opencode` or `pi` login. No API key needed.
- ☁️&nbsp;Easy to set up on a VPS, so your agents keep working when your laptop is closed.
- 📱&nbsp;Fully responsive. Start and review tasks from your phone.
- 🔀&nbsp;Run tasks in isolated git worktrees or in place. Extra tasks wait in a queue.
- 🤖&nbsp;Turn on **Autonomous** and a run never stops to ask. It just finishes.
- 📡&nbsp;Watch it work live: agent text, tool calls, tokens and cost.
- 🏁&nbsp;Run the same task ×2 or ×3, compare the diffs and keep the best one.
- 🧩&nbsp;Skills are Markdown files and workflows are short YAML files. Mix agents per step.
- 🐙&nbsp;Run the agent straight on a GitHub issue. Optional auto-merge follows the configured review and approval gates.
- 📂&nbsp;One cockpit for all your projects.
- 📊&nbsp;A workspace dashboard shows what needs you, what is running and what finished across your projects.
- 💸&nbsp;Track reported cost and token usage by project in **Usage & cost**.
- ⏰&nbsp;Schedule recurring work or launch tasks from GitHub and supported tracker events with **Automations**.
- 🌳&nbsp;Agents can delegate independent work to child tasks, each in its own worktree, and receive their reports in the parent session.
- 🎫&nbsp;Connect **Jira or Linear** to browse issues and launch tasks from your project tracker.
- 💾&nbsp;No database. Everything is saved as plain files in `.ai/cezar/`.

### This fork adds

This fork adds AI routing and optional development workflows to upstream Cezar. Rollout is tracked in the [routing roadmap](tasks/README.md).

- 🧭&nbsp;**AI routing** — a chosen LLM evaluates the task and selects an eligible agent and discovered model, with an explanation saved with the task. Choose `Auto` for a task or enable routing in Settings; `Manual` keeps your selection.
- 📋&nbsp;**Richer task intake** — priority, risk, acceptance criteria, dependencies and a configurable integration branch (`dev` / `develop` or your own) before the run starts.
- 🔀&nbsp;**PR pipeline** — feature branch → draft PR against the integration branch → CI checks + independent AI review → bounded auto-fix loop on the same branch.
- 🛡️&nbsp;**Opt-in auto-merge to `dev`** — fail-closed gates on exact head SHA, required checks and review; never merges to production by default and never bypasses branch protection.
- 🚀&nbsp;**Human-controlled releases** — staging can deploy from `dev`; production needs an explicit approval of a concrete commit SHA by a trusted CI/CD path. Agents never hold production deploy credentials.
- 📉&nbsp;**Honest quotas** — reported usage, observed exhaustion and estimates stay labeled; unknown remains unknown. No paid overage unless you turn it on.

### Project CLI and editor

Select a project in the cockpit sidebar, then open **Cli** or **Editor**.

- **Cli** opens an interactive terminal in the project directory, independently of any task. Click **New terminal** to start a session, choose an available shell, and switch between terminal tabs. Closing a running terminal asks for confirmation and stops its commands.
- **Editor** lets you browse project files, create files and edit multiple files in tabs. It includes syntax highlighting, search and replace, and code folding. Use **Save** or **Ctrl/⌘+S** to write changes to disk. If a file changed on disk since you opened it, saving is refused; reload it before saving again. Editing supports UTF-8 text files up to 512 KB; symbolic links are refused.

These tools operate on the selected project's checkout. Changes saved in Editor appear in the project's Git diff.

## Screenshots

**Parallel tasks** — Run and queue multiple tasks, with git worktrees for isolation.

[![Parallel tasks: Run and queue many tasks, each in its own git worktree.](docs/screenshots/task-view.png)](docs/screenshots/task-view.png)

**Live run** — Every step, tool call and token, as it happens.

[![Live run: Every step, tool call and token, as it happens.](docs/screenshots/live-run.png)](docs/screenshots/live-run.png)

**Variants** — Run a task ×2 or ×3 and keep the best diff.

[![Variants: Run a task ×2 or ×3 and keep the best diff.](docs/screenshots/variants-compare.png)](docs/screenshots/variants-compare.png)

**Workflows** — Build a task's pipeline as a node graph: agents, checks, loops, gates, PRs and CI, saved as YAML.

[![Workflows: Drag skills and checks into a chain, saved as YAML.](docs/screenshots/workflow-builder.png)](docs/screenshots/workflow-builder.png)

**GitHub** — Hand an open issue to the agent in one click.

[![GitHub: Hand an open issue to the agent in one click.](docs/screenshots/github-issues.png)](docs/screenshots/github-issues.png)

**Skills + Autonomous** — Pick a playbook, flip Autonomous and walk away.

[![Skills + Autonomous: Pick a playbook, flip Autonomous and walk away.](docs/screenshots/skills-autonomous.png)](docs/screenshots/skills-autonomous.png)

**Dashboard** — See what needs your input or review, what is running and what finished across your workspace.

[![Dashboard: Workspace task counts, review requests and recent results.](docs/screenshots/dashboard.png)](docs/screenshots/dashboard.png)

**Usage & cost** — Compare reported spend and token usage across projects.

[![Usage and cost: Reported spend, input and output tokens, and a project breakdown.](docs/screenshots/usage-costs.png)](docs/screenshots/usage-costs.png)

**Automations** — Schedule maintenance and reviews, and see the week ahead alongside GitHub triggers.

[![Automations: A weekly calendar of scheduled tasks and a pull-request review trigger.](docs/screenshots/automation-calendar.png)](docs/screenshots/automation-calendar.png)

**On your phone** — the same cockpit, from the task list to the diff.

<table>
  <tr>
    <td width="33%"><img src="docs/screenshots/mobile-tasks.png" alt="Task list on mobile" /></td>
    <td width="33%"><img src="docs/screenshots/mobile-session.png" alt="A session on mobile" /></td>
    <td width="33%"><img src="docs/screenshots/mobile-review.png" alt="Reviewing a diff on mobile" /></td>
  </tr>
</table>

## Quick start

You need **Node 20+**, Git, and at least one logged-in agent CLI, such as [Claude Code](https://github.com/anthropics/claude-code), [Codex](https://github.com/openai/codex), [OpenCode](https://opencode.ai) or another [supported backend](docs/reference.md#coding-agent-backends). `gh` is optional.

Build and run this fork from source:

```bash
git clone --branch develop https://github.com/mzhernosek/cezar.git
cd cezar
npm ci
npm run build
node packages/cezar/dist/index.js
```

The cockpit opens at `http://localhost:4321`. Add the project you want to work on, describe a task and select a workflow. To launch cezar for a specific project, pass `serve --repo /path/to/project` to the same command. A compatible running cockpit is reused.

For a local preview without signing in, run `CEZ_DRY_RUN=1 node packages/cezar/dist/index.js`. It uses mock agents. The upstream `npx cezar-run` package does not contain this fork's changes.

### Run it on a server

From the built checkout, run:

```bash
node packages/cezar/dist/index.js server-install --platform ubuntu-vps
```

See the [Ubuntu VPS](docs/server-install/ubuntu-vps.md) and [macOS + ngrok](docs/server-install/macosx-ngrok.md) guides for setup and remote access.

## How it works

1. **You describe a task.** Type it, attach files, or start from a GitHub issue.
2. **cezar runs a workflow** (agent steps plus shell checks) in a git worktree or in place, using your agent CLI.
3. **The cockpit streams every step live.** A workflow can retry a failed check and give the error to the agent.
4. **You check the result.** Read the diff, send notes back, or open a draft PR.

A workflow is a small YAML file in `.ai/cezar/workflows/`:

```yaml
name: fix-and-verify
steps:
  - id: implement
    prompt: "{{task}}"
    skill: project-conventions   # optional: a Markdown skill from .ai/skills
    runner: codex                # optional: which agent runs this step
  - id: verify
    command: "npm test"          # exit 0 = pass
    onFail: { retry: implement, max: 2 }
```

The built-in `quick-task` workflow runs with no setup. A check can also be a
browser: [browser and mobile e2e as a verification step](docs/e2e-verification.md)
turns an agentic e2e run — or an independent QA exploration — into the gate a
task has to pass.

## AI routing

AI routing in this fork uses an LLM to choose an executor. It sends the task, the selected strategy and the eligible agents with their discovered models to the routing agent. Cezar checks the answer against the available candidates and quota state, then saves the choice and its explanation. It does not use keyword matching to make the live choice.

1. Run this fork from source using the [quick start](#quick-start).
2. In **Settings → Routing**, choose the routing agent and, optionally, its model. The routing agent must support read-only mode. Without an explicit selection, cezar tries the default agent, then another available read-only-capable agent.
3. Choose **Auto** in the task's **Options → Routing**, or enable routing for a project or globally in Settings. Without an explicit Auto choice or enabled policy, routing is off. An explicit disable in Settings or `CEZ_ROUTING=0` takes precedence. Choose **Manual** to keep your selected agent and model.

`Economy`, `Balanced`, `Quality` and `Custom` are strategy inputs to the routing LLM, not guarantees about price, speed or quality. Explicit agent and model choices in workflow steps take precedence; a model lock prevents model selection and rejects an explicitly pinned model. If a model catalog is unavailable, an agent can be selected with its native default model; cezar does not invent a model name.

Each routing decision uses a model call and can spend tokens. The optional **Routing preview** makes a separate call. If the routing agent fails, times out or returns an invalid choice, the task fails with an error; it does not silently fall back to another router. In `CEZ_DRY_RUN=1`, routing uses a mock decision without calling a real model.

## Automations

Turn repeatable work into an automation: check dependencies every morning, draft
release notes on Fridays, or review each new pull request. Each match or scheduled
occurrence launches an ordinary cezar task with the workflow and agent you choose.

Create one in **Automations**, or ask the agent to set it up from a prompt.
Preview event filters before enabling them. The list shows triggers, upcoming
runs and recent outcomes; pause an automation whenever you need to.

[![Automation list: Triggers, next runs and recent task outcomes.](docs/screenshots/automations.png)](docs/screenshots/automations.png)

## Task dispatch

For independent pieces of work, an agent can dispatch child tasks — for example,
changes in separate modules or a fresh review of a finished branch. Each child
gets its own worktree, appears under its parent in the task list and reports back
into the parent session.
cezar limits a parent to four children in flight; when a parent has a budget,
its children share that budget. Dispatch itself does not merge changes.

## Documentation

The [documentation site](docs/site/README.md) has searchable feature pages, step-by-step guides, and architecture diagrams. Run it locally with `npm run docs:dev`.

Project lifecycle notifications are opt-in: run cezar with `CEZ_WEBHOOKS=1`, then open the project's **Settings → Webhooks**. See the [receiver guide](packages/cezar/docs/webhooks.md) for signed JSON, native Slack/Discord notifications, external automation receivers and delivery limits.

The [reference](docs/reference.md) covers everything else:
[configuration](docs/reference.md#configuration-optional),
[environment variables](docs/reference.md#how-it-runs-agents),
[agent backends](docs/reference.md#coding-agent-backends),
[multiple projects](docs/reference.md#multiple-projects-one-cockpit),
[the CLI and HTTP API](docs/reference.md#talking-to-a-running-cockpit),
[remote access](docs/reference.md#remote-access-host-cezar-on-a-server) and
[local development](docs/reference.md#local-development).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, PR expectations, and license terms for
contributions (including AI-generated snippets). Community standards are in
[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Security disclosures go through
[SECURITY.md](SECURITY.md) — never public issues.

- Found a bug or missing something in this fork? [Open a fork issue](https://github.com/mzhernosek/cezar/issues) (use the templates).
- Want to contribute? PRs are welcome. See [local development](docs/reference.md#local-development) to get started:

```bash
git clone --branch develop https://github.com/mzhernosek/cezar.git && cd cezar
npm ci
npm run dev
```

Tagged fork releases must include the upstream SHA, changelog and notices —
[docs/fork-release.md](docs/fork-release.md).

## Based on Cezar

This project is an independent, modified fork of [Cezar](https://github.com/open-mercato/cezar) by Patryk Lewczuk. It is not an official release of the upstream project.

Upstream remains MIT-licensed. The original copyright notice and full license text are preserved in [LICENSE](LICENSE). Attribution and the fork's scope of changes are in [NOTICE.md](NOTICE.md). Current differences are listed in [CHANGELOG.fork.md](CHANGELOG.fork.md); in short:

- Extends upstream toward intelligent routing, a protected PR/review/merge path into `dev`, and human-gated production releases (see [This fork adds](#this-fork-adds) and the [routing roadmap](tasks/README.md)).
- Origin, upstream baseline, license inventory, and the phased implementation plan are documented.
- Fork CI covers the feature branch: workflow lint, dependency license inventory, and vulnerability audit.
- Upstream npm snapshot publication stays limited to the upstream repository.

This fork is maintained at [mzhernosek/cezar](https://github.com/mzhernosek/cezar). Run it from source under [Contributing](#contributing). Upstream baseline and sync notes live in [UPSTREAM.md](UPSTREAM.md).

The fork's version history and release workflow are described in [docs/versioning.md](docs/versioning.md).

## License

**MIT** © Patryk Lewczuk. Full text in [LICENSE](LICENSE).
See [NOTICE.md](NOTICE.md) for attribution and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for the third-party license inventory.

Windows installers are covered by the [code signing policy](docs/code-signing-policy.md).

## Jira and Linear

Connect a project issue tracker in Settings to browse issues, launch workflows and configure event automations. See [setup, permissions and recovery](docs/issue-trackers.md).
