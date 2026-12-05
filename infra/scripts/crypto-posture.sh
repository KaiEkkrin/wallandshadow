#!/usr/bin/env bash
# =============================================================================
# Check the live deployment against our cryptographic policy
# (docs/CRYPTOGRAPHY.md). Every check runs; the script fails if any did.
#
#   - TLS (prod and test): the server completes a handshake offering only the
#     X25519MLKEM768 hybrid, and its certificate key is P-384 / P-521 or
#     RSA-3072+.
#   - OIDC: every key in the issuer's JWKS is P-384 / P-521 or RSA-3072+. The
#     issuer is read from the production Content-Security-Policy, which names
#     the one the app actually uses.
#   - SSH: the VPS offers only the key exchanges and host key algorithms in
#     ansible/vars/main.yml.
#
# Usage: infra/scripts/crypto-posture.sh [domain]   (default wallandshadow.com)
# Needs OpenSSL 3.5 or later, OpenSSH, curl and jq, all preinstalled on
# GitHub's ubuntu-latest runners.
# =============================================================================

set -uo pipefail

DOMAIN=${1:-wallandshadow.com}
VARS="$(dirname "$0")/../../ansible/vars/main.yml"
failures=0

pass() { echo "ok    $*"; }
fail() { echo "FAIL  $*"; failures=$((failures + 1)); }

# One policy list from ansible/vars/main.yml, comma-joined. The lists are
# plain block sequences ("key:" then "  - item" lines), so awk is enough.
policy() {
  awk -v key="$1:" '$0 == key { inlist = 1; next }
    inlist && /^  - / { print $2; next }
    inlist { exit }' "$VARS" | paste -sd, -
}

# Is every comma-separated item of $1 in the comma-separated list $2?
all_in() {
  local item
  for item in ${1//,/ }; do
    [[ ",$2," == *",$item,"* ]] || return 1
  done
}

# "<bits> <type>" for a PEM public key or certificate on stdin.
key_summary() {
  openssl x509 -noout -pubkey 2>/dev/null | openssl pkey -pubin -noout -text 2>/dev/null |
    awk '/Public-Key:/ { gsub(/[()]/, ""); bits = $2 } /ASN1 OID:/ { curve = $3 }
         END { print bits, (curve == "" ? "RSA" : curve) }'
}

strong_key() {  # bits type
  case "$2" in
    secp384r1 | secp521r1) return 0 ;;
    RSA) [ "$1" -ge 3072 ] ;;
    *) return 1 ;;
  esac
}

# ── TLS ──────────────────────────────────────────────────────────────────────
# OpenSSL before 3.5 has no ML-KEM and rejects the group outright, which
# would read as the server failing the check.
if ! openssl list -kem-algorithms 2>/dev/null | grep -qi 'mlkem768'; then
  fail "TLS: this OpenSSL ($(openssl version)) can't offer X25519MLKEM768; the TLS key exchange checks need 3.5 or later"
  tls_pq_supported=false
else
  tls_pq_supported=true
fi

for host in "$DOMAIN" "test.$DOMAIN"; do
  if $tls_pq_supported; then
    if echo | timeout 15 openssl s_client -connect "$host:443" -servername "$host" \
        -groups X25519MLKEM768 >/dev/null 2>&1; then
      pass "TLS $host: X25519MLKEM768 key exchange"
    else
      fail "TLS $host: no handshake with X25519MLKEM768 alone"
    fi
  fi

  read -r bits type < <(echo | timeout 15 openssl s_client -connect "$host:443" \
    -servername "$host" 2>/dev/null | key_summary)
  if strong_key "${bits:-0}" "${type:-none}"; then
    pass "TLS $host: certificate key $type ($bits bits)"
  else
    fail "TLS $host: certificate key ${type:-unknown} (${bits:-?} bits); want P-384 or RSA-3072+"
  fi
done

# ── OIDC signing keys ────────────────────────────────────────────────────────
issuer=$(curl -fsSI "https://$DOMAIN/" | tr -d '\r' |
  grep -i '^content-security-policy:' | grep -o 'connect-src[^;]*' | grep -o 'https://[^ ;]*' | head -1)
if [ -z "$issuer" ]; then
  fail "OIDC: no issuer in https://$DOMAIN/'s Content-Security-Policy connect-src"
elif ! jwks=$(curl -fsS "$issuer/oauth/v2/keys"); then
  fail "OIDC: could not fetch $issuer/oauth/v2/keys"
else
  # A JWK's RSA modulus "n" is base64url without padding or leading zero bytes.
  while read -r kid summary; do
    read -r bits type <<<"$summary"
    if strong_key "$bits" "$type"; then
      pass "OIDC key $kid: $type ($bits bits)"
    else
      fail "OIDC key $kid: $type ($bits bits); want P-384 or RSA-3072+"
    fi
  done < <(jq -r '.keys[] | [.kid,
      (if .kty == "RSA" then "\((.n | length) * 6 / 8 | floor * 8) RSA"
       elif .crv == "P-384" then "384 secp384r1"
       elif .crv == "P-521" then "521 secp521r1"
       else "0 \(.crv // .kty)" end)] | @tsv' <<<"$jwks")
fi

# ── SSH ──────────────────────────────────────────────────────────────────────
# Log the server's KEXINIT proposal, then stop: BatchMode with no key means
# authentication fails, which is fine — the proposal comes first. ssh ends
# its debug lines with \r\n; the \r would end up in the last algorithm.
kexinit=$(timeout 30 ssh -vv -o BatchMode=yes -o StrictHostKeyChecking=no \
  -o UserKnownHostsFile=/dev/null -o ConnectTimeout=15 \
  "posture-check@$DOMAIN" true 2>&1 | tr -d '\r' |
  sed -n '/peer server KEXINIT proposal/,/host key algorithms/p')
server_kex=$(sed -n 's/^debug2: KEX algorithms: //p' <<<"$kexinit")
server_hostkey=$(sed -n 's/^debug2: host key algorithms: //p' <<<"$kexinit")
# OpenSSH's protocol-extension markers ride in the key exchange list.
server_kex_algorithms=$(tr ',' '\n' <<<"$server_kex" | grep -v -e '^ext-info-' -e '^kex-strict-' | paste -sd, -)

if [ -z "$server_kex" ]; then
  fail "SSH $DOMAIN: could not read the server's key exchange proposal"
else
  if all_in "$server_kex_algorithms" "$(policy ssh_kex_algorithms)"; then
    pass "SSH $DOMAIN: key exchanges $server_kex_algorithms"
  else
    fail "SSH $DOMAIN: key exchanges $server_kex_algorithms; want only $(policy ssh_kex_algorithms)"
  fi
  if all_in "$server_hostkey" "$(policy ssh_host_key_algorithms)"; then
    pass "SSH $DOMAIN: host key algorithms $server_hostkey"
  else
    fail "SSH $DOMAIN: host key algorithms $server_hostkey; want only $(policy ssh_host_key_algorithms)"
  fi
fi

echo
if [ "$failures" -gt 0 ]; then
  echo "$failures check(s) failed; see docs/CRYPTOGRAPHY.md"
  exit 1
fi
echo "All checks passed"
