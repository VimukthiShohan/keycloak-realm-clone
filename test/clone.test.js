const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { cloneRealm } = require("../index.js");

const fixturePath = path.join(__dirname, "fixtures", "sample-realm-export.json");
const load = () => JSON.parse(fs.readFileSync(fixturePath, "utf8"));

const collectStrings = (obj, out = []) => {
  if (Array.isArray(obj)) obj.forEach((v) => collectStrings(v, out));
  else if (obj && typeof obj === "object")
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === "string") out.push([k, v]);
      else collectStrings(v, out);
    }
  return out;
};

test("replaces every UUID consistently and none of the old ones survive", () => {
  const input = load();
  const oldUuids = new Set(
    collectStrings(input)
      .filter(([, v]) => /^[0-9a-f-]{36}$/.test(v))
      .map(([, v]) => v)
  );
  const { realm, summary } = cloneRealm(input, { newRealmName: "myrealm-dev" });
  // 10 distinct replaceable UUIDs in the fixture (8888... is a clientId and stays)
  assert.equal(summary.uuidsReplaced, 10);
  const skip = new Set(["clientId", "serviceAccountClientId", "alias", "providerId", "authenticator", "protocolMapper", "user.attribute", "claim.name", "user.session.note"]);
  for (const [key, value] of collectStrings(realm)) {
    if (skip.has(key)) continue;
    assert.ok(!oldUuids.has(value), `old UUID survived at key "${key}": ${value}`);
  }
  // same old UUID → same new UUID: defaultRole appears twice
  assert.equal(realm.defaultRole.id, realm.roles.realm[0].id);
  // relationship preserved: client role containerId still points at the "account" client
  assert.equal(realm.roles.client.account[0].containerId, realm.clients[0].id);
  // flow binding override follows the flow's new id
  assert.equal(realm.clients[1].authenticationFlowBindingOverrides.browser, realm.authenticationFlows[0].id);
});

test("skip-list keys survive even when UUID-shaped", () => {
  const { realm } = cloneRealm(load(), { newRealmName: "myrealm-dev" });
  assert.equal(realm.clients[1].clientId, "88888888-8888-8888-8888-888888888888");
  assert.equal(realm.users[0].serviceAccountClientId, "88888888-8888-8888-8888-888888888888");
});

test("renames realm everywhere", () => {
  const { realm } = cloneRealm(load(), { newRealmName: "myrealm-dev" });
  assert.equal(realm.realm, "myrealm-dev");
  assert.equal(realm.displayName, "myrealm-dev Portal");
  assert.equal(realm.defaultRole.name, "default-roles-myrealm-dev");
  assert.equal(realm.roles.realm[0].name, "default-roles-myrealm-dev");
  assert.ok(realm.clients[0].baseUrl.includes("/realms/myrealm-dev/"));
  assert.ok(realm.clients[0].redirectUris[0].includes("/realms/myrealm-dev/"));
  assert.ok(realm.clients[0].adminUrl.includes("/realms/myrealm-dev/"));
});

test("realm name with regex metacharacters does not corrupt output", () => {
  const input = load();
  input.realm = "my.realm";
  input.displayName = "my.realm portal (myArealm untouched)";
  const { realm } = cloneRealm(input, { newRealmName: "my-dev" });
  assert.equal(realm.displayName, "my-dev portal (myArealm untouched)");
});

test("realm name is renamed only as a whole word in displayName", () => {
  const rename = (oldName, newName, field, value) =>
    cloneRealm({ id: "11111111-1111-4111-8111-111111111111", realm: oldName, [field]: value }, { newRealmName: newName }).realm[field];
  assert.equal(rename("dev", "prod", "displayName", "Developer Portal"), "Developer Portal");
  assert.equal(rename("dev", "prod", "displayNameHtml", "<b>Developer</b> dev"), "<b>Developer</b> prod");
  assert.equal(rename("dev", "prod", "displayName", "dev-team portal"), "dev-team portal");
  assert.equal(rename("myrealm", "myrealm-dev", "displayName", "myrealm-staging"), "myrealm-staging");
  assert.equal(rename("caf", "bar", "displayName", "café caf"), "café bar");
  assert.equal(rename("cafe", "bar", "displayName", "café cafe"), "café bar");
  assert.equal(rename("dev", "prod", "displayName", "Dev Portal (dev)"), "prod Portal (prod)");
});

test("deletes all masked secrets and reports them", () => {
  const { realm, summary } = cloneRealm(load(), { newRealmName: "myrealm-dev" });
  assert.ok(!("secret" in realm.clients[0]));
  assert.ok(!("clientSecret" in realm.identityProviders[0].config));
  assert.ok(!("bindCredential" in realm.components["org.keycloak.storage.UserStorageProvider"][0].config));
  assert.equal(summary.secretsRemoved.length, 3);
  assert.ok(JSON.stringify(realm).indexOf("**********") === -1);
});

