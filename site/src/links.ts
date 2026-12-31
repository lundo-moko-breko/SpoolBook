export const SITE_URL = "https://spoolbook.net";
export const GITHUB = "https://github.com/lundo-moko-breko/SpoolBook";
export const DONATE = "/donate";
export const KOFI = "https://ko-fi.com/lundo";
export const RELEASE = "0.5.1";

export const RELEASE_TAG = `v${RELEASE}`;
export const RELEASE_URL = `${GITHUB}/releases/tag/${RELEASE_TAG}`;
export const ISSUES_URL = `${GITHUB}/issues`;
export const LICENSE_URL = `${GITHUB}/blob/main/LICENSE`;
export const CREDITS_URL = `${GITHUB}/blob/main/CREDITS.md`;

/** Adds the apt repository and installs from it. The README has the same lines. */
export const APT_COMMANDS = `sudo wget -O /etc/apt/keyrings/spoolbook.asc ${SITE_URL}/linux/apt/spoolbook.asc
sudo wget -O /etc/apt/sources.list.d/spoolbook.sources ${SITE_URL}/linux/apt/spoolbook.sources
sudo apt update && sudo apt install spool-book`;

const releaseAsset = (file: string) =>
  `${GITHUB}/releases/download/${RELEASE_TAG}/${file}`;

export interface DownloadOption {
  platform: "mac" | "windows" | "linux";
  label: string;
  detail: string;
  file: string;
  url: string;
}

export const DOWNLOADS: DownloadOption[] = [
  {
    platform: "mac",
    label: "macOS (.dmg)",
    detail: "Apple silicon and Intel (universal). Signed and notarized.",
    file: `SpoolBook_${RELEASE}_universal.dmg`,
    url: releaseAsset(`SpoolBook_${RELEASE}_universal.dmg`),
  },
  {
    platform: "windows",
    label: "Windows installer (.exe)",
    detail: "64-bit setup installer.",
    file: `SpoolBook_${RELEASE}_x64-setup.exe`,
    url: releaseAsset(`SpoolBook_${RELEASE}_x64-setup.exe`),
  },
  {
    platform: "windows",
    label: "Windows package (.msi)",
    detail: "64-bit MSI package.",
    file: `SpoolBook_${RELEASE}_x64_en-US.msi`,
    url: releaseAsset(`SpoolBook_${RELEASE}_x64_en-US.msi`),
  },
  {
    platform: "linux",
    label: "AppImage, Intel/AMD",
    detail: "Make it executable and run it.",
    file: `SpoolBook_${RELEASE}_amd64.AppImage`,
    url: releaseAsset(`SpoolBook_${RELEASE}_amd64.AppImage`),
  },
  {
    platform: "linux",
    label: "Debian/Ubuntu (.deb), Intel/AMD",
    detail: "64-bit package for Debian and Ubuntu.",
    file: `SpoolBook_${RELEASE}_amd64.deb`,
    url: releaseAsset(`SpoolBook_${RELEASE}_amd64.deb`),
  },
  {
    platform: "linux",
    label: "AppImage, Arm",
    detail: "Make it executable and run it.",
    file: `SpoolBook_${RELEASE}_aarch64.AppImage`,
    url: releaseAsset(`SpoolBook_${RELEASE}_aarch64.AppImage`),
  },
  {
    platform: "linux",
    label: "Debian/Ubuntu (.deb), Arm",
    detail: "64-bit package for Debian and Ubuntu.",
    file: `SpoolBook_${RELEASE}_arm64.deb`,
    url: releaseAsset(`SpoolBook_${RELEASE}_arm64.deb`),
  },
];
