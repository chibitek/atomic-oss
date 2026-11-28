# Linux release signatures (minisign)

Every Atomic Linux package in Chibitek's update feed, the `.deb` and the
AppImage, has a detached [minisign](https://jedisct1.github.io/minisign/)
signature beside it: `<package>.minisig`. Releases before the first signed
one have no `.minisig`.

## Verify a download

1. Install minisign: `sudo apt install minisign` on Ubuntu, or
   `brew install minisign` on macOS.
2. Download the package and its `.minisig` from the same feed folder (see
   [Linux desktop, Download packages](linux-desktop.md#download-packages)),
   for example `Atomic-<version>-amd64.deb` and
   `Atomic-<version>-amd64.deb.minisig`.
3. Verify it with Chibitek's Linux release public key, key ID
   `6C309D07450F3ADA`:

   ```sh
   minisign -Vm Atomic-<version>-amd64.deb -P RWTaOg9FB50wbLPX90Tehn0uV/ToRr+kDox4lGRjjfXCtdPWqIe6O4Uq
   ```

   The same key is in this repository at
   [`docs/keys/atomic-linux-minisign.pub`](keys/atomic-linux-minisign.pub),
   so `minisign -Vm <file> -p docs/keys/atomic-linux-minisign.pub` works too.

A good file prints `Signature and comment signature verified` and a trusted
comment naming the version and the file, for example
`Trusted comment: Atomic 0.1.180 Atomic-0.1.180-amd64.deb`. Check that the
version and name in the trusted comment match the file you downloaded.

If minisign reports anything else, do not install the package. Delete it,
download it again from the feed, and tell the Chibitek dev team if it still
fails.

The `sha512` check in `latest-linux.yml` still applies. It proves the
download is the file the yml names. The signature also proves Chibitek
signed that file.

## How releases are signed

`pnpm release:linux` signs each package after the dry-run gate and before
anything is uploaded (`scripts/release-minisign.mjs`):

- The secret key and its password are only in 1Password, in the item
  **Atomic Linux release signing (minisign)** in the vault the release
  service account reads (`ATOMIC_OP_VAULT`, default "Shared with Grok Bot";
  `scripts/release-secrets.mjs`). Nothing secret is in this repository.
- The key file is written to a private temporary folder for minisign, then
  overwritten and removed. The password reaches minisign on stdin, never in
  argv or the console.
- Every signature is verified against `docs/keys/atomic-linux-minisign.pub`
  before upload. If the 1Password key and the committed public key ever
  differ, the release stops.
- The `.minisig` files are uploaded after the packages and before the yml,
  and like the packages they are never replaced.
- The release machine needs minisign installed (`brew install minisign`).

`--dry-run` stops before signing, so it reads no secrets.

## Rotating the key

Generate a new pair on a trusted machine and replace the 1Password item's
key file and password. Commit the new public key to
`docs/keys/atomic-linux-minisign.pub` and update the key ID and public key
in this file, in the same change. Signatures from the old key stay valid for
old releases. Say in the release notes which key signed which versions.
