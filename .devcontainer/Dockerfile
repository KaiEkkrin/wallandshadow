# Wall & Shadow Dev Container
# Node 26 LTS with development dependencies

FROM mcr.microsoft.com/devcontainers/typescript-node:26-trixie

# Install system dependencies, terminal tools, PostgreSQL 17, and GitHub CLI
RUN apt-get update && export DEBIAN_FRONTEND=noninteractive \
    && apt-get -y install --no-install-recommends \
    build-essential \
    procps \
    rsync \
    apt-transport-https \
    ca-certificates \
    gnupg \
    curl \
    unzip \
    xz-utils \
    kitty-terminfo \
    postgresql-17 \
    tmux \
    ripgrep \
    fd-find \
    fzf \
    lazygit \
    glow \
    shellcheck \
    mesa-vulkan-drivers \
    vulkan-tools \
    mesa-utils \
    && ln -s /usr/bin/fdfind /usr/local/bin/fd \
    && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg | gpg --dearmor -o /usr/share/keyrings/githubcli-archive-keyring.gpg \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" | tee /etc/apt/sources.list.d/github-cli.list \
    && apt-get update \
    && apt-get -y install --no-install-recommends gh \
    && apt-get clean -y && rm -rf /var/lib/apt/lists/*

# Add PostgreSQL binaries to PATH so pg_ctl, psql, initdb etc. work in all shell sessions
ENV PATH="/usr/lib/postgresql/17/bin:${PATH}"

# Install RustFS, the S3-compatible object store used for local dev (a static musl
# binary, no dependencies). It replaced MinIO, which no longer distributes binaries.
# Buckets are created with curl's built-in SigV4 signing (post-start.sh), so no
# separate S3 CLI is needed.
ARG RUSTFS_VERSION=1.1.0
RUN case "$(dpkg --print-architecture)" in \
        amd64) RUSTFS_ARCH=x86_64 ;; \
        arm64) RUSTFS_ARCH=aarch64 ;; \
        *) echo "Unsupported architecture for RustFS: $(dpkg --print-architecture)" >&2; exit 1 ;; \
    esac \
    && curl -fsSL "https://github.com/rustfs/rustfs/releases/download/${RUSTFS_VERSION}/rustfs-linux-${RUSTFS_ARCH}-musl-v${RUSTFS_VERSION}.zip" -o /tmp/rustfs.zip \
    && unzip -o /tmp/rustfs.zip rustfs -d /usr/local/bin \
    && chmod +x /usr/local/bin/rustfs \
    && rm /tmp/rustfs.zip \
    && rustfs --version

# Install Helix (hx) from the upstream release tarball rather than Debian's `hx`
# package, which strips compiled tree-sitter grammars. The upstream tarball bundles
# all runtime queries, themes, and pre-compiled grammars alongside the binary.
ARG HELIX_VERSION=25.07.1
RUN case "$(dpkg --print-architecture)" in \
        amd64) HELIX_ARCH=x86_64 ;; \
        arm64) HELIX_ARCH=aarch64 ;; \
        *) echo "Unsupported architecture for Helix: $(dpkg --print-architecture)" >&2; exit 1 ;; \
    esac \
    && curl -fsSL "https://github.com/helix-editor/helix/releases/download/${HELIX_VERSION}/helix-${HELIX_VERSION}-${HELIX_ARCH}-linux.tar.xz" -o /tmp/helix.tar.xz \
    && mkdir -p /opt/helix \
    && tar -xf /tmp/helix.tar.xz --strip-components=1 -C /opt/helix \
    && ln -s /opt/helix/hx /usr/local/bin/hx \
    && rm /tmp/helix.tar.xz \
    && hx --version

# Install standalone LSP binaries for Markdown (marksman) and Terraform/HCL (terraform-ls)
ARG MARKSMAN_VERSION=2026-12-18
ARG TERRAFORM_LS_VERSION=0.39.1
RUN ARCH="$(dpkg --print-architecture)" \
    && case "${ARCH}" in \
        amd64) MARKSMAN_ARCH=x64 ;; \
        arm64) MARKSMAN_ARCH=arm64 ;; \
        *) echo "Unsupported architecture for LSP binaries: ${ARCH}" >&2; exit 1 ;; \
    esac \
    && curl -fsSL "https://github.com/artempyanykh/marksman/releases/download/${MARKSMAN_VERSION}/marksman-linux-${MARKSMAN_ARCH}" -o /usr/local/bin/marksman \
    && chmod +x /usr/local/bin/marksman \
    && marksman --version \
    && curl -fsSL "https://releases.hashicorp.com/terraform-ls/${TERRAFORM_LS_VERSION}/terraform-ls_${TERRAFORM_LS_VERSION}_linux_${ARCH}.zip" -o /tmp/terraform-ls.zip \
    && unzip -o /tmp/terraform-ls.zip terraform-ls -d /usr/local/bin \
    && chmod +x /usr/local/bin/terraform-ls \
    && rm /tmp/terraform-ls.zip \
    && terraform-ls --version

# Install Playwright system dependencies
RUN npx playwright install-deps

# Install npm-based language servers picked up by Helix (hx --health)
RUN npm install -g \
    typescript \
    typescript-language-server \
    vscode-langservers-extracted \
    yaml-language-server \
    bash-language-server \
    dockerfile-language-server-nodejs \
    @ansible/ansible-language-server

# Ensure GPU groups exist for AMD ROCm support
# (harmless for non-AMD users; needed so --group-add=video/render work in Podman)
RUN groupadd -f video && groupadd -f render

# Switch to node user for subsequent operations
# Note: Cache, config, and credential directories are created via symlinks
# in postCreateCommand (see .devcontainer/scripts/post-create.sh)
USER node

# PATH: user local bin (claude, agy), plus inherited system path
ENV PATH="/home/node/.local/bin:${PATH}"

# Install Claude Code CLI as node user (native binary installs to ~/.local/bin)
RUN curl -fsSL https://claude.ai/install.sh | bash

# Install Antigravity CLI as node user (native binary installs to ~/.local/bin)
RUN curl -fsSL https://antigravity.google/cli/install.sh | bash

# GitHub CLI extensions. Runs as node, so they land in ~/.local/share/gh/extensions.
RUN gh extension install github/gh-stack

ENV EDITOR=hx
ENV VISUAL=hx

# Set working directory to VS Code's default for container volumes
WORKDIR /workspaces
