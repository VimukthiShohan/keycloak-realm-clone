---
title: "A Keycloak realm import that succeeds can still be broken: 7 bugs fixed in keycloak-realm-clone 2.0"
published: false
tags: keycloak, sso, devops, nodejs
---

In my [previous post](https://dev.to/vimukthishohanjay/how-to-clone-a-keycloak-realm-on-the-same-instance-fixing-duplicate-key-value-violates-unique-25ja)
I introduced `keycloak-realm-clone`, a small CLI that lets you re-import a Keycloak realm export on
the same instance without hitting `duplicate key value violates unique constraint`.

It got realms past the import error. Then someone opened an issue: after importing the clone, a
default role with the **old** realm name showed up in the new realm.

That sent me through the rest of the output, and I found six more bugs. Most of them had the same
nasty property: the import succeeded, and something was wrong afterwards. Version 2.0 fixes all
seven.

## The big one: not every UUID is yours to change

Version 1 had a simple rule: if a value looks like a UUID, replace it. But a realm export also holds
UUIDs that belong to *other* systems:

| Field | What it really is |
| --- | --- |
| `identityProviders[].config.tenantId` | Your Microsoft Entra tenant |
| `users[].federatedIdentities[].userId` | The user's ID at the external provider |
| `users[].attributes.*` | Anything, such as an LDAP ID |
| A mapper's `claim.value` | A constant your app expects |

Replace the tenant ID and Microsoft login breaks. Replace a federated user ID and that account is no
longer linked. Neither gives you an error at import.

Version 2.0 first collects the IDs the export itself defines (values under `id`, `_id` and
`internalId`), then replaces only those and the references to them. Everything else stays as it was.

**This is the breaking change behind the major version.** If you relied on the old rule for
UUID-shaped values, it is one flag away:

```bash
npx keycloak-realm-clone realm-export.json myrealm-dev --rewrite-all-uuids
```

In the library, pass `rewriteAllUuids: true`.

## IDs that were missed

The opposite problem existed too: some IDs should have changed and didn't.

**IDs inside longer strings.** Fine-grained admin permissions use names like
`client.resource.<client-id>`. The tool only matched values that were *exactly* a UUID, so these
still pointed at the original realm's client. They now follow the new ID.

**IDs that aren't UUIDs.** If a realm was first created from hand-written JSON, it can have IDs like
`"id": "my-role"`. Version 1 kept them, so the import failed with the very error the tool exists to
prevent. They now get fresh UUIDs, and the CLI lists them:

```
Non-UUID IDs replaced with fresh UUIDs (check config values that reference them):
  - my-role
```

That list is there for a reason. References in the usual ID fields are updated, but one buried in a
`config` or `attributes` value is not, so check those by hand.

## The old realm name kept leaking through

**The default role.** Keycloak gives every realm a `default-roles-<realm>` role. The tool renamed the
role but not the references to it in groups, users and composite roles, so the import created a stray
role with the old name. Every reference is now renamed. Thanks to kikkauz for
[reporting this one](https://github.com/VimukthiShohan/keycloak-realm-clone/issues/2).

**Admin console and logout URLs.** The tool rewrote `/realms/<old>/` paths but missed
`/admin/<old>/console/`, `rootUrl` and `post.logout.redirect.uris`. The clone's own admin console
client was left with redirect URIs for the original realm. All of these now point at the new realm.

**Display names.** My favourite of the seven. Clone a realm called `dev` to `prod`, and the login page
title "Developer Portal" became:

```
prodeloper Portal
```

The realm name is now replaced only when it stands as a whole word.

## A warning that wasn't complete

The tool warns you when plaintext secrets remain in the output file. It didn't know about
`keystorePassword` and `keyPassword`, which Java keystore key providers use, so you could get no
warning while a password sat in the file. Both are now reported.

## How I tested it

There are 45 automated tests, up from 22 in 1.1.0. But unit tests can't tell you whether Keycloak
accepts the result, so I also ran the whole path on a throwaway Keycloak 26.5:

1. Created a realm with a group that holds the default role, and a client with its own post-logout
   redirect URI.
2. Exported it, cloned it, and imported the clone next to the original.
3. Checked that the roles had the new name and the old one was gone.
4. Signed in to the clone's admin console client, then signed out. The new realm's logout URL was
   accepted, and the old realm's was rejected.

As a control, I imported the same export with only the realm name changed. It failed with
`Duplicate resource error`, as expected.

This was a small test realm. If your export does something unusual, preview the changes first with
`--dry-run`.

## Upgrading

`npx` picks up the latest version when you ask for it:

```bash
npx keycloak-realm-clone@latest realm-export.json myrealm-dev
```

If the package is in your `package.json` as `^1.x`, you stay on version 1 until you upgrade:

```bash
npm install keycloak-realm-clone@latest
```

If you already cloned a realm with version 1, these are worth a look in the clone:

- **Realm roles:** is there a leftover `default-roles-<old-realm>`?
- **Identity providers:** is the tenant ID still correct?
- **Users:** are external accounts still linked, and are ID-like attributes unchanged?
- **Clients → `security-admin-console`:** do the redirect URIs use the new realm name?
- **Realm settings:** does the display name read correctly?

Version 2 won't repair a realm you've already imported. Fix those values by hand, or clone again from
the original export.

The code, full README and
[release notes](https://github.com/VimukthiShohan/keycloak-realm-clone/releases/tag/v2.0.0) are on
[GitHub](https://github.com/VimukthiShohan/keycloak-realm-clone). If a clone comes out wrong, please
open an issue with a redacted excerpt. That's how this release started.
