const crypto = require("crypto");

const MASKED_SECRET = "**********";
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const UUID_IN_STRING_RE = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g;

// Keys whose values are identifiers/config that may look like UUIDs but must survive unchanged.
const CONFIG_KEYS = new Set([
  "user.attribute",
  "claim.name",
  "user.session.note",
  "clientId",
  "serviceAccountClientId",
  "authenticator",
  "protocolMapper",
  "providerId",
  "alias",
]);

const isUUID = (v) => typeof v === "string" && UUID_RE.test(v);
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const removeMaskedSecrets = (obj, pathStr, removed) => {
  if (Array.isArray(obj)) {
    for (let i = obj.length - 1; i >= 0; i--) {
      if (obj[i] === MASKED_SECRET) {
        obj.splice(i, 1);
        removed.push(`${pathStr}[${i}]`);
      } else removeMaskedSecrets(obj[i], `${pathStr}[${i}]`, removed);
    }
  } else if (obj && typeof obj === "object") {
    for (const key of Object.keys(obj)) {
      const childPath = pathStr ? `${pathStr}.${key}` : key;
      if (obj[key] === MASKED_SECRET) {
        delete obj[key];
        removed.push(childPath);
      } else if (Array.isArray(obj[key]) && obj[key].length === 1 && obj[key][0] === MASKED_SECRET) {
        // Keycloak component config values are single-element arrays
        delete obj[key];
        removed.push(childPath);
      } else removeMaskedSecrets(obj[key], childPath, removed);
    }
  }
};

const SECRET_KEYS = new Set([
  "secret",
  "password",
  "clientSecret",
  "bindCredential",
  "privateKey",
  "secretData",
  "keystorePassword",
  "keyPassword",
]);

// Finds secret-like fields that still hold a non-empty plaintext value (not masked, not a
// ${vault.*} reference).
const findPlainSecrets = (obj, pathStr, found) => {
  if (Array.isArray(obj)) obj.forEach((v, i) => findPlainSecrets(v, `${pathStr}[${i}]`, found));
  else if (obj && typeof obj === "object") {
    for (const [key, val] of Object.entries(obj)) {
      const childPath = pathStr ? `${pathStr}.${key}` : key;
      const scalar = Array.isArray(val) && val.length === 1 ? val[0] : val;
      const isPlain = typeof scalar === "string" && scalar !== "" && !scalar.startsWith("${vault.");
      if (SECRET_KEYS.has(key) && isPlain) found.push(childPath);
      else findPlainSecrets(val, childPath, found);
    }
  }
};

const ID_KEYS = new Set(["id", "_id", "internalId"]);
// Caller-owned data maps: an "id" key inside one is not a row ID.
const DATA_MAP_KEYS = new Set(["config", "attributes", "configuration", "smtpServer", "localizationTexts"]);

const REF_KEYS = new Set(["containerId", "parentId", "federationLink"]);
const STORAGE_ID_RE = /^f:([^:]+):/;
const isStorageId = (v) => typeof v === "string" && STORAGE_ID_RE.test(v);
const arr = (v) => (Array.isArray(v) ? v : []);

// A storage id (a user id) keeps its shape: only a non-UUID component segment naming a component
// the export defines follows the map (a UUID-shaped one was already handled by replaceUUIDs).
const followStorage = (v, uuidMap, components) =>
  v.replace(STORAGE_ID_RE, (m, c) => (!isUUID(c) && components.has(c) && uuidMap.has(c) ? `f:${uuidMap.get(c)}:` : m));
// An id-or-name value follows only when it is the old id of an entity of the expected kind.
const follow = (v, uuidMap, kind) => (kind.has(v) && uuidMap.has(v) ? uuidMap.get(v) : v);

// An id definition: a non-empty string under ID_KEYS. Storage ids and a non-UUID owner.id
// (a username or id, resolved by kind) are references, not definitions.
const isIdDef = (key, val, parentKey) =>
  ID_KEYS.has(key) &&
  typeof val === "string" &&
  val !== "" &&
  !STORAGE_ID_RE.test(val) &&
  (isUUID(val) || !(key === "id" && parentKey === "owner"));

