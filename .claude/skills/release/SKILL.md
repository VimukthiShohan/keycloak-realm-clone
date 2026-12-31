---
name: release
description: Prepare a release - pick the version, write the release notes, open the version PR that starts the release on merge. Use when the user wants to release or publish to npm.
argument-hint: "[version]"
---

# Release

The user has ADHD: lead with their next action, one idea per line, short lines.

The user gives two approvals: they merge the version PR, then approve the staged package on
npmjs.com with 2FA. `.github/workflows/release.yml` does the rest: it stages the package on merge,
and creates the tag and GitHub release once the version is live. A published version number can
never be reused, so both approvals are theirs alone.

## 1. Check there is something to release
Be on an up-to-date, clean `main` with green CI. Read every PR and commit since the newest tag.
Nothing that changes the published package (`files` in `package.json`) → say so and end.

## 2. Pick the version
Use the given version, else:
- Same input gives different default output, or an option or summary field is removed → major.
- New option or summary field → minor.
- Bug fix or wording → patch.

A bug fix that changes default output is a close call between major and the rest: ask, with your
recommendation first. Otherwise choose, and give the reason in one line.

## 3. Write the notes
Match the newest GitHub release that has a feature or fix list. Breaking change first, with how to
get the old behaviour back. Describe only tests that really ran. End with the compare link.

## 4. Open the PR
Branch `chore/release-<version>`; the only change is `version` in `package.json`; commit
`chore(release): <version>`. Run `npm test`. The PR description has the notes between these exact
marker lines. The Action copies them into the GitHub release, and stops before npm if they are missing:

```
<!-- release-notes -->
...notes...
<!-- /release-notes -->
```

## 5. Hand over
Give the PR link, the version with its reason, and their two steps:
1. Merge the PR when CI is green.
2. On npmjs.com, open the **Staged Packages** tab and approve the version. The Action waits up to 5
   hours for this.

## 6. After the approval
Done when the Release run is green, npm serves the version (it can take a few minutes) and the
GitHub release has the notes. Install it fresh from npm and clone a small sample realm with it.
Then suggest `/post-release`.

If the run fails, read its log. `ENEEDAUTH` means the Trusted Publisher settings on npmjs.com do
not match. A `release` job that timed out means the approval came late.
Fix the cause, then re-run the failed job.
