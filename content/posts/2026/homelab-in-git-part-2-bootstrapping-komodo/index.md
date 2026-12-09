---
title: "Homelab in Git, Part 2: Bootstrapping Komodo"
date: 2026-11-11
template: post
draft: false
category: homelab
tags:
  - homelab
  - gitops
  - iac
  - komodo
  - docker
description: "Install Komodo, connect your application repository, and deploy your first Docker Compose stack from Git."
socialImage: "./../homelab-in-git-part-1-infrastructure-as-code/media/series-social.png"
---

In [Part 1](/posts/2026/homelab-in-git-part-1-infrastructure-as-code/), we prepared a Docker host and wrote down how we got there. Now we need something to deploy our applications.

That's where Komodo comes in. It gives us a UI to manage containers and deploy Compose files from Git. Later, we'll put its configuration in Git too, but first I want to get one application running so we can see what we're actually configuring.

There is a small chicken-and-egg problem here: something has to install Komodo before Komodo can install anything else. We'll use Docker Compose for that initial setup so that our stacks remain similar.

## In this series

1. [Infrastructure as Code](/posts/2026/homelab-in-git-part-1-infrastructure-as-code/)
2. **Bootstrapping Komodo (this post)**
3. [Defining Komodo Resources in TOML](/posts/2026/homelab-in-git-part-3-komodo-toml/)
4. [Real Domains and HTTPS with Traefik](/posts/2026/homelab-in-git-part-4-traefik-https/)
5. [Managing Secrets with SOPS and age](/posts/2026/homelab-in-git-part-5-secrets-with-sops-and-age/)

## What you'll need

Start with the host from Part 1: Docker and the Compose plugin installed, `/opt/homelab/compose` and `/opt/homelab/appdata` created, and the `external` Docker network available.

We'll keep using `labadmin@192.168.1.50`. Replace those values with yours. You'll also need a Git hosting account; I'll use GitHub for the examples.

## What Komodo runs

The setup has four containers:

| Container | What it does                                                        |
| --------- | ------------------------------------------------------------------- |
| Core      | The web UI and API, including our stack configuration               |
| Periphery | The agent that runs Docker commands on the host                     |
| FerretDB  | Provides the MongoDB-compatible interface Core uses                 |
| Postgres  | Stores the database behind FerretDB, using the DocumentDB extension |

This follows Komodo's supported [FerretDB setup](https://komo.do/docs/setup/ferretdb). MongoDB is also an option, but we'll use the same database arrangement as my homelab.

Periphery connects to Core and uses the host's Docker socket to manage containers. They share a directory for their communication keys. The database stays on a separate Docker network; only Core joins `external`, ready for Traefik later.

Below you'll find a visual representation of the Komodo setup:

![The four komodo containers visualised with their connections. Same content as the table above.](./media/what-komodo-runs.png)

## 1. Prepare the bootstrap files

**On your computer**, create a directory in the `homelab` repository from Part 1:

```bash
cd homelab
mkdir -p komodo
```

Save <a href="./examples/compose.yml" download="compose.yml" target="_blank" rel="noopener noreferrer">compose.yml</a> and <a href="./examples/env.example" download=".env.example" target="_blank" rel="noopener noreferrer">.env.example</a> into it. The Compose file contains the four services above; the environment template holds the settings we'll fill in.