// Maps every ID the export defines (UUID-shaped or not) to a fresh UUID.
const collectIds = (obj, uuidMap, parentKey) => {
  if (Array.isArray(obj)) obj.forEach((item) => collectIds(item, uuidMap));
  else if (obj && typeof obj === "object") {
    for (const [key, val] of Object.entries(obj)) {
      if (isIdDef(key, val, parentKey)) {
        if (!uuidMap.has(val)) uuidMap.set(val, crypto.randomUUID());
      } else if (!(DATA_MAP_KEYS.has(key) && !Array.isArray(val))) collectIds(val, uuidMap, key);
    }
  }
};

// Replaces UUID-shaped values found in the map; rewriteAll first maps any UUID-shaped value (1.1.0).
// UUIDs inside longer strings are replaced only if export-defined (`known`), never under CONFIG_KEYS.
const replaceUUIDs = (obj, uuidMap, rewriteAll, known, underConfig = false) => {
  const swap = (v, inConfig) => {
    if (typeof v === "string" && !isUUID(v) && !inConfig) {
      return v.replace(UUID_IN_STRING_RE, (m) => known.get(m) || m);
    }
    if (!isUUID(v)) return v;
    if (rewriteAll && !uuidMap.has(v)) uuidMap.set(v, crypto.randomUUID());
    return uuidMap.has(v) ? uuidMap.get(v) : v;
  };
  if (Array.isArray(obj)) {
    obj.forEach((item, i) => {
      if (typeof item === "string") obj[i] = swap(item, underConfig);
      else replaceUUIDs(item, uuidMap, rewriteAll, known, underConfig);
    });
  } else if (obj && typeof obj === "object") {
    for (const key of Object.keys(obj)) {
      if (typeof obj[key] === "object") replaceUUIDs(obj[key], uuidMap, rewriteAll, known, CONFIG_KEYS.has(key));
      else if (!CONFIG_KEYS.has(key)) obj[key] = swap(obj[key], false);
    }
  }
};

// Lookup only: rewrites definitions and pure id references the map holds (non-UUID ids, the old
// realm id). Returns the non-UUID ids replaced at definitions, in document order, each once.
const fixIdRefs = (obj, uuidMap, components, replaced = new Set(), parentKey) => {
  if (Array.isArray(obj)) obj.forEach((item) => fixIdRefs(item, uuidMap, components, replaced));
  else if (obj && typeof obj === "object") {
    for (const [key, val] of Object.entries(obj)) {
      const def = isIdDef(key, val, parentKey);
      const ref = REF_KEYS.has(key) || parentKey === "authenticationFlowBindingOverrides";
      if ((def || ref) && uuidMap.has(val)) {
        obj[key] = uuidMap.get(val);
        if (def && !isUUID(val)) replaced.add(val); // Set keeps first-insertion (document) order
      } else if ((ref || ID_KEYS.has(key)) && isStorageId(val)) obj[key] = followStorage(val, uuidMap, components);
      else if (!(DATA_MAP_KEYS.has(key) && !Array.isArray(val))) fixIdRefs(val, uuidMap, components, replaced, key);
    }
  }
  return replaced;
};

// Id-or-name positions (spec §4.2): a value follows only when it is the old id of an entity of the
// expected kind. Runs before fixIdRefs, so the kind sets still hold the old non-UUID ids.
// ponytail: only positions verified on Keycloak 26.5.7 are followed, not the JSON-string forms in
// policy config; add a position when Keycloak resolves another one by id.
const fixKindRefs = (realm, uuidMap, components) => {
  const ids = (list, key = "id") => new Set(list.map((e) => e?.[key]));
  const followAll = (list, kind) => list.map((v) => follow(v, uuidMap, kind));
  const users = ids([...arr(realm.users), ...arr(realm.federatedUsers)]);
  const roles = ids(arr(realm.roles?.realm)); // Keycloak resolves only realm roles by id here
  for (const m of arr(realm.scopeMappings)) if (Array.isArray(m?.roles)) m.roles = followAll(m.roles, roles);
  for (const client of arr(realm.clients)) {
    const az = client?.authorizationSettings;
    if (!az) continue;
    const kinds = {
      resources: ids(arr(az.resources), "_id"),
      scopes: ids(arr(az.scopes)),
      policies: ids(arr(az.policies)),
    };
    for (const r of arr(az.resources)) {
      const o = r?.owner?.id;
      if (typeof o !== "string") continue;
      if (isStorageId(o)) r.owner.id = followStorage(o, uuidMap, components);
      else if ((users.has(o) || o === client.id) && uuidMap.has(o)) r.owner.id = uuidMap.get(o);
    }
    for (const p of arr(az.policies)) {
      for (const k in kinds) if (Array.isArray(p?.[k])) p[k] = followAll(p[k], kinds[k]);
    }
  }
};

