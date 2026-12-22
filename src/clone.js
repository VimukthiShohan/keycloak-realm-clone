const crypto = require("crypto");

const MASKED_SECRET = "**********";
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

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

const replaceUUIDs = (obj, uuidMap) => {
  if (Array.isArray(obj)) {
    obj.forEach((item, i) => {
      if (isUUID(item)) {
        if (!uuidMap.has(item)) uuidMap.set(item, crypto.randomUUID());
        obj[i] = uuidMap.get(item);
      } else replaceUUIDs(item, uuidMap);
    });
  } else if (obj && typeof obj === "object") {
    for (const key of Object.keys(obj)) {
      if (typeof obj[key] === "object") replaceUUIDs(obj[key], uuidMap);
      else if (!CONFIG_KEYS.has(key) && isUUID(obj[key])) {
        if (!uuidMap.has(obj[key])) uuidMap.set(obj[key], crypto.randomUUID());
        obj[key] = uuidMap.get(obj[key]);
      }
    }
  }
};

const fixContainerIds = (obj, oldRealmId, newRealmId) => {
  if (Array.isArray(obj)) obj.forEach((item) => fixContainerIds(item, oldRealmId, newRealmId));
  else if (obj && typeof obj === "object") {
    for (const key of Object.keys(obj)) {
      if (key === "containerId" && obj[key] === oldRealmId) obj[key] = newRealmId;
      else if (typeof obj[key] === "object") fixContainerIds(obj[key], oldRealmId, newRealmId);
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
  const namePattern = new RegExp(escapeRegExp(oldName), "gi");
  for (const field of ["displayName", "displayNameHtml"]) {
    if (typeof realm[field] === "string") realm[field] = realm[field].replace(namePattern, () => newName);
  }
  renameStrings(realm, `default-roles-${oldName.toLowerCase()}`, `default-roles-${newName.toLowerCase()}`);
  if (Array.isArray(realm.clients)) {
    const oldPath = `/realms/${oldName}/`;
    const newPath = `/realms/${newName}/`;
    for (const client of realm.clients) {
      if (Array.isArray(client.redirectUris)) {
        client.redirectUris = client.redirectUris.map((uri) => uri.split(oldPath).join(newPath));
      }
      for (const field of ["baseUrl", "adminUrl"]) {
        if (typeof client[field] === "string") client[field] = client[field].split(oldPath).join(newPath);
      }
    }
  }
};

const cloneRealm = (realmJson, { newRealmName, oldRealmName } = {}) => {
  if (!newRealmName) throw new Error("newRealmName is required");
  if (!realmJson || typeof realmJson !== "object" || !realmJson.realm || !realmJson.id) {
    throw new Error('Input does not look like a Keycloak realm export (missing "realm" or "id")');
  }
  const realm = JSON.parse(JSON.stringify(realmJson));
  const oldName = oldRealmName || realm.realm;
  const oldRealmId = realm.id;
  const uuidMap = new Map();
  uuidMap.set(oldRealmId, crypto.randomUUID());
  const secretsRemoved = [];

  renameRealm(realm, oldName, newRealmName);
  removeMaskedSecrets(realm, "", secretsRemoved);
  replaceUUIDs(realm, uuidMap);
  realm.id = uuidMap.get(oldRealmId);
  fixContainerIds(realm, oldRealmId, realm.id);
  const secretsRemaining = [];
  findPlainSecrets(realm, "", secretsRemaining);

  return {
    realm,
    summary: {
      uuidsReplaced: uuidMap.size,
      secretsRemoved,
      secretsRemaining,
      oldRealmName: oldName,
      newRealmName,
    },
  };
};

module.exports = { cloneRealm };
