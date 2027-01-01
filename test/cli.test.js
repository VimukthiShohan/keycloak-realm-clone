const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const cli = path.join(__dirname, "..", "bin", "cli.js");
const fixture = path.join(__dirname, "fixtures", "sample-realm-export.json");

const run = (args, opts = {}) => {
  try {
    const stdout = execFileSync("node", [cli, ...args], { encoding: "utf8", ...opts });
    return { code: 0, stdout };
  } catch (e) {
    return { code: e.status, stdout: e.stdout || "", stderr: e.stderr || "" };
  }
};

test("clones a realm export end to end", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "krc-"));
  const res = run([fixture, "myrealm-dev"], { cwd: dir });
  assert.equal(res.code, 0);
  const out = JSON.parse(fs.readFileSync(path.join(dir, "myrealm-dev-realm-export.json"), "utf8"));
  assert.equal(out.realm, "myrealm-dev");
  assert.ok(res.stdout.includes("UUID"));
});

test("--output and --dry-run", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "krc-"));
  const outFile = path.join(dir, "custom.json");
  assert.equal(run([fixture, "myrealm-dev", "-o", outFile]).code, 0);
  assert.ok(fs.existsSync(outFile));

  const dry = run([fixture, "myrealm-dev", "--dry-run"], { cwd: dir });
  assert.equal(dry.code, 0);
  assert.ok(!fs.existsSync(path.join(dir, "myrealm-dev-realm-export.json")));
});

test("usage errors exit 1", () => {
  assert.equal(run([]).code, 1);
  assert.equal(run([fixture]).code, 1);
  assert.equal(run([fixture, "new", "--bogus"]).code, 1);
  // a flag must not be consumed as another flag's value
  assert.equal(run([fixture, "new", "--old-name", "--dry-run"]).code, 1);
  assert.equal(run([fixture, "new", "-o", "--dry-run"]).code, 1);
});

test("processing errors exit 2", () => {
  assert.equal(run(["/nonexistent.json", "new"]).code, 2);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "krc-"));
  const bad = path.join(dir, "bad.json");
  fs.writeFileSync(bad, "not json");
  assert.equal(run([bad, "new"]).code, 2);

  // a users file from `kc.sh export --dir`
  const users = path.join(dir, "myrealm-users-0.json");
  fs.writeFileSync(users, JSON.stringify({ realm: "myrealm", users: [] }));
  const res = run([users, "new"], { cwd: dir });
  assert.equal(res.code, 2);
  const [error, hint] = res.stderr.split("\n");
  assert.equal(
    error,
    'Error: Input does not look like a Keycloak realm export (missing "realm" or "id")'
  );
  assert.ok(hint.includes("kc.sh export --file <file> --realm <name>"));
  assert.ok(hint.includes("--dir"));
  assert.ok(!fs.existsSync(path.join(dir, "new-realm-export.json")));
});

test("refuses to overwrite the input file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "krc-"));
  const input = path.join(dir, "in.json");
  fs.copyFileSync(fixture, input);
  const res = run([input, "myrealm-dev", "-o", input]);
  assert.equal(res.code, 1);
});

test("--help and --version exit 0", () => {
  assert.equal(run(["--help"]).code, 0);
  const v = run(["--version"]);
  assert.equal(v.code, 0);
  assert.match(v.stdout.trim(), /^\d+\.\d+\.\d+$/);
});

test("re-running overwrites an existing output", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "krc-"));
  const out = path.join(dir, "out.json");
  fs.writeFileSync(out, "old");
  assert.equal(run([fixture, "x", "-o", out]).code, 0);
  assert.equal(JSON.parse(fs.readFileSync(out, "utf8")).realm, "x");
});

test("exits 2 with a clean error when the output cannot be written", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "krc-"));
  const res = run([fixture, "x", "-o", path.join(dir, "missing", "out.json")]);
  assert.equal(res.code, 2);
  assert.match(res.stderr, /cannot write/);
});

