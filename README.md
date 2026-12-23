# Engineering standards

Shared defaults for repositories maintained by [Forja Labs LLC](https://github.com/forjalabs-llc).

GitHub uses these contribution guidelines, support instructions, security policy, and issue / pull request templates when a repository does not define its own.

## Working agreement

1. Describe the problem and acceptance criteria in an issue.
2. Make a focused branch and a small, reviewable change.
3. Run the repository's documented checks.
4. Open a pull request with evidence, risks, and a rollback plan when needed.
5. Merge after checks pass; document behavior changes.

## Files

- [CONTRIBUTING.md](CONTRIBUTING.md): development and review process.
- [SECURITY.md](SECURITY.md): private vulnerability reporting.
- [SUPPORT.md](SUPPORT.md): questions and troubleshooting.
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md): respectful collaboration.
- [.github/ISSUE_TEMPLATE](.github/ISSUE_TEMPLATE): structured bug and feature requests.
- [.github/PULL_REQUEST_TEMPLATE.md](.github/PULL_REQUEST_TEMPLATE.md): review checklist.

These defaults do not add CI or branch protection to other repositories. Configure those per project. Choose an appropriate license for each new project before distributing it.

## Organization-wide Claude review

`.github/workflows/claude-review.yml` is the shared reusable pull-request review. It runs in a fresh Actions job for each PR update, cancels stale reviews, and requires Claude's complete summary to name the exact head commit. It reviews code and applicable `CLAUDE.md` instructions; it does not replace each project's tests or build checks. The workflow loads its check scripts from this repository's `main` branch after Claude runs, so a pull request cannot alter the check that judges it. Claude may read files with `Read`, `Grep`, and `Glob` when a diff is too long; write tools and unrestricted shell commands stay disallowed. A generated, bundled, minified, or lock file counts as reviewed when Claude confirms the matching source or manifest change and spot-checks the expected symbols, keys, or dependency entries; it does not need to be read line by line. Documentation and tests are still reviewed.

A pull request that adds or changes the caller `.github/workflows/claude-review.yml` cannot be reviewed by Claude: the GitHub App only runs a workflow that already exists on the default branch with identical content. In that case the check passes with a neutral notice, because Claude never started. Normal code pull requests still fail when Claude leaves no complete review. Review workflow-changing pull requests by hand.

The organization is on GitHub Team, which does not support organization-level required workflows. Each active code repository therefore needs a caller workflow that runs on `pull_request` events (`opened`, `synchronize`, `ready_for_review`, `reopened`) and calls this reusable workflow. It must pass only the review secret:

```yaml
name: Claude review

on:
  pull_request:
    types: [opened, synchronize, ready_for_review, reopened]

permissions:
  contents: read
  pull-requests: read
  issues: read
  id-token: write

jobs:
  review:
    uses: forjalabs-llc/.github/.github/workflows/claude-review.yml@main
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
```

The current target set is `mequeda`, `automation-starter`, `appstore-linear-sync`, `nexo`, `forjalabs-web`, `PediaInfo`, `fl-drive-in-spanish`, `cleaner`, `shopify`, `duousa`, `forjalabs-tienda`, `nexomcp`, and `forjalabs-campana`. Exclude archived repositories, the `forja-rescate-2026-12` recovery snapshot, and the historical `mequeda-legal` redirects.

The organization must provide `CLAUDE_CODE_OAUTH_TOKEN` as an Actions secret to the target repositories and as a Dependabot secret for dependency-update PRs. Actions billing must be enabled. Dependabot is explicitly allowed by the shared workflow. GitHub withholds secrets from fork PRs, so this required review will fail closed for those PRs rather than claim they were reviewed. Pinning the caller to `@main` lets reviewed updates in this repository propagate to all callers. After at least one successful run, add the exact resulting Claude status check to the organization ruleset for the default branches.
