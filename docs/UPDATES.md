# How SpoolBook updates itself, and what keeps it safe

SpoolBook looks for a new version shortly after it opens and then once a day. When
there is one, a button appears in the sidebar. It shows what changed, and nothing is
downloaded or installed until you choose **Update and restart**. The daily check can
be turned off in Settings, General, Updates, where **Check now** always works.

- It won't update while a printer is printing or paused, a model is being sliced or a
  timelapse video is being made.
- The Mac app, the Windows installers and the Linux AppImage update themselves. The
  Linux `.deb` is left to apt: SpoolBook only says that a new version is out.
- The check asks GitHub for one small file. Nothing about you or your library is sent.

## What a bad download has to get past

| If someone… | What stops it |
| --- | --- |
| changes a download, or puts their own on the release page | Every download must be signed with SpoolBook's update key. The app has the public half built in and throws away anything else. |
| gets into the GitHub account | They can't sign an update: the private key isn't on GitHub. It is in the maintainer's Mac keychain, which asks before each use. |
| offers an old release with a known hole as if it were new | The signature names its version, and the app only accepts a newer one that matches. |
| swaps a Windows or Linux file between the build and the signing | `scripts/publish-update.sh` signs only files that GitHub's build record says came from the Release workflow, run on that tag. |
| swaps the Mac app | The same script signs only an app with the maintainer's Developer ID and Apple's notarization. |
| points the app at another website | The app only downloads from this repository's releases, over HTTPS. |
| hides a trick in the release notes | Notes are shown as text. Links in them aren't clickable. |
| gets a bad package or build action into SpoolBook | See below. |

No check catches everything. A signature proves a download is the one the maintainer
signed, not that the code in it is free of mistakes. That is what the scans are for.

### Scans on every pull request and every week

The **Security checks** workflow runs:

- `npm audit` and `cargo-deny`: fail on packages with known holes, reported as malware,
  or withdrawn by their authors. Rust packages may only come from crates.io.
- `npm audit signatures`: the packages are the ones the npm registry signed.
- Dependency review: what a pull request adds.
- CodeQL: unsafe patterns, code injection among them, in the UI, the Rust code and the
  workflows. Results are in the repository's Security tab.

Also, npm packages can't run their own code while they install (`app/.npmrc`), every
package version is pinned with a checksum in the lock files, and the workflows name
each action by its exact commit.

## Publishing an update

A release reaches people only when someone runs this on the Mac with the key, after
the release page is complete (step 5 in [RELEASING.md](RELEASING.md)):

```sh
scripts/publish-update.sh v0.4.0
```

It checks and signs the files, then puts `latest.json` on the release named `updates`.
That is the file the app reads. `DRY_RUN=1` in front does everything except publish.

To take back an update, delete `latest.json` from the `updates` release. People who
haven't installed it aren't offered it the next time SpoolBook opens. Then release a fixed, higher version: the
app never goes back to a lower one.

## The update key

`scripts/update-key.sh` makes the key (`create`), copies it into the Passwords app and
checks the copy (`backup`), and puts it back on a new Mac (`restore`).

- **Lost for good:** nobody's SpoolBook can update itself any more. Make a new key, put
  its public half in `tauri.conf.json`, and ask everyone to download the next version.
- **Seen by someone else:** they still can't publish to this repository's releases with
  the key alone. Release a version with a new public key, signed with the old key, so
  people move over by updating.
