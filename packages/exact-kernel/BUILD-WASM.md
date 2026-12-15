# Building smlibwasm from source

**Since 0.1.15** the module is built on USD BRep 1.0.2 (`9701dd0c`) instead of the 1.0.0 that smlibpy v0.6.2 pins, with
smlibpy's kernel patches rebased onto it (`kernel-patches/`, see its README). Everything below about the npm package
being the same bytes holds for 0.1.5 to 0.1.14; for 0.1.15 only the loader and the JavaScript still equal it, and the
release no longer compares with npm. `BUILD-PROVENANCE.json` pins the new module; two builds from scratch on Linux x86_64
gave the same bytes.

`@crispcad/exact-kernel` bundles smlibwasm 0.6.2 (the
[`@classcad/smlibwasm`](https://www.npmjs.com/package/@classcad/smlibwasm) package): its
WebAssembly module as `dist/smlibwasm.wasm`, and its JavaScript and the module's loader inside the
bundle. Since 0.1.5 the release is built from source:
[`scripts/build-smlibwasm.sh`](scripts/build-smlibwasm.sh) builds the whole package tree (the
module and loader with a pinned Emscripten, the JavaScript and type declarations with the pinned
TypeScript) from pinned sources, and [`scripts/release.sh`](scripts/release.sh) bundles that tree.
Every file of it has a sha256 pinned in [`BUILD-PROVENANCE.json`](BUILD-PROVENANCE.json), which
also records the sources and the build and is shipped in the tarball. On 2026-11-26 all 119 files
came out byte-identical to the npm package's (which also holds `fonts/OFL.txt`, the licence of a
font this package leaves out), so the source build and the npm binary are the same bytes, and the
release checks that every time:

- `build-smlibwasm.sh` exits 3 if any built file differs from its pin;
- `release.sh` checks the source build against the pins, downloads the npm tarball and checks its
  integrity (sha512) and every pinned file in it, builds, tests and packs the package on the source
  build, and checks the packed `dist/smlibwasm.wasm` and `dist/bundle-inputs.json`
  (`"build": { "from": "source" }`); any difference stops it;
- `scripts/build.mjs` refuses to bundle a smlibwasm file whose sha256 is not the pinned one, so a
  development build from the lab's npm install (`"from": "npm"`) bundles the same bytes.

The package has no dependency on `@classcad/smlibwasm` any more; the lab itself still installs it
for its `smlib-native` backend, and development builds and tests take it from there.

```sh
sh packages/exact-kernel/scripts/build-smlibwasm.sh   # exit 0: identical; 3: built but differs
OUT=/tmp/smlibwasm sh packages/exact-kernel/scripts/build-smlibwasm.sh   # keep the tree
SMLIBWASM_BUILD=/tmp/smlibwasm sh packages/exact-kernel/scripts/release.sh   # release from it
sh packages/exact-kernel/scripts/release.sh            # or build from source and release
node packages/exact-kernel/scripts/smlibwasm-provenance.mjs <tree>   # check any tree against the pins
```

`build-smlibwasm.sh` needs `git`, `cmake` (3.20 or later; 4.1.1 was used), `ninja`, `python3`,
`shasum`, `node` and `npm` on the PATH, and about 2.4 GB of disk: 1.8 GB for the Emscripten SDK,
which is kept in `~/.cache/crispcad-lab/emsdk-6.0.12` (`EMSDK_DIR`) for the next run, and under
0.5 GB of sources and build tree in a temporary directory (`WORK`) that is removed afterwards.
Remove the SDK with `rm -rf ~/.cache/crispcad-lab/emsdk-6.0.12`. The tree (`wasm/`, `dist/`,
`package.json`, `NOTICE`, `LICENSE`, `LICENSE.usd-brep`, `README.md` and `.source-build.json`)
is written to `OUT` (default inside `WORK`; set `OUT` or `KEEP=1` to keep it). The build compiles
about 365 files and took 5.5 min on an M1 shared with other jobs (6 min on smlibpy's GitHub
runner), with the SDK already installed; the JavaScript takes seconds.

## What is pinned

| Input | Pin | Where it comes from |
|---|---|---|
| smlibpy (bindings, build files, kernel patches) | `a6320aa21df7c7fa4980e10ed5a94f5bcd94ce65`, tag `v0.6.2` | the commit named in the npm package's SLSA provenance |
| usd-brep (SMLib, SM_API, SmPyLib) | `9701dd0cf4b8f4fe379290b3032e9407deb220df`, tag `v1.0.2` (until 0.1.14: `c9c5979f`, 1.0.0, smlibpy v0.6.2's submodule) | the script checks smlibpy's pin and uses 1.0.2 |
| kernel patches | `kernel-patches/*.patch`, smlibpy v0.6.2's `third_party/patches` rebased onto 1.0.2 | this package |
| Emscripten SDK | emsdk `6.0.12` (commit `35ff8a6d150541276abbc6bae512ca90bcfbe220`), release `6e9f6885cb17a3d6c8fd488a5cff730f50aba61d`, emcc 6.0.12 (`5488e0871d46d19a3209988190fa6a653126256f`) | `EMSDK_VERSION` in smlibpy's `.github/workflows/release.yml`, job `npm`; the release hash from that job's log |
| Build | smlibpy's `js/scripts/build-wasm.sh`: CMake, Release, Ninja | as in the release job |
| TypeScript (dist/) | 5.9.3, `npm ci` in `js/`, then `tsc -p tsconfig.build.json && node scripts/declarations.mjs` | smlibpy's `js/package-lock.json` and `npm run build` |

All 119 files are in `BUILD-PROVENANCE.json`; the two of the module:

| File | sha256 (npm `@classcad/smlibwasm@0.6.2`, smlibpy's v0.6.2 release assets, and this build) |
|---|---|
| `wasm/smlibwasm.wasm` (9,430,902 bytes) | `d00feb54a10da2c6b03e1f5d4af448954fa268512e13e3e394fc3797952c1a9e` |
| `wasm/smlibwasm.mjs` (87,118 bytes) | `e8887c9732d0a411425e5047b86dd68de27ea4c40f2cd44ae69803e1aef20d8f` |

The module embeds source paths: the kernel's error messages carry `__FILE__`, and the published
build ran in `/home/runner/work/smlibpy/smlibpy`. The script compiles with
`-ffile-prefix-map=<its checkout>=/home/runner/work/smlibpy/smlibpy`, which changes only those
strings. Nothing else in the output depends on the host: the build here ran on macOS arm64 with
the SDK's arm64 binaries, the published one on Ubuntu x86_64. Emscripten's own system libraries
are built with their paths mapped to `/emsdk/emscripten`, whatever the install path.

The script puts the pinned SDK first on the PATH and checks that `emcmake` is its own, because
`build-wasm.sh` takes any `emcmake` it finds (a Homebrew Emscripten 6.0.2 was found first here).
A Docker build (`emscripten/emsdk:6.0.12`) would work the same way with the checkout mounted at
`/home/runner/work/smlibpy/smlibpy`; it was not tried here.

## Licences of what is compiled

| Part | Licence | Source |
|---|---|---|
| SMLib, SM_API, SmPyLib's binders and error messages (usd-brep `source/`) | Apache-2.0 (`SPDX-License-Identifier: Apache-2.0` in every file) | NVIDIA-Omniverse/usd-brep |
| Patched copies of a few SMLib files (`third_party/patches`), each with a change notice | Apache-2.0 | awv-informatik/smlibpy |
| usd-brep's OpenCASCADE `.brep` reader and writer, copied into `src/cpp/occt` (no OpenCASCADE code: it parses the file format itself) | Apache-2.0 | awv-informatik/smlibpy, from usd-brep |
| smlibpy's C++ (`src/cpp`), the embind layer (`js/cpp`), the TypeScript port (`js/src`) | MIT (AWV Informatik AG) | awv-informatik/smlibpy |
| Emscripten's runtime and system libraries (musl, libc++, libc++abi, compiler-rt, dlmalloc) | MIT / Apache-2.0 with LLVM exception / public domain | emscripten-core |

The npm package as a whole is `MIT AND Apache-2.0 AND OFL-1.1`: the OFL part is the Lato font
in its JavaScript (`dist/_fonts.js`), which this package replaces with an empty module. The
WebAssembly module contains no font. Nothing compiled is under a copyleft licence.

## The published binary's provenance

Independently of the rebuild, the npm tarball can be checked against its provenance:

- `npm view @classcad/smlibwasm@0.6.2 dist.integrity` is
  `sha512-JDHQDdX13u1DiXJvNMfAWG7iyUVPpCVIL8Sfuw+p0CZq1E5sqN9VBFeuj+mEGbSFbZ+6/8ftRn6wnwlMWBu3SQ==`,
  the digest the npm attestations (`https://registry.npmjs.org/-/npm/v1/attestations/@classcad%2fsmlibwasm@0.6.2`)
  sign. Their SLSA provenance names `.github/workflows/release.yml` of awv-informatik/smlibpy at
  `refs/tags/v0.6.2`, commit `a6320aa2`, run 40623359209 on a GitHub-hosted runner.
- The wasm and loader attached to smlibpy's v0.6.2 GitHub release have the same sha256 as the
  files in the npm tarball.
