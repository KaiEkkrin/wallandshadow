# =============================================================================
# Input variables
# =============================================================================
# Values live in terraform.tfvars (committed). There are deliberately no
# defaults, so that file is the one place to look.
# Secret values come from environment variables (HCLOUD_TOKEN, etc.).
# =============================================================================

variable "location" {
  description = "Hetzner DC location (fsn1 = Falkenstein, nbg1 = Nuremberg, hel1 = Helsinki)"
  type        = string
}

variable "server_type" {
  description = "Hetzner VPS server type. Changing it rescales the server in place (docs/SERVER_OPERATIONS.md)"
  type        = string
}

variable "server_image" {
  description = "OS image for the VPS. Only used when the server is created or rebuilt"
  type        = string
}

variable "volume_size" {
  description = "Volume size in GB (can only grow, never shrink)"
  type        = number
}

variable "ssh_public_key" {
  description = "SSH public key content (derived from private key in CI)"
  type        = string
}

variable "operator_ssh_keys" {
  description = "Public keys of the operators' own machines, one per entry (the OPERATOR_SSH_KEYS variable in CI). Installed on the server when it is created; Ansible keeps root's authorized_keys in step afterwards"
  type        = list(string)

  validation {
    condition     = length(var.operator_ssh_keys) > 0
    error_message = "operator_ssh_keys must hold at least one key, or a rebuilt server would let only CI log in."
  }
}
