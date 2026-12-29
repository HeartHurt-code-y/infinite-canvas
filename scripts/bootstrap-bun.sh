#!/usr/bin/env bash
set -euo pipefail

# Read the version before any JavaScript runtime has been installed.
version="$(sed -nE 's/.*"packageManager"[[:space:]]*:[[:space:]]*"bun@([^"]+)".*/\1/p' package.json)"
if ! [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
  echo "package.json must pin Bun in packageManager" >&2
  exit 1
fi

bin_dir="${BUN_INSTALL:-$HOME/.bun}/bin"
if [ -x "$bin_dir/bun" ] && [ "$("$bin_dir/bun" --version)" = "$version" ]; then
  "$bin_dir/bun" --version
  exit 0
fi

case "$(uname -s)" in
  Darwin) platform=darwin ;;
  Linux) platform=linux ;;
  *) echo "Bun bootstrap supports Linux and macOS" >&2; exit 1 ;;
esac
case "$(uname -m)" in
  arm64|aarch64) arch=aarch64 ;;
  x86_64) arch=x64 ;;
  *) echo "Unsupported Bun architecture: $(uname -m)" >&2; exit 1 ;;
esac
asset="bun-$platform-$arch"
download_dir="$(mktemp -d)"
trap 'rm -rf -- "$download_dir"' EXIT
curl --proto '=https' --tlsv1.2 --retry 2 --connect-timeout 10 --max-time 180 -fsSL \
  "https://github.com/oven-sh/bun/releases/download/bun-v$version/$asset.zip" -o "$download_dir/bun.zip"
unzip -q "$download_dir/bun.zip" -d "$download_dir"
mkdir -p "$bin_dir"
install -m 755 "$download_dir/$asset/bun" "$bin_dir/bun"
test "$("$bin_dir/bun" --version)" = "$version"
"$bin_dir/bun" --version
