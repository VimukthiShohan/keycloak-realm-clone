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
  assert.ok(summary.secretsRemoved.includes("smtpServer.password"));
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

test("reports java-keystore passwords as remaining secrets", () => {
  const input = load();
  input.components = {
    "org.keycloak.keys.KeyProvider": [
      {
        name: "jks",
        providerId: "java-keystore",
        config: { keystorePassword: ["ks-plain"], keyPassword: ["key-plain"] },
      },
    ],
  };
  const { summary } = cloneRealm(input, { newRealmName: "x" });
  const base = "components.org.keycloak.keys.KeyProvider[0].config.";
  assert.ok(summary.secretsRemaining.includes(`${base}keystorePassword`));
  assert.ok(summary.secretsRemaining.includes(`${base}keyPassword`));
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

test("rewriteAllUuids rewrites every UUID-shaped value for UUID-shaped values", () => {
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

const A = "20000000-0000-4000-8000-000000000002"; // my-app client id
const IDP = "30000000-0000-4000-8000-000000000003"; // identity provider internalId
const C = "40000000-0000-4000-8000-000000000004"; // component id
const T = "99999999-0000-4000-8000-000000000009"; // tenant id, never defined as an ID
const embeddedInput = () => ({
  realm: "myrealm",
  id: "00000000-0000-4000-8000-000000000001",
  clients: [
    {
      id: "10000000-0000-4000-8000-000000000001",
      clientId: "realm-management",
      authorizationSettings: {
        resources: [
          { _id: "11000000-0000-4000-8000-000000000001", name: `client.resource.${A}` },
          { _id: "11000000-0000-4000-8000-000000000002", name: `idp.resource.${IDP}` },
        ],
        policies: [
          {
            id: "12000000-0000-4000-8000-000000000001",
            name: `manage.permission.client.${A}`,
            config: { resources: JSON.stringify([`client.resource.${A}`]) },
          },
        ],
      },
    },
    { id: A, clientId: "my-app", attributes: { note: `client-${A}` } },
    { id: "13000000-0000-4000-8000-000000000001", clientId: `svc-${A}` },
  ],
  identityProviders: [
    {
      alias: "corp",
      internalId: IDP,
      config: { authorizationUrl: `https://login.microsoftonline.com/${T}/oauth2/v2.0/authorize` },
    },
  ],
  components: {
    "org.keycloak.storage.UserStorageProvider": [
      { id: C, config: { alias: [`a-${A}`, A], note: [`n-${A}`] } },
    ],
  },
});

test("IDs embedded in longer strings follow the new ID", () => {
  const { realm, summary } = cloneRealm(embeddedInput(), { newRealmName: "myrealm-dev" });
  const [rm, app, svc] = realm.clients;
  const newA = app.id;
  const newIdp = realm.identityProviders[0].internalId;
  assert.notEqual(newA, A);
  assert.equal(rm.authorizationSettings.resources[0].name, `client.resource.${newA}`);
  assert.equal(rm.authorizationSettings.resources[1].name, `idp.resource.${newIdp}`);
  assert.equal(rm.authorizationSettings.policies[0].name, `manage.permission.client.${newA}`);
  assert.equal(rm.authorizationSettings.policies[0].config.resources, JSON.stringify([`client.resource.${newA}`]));
  assert.equal(app.attributes.note, `client-${newA}`);
  assert.equal(svc.clientId, `svc-${A}`);
  const cfg = realm.components["org.keycloak.storage.UserStorageProvider"][0].config;
  assert.deepEqual(cfg.alias, [`a-${A}`, newA]);
  assert.deepEqual(cfg.note, [`n-${newA}`]);
  assert.equal(
    realm.identityProviders[0].config.authorizationUrl,
    `https://login.microsoftonline.com/${T}/oauth2/v2.0/authorize`,
  );
  assert.equal(summary.uuidsReplaced, 9);
});

test("embedded replacement uses only export-defined IDs in both modes", () => {
  for (const rewriteAllUuids of [false, true]) {
    const input = embeddedInput();
    Object.assign(input.identityProviders[0].config, {
      tenantId: T,
      tokenUrl: `https://login.microsoftonline.com/${T}/oauth2/v2.0/token`,
    });
    input.federatedUsers = [{ id: `f:${C}:jsmith` }];
    input.clients[0].authorizationSettings.resources.push({ _id: `pre-${C}`, name: "extra" });
    const { realm } = cloneRealm(input, { newRealmName: "myrealm-dev", rewriteAllUuids });
    const idpCfg = realm.identityProviders[0].config;
    const newC = realm.components["org.keycloak.storage.UserStorageProvider"][0].id;
    const [rm, app] = realm.clients;
    assert.notEqual(newC, C);
    assert.equal(idpCfg.tokenUrl, `https://login.microsoftonline.com/${T}/oauth2/v2.0/token`, `mode ${rewriteAllUuids}`);
    if (rewriteAllUuids) assert.notEqual(idpCfg.tenantId, T);
    else assert.equal(idpCfg.tenantId, T);
    assert.equal(realm.federatedUsers[0].id, `f:${newC}:jsmith`, `mode ${rewriteAllUuids}`);
    assert.equal(rm.authorizationSettings.resources[2]._id, `pre-${newC}`, `mode ${rewriteAllUuids}`);
    assert.equal(rm.authorizationSettings.resources[0].name, `client.resource.${app.id}`, `mode ${rewriteAllUuids}`);
    assert.equal(
      rm.authorizationSettings.resources[1].name,
      `idp.resource.${realm.identityProviders[0].internalId}`,
      `mode ${rewriteAllUuids}`,
    );
  }
});

// Input I1 of spec §8 (gh-18): hand-written ids that are not UUIDs.
const nonUuidInput = () => ({
  id: "hw",
  realm: "hw",
  defaultRole: { id: "default-role-id", name: "default-roles-hw", containerId: "hw" },
  roles: {
    realm: [
      { id: "default-role-id", name: "default-roles-hw", containerId: "hw" },
      { id: "my-role", name: "my-role", containerId: "hw", attributes: { id: "my-role" } },
      { id: "dangling", name: "dangling", containerId: "nowhere" },
    ],
    client: {
      "my-app": [{ id: "app-admin", name: "app-admin", containerId: "my-app-id" }],
      config: [{ id: "cfg-role", name: "cfg-role", containerId: "cfg-client" }],
    },
  },
  clients: [
    {
      id: "my-app-id",
      clientId: "my-app",
      name: "my-app",
      description: "grants my-role to g1",
      authenticationFlowBindingOverrides: { browser: "my-flow" },
      protocolMappers: [
        { id: "1", name: "aud", protocolMapper: "oidc-audience-mapper", config: { "claim.name": "my-role", id: "my-role" } },
      ],
      authorizationSettings: { resources: [{ _id: "res-1", name: "res" }] },
    },
    { id: "cfg-client", clientId: "config", name: "config" },
  ],
  authenticationFlows: [{ id: "my-flow", alias: "my-flow", providerId: "basic-flow", topLevel: true }],
  groups: [{ id: "g1", name: "g1", subGroups: [{ id: "g2", name: "g2", parentId: "g1" }] }],
  components: {
    "org.keycloak.storage.UserStorageProvider": [{ id: "ldap-1", name: "ldap-1", providerId: "ldap", config: {} }],
  },
  identityProviders: [{ alias: "corp", internalId: "idp-1", providerId: "oidc", config: { tenantId: T } }],
  users: [{ id: "admin", username: "admin", federationLink: "ldap-1" }],
  smtpServer: { host: "smtp.example.com", id: "my-role" },
});

const NON_UUID_IDS = [
  "default-role-id", "my-role", "dangling", "app-admin", "cfg-role", "my-app-id", "1", "res-1",
  "cfg-client", "my-flow", "g1", "g2", "ldap-1", "idp-1", "admin",
];

const assertNonUuidClone = (rewriteAllUuids) => {
  const { realm, summary } = cloneRealm(nonUuidInput(), { newRealmName: "hw-dev", rewriteAllUuids });
  const [defaultRole, myRole, dangling] = realm.roles.realm;
  const appRole = realm.roles.client["my-app"][0];
  const cfgRole = realm.roles.client.config[0];
  const [app, cfg] = realm.clients;
  const flow = realm.authenticationFlows[0];
  const [g1] = realm.groups;
  const ldap = realm.components["org.keycloak.storage.UserStorageProvider"][0];
  const idp = realm.identityProviders[0];
  const [user] = realm.users;
  // every id is now a UUID
  for (const v of [realm.id, realm.defaultRole.id, defaultRole.id, myRole.id, dangling.id, appRole.id, cfgRole.id,
    app.id, app.protocolMappers[0].id, app.authorizationSettings.resources[0]._id, cfg.id, flow.id, g1.id,
    g1.subGroups[0].id, ldap.id, idp.internalId, user.id]) {
    assert.match(v, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  }
  // references follow
  assert.equal(realm.defaultRole.id, defaultRole.id);
  assert.equal(myRole.containerId, realm.id);
  assert.equal(appRole.containerId, app.id);
  assert.equal(cfgRole.containerId, cfg.id);
  assert.equal(app.authenticationFlowBindingOverrides.browser, flow.id);
  assert.equal(user.federationLink, ldap.id);
  assert.equal(g1.subGroups[0].parentId, g1.id);
  // unchanged
  assert.deepEqual([myRole.name, dangling.name, appRole.name, g1.name, ldap.name], ["my-role", "dangling", "app-admin", "g1", "ldap-1"]);
  assert.deepEqual([user.username, app.clientId, cfg.clientId, flow.alias, idp.alias], ["admin", "my-app", "config", "my-flow", "corp"]);
  assert.equal(app.protocolMappers[0].config["claim.name"], "my-role");
  assert.equal(myRole.attributes.id, "my-role");
  assert.equal(app.protocolMappers[0].config.id, "my-role");
  assert.equal(realm.smtpServer.id, "my-role");
  assert.equal(app.description, "grants my-role to g1");
  assert.equal(dangling.containerId, "nowhere");
  if (rewriteAllUuids) assert.notEqual(idp.config.tenantId, T);
  else assert.equal(idp.config.tenantId, T);
  assert.deepEqual(summary.nonUuidIds, NON_UUID_IDS);
  assert.equal(summary.uuidsReplaced, rewriteAllUuids ? 17 : 16);
};

test("non-UUID ids are replaced and their references follow", () => {
  assertNonUuidClone(false);
  const { summary } = cloneRealm(load(), { newRealmName: "myrealm-dev" });
  assert.deepEqual(summary.nonUuidIds, []);
  assert.equal(summary.uuidsReplaced, 10);
});

test("non-UUID ids are replaced in rewrite-all mode too", () => {
  assertNonUuidClone(true);
});

test("ids that are not non-empty strings are left as they are", () => {
  for (const rewriteAllUuids of [false, true]) {
    const input = { id: "hw", realm: "hw", roles: { realm: [{ id: 1, name: "a" }, { id: "", name: "b" }, { id: null, name: "c" }] } };
    const { realm, summary } = cloneRealm(input, { newRealmName: "hw-dev", rewriteAllUuids });
    assert.deepEqual(realm.roles.realm.map((r) => r.id), [1, "", null]);
    assert.deepEqual(summary.nonUuidIds, []);
  }
});

test("a non-UUID id shared by two kinds gets one new UUID and is listed once", () => {
  for (const rewriteAllUuids of [false, true]) {
    const input = { id: "hw", realm: "hw", roles: { realm: [{ id: "x", name: "r" }, { id: "hw", name: "h" }] }, groups: [{ id: "x", name: "g" }] };
    const { realm, summary } = cloneRealm(input, { newRealmName: "hw-dev", rewriteAllUuids });
    assert.notEqual(realm.roles.realm[0].id, "x");
    assert.equal(realm.groups[0].id, realm.roles.realm[0].id);
    assert.equal(realm.roles.realm[1].id, realm.id); // shares the realm id: replaced, not listed (D9)
    assert.deepEqual(summary.nonUuidIds, ["x"]);
  }
});

// Input I2 of spec §8 (gh-18): id-or-name positions and storage ids.
const idOrNameInput = () => ({
  id: "hw",
  realm: "hw",
  roles: {
    realm: [
      { id: "r1", name: "auditor" },
      { id: "role-admin", name: "admin" },
      { id: "alice", name: "alice-role" },
      { id: "my-role", name: "my-role" },
    ],
  },
  users: [
    { id: "alice-id", username: "alice", realmRoles: ["r1", "auditor"] },
    { id: "admin", username: "root" },
  ],
  scopeMappings: [{ client: "app", roles: ["r1", "my-role", "admin", "offline_access"] }],
  components: {
    "org.keycloak.storage.UserStorageProvider": [
      { id: C, name: "ad", providerId: "ldap" },
      { id: "ldap-1", name: "ldap-1", providerId: "ldap" },
    ],
  },
  federatedUsers: [{ id: `f:${C}:jsmith` }, { id: "f:ldap-1:jdoe" }],
  clients: [
    {
      id: "c1",
      clientId: "app",
      authorizationSettings: {
        resources: [
          { _id: "res-1", name: "invoice", owner: { id: "alice" } },
          { _id: "res-2", name: "report", owner: { id: "alice-id" } },
          { _id: "res-3", name: "own", owner: { id: "c1" } },
          { _id: "res-4", name: "fed", owner: { id: "f:ldap-1:jdoe" } },
          { _id: `pre-${C}`, name: "extra" },
          { _id: "res-admin", name: "admin" },
        ],
        scopes: [{ id: "scope-1", name: "read" }],
        policies: [
          { id: "pol-1", name: "only-alice", type: "user", config: { users: '["alice"]' } },
          { id: "perm-1", name: "perm", type: "resource", resources: ["res-1", "admin"], scopes: ["scope-1", "read"], policies: ["pol-1", "only-alice"] },
        ],
      },
    },
  ],
});

test("id-or-name references and storage ids", () => {
  for (const rewriteAllUuids of [false, true]) {
    const { realm, summary } = cloneRealm(idOrNameInput(), { newRealmName: "hw-dev", rewriteAllUuids });
    const [r1, , , myRole] = realm.roles.realm;
    const [alice] = realm.users;
    const [ad, ldap] = realm.components["org.keycloak.storage.UserStorageProvider"];
    const [client] = realm.clients;
    const { resources, scopes, policies } = client.authorizationSettings;
    const m = `mode ${rewriteAllUuids}`;
    assert.notEqual(ad.id, C);
    // the follow targets are new UUIDs, so the equalities below cannot hold on old values
    for (const v of [ldap.id, alice.id, client.id, r1.id, myRole.id, resources[0]._id, scopes[0].id, policies[0].id]) {
      assert.match(v, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, m);
    }
    assert.equal(resources[0].owner.id, "alice", m); // a role has that id; owner is a username
    assert.equal(resources[1].owner.id, alice.id, m);
    assert.equal(resources[2].owner.id, client.id, m);
    assert.equal(resources[3].owner.id, `f:${ldap.id}:jdoe`, m);
    assert.deepEqual(realm.federatedUsers.map((u) => u.id), [`f:${ad.id}:jsmith`, `f:${ldap.id}:jdoe`], m);
    assert.equal(resources[4]._id, `pre-${ad.id}`, m);
    assert.deepEqual(policies[1].resources, [resources[0]._id, "admin"], m);
    assert.deepEqual(policies[1].scopes, [scopes[0].id, "read"], m);
    assert.deepEqual(policies[1].policies, [policies[0].id, "only-alice"], m);
    assert.deepEqual(realm.scopeMappings[0].roles, [r1.id, myRole.id, "admin", "offline_access"], m);
    assert.deepEqual(alice.realmRoles, ["r1", "auditor"], m);
    assert.equal(policies[0].config.users, '["alice"]', m);
    assert.deepEqual(summary.nonUuidIds, [ // no storage id, no pre-<C>
      "r1", "role-admin", "alice", "my-role", "alice-id", "admin", "ldap-1", "c1",
      "res-1", "res-2", "res-3", "res-4", "res-admin", "scope-1", "pol-1", "perm-1",
    ], m);
  }
});

test("malformed id-or-name positions are left as they are", () => {
  for (const rewriteAllUuids of [false, true]) {
    const input = {
      id: "hw",
      realm: "hw",
      users: [{ id: "r1", username: "u" }], // "r1" is in the map, but no roles are defined
      scopeMappings: [null, "x", { client: "app" }, { roles: "r1" }, { roles: [null, 1, "r1"] }],
      clients: [
        {
          id: "c1",
          clientId: "app",
          authenticationFlowBindingOverrides: { browser: "" },
          authorizationSettings: {
            resources: [null, "res-x", { _id: "res-1", name: "a", owner: null }, { _id: "res-2", name: "b", owner: { id: 5 } }],
            scopes: "nope",
            policies: [null, 7, { id: "pol-1", name: "p", resources: "res-1", policies: {}, scopes: [null] }],
          },
        },
        { id: "c2", clientId: "other", authorizationSettings: null },
      ],
    };
    const { realm } = cloneRealm(input, { newRealmName: "hw-dev", rewriteAllUuids });
    const [c1, c2] = realm.clients;
    const az = c1.authorizationSettings;
    const m = `mode ${rewriteAllUuids}`;
    assert.deepEqual(realm.scopeMappings, input.scopeMappings, m);
    assert.equal(c1.authenticationFlowBindingOverrides.browser, "", m);
    assert.deepEqual([az.resources[0], az.resources[1], az.resources[2].owner, az.resources[3].owner], [null, "res-x", null, { id: 5 }], m);
    assert.equal(az.scopes, "nope", m);
    assert.deepEqual([az.policies[0], az.policies[1]], [null, 7], m);
    assert.deepEqual([az.policies[2].resources, az.policies[2].policies, az.policies[2].scopes], ["res-1", {}, [null]], m);
    assert.equal(c2.authorizationSettings, null, m);
  }
});

test("a policy value that is one resource's _id and another's name follows the _id", () => {
  for (const rewriteAllUuids of [false, true]) {
    const input = {
      id: "hw",
      realm: "hw",
      clients: [{
        id: "c1",
        clientId: "app",
        authorizationSettings: {
          resources: [{ _id: "x", name: "a" }, { _id: "y", name: "x" }],
          policies: [{ id: "p", name: "p", resources: ["x"] }],
        },
      }],
    };
    const { realm } = cloneRealm(input, { newRealmName: "hw-dev", rewriteAllUuids });
    const az = realm.clients[0].authorizationSettings;
    assert.deepEqual(az.policies[0].resources, [az.resources[0]._id], `mode ${rewriteAllUuids}`);
  }
});

test("a storage id whose component the export does not define is unchanged and not listed", () => {
  for (const rewriteAllUuids of [false, true]) {
    const input = {
      id: "hw",
      realm: "hw",
      // T: a UUID-shaped component the export does not define, also used as a whole value
      users: [{ id: "u1", username: "u", federationLink: T }],
      federatedUsers: [{ id: "f:gone:bob" }, { id: `f:${T}:carol` }],
      clients: [{
        id: "c1",
        clientId: "app",
        authorizationSettings: {
          resources: [
            { _id: "res-1", name: "a", owner: { id: "f:gone:bob" } },
            { _id: "res-2", name: "b", owner: { id: `f:${T}:carol` } },
          ],
        },
      }],
    };
    const { realm, summary } = cloneRealm(input, { newRealmName: "hw-dev", rewriteAllUuids });
    const m = `mode ${rewriteAllUuids}`;
    const { resources } = realm.clients[0].authorizationSettings;
    assert.deepEqual(realm.federatedUsers.map((u) => u.id), ["f:gone:bob", `f:${T}:carol`], m);
    assert.deepEqual(resources.map((r) => r.owner.id), ["f:gone:bob", `f:${T}:carol`], m);
    assert.deepEqual(summary.nonUuidIds, ["u1", "c1", "res-1", "res-2"], m);
  }
});

test("a client-role id in scopeMappings roles is left unchanged", () => {
  for (const rewriteAllUuids of [false, true]) {
    const input = {
      id: "hw",
      realm: "hw",
      // Keycloak resolves only realm roles by id here; "admin" maps the realm role named admin
      roles: { realm: [{ id: "realm-admin", name: "admin" }], client: { app: [{ id: "admin", name: "admin", containerId: "c1" }] } },
      clients: [{ id: "c1", clientId: "app" }],
      scopeMappings: [{ client: "app", roles: ["admin"] }],
    };
    const { realm } = cloneRealm(input, { newRealmName: "hw-dev", rewriteAllUuids });
    assert.deepEqual(realm.scopeMappings[0].roles, ["admin"], `mode ${rewriteAllUuids}`);
  }
});

test("a storage-shaped name at a pure kind position is a name", () => {
  for (const rewriteAllUuids of [false, true]) {
    const input = {
      id: "hw",
      realm: "hw",
      components: { "org.keycloak.storage.UserStorageProvider": [{ id: "corp", name: "corp", providerId: "ldap" }] },
      federatedUsers: [{ id: "f:corp:bob" }],
      scopeMappings: [{ client: "app", roles: ["f:corp:x"] }],
      clients: [{
        id: "c1",
        clientId: "app",
        authorizationSettings: {
          resources: [{ _id: "res-1", name: "f:corp:invoice" }],
          scopes: [{ id: "s1", name: "f:corp:read" }],
          policies: [{ id: "p1", name: "f:corp:p", resources: ["f:corp:invoice"], scopes: ["f:corp:read"], policies: ["f:corp:p"] }],
        },
      }],
    };
    const { realm } = cloneRealm(input, { newRealmName: "hw-dev", rewriteAllUuids });
    const m = `mode ${rewriteAllUuids}`;
    const comp = realm.components["org.keycloak.storage.UserStorageProvider"][0];
    const p = realm.clients[0].authorizationSettings.policies[0];
    assert.equal(realm.federatedUsers[0].id, `f:${comp.id}:bob`, m); // a user position still follows
    assert.deepEqual([p.resources, p.scopes, p.policies], [["f:corp:invoice"], ["f:corp:read"], ["f:corp:p"]], m);
    assert.deepEqual(realm.scopeMappings[0].roles, ["f:corp:x"], m);
  }
});

test("a storage id component segment follows only an export-defined component", () => {
  for (const rewriteAllUuids of [false, true]) {
    const input = {
      id: "hw",
      realm: "hw",
      roles: { realm: [{ id: "ldap", name: "ldap" }] }, // in the map, but not a component
      federatedUsers: [{ id: "f:ldap:bob" }],
      clients: [{ id: "c1", clientId: "app", authorizationSettings: { resources: [{ _id: "res-1", name: "a", owner: { id: "f:ldap:bob" } }] } }],
    };
    const { realm } = cloneRealm(input, { newRealmName: "hw-dev", rewriteAllUuids });
    const m = `mode ${rewriteAllUuids}`;
    assert.equal(realm.federatedUsers[0].id, "f:ldap:bob", m);
    assert.equal(realm.clients[0].authorizationSettings.resources[0].owner.id, "f:ldap:bob", m);
  }
});

test("a storage-shaped realm id is followed at containerId", () => {
  for (const rewriteAllUuids of [false, true]) {
    const input = { id: "f:east:qa", realm: "hw", roles: { realm: [{ id: "r", name: "r", containerId: "f:east:qa" }] } };
    const { realm } = cloneRealm(input, { newRealmName: "hw-dev", rewriteAllUuids });
    assert.equal(realm.roles.realm[0].containerId, realm.id, `mode ${rewriteAllUuids}`);
  }
});
