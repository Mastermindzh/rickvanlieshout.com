---
title: "Homelab in Git, Part 5: Managing Secrets with SOPS and age"
date: 2026-11-21
template: post
draft: false
category: homelab
tags:
  - homelab
  - gitops
  - komodo
  - sops
  - age
description: "Encrypt homelab secrets in Git with SOPS and age, and let Komodo decrypt them when deploying your Docker Compose stacks."
socialImage: "./../homelab-in-git-part-1-infrastructure-as-code/media/series-social.png"
---

We've been putting off secrets for four posts. Time to fix that.

In [Part 4](/posts/2026/homelab-in-git-part-4-traefik-https/), we entered a Cloudflare token through Komodo's UI before deploying Traefik. It works, but the repository doesn't contain **everything** needed to recreate that stack, secrets still have to be entered manually through the UI.

In this post we'll take an existing Komodo setup and use SOPS paired with age to encrypt secrets in our git repository, commit the encrypted file alongside the application, and let Komodo decrypt it during deployment. Adding a secret and the stack that uses it can then happen in the same commit, eliminating the need for manual steps entirely.

## In this series

1. [Infrastructure as Code](/posts/2026/homelab-in-git-part-1-infrastructure-as-code/)
2. [Bootstrapping Komodo](/posts/2026/homelab-in-git-part-2-bootstrapping-komodo/)
3. [Defining Komodo Resources in TOML](/posts/2026/homelab-in-git-part-3-komodo-toml/)
4. [Real Domains and HTTPS with Traefik](/posts/2026/homelab-in-git-part-4-traefik-https/)
5. **Managing Secrets with SOPS and age (this post)**

## What you'll need

A working Komodo setup with a TOML-based pull from a git repository.
If you've followed along with the series continue with the same `YOUR_USER/homelab` repository on `main`, the `lab` server at `192.168.1.50`, and the working `poll-git` procedure.

The commands below use a Linux workstation, including Ubuntu under WSL, and our Ubuntu server. You'll also need somewhere to back up private keys independently of Git, such as a password manager.

## 1. Install the tools and create two keys

