# =============================================================================
# Compute — SSH key, VPS, volume
# =============================================================================

resource "hcloud_ssh_key" "deploy" {
  name       = "wallandshadow-deploy"
  public_key = var.ssh_public_key
}

# The operators' own machines, so a newly created server lets them in from
# its first boot, before Ansible has run (and if it fails). Keyed by the key
# itself, not its comment, so editing a comment doesn't replace the record.
# Hetzner refuses a key it already holds, so a key uploaded by hand in the
# Console must be deleted there first.
resource "hcloud_ssh_key" "operator" {
  for_each = {
    for key in var.operator_ssh_keys :
    substr(sha256(split(" ", trimspace(key))[1]), 0, 12) => trimspace(key)
  }

  name       = "wallandshadow-operator-${each.key}"
  public_key = each.value
}

resource "hcloud_server" "main" {
  name        = "wallandshadow"
  server_type = var.server_type
  image       = var.server_image
  location    = var.location

  ssh_keys = concat(
    [hcloud_ssh_key.deploy.id],
    [for key in hcloud_ssh_key.operator : key.id],
  )

  firewall_ids = [hcloud_firewall.main.id]

  # Rescale in place without growing the root disk, so the server can always
  # be rescaled back down. The root disk only holds the OS and Docker images;
  # everything that must persist lives on the volume (docs/SERVER_OPERATIONS.md).
  keep_disk = true

  public_net {
    ipv4_enabled = true
    ipv4         = hcloud_primary_ip.main.id
    ipv6_enabled = true
    ipv6         = hcloud_primary_ip.ipv6.id
  }

  labels = {
    project = "wallandshadow"
  }

  lifecycle {
    # image: OS upgrades happen via apt, or by a deliberate rebuild after
    # changing server_image (docs/SERVER_OPERATIONS.md).
    # ssh_keys: Hetzner only sets SSH keys when it creates a server, so any
    # change here would destroy and recreate it. On the running server,
    # Ansible keeps root's authorized_keys in step with the deploy key and
    # OPERATOR_SSH_KEYS instead (docs/CRYPTOGRAPHY.md).
    # public_net: the provider never reads it back, and an in-place change
    # powers the server off and re-assigns its addresses — deleting the one
    # it holds when the old state didn't name it (as for the adopted IPv6).
    # It only has to be right when the server is created, which
    # ignore_changes doesn't affect.
    ignore_changes = [image, ssh_keys, public_net]
  }
}

resource "hcloud_volume" "pgdata" {
  name     = "wallandshadow-pgdata"
  size     = var.volume_size
  location = var.location
  format   = "ext4"

  labels = {
    project = "wallandshadow"
    role    = "postgresql"
  }

  # Volume can only grow. Prevent accidental destruction.
  lifecycle {
    prevent_destroy = true
  }
}

resource "hcloud_volume_attachment" "pgdata" {
  volume_id = hcloud_volume.pgdata.id
  server_id = hcloud_server.main.id
  automount = true
}
