# nitro-ui-bluetooth

The published package is in `package/`; `example/` is a NitroUI app that uses it through `file:../package`.

## Layout

- `package/src/Bluetooth.nitro.ts`: the Nitro spec (native interface). `package/src/types/`: the structs it uses.
- `package/src/index.ts`: the public Promise/listener API. Everything users import comes from here.
- `package/ios/`: Swift (CoreBluetooth). `package/android/`: Kotlin, package `com.margelo.nitro.nitroui.bluetooth`.
- `package/nitrogen/generated/`: generated bindings. Committed and published; never edit by hand.
- Namespaces: cxx `nitroui::bluetooth`, Swift module and C++ library `NitroBluetooth`.

## Regenerate nitrogen

After changing the spec, a type in `src/types/`, or `nitro.json`:

```sh
cd package
bun install
bun run specs        # nitrogen . --out nitrogen/generated
```

## Typecheck

```sh
cd package && bun run typecheck
cd example && bun run typecheck
```

## Build the example

`file:` dependencies are copied, not linked: after changing `package/`, refresh the copy with `bun install --force` in `example/` (its postinstall drops the copied `node_modules` and runs `nitro-ui prepare`).

```sh
cd example
bun install
bun run nitro-ui ios --build-only
bun run nitro-ui android --build-only
```

Builds need several GB. Remove `example/.nitro/build`, `example/.nitro/android`, `example/android/app/build`, `example/android/.gradle`, `example/ios/build` and the example's DerivedData afterwards.

Don't run `npm publish` from an agent. Check the package contents with `npm pack --dry-run` in `package/`.
