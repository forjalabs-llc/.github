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

`.github/workflows/claude-review.yml` is the shared pull-request review workflow. It runs in a fresh Actions job for each PR update, cancels stale reviews, and requires Claude's complete summary to name the exact head commit. It reviews code and applicable `CLAUDE.md` instructions; it does not replace each project's tests or build checks.

An organization owner must add this file as a required workflow in an organization ruleset targeting the default branches of active code repositories. The current target set is `mequeda`, `automation-starter`, `appstore-linear-sync`, `nexo`, `forjalabs-web`, `PediaInfo`, `fl-drive-in-spanish`, `cleaner`, `shopify`, `duousa`, `forjalabs-tienda`, `nexomcp`, and `forjalabs-campana`. Exclude this shared configuration repository, archived repositories, the `forja-rescate-2026-12` recovery snapshot, and the historical `mequeda-legal` redirects.

The organization must provide `CLAUDE_CODE_OAUTH_TOKEN` as an Actions secret to the target repositories and as a Dependabot secret for dependency-update PRs. Actions billing must be enabled. Dependabot is explicitly allowed by the workflow; fork PRs without the secret cannot be reviewed by this workflow.