test("caps remaining-secret warnings at 20 paths", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "krc-"));
  const input = path.join(dir, "in.json");
  const realm = JSON.parse(fs.readFileSync(fixture, "utf8"));
  for (let i = 0; i < 23; i++) {
    realm.users.push({ username: `u${i}`, credentials: [{ type: "password", secretData: "s" }] });
  }
  fs.writeFileSync(input, JSON.stringify(realm));
  const res = spawnSync("node", [cli, input, "x", "--dry-run"], { encoding: "utf8" });
  assert.equal(res.status, 0);
  assert.equal(res.stderr.split("\n").filter((l) => l.startsWith("  - ")).length, 20);
  assert.ok(res.stderr.includes("…and 3 more"));
});

test("lists a removed SMTP password and names it in the next steps", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "krc-"));
  const input = path.join(dir, "in.json");
  const realm = JSON.parse(fs.readFileSync(fixture, "utf8"));
  realm.smtpServer = { host: "smtp.example.com", password: "**********" };
  fs.writeFileSync(input, JSON.stringify(realm));
  const res = run([input, "x", "-o", path.join(dir, "out.json")]);
  assert.equal(res.code, 0);
  const [report, nextSteps] = res.stdout.split("Next steps:");
  assert.match(report, /Masked secrets removed[^\n]*\n(  - .*\n)*  - smtpServer\.password\n/);
  assert.ok(nextSteps.includes("smtpServer.password"));
});

test("--rewrite-all-uuids", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "krc-"));
  const input = path.join(dir, "in.json");
  const tenantId = "e1e1e1e1-0000-4000-8000-000000000001";
  const realm = JSON.parse(fs.readFileSync(fixture, "utf8"));
  realm.identityProviders.push({
    alias: "microsoft",
    internalId: "0b0b0b0b-0000-4000-8000-000000000001",
    config: { tenantId, clientId: "ms-app" },
  });
  fs.writeFileSync(input, JSON.stringify(realm));
  const out = path.join(dir, "out.json");
  const tenantOf = () =>
    JSON.parse(fs.readFileSync(out, "utf8")).identityProviders.at(-1).config.tenantId;

  assert.equal(run([input, "myrealm-dev", "-o", out]).code, 0);
  assert.equal(tenantOf(), tenantId);
  assert.equal(run(["--rewrite-all-uuids", input, "myrealm-dev", "-o", out]).code, 0);
  assert.notEqual(tenantOf(), tenantId);

  const dryOut = path.join(dir, "dry.json");
  const dry = run([input, "myrealm-dev", "-o", dryOut, "--dry-run"]);
  assert.match(dry.stdout, /UUIDs replaced: 11\n/);
  const dryAll = run([input, "myrealm-dev", "-o", dryOut, "--dry-run", "--rewrite-all-uuids"]);
  assert.match(dryAll.stdout, /UUIDs replaced: 12\n/);
  assert.ok(!fs.existsSync(dryOut));

  assert.ok(run(["--help"]).stdout.includes("--rewrite-all-uuids"));
});

test("lists replaced non-UUID ids", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "krc-"));
  const input = path.join(dir, "in.json");
  const header = "Non-UUID IDs replaced with fresh UUIDs (check config values that reference them):";
  const roles = [{ id: "my-role", name: "my-role" }];
  fs.writeFileSync(input, JSON.stringify({ id: "hw", realm: "hw", roles: { realm: roles } }));
  const one = run([input, "hw-dev", "--dry-run"]);
  assert.equal(one.code, 0);
  assert.ok(one.stdout.includes(`UUIDs replaced: 2\n${header}\n  - my-role\n`));

  for (let i = 0; i < 22; i++) roles.push({ id: `r${i}`, name: `r${i}` });
  fs.writeFileSync(input, JSON.stringify({ id: "hw", realm: "hw", roles: { realm: roles } }));
  const many = run([input, "hw-dev", "--dry-run"]);
  assert.equal(many.stdout.split("\n").filter((l) => l.startsWith("  - ")).length, 20);
  assert.ok(many.stdout.includes("  …and 3 more"));

  assert.ok(!run([fixture, "x", "--dry-run"]).stdout.includes(header));
});
