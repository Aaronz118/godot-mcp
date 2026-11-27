# Godot MCP (MMORPG fork)

A Model Context Protocol (MCP) server for working on a Godot 4.x project with an AI agent.

This is a fork of [Coding-Solo/godot-mcp](https://github.com/Coding-Solo/godot-mcp) (MIT), extended for
iterative 2D/2.5D content work. The base repo could create scenes and add nodes but couldn't **read
anything back** — every edit was blind. This fork adds the full read/write/verify loop plus tilemap and
signal tooling:

- **Read**: parse any scene into a node-tree JSON, read scripts with metadata
- **Write**: create/overwrite/line-edit scripts with visible diffs; batch-add nodes in one save;
  edit properties on existing nodes; remove nodes (with confirmation); instance `.tscn` prefabs
- **Verify**: run the project headless and get back *classified* errors/warnings (not a raw log);
  statically scan for broken `res://` references and orphaned `.import` files
- **World content**: read, set, fill, copy, and paste TileMap/TileMapLayer cells
- **Audio**: load sounds/music into AudioStreamPlayer nodes with player settings
- **3D assets**: run Godot's import pipeline headlessly, then place FBX/glTF models with
  `instance_scene` the same way as any `.tscn` prefab
- **Screenshots**: render a scene for a few frames and get back the last frame as a PNG — the
  one capability that genuinely can't run under `--headless` (see below)
- **Signals**: list, connect, disconnect, and test-emit signals, persisted into the scene file

All new tools return structured JSON. Destructive operations (overwriting an existing script) require an
explicit confirmation parameter. Transport is stdio only — no network port, local by design.

## Requirements

- [Godot Engine](https://godotengine.org/download) 4.x installed (TileMapLayer tools need 4.3+; UID tools need 4.4+).
  The full e2e suite is verified against **4.7** and **4.7.2**; the server has no upper version bound
- Node.js (>=18.0.0) and npm
- An AI agent that supports MCP
- For `capture_screenshot` only: a logged-in GUI session on the host (it needs a real renderer,
  not just Godot itself — see that tool's entry below). Every other tool works over a headless
  SSH-only connection.

## Setup

Build from source (this fork is not published to npm):

```bash
git clone <your-fork-url> godot-mcp
cd godot-mcp
npm install
npm run build
```

### Claude Code

```bash
claude mcp add godot -e GODOT_PATH=/path/to/godot -- node /absolute/path/to/godot-mcp/build/index.js
```

On macOS the Godot path is typically `/Applications/Godot.app/Contents/MacOS/Godot`. Omit
`-e GODOT_PATH=...` to let the server auto-detect common install locations. Restart Claude Code
afterwards and the tools are available.

### Claude Desktop

Add to `claude_desktop_config.json`
(macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`,
Windows: `%APPDATA%\Claude\claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "godot": {
      "command": "node",
      "args": ["/absolute/path/to/godot-mcp/build/index.js"],
      "env": {
        "GODOT_PATH": "/Applications/Godot.app/Contents/MacOS/Godot"
      }
    }
  }
}
```

Restart Claude Desktop after editing the config.

<details>
<summary><strong>Other MCP clients</strong></summary>

Any MCP-compatible client works with the equivalent stdio configuration:

```json
{
  "mcpServers": {
    "godot": {
      "command": "node",
      "args": ["/absolute/path/to/godot-mcp/build/index.js"],
      "env": {
        "GODOT_PATH": "/path/to/godot",
        "DEBUG": "true"
      }
    }
  }
}
```

</details>

### Environment variables

| Variable | Description |
|----------|-------------|
| `GODOT_PATH` | Path to the Godot executable (overrides automatic detection) |
| `DEBUG` | Set to `"true"` to enable detailed server-side debug logging |

## Tools

Every tool takes `projectPath` (the directory containing `project.godot`). Scene/script paths are
relative to the project (a `res://` prefix is also accepted). Node paths use the `root/Child/Grandchild`
convention, where `root` is the scene root.

### Read/write loop

| Tool | Description |
|------|-------------|
| `read_scene` | Parse a `.tscn` into a node-tree JSON: names, types, per-node properties set in the scene, groups, instanced sub-scenes, and signal connections. No scripts are executed. |
| `read_script` | Read a `.gd` file: content plus metadata (`class_name`, `extends`, signals, functions, exported vars). |
| `write_script` | Create a `.gd` file (directories auto-created). Overwriting an existing file is refused unless `confirmOverwrite: true`. |
| `edit_script` | Replace a 1-based inclusive line range; returns a unified diff of the change. `lineEnd = lineStart - 1` inserts; empty `newText` deletes. |
| `batch_add_nodes` | Add many nodes in one load+save. Later entries can parent to earlier ones. `[x, y]` property values become `Vector2`/`Vector2i`/`Vector3`/`Color` where the property expects one; `res://` strings load resources. |
| `set_node_properties` | Modify properties on an existing node (move a placed asset, toggle visibility, swap a resource) with the same value coercion as `batch_add_nodes`. |
| `remove_node` | Remove a node and its subtree. Destructive: requires `confirm: true`. |
| `instance_scene` | Place a packed scene as a child inside a host scene (like dragging a scene into the editor dock). Works for `.tscn` prefabs **and imported 3D models** (`.fbx`, `.gltf`/`.glb`, `.obj`) — Godot treats an imported model as a PackedScene, confirmed against a real imported `.gltf`. Run `run_import` first if the model was added outside the editor. The instance keeps its link to the source file, so reimporting the model updates every placement. Optional properties (e.g. position) apply to the instance root. |
| `load_audio` | Load a sound/music file (wav/ogg/mp3) into an `AudioStreamPlayer`/`2D`/`3D` node's stream, with optional player properties (`volume_db`, `autoplay`, `bus`, ...). |

### Importing assets

| Tool | Description |
|------|-------------|
| `run_import` | Run Godot's import pipeline headless (`godot --headless --import`) and wait for it to finish. **Required before any asset copied into the project outside the editor** — 3D models, textures, audio — can be loaded, referenced, or instanced by other tools; they fail with a missing `.import` sidecar until this runs. Default timeout 120s (max 600s) since large asset batches take a while. |

3D models specifically: `instance_scene` places a whole model (confirmed against a real imported `.gltf`); an individual mesh baked inside one can also be addressed as a sub-resource — `res://model.gltf::ArrayMesh_xxxxx` — and assigned via `set_node_properties` on a `MeshInstance3D`'s `mesh` property (also confirmed working). The exact sub-resource id isn't predictable in advance; read it off the model via `read_scene` first. Note this embeds a *copy* of the mesh into the target scene rather than keeping a live link back to the source file — reimporting the model won't update it. For anything that should stay live-linked, prefer `instance_scene` on the whole model.

### Verify loop

| Tool | Description |
|------|-------------|
| `run_and_verify` | Run the project (or one scene) headless until exit or `timeoutMs` (default 15s). Returns exit code, classified `errors` / `warnings` (with `at:` source locations attached) and `prints`, instead of a raw dump. Exit-leak reports caused by the forced quit (e.g. an autoplaying music stream) are listed separately as `shutdownNotes`, not errors. `quitAfterFrames` maps to Godot's `--quit-after`. `includeSceneTree: true` also returns the runtime node tree (instanced sub-scenes expanded, `_ready` executed). Timing out is normal for a game with no quit condition. |
| `capture_screenshot` | Render the project (or one scene) for `quitAfterFrames` frames (default 30) and return the last frame as a PNG, inline as base64 (up to 8MB) plus a file path. **Cannot run under `--headless`** — Godot's headless mode uses a dummy render driver with no real GPU work (confirmed: it crashes on frame capture). Runs with a real renderer instead, windowed and positioned far off-screen (`--position -10000,-10000`) to avoid disrupting the desktop. Needs a logged-in GUI session on the host; will not work over a headless SSH-only connection. Writes a numbered PNG sequence directly via `--write-movie <path>.png` — **no ffmpeg dependency**. `outputPath`, if given, is an absolute filesystem path (not `res://`-relative — this is a dev-tool artifact, not a project asset); omit it to get a temp file. |
| `validate_project` | Static scan: missing `ext_resource` paths in `.tscn`/`.tres`, broken `preload()`/`load()` literals in `.gd` files, dead `res://` references in `project.godot`, and orphaned `.import` files. |

### Tilemap tools

All tilemap tools work on both `TileMap` (pass `layer`, default 0) and `TileMapLayer` nodes. Cells are
`{x, y, source, atlas: [ax, ay], alt}` where `source` is the TileSet source id; `source: -1` erases.
Region parameters are `[x, y, width, height]` in cell coordinates, capped at 16384 cells per call.

| Tool | Description |
|------|-------------|
| `tilemap_read` | Read non-empty cells in a region (defaults to the used rect). |
| `tilemap_set_cells` | Set or erase a list of cells and save the scene. |
| `tilemap_fill_rect` | Fill (or erase) a rectangle with one tile and save. |
| `tilemap_copy` | Copy a region as a template with origin-relative coordinates. |
| `tilemap_paste` | Paste a template at a position — may target a different scene or node. `clear: true` erases the full template rectangle first. |

### Signal tools

| Tool | Description |
|------|-------------|
| `signal_list` | List a node's signals (built-in and script-defined) with argument names/types and existing connections. |
| `signal_connect` | Connect `sourceNodePath.signalName` to `targetNodePath.targetMethod` and persist it in the `.tscn`. Warns if the target method doesn't exist yet. |
| `signal_disconnect` | Remove a persisted connection. |
| `signal_emit` | Instantiate the scene (running `_ready`, with connections live) and emit a signal with optional args for testing. Handler prints/errors come back in the result. |

**Not yet implemented (deliberately deferred):** NavigationRegion3D navmesh baking (revisit once real
3D world geometry exists for monster pathing) and animation retargeting between separately-purchased
Synty packs (fiddly by hand even in the editor; worth scripting only if the pattern repeats enough to
justify it).

### Base tools (inherited from upstream)

`launch_editor`, `run_project`, `get_debug_output`, `stop_project`, `get_godot_version`,
`list_projects`, `get_project_info`, `create_scene`, `add_node`, `load_sprite`,
`export_mesh_library`, `save_scene`, `get_uid`, `update_project_uids` — unchanged; see the
[upstream README](https://github.com/Coding-Solo/godot-mcp) for details.

## Typical dev loop

1. `run_import` — needed once after copying in any new asset (models, textures, audio)
2. `read_scene` / `read_script` — see what's actually there, don't guess
3. `edit_script` / `write_script` / `batch_add_nodes` / `instance_scene` / tilemap tools — make the change
4. `run_and_verify` — run headless, check classified errors
5. `validate_project` — confirm no references broke

## Architecture

Unchanged from upstream:

1. **Direct CLI commands** for simple operations (launch editor, run project, version checks) and
   pure-filesystem operations (script read/write/edit, project validation).
2. **Bundled operations script** (`src/scripts/godot_operations.gd`) for anything needing the engine:
   the server invokes `godot --headless --script godot_operations.gd <operation> <json_params>` inside
   the target project. New operations print a single `GODOT_MCP_RESULT:` JSON line the server parses,
   so tool output stays structured.

No temporary files are generated per operation, and the server never opens a network port.

## Testing

`npm test` runs an end-to-end suite ([tests/e2e.mjs](tests/e2e.mjs)) that builds a scratch Godot
project in your temp directory, drives the real MCP server over stdio, and exercises every tool —
including failure paths (overwrite refusal, region caps, invalid class names, broken-reference
detection). The 3D-import coverage generates a minimal self-contained glTF fixture (not a real
purchased FBX) since Godot's model importer treats both the same way — there's no format-specific
code path to diverge. Requires a local Godot 4.x install (`GODOT_PATH` or auto-detection) and a
prior `npm run build`. The `capture_screenshot` checks report `SKIP` rather than `FAIL` when run
in an environment with no GUI/display session (e.g. headless CI) — that's an environment
limitation, not a code regression.

## Troubleshooting

- **Godot not found**: set `GODOT_PATH` to your Godot executable
- **Invalid project path**: the path must point to a directory containing `project.godot`
- **Tilemap tools fail on a `TileMap`**: check the `layer` index against the TileMap's layer count
- **`run_and_verify` always times out**: that's expected for a game loop with no quit condition — set
  `quitAfterFrames`, or treat the timeout as a successful bounded run
- **Build issues**: run `npm install`, then `npm run build`

## License

MIT — see [LICENSE](LICENSE). Forked from
[Coding-Solo/godot-mcp](https://github.com/Coding-Solo/godot-mcp) by Solomon Elias, also MIT.
