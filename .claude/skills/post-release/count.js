// Checks post lengths for free accounts. Usage: node count.js <x.txt> <linkedin.txt>
const fs = require("fs");
const read = (f) => fs.readFileSync(f, "utf8").trim();

// X counts every link as 23 characters; characters outside these ranges (emoji, arrows) count as 2.
// shortcut: joined emoji are over-counted, which only errs on the safe side.
const single = (c) => c <= 4351 || (c >= 8192 && c <= 8205) || (c >= 8208 && c <= 8223) || (c >= 8242 && c <= 8247);
const xLength = (t) =>
  [...t.replace(/https?:\/\/\S+/g, "x".repeat(23))].reduce((n, ch) => n + (single(ch.codePointAt(0)) ? 1 : 2), 0);

const report = (name, n, max) => {
  console.log(`${name}: ${n}/${max} ${n <= max ? "ok" : "TOO LONG"}`);
  if (n > max) process.exitCode = 1;
};

const [x, linkedin] = process.argv.slice(2);
if (!x || !linkedin) {
  console.error("Usage: node count.js <x.txt> <linkedin.txt>");
  process.exit(2);
}
report("X", xLength(read(x)), 280);
report("LinkedIn", read(linkedin).length, 3000);
