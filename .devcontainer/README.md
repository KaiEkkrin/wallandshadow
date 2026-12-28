# Wall & Shadow Dev Container

Complete development environment for Wall & Shadow with Node.js, PostgreSQL, RustFS, and optional GPU support for Playwright/WebGL tests. Also includes a full terminal toolchain: Helix (`hx`) with bundled tree-sitter parsers and repo-matched LSPs, `tmux`, `glow`, `ripgrep`, `fd`, `fzf`, `lazygit`, and `shellcheck`. Editor and tmux configs are synced from [KaiEkkrin/dot-config](https://github.com/KaiEkkrin/dot-config) on first launch.

PostgreSQL and RustFS start automatically when the container starts — no external Compose setup needed.

## Prerequisites

1. **Podman** (rootless, version 4.0+)

   - Fedora/RHEL: `sudo dnf install podman`
   - Other Linux: see [Podman installation](https://podman.io/docs/installation)
   - Verify rootless mode: `podman info | grep rootless` (should show `true`)

2. **One of**:
   - **VS Code** with the [Dev Containers extension](https://marketplace.visualstudio.com/items?itemName=ms-vscode-remote.remote-containers) — for a GUI workflow
   - **`devcontainer` CLI** — for a terminal-only workflow (already installed on the host)

3. **Configure Podman as the container runtime** (required for both VS Code and the CLI)

   VS Code settings (`Ctrl+,`):
   ```json
   { "dev.containers.dockerPath": "podman" }
   ```

   Or export in your shell profile so the CLI picks it up:
   ```bash
   export DOCKER_HOST=unix:///run/user/$(id -u)/podman/podman.sock
   ```

## Terminal Development (devcontainer CLI)

Use this workflow when you don't want VS Code — e.g. developing over SSH, or in a tmux session on the host.

### Build the container image

From the repository root:

```bash
devcontainer build --workspace-folder .
```

### Start the container

```bash
devcontainer up --workspace-folder .
```

On first launch this runs the post-create script: installs npm dependencies (`npm ci`), initialises PostgreSQL, clones dot-config into `~/.config`, etc. PostgreSQL and RustFS start automatically on every subsequent launch.

### Connect a terminal

```bash
# Open tmux (recommended — gives you panes and windows)
devcontainer exec --workspace-folder . tmux

# Or drop straight into bash
devcontainer exec --workspace-folder . bash
```

### Port access from the host

The devcontainer CLI does not implement `forwardPorts` ([open issue](https://github.com/devcontainers/cli/issues/22)), so the following ports are published via explicit `-p` flags in `runArgs` and are directly accessible on the host as soon as the container is running:

| Port | Service |
| ---- | ------- |
| 3000 | Hono API server |
| 5000 | Vite dev server |
| 9000 | RustFS S3 API |
| 9001 | RustFS Console (`/rustfs/console/`) |
| 9323 | Playwright Report |

Database port 5432 is intentionally not published to avoid conflicts with host services.

### Rebuild after Dockerfile changes

```bash
devcontainer up --workspace-folder . --remove-existing-container
```

This recreates the container from the updated image. PostgreSQL data, RustFS data, dot-config, and all other content in `.devcontainer/` persist because they live in the bind-mounted workspace.

If the container looks wrong after a rebuild (e.g. a tool is missing that the Dockerfile installs), the CLI may have reused a cached image layer. Force a full image rebuild with:

```bash
devcontainer build --no-cache --workspace-folder .
devcontainer up --workspace-folder . --remove-existing-container
```

VS Code equivalent: **F1 → "Dev Containers: Rebuild Container Without Cache"**.

### dot-config sync

`~/.config` inside the container is a clone of [KaiEkkrin/dot-config](https://github.com/KaiEkkrin/dot-config) (providing `helix/`, `tmux/`, etc.). It is:

- **Cloned** (HTTPS) the first time `devcontainer up` runs.
- **Pulled** (`--ff-only`) on every subsequent container start. If the pull can't fast-forward, `post-start.sh` prints git's own error and leaves the clone untouched; it never blocks container start. The usual cause is editing a file here that was also committed from the host, which leaves the two diverged and makes `--ff-only` refuse on every start until you commit, stash or discard the local edit.

You can push changes back to the repo from the **host** (the workspace is bind-mounted so `git push` works there without needing SSH keys inside the container) or from inside the container once authenticated with `gh auth login` (`post-start.sh` wires git up via `gh auth setup-git`).

### Available tools

| Tool | How installed | Update |
| --- | --- | --- |
| `hx` (Helix) | GitHub release tarball (`ARG HELIX_VERSION`, bundled tree-sitter parsers) | Bump `HELIX_VERSION` in `Dockerfile` and rebuild |
| `tmux` | apt (Debian Trixie) | `sudo apt-get update && sudo apt-get install --only-upgrade tmux` |
| `glow` | apt (Debian Trixie) | `sudo apt-get update && sudo apt-get install --only-upgrade glow` |
| `rg` (ripgrep) | apt (Debian Trixie) | `sudo apt-get update && sudo apt-get install --only-upgrade ripgrep` |
| `fd` (`fd-find`) | apt (Debian Trixie, symlinked at `/usr/local/bin/fd`) | `sudo apt-get update && sudo apt-get install --only-upgrade fd-find` |
| `fzf` | apt (Debian Trixie) | `sudo apt-get update && sudo apt-get install --only-upgrade fzf` |
| `lazygit` | apt (Debian Trixie) | `sudo apt-get update && sudo apt-get install --only-upgrade lazygit` |
| `shellcheck` | apt (Debian Trixie) | `sudo apt-get update && sudo apt-get install --only-upgrade shellcheck` |
| `marksman`, `terraform-ls` | Standalone release binaries (`Dockerfile`) | Bump `MARKSMAN_VERSION` / `TERRAFORM_LS_VERSION` in `Dockerfile` |
| TS / Web / YAML / Bash / Docker / Ansible LSPs | npm (global, `Dockerfile`) | Rebuild image (or `npm update -g ...`) |
| `gh` (GitHub CLI) | apt, from cli.github.com | `sudo apt-get update && sudo apt-get install --only-upgrade gh` |
| `gh stack` | gh extension (Dockerfile) | `gh extension upgrade gh-stack` |
| `claude` (Claude Code CLI) | curl installer (Dockerfile) | `claude update` |
| `agy` (Antigravity CLI) | curl installer (Dockerfile) | `agy update` |

Run `hx --health` inside the container to inspect detected language servers and bundled tree-sitter grammars.

---

## Quick Start (VS Code)

**Step 1: Clone the repository**

```bash
cd ~
git clone https://github.com/KaiEkkrin/wallandshadow.git
cd wallandshadow
code .
```

When VS Code opens, you'll see a popup: **"Reopen in Container"** — click it.

Alternatively, press `F1` and select **"Dev Containers: Reopen in Container"**.

The first build takes 5–10 minutes (downloads base image, installs dependencies, initialises PostgreSQL and RustFS). Subsequent starts are much faster.

**Step 2: Start developing**

PostgreSQL and RustFS start automatically. No setup needed.

```bash
cd was-web

# Terminal 1: Start the Hono API server
cd server && npm run dev

# Terminal 2: Start the Vite dev server
npm run dev:vite
```

Open **http://localhost:5000** — the Vite dev server proxies `/api/*` and `/ws` to the Hono server at `localhost:3000`.

---

## GPU Configuration (Optional)

GPU support enables hardware-accelerated WebGL2 and WebGPU rendering for headless Playwright tests and visual verification inside the container. **This is optional** — the dev container works fine without GPU support (your host browser always uses your host GPU natively when visiting `http://localhost:5000`, and Playwright falls back to SwiftShader inside the container).

### Quick Setup

The repository includes three dev container configurations:

| Configuration | File | When to use |
| --- | --- | --- |
| Wall & Shadow Development | `.devcontainer/devcontainer.json` | Default — no GPU (SwiftShader fallback) |
| Wall & Shadow Development (AMD GPU) | `.devcontainer/amd/devcontainer.json` | AMD (and Intel) GPUs via `/dev/dri` (Mesa + Vulkan RADV/ANV) |
| Wall & Shadow Development (NVIDIA GPU) | `.devcontainer/nvidia/devcontainer.json` | NVIDIA GPU with CDI |

**VS Code:** Press `F1` → **"Dev Containers: Open Folder in Container"** to choose a configuration, then rebuild (`F1` → **"Dev Containers: Rebuild Container"**).

**Terminal (`devcontainer` CLI):** Pass `--config` with the GPU config path. If a container from another config (e.g. the default non-GPU config) is already running, remove it first so its published ports (`3000`/`5000`/`9000`/`9001`/`9323`) do not collide:

```bash
# 1. If switching from another config, remove the existing container first
#    (all persistent data lives in .devcontainer/ on the host bind mount)
podman ps --filter "label=devcontainer.local_folder=$(pwd)"
podman rm -f <container_id_or_name>

# 2. Build and start with the AMD GPU config
devcontainer build --workspace-folder . --config .devcontainer/amd/devcontainer.json
devcontainer up --workspace-folder . --config .devcontainer/amd/devcontainer.json --remove-existing-container

# 3. Connect (pass --config so exec targets the GPU container)
devcontainer exec --workspace-folder . --config .devcontainer/amd/devcontainer.json tmux
```

### Requirements by GPU Type

**AMD (and Intel) on Linux (Mesa + Vulkan via `/dev/dri`):**

- Stock Linux kernel DRM driver (`amdgpu` / `i915` / `xe`) — **ROCm and `/dev/kfd` are not required** for WebGL2 or WebGPU.
- The container image installs `mesa-vulkan-drivers` (RADV for AMD, ANV for Intel), `vulkan-tools`, and `mesa-utils`.
- `.devcontainer/amd/devcontainer.json` passes `--device=/dev/dri`, `--group-add=keep-groups` (preserves host `video`/`render` group membership across rootless Podman's `--userns=keep-id`), and `--security-opt=label=disable` (allows access to `/dev/dri/*` on SELinux-enforcing Fedora hosts).
- Verify `/dev/dri` exists on the host: `ls -la /dev/dri` (should show `renderD128` etc.). If your distro sets `renderD*` to `0660`, ensure your host user is in `video` and `render` groups:
  ```bash
  sudo usermod -aG video,render $USER
  # Log out and back in for group membership to take effect
  ```

**NVIDIA (Linux with Podman):**

- NVIDIA GPU
- NVIDIA driver installed on the host
- NVIDIA Container Toolkit installed: [installation guide](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html)
- CDI configured (run once after toolkit install):
  ```bash
  sudo nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml
  ```
- Verify: `nvidia-ctk cdi list` should show `nvidia.com/gpu=0` (or similar)

### Verifying GPU Access

**AMD (Vulkan + Playwright WebGL2 & WebGPU):**

From the host (or run the inner commands directly inside the container):

```bash
devcontainer exec --workspace-folder . --config .devcontainer/amd/devcontainer.json bash -lc '
  ls -la /dev/dri &&
  echo "=== VULKAN ===" &&
  vulkaninfo --summary &&
  echo "=== PLAYWRIGHT GPU PROBE ===" &&
  node .agents/skills/3d-visual-verify/scripts/probe-gpu.mjs
'
```

Look for:
- `vulkaninfo --summary` listing your discrete AMD GPU (`driverName = radv`, `PHYSICAL_DEVICE_TYPE_DISCRETE_GPU`).
- `probe-gpu.mjs` (`chromium-webgpu-vulkan`) showing your AMD GPU in `webgl2.renderer` (e.g. `ANGLE (AMD, Vulkan ..., radv)`), `webgpu.vendor: "amd"`, and `computeOk: true`.

**NVIDIA:**

```bash
nvidia-smi
```

---

## Service Endpoints

| Service           | URL / Address                  | Credentials                                          |
| ----------------- | ------------------------------ | ---------------------------------------------------- |
| **Hono API**      | http://localhost:3000          | start manually: `cd was-web/server && npm run dev`   |
| **Vite dev**      | http://localhost:5000          | start manually: `cd was-web && npm run dev:vite`     |
| **PostgreSQL**    | localhost:5432                 | user: `was`, pass: `wasdev`, db: `wallandshadow`     |
| **RustFS Console** | http://localhost:9001/rustfs/console/ | `wasdev` / `wasdevpass`                       |
| **RustFS S3 API** | http://localhost:9000          | —                                                    |

The `DATABASE_URL`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY`, and `S3_SECRET_KEY`
environment variables are pre-set in the container.

Connect to PostgreSQL directly:

```bash
psql -h localhost -U was wallandshadow
# or:
psql "$DATABASE_URL"
```

---

## Development Workflows

### Running Tests

```bash
cd was-web

# Unit tests (watch mode)
npm run test:unit

# Server integration tests (uses wallandshadow_test database)
npm run test:server

# E2E tests (requires Hono + Vite dev servers running)
npm run test:e2e
```

After changing the database schema (`was-web/server/src/db/schema.ts`), push to both databases:

```bash
cd was-web/server
npm run db:push            # dev database
npm run db:push:test       # test database
```

### Building for Production

```bash
cd was-web
npm run build
```

Creates an optimised production build in `was-web/build/`.

### Debugging

#### React App

1. Start both servers (terminal 1: `cd was-web/server && npm run dev`, terminal 2: `cd was-web && npm run dev:vite`)
2. Press `F5` in VS Code → select **"Launch Chrome"**
3. Set breakpoints in `was-web/src/`

---

## Architecture

### Container

The dev container is a single Podman container built from `.devcontainer/Dockerfile`. It runs as the `node` user (rootless, with UID remapped to match the host user).

The repository is mounted as a bind mount at `/workspaces/wallandshadow`. Cache and config directories are stored within the repository via symlinks:

- `~/.config` → `.devcontainer/.config`
- `~/.claude` → `.devcontainer/.claude`
- `~/.gemini` → `.devcontainer/.gemini`
- `~/.cache/ms-playwright` → `.devcontainer/.cache/ms-playwright`

This keeps caches, credentials, and editor/tmux configs persistent across container rebuilds.

### Environment Variables

Pre-configured in the container:

- `IS_LOCAL_DEV=true` — enables dev-only features (e.g. email/password login on the login page)
- `FORCE_COLOR=true` — colourised terminal output
- `PGDATA` / `DATABASE_URL` — PostgreSQL connection
- `S3_ENDPOINT` / `S3_BUCKET` / `S3_ACCESS_KEY` / `S3_SECRET_KEY` — RustFS connection

---

## Troubleshooting

### Test Database Missing

If your dev container was created before the test database was added to `post-create.sh`,
create it manually (one-time):

```bash
psql -h localhost -U postgres -c "CREATE DATABASE wallandshadow_test OWNER was;"
cd was-web/server
npm run db:push:test
```

### Images Missing After the MinIO → RustFS Switch

The dev container used MinIO for object storage until MinIO stopped distributing
binaries; it now uses RustFS, with data in `.devcontainer/.rustfs-data/`. Objects in
the old `.devcontainer/.minio-data/` are not migrated, so images uploaded before the
switch show as broken while their database rows remain. Re-upload them, or reset the
dev database (see [DEVELOPMENT.md](../docs/DEVELOPMENT.md#resetting-the-databases)).
Once you no longer need it, delete `.devcontainer/.minio-data/`.

RustFS logs to `.devcontainer/rustfs.log`.

### Bind Mount Permission Errors

**Symptom**: Cannot write to files in `/workspaces/wallandshadow` inside the container.

**Cause**: Podman rootless user namespace mismatch.

**Solution**: The `devcontainer.json` uses `--userns=keep-id`. If you still see issues:

```bash
# On the host, check your UID
id -u
# Inside the container, verify it matches
id
```

If they don't match, rebuild the container: `F1` → **"Dev Containers: Rebuild Container"**

### SELinux Permission Errors

**Symptom**: Permission denied errors accessing the workspace on Fedora/RHEL.

**Cause**: SELinux label mismatch on the bind mount.

**Solution**: The `devcontainer.json` uses the `,Z` mount option to relabel files automatically. If issues persist:

```bash
sudo ausearch -m AVC -ts recent
```

### Module Not Found

```bash
cd was-web
rm -rf node_modules
npm install
```

### GPU Not Detected

**NVIDIA**:

- Verify driver: `nvidia-smi`
- Verify CDI: `nvidia-ctk cdi list`
- If CDI not configured: `sudo nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml`
- Make sure you selected the **NVIDIA GPU** configuration; rebuild after switching

**AMD**:

- Verify `/dev/dri` is mounted inside the container: `ls -la /dev/dri` (should show `renderD128` etc.)
- Verify Vulkan sees the GPU inside the container: `vulkaninfo --summary` (should list `driverName = radv`)
- Run the Playwright probe: `node .agents/skills/3d-visual-verify/scripts/probe-gpu.mjs` (check `chromium-webgpu-vulkan` reports `vendor: "amd"` and `computeOk: true`)
- Ensure you built and started with `--config .devcontainer/amd/devcontainer.json` (and removed any old non-GPU container first)
- If `/dev/dri/renderD*` is `0660` on your host, ensure your host user is in `video` and `render` groups (`.devcontainer/amd/devcontainer.json` preserves them with `--group-add=keep-groups`)

### Changes Not Reflecting in Browser

1. Hard refresh: `Ctrl+Shift+R` (Windows/Linux) or `Cmd+Shift+R` (Mac)
2. Check terminals for compilation errors
3. Restart the dev server

### Container Build Fails

1. **Podman out of space**: `podman system prune -a`
2. **Network issues**: retry
3. **Invalid configuration**: `python3 -m json.tool .devcontainer/devcontainer.json`
4. **Podman socket not running**: `systemctl --user start podman.socket`

---

## Reconnecting After Closing VS Code

1. Open VS Code → press `F1` → **"File: Open Recent"** → select the Wall & Shadow container workspace

OR via Remote Explorer:

1. Open Remote Explorer in VS Code sidebar
2. Select "Dev Containers" from dropdown
3. Find the Wall & Shadow container → click to connect

---

## Resources

- [VS Code Dev Containers Documentation](https://code.visualstudio.com/docs/devcontainers/containers)
- [Podman Documentation](https://docs.podman.io/)
- [Podman Rootless Tutorial](https://github.com/containers/podman/blob/main/docs/tutorials/rootless_tutorial.md)
- [Node.js Documentation](https://nodejs.org/docs/latest/api/)
- [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html)
- [AMD ROCm on Linux](https://rocm.docs.amd.com/projects/install-on-linux/en/latest/)
