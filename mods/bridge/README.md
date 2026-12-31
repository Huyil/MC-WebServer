# MC-WebBridge — NeoForge 1.21.1 Bridge Mod

**MC-WebBridge** is the server-side bridge mod of [MC-WebServer](../../README.md). It embeds a lightweight
Netty HTTP + WebSocket server into the real NeoForge dedicated server and exposes the live world,
players, inventories, runtime recipes (including KubeJS), containers/machine GUIs, AE2 ME network,
Create kinetics/filters, FTB Quests and audio/render metadata to the web client.

- Display name: **MC-WebBridge**
- Technical mod id: `webmodpacks_bridge`
- Build artifact: `webmodpacks-bridge-neoforge-1.21.1-2.0.0.jar`
- Protocol version: `2.0.0`
- License: [MIT + NO CLAUDE License (MITNC-1.0)](../../LICENSE) — see root `LICENSE`
- Runtime: Minecraft 1.21.1, NeoForge 21.1.x (built against NeoForge 21.1.172), Java 21
- Side: server only (no client installation needed)

## Install (server)

1. Build the jar (below) or download it from the GitHub Releases page.
2. Put `webmodpacks-bridge-neoforge-1.21.1-2.0.0.jar` into the dedicated server's `mods/` folder.
3. Start the server once. The mod creates `config/webmodpacks-bridge.json` next to the server
   (fresh configs default to `packId=webmodpacks`, `packName=Web Modpacks`; **existing configs keep
   their own `packId`/`packName` untouched** — they describe the server/modpack identity and are used
   e.g. for the FTB Quests book title; the file also holds bind host/port, token, allowed origins,
   world center, guest/OP settings).
4. Make sure the bridge port is reachable by the web client / gateway (the bridge shares the game
   port or uses the configured port; see `net/` and root `AGENTS.md`). Open the web client, add your
   server address `host:port`, log in with your Minecraft skin-site account (Yggdrasil) or browse as a
   guest spectator.

No game assets are shipped with the mod: textures, icons, sounds and music are extracted client-side
from your own Minecraft / mod jars (see [docs/asset-export.md](../../docs/asset-export.md)).

## Build

Requirements: JDK 21 and Gradle 8.14.x (or use `build-mod.ps1` on Windows with the wrapper/toolchain).

```bash
export JAVA_HOME=/path/to/jdk-21
export GRADLE_USER_HOME=~/.gradle
cd mods/bridge
gradle build --no-daemon --console=plain
# -> build/libs/webmodpacks-bridge-neoforge-1.21.1-2.0.0.jar
```

Deploy to an MCSManager-managed server from the repository root:

```bash
cd apps/gateway
npx tsx src/cli-deploy-mod.ts --instance=<nickname|uuid> --restart
```

## Layout

```text
src/main/java/dev/webmodpacks/bridge/
  WebModpacksBridgeMod.java     mod entry point, server tick driver, commands
  net/                          Netty HTTP+WS server, shared-port bridge, connection registry
  service/                      RPC dispatcher, world/player/recipe/container/AE2/FTB/auth/session services
  adapter/                      Create / AE2 / Mekanism / FluxNetworks / FTB adapters
  config/                       BridgeConfig (JSON config load/create/migrate)
src/main/resources/META-INF/    neoforge.mods.toml (displayName=MC-WebBridge, modId=webmodpacks_bridge)
```
