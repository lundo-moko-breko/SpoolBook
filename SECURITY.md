# Security

SpoolBook runs on your own computers and network. The Hub serves your library to paired devices over HTTPS with its own certificate.

## Reporting a problem

Please don't open a public issue for a security problem. Report it privately instead, through GitHub's **Report a vulnerability** button on this repository's **Security** tab.

Include what you found, how to reproduce it, and what someone could do with it. You'll get a reply as soon as possible. Fixes are credited unless you'd rather stay anonymous.

## Scope

Of most interest:

- the Hub: pairing, its certificate, access to the library
- anything that could leak credentials or personal data
- updates: anything that could get SpoolBook to install something we didn't sign ([how updates are protected](docs/UPDATES.md))
- plug-ins: anything that lets one read, change or reach more than the person allowed, or gets one into the checked list without our signature ([how that works](docs/PLUGINS.md#how-it-is-kept-safe))
- writing to NFC tags or slicer folders