[SOPS](https://github.com/getsops/sops) is our secret editor, but we can use any sops-supported editor (such as a vscode plugin). [age](https://github.com/FiloSottile/age) supplies the encryption identities. Important to know is that, much like with SSH, each identity has a public recipient key and a private key. The latter of which you **must** keep out of Git and **private**

We'll use one identity for you and another for `lab`. Either can decrypt the files intended for that host, so losing the server doesn't also mean losing access to its secrets. That'll look something like this:

![SOPS and age: personal and host identities decrypting the same encrypted file](./media/sops-age-explainer.png)

**On your computer**, install age. On Ubuntu:

```bash
sudo apt update
sudo apt install -y age curl
```

Save <a href="./examples/install-sops.sh" download="install-sops.sh" target="_blank" rel="noopener noreferrer">install-sops.sh</a> as `komodo/install-sops.sh` in your repository. Read it, then run it from the repository root:

```bash
bash komodo/install-sops.sh
```

The script installs SOPS `3.13.3` to `/usr/local/bin/sops`, checking the downloaded Linux amd64 or arm64 binary against its release checksum. When changing versions, update both the version and checksum from the [official release](https://github.com/getsops/sops/releases/tag/v3.13.3).

Create your personal identity and a separate host identity outside the repository:

```bash
install -d -m 0700 "$HOME/.config/sops/age"
(umask 077; age-keygen -o "$HOME/.config/sops/age/keys.txt")
(umask 077; age-keygen -o "$HOME/.config/sops/age/lab.key")
export SOPS_AGE_KEY_FILE="$HOME/.config/sops/age/keys.txt"

age-keygen -y "$HOME/.config/sops/age/keys.txt"
age-keygen -y "$HOME/.config/sops/age/lab.key"
```

If you already have a personal identity, skip the `keys.txt` generation commands.
The `age-keygen` commands print only the public recipients, each starting with `age1`, no private key is shown. Do make sure to back up both complete private key files in your password manager before continuing. (losing these will mean losing all your secrets!)

## 2. Encrypt a test value

From the `homelab` repository root, create `.sops.yaml` with your two public recipients:

```yaml
creation_rules:
  - path_regex: ^services/.*\/secrets\.sops\.env$
    age: >-
      age1REPLACE_WITH_YOUR_PERSONAL_RECIPIENT,
      age1REPLACE_WITH_YOUR_LAB_RECIPIENT
```

This rule covers the stacks under `services/`. If you have multiple hosts, I suggest using separate path rules and host recipients so each server can decrypt only its own files.

Create the echo application's encrypted file:

```bash
sops edit services/echo-demo/secrets.sops.env
```

In the editor, replace the sample contents with:

```dotenv
SOPS_CANARY=homelab-canary-one
```

Save and close. Open the resulting file normally: the value should now start with `ENC[`. The variable name remains readable, along with SOPS metadata. This dummy value gives us something safe to look for while checking the setup. Here's mine, side-by-side:

![side-by-side terminal view with the unecrypted secret file on the left and an encrypted view of that same file on the right](./media/sops-secrets.png)

Our existing `.gitignore` ignores `.env` and `.env.*`, but specifically allows `secrets.sops.env` so you should be able to commit it. Just remember (in fear of repeating myself too often...) **keep the private keys outside the repository**. During `sops edit`, your editor handles plaintext, so make sure to avoid editor backups or cloud syncing for its temporary files.

## 3. Give Periphery the host key

**On your computer**, copy the installer and host identity over SSH:

```bash
ssh labadmin@192.168.1.50 'install -d -m 0700 ~/sops-bootstrap'
scp komodo/install-sops.sh "$HOME/.config/sops/age/lab.key" \
  labadmin@192.168.1.50:sops-bootstrap/
ssh labadmin@192.168.1.50
```

**On the server**, install them:

```bash
bash ~/sops-bootstrap/install-sops.sh
sudo install -d -o root -g root -m 0700 /etc/komodo/sops
sudo install -o root -g root -m 0400 ~/sops-bootstrap/lab.key /etc/komodo/sops/age.key
rm ~/sops-bootstrap/lab.key
exit
```

**Back on your computer**, edit `komodo/compose.yml`. Add this environment entry and these two volumes to the existing `periphery` service, preserving its other settings:

```yaml
services:
  periphery:
    environment:
      SOPS_AGE_KEY_FILE: /etc/sops/age.key
    volumes:
      - /usr/local/bin/sops:/usr/local/bin/sops:ro
      - /etc/komodo/sops/age.key:/etc/sops/age.key:ro
```

This is a fragment to merge, not a replacement Compose file. Keep the HTTPS changes from Part 4. Only Periphery needs the identity; don't put it in `/config/keys`. (Core also mounts that and doesn't need the key).

Copy the updated bootstrap file to the server and recreate Komodo so it works with the new setup:

```bash
scp komodo/compose.yml labadmin@192.168.1.50:sops-bootstrap/compose.yml
ssh labadmin@192.168.1.50
sudo install -o root -g root -m 0644 ~/sops-bootstrap/compose.yml /opt/homelab/compose/komodo/compose.yml
cd /opt/homelab/compose/komodo
sudo docker compose up -d --no-deps periphery
exit
```

In Komodo, open the `lab` server terminal and run:

```bash
sops --version --disable-version-check
test -r "$SOPS_AGE_KEY_FILE" && echo "Host key is readable"
```

Use that terminal for commands inside Periphery. The read-only `/proc` mount in our setup can cause AppArmor errors with `docker exec`.

## 4. Deploy the canary

In `services/echo-demo/compose.yml`, add an environment entry under the existing `echo` service:

```yaml
environment:
  SOPS_CANARY: ${SOPS_CANARY}
```

In `komodo/lab.toml`, add these fields inside the echo stack's existing `[stack.config]`, before its `environment` multiline string:

```toml
config_files = [{ path = "secrets.sops.env", requires = "Redeploy" }]
compose_cmd_wrapper = "sops exec-env secrets.sops.env '[[COMPOSE_COMMAND]]'"
compose_cmd_wrapper_include = ["up", "run"]
destroy_before_deploy = false
```

`config_files` tells Komodo that changing the encrypted file requires a redeployment. The `compose_cmd_wrapper` decrypts its values into the Compose process's environment without writing a plaintext dotenv file. If decryption fails, the wrapped command doesn't run. Keeping `destroy_before_deploy` false avoids taking down the old containers first.

The choice of commands (in `compose_cmd_wrapper_include`) matters: **don't add `config` to the wrapper list**. Komodo stores the resolved Compose configuration in its database. Running that step with decrypted secrets would store their values too. The unwrapped `config` step will warn that `SOPS_CANARY` is unset; that's expected. Use `${SOPS_CANARY}`, not `${SOPS_CANARY:?}`, so that preliminary step can finish. These settings are documented in Komodo's [stack configuration](https://github.com/moghtech/komodo/blob/v2.3.4/client/core/rs/src/entities/stack.rs).

Review the diff and push from your repository root:

```bash
git add .sops.yaml komodo/install-sops.sh komodo/compose.yml komodo/lab.toml \
  services/echo-demo/compose.yml services/echo-demo/secrets.sops.env
git diff --cached
git commit -m "Deploy encrypted stack secrets with SOPS"
git push
```

Run `poll-git` in Komodo, or wait for its schedule. The echo deployment should succeed with `sops exec-env` wrapping `up`. On the server, check the dummy value without printing the container's full environment:

```bash
sudo docker inspect echo-demo-echo-1 --format '{{json .Config.Env}}' \
  | grep -o 'SOPS_CANARY=homelab-canary-one'
```

Expect that one assignment. Check Komodo's update log and deployed Compose configuration too: neither should contain `homelab-canary-one`.

**note**: <br />
Docker still stores the runtime environment in container metadata. Anyone with root or Docker API access can read it, and applications can also expose their own environment if they choose. Our echo image even has an environment-display endpoint (without permissions), so only give it dummy values. Encryption here protects the Git contents; it doesn't hide credentials from the machine running them.

## 5. Move the Cloudflare token into Git

Create the proxy's encrypted file on your computer:

```bash
sops edit services/reverse-proxy/secrets.sops.env
```

In the editor, enter `CF_DNS_API_TOKEN=your-actual-token`, then save. Use the token from Part 4. Keep the real value out of shell commands and commit messages.

Add the same four stack settings from step 4 to the `reverse-proxy` stack in `komodo/lab.toml`:

```toml
config_files = [{ path = "secrets.sops.env", requires = "Redeploy" }]
compose_cmd_wrapper = "sops exec-env secrets.sops.env '[[COMPOSE_COMMAND]]'"
compose_cmd_wrapper_include = ["up", "run"]
destroy_before_deploy = false
```

and remove this line from its `environment` string:

```dotenv
CF_DNS_API_TOKEN = [[CF_DNS_API_TOKEN]]
```

Keep `HOST_IP`, `APP_DATA`, `LAB_DOMAIN`, and `ACME_EMAIL` as those are proper variables, not secrets. The Traefik Compose file already uses `${CF_DNS_API_TOKEN}`, so it needs no change. We can add and commit the files:

```bash
git add services/reverse-proxy/secrets.sops.env komodo/lab.toml
git diff --cached
git commit -m "Read the Cloudflare token from SOPS"
git push
```

Run `poll-git`, confirm Traefik redeploys successfully, and open `https://echo.lab.example.com` and `https://komodo.lab.example.com`, both of them should still work! But make sure to check Traefik's logs for errors as well as SSL certs might have long lifetimes.

Once you've confirmed the migration, delete the obsolete `CF_DNS_API_TOKEN` variable in Komodo. Earlier backups or stored configurations may still contain its old value. Rotate the token in Cloudflare and update the encrypted file if you need those copies to become unusable.

## Changing secrets and adding keys

To give another age key access, generate an identity as in step 1 and add its **public recipient** to the matching rule in `.sops.yaml`. Keep the existing recipients unless you're removing their access (e.g. new computer). Then run this for each affected file, using a key that can already decrypt it:

```bash
sops updatekeys -y services/reverse-proxy/secrets.sops.env
```

Commit and push `.sops.yaml` and the updated encrypted files. If the new identity is for a server, install its private key as shown in step 3.

Optionally, rotate the file's encryption key too:

```bash
sops rotate -i services/reverse-proxy/secrets.sops.env
```

Commit and push that change as well. Note that this rotates the SOPS data key, not the passwords or tokens inside the file.

That completes the series. We now have a repository containing the bootstrap configuration, application definitions, deployment procedure, routing, and encrypted application secrets. The next application gets a directory under `services/` and a stack in `komodo/lab.toml`. Push it, let `poll-git` run, and check the deployment.

Took us a bit of setup but the result is fantastically simple to work with!
