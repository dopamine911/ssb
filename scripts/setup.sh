#!/usr/bin/env bash
# Prepares what ssb needs beside its own binary, under ${SSB_DATA:-~/.local/share/ssb}/<version>:
#   platform/  SST's TypeScript components, built from the pinned tag, with ssb's fixes
#   tools/     build.mjs with the esbuild version SST uses
#   pulumi/    the matching Pulumi release (linked to SST's own copy when that matches)
# Needs: git, node, npm, bun, go, curl.
set -euo pipefail

SST_VERSION=4.9.3
SST_COMMIT=4e3f525776a7fe650385339aca1150045a214dc8
PULUMI_VERSION=v3.215.0
ESBUILD_VERSION=0.27.2
PLATFORM_REVISION=3

here=$(cd "$(dirname "$0")/.." && pwd)
data=${SSB_DATA:-${XDG_DATA_HOME:-$HOME/.local/share}/ssb}/$SST_VERSION
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$data"

if [ ! -f "$data/platform/package.json" ]; then
  echo "Building SST $SST_VERSION components..."
  git clone -q -c advice.detachedHead=false --depth 1 --branch "v$SST_VERSION" https://github.com/sst/sst "$work/sst"
  [ "$(git -C "$work/sst" rev-parse HEAD)" = "$SST_COMMIT" ] || { echo "tag v$SST_VERSION moved; refusing to build it" >&2; exit 1; }
  cd "$work/sst/platform"
  bun install --frozen-lockfile >/dev/null
  # Everything up to SST's own container image, which its releases publish.
  sed '/^cd \.\/support\/bridge-task/,$d' scripts/build > scripts/build-local
  bash scripts/build-local >/dev/null
  test -x dist/bridge/bootstrap && test -f dist/nodejs-runtime/index.js
  mkdir "$work/platform"
  cp -R dist src functions package.json tsconfig.json bun.lockb "$work/platform/"
  mv "$work/platform" "$data/platform"
fi

echo "Installing build tools..."
mkdir -p "$data/tools"
cp "$here/js/build.mjs" "$data/tools/build.mjs"
[ -f "$data/tools/package.json" ] || echo '{"private":true}' > "$data/tools/package.json"
npm install --prefix "$data/tools" --silent --no-audit --no-fund --save-exact "esbuild@$ESBUILD_VERSION"
# AWS refuses overlapping changes to one function, and creating its URL also adds a permission,
# so the function's own permissions wait for the URL.
component=$data/platform/src/components/aws/function.ts
ordered='{ parent, dependsOn: [fnUrl] },'
if ! grep -qF "$ordered" "$component"; then
  sed "/new lambda\.Permission(/,/{ parent },/ s/{ parent },/$ordered/" "$component" > "$work/function.ts"
  [ "$(grep -cF "$ordered" "$work/function.ts")" = 6 ] || { echo "SST's Function component doesn't look as expected; not changing it" >&2; exit 1; }
  cp "$work/function.ts" "$component"
fi
# Components written in Blood keep only their types and documentation in TypeScript.
cp -R "$here/components/." "$data/platform/src/components/"
# Last: ssb checks this revision, which covers the tools and the components.
printf %s "$PLATFORM_REVISION" > "$data/platform/ssb-revision"

if [ ! -x "$data/pulumi/pulumi" ]; then
  shared=${XDG_CONFIG_HOME:-$HOME/.config}/sst/bin
  if [ "$("$shared/pulumi" version 2>/dev/null || true)" = "$PULUMI_VERSION" ]; then
    ln -sfn "$shared" "$data/pulumi"
  else
    echo "Downloading Pulumi $PULUMI_VERSION..."
    case "$(uname -s)-$(uname -m)" in
      Linux-x86_64) target=linux-x64 ;;
      Linux-aarch64) target=linux-arm64 ;;
      Darwin-arm64) target=darwin-arm64 ;;
      *) echo "no Pulumi build for $(uname -sm)" >&2; exit 1 ;;
    esac
    file=pulumi-$PULUMI_VERSION-$target.tar.gz
    base=https://github.com/pulumi/pulumi/releases/download/$PULUMI_VERSION
    cd "$work"
    curl -fsSLO "$base/$file"
    curl -fsSL "$base/pulumi-${PULUMI_VERSION#v}-checksums.txt" -o checksums.txt
    grep " $file\$" checksums.txt > wanted.txt
    if command -v sha256sum >/dev/null; then sha256sum -c wanted.txt; else shasum -a 256 -c wanted.txt; fi
    tar -xzf "$file"
    mv pulumi "$data/pulumi"
  fi
fi

echo "Ready: $data"