test("containerId referencing the old realm id is rewritten to the new realm id", () => {
  const { realm } = cloneRealm(load(), { newRealmName: "myrealm-dev" });
  assert.equal(realm.roles.realm[0].containerId, realm.id);
  assert.equal(realm.defaultRole.containerId, realm.id);
  assert.notEqual(realm.id, "11111111-1111-1111-1111-111111111111");
});

test("does not mutate input and validates arguments", () => {
  const input = load();
  const snapshot = JSON.stringify(input);
  cloneRealm(input, { newRealmName: "x" });
  assert.equal(JSON.stringify(input), snapshot);
  assert.throws(() => cloneRealm(input, {}), /newRealmName/);
  assert.throws(() => cloneRealm({ foo: 1 }, { newRealmName: "x" }), /realm export/);
});

test("oldRealmName override is honored", () => {
  const input = load();
  const { summary } = cloneRealm(input, { newRealmName: "n", oldRealmName: "other" });
  assert.equal(summary.oldRealmName, "other");
});

test("realm names with $ replacement patterns are used literally", () => {
  const input = load();
  input.displayName = `${input.realm} Portal`;
  const { realm } = cloneRealm(input, { newRealmName: "a$&b" });
  assert.equal(realm.realm, "a$&b");
  assert.equal(realm.displayName, "a$&b Portal");
  assert.ok(realm.defaultRole.name.includes("default-roles-a$&b"));
});

test("reports plaintext secrets that remain, not masked ones", () => {
  const input = load();
  input.clients[0].secret = "real-plaintext";
  input.smtpServer = { password: "**********" };
  const { summary } = cloneRealm(input, { newRealmName: "x" });
  assert.ok(summary.secretsRemaining.includes("clients[0].secret"));
  assert.ok(!summary.secretsRemaining.some((p) => p.startsWith("smtpServer")));
});

test("reports realm signing keys as remaining secrets", () => {
  const input = load();
  input.components = {
    "org.keycloak.keys.KeyProvider": [{ name: "rsa", config: { privateKey: ["MIIEv..."] } }],
  };
  const { summary } = cloneRealm(input, { newRealmName: "x" });
  assert.ok(
    summary.secretsRemaining.includes(
      "components.org.keycloak.keys.KeyProvider[0].config.privateKey",
    ),
  );
});

test("reports OTP seeds in user credentials as remaining secrets", () => {
  const input = load();
  input.users = [{ username: "u", credentials: [{ type: "otp", secretData: '{"value":"s"}' }] }];
  const { summary } = cloneRealm(input, { newRealmName: "x" });
  assert.ok(summary.secretsRemaining.includes("users[0].credentials[0].secretData"));
});

test("does not report vault references as remaining secrets", () => {
  const input = load();
  input.identityProviders = [{ alias: "idp", config: { clientSecret: "${vault.idp}" } }];
  const { summary } = cloneRealm(input, { newRealmName: "x" });
  assert.ok(!summary.secretsRemaining.some((p) => p.startsWith("identityProviders")));
});

test("renames every reference to the lowercased default role", () => {
  const input = load();
  const old = "default-roles-myrealm";
  input.realm = "MyRealm";
  input.roles.realm[1].composites = { realm: [old] };
  input.roles.realm.push({ name: `${old}-legacy` });
  input.roles.client.account[0].composites = { realm: [old] };
  input.users = [{ username: "u", realmRoles: [old] }];
  input.groups = [{ name: "g", realmRoles: [old], subGroups: [{ name: "s", realmRoles: [old] }] }];
  input.scopeMappings = [{ client: "account", roles: [old] }];
  input.clients[0].authorizationSettings = {
    policies: [{ name: "p", config: { roles: `[{"id":"${old}","required":false}]` } }],
  };
  const { realm } = cloneRealm(input, { newRealmName: "NewRealm" });
  const neu = "default-roles-newrealm";
  assert.equal(realm.defaultRole.name, neu);
  assert.equal(realm.roles.realm[0].name, neu);
  assert.equal(realm.roles.realm[1].composites.realm[0], neu);
  assert.equal(realm.roles.client.account[0].composites.realm[0], neu);
  assert.equal(realm.users[0].realmRoles[0], neu);
  assert.equal(realm.groups[0].realmRoles[0], neu);
  assert.equal(realm.groups[0].subGroups[0].realmRoles[0], neu);
  assert.equal(realm.scopeMappings[0].roles[0], neu);
  assert.ok(realm.clients[0].authorizationSettings.policies[0].config.roles.includes(`"${neu}"`));
  assert.equal(realm.roles.realm[2].name, `${old}-legacy`);
  realm.roles.realm.splice(2, 1);
  assert.ok(!JSON.stringify(realm).includes(old));
});

