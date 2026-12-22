#!/bin/sh
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 CrispCAD contributors
#
# Puts the pinned smlibwasm tree together without compiling it: the npm package's JavaScript and loader,
# which the source build reproduces byte for byte, and the WebAssembly module of an earlier release of
# this package. Every file must have the sha256 pinned in BUILD-PROVENANCE.json, so the tree is the one
# scripts/build-smlibwasm.sh builds; when the module itself changes, build it from source instead.
#
#   sh packages/exact-kernel/scripts/fetch-smlibwasm.sh [out-dir]
#       # default: the package's node_modules/@classcad/smlibwasm, where scripts/build.mjs looks
#
# Environment: SMLIBWASM_FROM, the release the module is taken from (default below).
set -eu
PKG=$(cd "$(dirname "$0")/.." && pwd)
OUT=${1:-$PKG/node_modules/@classcad/smlibwasm}
FROM=${SMLIBWASM_FROM:-0.1.22}
VERSION=$(node -p "require('$PKG/BUILD-PROVENANCE.json').version")
[ ! -e "$OUT" ] || { echo "$OUT exists; remove it first" >&2; exit 1; }
TMP=$(mktemp -d "${TMPDIR:-/tmp}/smlibwasm-fetch.XXXXXX")
trap 'rm -rf "$TMP"' EXIT
mkdir "$TMP/npm" "$TMP/kernel" "$TMP/tree" "$TMP/release"
(cd "$TMP/npm" && npm pack --silent --ignore-scripts "@classcad/smlibwasm@$VERSION" >/dev/null)
tar -xzf "$TMP/npm"/*.tgz -C "$TMP/tree" --strip-components 1
curl -fsSL --retry 3 -o "$TMP/kernel/kernel.tgz" "https://github.com/CrispStrobe/crispcad-kernel-lab/releases/download/exact-kernel-v$FROM/crispcad-exact-kernel-$FROM.tgz"
tar -xzf "$TMP/kernel/kernel.tgz" -C "$TMP/release" --strip-components 1
cp "$TMP/release/dist/smlibwasm.wasm" "$TMP/tree/wasm/smlibwasm.wasm"
rm -rf "$TMP/tree/fonts"
node "$PKG/scripts/smlibwasm-provenance.mjs" "$TMP/tree" || { echo "not the pinned build: run scripts/build-smlibwasm.sh" >&2; exit 1; }
printf '{ "moduleFrom": "exact-kernel-v%s" }\n' "$FROM" >"$TMP/tree/.fetched.json"
mkdir -p "$(dirname "$OUT")"
cp -R "$TMP/tree" "$OUT"
echo "smlibwasm $VERSION tree: $OUT"
