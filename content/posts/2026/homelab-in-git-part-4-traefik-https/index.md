---
title: "Homelab in Git, Part 4: Real Domains and HTTPS with Traefik"
date: 2026-11-17
template: post
draft: false
category: homelab
tags:
  - homelab
  - gitops
  - docker
  - komodo
  - traefik
  - cloudflare
description: "Deploy Traefik through Komodo and use Cloudflare DNS validation to give local homelab services trusted HTTPS certificates."
socialImage: "./../homelab-in-git-part-1-infrastructure-as-code/media/series-social.png"
---

Our echo application now deploys from Git, but we're still opening it through an IP address and a port. That gets old pretty quickly once you have more than a few services.

In this part, we'll put Traefik in front of the applications and use names like `echo.lab.example.com`. We'll also get a trusted certificate, so the browser doesn't complain every time we open something.
Note that having an SSL certificate doesn't mean the application is public to the internet, it can stay on your LAN if you desire.

## In this series

1. [Infrastructure as Code](/posts/2026/homelab-in-git-part-1-infrastructure-as-code/)
2. [Bootstrapping Komodo](/posts/2026/homelab-in-git-part-2-bootstrapping-komodo/)
3. [Defining Komodo Resources in TOML](/posts/2026/homelab-in-git-part-3-komodo-toml/)
4. **Real Domains and HTTPS with Traefik (this post)**
5. [Managing Secrets with SOPS and age](/posts/2026/homelab-in-git-part-5-secrets-with-sops-and-age/)

## What you'll need

Continue from [Part 3](/posts/2026/homelab-in-git-part-3-komodo-toml/), with the `lab` sync and `poll-git` procedure working. We'll use the same host at `192.168.1.50` and the `external` Docker network.

You'll need a domain with its authoritative DNS managed by Cloudflare. Replace `example.com` everywhere below with that domain. `lab.example.com` will be our homelab subdomain, and ports 80 and 443 must be free on the server.

There are two separate DNS jobs:

| Job                                            | Who handles it          |
| ---------------------------------------------- | ----------------------- |
| Send your browser to the homelab IP            | Your local DNS server   |
| Prove ownership of the domain for certificates | Cloudflare's public DNS |

