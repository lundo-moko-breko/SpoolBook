export interface CuratedProject {
  name: string;
  url: string;
  license: string;
  role: string;
}

export interface CuratedResearch {
  name: string;
  url: string;
}

export interface CuratedArtwork {
  intro: string;
  items: string[];
  note: string;
}

export interface CreditsCurated {
  intro: string;
  usedNow: CuratedProject[];
  planned: CuratedProject[];
  research: CuratedResearch[];
  artwork: CuratedArtwork;
}

export interface ShippedPackage {
  name: string;
  version: string;
  ecosystem: "rust" | "npm";
  scopes: string[];
  license: string;
  authors?: string[];
  url: string;
  licenseTextIds: string[];
}

export interface DeduplicatedLicenseText {
  id: string;
  title: string;
  text: string;
}

export interface CreditsGenerated {
  lockHashes: {
    cargoLock: string;
    stepCargoLock: string;
    appPackageLock: string;
  };
  stats: {
    totalPackages: number;
    rustPackages: number;
    npmPackages: number;
    uniqueLicenseTexts: number;
  };
  audit: {
    missingLicenseExpr: string[];
    missingLicenseFile: string[];
    agplReview: { package: string; license: string; scopes: string[] }[];
    agplReviewed?: { package: string; license: string; chosen: string; reason: string }[];
  };
  packages: ShippedPackage[];
  licenseTexts: DeduplicatedLicenseText[];
}

export interface LoadedCredits {
  curated: CreditsCurated;
  generated: CreditsGenerated;
}

let cached: Promise<LoadedCredits> | null = null;

/**
 * Lazily loads the curated and generated credits data. Because both JSON files
 * are imported dynamically, Vite bundles them in a separate chunk that is only
 * loaded when the Credits page is opened.
 */
export function loadCreditsData(): Promise<LoadedCredits> {
  if (!cached) {
    cached = Promise.all([
      import("../../docs/credits-curated.json"),
      import("../../docs/credits.generated.json"),
    ]).then(([curatedMod, generatedMod]) => ({
      curated: (curatedMod.default ?? curatedMod) as CreditsCurated,
      generated: (generatedMod.default ?? generatedMod) as CreditsGenerated,
    }));
  }
  return cached;
}
