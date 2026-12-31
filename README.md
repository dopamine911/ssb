# ssb

[SST](https://sst.dev)'s CLI and engine, rewritten in [Blood](https://blood-lang.org). It runs an existing `sst.config.ts` on SST 4.9.3's components and Pulumi, and shares state, locks and secrets with the official `sst`.

> [!WARNING]
> Experimental. Blood is pre-alpha, and its AES-GCM, which encrypts your secrets here, is unaudited. Don't use this for production stages.

## Set up

You need Linux, git, node, npm, bun, go, curl, Clang 16+, OpenSSL 3 with its headers (`libssl-dev` on Debian and Ubuntu), the AWS CLI v2 and Blood 0.0.27.

```sh
./scripts/setup.sh       # builds SST's components, installs esbuild and Pulumi in ~/.local/share/ssb
blood build -o ./ssb
```

## Use

```sh
ssb deploy --stage dev      # also: --target A,B  --exclude A,B  --dev
ssb diff --stage dev
ssb refresh --stage dev
ssb remove --stage dev
ssb secret set ApiKey value # or pipe the value in; --fallback for every stage
ssb secret list
ssb secret remove ApiKey
ssb unlock                  # after an interrupted update
```

Without `--stage`, it uses `SST_STAGE`, then `.sst/stage`, then your user name.

## What works

| | |
|---|---|
| State home | `aws`, `local` |
| Functions | Node.js, Python, Go, Rust, or a prebuilt `bundle` |
| Components | Those needing Pulumi providers, function builds, build commands or SST's AWS helpers, such as `StaticSite` and `Router` |

Not supported yet; each stops with an error:

- Running site dev commands in `ssb dev`
- The `cloudflare` home
- Cloudflare Workers, and DNS records on Cloudflare or Vercel
- `providers.aws.assumeRoles`; use a profile that assumes the role
- `catalog:` versions in `nodejs.install`

It doesn't generate Python or Ruby types.

## Differences from `sst`

- The lock is created conditionally, so two deploys can't both take it.
- If the final state can't be saved, the stage stays locked and the state file is kept. `sst` deletes it and unlocks.
- The component server listens on `127.0.0.1` and refuses requests a web page could send. `sst` listens on every interface.
- AWS is called through the `aws` CLI, except for dev mode's connection to deployed functions. That one is written in Blood and secured by the system's OpenSSL, not by Blood's own TLS. Blood's OpenSSL package is an early version for Linux only.
- Files with a cache header are uploaded only when they change. `sst` uploads them on every update that touches the site's files.
- Router and key-value updates give up after 100 conflicts with other deploys. `sst` retries forever.
- Shared buckets are created only when AWS confirms the account has no SST bootstrap, not when the check fails.
- A function's URL is created before its permissions. `sst` 4.9.3 creates them together, and AWS can refuse that with a 409.

`StaticSite`, `Router` and `Nextjs` (Next.js 14.2) are tested on AWS. Other server-rendered sites, `Vector`, hosted zone lookups and the RDS role lookup use ported code that has not run against AWS yet.

## Dev mode

`ssb dev` deploys the stage in dev mode, then deploys again whenever `sst.config.ts` or a file it imports is saved. A failed deploy shows its error and keeps waiting. Ctrl-C stops it.

**Functions run on your machine**, whether they are written in Node.js, Python, Go or Rust. Dev mode replaces their deployed code with a stand-in that forwards each request to `ssb`, which runs your code with the function's own environment, links and AWS permissions. Saving a file restarts the functions that use it. Their logs and errors appear in the terminal. Run `ssb deploy` to put the real code back.

- Functions run with your machine's tools and processor, not Lambda's. Python container functions run without Docker, so system packages from their `Dockerfile` are missing.
- Rust functions need only Rust in dev mode, not Cargo Lambda. A first build can take minutes, and other functions wait for it.
- A streamed response arrives all at once, when the function has finished.
- Changing a function's code while it answers a request ends that request with an error.

Dev mode needs an AppSync events API that every app in the account and region shares. If there is none, `ssb dev` stops and asks you to run `ssb dev --create-events-api` once.

## Python

Python functions need [uv](https://docs.astral.sh/uv/) and a `pyproject.toml` at the project root. Each function's package needs its own `pyproject.toml` with a build backend.

`ssb` packages some functions differently from `sst`:

- Dependencies are installed for the function's `runtime`. `sst` uses whichever Python `uv` finds locally, which can ship compiled code that Lambda can't load.
- For Python 3.11 and older, only builds that support Lambda's older Linux are used. If a compiled dependency has none, the build fails.
- Packages in nested folders work, as do packages named differently from their folder.
- Your `.venv` is not changed. `sst` runs `uv sync`.

A function without compiled dependencies gets the same bundle from both tools, unless its package is one of those `sst` can't place.

### Container images

`python: { container: true }` needs a running Docker with buildx. A `Dockerfile` next to the function's `pyproject.toml` is used unchanged; otherwise SST's built-in one is used.

- The built-in Dockerfile is set to the function's `runtime`. `sst` always builds it with Python 3.11.
- Removing a stage leaves its images in the account's shared `sst-asset` repository.
- Switching a stage between `sst` and `ssb` can rebuild an image once, because `ssb` gives the Dockerfile the same file mode on every machine.

## Go

Go functions need Go installed and a `go.mod` in the handler's folder or above it. The handler is a folder or a `.go` file. Code that needs cgo doesn't build.

A handler in a folder below `go.mod` works. `sst` can't build those: it looks for a standard library package with that name.

## Rust

Rust functions need Rust and [Cargo Lambda](https://www.cargo-lambda.info). The handler is the path to a crate, such as `./crates/api/`. Add a binary's name to build that one: `./crates/api/.push`. Without a name, `ssb` builds the binary named after the package.

- Crates inside a Cargo workspace work, and so do handlers without a binary name. `sst` fails on both.
- Rust functions build one at a time, because Cargo Lambda can fail when two first builds overlap.

## Next.js

Two settings are needed, with `sst` as well as `ssb`:

- In `tsconfig.json`, add `sst.config.ts` to `exclude`. Otherwise `next build` type-checks SST's own components and fails.
- In `next.config.js`, keep the SST SDK out of the bundle if a page uses `Resource`. SDK 4.9.3 is marked as free of side effects, so Next.js drops the code that loads the links, and the page fails with "It does not look like SST links are active".

```js
module.exports = {
  experimental: { serverComponentsExternalPackages: ["sst"] },
};
```

`diff` always lists changes for a Next.js site, because every build differs.

## Develop

### Components in Blood

SST's components are moving from TypeScript to Blood one at a time. So far `Queue` and its subscriber have; the others still run SST's own code.

A component in Blood describes what to create: resources, their settings, and what each setting comes from. `src/component.blood` picks the component, `src/queue.blood` is an example, and `components/blood.ts` carries descriptions out with Pulumi's SDK. It knows no particular component. The TypeScript class keeps only its types and documentation, for `sst.config.ts`.

`blood test` runs the tests. `src/engine.blood` drives Pulumi, `src/rpc.blood` answers the components, `src/resources.blood` holds the AWS helpers, `src/aws.blood` calls the `aws` CLI, `src/home.blood` stores state, `src/project.blood` loads the app, `src/dev.blood` runs dev mode, `src/events.blood` and `src/packets.blood` connect it to deployed functions, `src/local.blood` and `src/local_run.blood` run them on this machine, and `js/build.mjs` runs esbuild. `scripts/setup.sh` also installs `components/` and applies `ssb`'s fix to SST's components. After changing any of these or `js/build.mjs`, raise the revision in `scripts/setup.sh` and `src/project.blood`, and run setup again.

All AWS calls go through the `AwsApi` service. Tests provide `AwsApi.Fake` from `src/aws_tests.blood`, an in-memory AWS that can fail any call (`FakeAws.fail_on`) or let another deploy write at a chosen moment (`FakeAws.rival`).

## License

Parts are ported from SST, which is MIT licensed; see `THIRD_PARTY_NOTICES`.
