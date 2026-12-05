# Cryptography

Where Wall & Shadow depends on public-key cryptography, what we require of
it, and the runbooks for moving each piece. Written in December 2026, after
the NSA's advisory urging an immediate move to post-quantum cryptography, which
singles out elliptic curves other than P-384 and P-521 (so P-256, X25519 and
Ed25519). For the background, see
[Filippo Valsorda's reading of it](https://words.filippo.io/nsa-advisory/).

## Policy

Two kinds of public-key use, with different urgency:

- **Key exchange** protects confidentiality. Traffic recorded today can be
  decrypted whenever the key exchange falls ("harvest now, decrypt later"), so
  this has to be post-quantum *now*: a hybrid of ML-KEM (or sntrup761 in older
  OpenSSH) with X25519.
- **Signatures** (certificates, token signing, SSH keys) only matter while an
  attack is live: a broken signature lets someone impersonate us *after* the
  break, not decrypt what was sent before it. Until post-quantum signatures
  (ML-DSA) are available where we need them, we use the CNSA 1.0 stopgap:
  **ECDSA P-384 (or P-521), or RSA-3072 and larger**. No P-256, no Ed25519.

Symmetric cryptography and hashes are unaffected: the app's HS256 session
tokens, bcrypt password hashes, PostgreSQL's SCRAM logins, PKCE, the S3 request
signatures, the backup encryption, and image digests are all fine as they are.

`.github/workflows/crypto-posture.yml` checks the live deployment against this
policy weekly (and on demand), using `infra/scripts/crypto-posture.sh`.

## Inventory

| Use | Key exchange | Signatures | Who controls it |
| --- | --- | --- | --- |
| Browser → our site (TLS, Caddy) | X25519MLKEM768 (Caddy's default) | Certificate key P-384 (`key_type` in `ansible/templates/Caddyfile.j2`); Let's Encrypt chain P-384 | Us; the chain is Let's Encrypt's |
| Login tokens (Zitadel → our server) | — | Zitadel's web key: P-384 ([rollover runbook](#zitadel-signing-key-rollover)); our server accepts only the algorithms in `OIDC_ALGORITHMS` (`was-web/server/src/auth/oidc.ts`) | Us, in the Zitadel console |
| Browser / server → Zitadel (TLS) | X25519MLKEM768 | Zitadel's certificate | Zitadel |
| SSH to the VPS | Post-quantum hybrids only (`ssh_kex_algorithms` in `ansible/vars/main.yml`) | Host keys P-384 + RSA-3072; client keys P-384 / RSA-3072+ (`ssh_restrict_client_keys`; [rotating them](#rotating-ssh-client-keys)) | Us |
| Database backups → Hetzner Object Storage | X25519 only (Hetzner's side) | — | Hetzner; the dumps are encrypted with AES-256 before upload, so it doesn't matter |
| User images: browser / server → Hetzner Object Storage | X25519 only | P-256 certificate | Hetzner |
| VPS → GHCR (image pulls) | X25519 only | RSA-4096 certificate | GitHub; deploys pin images by digest, so integrity doesn't rest on it |
| Caddy → Let's Encrypt (ACME) | X25519 only | ACME account key (Caddy's default) | Let's Encrypt |
| CI → Hetzner API, GitHub Actions | Theirs | Theirs | Hetzner, GitHub |
| apt and npm package signatures | — | Theirs | Ubuntu, PostgreSQL, Caddy, npm |
| PostgreSQL | Local socket / loopback only | — | — |

Outside our hands: Let's Encrypt issuing ML-DSA certificates (and the
Certificate Transparency logs browsers rely on), Hetzner and GitHub offering
post-quantum key exchange, and package signing keys. Worth asking Hetzner for
X25519MLKEM768 on Object Storage: browsers load user images from it directly.

## Rolling out

The order matters: some steps need the one before.

1. **Check your SSH client.** Every machine that logs in to the VPS must offer
   one of the server's key exchanges. Today that is only
   `sntrup761x25519-sha512@openssh.com`, until the server runs OpenSSH 9.9 or
   later (Ubuntu 26.04), which adds `mlkem768x25519-sha256`. OpenSSH 9.0 and
   later offer sntrup761 by default, but **Fedora and RHEL** don't: their
   system-wide crypto-policies drop it in favour of ML-KEM. Check with
   `ssh -G wallandshadow.com | grep -i '^kexalgorithms'`. If sntrup761 is
   missing, add it for this server in `~/.ssh/config`:

   ```
   Host wallandshadow.com test.wallandshadow.com
       KexAlgorithms +sntrup761x25519-sha512@openssh.com
   ```

   (GitHub's runners have OpenSSH 10.2 and offer both.)
2. **Create the backup passphrase.** `openssl rand -base64 32`, keep it in your
   password manager, and save it as the `BACKUP_PASSPHRASE` secret in the
   `hetzner` environment. Provisioning refuses to run without it.
3. **Provision** (plan, then apply: see
   [SERVER_OPERATIONS.md](SERVER_OPERATIONS.md#the-provision-workflow)). This
   installs the sshd policy, Caddy's `key_type`, and the encrypting backup
   script. Copy the `VPS_KNOWN_HOST` block the run prints into that variable.
   Your own `known_hosts` most likely carries the RSA host key already
   (OpenSSH learns all of a server's host keys by default), so logging in still
   works and picks up the new P-384 key. If it asks you to accept a host key
   instead, check the fingerprint against the printed block before you do
   (`ssh-keygen -lf <(printf '%s\n' '<a line of the block>')`).
4. **[Re-issue the TLS certificates](#re-issuing-the-tls-certificates)** as P-384.
5. **[Verify a backup restores](#verifying-a-backup)**, then delete the old
   unencrypted dumps.
6. **[Roll over Zitadel's signing key](#zitadel-signing-key-rollover).**
7. **[Rotate the SSH client keys](#rotating-ssh-client-keys)** and switch on
   `ssh_restrict_client_keys`.
8. Run **Actions → Crypto posture → Run workflow**. It passes once all of the
   above is done.

## Re-issuing the TLS certificates

Caddy keeps serving a certificate it already holds until renewal, whatever
`key_type` says. Run the posture check first: if it already reports P-384 keys,
there is nothing to do. Otherwise **(on the server)** move the stored
certificates aside and restart Caddy, which then obtains new ones. Expect a
few seconds without HTTPS while it does.

```bash
cd /mnt/pgdata/caddy/certificates
ls                                   # expect acme-v02.api.letsencrypt.org-directory
mkdir -p /root/caddy-p256-certs
mv acme-v02.api.letsencrypt.org-directory/{wallandshadow.com,www.wallandshadow.com,test.wallandshadow.com} /root/caddy-p256-certs/
systemctl restart caddy
journalctl -u caddy --since '-5 min' | grep -iE 'obtain|error'
```

Expect `certificate obtained successfully` for each of the three names. Then
re-run the posture check. Once it passes, delete `/root/caddy-p256-certs`. If
issuance fails, move the directories back and restart Caddy.

## Verifying a backup

Nightly backups are encrypted with `BACKUP_PASSPHRASE` (gpg, AES-256) and
uploaded as `wallandshadow-<timestamp>.sql.gz.gpg`. The backup script decrypts
each file again before uploading it, but only a restore on another machine,
with the passphrase from your password manager, proves you can get the data
back without the server.

**(on the server)** Run a backup now, rather than waiting for the night, and
download it from the bucket:

```bash
/usr/local/bin/pg_backup.sh            # expect "Backup complete: wallandshadow-….sql.gz.gpg"
export AWS_ACCESS_KEY_ID=$(grep '^S3_ACCESS_KEY=' /mnt/pgdata/wallandshadow/secrets | cut -d= -f2-)
export AWS_SECRET_ACCESS_KEY=$(grep '^S3_SECRET_KEY=' /mnt/pgdata/wallandshadow/secrets | cut -d= -f2-)
aws s3 ls s3://wallandshadow-backups/db/ --endpoint-url https://hel1.your-objectstorage.com | tail -n 3
DUMP=wallandshadow-YYYYMMDD-HHMMSS.sql.gz.gpg
aws s3 cp "s3://wallandshadow-backups/db/$DUMP" /root/ --endpoint-url https://hel1.your-objectstorage.com
```

**(on your own machine, in the dev container)** Copy it over (it is
encrypted, so the copy is safe anywhere) and restore it into a scratch
database:

```bash
scp "root@wallandshadow.com:/root/wallandshadow-*.sql.gz.gpg" .
ansible/verify_backup.sh wallandshadow-YYYYMMDD-HHMMSS.sql.gz.gpg
```

It prompts for the passphrase, restores into `wallandshadow_restore_check`,
prints row counts for the main tables, and drops the scratch database. Expect
the `users` count to match production's
(`sudo -u postgres psql -d wallandshadow -Atc 'SELECT count(*) FROM users'`).
A wrong passphrase fails with `decryption failed: Bad session key`. Then remove
`/root/wallandshadow-*.sql.gz.gpg` from the server.

**The old unencrypted dumps.** Dumps from before this change are
`wallandshadow-….sql.gz`, without `.gpg`. Once an encrypted backup has restored,
delete them **(on the server, with the credentials above)**:

```bash
aws s3 rm s3://wallandshadow-backups/db/ --recursive --exclude '*' --include '*.sql.gz' \
  --endpoint-url https://hel1.your-objectstorage.com --dryrun
```

Check the list, then run it again without `--dryrun`.

**Changing the passphrase.** Update the secret and provision. Older backups
stay encrypted with the old passphrase, so keep it until they have aged out of
the bucket.

## Zitadel signing-key rollover

Zitadel signs the access tokens our server verifies. Its keys were RSA-2048
until December 2026, when they rolled over to an ECDSA P-384 web key by the
steps below. The next rollover (to ML-DSA, once it's available) follows the
same steps. Zitadel publishes every web key in its
JWKS (`<issuer>/oauth/v2/keys`), whether active or not, and signs with the
active one. Our server looks keys up by `kid` and refetches the JWKS when it
meets a new one, so it needs no restart. The SPA (oidc-client-ts) doesn't
check token signatures itself, so it needs no change either.

Zitadel's console can create web keys but not activate or delete them, so
those two steps go through its Web Key API. The API needs a token with
the `iam.web_key.*` permissions, which only the **Instance Owner**
(`IAM_OWNER`) administrator role has:

- Create a service account (Users → Service Accounts) and give it a
  personal access token with a short expiry.
- On the **Instance**, open **Administrators** (in the details on the
  right; older consoles call them Managers) and add the service account
  with `IAM_OWNER`. This is not a project role assignment, which needs
  project roles of your own.
- Remove it from Administrators, or delete it, when the rollover is done:
  the token can administer the whole instance.

The calls below use the API's Connect form (`POST` to
`/zitadel.webkey.v2.WebKeyService/<Method>`). Zitadel's docs also show REST
paths (`/v2/web_keys/…`), but our Zitadel Cloud instance didn't answer those.
`ISSUER` must be exactly `OIDC_ISSUER`, including `https://`: without the
scheme curl speaks plain HTTP, and the token goes out unencrypted.

```bash
ISSUER=https://<instance>.zitadel.cloud   # exactly OIDC_ISSUER
TOKEN=<the personal access token>
webkey() {  # webkey <Method> <JSON body>
  curl -sS -X POST "$ISSUER/zitadel.webkey.v2.WebKeyService/$1" \
    -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
    -H 'Connect-Protocol-Version: 1' -d "$2"; echo
}
webkey ListWebKeys '{}' | jq '.webKeys[] | {id, state, creationDate, ecdsa, rsa}'
```

1. **Create the key.** In the Zitadel console (Instance → OIDC keys),
   create a web key: ECDSA, P-384. The list above shows it as not active,
   and the posture check lists it as a P-384 OIDC key once it's published.
2. **Deploy a server that accepts the new key's algorithm.** Add it to
   `OIDC_ALGORITHMS` in `was-web/server/src/auth/oidc.ts`, alongside the
   current one, and deploy to test and production. The server refuses any
   algorithm not listed, so activating the key before this signs everyone
   out.
3. **Activate the new key**, at least 5 minutes after creating it, so caches
   have its public key. This also deactivates the RSA key. New tokens are
   signed ES384; tokens already issued stay RS256 and remain valid until they
   expire.

   ```bash
   webkey ActivateWebKey '{"id":"<P-384 key id>"}'
   ```

   Expect `{"changeDate": "…"}`, and the list to show the P-384 key as
   `STATE_ACTIVE` and the RSA key as `STATE_INACTIVE`.
4. **Check sign-in** on test and production: sign out and in again, then use
   the app. Copy the token from an API request's `Authorization: Bearer …`
   header in the browser's network panel. It is a JWT (`eyJ…`, three
   base64url parts joined by dots), and the first part is its header. Decode
   that in the same tab's console, not on a website, because the token is a
   live credential:

   ```js
   t = 'eyJ…'   // the token, without "Bearer "
   JSON.parse(atob(t.split('.')[0].replace(/-/g, '+').replace(/_/g, '/')))
   ```

   Expect `"alg": "ES384"` and the P-384 key's ID as `kid`. If sign-in fails,
   activate the RSA key again the same way and look at the server logs.
5. **Wait out the old tokens**: at least the access token lifetime in
   Zitadel's OIDC token settings (12 hours by default). Deleting a key
   invalidates every token it signed, so deleting early signs everyone out.
6. **Delete the RSA keys** (both: Zitadel created two when web keys were
   first enabled). Only inactive keys can be deleted.

   ```bash
   webkey DeleteWebKey '{"id":"<RSA key id>"}'
   ```

7. **Remove the old algorithm** from `OIDC_ALGORITHMS` and deploy, so a token
   signed with the old kind of key is refused even if one reappears. The posture check's OIDC
   lines now all pass. Then remove the service account's `IAM_OWNER`.

## Rotating SSH client keys

Root's `authorized_keys` on the VPS is written by provisioning, from exactly
two sources:

- **The deploy key**, the public half of the `SSH_PRIVATE_KEY` secret, which
  CI uses.
- **`OPERATOR_SSH_KEYS`**, a variable (not a secret: public keys aren't
  secret) in the `hetzner` environment, holding your own machines' public
  keys, one per line, as in their `.pub` files. Blank lines and `#` comments
  are ignored.

Every provision run rewrites the file from these, so a key removed from the
variable stops working at the next run, and hand edits on the server are
lost. Provisioning refuses an empty variable or a line that isn't a valid
public key. OpenTofu also gives the same keys to Hetzner, so a rebuilt server
lets your machines in from its first boot, before Ansible has run.

Each key becomes ECDSA P-384 (or RSA-4096). Once none is weaker,
`ssh_restrict_client_keys` makes sshd refuse anything else. The playbook
refuses to switch it on while any key it would authorize is weaker, so the
switch can't lock anyone out.

**Your own machines.** On each machine:

```bash
ssh-keygen -t ecdsa -b 384 -f ~/.ssh/wallandshadow_ecdsa384
cat ~/.ssh/wallandshadow_ecdsa384.pub
```

Put the `.pub` lines in `OPERATOR_SSH_KEYS` (**Settings → Environments →
hetzner → Environment variables**), replacing the old keys, and run the
provision workflow (plan, then apply). The plan shows a Hetzner key record
created for each new key, and one deleted for each removed key: the guard
refuses deletions, so removing a key needs **allow_replace**. The server
itself is not replaced: its `ssh_keys` are in `ignore_changes`. Hetzner
refuses a key it already holds, so if you uploaded one of these keys in the
Hetzner Console by hand, delete it there first.

Keep a login open while the run applies, then check each machine from a new
terminal before closing it:

```bash
ssh -o IdentitiesOnly=yes -i ~/.ssh/wallandshadow_ecdsa384 root@wallandshadow.com true && echo ok
```

Point each machine's `~/.ssh/config` entry for the server at the new key
(`IdentityFile ~/.ssh/wallandshadow_ecdsa384`).

**The deploy key.** Follow
[SERVER_OPERATIONS.md](SERVER_OPERATIONS.md#rotating-the-deploy-ssh-key). Its
`ssh-keygen` line makes a P-384 key. The workflows don't care what type the
key is.

**The restriction.** `ssh_restrict_client_keys` in `ansible/vars/main.yml` is
on (since December 2026). If a provision run stops at "Refuse to restrict
client keys while a weaker key is authorized", a key in `OPERATOR_SSH_KEYS` or
`SSH_PRIVATE_KEY` is weaker than the policy allows; the message lists it.

A server **rebuild** has new host keys, so each machine warns that the host
key has changed. Remove the old entries with `ssh-keygen -R wallandshadow.com`
(and the same for `test.wallandshadow.com`), and check the new fingerprint
against the `VPS_KNOWN_HOST` block the provision run prints.

## Next steps, when they're available

- **ML-KEM for SSH.** OpenSSH 9.9 added `mlkem768x25519-sha256`, already first
  in `ssh_kex_algorithms`. The server gets it when it's rebuilt onto Ubuntu
  26.04 ([SERVER_OPERATIONS.md](SERVER_OPERATIONS.md#rebuilding)). Rehearse
  that rebuild before you need it in a hurry.
- **ML-DSA SSH keys.** Filippo recommends `ssh-mldsa44-ed25519` keys, which
  he says need OpenSSH 10.6. Ubuntu 26.04 ships 10.2.
- **ML-DSA certificates** from Let's Encrypt, and an ML-DSA web key in Zitadel.
  Add the algorithm to `OIDC_ALGORITHMS` first (jose and Node need to support
  it), then roll over as above.