const IDS = {
  EXT: "e0e0e0e0-0000-4000-8000-000000000001",
  EXT2: "e0e0e0e0-0000-4000-8000-000000000002",
  EXT3: "e0e0e0e0-0000-4000-8000-000000000003",
  ORG: "0a0a0a0a-0000-4000-8000-000000000001",
  IDP: "0b0b0b0b-0000-4000-8000-000000000001",
  USER: "0c0c0c0c-0000-4000-8000-000000000001",
  MAPPER: "0d0d0d0d-0000-4000-8000-000000000001",
  RES: "0e0e0e0e-0000-4000-8000-000000000001",
  SELF: "0f0f0f0f-0000-4000-8000-000000000001",
  CFG: "1a1a1a1a-0000-4000-8000-000000000001",
  CROLE: "1b1b1b1b-0000-4000-8000-000000000001",
  LDAP: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
  CID: "88888888-8888-8888-8888-888888888888",
};

// Fixture + the "Shared test input" table of spec §8 (gh-5).
const externalIdsInput = () => {
  const { EXT, EXT2, EXT3, ORG, IDP, USER, MAPPER, RES, SELF, CFG, CROLE, LDAP, CID } = IDS;
  const input = load();
  input.organizations = [{ id: ORG, name: "org" }];
  input.identityProviders.push({
    alias: "ms",
    providerId: "microsoft",
    internalId: IDP,
    config: { tenantId: EXT, id: EXT, clientId: EXT, "kc.org": ORG },
  });
  input.smtpServer = { host: "smtp.example.com", id: EXT };
  input.clients[0].attributes = { id: EXT };
  input.users.push({
    id: USER,
    username: "linked",
    federationLink: LDAP,
    federatedIdentities: [{ identityProvider: "ms", userId: EXT, userName: "linked" }],
    attributes: { LDAP_ID: [EXT], id: [EXT], customRef: [EXT2], storage: [LDAP] },
  });
  input.clients[1].protocolMappers = [
    {
      id: MAPPER,
      name: "aud",
      protocolMapper: "oidc-audience-mapper",
      config: { "claim.value": EXT, "included.client.audience": CID },
    },
  ];
  input.scopeMappings = [{ client: CID, roles: ["uma_authorization"] }];
  input.clients[1].authorizationSettings = { resources: [{ _id: RES, name: "res" }] };
  input.clients.push({ id: SELF, clientId: SELF });
  input.clients.push({ id: CFG, clientId: "config" });
  input.roles.client.config = [{ id: CROLE, name: "r", containerId: CFG }];
  input.components["org.keycloak.storage.UserStorageProvider"][0].config.clientId = [EXT3];
  return input;
};

test("only IDs the export defines are rewritten", () => {
  const { EXT, EXT2, EXT3, ORG, IDP, RES, SELF, CROLE, LDAP, CID } = IDS;
  const { realm, summary } = cloneRealm(externalIdsInput(), { newRealmName: "myrealm-dev" });
  const ms = realm.identityProviders[1];
  const user = realm.users[1];
  const ldap = realm.components["org.keycloak.storage.UserStorageProvider"][0];
  const mapper = realm.clients[1].protocolMappers[0];
  // kept
  assert.equal(ms.config.tenantId, EXT);
  assert.equal(ms.config.id, EXT);
  assert.equal(realm.smtpServer.id, EXT);
  assert.equal(realm.clients[0].attributes.id, EXT);
  assert.equal(user.federatedIdentities[0].userId, EXT);
  assert.deepEqual(user.attributes.LDAP_ID, [EXT]);
  assert.deepEqual(user.attributes.id, [EXT]);
  assert.deepEqual(user.attributes.customRef, [EXT2]);
  assert.equal(mapper.config["claim.value"], EXT);
  assert.deepEqual(ldap.config.clientId, [EXT3]);
  assert.equal(mapper.config["included.client.audience"], realm.clients[1].clientId);
  assert.equal(realm.scopeMappings[0].client, realm.clients[1].clientId);
  assert.equal(realm.clients[1].clientId, CID);
  // CONFIG_KEYS value equal to a defined ID
  assert.equal(realm.clients[2].clientId, SELF);
  assert.notEqual(realm.clients[2].id, SELF);
  // changed
  assert.notEqual(ms.internalId, IDP);
  assert.notEqual(realm.clients[1].authorizationSettings.resources[0]._id, RES);
  const role = realm.roles.client.config[0];
  assert.notEqual(role.id, CROLE);
  assert.equal(role.containerId, realm.clients[3].id);
  // references follow
  assert.notEqual(ldap.id, LDAP);
  assert.equal(user.federationLink, ldap.id);
  assert.equal(user.attributes.storage[0], ldap.id);
  assert.notEqual(realm.organizations[0].id, ORG);
  assert.equal(ms.config["kc.org"], realm.organizations[0].id);
  assert.equal(summary.uuidsReplaced, 18);
});

