---
title: "Homelab in Git, Part 1: Infrastructure as Code"
date: 2026-11-10
template: post
draft: false
category: homelab
tags:
  - homelab
  - gitops
  - iac
  - docker
description: "Prepare a Docker host step by step for a GitOps homelab with Komodo, Traefik, and encrypted secrets."
socialImage: "./media/series-social.png"
---

One of the annoying things about running a homelab is that setting something up and remembering how you set it up are two very different things.

You start a container, change a setting, fix a permission, and eventually everything works. A few months later you want to move it to another machine. Which directories did it need? Where did that environment variable come from? Did you ever write down the command that fixed it?

I've written about infrastructure as code in my homelab before. In this series, I want to turn that idea into something you can follow along with, starting from a fresh (Ubuntu) server. The goal is to put the configuration in Git and have the homelab apply changes from there. We'll use Docker Compose for applications, Komodo to deploy them, and Traefik with Cloudflare DNS for HTTPS. The final part will tackle secrets using SOPS and age.

The blog is split into 5 parts and in this part, we'll prepare the host.
Below is an illustration of what the eventual system will end up like.

![An image depicting the eventual architecture that we'll achieve with the series.](./media/series-goal.png)

## In this series

The series has five parts:

1. **Infrastructure as Code (this post):** prepare a Docker host and record its setup.
2. **[Bootstrapping Komodo](/posts/2026/homelab-in-git-part-2-bootstrapping-komodo/):** install the deployment system and run our first application.
3. **[Defining Komodo Resources in TOML](/posts/2026/homelab-in-git-part-3-komodo-toml/):** manage stacks and deployment automation through Git.
4. **[Real Domains and HTTPS with Traefik](/posts/2026/homelab-in-git-part-4-traefik-https/):** give applications proper names and certificates.
5. **[Managing Secrets with SOPS and age](/posts/2026/homelab-in-git-part-5-secrets-with-sops-and-age/):** replace the temporary secrets workflow.

We'll keep using one small echo application as the example. That lets us see what each piece adds without also having to learn how to administer a complicated application.

In it I will use the following definitions:

- **Infrastructure as code** means describing infrastructure in files we can review and version. Docker Compose files are an example.
- **GitOps** adds a workflow that takes the desired configuration from Git and applies it to the running environment.

## What you'll need

These instructions target a **fresh Ubuntu Server 24.04 LTS machine**, either physical or virtual.
Install Ubuntu like you normally would make sure OpenSSH is enabled and create a regular user that can run `sudo`. <br />
The server needs outbound internet access and a stable LAN address. A DHCP reservation on your router is fine.

On your own computer, you'll need Git, an SSH client, and a terminal. The local shell examples work in Bash, including an Ubuntu terminal under WSL. I'm assuming you're comfortable editing files and have used Git and Docker Compose before.

Here are the example values we'll use:

| Setting                 | Example                | Description                                                                   |
| ----------------------- | ---------------------- | ----------------------------------------------------------------------------- |
| Server address          | `192.168.1.50`         | Your server's LAN address                                                     |
| SSH user                | `labadmin`             | The user created during Ubuntu installation                                   |
| Host label              | `lab`                  | A name we'll use in our notes and in Komodo                          |
| Bootstrap Compose files | `/opt/homelab/compose` | Where we'll store bootstrap Compose files, starting with Komodo               |
| Application data        | `/opt/homelab/appdata` | Persistent application data stored through bind mounts, a prime backup target |
| Shared Docker network   | `external`             | Connects Traefik to the applications it routes traffic to                     |

The label `lab` doesn't need to resolve in DNS. We'll connect using the IP address for now. You won't need a domain or Cloudflare account until Part 4.

## 1. Create a place to record the setup

**On your computer**, create a repository. We'll use this same `homelab` repository throughout the series for host notes, bootstrap files, and application stacks:

```bash
mkdir homelab
cd homelab
git init -b main
mkdir docs
```

Create `.gitignore` with:

```gitignore
.env
.env.*
!.env.example
secrets/
```

The ignore rules are a convenience, not secret detection. We'll keep passwords, tokens, and private keys out of this repository. If we add an `.env.example`, it will contain placeholders only.

Create `docs/host.md` and record your choices (trust me on this one...):

```markdown
# Homelab host

- Label: lab
- OS: Ubuntu Server 24.04 LTS
- Address: 192.168.1.50
- SSH user: labadmin
- Bootstrap Compose directory: /opt/homelab/compose
- Application data directory: /opt/homelab/appdata
- Shared Docker network: external

## Setup

Record the commands used to install Docker and prepare this host here.

## Custom stuff

List anything you've done to this server to make it work.
Things like assigning static ips, mounting external drives, or even setting up cloud storage
```

## 2. Connect to the host

**On your computer**, connect using your actual username and address:

```bash
ssh labadmin@192.168.1.50
```

On the first connection, SSH asks whether you trust the server's host key. Compare the fingerprint with the one shown by this command on the server:

```bash
sudo ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
```

## 3. Install Docker and the Compose plugin

We'll use Docker's APT repository. The installation follows the [official Ubuntu instructions](https://docs.docker.com/engine/install/ubuntu/); consult those first if your host already has Docker or a conflicting container runtime installed.

Install the prerequisites and repository signing key:

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl
sudo install -d -m 0755 /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg \
  -o /etc/apt/keyrings/docker.asc
sudo chmod 0644 /etc/apt/keyrings/docker.asc
```

Add the package source. `Suites` uses your Ubuntu release's codename: `noble` for 24.04. If you're using a newer release, check [Docker's supported Ubuntu versions](https://docs.docker.com/engine/install/ubuntu/#os-requirements) and replace `noble` with your host's `VERSION_CODENAME` from `/etc/os-release`. The architecture is read straight from the host:

```bash
sudo tee /etc/apt/sources.list.d/docker.sources > /dev/null <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: noble
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
```

Then install and start Docker:

```bash
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now containerd docker
```

We'll use `sudo docker` throughout. The alternative is joining the `docker` group, which also grants root-level privileges. [Docker's post-installation documentation](https://docs.docker.com/engine/install/linux-postinstall/) explains the options.

These commands install the currently available versions, yours might differ slightly in behaviour with what is shown in blog.

## 4. Prepare storage and networking

We'll use two directories under `/opt/homelab`, but feel free to change them how you see fit:

- `compose` will hold bootstrap files, starting with Komodo in Part 2. Komodo will manage its own application repository checkouts.
- `appdata` will hold persistent application data for stacks that use bind mounts.

Create them:

```bash
sudo install -d -o root -g root -m 0755 \
  /opt/homelab \
  /opt/homelab/compose \
  /opt/homelab/appdata
```

These are ordinary directories on the server's existing filesystem. No dedicated disk is required, but a backup certainly is.
We'll leave Docker's own storage configuration alone. Creating `appdata` doesn't relocate Docker's images or named volumes there.

The parent directories belong to root. When an application needs a writable subdirectory, we'll create that directory with the ownership its container expects as well, though usually the container takes care of that.

Next, create a shared bridge network:

```bash
sudo docker network create --driver bridge external
```

Later, Traefik and its applications will join this network using:

```yaml
networks:
  external:
    external: true
    name: external
```

Here, `external` means the network exists outside that Compose project's lifecycle. It doesn't mean the containers are exposed to the internet. Joining the network and publishing a port are separate decisions. See the [Compose network reference](https://docs.docker.com/reference/compose-file/networks/#external).

This will leave us with storage for Komodo and its apps set up, and an external network for Traefik to monitor and route requests to.
Below you'll find a visualisation of what we ended up with.

![Filesystem layout visualised. visually shows the location of compose and appdata inside of /opt/homelab](./media/filesystem-and-networking.png)

## 5. Verify the host is ready

Still on the server, check the result:

```bash
sudo systemctl is-active docker
sudo systemctl is-enabled docker
sudo docker version
sudo docker compose version
sudo docker run --rm hello-world
sudo docker network inspect external --format '{{.Name}} {{.Driver}}'
stat -c '%U:%G %a %n' /opt/homelab/compose /opt/homelab/appdata
```

Here's what you're looking for:

| Check           | Expected result                                             |
| --------------- | ----------------------------------------------------------- |
| Docker service  | `active` and `enabled`                                      |
| Docker version  | Both client and server sections, without a connection error |
| Compose version | A version printed by `docker compose`                       |
| Test container  | A greeting confirming that the container ran successfully   |
| Shared network  | `external bridge`                                           |
| Directories     | Both show `root:root 755`                                   |

The test container downloads an image, runs, and exits. `--rm` removes the finished container; the downloaded image stays cached.
Save your work, commit it to your repository and you're done!

## What Git can rebuild, and what it can't

The repository will eventually describe which services to run, how they're configured, and where they store their data. That's enough to recreate a lot of the environment, but it doesn't recreate the contents of a database or the photos you uploaded last year. Those need backups.

Secrets also need a deliberate workflow. In the early parts, we'll enter them through Komodo's UI where supported, or place them in local bootstrap files. That leaves a manual prerequisite that we aim to solve later: before a new stack can use a secret, the secret has to exist. Existing Git-driven deployments can still work, but rebuilding everything requires that extra step.

Committing plaintext secrets would remove some of that friction. A private repository limits who can read them, but they're still plaintext in clones and history. For the walkthrough we'll keep them out of Git and revisit the tradeoff in Part 5 with secret encryption.

## Next: Bootstrapping Komodo

In [Part 2](/posts/2026/homelab-in-git-part-2-bootstrapping-komodo/), we'll install Komodo and deploy the echo application from a Git repository. That gives us a working deployment before we move Komodo's own resource configuration into TOML.
