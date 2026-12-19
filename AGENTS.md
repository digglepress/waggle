# BumbleCD Git workflow

## Start each task

- Run `git status --short --branch` and preserve any existing work. Continue an existing task on its own feature branch.
- For every new task, including fixes, tests, documentation and CI changes, fetch the latest branches and create a new `feature/<implementation-title>` from `development` before editing. Use a short, descriptive title.

```sh
git fetch origin --prune
git switch --no-track -c feature/your-implementation-title origin/development
```

If a feature needs an update, bring in `origin/development`. CI rejects features that contain commits from the first-parent history of `testing` or `main` that are absent from `development`. A feature can start from an earlier development commit.

## Deliver changes through pull requests

Never push changes directly to `development`, `testing` or `main`. Never force-push these branches. Use the following sequence, with a separate pull request for each step.

| Source | Target | Required checks |
| --- | --- | --- |
| `feature/<implementation-title>` | `development` | Integration tests for Django and the React dashboard, including browser tests |
| `development` | `testing` | Successful integration CI on the exact development commit, then the full test suite |
| `testing` | `main` | Successful full CI on the exact testing commit and the same file tree in the proposed merge |

1. Run the relevant checks locally. When submitting the work, push the feature branch and open its pull request into `development`. Wait for **Git flow gate** to pass before merging. Verify the integration run on the resulting `development` commit.
2. Start the release process only when a release is requested. Open a pull request from `development` into `testing`. The full suite adds the Python version matrix, dependency audit, container build, scan and smoke test, and the three-node Docker Swarm end-to-end tests. Merge only after the checks pass.
3. Wait for the full suite to pass on the merged `testing` commit before opening the pull request from `testing` into `main`. Merge after the gate passes, then verify CI on the resulting `main` commit.

Use merge commits for promotions between the long-lived branches to preserve shared history. Keep `development` and `testing` after merging. If a check fails, correct the issue on a feature branch and repeat the affected stages. If a source commit changes, wait for its own checks. Never bypass a failed, cancelled or missing check.

## Release from main

Fetch `origin` again and confirm the verified merge commit is still the tip of `origin/main`. Create the requested version tag (for example, `v1.2.3`) on that exact commit and push only that tag. Monitor the Release workflow and verify the published GitHub release, image and deployment assets. Never move an existing release tag.

## Repository settings

- [BumbleCD pull requests and CI](https://github.com/digglepress/bumble-cd/rules/29469374) requires pull requests, merge commits and **Git flow gate** from GitHub Actions on `development`, `testing` and `main`. It blocks force pushes and deletions. Keep the bypass list empty.
- [BumbleCD immutable release tags](https://github.com/digglepress/bumble-cd/rules/29476848) requires the same check when creating a `v*` tag and blocks updates, force pushes and deletions for everyone. Keep the bypass list empty.
- [BumbleCD release tag creation](https://github.com/digglepress/bumble-cd/rules/29564531) limits creation of `v*` tags to repository admins. Keep this rule separate so admins must still pass CI and cannot move or delete release tags.
- The gate runs on all three branches. Before tagging, verify the exact `main` tip as described above. A tag on another passing commit can still fail the release workflow and cannot be moved.

When changing the workflow, run `node --test .github/scripts/git-flow.test.cjs`. Keep the required check name and GitHub Actions source in sync with the branch and immutable tag rulesets.
