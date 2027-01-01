#!/usr/bin/env node
/**
 * The audit gate: `npm audit --audit-level=high`, minus the advisories named below.
 *
 * npm has no way to except a single advisory, and the alternative (`--audit-level=critical`)
 * would stop reporting every future high one to silence one that is understood. So this fails
 * on ANY high or critical advisory not in EXCEPTIONS, and prints each exception it applied.
 *
 * It also fails when npm returns no usable report (registry down, no lockfile): a gate that
 * could not look must not read as a gate that found nothing.
 */
const { spawnSync } = require('child_process');

// One advisory id per entry, never a package name: a NEW advisory against the same package
// must fail. An entry needs a reason it cannot be reached and a reason it cannot be fixed.
const EXCEPTIONS = {
  'GHSA-qr28-fpjm-wq7f':
    'decode-uri-component <=0.5.0, DoS when DECODING malformed input. Arrives under ' +
    '@googlemaps/google-maps-services-js > query-string 7, which the Maps client uses only to ' +
    'STRINGIFY request URLs. No fix in range: the latest Maps client (3.4.2) pins ' +
    'query-string <8, and the patched 0.5.1 is ESM-only where query-string 7 require()s it. ' +
    'Remove when the Maps client moves off query-string 7. Accepted 2027-01-02.',
};

const run = spawnSync('npm', ['audit', '--json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
let report;
try {
  report = JSON.parse(run.stdout);
} catch {
  report = null;
}
if (!report || !report.vulnerabilities || report.error) {
  console.error('audit check: npm audit returned no usable report');
  console.error(run.stderr || run.stdout || run.error);
  process.exit(1);
}

// `via` holds advisory objects, or strings naming another vulnerable package. Only the
// objects are advisories; every string leads to a package whose own entry carries one.
const advisories = new Map();
for (const vuln of Object.values(report.vulnerabilities)) {
  for (const via of vuln.via) {
    if (typeof via === 'object') advisories.set(via.url.split('/').pop(), via);
  }
}

const gating = [...advisories].filter(([, a]) => a.severity === 'high' || a.severity === 'critical');
const failures = gating.filter(([id]) => !(id in EXCEPTIONS));

for (const [id, a] of gating) {
  if (id in EXCEPTIONS) console.log(`excepted  ${a.severity}  ${a.name}  ${id}\n          ${EXCEPTIONS[id]}`);
}
for (const id of Object.keys(EXCEPTIONS)) {
  if (!advisories.has(id)) console.log(`unused exception, remove it: ${id}`);
}
for (const [id, a] of failures) console.error(`FAIL  ${a.severity}  ${a.name} ${a.range}  ${id}  ${a.title}`);

console.log(`audit check: ${advisories.size} advisories, ${gating.length} high or critical, ${failures.length} failures`);
process.exit(failures.length ? 1 : 0);
