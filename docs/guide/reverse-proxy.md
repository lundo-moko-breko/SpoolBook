---
chapter: how-to
order: 110
title: How to put the Hub behind a reverse proxy
---

# Put the Hub behind a reverse proxy

If you already run a reverse proxy such as Caddy or nginx on your network, you can put it in front of the SpoolBook Hub so browsers connect to the proxy at a name you own (for example `prints.example.com`) while the proxy talks to the Hub over HTTPS.

Paired phones, connected computers, and Familiars *do not need this* and do not use it. They keep connecting to the Hub directly and trusting the Hub's own certificate.

Keep your proxy on your private network. Do not expose the SpoolBook Hub to the public internet; to reach your workshop away from home, use [Tailscale](away-from-home-tailscale.md) instead.

## Before you configure the proxy

1. Move the Hub off port 443 if the proxy runs on the same computer. In **Hub Settings › Advanced services**, set **Hub port** to **Choose a port** (for example `8443`) so the proxy can use port `443`. See [How to change SpoolBook's ports](change-hub-ports.md).
2. Download the Hub's CA certificate. From the computer running the proxy, save the Hub's certificate from `https://<hub>/spoolbook-ca.crt` (for example `https://workshop.local:8443/spoolbook-ca.crt`) to a folder the proxy can read (such as `/etc/caddy/certs/spoolbook-ca.crt` or `/etc/nginx/certs/spoolbook-ca.crt`).
   - Always verify the Hub's certificate using this CA file. Never disable TLS verification in your proxy.
3. Check four proxy requirements:
   - Connect to the Hub over HTTPS and trust the saved `spoolbook-ca.crt` file.
   - Allow uploads up to 1 GiB (for large 3MF models and timelapse exports).
   - Disable response buffering so live printer camera streams arrive without delay.
   - Allow long requests up to 10 minutes (for slicing, large uploads, and exports).

## Example: Caddy

With a bare domain name like `prints.example.com`, Caddy asks a public certificate authority for a certificate using HTTP or TLS-ALPN challenges by default, which requires the server to be reachable from the internet. Because SpoolBook should stay on your private network, either pass certificate files you already have with `tls <cert> <key>` (shown below) or configure Caddy's [DNS challenge](https://caddyserver.com/docs/automatic-https), which does not require inbound internet access.

In your `Caddyfile`, replace `prints.example.com`, the certificate paths under `/etc/caddy/certs/`, and `workshop.local:8443` with your own values:

```caddyfile
prints.example.com {
    tls /etc/caddy/certs/fullchain.pem /etc/caddy/certs/privkey.pem

    request_body {
        max_size 1GiB
    }

    reverse_proxy https://workshop.local:8443 {
        flush_interval -1
        transport http {
            tls_trust_pool file /etc/caddy/certs/spoolbook-ca.crt
            read_timeout 10m
            write_timeout 10m
            response_header_timeout 10m
        }
    }
}
```

Official Caddy documentation:

- [`reverse_proxy` directive](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) (`flush_interval`, `transport http`, `tls_trust_pool`, timeouts)
- [`request_body` directive](https://caddyserver.com/docs/caddyfile/directives/request_body) (`max_size`, accepts `go-humanize` units such as `1GiB`)
- [`tls` directive](https://caddyserver.com/docs/caddyfile/directives/tls) and [Automatic HTTPS](https://caddyserver.com/docs/automatic-https) (`tls <cert> <key>` and the ACME DNS challenge)

## Example: nginx

In your nginx server block, replace `prints.example.com`, the certificate paths under `/etc/nginx/certs/`, and `workshop.local:8443` with your own values (`client_max_body_size 1G` is 1 GiB in nginx):

```nginx
server {
    listen 443 ssl;
    server_name prints.example.com;

    ssl_certificate     /etc/nginx/certs/fullchain.pem;
    ssl_certificate_key /etc/nginx/certs/privkey.pem;

    client_max_body_size 1G;

    location / {
        proxy_pass https://workshop.local:8443;
        proxy_http_version 1.1;

        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        proxy_ssl_trusted_certificate /etc/nginx/certs/spoolbook-ca.crt;
        proxy_ssl_verify on;
        proxy_ssl_server_name on;

        proxy_buffering off;
        proxy_read_timeout 10m;
        proxy_send_timeout 10m;
    }
}
```

Official nginx documentation:

- [`ngx_http_proxy_module`](https://nginx.org/en/docs/http/ngx_http_proxy_module.html) (`proxy_pass`, `proxy_ssl_trusted_certificate`, `proxy_ssl_verify`, `proxy_ssl_server_name`, `proxy_buffering`, `proxy_read_timeout`, `proxy_send_timeout`)
- [`ngx_http_core_module`](https://nginx.org/en/docs/http/ngx_http_core_module.html) (`client_max_body_size`)

## Related guides

- [How to use your own certificate](use-own-certificate.md) — Give the Hub your own certificate directly without a proxy
- [How to change SpoolBook's ports](change-hub-ports.md) — Free up port 443 for a proxy on the same computer
- [Use SpoolBook away from home with Tailscale](away-from-home-tailscale.md) — Reach your Hub remotely without opening it to the internet