// Exact-match rename; the quoted form also covers JSON-encoded strings (policy config.roles).
const renameStrings = (obj, from, to) => {
  if (!obj || typeof obj !== "object") return;
  for (const key of Object.keys(obj)) {
    const value = obj[key];
    if (value === from) obj[key] = to;
    else if (typeof value === "string") obj[key] = value.split(`"${from}"`).join(`"${to}"`);
    else renameStrings(value, from, to);
  }
};

const renameRealm = (realm, oldName, newName) => {
  realm.realm = newName;
  const namePattern = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_-])${escapeRegExp(oldName)}(?![\\p{L}\\p{M}\\p{N}_-])`, "giu");
  for (const field of ["displayName", "displayNameHtml"]) {
    if (typeof realm[field] === "string") realm[field] = realm[field].replace(namePattern, () => newName);
  }
  renameStrings(realm, `default-roles-${oldName.toLowerCase()}`, `default-roles-${newName.toLowerCase()}`);
  if (Array.isArray(realm.clients)) {
    const pairs = [
      [`/realms/${oldName}/`, `/realms/${newName}/`],
      [`/admin/${oldName}/console/`, `/admin/${newName}/console/`],
    ];
    const rewrite = (s) => pairs.reduce((acc, [from, to]) => acc.split(from).join(to), s);
    for (const client of realm.clients) {
      if (Array.isArray(client.redirectUris)) {
        client.redirectUris = client.redirectUris.map(rewrite);
      }
      for (const field of ["baseUrl", "adminUrl", "rootUrl"]) {
        if (typeof client[field] === "string") client[field] = rewrite(client[field]);
      }
      const attrs = client.attributes;
      if (attrs && typeof attrs["post.logout.redirect.uris"] === "string") {
        attrs["post.logout.redirect.uris"] = rewrite(attrs["post.logout.redirect.uris"]);
      }
    }
  }
};

const cloneRealm = (realmJson, { newRealmName, oldRealmName, rewriteAllUuids = false } = {}) => {
  if (!newRealmName) throw new Error("newRealmName is required");
  if (!realmJson || typeof realmJson !== "object" || !realmJson.realm || !realmJson.id) {
    throw new Error(
      'Input does not look like a Keycloak realm export (missing "realm" or "id")\n' +
        "Hint: export one realm to a single file, users included: " +
        'kc.sh export --file <file> --realm <name> (files from "kc.sh export --dir" are not supported)'
    );
  }
  const realm = JSON.parse(JSON.stringify(realmJson));
  const oldName = oldRealmName || realm.realm;
  const oldRealmId = realm.id;
  const uuidMap = new Map();
  uuidMap.set(oldRealmId, crypto.randomUUID());
  const secretsRemoved = [];

  renameRealm(realm, oldName, newRealmName);
  removeMaskedSecrets(realm, "", secretsRemoved);
  collectIds(realm, uuidMap);
  const known = new Map(uuidMap); // export-defined IDs only, before rewrite-all allocates
  replaceUUIDs(realm, uuidMap, rewriteAllUuids, known);
  realm.id = uuidMap.get(oldRealmId);
  // read before fixIdRefs rewrites them; non-UUID component ids are still the old ones here
  const components = new Set(Object.values(realm.components ?? {}).flatMap(arr).map((c) => c?.id));
  fixKindRefs(realm, uuidMap, components);
  const nonUuidIds = [...fixIdRefs(realm, uuidMap, components)].filter((v) => v !== oldRealmId);
  const secretsRemaining = [];
  findPlainSecrets(realm, "", secretsRemaining);

  return {
    realm,
    summary: {
      uuidsReplaced: uuidMap.size,
      nonUuidIds,
      secretsRemoved,
      secretsRemaining,
      oldRealmName: oldName,
      newRealmName,
    },
  };
};

module.exports = { cloneRealm };
