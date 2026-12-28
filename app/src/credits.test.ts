import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
// @ts-expect-error JS build script without declaration file
import { renderCreditsMarkdown } from "../../scripts/make-credits.mjs";
import type { CreditsCurated, CreditsGenerated } from "./credits";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "../..");

function fileHash(relPath: string): string {
  const text = readFileSync(resolve(ROOT, relPath), "utf8");
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16);
}

test("docs/credits.generated.json matches current lockfiles", () => {
  const generated = JSON.parse(
    readFileSync(resolve(ROOT, "docs/credits.generated.json"), "utf8"),
  ) as CreditsGenerated;

  assert.equal(
    generated.lockHashes.cargoLock,
    fileHash("Cargo.lock"),
    "Cargo.lock changed: re-run `node scripts/make-credits.mjs`",
  );
  assert.equal(
    generated.lockHashes.stepCargoLock,
    fileHash("crates/spoolbook-step/Cargo.lock"),
    "crates/spoolbook-step/Cargo.lock changed: re-run `node scripts/make-credits.mjs`",
  );
  assert.equal(
    generated.lockHashes.appPackageLock,
    fileHash("app/package-lock.json"),
    "app/package-lock.json changed: re-run `node scripts/make-credits.mjs`",
  );
});

test("credits.generated.json includes all runtime npm deps, license texts, and AGPL review", () => {
  const generated = JSON.parse(
    readFileSync(resolve(ROOT, "docs/credits.generated.json"), "utf8"),
  ) as CreditsGenerated;
  const appPkg = JSON.parse(readFileSync(resolve(ROOT, "app/package.json"), "utf8")) as {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };

  const npmNames = new Set(
    generated.packages.filter((p) => p.ecosystem === "npm").map((p) => p.name),
  );
  for (const dep of Object.keys(appPkg.dependencies)) {
    assert.ok(npmNames.has(dep), `Missing runtime npm dependency in credits: ${dep}`);
  }
  for (const devDep of Object.keys(appPkg.devDependencies)) {
    if (!(devDep in appPkg.dependencies)) {
      assert.ok(!npmNames.has(devDep), `Dev-only npm dependency leaked into credits: ${devDep}`);
    }
  }

  const textIds = new Set(generated.licenseTexts.map((t) => t.id));
  const uniqueBodies = new Set(generated.licenseTexts.map((t) => t.text));
  assert.equal(
    uniqueBodies.size,
    generated.licenseTexts.length,
    "License texts should be deduplicated",
  );

  for (const pkg of generated.packages) {
    assert.ok(
      pkg.licenseTextIds.length > 0,
      `Package ${pkg.ecosystem}:${pkg.name}@${pkg.version} has no license text linked`,
    );
    for (const lid of pkg.licenseTextIds) {
      assert.ok(textIds.has(lid), `Package ${pkg.name}@${pkg.version} references unknown license ${lid}`);
    }
  }

  assert.equal(
    generated.audit.missingLicenseExpr.length,
    0,
    `Packages with no license expression: ${generated.audit.missingLicenseExpr.join(", ")}`,
  );
  assert.equal(
    generated.audit.missingLicenseFile.length,
    0,
    `Packages without a license text: ${generated.audit.missingLicenseFile.join(", ")}`,
  );
  assert.equal(
    generated.audit.agplReview.length,
    0,
    `Unreviewed licenses for AGPL-3.0 fit: ${JSON.stringify(generated.audit.agplReview)}`,
  );
  assert.ok(
    generated.audit.agplReviewed?.some((r) => r.package.startsWith("npm:rgbcolor@") && r.chosen === "MIT"),
    "rgbcolor should be recorded on the reviewed list under MIT",
  );
});

test("docs/credits-curated.json artwork credits avoid raw file paths and match CREDITS.md", () => {
  const curated = JSON.parse(
    readFileSync(resolve(ROOT, "docs/credits-curated.json"), "utf8"),
  ) as CreditsCurated;

  assert.ok(curated.usedNow.length >= 10);
  assert.ok(curated.planned.length >= 4);
  assert.ok(/ChatGPT/i.test(curated.artwork.intro));

  const artworkBlob = [curated.artwork.intro, ...curated.artwork.items, curated.artwork.note].join("\n");
  assert.ok(
    !/(?:app|site|assets|docs|ios|scripts)\//.test(artworkBlob),
    "Artwork credits should be in plain words without file paths",
  );

  const creditsMd = readFileSync(resolve(ROOT, "CREDITS.md"), "utf8");
  assert.equal(
    creditsMd,
    renderCreditsMarkdown(curated),
    "CREDITS.md is out of sync with docs/credits-curated.json: re-run `node scripts/make-credits.mjs`",
  );
});

test("scripts/make-credits.mjs contains no hardcoded home folder paths", () => {
  const script = readFileSync(resolve(ROOT, "scripts/make-credits.mjs"), "utf8");
  assert.ok(!/\/Users\/|\/home\//.test(script), "scripts/make-credits.mjs must not contain home folder paths");
});
