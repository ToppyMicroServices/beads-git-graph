# Contributing

Thanks for contributing to Beads Git Graph.

## Before You Start

- Use `bd` for issue tracking.
- Prefer small, focused changes.
- For security issues, do not open a public issue. Use the process in [SECURITY.md](./SECURITY.md).

## Setup

```bash
pnpm install
pnpm run compile
```

## Daily Workflow

```bash
bd ready
bd show <id>
bd update <id> --status in_progress
```

Make your change, then run the checks that match the work:

```bash
pnpm run format
pnpm run lint
pnpm run typecheck
pnpm test
pnpm run compile
```

## Pull Requests

- Link the related `bd` issue when there is one.
- Keep PR descriptions short and explicit about user impact.
- Call out any follow-up work that is intentionally left out.
- Do not merge changes that bypass required review or required checks.

## Release Notes

- Update `CHANGELOG.md` for user-visible changes.
- Keep README and release metadata aligned when behavior or versioned copy changes.

## End Of Session

Before finishing work:

```bash
git pull --rebase
bd sync
git push
git status
```

`git status` should show that `main` is up to date with `origin/main`.

## Scheduled maintenance

Prereleases are built on Mondays at 01:30 UTC when there are unreleased changes.
The daily maintenance issue records only collection status, open count, last
successful collection time, and a dashboard link for PRs and each security feed.
Unavailable or partially fetched feeds retain their last successful time and
show an unknown count. Changes to the report preserve its labels and state. To include the Dependabot count, maintainers can configure the
repository Actions secret `DEPENDABOT_ALERTS_TOKEN` with read-only Dependabot
alerts access to this repository. Only Dependabot reads use this credential.
The public issue links authorized readers to the alert details. A failed feed
keeps the issue open and marks the maintenance run incomplete.

The scheduled safe-update sweep owns Dependabot labels. After successful PR CI,
the merge job rechecks eligibility and the tested head against the current base.
If the ancestry check finds an updated base or GitHub rejects a concurrent base
change, the merge is deferred to a subsequent sweep.
Superseded updates remain open for manual review, with a link to the newer PR.