test("rewriteAllUuids rewrites every UUID-shaped value as in 1.1.0", () => {
  const { EXT, EXT2, EXT3, SELF, CID } = IDS;
  const { realm, summary } = cloneRealm(externalIdsInput(), {
    newRealmName: "myrealm-dev",
    rewriteAllUuids: true,
  });
  const ms = realm.identityProviders[1];
  const user = realm.users[1];
  const ldap = realm.components["org.keycloak.storage.UserStorageProvider"][0];
  const tenant = ms.config.tenantId;
  assert.notEqual(tenant, EXT);
  assert.equal(ms.config.id, tenant);
  assert.equal(realm.smtpServer.id, tenant);
  assert.equal(user.federatedIdentities[0].userId, tenant);
  assert.equal(user.attributes.LDAP_ID[0], tenant);
  assert.equal(realm.clients[1].protocolMappers[0].config["claim.value"], tenant);
  assert.notEqual(user.attributes.customRef[0], EXT2);
  assert.notEqual(ldap.config.clientId[0], EXT3);
  assert.notEqual(realm.scopeMappings[0].client, CID);
  assert.equal(ms.config.clientId, EXT);
  assert.equal(realm.clients[1].clientId, CID);
  assert.equal(realm.clients[2].clientId, SELF);
  assert.equal(user.federationLink, ldap.id);
  assert.equal(summary.uuidsReplaced, 22);
  // any truthy value selects rewrite-all mode
  const truthy = cloneRealm(externalIdsInput(), { newRealmName: "x", rewriteAllUuids: "yes" });
  assert.equal(truthy.summary.uuidsReplaced, 22);
});

test("a realm id that is not a UUID never leaks into other values", () => {
  for (const rewriteAllUuids of [false, true]) {
    const input = load();
    input.id = "ldap";
    input.roles.realm[0].containerId = "ldap";
    input.users.push({ username: "noid", id: null });
    const { realm } = cloneRealm(input, { newRealmName: "myrealm-dev", rewriteAllUuids });
    assert.equal(realm.components["org.keycloak.storage.UserStorageProvider"][0].name, "ldap");
    assert.equal(realm.roles.realm[0].containerId, realm.id);
    assert.notEqual(realm.id, "ldap");
  }
});

test("admin console URLs, rootUrl and post-logout redirect URIs get the new realm name", () => {
  const input = {
    realm: "myrealm",
    id: "00000000-0000-4000-8000-000000000001",
    clients: [
      {
        clientId: "security-admin-console",
        rootUrl: "${authAdminUrl}",
        baseUrl: "/admin/myrealm/console/",
        redirectUris: ["/admin/myrealm/console/*"],
        attributes: { "post.logout.redirect.uris": "+" },
      },
      {
        clientId: "app",
        rootUrl: "https://kc.example.com/realms/myrealm/app/",
        adminUrl: "https://kc.example.com/admin/myrealm/console/",
        redirectUris: ["https://app.example.com/cb"],
        attributes: {
          "post.logout.redirect.uris":
            "https://kc.example.com/realms/myrealm/app/bye##https://kc.example.com/admin/myrealm/console/",
        },
      },
      { clientId: "account", baseUrl: "/realms/myrealm/account/" },
    ],
  };
  const { realm } = cloneRealm(input, { newRealmName: "myrealm-dev" });
  const [sac, app, account] = realm.clients;
  assert.equal(sac.baseUrl, "/admin/myrealm-dev/console/");
  assert.deepEqual(sac.redirectUris, ["/admin/myrealm-dev/console/*"]);
  assert.equal(sac.rootUrl, "${authAdminUrl}");
  assert.equal(sac.attributes["post.logout.redirect.uris"], "+");
  assert.equal(app.rootUrl, "https://kc.example.com/realms/myrealm-dev/app/");
  assert.equal(app.adminUrl, "https://kc.example.com/admin/myrealm-dev/console/");
  assert.equal(
    app.attributes["post.logout.redirect.uris"],
    "https://kc.example.com/realms/myrealm-dev/app/bye##https://kc.example.com/admin/myrealm-dev/console/",
  );
  assert.deepEqual(app.redirectUris, ["https://app.example.com/cb"]);
  assert.equal(account.baseUrl, "/realms/myrealm-dev/account/");
});
