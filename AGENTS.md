# AGENTS.md

This file provides shared guidance to AI coding agents when working with code in this repository.

## Project Overview

A dependency-free Node.js CLI and library that clones Keycloak realm exports so they can be
re-imported as a new realm **on the same Keycloak instance**. A raw re-import fails with UUID
collision errors (`duplicate key value violates unique constraint`) because every internal ID in
the export already exists in the database — see
[keycloak/keycloak#24770](https://github.com/keycloak/keycloak/issues/24770). The tool rewrites
every ID the export defines (preserving relationships), renames the realm, and fixes realm-referencing fields so the
output imports cleanly.

## Repository Layout

```
bin/cli.js     ← CLI entry point (arg parsing, --help/--version/--dry-run, exit codes)
src/clone.js   ← library implementation: cloneRealm(realmJson, options)
index.js       ← package entry point, re-exports src/clone.js
test/          ← node:test suite (run via `npm test`)
README.md      ← user-facing docs: problem, usage, import walkthrough, troubleshooting
AGENTS.md      ← this file (canonical AI guidance; CLAUDE.md just points here)
CLAUDE.md      ← one-line pointer to AGENTS.md
```

Published as the `keycloak-realm-clone` npm package (`bin: keycloak-realm-clone`, no
dependencies). GitHub Actions CI runs `npm test` on push/PR. Verification is `npm test` plus
manual: run the CLI against a real realm export and import the output into Keycloak.

## Usage

```bash
# CLI
npx keycloak-realm-clone realm-export.json myrealm-dev
npx keycloak-realm-clone realm-export.json myrealm-dev --old-name myrealm -o out.json
npx keycloak-realm-clone realm-export.json myrealm-dev --dry-run
npx keycloak-realm-clone realm-export.json myrealm-dev --rewrite-all-uuids   # 1.1.0 rule for UUID-shaped values

# Library
const { cloneRealm } = require("keycloak-realm-clone");
const { realm, summary } = cloneRealm(exportJson, { newRealmName, oldRealmName, rewriteAllUuids });
```

Output is written to `<new-realm-name>-realm-export.json` by default (override with `-o/--output`).

## How src/clone.js Works (processing order matters)

`cloneRealm` runs these steps in order:

1. The input is deep-cloned (`cloneRealm` never mutates its argument); a fresh `Map` of old→new
   UUIDs is created per call.
2. The old realm `id` is captured and pre-mapped to a fresh UUID.
3. `renameRealm` — renames the realm, rewrites `displayName`/`displayNameHtml`,
   `default-roles-<realm>` role names, and client `redirectUris`/`baseUrl`/`adminUrl`/`rootUrl`/
   `attributes["post.logout.redirect.uris"]` (`/realms/<old>/` → `/realms/<new>/`,
   `/admin/<old>/console/` → `/admin/<new>/console/`).
4. `removeMaskedSecrets` — deletes masked values (`"**********"`) wherever found (client secrets,
   identity provider `clientSecret`, LDAP `bindCredential`, `smtpServer.password`). Keycloak
   regenerates client secrets on import; the others must be re-entered.
5. `collectIds` then `replaceUUIDs` — `collectIds` maps every non-empty string directly under
   `id` / `_id` / `internalId` to a fresh UUID, UUID-shaped or not, except storage ids
   (`f:<component>:<external>`) and a non-UUID `id` directly inside `owner`. It does not descend into a plain-object value
   under `config`, `attributes`, `configuration`, `smtpServer` or `localizationTexts` (arrays
   there are walked). `replaceUUIDs` replaces a value only if it is UUID-shaped and in the map,
   except values under keys in the `CONFIG_KEYS` skip list (see below). With `rewriteAllUuids`
   it first maps any unmapped UUID-shaped value (the 1.1.0 rule for UUID-shaped values; non-UUID
   ids are handled in step 7 in both modes). Consistency comes from the
   UUID map: the same old UUID always maps to the same new UUID, which is what preserves
   cross-references (role containers, service accounts, flow bindings). Export-defined IDs are
   also replaced where they appear inside longer strings (`client.resource.<id>`), except in
   values under `CONFIG_KEYS`; embedded UUIDs the export does not define are never touched, also
   with `rewriteAllUuids`.
6. The top-level realm `id` is set to the new UUID.
7. `fixKindRefs` then `fixIdRefs` — lookup only, neither allocates. `fixKindRefs` follows the
   id-or-name positions (authorization resource `owner.id`, policy `resources` / `scopes` /
   `policies`, `scopeMappings[].roles` — realm roles only) only when the value is the old id of
   an entity of the expected kind. `fixIdRefs` replaces mapped values under `id` / `_id` /
   `internalId`, `containerId` / `parentId` / `federationLink` and in
   `authenticationFlowBindingOverrides`, exact match first. Storage ids (user ids: at those
   positions and `owner.id` only) keep their shape; only a non-UUID component segment naming a
   component the export defines (`components.*[]`) follows. It does not descend
   into data maps, catches a `containerId` still equal to the old realm id, and returns the
   non-UUID ids it replaced at definitions.

`cloneRealm` returns `{ realm, summary }`, where `summary = { uuidsReplaced, nonUuidIds,
secretsRemoved, secretsRemaining, oldRealmName, newRealmName }`. `uuidsReplaced` is the map size
(non-UUID ids included); `nonUuidIds` lists the non-UUID ids replaced at definitions (document
order, each once, never the old realm id), the same in both modes. `secretsRemaining` lists paths of secret-like
fields (`secret`, `password`, `clientSecret`, `bindCredential`, `privateKey`, `secretData`,
`keystorePassword`, `keyPassword`) that still hold plaintext; `${vault.*}` references are not
reported.

## Invariants — do not break these

- **The `CONFIG_KEYS` skip list is load-bearing.** Keys like `clientId`, `alias`, `providerId`,
  `authenticator`, `protocolMapper`, `user.attribute`, `claim.name`, `user.session.note`,
  `serviceAccountClientId` hold *identifiers or config values that may look like UUIDs but must
  survive unchanged* — rewriting them breaks clients ("account", "admin-cli", etc.) and mappers.
  When adding UUID coverage, extend the skip list rather than narrowing it.
- **Only export-defined IDs are rewritten by default.** `collectIds` is the only allocator in
  default mode; `replaceUUIDs` allocates only with `rewriteAllUuids`. In `replaceUUIDs` a
  replacement needs both UUID shape and map membership — map membership alone never rewrites a
  value there.
- **Non-UUID ids are replaced by position, never by value.** Only `fixKindRefs` / `fixIdRefs`
  touch them, at the positions listed in step 7; hand-written exports use id = name, so replacing
  by value would rewrite role, client and user names.
- **Same-UUID-same-replacement.** All replacement must go through the UUID map. Generating an
  independent UUID for a repeated value severs the relationship it encodes.
- **Masked secrets are deleted, never rewritten.** Keycloak masks secrets as `**********` in
  exports; deleting the field is what triggers regeneration on import.
- **No dependencies.** The package must stay runnable with nothing but the Node.js standard
  library (`crypto.randomUUID`, `fs`). `engines.node` in `package.json` gates the minimum version.

## Known Quirks / Gotchas

- `renameRealm` escapes the old realm name (regex metacharacters are safe) and matches it in
  `displayName`/`displayNameHtml` only as a whole word, case-insensitively: letters, marks, digits
  (Unicode), `_` and `-` count as word characters, so `Developer` and `dev-team` survive a `dev`
  rename.
- README examples use a generic `myrealm` name; treat any specific counts (UUIDs replaced, etc.)
  as illustrative, not as current state.

## After-Import Checklist (manual, per README)

1. Import the generated JSON via Admin Console → Add Realm → Select file.
2. Regenerate/copy client secrets for confidential clients and update consuming apps.
3. Re-enter identity provider secrets, LDAP bind credentials and the SMTP password where the tool
   removed a masked value.
4. Verify redirect URIs, authentication flows, and the other SMTP settings.

Automated verification: `npm test` runs the `node:test` suite; CI runs it on every push/PR.

## Commit Convention

Concise, imperative, lowercase subject lines describing the change (matching the existing history:
`update default realm names in Keycloak cloning script`). Single `main` branch, no
commitlint/husky tooling in this repo.

Merging a PR that changes `version` in `package.json` starts a release: `.github/workflows/release.yml`
stages it on npm, waits for a maintainer to approve it on npmjs.com, then tags and creates the GitHub
release. Prepare that PR with `/release`; announce the release with `/post-release`.

Types: feat, fix, docs, refactor, test, chore, perf, ci. Branch patterns:`feat/`, `fix/`, `hotfix/`, `docs/`, `chore/`, `refactor/`.

**Commit generation rules (Claude Code):**

- Commits are made with `/flow:commit`, which applies the saved house style; `/flow:execute` commits once per task after its review.
- Never add AI attribution to commit messages, PR descriptions, issues or releases.
  This includes `Co-Authored-By: Claude` and "Generated with" lines.
- Keep the subject line ≤ **100** characters, with a blank line before any body; wrap body lines at 100 too.

## Delegation

The higher your tier, the more you delegate. Push the work down, keep your own context for judgment. Brief every child: the context, t
he why, what done looks like. It starts blank and inherits nothing.

| Model    | Best for             | Delegate?        | Effort |
| -------- | -------------------- | ---------------- | ------ |
| Haiku    | bulk mechanical      | never            | low    |
| Sonnet   | scoped research      | when it helps    | medium |
| Opus 4.8 | multi-step reasoning | on clear benefit | high   |
| Opus 4.8 | judgment, taste      | by default       | xhigh  |

Opus 4.8 is the top delegable tier: high for multi-step execution, xhigh reserved for the judgment calls.

## Escalation

The parent doesn't have to be the top model. A Sonnet parent spawns an Opus 4.8 child for the one hard call. The child answers and ret
urns. Work above your tier? Return it, don't burn tokens on it.

## Response Style

Draw it, don't narrate it. Lead with the answer. Prefer the tightest exact form: compare ⇒ table ·
hierarchy ⇒ indented tree · short flow ⇒ `A → B → C` (one line max, else numbered steps) · decision ⇒
`if X → P · else → Q` · one fact ⇒ one line. Cut filler ("just", "basically", hedging, pleasantries);
never restate the question; keep every identifier/path/number/command exact — compression never costs
precision. Drop to prose only for security warnings, irreversible-action confirmations, genuinely
complex trade-off discussion, or when the user asks you to expand.
