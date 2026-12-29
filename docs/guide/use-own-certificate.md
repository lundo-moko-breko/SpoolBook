---
chapter: how-to
order: 100
title: How to use your own certificate
---

# Use your own certificate

You can give the Hub a TLS certificate for a domain name you own so you can open SpoolBook in a web browser without a security warning.

Paired phones, connected computers, and Familiars *do not need this* and do not use it. They keep trusting the Hub's own certificate automatically.

## When you want this (and when you do not)

Use your own certificate when:

- You open SpoolBook in a browser on your network using a name you own, such as `prints.example.com`, and want the browser to trust it without warnings.
- You already manage certificates for your local network (for example, with Let's Encrypt DNS-01 or a private CA whose root your browsers trust).

You do not need this if:

- You only use the SpoolBook desktop app, the iPhone or Android app, or Familiars — they already trust the Hub's own certificate.
- You put a reverse proxy in front of the Hub and let the proxy handle browser certificates instead. See [How to put the Hub behind a reverse proxy](reverse-proxy.md).

## What you need before starting

1. A name you own that points to the Hub's computer on your network. Setting up DNS (local DNS, split-horizon DNS, or a DNS record pointing to your local address) is up to you — SpoolBook does not change your DNS records.
2. The Hub running on this computer. Turn the Hub on before adding a certificate.
3. Two PEM files for that name:
   - The *certificate file* (the full chain, such as `~/certs/fullchain.pem`), starting with `-----BEGIN CERTIFICATE-----`.
   - The *private key file* (such as `~/certs/privkey.pem`), unencrypted.

### What SpoolBook cannot read yet

- PKCS#12 bundles (`.pfx` or `.p12` files) — convert them to separate PEM certificate and key files first.
- Password-protected private keys — decrypt the key file before adding it, or store an unencrypted key in a protected folder.
- Automatic certificate requests (ACME / Let's Encrypt built into SpoolBook) are planned for later.

## Add your certificate

Open **Hub Settings › Advanced services** on the computer hosting the Hub, then scroll to **Your own certificate**:

1. Click **Add a certificate…**.
2. Choose your certificate file and your private key file. Once both are selected, SpoolBook checks them and shows the host names on the certificate, the issuer, and the expiry date (or an error if something does not match).
   - If the certificate includes names the Hub uses itself (such as `workshop.local` or a Tailscale name), SpoolBook notes that the Hub keeps its own certificate for those names.
3. Choose how SpoolBook should store the certificate:
   - **Keep a copy in SpoolBook** (default) — SpoolBook copies the certificate and stores the private key in this computer's keychain. You can delete or move the original files afterward.
   - **Follow these files** — SpoolBook remembers the file paths and checks them again every hour. Choose this when a tool such as certbot renews the files in place.
4. Click **Use this certificate**.

Once saved, SpoolBook shows the browser addresses for your certificate. Plain host names appear as links you can open or copy; wildcard names (such as `*.shop.example.com`) appear as text because you pick the first part of the name yourself.

## Renewing or replacing a certificate

- If you chose **Follow these files**, let your renewal tool update the files at the same paths. SpoolBook checks every hour and picks up the new certificate automatically. If a renewal fails or a file is missing, SpoolBook shows the error and keeps using the earlier certificate until it is fixed.
- If you chose **Keep a copy in SpoolBook**, click **Replace…** before the certificate expires and choose the renewed files.
- When fewer than 14 days remain, SpoolBook shows a warning. If a certificate expires, the Hub goes back to using its own certificate until you replace it.

## Removing your certificate

Open **Hub Settings › Advanced services**, go to **Your own certificate**, and click **Remove**. Confirm when asked.

The Hub immediately goes back to using its own certificate for browser connections. Paired phones, connected computers, and Familiars are not affected.

## Related guides

- [How to put the Hub behind a reverse proxy](reverse-proxy.md) — Use Caddy or nginx in front of the Hub
- [How to change SpoolBook's ports](change-hub-ports.md) — Move the Hub to another port when needed
- [Use SpoolBook away from home with Tailscale](away-from-home-tailscale.md) — Reach your Hub remotely without exposing it to the internet
