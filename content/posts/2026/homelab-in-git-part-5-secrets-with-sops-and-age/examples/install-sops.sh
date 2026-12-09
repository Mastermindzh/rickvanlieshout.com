#!/usr/bin/env bash
set -euo pipefail

# Linux only. Checksums from the official SOPS v3.13.3 release.
case "$(uname -m)" in
  x86_64)
    arch=amd64
    checksum=e5bec3346a873ae91d871550f3e698c1aad962aff462a080e40f25fde17fef6b
    ;;
  aarch64|arm64)
    arch=arm64
    checksum=53b0abacd38ef1b12a66d6c100956691b9cefce018d91f81e73ddf7438b94d77
    ;;
  *) echo "Unsupported architecture" >&2; exit 1 ;;
esac

workdir=$(mktemp -d)
trap 'rm -rf -- "$workdir"' EXIT
curl -fsSL "https://github.com/getsops/sops/releases/download/v3.13.3/sops-v3.13.3.linux.${arch}" -o "$workdir/sops"
printf '%s  %s\n' "$checksum" "$workdir/sops" | sha256sum --check
sudo install -o root -g root -m 0755 "$workdir/sops" /usr/local/bin/sops
/usr/local/bin/sops --version --disable-version-check
