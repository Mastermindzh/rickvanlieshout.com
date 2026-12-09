---
title: "Homelab in Git, Part 3: Defining Komodo Resources in TOML"
date: 2026-11-15
template: post
draft: false
category: homelab
tags:
  - homelab
  - gitops
  - iac
  - komodo
  - docker
description: "Define Komodo stacks in TOML and use a scheduled resource sync to deploy changes from Git without an inbound webhook."
socialImage: "./../homelab-in-git-part-1-infrastructure-as-code/media/series-social.png"
---

In [Part 2](/posts/2026/homelab-in-git-part-2-bootstrapping-komodo/), we deployed an application from Git. Then we changed it, pushed a commit, and clicked Deploy again.<br />
That works..., but there are still things Git doesn't know about. Which server runs the stack? Where is its Compose file? And who is going to click that button every time?

Komodo lets us describe those settings in a TOML config file. We'll move the existing stack into that file and add a procedure that checks Git every ten minutes. No webhook or public Komodo endpoint required.

## In this series

1. [Infrastructure as Code](/posts/2026/homelab-in-git-part-1-infrastructure-as-code/)
2. [Bootstrapping Komodo](/posts/2026/homelab-in-git-part-2-bootstrapping-komodo/)
3. **Defining Komodo Resources in TOML (this post)**
4. [Real Domains and HTTPS with Traefik](/posts/2026/homelab-in-git-part-4-traefik-https/)
5. [Managing Secrets with SOPS and age](/posts/2026/homelab-in-git-part-5-secrets-with-sops-and-age/)

## What you'll need

We'll continue with the `echo-demo` stack from Part 2, running on the server named `lab`. The repository is `YOUR_USER/homelab`, on branch `main`. Replace these values with your own values throughout.

## 1. Describe the stack

Create `komodo/lab.toml` in `homelab`. You can download the <a href="./examples/lab.toml" download="lab.toml" target="_blank" rel="noopener noreferrer">complete file</a>, or build it from the blocks below.<br />
Start with the host address and the stack:

```toml
[[variable]]
name = "HOST_IP"
value = "192.168.1.50"

[[stack]]
name = "echo-demo"
deploy = true
[stack.config]
server = "lab"
git_provider = "github.com"
git_account = "YOUR_USER"
repo = "YOUR_USER/homelab"
branch = "main"
run_directory = "services/echo-demo"
file_paths = ["compose.yml"]
env_file_path = ".komodo.env"
auto_update = false
environment = """
HOST_IP = [[HOST_IP]]
"""
```

These are the settings we entered in the UI, now in a file. `[[stack]]` starts a resource definition, `[stack.config]` contains its configuration. `deploy = true` asks the sync to deploy the stack when its definition changes.

Keep the name **`echo-demo`**. We want to update the resource from Part 2, not create another stack competing for its port. For a public repository without a configured Git account, remove `git_account` from every block in this tutorial.

There are two kinds of variable substitution here. Komodo replaces `[[HOST_IP]]` and writes the result to `.komodo.env`. Compose reads that generated file and substitutes `${HOST_IP}` in its YAML. The name `.komodo.env` avoids overwriting a separate `.env` you may add later.

Update the port mapping in `services/echo-demo/compose.yml`:

```yaml
    ports:
      - "${HOST_IP}:8080:80"
```

Keep the rest of that file, including its hostname and `external` network. Also add `.komodo.env` to the repository's `.gitignore`, it is generated configuration, not something we need to commit.

## 2. Define the sync itself

Now that we've defined one of our first stacks, let's define a **ResourceSync**, this points Komodo at the TOML file so we can declare Komodo settings/stacks in that very same TOML in the future. <br />
Add this block to `komodo/lab.toml`:

```toml
[[resource_sync]]
name = "lab"
[resource_sync.config]
git_provider = "github.com"
git_account = "YOUR_USER"
repo = "YOUR_USER/homelab"
branch = "main"
resource_path = ["komodo/lab.toml"]
include_variables = true
delete = false
```

For just this once, we'll have to create this sync in the UI. Otherwise Komodo can't know we want it to sync from a TOML file. After that, the file also describes the sync that reads it (inception!), so we can just edit the TOML to make our changes.

The `include_variables` variable lets it manage our **non-secret** variables that we declare in the TOML, `delete = false` means that if we delete something from git, it doesn't delete the resource in Komodo automatically.

