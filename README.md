# ssb

[SST](https://sst.dev)'s CLI and engine, rewritten in [Blood](https://blood-lang.org). It runs an existing `sst.config.ts` on SST 4.9.3's own TypeScript components and Pulumi, and shares state, locks and secrets with the official `sst`.

> [!WARNING]
> Experimental. Blood is pre-alpha, and its AES-GCM, which encrypts your secrets here, is unaudited. Don't use this for production stages.

## Set up

You need git, node, npm, bun, go, curl, Clang 16+, the AWS CLI v2 and Blood 0.0.27.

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
| Functions | Node.js, or a prebuilt `bundle` |
| Components | Those needing only Pulumi providers, function builds and build commands |

Not supported yet; each stops with an error:

- `sst dev`, and the `cloudflare` home
- Python, Go and Rust functions
- Components that call SST's own cloud helpers, such as static and SSR sites, `Router` and `Vector`
- `providers.aws.assumeRoles`; use a profile that assumes the role
- `catalog:` versions in `nodejs.install`

It doesn't generate Python or Ruby types.

## Differences from `sst`

- The lock is created conditionally, so two deploys can't both take it.
- If the final state can't be saved, the stage stays locked and the state file is kept. `sst` deletes it and unlocks.
- The component server listens on `127.0.0.1` and refuses requests a web page could send. `sst` listens on every interface.
- AWS is called through the `aws` CLI, so credentials don't pass through Blood's TLS.

## Develop

`blood test` runs the tests. `src/engine.blood` drives Pulumi, `src/rpc.blood` answers the components, `src/home.blood` stores state, `src/project.blood` loads the app, and `js/build.mjs` runs esbuild; re-run `scripts/setup.sh` after changing it.
