# keycloak-realm-clone

[![CI](https://github.com/VimukthiShohan/keycloak-realm-clone/actions/workflows/ci.yml/badge.svg)](https://github.com/VimukthiShohan/keycloak-realm-clone/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/keycloak-realm-clone)](https://www.npmjs.com/package/keycloak-realm-clone)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Clone a Keycloak realm export so it can be re-imported as a **new realm on the same Keycloak
instance**.

## The problem

Export a realm, rename it in the Admin Console import dialog, and try to import it back into the
same instance — it fails:

```
ERROR: duplicate key value violates unique constraint "constraint_a"
Detail: Key (id)=(51e1a26d-c24f-4454-9a34-708f1fc14917) already exists.
```

Every internal ID in a realm export (realm ID, role IDs, client IDs, user IDs, component IDs,
flow IDs...) is a UUID baked in at export time. Renaming the realm doesn't touch any of them, so
importing the export a second time collides with rows that already exist in the database. This is
a known Keycloak limitation — see [keycloak/keycloak#24770](https://github.com/keycloak/keycloak/issues/24770).

`keycloak-realm-clone` rewrites every internal ID the export defines (consistently, so relationships
are preserved), renames the realm, fixes realm-referencing fields, and clears masked secrets so the
result imports cleanly as a brand-new realm.

## Quick start

Export the realm to a single file, users included, then clone it:

```bash
kc.sh export --file realm-export.json --realm myrealm
npx keycloak-realm-clone realm-export.json myrealm-dev
```

See Keycloak's [import and export guide](https://www.keycloak.org/server/importExport) for the
export options.

The second command reads `realm-export.json`, clones it as realm `myrealm-dev`, and writes
`myrealm-dev-realm-export.json` in the current directory.

## Options

```
Usage: keycloak-realm-clone <export.json> <new-realm-name> [options]

Options:
  -o, --output <file>   Output path (default: <new-realm-name>-realm-export.json)
  --old-name <name>     Override auto-detected source realm name
  --dry-run             Print change summary, write nothing
  --rewrite-all-uuids   Rewrite every UUID-shaped value, not only Keycloak IDs
  -h, --help            Show this help
  -v, --version         Show version
```

| Option | Description |
| --- | --- |
| `<export.json>` | Path to the realm export to clone (required) |
| `<new-realm-name>` | Name for the cloned realm (required) |
| `-o, --output <file>` | Output path. Defaults to `<new-realm-name>-realm-export.json` |
| `--old-name <name>` | Override the source realm name auto-detected from the export's `realm` field |
| `--dry-run` | Print the change summary without writing an output file |
| `--rewrite-all-uuids` | Rewrite every UUID-shaped value (the 1.1.0 rule for UUID-shaped values), not only the IDs the export defines. Non-UUID IDs are replaced in both modes |
| `-h, --help` | Show usage |
| `-v, --version` | Show installed version |

Exit codes: `0` success, `1` usage error, `2` processing error. The tool refuses to overwrite the
input file.

## What gets updated

- Realm ID and name, `displayName` / `displayNameHtml`, `default-roles-<realm>` role names
- All role IDs, container references, client IDs (internal UUIDs), user IDs, service account
  references, protocol mapper IDs, component IDs, authentication flow IDs — every UUID the export
  defines as an ID, and every exact reference to it, remapped consistently
- Non-UUID IDs (hand-written exports, e.g. `"id": "my-role"`) get fresh UUIDs too; their
  references follow at ID positions (`containerId`, `parentId`, `federationLink`, flow binding
  overrides, authorization `owner` / policy `resources` / `scopes` / `policies`, `scopeMappings`
  realm roles, the component part of `f:<component>:<external>` storage IDs) and are listed in the
  output
- Client `redirectUris`, `baseUrl`, `adminUrl`, `rootUrl`, `post.logout.redirect.uris`
  (`/realms/<old>/` → `/realms/<new>/`, `/admin/<old>/console/` → `/admin/<new>/console/`)
- Masked client secrets, identity provider `clientSecret`, LDAP `bindCredential`, and SMTP
  `smtpServer.password` values (`**********`) are deleted. Keycloak regenerates client secrets on
  import; the others must be re-entered

## What's preserved

- Client identifiers (`clientId` values like `account`, `admin-cli`, or your own clients)
- Provider IDs, authenticator names, protocol mapper types, and other configuration values that
  happen to look like UUIDs
- User attributes and claim names
- By default, UUID-shaped values owned by other systems — identity provider tenant IDs, federated
  user IDs, user attribute values, claim values — unless they equal an ID the export defines
- Descriptions and display names that aren't realm-specific

## Requires manual action after import

- **Secrets**: masked client secrets, IdP secrets, LDAP bind credentials, and the SMTP password are
  cleared by the tool — copy the freshly generated client secrets from the Admin Console and update
  any consuming apps; re-enter the others by hand
- **SMTP settings**: masked secrets under `smtpServer` are removed (`password`, and
  `authTokenClientSecret` when SMTP uses OAuth) — review the rest before relying on email
- **Theme settings**: may need realm-specific adjustments

## Import walkthrough

1. In the Keycloak Admin Console, go to **Add realm**.
2. Choose **Select file**, upload the generated `myrealm-dev-realm-export.json`, and click **Create**.
3. For each confidential client, open the **Credentials** tab, copy the new secret, and update
   your applications.
4. If the realm uses an identity provider or LDAP/Kerberos user federation, re-enter the cleared
   secret / bind credential. If the tool listed `smtpServer.password` as removed, re-enter the SMTP
   password.
5. Verify redirect URIs, authentication flows, and the other SMTP settings.

## How it works

1. The old realm ID is captured and pre-mapped to a fresh UUID in an old→new UUID map.
2. The realm is renamed: `realm`, `displayName`/`displayNameHtml`, `default-roles-<realm>` names,
   and client `redirectUris`/`baseUrl`/`adminUrl`/`rootUrl`/`post.logout.redirect.uris` are
   rewritten from the old to the new realm name (`/realms/<old>/` and `/admin/<old>/console/`).
3. Masked secrets (`**********`) are deleted wherever they appear — client secrets, identity
   provider secrets, LDAP bind credentials, the SMTP password.
4. Every non-empty string directly under an `id`, `_id` or `internalId` key (outside `config`,
   `attributes` and other data maps) is collected into the map, UUID-shaped or not; then only the
   UUID-shaped values, wherever
   they appear, are replaced via the map — except values under a small set of config keys
   (`clientId`, `alias`, `providerId`, `authenticator`, `protocolMapper`, `user.attribute`,
   `claim.name`, `user.session.note`, `serviceAccountClientId`) that hold identifiers or
   configuration which may look like a UUID but must survive unchanged. The same
   old UUID always maps to the same new UUID, which is what preserves cross-references (role
   containers, service accounts, flow bindings). `--rewrite-all-uuids` (`rewriteAllUuids: true`)
   restores the 1.1.0 rule for UUID-shaped values: every UUID-shaped string is replaced, with the
   same config-key exception. Non-UUID IDs are handled in step 5 in both modes. Export-defined IDs are also replaced where they appear inside longer strings
   (`client.resource.<id>`), except in values under those config keys; embedded UUIDs the export
   does not define are never touched, also with `--rewrite-all-uuids`.
5. A final lookup-only pass replaces what is left by position: non-UUID IDs at their definitions,
   ID references (`containerId`, `parentId`, `federationLink`, flow binding overrides, the
   component part of storage IDs), and ID-or-name positions (authorization `owner.id`, policy
   `resources` / `scopes` / `policies`, `scopeMappings` realm roles) only when the value is the
   old ID of an entity of the expected kind. It also fixes any `containerId` still pointing at the
   old realm ID.

## Library usage

```js
const { cloneRealm } = require("keycloak-realm-clone");
const exportJson = require("./realm-export.json");

const { realm, summary } = cloneRealm(exportJson, {
  newRealmName: "myrealm-dev",
  oldRealmName: "myrealm", // optional — defaults to exportJson.realm
  rewriteAllUuids: false, // optional — true rewrites every UUID-shaped value (1.1.0 rule for UUIDs)
});

// summary = {
//   uuidsReplaced: 133,
//   nonUuidIds: ["my-role"],
//   secretsRemoved: ["clients[2].secret", "identityProviders[0].config.clientSecret"],
//   secretsRemaining: ["components.org.keycloak.keys.KeyProvider[0].config.privateKey"],
//   oldRealmName: "myrealm",
//   newRealmName: "myrealm-dev",
// }
```

`cloneRealm` does not mutate its input; it returns a new realm object plus a summary of the
changes made.

## Troubleshooting

**Still seeing a UUID collision error on import?** Make sure you're importing the generated
output file, not the original export, and that the target instance doesn't already contain a
realm reusing one of the same names/IDs. If you find a value that wasn't rewritten, please open an
issue with a redacted excerpt.

**`Input does not look like a Keycloak realm export (missing "realm" or "id")`.** The input is
probably a users file from a directory export. With the default `--users different_files`,
`kc.sh export --dir <dir>` writes the realm to `<realm>-realm.json` and its users to separate
`<realm>-users-N.json` files (50 users per file). Those have no realm `id` and are rejected;
cloning only `<realm>-realm.json` gives a clone with no users. Get everything in one file instead:

- `kc.sh export --file <file> --realm <name>`, or
- `kc.sh export --dir <dir> --realm <name> --users realm_file`, which puts the users into
  `<realm>-realm.json`; clone that file.

Above 50000 users Keycloak recommends exporting to a directory. This tool reads one file, so users
split over several files are not supported.

**A client stopped working after import.** Check whether its `clientId` changed — it shouldn't:
`clientId` is in the preserved-values list. A UUID-shaped value that is not an ID the export
defines is kept unchanged by default; if you ran with `--rewrite-all-uuids`, try without it.

**The output lists "Non-UUID IDs replaced with fresh UUIDs".** IDs that are not UUIDs (e.g.
`"id": "my-role"`) are replaced too, in both modes (also in `summary.nonUuidIds`), and references
at ID positions follow. Known limits: a listed ID referenced anywhere else keeps its old value
and dangles — inside `config` / `attributes` maps (including the JSON-string `config.resources` /
`config.scopes` / `config.applyPolicies` of authorization policies, where the import fails with
`Resource with id or name […] does not exist`) or embedded in a longer string; fix those by hand.
Name-only role lists, organization references (`organizationId`, `config["kc.org"]`), numeric
or empty IDs, and storage IDs whose component the export does not define are left as they are.

## Read more

- Blog post: [How to clone a Keycloak realm on the same instance (fixing "duplicate key value violates unique constraint")](https://dev.to/vimukthishohanjay/how-to-clone-a-keycloak-realm-on-the-same-instance-fixing-duplicate-key-value-violates-unique-25ja)
- Upstream issue: [keycloak/keycloak#24770](https://github.com/keycloak/keycloak/issues/24770)

## License

[MIT](LICENSE)
