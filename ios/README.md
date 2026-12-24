# SpoolBook for iPhone and iPad

A small app that shows your library through the SpoolBook Hub on your computer
(the same pages a phone's browser gets) and adds what Safari can't do:

- **The phone's own live scanner** (VisionKit, the engine behind the Camera
  app's code reading and Live Text). It sits above the page while you scan,
  reads barcodes and printed text together, and sends each new code with the
  words around it, so SpoolBook can work out what a box is without the computer.
  "Read the label" sends everything in view.
- **NFC chips on spools** (Core NFC): the chip's ID can stand in for a label,
  like a box's serial. Read only: never writes, copies or unlocks a maker's tag.
- **Model sites in a slide-up sheet**, with Close, Back, Open in browser and
  Share. A model downloaded there (3MF, STL, OBJ, STEP or ZIP) goes to the
  Hub's `/api/upload`, which puts it in the Vault for Incoming review with the
  page's address and title kept as its source.
- **No certificate to install.** The app remembers your Hub's own certificate
  authority the first time it connects (right after you scan the pairing code)
  and only trusts that one from then on.

## Build

Needs Xcode 16 or newer and [XcodeGen](https://github.com/yonaskolb/XcodeGen)
(`brew install xcodegen`). The project file is generated, not committed.

Build the bundled offline demo first if you want "Try the demo" in the app
(Release builds require it):

```sh
npm --prefix app run build:demo
cd ios
xcodegen                     # writes SpoolBook.xcodeproj from project.yml
open SpoolBook.xcodeproj     # pick your iPhone, then Run
```

Command line (simulator; the scanner and NFC need a real device):

```sh
xcodebuild -project SpoolBook.xcodeproj -scheme SpoolBook \
  -destination 'generic/platform=iOS Simulator' build
```

Signing uses the team in `project.yml` with automatic signing. NFC tag reading
needs the "NFC Tag Reading" capability on the App ID, which automatic signing
adds. To share test builds, archive and upload to TestFlight.

## How the page talks to the app

`Bridge.swift` adds `window.spoolbookNative` before the page loads
(`app/src/native.ts` has the types): `startScanning`, `stopScanning`,
`scanOnce`, `readTag`, `haptic`, `forget` and `openSite`. Readings from the live scanner
arrive as `spoolbook-scan` events (`{ kind: "code" | "label", codes, lines }`).
In a browser `spoolbookNative` is absent and the web camera is used instead.