Traefik uses Cloudflare's API to create the temporary DNS records needed by Let's Encrypt. This is [DNS-01 validation](https://doc.traefik.io/traefik/reference/install-configuration/tls/certificate-resolvers/acme/#dnschallenge), which doesn't require an inbound connection to your application.

This is what that looks like in image form (thanks AI):
![visual layout of the two DNS jobs discussed](./media/2-dns-path.png)

## 1. Make the names resolve locally

Your browser needs to translate `echo.lab.example.com` into the server's LAN address. Creating a certificate won't do that for us, and your router won't automatically know these names either.

### Configure your local DNS server

Start with your router's administration page. Look under **LAN**, **DNS**, or **DHCP** for a feature called something like *local DNS records*, *host overrides*, or *DNS rewrites*. The name depends on the router.

If your router supports local records, add these two entries, if you do it like this you'd need to add another entry per hostname. Alternatively you can use a wildcard ("*") instead for the name.
Choose record type **A** if it asks:

| Name                     | Address             | IP             | Description                                          |
| ------------------------ | ------------------- | -------------- | ---------------------------------------------------- |
| `A`                      | `*.lab.example.com` | `192.168.1.50` | Wildcard, will route anything under .lab.example.com |
| `echo.lab.example.com`   | `192.168.1.50`      | -              | Manual alternative for the echo address              |
| `komodo.lab.example.com` | `192.168.1.50`      | -              | Manual alternative for the komodo address            |

Use your own domain and server address. Enter just the hostname, without `https://` or a port.
I'd suggest using the wildcard if possible, that removes the need to manually create new records per service.

If your router doesn't offer this feature, you'll need a local DNS service such as Pi-hole or AdGuard Home. That is a separate setup step. [AdGuard Home's getting-started guide](https://github.com/AdguardTeam/AdGuardHome/wiki/Getting-Started) covers installation and connecting your devices. Once installed, add the entries above using its local records or DNS rewrites feature.

Next, make sure your devices actually use that resolver:

1. In your router's **LAN/DHCP settings**, set the DNS server handed out to clients to your local resolver's LAN IP. If the router itself holds the records, use the router's IP (so not 8.8.8.8).
2. Save, then reconnect your computer to the network so it picks up the settings. If the router doesn't allow this change, set the DNS server manually in your computer's network connection settings.
3. Keep public resolvers such as `1.1.1.1` as **upstreams** of your local resolver. Don't add one as a client's secondary DNS server: clients may use it for these names too, and it won't have your local records.

On a Linux computer you can check both names:

```bash
getent ahostsv4 echo.lab.example.com
getent ahostsv4 komodo.lab.example.com
```

Both should return `192.168.1.50`. Traefik doesn't need to be running for this check (only for SSL).

I'm using Adguard as my DNS and there it's configured like this:

![screenshot of adguard with a dns rewrite for local mastermindzh.dev domain](./media/dns-rewrite.png)

### Using a wildcard record in Cloudflare

You can also put the wildcard in public DNS instead of managing local records. In your Cloudflare `example.com` zone, add an **A** record named `*.lab`, pointing to `192.168.1.50`, with proxy status set to **DNS only**. Cloudflare documents the name syntax in its [wildcard DNS guide](https://developers.cloudflare.com/dns/manage-dns-records/reference/wildcard-dns-records/).

The DNS answer will be public, but that private IP is still only reachable on your LAN or through a VPN into it. Some resolvers block public DNS answers containing private addresses through DNS rebinding protection. If yours does, use the local DNS approach above or a domain-specific exception. You don't need to change your clients' DNS settings for this public-record approach.

For the lab that would look roughly like this:

![picture of the cloudflare UI where an A-record is being added](./media/cloudflare-dns.png)

### Using a hosts file instead

For a quick test, you can skip running a local DNS server and map the names on one computer. I wouldn't use this as the permanent setup: every device needs its own entries, and each new application or IP change means editing them again.

**On your PC**, open the hosts file:

```bash
sudo nano /etc/hosts

# for windows edit:
# C:\Windows\System32\drivers\etc\hosts
```

Keep its existing contents and add:

```text
192.168.1.50 echo.lab.example.com komodo.lab.example.com
```

Save with **Ctrl+O**, press **Enter**, and exit with **Ctrl+X**. Run the same `getent` checks above to verify the entries. Tools such as `dig` and `nslookup` query DNS directly, so they aren't suitable for checking hosts-file changes.

Hosts files don't support wildcard entries. Remove these overrides when you switch to local DNS so stale entries don't keep pointing at an old address.

## 2. Give Traefik access to Cloudflare

Create a Cloudflare API token with **Zone → DNS → Edit** and **Zone → Zone → Read**, scoped to your specific domain. Use a token, not the account's Global API Key. Traefik's ACME library documents these permissions in its [Cloudflare provider guide](https://go-acme.github.io/lego/dns/cloudflare/).

Here's an example token:

![cloudflare API token creation screen](./media/zone-api-token.png)

In Komodo, open **Settings → Variables**, create `CF_DNS_API_TOKEN`, paste the token, and mark it as a **secret**. Do this before pushing the Traefik stack.

Yes, this is the manual prerequisite we've been putting off. The reference can live in TOML, but the value must exist before deployment. Part 5 replaces this UI step with SOPS and age. Committing the token to a private repository would still leave it readable in clones and history.

## 3. Add the reverse proxy stack

In `homelab`, create `services/reverse-proxy/compose.yml` using <a href="./examples/compose.yml" download="compose.yml" target="_blank" rel="noopener noreferrer">this Compose file</a>.

It uses Traefik `v3.6.22` and keeps the startup settings in the Compose `command` block. That means a settings change is also a Compose change, which our existing polling procedure already tracks.

The important bits are:

- The Docker provider watches container labels on the shared `external` network.
- `exposedByDefault=false` means a container needs `traefik.enable=true` to be routed.
- Port 80 redirects to HTTPS on port 443.
- The HTTPS entrypoint uses the Cloudflare certificate resolver and requests `lab.example.com` plus `*.lab.example.com`.
- Certificate state is stored under `/opt/homelab/appdata/traefik`.

The [Docker provider](https://doc.traefik.io/traefik/reference/install-configuration/providers/docker/) needs access to the Docker API. The socket mount in this example is read-only as a filesystem mount, but that doesn't make the API itself read-only; treat Traefik as a trusted component on this host.

Append the following to `komodo/lab.toml`, or download <a href="./examples/traefik-stack.toml" download="traefik-stack.toml" target="_blank" rel="noopener noreferrer">the stack definition</a>. Keep the existing sync, variables, echo stack, and procedure.

```toml
[[stack]]
name = "reverse-proxy"
deploy = true
[stack.config]
server = "lab"
git_provider = "github.com"
git_account = "YOUR_USER"
repo = "YOUR_USER/homelab"
branch = "main"
run_directory = "services/reverse-proxy"
file_paths = ["compose.yml"]
env_file_path = ".komodo.env"
auto_update = false
environment = """
HOST_IP = [[HOST_IP]]
APP_DATA = /opt/homelab/appdata
LAB_DOMAIN = lab.example.com
ACME_EMAIL = you@example.com
CF_DNS_API_TOKEN = [[CF_DNS_API_TOKEN]]
"""
```

Replace the account, domain, email, and any custom data path. Remove `git_account` if you're using an anonymous public repository. The token reference stays exactly as written; its value comes from Komodo.

On the server, prepare certificate storage:

```bash
sudo install -d -o root -g root -m 0700 /opt/homelab/appdata/traefik
sudo touch /opt/homelab/appdata/traefik/acme.json
sudo chmod 0600 /opt/homelab/appdata/traefik/acme.json
```

Use your chosen application data path if it differs. Preserve `acme.json` across deployments: it holds certificate and account keys. Don't put it in Git or delete it each time you retry a deployment.

Commit and push from `homelab`:

```bash
git add services/reverse-proxy/compose.yml komodo/lab.toml
git commit -m "Deploy Traefik with Cloudflare certificate validation"
git push
```

Let `poll-git` run, or execute that procedure in the UI to skip the wait. The `reverse-proxy` stack should appear and start. It doesn't have an application route yet, so an HTTP 404 at this point isn't surprising.

## 4. Route the echo application

Replace `services/echo-demo/compose.yml` with <a href="./examples/echo-compose.yml" download="compose.yml" target="_blank" rel="noopener noreferrer">this version</a>, using your domain in the Host rule:

```yaml
name: echo-demo

services:
  echo:
    image: traefik/whoami:v1.11.0
    hostname: deployed-from-git
    restart: unless-stopped
    networks:
      - external
    labels:
      traefik.enable: "true"
      traefik.docker.network: external
      traefik.http.routers.echo.rule: Host(`echo.lab.example.com`)
      traefik.http.routers.echo.entrypoints: websecure
      traefik.http.services.echo.loadbalancer.server.port: "80"

networks:
  external:
    external: true
    name: external
```

The labels tell Traefik which hostname to accept and which container port to use. TLS comes from the `websecure` entrypoint configuration. The old published `8080` port is gone; Traefik reaches the container directly over the shared network.

Commit and push the file. After the next deployment, open `https://echo.lab.example.com`. Certificate issuance may take a little longer than container startup while the DNS challenge completes.

To test independently of your local DNS settings, run this from your computer:

```bash
curl --resolve echo.lab.example.com:443:192.168.1.50 https://echo.lab.example.com
```

Replace both occurrences of the hostname. This sends the request to the specified IP while still checking the certificate for the domain. Don't add `-k`; a trusted certificate is part of what we're verifying.

The wildcard covers `echo.lab.example.com` and `komodo.lab.example.com`, but not a deeper name such as `api.echo.lab.example.com`.

## 5. Put Komodo behind HTTPS too

Komodo was bootstrapped outside its own application sync, so edit `komodo/compose.yml` in **`homelab`**. Add these labels under the `core` service:

```yaml
    labels:
      traefik.enable: "true"
      traefik.docker.network: external
      traefik.http.routers.komodo.rule: Host(`komodo.lab.example.com`)
      traefik.http.routers.komodo.entrypoints: websecure
      traefik.http.services.komodo.loadbalancer.server.port: "9120"
```

Change Core's existing `KOMODO_HOST` environment value to `https://komodo.lab.example.com`. Core already joins `external` in the Part 2 file. Decide wether to remove or keep the direct port mapping. It might be useful if Traefik ever fails, but it isn't required anymore.

From `homelab`, copy the updated file and apply it:

```bash
scp komodo/compose.yml labadmin@192.168.1.50:komodo-bootstrap/compose.yml
ssh labadmin@192.168.1.50
sudo install -m 0644 ~/komodo-bootstrap/compose.yml /opt/homelab/compose/komodo/compose.yml
cd /opt/homelab/compose/komodo
sudo docker compose up -d
```

Open `https://komodo.lab.example.com`, log in, and check that `lab` reconnects.

## If it doesn't work

| Symptom                                          | Where to look                                                                             |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| Name doesn't resolve, but `curl --resolve` works | Local DNS, hosts file, or browser DNS settings                                            |
| Traefik won't start                              | Port 80/443 conflicts, the `external` network, or certificate directory permissions       |
| Default/untrusted certificate                    | Traefik logs, Cloudflare permissions, zone ownership, and outbound DNS/HTTPS connectivity |
| HTTP 404                                         | The Host rule, `traefik.enable`, and whether the container is healthy                     |
| HTTP 502                                         | The service's internal port and shared Docker network                                     |

## Next: Secrets management

Adding another route now means adding labels to its Compose file and pushing a commit. Traefik discovers the container and handles TLS.

The remaining awkward bit is that Cloudflare token we entered in the UI. In [Part 5](/posts/2026/homelab-in-git-part-5-secrets-with-sops-and-age/), we'll encrypt secrets in Git and let Periphery decrypt them when it runs Compose, so adding a secret and its consuming stack can happen together in a single commit and we won't have to interact with a UI at all.