The example pins Core and Periphery to the same [Komodo release](https://github.com/moghtech/komodo/releases), and pins the FerretDB/Postgres pair too. When updating, check their release notes rather than independently changing image tags.

Copy the templates to the host:

```bash
ssh labadmin@192.168.1.50 'mkdir -p ~/komodo-bootstrap'
scp komodo/compose.yml komodo/.env.example labadmin@192.168.1.50:komodo-bootstrap/
ssh labadmin@192.168.1.50
```

**On the server**, put them in the bootstrap directory and create the real .env file (note, you can also use `sudo nano` instead of `sudoedit` if you prefer):

```bash
sudo install -d -m 0755 /opt/homelab/compose/komodo
sudo install -m 0644 ~/komodo-bootstrap/compose.yml /opt/homelab/compose/komodo/compose.yml
sudo install -m 0600 ~/komodo-bootstrap/.env.example /opt/homelab/compose/komodo/.env
sudoedit /opt/homelab/compose/komodo/.env
```

That last file is the real configuration. Change `HOST_IP` to the server's address and fill in the four empty secret values:

```dotenv
KOMODO_DB_PASSWORD=
KOMODO_ADMIN_PASSWORD=
KOMODO_JWT_SECRET=
KOMODO_WEBHOOK_SECRET=
```

Use a different value for each. Generate them with a password manager, or run `openssl rand -hex 32` four times. Hex values work here without worrying about special characters in the database connection URL. Keep the admin password somewhere you can retrieve it.

You can leave `KOMODO_SERVER_NAME=lab`; we'll use that name when choosing where to deploy, if you change it make sure to carry the name forward into the rest of the steps. If you changed the application data directory in Part 1, update `APP_DATA` too.

This is a first-install step. Don't copy the empty template over an existing `.env` when revisiting the post. These credentials initialize persistent state; changing the file later will result in the app not being able to connect to the database

## 2. Start Komodo

**On the server**, prepare its data directory. FerretDB's state directory needs to belong to UID 1000. Then start it and check wether it has issues:

```bash
sudo install -d -m 0755 /opt/homelab/appdata/komodo
sudo install -d -o 1000 -g 1000 -m 0755 /opt/homelab/appdata/komodo/ferretdb
cd /opt/homelab/compose/komodo
sudo docker compose config --quiet
sudo docker compose up -d
sudo docker compose ps
```

Use your chosen `APP_DATA` path if it differs. `config --quiet` checks the configuration without printing the resolved passwords.

Give the database a moment to initialize, then open `http://192.168.1.50:9120` and log in as `admin` with the password from `.env`. Under **Servers**, `lab` should appear connected. This example uses Komodo v2's outbound Periphery connection, so there is no separate agent port to publish.

For now, this is HTTP on your trusted LAN. Don't forward port 9120 from your router: this UI controls the Docker host so exposing it **requires** SSL. Part 4 adds HTTPS through Traefik, which you could expose if you want to.

Here's the servers list of one of my existing applications servers, you should see the same but with "lab" for the server name:

![My application server (zagreus) on the "servers" list page](./media/server-list.png)

If startup fails, check:

```bash
sudo docker compose logs --tail=50 core periphery ferretdb postgres
```

A disconnected server usually means Periphery hasn't connected yet; look at its logs and check that `KOMODO_SERVER_NAME` matches its connection name. A FerretDB permission error points back to the state directory's ownership.

**note**: Review logs before sharing them, since they may contain configuration details.

One detail in the Compose file is worth keeping: Periphery's working directory has the **same absolute path inside and outside its container**. It passes paths to the host's Docker daemon, so changing only one side of that mount can break application bind mounts.

## 3. Put an application in Git

Back **on your computer**, return to the root of the existing `homelab` repository and add a directory for the application:

```bash
mkdir -p services/echo-demo
```

Create `services/echo-demo/compose.yml` (or download <a href="./examples/echo-compose.yml" download="compose.yml" target="_blank" rel="noopener noreferrer">the example</a>):

```yaml
name: echo-demo

services:
  echo:
    image: traefik/whoami:v1.11.0
    restart: unless-stopped
    ports:
      - "192.168.1.50:8080:80"
    networks:
      - external

networks:
  external:
    external: true
    name: external
```

Change the IP to yours. [Whoami](https://github.com/traefik/whoami) is a tiny HTTP service that prints information about the request it receives. Perfect for seeing whether our deployment worked, without needing a database or an account setup of its own.

Create an empty `homelab` (private!) repository on GitHub to host this local repository, then commit and push. Replace `YOUR_USER` in the remote URL. If you already connected a remote in Part 1, keep it and skip `git remote add`:

```bash
git add komodo/compose.yml komodo/.env.example services/echo-demo/compose.yml
git commit -m "Add Komodo bootstrap and echo demo stack"
git remote add origin git@github.com:YOUR_USER/homelab.git
git push -u origin main
```

This uses your computer's GitHub SSH access. If you normally push over HTTPS, use the repository's HTTPS URL instead. Komodo gets its own read access in the next step.

### Give Komodo access

For a public repository, you can leave the Git account empty. We, however, have a private one, so create a [fine-grained GitHub token](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) restricted to `homelab`, with repository **Contents: Read-only** permission.

In Komodo, go to **Settings → Providers** and add a Git account with domain `github.com`, your GitHub username, and that token. Komodo's [provider configuration](https://komo.do/docs/configuration/providers) page has more details if interested.

This token lives in Komodo for now. It's one of the manual steps we'll address/automate in the secrets blog, so don't put it in the Compose file.

## 4. Deploy the stack

In Komodo, create a Stack named **`echo-demo`**, then open its configuration:

| Setting       | Value                                               |
| ------------- | --------------------------------------------------- |
| Server        | `lab`                                               |
| Git provider  | `github.com`                                        |
| Git account   | Your configured account, or empty for a public repo |
| Repository    | `YOUR_USER/homelab`                                 |
| Branch        | `main`                                              |
| Run directory | `services/echo-demo`                                |
| File paths    | `compose.yml`                                       |

Save and click **Deploy**, accepting the execution confirmation. The [Stack resource](https://komo.do/docs/deploy/compose) clones the repository onto the Periphery host and runs Compose from that directory. Keep the name `echo-demo` stable; it also matches the Compose project name.

Open `http://192.168.1.50:8080`. You should see a hostname, addresses, and the HTTP request headers. If you prefer the terminal:

```bash
curl http://192.168.1.50:8080
```

If deployment fails, the execution log is the first place to look. Authentication errors usually mean the Git account or token is wrong. A missing file usually means the branch, run directory, or file path doesn't match the repository (or you didn't push). An occupied port means you'll need to choose another host port instead of `8080`.

This is what it will roughly look like in Komodo:

![screenshot of the stack detail page, showing git deployment model and stack storage locations](./media/komodo-stack-details.png)

## 5. Change it through Git

Let's prove that Komodo is actually using the file we pushed. Add a hostname under the `echo` service:

```yaml
    hostname: hello-from-git
```

Commit and push the change from `homelab`, then click **Deploy** on the same stack again. Refresh the echo page: the hostname in the response should now be `hello-from-git`.

This is my response in a browser, notice the served by line:

![the echo service output with the line "Request served by hello-from-git" and "hello-from-git" highlighted](./media/hello-from-git.png)

Nice! Git now holds the application configuration! However, the deployment trigger and Stack settings are still manual, for now that's ok but that's the gap we'll close next blog.

**note:** Keep the real `.env` out of Git. We'll be able to check it in once we've got secrets set up. All the files on the server also need to be backed-up in some way, IaC from git can't restore those.

## Next: Defining Komodo Resources in TOML

In [Part 3](/posts/2026/homelab-in-git-part-3-komodo-toml/), we'll describe this same stack in TOML and have Komodo pick up changes on a schedule. Adding an application will then mean adding files and pushing a commit, without first recreating its configuration through the UI (apart from secrets.. that's Part 5).