With this sync Komodo will only **show** the differences, it won't automatically apply them (another button!). Our next block, however, supplies the execution step so we don't have to click the button manually. The [resource sync documentation](https://komo.do/docs/automate/sync-resources) explains the distinction between preparation and execution, as well as the other `resources`.

## 3. Check Git on a schedule

Add this procedure at the end of the same TOML file:

```toml
[[procedure]]
name = "poll-git"
config.schedule_format = "Cron"
config.schedule = "0 */10 * * * ?"

[[procedure.config.stage]]
name = "Apply sync"
enabled = true
executions = [
  { execution.type = "RunSync", execution.params.sync = "lab", enabled = true },
]

[[procedure.config.stage]]
name = "Deploy changed stacks"
enabled = true
executions = [
  { execution.type = "BatchDeployStackIfChanged", execution.params.pattern = "*", enabled = true },
]
```

The first stage applies resource changes. The second checks the stacks' Git files and deploys those that changed. They are separate stages because executions within one stage can run in parallel.

The schedule uses Komodo's cron format, including seconds. This runs every ten minutes. The `*` pattern covers **all stacks in this Komodo instance**, including ones created outside this sync. That's fine for our single-host tutorial, and likely our homelab in its entirety. You might want to narrow it before sharing this procedure with unrelated stacks.

Commit the files from the root of `homelab`:

```bash
git add komodo/lab.toml services/echo-demo/compose.yml .gitignore
git commit -m "Manage echo deployment through Komodo resource sync"
git push
```

## 4. Start the loop

In Komodo, create a ResourceSync named **`lab`** under **Syncs**. Set:

| Setting           | Value                                             |
| ----------------- | ------------------------------------------------- |
| Git provider      | `github.com`                                      |
| Git account       | Your existing account, or empty for a public repo |
| Repository        | `YOUR_USER/homelab`                               |
| Branch            | `main`                                            |
| Resource paths    | `komodo/lab.toml`                                 |
| Include variables | Enabled                                           |
| Delete            | Disabled                                          |
| Managed mode      | Disabled                                          |

Save and review the pending changes (image below). You should see the variable and procedure being created, and the existing `echo-demo` stack being updated.

![A screenshot of Komodo showing a variable being added in their sync view](./media/staged-changes.png)

Click **Execute** to apply the sync. This first execution creates `poll-git`, which can't run on a schedule before it exists. Once applied, open **Procedures → poll-git** and run it once to check both stages succeed.

Keep Managed mode disabled for this workflow. We'll edit Git directly, rather than ask Komodo to commit UI changes back to the repository.

## 5. Let a commit do the work

Change the echo service's hostname to `deployed-from-git`, then commit and push:

```bash
git add services/echo-demo/compose.yml
git commit -m "Change echo hostname through Git"
git push
```

This time, don't click Deploy. Wait for the next scheduled run (or go to procedures -> poll-git -> Run Procedure), then open `http://192.168.1.50:8080`. The response should show the new hostname. The procedure history should show a successful sync followed by the changed-stack deployment.

If nothing happens, check that the procedure has a next scheduled run, the branch is `main`, and the sync points to the committed TOML path. A successful sync alone doesn't prove that the second stage deployed the stack.

To add another application later, commit its Compose file and another `[[stack]]` block. Keep its resource name, project name, and published ports distinct. The next sync creates the resource and deploys it. Nice.

## A few things Git won't do for you

With `auto_update = false`, a newer image behind an unchanged tag (e.g. latest) doesn't trigger an image auto-update. Prefer changing a pinned image version in Git so there is a commit to review and revert (or live on the edge for stuff that doesn't matter and use `:latest`. This is `do as I say not as I do` kinda advice).

Removing a stack from TOML doesn't remove it from Komodo while deletion is disabled. Remove the definition first, let the sync apply, then explicitly stop or destroy the application and remove its resource in the UI. Check its data before deleting anything. Alternatively, once you're comfortable, toggle deletion on. But:

- Deletes do not modify the filesystem, like a database migration or even deleting application files.
- A Git revert can restore **configuration**, but it also won't undo a database migration or delete new application files (in appdata)
- a UI change to a managed setting can be replaced by the next sync, so make lasting changes in the file.

Secrets are still the exception... (Soon!) For now, create a secret in Komodo before a new stack references it. That leaves a manual prerequisite for new deployments and rebuilds. Part 5 replaces it with encrypted SOPS files. Private Git would limit who can read plaintext credentials, but it wouldn't encrypt them. (so a leak of the repo is still a leak of your secrets)

## Next: Real domains and HTTPS

Our echo application now follows Git changes. In [Part 4](/posts/2026/homelab-in-git-part-4-traefik-https/), we'll use this workflow to deploy Traefik and give it a domain with a trusted certificate.
