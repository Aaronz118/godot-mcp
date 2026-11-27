// End-to-end test driver: speaks MCP over stdio to build/index.js.
// Requires a local Godot 4.x install (set GODOT_PATH, or rely on auto-detection).
// Run with: npm test   (after npm run build)
import { spawn } from 'child_process';
import { rmSync, mkdirSync, writeFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { join, dirname } from 'path';
import { tmpdir } from 'os';
import { deflateSync } from 'zlib';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const PROJ = join(tmpdir(), 'godot-mcp-e2e-testproj');

// ---- reset the test project to a known state ----
rmSync(PROJ, { recursive: true, force: true });
mkdirSync(`${PROJ}/scenes`, { recursive: true });
mkdirSync(`${PROJ}/scripts`, { recursive: true });
writeFileSync(`${PROJ}/project.godot`, `config_version=5

[application]

config/name="McpTestProject"
run/main_scene="res://scenes/main.tscn"

[autoload]

GameState="*res://scripts/game_state.gd"
`);
writeFileSync(`${PROJ}/tileset.tres`, `[gd_resource type="TileSet" load_steps=3 format=3]

[sub_resource type="GradientTexture2D" id="GradientTexture2D_1"]
width = 32
height = 32

[sub_resource type="TileSetAtlasSource" id="TileSetAtlasSource_1"]
texture = SubResource("GradientTexture2D_1")
texture_region_size = Vector2i(16, 16)
0:0/0 = 0
1:0/0 = 0
0:1/0 = 0
1:1/0 = 0

[resource]
tile_size = Vector2i(16, 16)
sources/0 = SubResource("TileSetAtlasSource_1")
`);
writeFileSync(`${PROJ}/scripts/player.gd`, `extends CharacterBody2D
class_name Player

signal died(cause)
signal health_changed(old_value, new_value)

@export var max_health: int = 100

var health: int = 100

func _ready():
\tprint("player ready")

func take_damage(amount):
\thealth -= amount
\thealth_changed.emit(health + amount, health)
\tif health <= 0:
\t\tdied.emit("damage")

static func describe():
\treturn "test player"
`);
writeFileSync(`${PROJ}/scripts/main.gd`, `extends Node2D

func _ready():
\tprint("main ready")

func _on_player_died(cause):
\tprint("MAIN SAW DEATH: " + str(cause))
`);
writeFileSync(`${PROJ}/scenes/main.tscn`, `[gd_scene load_steps=4 format=3]

[ext_resource type="Script" path="res://scripts/main.gd" id="1"]
[ext_resource type="Script" path="res://scripts/player.gd" id="2"]
[ext_resource type="TileSet" path="res://tileset.tres" id="3"]

[node name="Main" type="Node2D"]
script = ExtResource("1")

[node name="Player" type="CharacterBody2D" parent="."]
position = Vector2(100, 50)
script = ExtResource("2")

[node name="Sprite" type="Sprite2D" parent="Player"]

[node name="Ground" type="TileMapLayer" parent="."]
tile_set = ExtResource("3")
`);

// small valid 16-bit PCM WAV so audio import/load can be exercised
function makeWav() {
  const sampleRate = 22050;
  const sampleCount = 1102;
  const data = Buffer.alloc(sampleCount * 2);
  for (let i = 0; i < sampleCount; i++) {
    data.writeInt16LE(Math.round(Math.sin(i / 10) * 8000), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}
// autoload singleton + scripts/scenes that exercise the load-failure guard
writeFileSync(`${PROJ}/scripts/game_state.gd`, `extends Node\n\nvar gold := 0\n`);
writeFileSync(`${PROJ}/scripts/uses_autoload.gd`, `extends Node2D\n\nfunc _ready():\n\tGameState.gold += 1\n`);
writeFileSync(`${PROJ}/scripts/syntax_broken.gd`, `extends Node\n\nfunc broken(:\n\tpass\n`);
writeFileSync(`${PROJ}/scenes/autoload_user.tscn`, `[gd_scene load_steps=2 format=3]

[ext_resource type="Script" path="res://scripts/uses_autoload.gd" id="1"]

[node name="Hero" type="Node2D"]
script = ExtResource("1")
`);
writeFileSync(`${PROJ}/scenes/guard_broken.tscn`, `[gd_scene load_steps=2 format=3]

[ext_resource type="Script" path="res://scripts/syntax_broken.gd" id="1"]

[node name="Broken" type="Node2D"]
script = ExtResource("1")
`);

// minimal valid PNG (RGBA) from a per-pixel color function
function makePng(width, height, pixel) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixel(x, y);
      raw.set([r, g, b, a], y * (width * 4 + 1) + 1 + x * 4);
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc32 = (buf) => { let c = 0xffffffff; for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(8 + data.length + 4);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// fixtures for node restructuring, resources, sprite frames and move_asset
mkdirSync(`${PROJ}/art`, { recursive: true });
writeFileSync(`${PROJ}/art/sheet.png`, makePng(64, 32, (x, y) => {
  const i = Math.floor(y / 16) * 4 + Math.floor(x / 16); // 4 columns x 2 rows of 16px cells
  return [i * 30, 255 - i * 30, 128, 255];
}));
writeFileSync(`${PROJ}/scripts/item_data.gd`, `extends Resource
class_name ItemData

@export var display_name: String = ""
@export var damage: int = 0
@export var price: float = 1.0
@export var tags: Array[String] = []
@export var icon: Texture2D
`);
writeFileSync(`${PROJ}/scripts/loot_table.gd`, `extends Resource
class_name LootTable

@export var entries: Array[ItemData] = []
@export var weights: Dictionary = {}
`);
writeFileSync(`${PROJ}/scenes/prefab.tscn`, `[gd_scene format=3]

[node name="Prefab" type="Node2D"]

[node name="Inner" type="Node2D" parent="."]
`);
writeFileSync(`${PROJ}/scenes/restructure.tscn`, `[gd_scene load_steps=2 format=3]

[ext_resource type="PackedScene" path="res://scenes/prefab.tscn" id="1"]

[node name="World" type="Node2D"]

[node name="Enemies" type="Node2D" parent="."]
position = Vector2(100, 100)

[node name="Goblin" type="Node2D" parent="Enemies" groups=["old"]]
position = Vector2(10, 10)

[node name="Orc" type="Node2D" parent="Enemies"]

[node name="Boss" type="Node2D" parent="."]
position = Vector2(500, 0)

[node name="Tracker" type="RemoteTransform2D" parent="."]
remote_path = NodePath("../Enemies/Goblin")

[node name="Inst" parent="." instance=ExtResource("1")]
`);
mkdirSync(`${PROJ}/move_src`, { recursive: true });
mkdirSync(`${PROJ}/move_dir`, { recursive: true });
writeFileSync(`${PROJ}/move_src/pic.png`, makePng(8, 8, () => [0, 0, 255, 255]));
writeFileSync(`${PROJ}/move_dir/icon.png`, makePng(8, 8, () => [0, 255, 0, 255]));
writeFileSync(`${PROJ}/scripts/move_user.gd`, `extends Node\nconst PIC = preload("res://move_src/pic.png")\nvar note = "res://move_src/pic.png.notes"\n`);
writeFileSync(`${PROJ}/scenes/move_user.tscn`, `[gd_scene load_steps=3 format=3]

[ext_resource type="Texture2D" path="res://move_src/pic.png" id="1"]
[ext_resource type="Texture2D" path="res://move_dir/icon.png" id="2"]

[node name="MoveUser" type="Node2D"]

[node name="A" type="Sprite2D" parent="."]
texture = ExtResource("1")

[node name="B" type="Sprite2D" parent="."]
texture = ExtResource("2")
`);

mkdirSync(`${PROJ}/audio`, { recursive: true });
writeFileSync(`${PROJ}/audio/theme.wav`, makeWav());

// Minimal self-contained glTF 2.0 (embedded base64 buffer, no external .bin):
// a single triangle mesh under a named node. Exercises the same
// "imported model -> PackedScene" pipeline as a purchased FBX would, without
// needing a real asset on disk. Node/mesh names mirror a typical character import.
function makeGltf() {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const indices = new Uint16Array([0, 1, 2]);
  const combined = Buffer.concat([Buffer.from(positions.buffer), Buffer.from(indices.buffer)]);
  const gltf = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Body', mesh: 0 }],
    meshes: [{ name: 'BodyMesh', primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [{ uri: `data:application/octet-stream;base64,${combined.toString('base64')}`, byteLength: combined.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.byteLength, target: 34962 },
      { buffer: 0, byteOffset: positions.byteLength, byteLength: indices.byteLength, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' },
    ],
  };
  return JSON.stringify(gltf, null, 2);
}
mkdirSync(`${PROJ}/models`, { recursive: true });
writeFileSync(`${PROJ}/models/character.gltf`, makeGltf());
writeFileSync(`${PROJ}/models/prop.gltf`, makeGltf()); // isolated copy for import-option tests

const server = spawn('node', [join(REPO, 'build', 'index.js')], {
  env: { ...process.env },
  stdio: ['pipe', 'pipe', 'pipe'],
});
server.stderr.on('data', () => {}); // server logs, ignore

let buf = '';
const pending = new Map();
server.stdout.on('data', (d) => {
  buf += d.toString();
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  }
});

let nextId = 0;
function rpc(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, resolve);
    server.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error(`timeout: ${method}`)); } }, 120000);
  });
}

let passed = 0, failed = 0, skipped = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}\n      ${detail}`); }
}
function skip(name, reason) {
  skipped++;
  console.log(`SKIP  ${name}\n      ${reason}`);
}

async function callTool(name, args) {
  const resp = await rpc('tools/call', { name, arguments: args });
  const text = resp.result?.content?.map((c) => c.text).join('\n') ?? JSON.stringify(resp.error);
  const isError = resp.result?.isError === true || !!resp.error;
  let json = null;
  try { json = JSON.parse(resp.result?.content?.[0]?.text); } catch {}
  return { text, isError, json };
}

// ---- handshake ----
await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'e2e', version: '0' } });
server.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

const toolsResp = await rpc('tools/list', {});
const toolNames = toolsResp.result.tools.map((t) => t.name);
check('tools/list has 48 tools', toolNames.length === 48, `got ${toolNames.length}: ${toolNames.join(',')}`);
for (const t of ['read_scene', 'read_script', 'write_script', 'edit_script', 'run_and_verify', 'validate_project',
  'tilemap_read', 'tilemap_set_cells', 'tilemap_fill_rect', 'tilemap_copy', 'tilemap_paste', 'batch_add_nodes',
  'signal_list', 'signal_connect', 'signal_disconnect', 'signal_emit',
  'set_node_properties', 'remove_node', 'instance_scene', 'load_audio', 'run_import', 'capture_screenshot', 'read_import_options', 'set_import_options',
  'check_scripts', 'rename_node', 'move_node', 'duplicate_node', 'set_node_groups', 'read_resource', 'create_resource', 'set_resource_properties', 'create_sprite_frames', 'move_asset']) {
  check(`tool registered: ${t}`, toolNames.includes(t), '');
}

// ---- run_import: must run before anything that loads the wav/gltf fixtures ----
let r = await callTool('run_import', { projectPath: PROJ, timeoutMs: 60000 });
check('run_import', !r.isError && r.json?.exitCode === 0 && r.json?.timedOut === false, r.text.slice(0, 400));

r = await callTool('instance_scene', { projectPath: PROJ, scenePath: 'scenes/main.tscn', instanceScenePath: 'models/character.gltf', instanceName: 'PreImportCheck' });
// This assertion exists to catch a regression in run_import itself: if the check above
// passes spuriously, this instance would still fail without a working import pass.
check('run_import unblocks model loading (sanity)', !r.isError, r.text.slice(0, 300));
await callTool('remove_node', { projectPath: PROJ, scenePath: 'scenes/main.tscn', nodePath: 'root/PreImportCheck', confirm: true });

// ---- regression: editing a scene must never silently drop a script/resource ----
// Autoloads only exist after the first frame; scripts using them failed to compile
// during _init, loaded as script-less nodes, and were stripped on save.
const fsg = await import('fs');
r = await callTool('set_node_properties', { projectPath: PROJ, scenePath: 'scenes/autoload_user.tscn', nodePath: 'root', properties: { position: [10, 10] } });
const autoloadScene = fsg.readFileSync(`${PROJ}/scenes/autoload_user.tscn`, 'utf8');
check('editing a scene whose script uses an autoload succeeds', !r.isError, r.text.slice(0, 300));
check('...and keeps that script attached (no silent script loss)', autoloadScene.includes('uses_autoload.gd') && /^script = ExtResource/m.test(autoloadScene), autoloadScene);

const brokenBefore = fsg.readFileSync(`${PROJ}/scenes/guard_broken.tscn`, 'utf8');
r = await callTool('set_node_properties', { projectPath: PROJ, scenePath: 'scenes/guard_broken.tscn', nodePath: 'root', properties: { position: [1, 1] } });
check('editing a scene with a script that fails to compile is refused', r.isError && r.text.includes('fail to load') && r.text.includes('syntax_broken.gd'), r.text.slice(0, 300));
check('...and leaves the scene file untouched', fsg.readFileSync(`${PROJ}/scenes/guard_broken.tscn`, 'utf8') === brokenBefore, '');
r = await callTool('add_node', { projectPath: PROJ, scenePath: 'scenes/guard_broken.tscn', nodeType: 'Node2D', nodeName: 'X' });
check('the upstream add_node tool is guarded too', r.isError && fsg.readFileSync(`${PROJ}/scenes/guard_broken.tscn`, 'utf8') === brokenBefore, r.text.slice(0, 200));

// a texture added after the import pass has no import data yet
fsg.mkdirSync(`${PROJ}/art`, { recursive: true });
fsg.writeFileSync(`${PROJ}/art/late.png`, makePng(8, 8, () => [255, 0, 0, 255]));
fsg.writeFileSync(`${PROJ}/scenes/late_texture.tscn`, `[gd_scene load_steps=2 format=3]

[ext_resource type="Texture2D" path="res://art/late.png" id="1"]

[node name="Late" type="Node2D"]

[node name="Pic" type="Sprite2D" parent="."]
texture = ExtResource("1")
`);
const lateBefore = fsg.readFileSync(`${PROJ}/scenes/late_texture.tscn`, 'utf8');
r = await callTool('set_node_properties', { projectPath: PROJ, scenePath: 'scenes/late_texture.tscn', nodePath: 'root/Pic', properties: { position: [3, 3] } });
check('editing a scene that references an unimported texture is refused', r.isError && r.text.includes('not imported yet') && fsg.readFileSync(`${PROJ}/scenes/late_texture.tscn`, 'utf8') === lateBefore, r.text.slice(0, 300));
await callTool('run_import', { projectPath: PROJ, timeoutMs: 60000 });
r = await callTool('set_node_properties', { projectPath: PROJ, scenePath: 'scenes/late_texture.tscn', nodePath: 'root/Pic', properties: { position: [3, 3] } });
check('...and works once the texture is imported, keeping the texture', !r.isError && fsg.readFileSync(`${PROJ}/scenes/late_texture.tscn`, 'utf8').includes('late.png'), r.text.slice(0, 300));

// ---- capture_screenshot ----
// Needs a real GPU-rendered window (positioned off-screen) - --headless can't
// render at all (dummy driver only). A CI runner with no GUI/WindowServer
// session will fail here for that reason alone, not a code bug, so that
// specific failure is a skip rather than a hard failure.
r = await callTool('capture_screenshot', { projectPath: PROJ, quitAfterFrames: 5, timeoutMs: 30000 });
if (r.isError && /GUI session|no frames were captured/i.test(r.text)) {
  skip('capture_screenshot', 'no GUI/display session available in this environment (expected in headless CI)');
} else {
  check('capture_screenshot', !r.isError && r.json?.framesRendered === 5 && typeof r.json?.base64 === 'string' && r.json.base64.length > 0, r.text.slice(0, 400));
  const fs = await import('fs');
  check('capture_screenshot pngPath exists on disk', !r.isError && r.json?.pngPath && fs.existsSync(r.json.pngPath), String(r.json?.pngPath));

  const explicitOut = join(PROJ, '..', 'explicit_screenshot.png');
  r = await callTool('capture_screenshot', { projectPath: PROJ, quitAfterFrames: 3, outputPath: explicitOut, timeoutMs: 30000 });
  check('capture_screenshot honors outputPath', !r.isError && r.json?.pngPath === explicitOut && fs.existsSync(explicitOut), r.text.slice(0, 300));
  fs.rmSync(explicitOut, { force: true });
}

// ---- base tools still work ----
r = await callTool('get_godot_version', {});
check('base get_godot_version', !r.isError && r.text.startsWith('4.'), r.text);

r = await callTool('create_scene', { projectPath: PROJ, scenePath: 'scenes/extra.tscn', rootNodeType: 'Node2D' });
check('base create_scene', !r.isError, r.text);

r = await callTool('add_node', { projectPath: PROJ, scenePath: 'scenes/extra.tscn', nodeType: 'Label', nodeName: 'Title' });
check('base add_node', !r.isError, r.text);

// ---- Phase 1 ----
r = await callTool('read_script', { projectPath: PROJ, scriptPath: 'scripts/player.gd' });
check('read_script content', !r.isError && r.json?.content.includes('func take_damage'), r.text.slice(0, 300));
check('read_script metadata', r.json?.metadata?.className === 'Player'
  && r.json?.metadata?.extends === 'CharacterBody2D'
  && r.json?.metadata?.signals.includes('died')
  && r.json?.metadata?.functions.includes('take_damage')
  && r.json?.metadata?.functions.includes('describe')
  && r.json?.metadata?.exportedVars.includes('max_health'),
  JSON.stringify(r.json?.metadata));

r = await callTool('write_script', { projectPath: PROJ, scriptPath: 'scripts/util.gd', content: 'extends Node\n\nfunc helper():\n\treturn 1\n' });
check('write_script create', !r.isError && r.json?.action === 'created', r.text);

r = await callTool('write_script', { projectPath: PROJ, scriptPath: 'scripts/util.gd', content: 'extends Node\n' });
check('write_script refuses overwrite without confirm', r.isError && r.text.includes('confirmOverwrite'), r.text);

r = await callTool('write_script', { projectPath: PROJ, scriptPath: 'scripts/util.gd', content: 'extends Node\n\nfunc helper():\n\treturn 2\n', confirmOverwrite: true });
check('write_script overwrite with confirm', !r.isError && r.json?.action === 'overwritten', r.text);

r = await callTool('edit_script', { projectPath: PROJ, scriptPath: 'scripts/util.gd', lineStart: 4, lineEnd: 4, newText: '\treturn 42' });
check('edit_script diff', !r.isError && r.json?.diff.includes('-\treturn 2') && r.json?.diff.includes('+\treturn 42'), r.text.slice(0, 400));

r = await callTool('edit_script', { projectPath: PROJ, scriptPath: 'scripts/util.gd', lineStart: 99, lineEnd: 100, newText: 'x' });
check('edit_script out-of-range rejected', r.isError && r.text.includes('out of bounds'), r.text.slice(0, 200));

r = await callTool('read_scene', { projectPath: PROJ, scenePath: 'scenes/main.tscn' });
const root = r.json?.root;
const player = root?.children?.find((c) => c.name === 'Player');
check('read_scene tree', !r.isError && root?.name === 'Main' && root?.type === 'Node2D' && root?.children?.length === 2 + 0 || player != null, r.text.slice(0, 500));
check('read_scene node detail', player?.type === 'CharacterBody2D'
  && player?.properties?.script === 'res://scripts/player.gd'
  && String(player?.properties?.position).includes('100')
  && player?.children?.some((c) => c.name === 'Sprite' && c.type === 'Sprite2D'),
  JSON.stringify(player));

// ---- Phase 3 (do scene edits before signal tests so we validate combined state) ----
r = await callTool('batch_add_nodes', {
  projectPath: PROJ, scenePath: 'scenes/main.tscn',
  nodes: [
    { nodeType: 'Node2D', nodeName: 'Enemies', parentNodePath: 'root' },
    { nodeType: 'Sprite2D', nodeName: 'Goblin', parentNodePath: 'root/Enemies', properties: { position: [64, 32] } },
    { nodeType: 'Marker2D', nodeName: 'SpawnPoint', parentNodePath: 'root/Enemies' },
  ],
});
check('batch_add_nodes', !r.isError && r.json?.added?.length === 3, r.text.slice(0, 300));

r = await callTool('read_scene', { projectPath: PROJ, scenePath: 'scenes/main.tscn' });
const enemies = r.json?.root?.children?.find((c) => c.name === 'Enemies');
const goblin = enemies?.children?.find((c) => c.name === 'Goblin');
check('batch_add_nodes persisted with Vector2 coercion', goblin?.type === 'Sprite2D' && String(goblin?.properties?.position).includes('64'), JSON.stringify(enemies));

r = await callTool('batch_add_nodes', { projectPath: PROJ, scenePath: 'scenes/main.tscn', nodes: [{ nodeType: 'res://evil.gd', nodeName: 'X' }] });
check('batch_add_nodes rejects path as class', r.isError && r.text.includes('Invalid nodeType'), r.text.slice(0, 200));

r = await callTool('tilemap_fill_rect', { projectPath: PROJ, scenePath: 'scenes/main.tscn', nodePath: 'root/Ground', region: [0, 0, 4, 4], source: 0, atlas: [0, 0] });
check('tilemap_fill_rect', !r.isError && r.json?.cells_set === 16, r.text.slice(0, 300));

r = await callTool('tilemap_set_cells', {
  projectPath: PROJ, scenePath: 'scenes/main.tscn', nodePath: 'root/Ground',
  cells: [{ x: 1, y: 1, source: 0, atlas: [1, 1] }, { x: 2, y: 2, source: -1 }],
});
check('tilemap_set_cells', !r.isError && r.json?.cells_set === 2, r.text.slice(0, 300));

r = await callTool('tilemap_read', { projectPath: PROJ, scenePath: 'scenes/main.tscn', nodePath: 'root/Ground', region: [0, 0, 4, 4] });
const cells = r.json?.cells ?? [];
const c11 = cells.find((c) => c.x === 1 && c.y === 1);
const c22 = cells.find((c) => c.x === 2 && c.y === 2);
check('tilemap_read reflects edits', !r.isError && r.json?.cell_count === 15 && c11?.atlas?.[0] === 1 && c11?.atlas?.[1] === 1 && c22 === undefined,
  `count=${r.json?.cell_count} c11=${JSON.stringify(c11)} c22=${JSON.stringify(c22)}`);

r = await callTool('tilemap_copy', { projectPath: PROJ, scenePath: 'scenes/main.tscn', nodePath: 'root/Ground', region: [0, 0, 2, 2] });
const template = r.json?.template;
check('tilemap_copy template', !r.isError && template?.width === 2 && template?.height === 2 && template?.cells?.length === 4, r.text.slice(0, 300));

r = await callTool('tilemap_paste', { projectPath: PROJ, scenePath: 'scenes/main.tscn', nodePath: 'root/Ground', template, position: [10, 10] });
check('tilemap_paste', !r.isError && r.json?.cells_pasted === 4, r.text.slice(0, 300));

r = await callTool('tilemap_read', { projectPath: PROJ, scenePath: 'scenes/main.tscn', nodePath: 'root/Ground', region: [10, 10, 2, 2] });
const pasted = r.json?.cells?.find((c) => c.x === 11 && c.y === 11);
check('tilemap_paste persisted', r.json?.cell_count === 4 && pasted?.atlas?.[0] === 1, JSON.stringify(r.json?.cells));

r = await callTool('tilemap_read', { projectPath: PROJ, scenePath: 'scenes/main.tscn', nodePath: 'root/Ground', region: [0, 0, 1000, 1000] });
check('tilemap_read region cap', r.isError && r.text.includes('max 16384'), r.text.slice(0, 200));

r = await callTool('tilemap_read', { projectPath: PROJ, scenePath: 'scenes/main.tscn', nodePath: 'root/Player' });
check('tilemap_read rejects non-tilemap node', r.isError && r.text.includes('not a TileMap'), r.text.slice(0, 200));

// ---- scene editing tools ----
r = await callTool('set_node_properties', { projectPath: PROJ, scenePath: 'scenes/main.tscn', nodePath: 'root/Player', properties: { position: [200, 80], visible: false } });
check('set_node_properties', !r.isError && String(r.json?.changed?.position).includes('200'), r.text.slice(0, 300));

r = await callTool('read_scene', { projectPath: PROJ, scenePath: 'scenes/main.tscn' });
const movedPlayer = r.json?.root?.children?.find((c) => c.name === 'Player');
check('set_node_properties persisted', String(movedPlayer?.properties?.position).includes('200') && movedPlayer?.properties?.visible === false, JSON.stringify(movedPlayer?.properties));

r = await callTool('set_node_properties', { projectPath: PROJ, scenePath: 'scenes/main.tscn', nodePath: 'root/Player', properties: { not_a_real_property: 1 } });
check('set_node_properties rejects unknown property', r.isError && r.text.includes('no property'), r.text.slice(0, 200));

await callTool('set_node_properties', { projectPath: PROJ, scenePath: 'scenes/main.tscn', nodePath: 'root/Player', properties: { visible: true } });

// prefab instancing
await callTool('create_scene', { projectPath: PROJ, scenePath: 'scenes/goblin.tscn', rootNodeType: 'CharacterBody2D' });
await callTool('batch_add_nodes', { projectPath: PROJ, scenePath: 'scenes/goblin.tscn', nodes: [{ nodeType: 'Sprite2D', nodeName: 'Skin' }] });
r = await callTool('instance_scene', {
  projectPath: PROJ, scenePath: 'scenes/main.tscn', instanceScenePath: 'scenes/goblin.tscn',
  parentNodePath: 'root/Enemies', instanceName: 'GoblinBoss', properties: { position: [300, 100] },
});
check('instance_scene', !r.isError && r.json?.as === 'GoblinBoss', r.text.slice(0, 300));

r = await callTool('read_scene', { projectPath: PROJ, scenePath: 'scenes/main.tscn' });
let enemiesNode = r.json?.root?.children?.find((c) => c.name === 'Enemies');
const boss = enemiesNode?.children?.find((c) => c.name === 'GoblinBoss');
check('instance persisted with scene link', boss?.instance === 'res://scenes/goblin.tscn' && String(boss?.properties?.position).includes('300'), JSON.stringify(boss));

r = await callTool('instance_scene', { projectPath: PROJ, scenePath: 'scenes/main.tscn', instanceScenePath: 'scenes/main.tscn' });
check('instance_scene rejects self-instance', r.isError && r.text.includes('itself'), r.text.slice(0, 200));

// remove_node
r = await callTool('remove_node', { projectPath: PROJ, scenePath: 'scenes/main.tscn', nodePath: 'root/Enemies/SpawnPoint', confirm: false });
check('remove_node requires confirm', r.isError && r.text.includes('Confirmation required'), r.text.slice(0, 200));

r = await callTool('remove_node', { projectPath: PROJ, scenePath: 'scenes/main.tscn', nodePath: 'root/Enemies/SpawnPoint', confirm: true });
check('remove_node', !r.isError && r.json?.nodes_removed === 1, r.text.slice(0, 200));

r = await callTool('read_scene', { projectPath: PROJ, scenePath: 'scenes/main.tscn' });
enemiesNode = r.json?.root?.children?.find((c) => c.name === 'Enemies');
check('remove_node persisted', !enemiesNode?.children?.some((c) => c.name === 'SpawnPoint') && enemiesNode?.children?.some((c) => c.name === 'GoblinBoss'), JSON.stringify(enemiesNode?.children?.map((c) => c.name)));

r = await callTool('remove_node', { projectPath: PROJ, scenePath: 'scenes/main.tscn', nodePath: 'root', confirm: true });
check('remove_node rejects scene root', r.isError && r.text.includes('scene root'), r.text.slice(0, 200));

// audio
await callTool('batch_add_nodes', { projectPath: PROJ, scenePath: 'scenes/main.tscn', nodes: [{ nodeType: 'AudioStreamPlayer', nodeName: 'Music' }] });
r = await callTool('load_audio', {
  projectPath: PROJ, scenePath: 'scenes/main.tscn', nodePath: 'root/Music',
  audioPath: 'audio/theme.wav', properties: { volume_db: -6, autoplay: true },
});
check('load_audio', !r.isError && String(r.json?.stream_class).includes('AudioStream'), r.text.slice(0, 300));

r = await callTool('read_scene', { projectPath: PROJ, scenePath: 'scenes/main.tscn' });
const music = r.json?.root?.children?.find((c) => c.name === 'Music');
check('load_audio persisted', music?.properties?.stream === 'res://audio/theme.wav' && music?.properties?.autoplay === true && Number(music?.properties?.volume_db) === -6, JSON.stringify(music?.properties));

r = await callTool('load_audio', { projectPath: PROJ, scenePath: 'scenes/main.tscn', nodePath: 'root/Player', audioPath: 'audio/theme.wav' });
check('load_audio rejects non-player node', r.isError && r.text.includes('not an audio player'), r.text.slice(0, 200));

// ---- 3D model import/instancing (GO-52) ----
// read_scene on the imported model itself confirms Godot treats it as an
// ordinary PackedScene: a MeshInstance3D child with a resolvable mesh property
r = await callTool('read_scene', { projectPath: PROJ, scenePath: 'models/character.gltf' });
const bodyNode = r.json?.root?.children?.find((c) => c.name === 'Body');
check('read_scene on imported model', !r.isError && bodyNode?.type === 'MeshInstance3D' && typeof bodyNode?.properties?.mesh === 'string', JSON.stringify(bodyNode));
const meshSubPath = bodyNode?.properties?.mesh; // e.g. "res://models/character.gltf::ArrayMesh_xxxxx"
check('mesh sub-resource uses res://file::Id addressing', typeof meshSubPath === 'string' && meshSubPath.startsWith('res://models/character.gltf::'), String(meshSubPath));

r = await callTool('instance_scene', { projectPath: PROJ, scenePath: 'scenes/main.tscn', instanceScenePath: 'models/character.gltf', parentNodePath: 'root/Enemies', instanceName: 'Merchant', properties: { position: [50, 0, 50] } });
check('instance_scene on a non-.tscn model file', !r.isError && r.json?.as === 'Merchant', r.text.slice(0, 300));

r = await callTool('read_scene', { projectPath: PROJ, scenePath: 'scenes/main.tscn' });
const enemiesForModel = r.json?.root?.children?.find((c) => c.name === 'Enemies');
const merchant = enemiesForModel?.children?.find((c) => c.name === 'Merchant');
check('model instance persisted with source link', merchant?.instance === 'res://models/character.gltf', JSON.stringify(merchant));

// run_and_verify's runtime tree expands the instance, unlike read_scene
r = await callTool('run_and_verify', { projectPath: PROJ, quitAfterFrames: 2, includeSceneTree: true, timeoutMs: 30000 });
const merchantRuntime = r.json?.sceneTree?.children
  ?.flatMap((c) => c.children ?? [])
  ?.find((c) => c.name === 'Merchant');
check('run_and_verify scene tree expands model instance', merchantRuntime?.children?.some((c) => c.name === 'Body' && c.type === 'MeshInstance3D'), JSON.stringify(merchantRuntime));

// set_node_properties can point a bare MeshInstance3D at the sub-resource path;
// this works (load() resolves it) but Godot embeds a copy into the host scene
// rather than keeping a live link back to the source model - verified by checking
// the property reads back with the HOST scene's path, not the model's
await callTool('batch_add_nodes', { projectPath: PROJ, scenePath: 'scenes/main.tscn', nodes: [{ nodeType: 'MeshInstance3D', nodeName: 'DetachedMesh' }] });
r = await callTool('set_node_properties', { projectPath: PROJ, scenePath: 'scenes/main.tscn', nodePath: 'root/DetachedMesh', properties: { mesh: meshSubPath } });
check('set_node_properties accepts model sub-resource path', !r.isError && r.json?.changed?.mesh === meshSubPath, r.text.slice(0, 300));

r = await callTool('read_scene', { projectPath: PROJ, scenePath: 'scenes/main.tscn' });
const detached = r.json?.root?.children?.find((c) => c.name === 'DetachedMesh');
check('sub-resource mesh gets embedded in host scene, not live-linked', detached?.properties?.mesh?.startsWith('res://scenes/main.tscn::'), String(detached?.properties?.mesh));

await callTool('remove_node', { projectPath: PROJ, scenePath: 'scenes/main.tscn', nodePath: 'root/DetachedMesh', confirm: true });

// ---- import options (.import sidecar editing) ----
// Uses an isolated copy of the model so reimporting with changed settings cannot
// disturb the tests above that share models/character.gltf.
const fsx = await import('fs');
const propImport = `${PROJ}/models/prop.gltf.import`;
r = await callTool('read_import_options', { projectPath: PROJ, filePath: 'models/prop.gltf' });
check('read_import_options', !r.isError && r.json?.importer === 'scene' && r.json?.type === 'PackedScene' && r.json?.option_count > 20, r.text.slice(0, 300));
check('read_import_options preserves null-valued options', r.json?.options && 'nodes/root_script' in r.json.options && r.json.options['nodes/root_script'] === null, JSON.stringify(r.json?.options?.['nodes/root_script']));
check('read_import_options returns typed values', r.json?.options?.['nodes/root_scale'] === 1 && r.json?.options?.['animation/fps'] === 30 && r.json?.options?.['animation/import'] === true, JSON.stringify([r.json?.options?.['nodes/root_scale'], r.json?.options?.['animation/fps']]));
check('read_import_options accepts a trailing .import', !(await callTool('read_import_options', { projectPath: PROJ, filePath: 'models/prop.gltf.import' })).isError, '');

const importBefore = fsx.readFileSync(propImport, 'utf8');
r = await callTool('set_import_options', { projectPath: PROJ, filePath: 'models/prop.gltf', options: { 'nodes/root_scale': 2, 'animation/fps': 24 } });
check('set_import_options reports before/after', !r.isError && r.json?.changed?.['nodes/root_scale']?.before === 1 && r.json?.changed?.['nodes/root_scale']?.after === 2 && r.json?.changed?.['animation/fps']?.after === 24, r.text.slice(0, 400));

const importAfter = fsx.readFileSync(propImport, 'utf8');
const diffLines = importBefore.split('\n').map((l, i) => [l, importAfter.split('\n')[i]]).filter(([x, y]) => x !== y);
check('set_import_options changes only the edited lines (rest of file byte-identical)',
  importBefore.split('\n').length === importAfter.split('\n').length && diffLines.length === 2, JSON.stringify(diffLines));
check('set_import_options keeps float options float and int options int', importAfter.includes('nodes/root_scale=2.0') && importAfter.includes('animation/fps=24\n'), importAfter.split('\n').filter((l) => /root_scale|animation\/fps/.test(l)).join(' | '));
check('set_import_options leaves null-valued options in place', importAfter.includes('nodes/root_script=null'), '');

r = await callTool('set_import_options', { projectPath: PROJ, filePath: 'models/prop.gltf', options: { 'nodes/root_scale': 2 } });
check('set_import_options is a no-op when the value is already set', !r.isError && Object.keys(r.json?.changed ?? {}).length === 0 && r.json?.unchanged?.includes('nodes/root_scale'), r.text.slice(0, 300));

r = await callTool('set_import_options', { projectPath: PROJ, filePath: 'models/prop.gltf', options: { 'nodes/root_scalee': 2 } });
check('set_import_options rejects unknown option names (and lists valid ones)', r.isError && r.text.includes('Unknown import option') && r.text.includes('nodes/root_scale'), r.text.slice(0, 200));

r = await callTool('set_import_options', { projectPath: PROJ, filePath: 'models/prop.gltf', options: { 'animation/fps': 24.5 } });
check('set_import_options rejects a fractional value for an integer option', r.isError && r.text.includes('integer'), r.text.slice(0, 200));

r = await callTool('set_import_options', { projectPath: PROJ, filePath: 'models/prop.gltf', options: { 'meshes/lightmap_texel_size': { $var: '0.5' } } });
check('set_import_options accepts {"$var": ...}', !r.isError && r.json?.changed?.['meshes/lightmap_texel_size']?.after === 0.5, r.text.slice(0, 300));

r = await callTool('set_import_options', { projectPath: PROJ, filePath: 'models/prop.gltf', options: { 'nodes/root_name': { $raw: '"Broken' } } });
check('set_import_options rejects unbalanced $raw text', r.isError && r.text.includes('unbalanced'), r.text.slice(0, 200));

// nested dictionary merge; option keys with capitals/colons must survive the server's key normalizer
r = await callTool('set_import_options', { projectPath: PROJ, filePath: 'models/prop.gltf', options: { _subresources: { nodes: { 'PATH:Body': { 'generate/physics': true } } } } });
check('set_import_options writes nested _subresources keys intact', !r.isError, r.text.slice(0, 300));
r = await callTool('read_import_options', { projectPath: PROJ, filePath: 'models/prop.gltf' });
check('nested option reads back exactly', r.json?.options?._subresources?.nodes?.['PATH:Body']?.['generate/physics'] === true, JSON.stringify(r.json?.options?._subresources));

// the settings must actually reach the importer: generate/physics adds a StaticBody3D under Body
r = await callTool('run_import', { projectPath: PROJ, timeoutMs: 60000 });
check('run_import after editing import options', !r.isError && r.json?.exitCode === 0 && r.json?.errorCount === 0, r.text.slice(0, 300));
r = await callTool('read_scene', { projectPath: PROJ, scenePath: 'models/prop.gltf' });
const propBody = r.json?.root?.children?.find((c) => c.name === 'Body');
check('edited import options take effect on reimport (generate/physics -> StaticBody3D)', propBody?.children?.some((c) => c.type === 'StaticBody3D'), JSON.stringify(propBody));

// deep merge keeps siblings; $delete removes a nested key
r = await callTool('set_import_options', { projectPath: PROJ, filePath: 'models/prop.gltf', options: { _subresources: { nodes: { 'PATH:Other': { 'generate/physics': true } } } } });
r = await callTool('read_import_options', { projectPath: PROJ, filePath: 'models/prop.gltf' });
check('dictionary options deep-merge instead of replacing', r.json?.options?._subresources?.nodes?.['PATH:Body'] && r.json?.options?._subresources?.nodes?.['PATH:Other'], JSON.stringify(r.json?.options?._subresources));
r = await callTool('set_import_options', { projectPath: PROJ, filePath: 'models/prop.gltf', options: { _subresources: { nodes: { 'PATH:Other': { $delete: true }, 'PATH:Body': { $delete: true } } } } });
r = await callTool('read_import_options', { projectPath: PROJ, filePath: 'models/prop.gltf' });
check('$delete removes nested keys', JSON.stringify(r.json?.options?._subresources?.nodes) === '{}', JSON.stringify(r.json?.options?._subresources));

r = await callTool('set_import_options', { projectPath: PROJ, filePath: 'scripts/player.gd', options: { x: 1 } });
check('set_import_options on a file with no .import fails helpfully', r.isError && r.text.includes('run_import'), r.text.slice(0, 200));
r = await callTool('read_import_options', { projectPath: PROJ, filePath: '../outside.png' });
check('read_import_options rejects path traversal', r.isError, r.text.slice(0, 200));
r = await callTool('set_import_options', { projectPath: PROJ, filePath: 'models/prop.gltf', options: {} });
check('set_import_options rejects empty options', r.isError && r.text.includes('options'), r.text.slice(0, 200));

// ---- check_scripts ----
r = await callTool('check_scripts', { projectPath: PROJ });
const brokenScript = r.json?.files?.find((f) => f.path === 'res://scripts/syntax_broken.gd');
check('check_scripts finds the script with an error, with its line', !r.isError && r.json?.ok === false && r.json?.failing === 1 && brokenScript?.errors?.[0]?.line === 3, r.text.slice(0, 500));
check('check_scripts does not flag good scripts (including ones that use an autoload)', !r.json?.files?.some((f) => /uses_autoload|game_state|player|item_data/.test(f.path)) && r.json?.checked > 5, JSON.stringify(r.json?.files?.map((f) => f.path)));
r = await callTool('check_scripts', { projectPath: PROJ, paths: ['scripts/uses_autoload.gd'] });
check('check_scripts resolves autoload references (no false errors)', !r.isError && r.json?.ok === true && r.json?.checked === 1, r.text.slice(0, 300));
r = await callTool('check_scripts', { projectPath: PROJ, paths: ['scripts/not_there.gd'] });
check('check_scripts reports a missing file', r.json?.ok === false && r.json?.files?.[0]?.errors?.[0]?.message === 'File does not exist', r.text.slice(0, 300));
r = await callTool('check_scripts', { projectPath: PROJ, paths: ['../escape.gd'] });
check('check_scripts rejects path traversal', r.isError, r.text.slice(0, 200));
// fixing the script clears it, and the scene that depends on it becomes editable again
await callTool('edit_script', { projectPath: PROJ, scriptPath: 'scripts/syntax_broken.gd', lineStart: 3, lineEnd: 3, newText: 'func broken():' });
r = await callTool('check_scripts', { projectPath: PROJ, paths: ['scripts/syntax_broken.gd'] });
check('check_scripts passes once the script is fixed', r.json?.ok === true, r.text.slice(0, 300));
r = await callTool('set_node_properties', { projectPath: PROJ, scenePath: 'scenes/guard_broken.tscn', nodePath: 'root', properties: { position: [1, 1] } });
check('the scene guarded earlier is editable after the fix, keeping its script', !r.isError && fsx.readFileSync(`${PROJ}/scenes/guard_broken.tscn`, 'utf8').includes('syntax_broken.gd'), r.text.slice(0, 300));

// ---- node restructuring ----
const RS = 'scenes/restructure.tscn';
const rsText = () => fsx.readFileSync(`${PROJ}/${RS}`, 'utf8');
r = await callTool('rename_node', { projectPath: PROJ, scenePath: RS, nodePath: 'root/Enemies/Goblin', newName: 'Grunt' });
check('rename_node', !r.isError && r.json?.new_path === 'root/Enemies/Grunt' && /\[node name="Grunt"/.test(rsText()), r.text.slice(0, 300));
check('rename_node rewrites NodePath properties that pointed at the node', r.json?.node_path_references_updated === 1 && rsText().includes('remote_path = NodePath("../Enemies/Grunt")'), rsText().match(/remote_path.*/)?.[0]);
r = await callTool('rename_node', { projectPath: PROJ, scenePath: RS, nodePath: 'root/Enemies/Orc', newName: 'Grunt' });
check('rename_node refuses a name clash', r.isError && r.text.includes('already has a child'), r.text.slice(0, 200));
r = await callTool('rename_node', { projectPath: PROJ, scenePath: RS, nodePath: 'root/Inst/Inner', newName: 'X' });
check('rename_node refuses nodes owned by an instanced scene', r.isError && r.text.includes('instanced scene'), r.text.slice(0, 200));
r = await callTool('rename_node', { projectPath: PROJ, scenePath: RS, nodePath: 'root/Boss', newName: 'a/b' });
check('rename_node rejects invalid names', r.isError && r.text.includes('Invalid newName'), r.text.slice(0, 200));

r = await callTool('move_node', { projectPath: PROJ, scenePath: RS, nodePath: 'root/Boss', newParentPath: 'root/Enemies' });
check('move_node keeps the world position by default', !r.isError && r.json?.new_path === 'root/Enemies/Boss' && /\[node name="Boss"[^\n]*parent="Enemies"[^\n]*\]\nposition = Vector2\(400, -100\)/.test(rsText()), rsText().match(/\[node name="Boss".*\n.*/)?.[0]);
r = await callTool('move_node', { projectPath: PROJ, scenePath: RS, nodePath: 'root/Enemies', newParentPath: 'root/Enemies/Grunt' });
check('move_node refuses to move a node into its own subtree', r.isError && r.text.includes('own descendants'), r.text.slice(0, 200));
r = await callTool('move_node', { projectPath: PROJ, scenePath: RS, nodePath: 'root/Enemies/Grunt', newParentPath: 'root', index: -1 });
check('move_node rewrites NodePath properties that pointed at the moved node', !r.isError && rsText().includes('remote_path = NodePath("../Grunt")'), rsText().match(/remote_path.*/)?.[0]);
r = await callTool('move_node', { projectPath: PROJ, scenePath: RS, nodePath: 'root/Boss', newParentPath: 'root' });
check('move_node refuses a missing node', r.isError, r.text.slice(0, 200));

r = await callTool('duplicate_node', { projectPath: PROJ, scenePath: RS, nodePath: 'root/Enemies' });
check('duplicate_node copies the subtree under a unique name', !r.isError && r.json?.copy === 'root/Enemies2' && r.json?.nodes_copied === 3, r.text.slice(0, 300));
r = await callTool('duplicate_node', { projectPath: PROJ, scenePath: RS, nodePath: 'root/Inst', newName: 'Inst2' });
check('duplicate_node keeps instanced scenes as instances', !r.isError && (rsText().match(/instance=ExtResource\("1"\)/g) ?? []).length === 2, rsText().split('\n').filter((l) => /instance=/.test(l)).join(' | '));
r = await callTool('duplicate_node', { projectPath: PROJ, scenePath: RS, nodePath: 'root' });
check('duplicate_node refuses the scene root', r.isError && r.text.includes('scene root'), r.text.slice(0, 200));

r = await callTool('set_node_groups', { projectPath: PROJ, scenePath: RS, nodePath: 'root/Grunt', add: ['enemies', 'hostile'], remove: ['old'] });
check('set_node_groups', !r.isError && JSON.stringify(r.json?.groups) === '["enemies","hostile"]', r.text.slice(0, 300));
r = await callTool('read_scene', { projectPath: PROJ, scenePath: RS });
check('groups are saved with the scene', JSON.stringify(r.json?.root?.children?.find((c) => c.name === 'Grunt')?.groups?.slice().sort()) === '["enemies","hostile"]', JSON.stringify(r.json?.root?.children?.find((c) => c.name === 'Grunt')));
r = await callTool('set_node_groups', { projectPath: PROJ, scenePath: RS, nodePath: 'root/Grunt' });
check('set_node_groups needs something to do', r.isError, r.text.slice(0, 200));

// ---- resources ----
const readRes = async (path) => (await callTool('read_resource', { projectPath: PROJ, resourcePath: path }));
r = await callTool('create_resource', { projectPath: PROJ, resourcePath: 'data/sword.tres', type: 'ItemData', properties: { display_name: 'Iron Sword', damage: 12, price: 49.5, tags: ['weapon', 'melee'], icon: 'res://art/sheet.png' } });
const swordText = fsx.readFileSync(`${PROJ}/data/sword.tres`, 'utf8');
check('create_resource makes a custom class_name resource', !r.isError && swordText.includes('script_class="ItemData"') && swordText.includes('damage = 12') && swordText.includes('Array[String]'), swordText);
check('create_resource gives the file a UID like the editor does', /^\[gd_resource [^\n]*uid="uid:\/\/[a-z0-9]+"\]/m.test(swordText), swordText.split('\n')[0]);
r = await readRes('data/sword.tres');
check('read_resource returns typed properties', !r.isError && r.json?.class === 'ItemData' && r.json?.properties?.damage === 12 && r.json?.properties?.price === 49.5 && r.json?.properties?.icon?.$res === 'res://art/sheet.png' && JSON.stringify(r.json?.properties?.tags) === '["weapon","melee"]', r.text.slice(0, 400));
const swordUid = r.json?.uid;

r = await callTool('create_resource', { projectPath: PROJ, resourcePath: 'data/loot.tres', type: 'LootTable', properties: { entries: [{ $res: 'res://data/sword.tres' }, 'res://data/sword.tres'], weights: { common: 5, rare: 1 } } });
check('create_resource builds typed arrays of resources (Array[ItemData])', !r.isError && fsx.readFileSync(`${PROJ}/data/loot.tres`, 'utf8').includes('Array[ExtResource('), r.text.slice(0, 300));
r = await readRes('data/loot.tres');
check('...and reads them back', r.json?.properties?.entries?.length === 2 && r.json.properties.entries.every((e) => e.$res === 'res://data/sword.tres') && r.json.properties.weights?.rare === 1, r.text.slice(0, 300));

r = await callTool('set_resource_properties', { projectPath: PROJ, resourcePath: 'data/sword.tres', properties: { damage: 15, tags: ['weapon'] } });
check('set_resource_properties reports before/after', !r.isError && r.json?.changed?.damage?.before === 12 && r.json?.changed?.damage?.after === 15, r.text.slice(0, 300));
check('set_resource_properties keeps the file\'s UID', swordUid && (await readRes('data/sword.tres')).json?.uid === swordUid, swordUid);
r = await callTool('set_resource_properties', { projectPath: PROJ, resourcePath: 'data/sword.tres', properties: { damage: 1.5 } });
check('set_resource_properties rejects a fractional value for an int property', r.isError && r.text.includes('integer'), r.text.slice(0, 200));
r = await callTool('set_resource_properties', { projectPath: PROJ, resourcePath: 'data/sword.tres', properties: { damage: 99, no_such_property: 1 } });
check('set_resource_properties rejects unknown properties', r.isError && r.text.includes('no such property'), r.text.slice(0, 200));
check('...and is atomic (the valid change in the same call was not written)', (await readRes('data/sword.tres')).json?.properties?.damage === 15, '');
r = await callTool('create_resource', { projectPath: PROJ, resourcePath: 'data/bad.tres', type: 'Node2D' });
check('create_resource rejects non-Resource types', r.isError && r.text.includes('Resource'), r.text.slice(0, 200));
r = await callTool('create_resource', { projectPath: PROJ, resourcePath: 'data/sword.tres', type: 'ItemData' });
check('create_resource refuses to overwrite without confirmOverwrite', r.isError && r.text.includes('confirmOverwrite'), r.text.slice(0, 200));
r = await callTool('create_resource', { projectPath: PROJ, resourcePath: 'data/sword.tres', type: 'ItemData', properties: { damage: 1 }, confirmOverwrite: true });
check('create_resource overwrites with confirmOverwrite', !r.isError && (await readRes('data/sword.tres')).json?.properties?.damage === 1, r.text.slice(0, 200));
r = await callTool('read_resource', { projectPath: PROJ, resourcePath: 'scenes/main.tscn' });
check('read_resource rejects scenes', r.isError && r.text.includes('.tres'), r.text.slice(0, 200));

// a TileSet built entirely through create_resource, then used by the tilemap tools
r = await callTool('create_resource', { projectPath: PROJ, resourcePath: 'data/tiles.tres', type: 'TileSet', properties: { tile_size: [16, 16], 'sources/0': { $new: { class: 'TileSetAtlasSource', properties: { texture: 'res://art/sheet.png', texture_region_size: [16, 16], '0:0/0': 0, '1:0/0': 0, '0:1/0': 0, '1:1/0': 0 } } } } });
check('create_resource builds a TileSet with an atlas source via $new', !r.isError && fsx.readFileSync(`${PROJ}/data/tiles.tres`, 'utf8').includes('[sub_resource type="TileSetAtlasSource"'), r.text.slice(0, 300));
await callTool('create_scene', { projectPath: PROJ, scenePath: 'scenes/tile_world.tscn', rootNodeType: 'Node2D' });
r = await callTool('batch_add_nodes', { projectPath: PROJ, scenePath: 'scenes/tile_world.tscn', nodes: [{ nodeType: 'TileMapLayer', nodeName: 'Ground', properties: { tile_set: 'res://data/tiles.tres' } }] });
check('the generated TileSet can be assigned to a TileMapLayer', !r.isError, r.text.slice(0, 300));
r = await callTool('tilemap_set_cells', { projectPath: PROJ, scenePath: 'scenes/tile_world.tscn', nodePath: 'root/Ground', cells: [{ x: 0, y: 0, source: 0, atlas: [1, 1] }, { x: 1, y: 0, source: 0, atlas: [0, 0] }] });
check('...and painted with the tilemap tools', !r.isError && r.json?.cells_set === 2, r.text.slice(0, 300));
r = await callTool('tilemap_read', { projectPath: PROJ, scenePath: 'scenes/tile_world.tscn', nodePath: 'root/Ground' });
check('...reading back the atlas coordinates', r.json?.cell_count === 2 && r.json?.cells?.find((c) => c.x === 0)?.atlas?.[0] === 1 && r.json?.cells?.find((c) => c.x === 0)?.atlas?.[1] === 1, r.text.slice(0, 300));

// ---- create_sprite_frames ----
r = await callTool('create_sprite_frames', { projectPath: PROJ, resourcePath: 'art/hero_frames.tres', texturePath: 'art/sheet.png', frameWidth: 16, frameHeight: 16,
  animations: [{ name: 'idle', row: 0, fps: 6 }, { name: 'walk', row: 1, startColumn: 0, frameCount: 3, fps: 12 }, { name: 'flash', frames: [3, 2, 1], loop: false }] });
check('create_sprite_frames reports the sheet layout and animations', !r.isError && r.json?.columns === 4 && r.json?.rows === 2 && r.json?.animations?.length === 3 && r.json.animations.find((a) => a.name === 'walk')?.frames === 3, r.text.slice(0, 400));
r = await readRes('art/hero_frames.tres');
const regionsOf = (name) => r.json?.properties?.animations?.find((a) => a.name === name)?.frames?.map((f) => f.texture?.$resource?.properties?.region?.$var);
check('rows map to the right frame regions', JSON.stringify(regionsOf('idle')) === JSON.stringify(['Rect2(0, 0, 16, 16)', 'Rect2(16, 0, 16, 16)', 'Rect2(32, 0, 16, 16)', 'Rect2(48, 0, 16, 16)']) && regionsOf('walk')?.[0] === 'Rect2(0, 16, 16, 16)' && regionsOf('walk')?.length === 3, JSON.stringify([regionsOf('idle'), regionsOf('walk')]));
check('explicit frame lists and per-animation settings are honored', JSON.stringify(regionsOf('flash')) === JSON.stringify(['Rect2(48, 0, 16, 16)', 'Rect2(32, 0, 16, 16)', 'Rect2(16, 0, 16, 16)']) && r.json.properties.animations.find((a) => a.name === 'idle')?.speed === 6 && !r.json.properties.animations.find((a) => a.name === 'flash')?.loop && !!r.json.properties.animations.find((a) => a.name === 'idle')?.loop, JSON.stringify(r.json?.properties?.animations?.map((a) => [a.name, a.speed, a.loop])));
r = await callTool('create_sprite_frames', { projectPath: PROJ, resourcePath: 'art/bad.tres', texturePath: 'art/sheet.png', frameWidth: 16, frameHeight: 16, animations: [{ name: 'x', row: 5 }] });
check('create_sprite_frames rejects a row outside the sheet (naming the real size)', r.isError && r.text.includes('2 rows'), r.text.slice(0, 250));
r = await callTool('create_sprite_frames', { projectPath: PROJ, resourcePath: 'art/bad.tres', texturePath: 'art/sheet.png', frameWidth: 16, frameHeight: 16, animations: [{ name: 'x', frames: [99] }] });
check('create_sprite_frames rejects a frame index outside the sheet', r.isError && r.text.includes('8 frames'), r.text.slice(0, 250));
r = await callTool('create_sprite_frames', { projectPath: PROJ, resourcePath: 'art/bad.tres', texturePath: 'art/sheet.png', frameWidth: 100, frameHeight: 16, animations: [{ name: 'x', row: 0 }] });
check('create_sprite_frames rejects a frame bigger than the sheet', r.isError && r.text.includes('64x32'), r.text.slice(0, 250));
check('...writing nothing on failure', !fsx.existsSync(`${PROJ}/art/bad.tres`), '');
r = await callTool('create_sprite_frames', { projectPath: PROJ, resourcePath: 'art/hero_frames.tres', texturePath: 'art/sheet.png', frameWidth: 16, frameHeight: 16, animations: [{ name: 'x', row: 0 }] });
check('create_sprite_frames refuses to overwrite without confirmOverwrite', r.isError && r.text.includes('confirmOverwrite'), r.text.slice(0, 200));
fsx.writeFileSync(`${PROJ}/art/not_imported.png`, makePng(16, 16, () => [1, 2, 3, 255]));
r = await callTool('create_sprite_frames', { projectPath: PROJ, resourcePath: 'art/bad.tres', texturePath: 'art/not_imported.png', frameWidth: 16, frameHeight: 16, animations: [{ name: 'x', row: 0 }] });
check('create_sprite_frames points at run_import for an unimported texture', r.isError && r.text.includes('run_import'), r.text.slice(0, 250));
await callTool('create_scene', { projectPath: PROJ, scenePath: 'scenes/hero.tscn', rootNodeType: 'Node2D' });
r = await callTool('batch_add_nodes', { projectPath: PROJ, scenePath: 'scenes/hero.tscn', nodes: [{ nodeType: 'AnimatedSprite2D', nodeName: 'Body', properties: { sprite_frames: 'res://art/hero_frames.tres', animation: 'walk' } }] });
r = await callTool('read_scene', { projectPath: PROJ, scenePath: 'scenes/hero.tscn' });
check('the SpriteFrames assigns to an AnimatedSprite2D', r.json?.root?.children?.[0]?.properties?.sprite_frames === 'res://art/hero_frames.tres' && r.json.root.children[0].properties.animation === 'walk', JSON.stringify(r.json?.root?.children?.[0]?.properties));

// ---- move_asset ----
const mvText = (rel) => fsx.readFileSync(`${PROJ}/${rel}`, 'utf8');
r = await callTool('move_asset', { projectPath: PROJ, from: 'move_src/pic.png', to: 'textures/hero/pic.png', dryRun: true });
check('move_asset dry run reports the plan and changes nothing', !r.isError && r.json?.dryRun === true && r.json?.referencesUpdated === 3 && fsx.existsSync(`${PROJ}/move_src/pic.png`) && !fsx.existsSync(`${PROJ}/textures`), r.text.slice(0, 400));
r = await callTool('move_asset', { projectPath: PROJ, from: 'move_src/pic.png', to: 'textures/hero/pic.png' });
check('move_asset moves the file with its .import sidecar', !r.isError && fsx.existsSync(`${PROJ}/textures/hero/pic.png`) && fsx.existsSync(`${PROJ}/textures/hero/pic.png.import`) && !fsx.existsSync(`${PROJ}/move_src/pic.png`) && !fsx.existsSync(`${PROJ}/move_src/pic.png.import`), r.text.slice(0, 400));
check('move_asset rewrites references in scenes, scripts and the .import', mvText('scenes/move_user.tscn').includes('res://textures/hero/pic.png') && mvText('scripts/move_user.gd').includes('preload("res://textures/hero/pic.png")') && mvText('textures/hero/pic.png.import').includes('source_file="res://textures/hero/pic.png"'), mvText('scenes/move_user.tscn'));
check('move_asset leaves lookalike paths alone (res://...pic.png.notes)', mvText('scripts/move_user.gd').includes('"res://move_src/pic.png.notes"'), mvText('scripts/move_user.gd'));
check('move_asset ran an import pass so Godot\'s caches follow', r.json?.refresh?.ran === true && r.json?.refresh?.errorCount === 0, JSON.stringify(r.json?.refresh));
r = await callTool('set_node_properties', { projectPath: PROJ, scenePath: 'scenes/move_user.tscn', nodePath: 'root/A', properties: { position: [2, 2] } });
check('a scene that uses the moved texture still loads and edits (nothing dropped)', !r.isError && mvText('scenes/move_user.tscn').includes('textures/hero/pic.png'), r.text.slice(0, 300));

r = await callTool('move_asset', { projectPath: PROJ, from: 'move_dir', to: 'moved/assets' });
check('move_asset moves a whole folder and rewrites references into it', !r.isError && r.json?.kind === 'folder' && mvText('scenes/move_user.tscn').includes('res://moved/assets/icon.png') && fsx.existsSync(`${PROJ}/moved/assets/icon.png.import`) && !fsx.existsSync(`${PROJ}/move_dir`), r.text.slice(0, 400));
r = await callTool('validate_project', { projectPath: PROJ });
check('validate_project is clean after the moves (nothing broken)', r.json?.ok === true, r.text.slice(0, 400));
r = await callTool('move_asset', { projectPath: PROJ, from: 'nope.png', to: 'x.png' });
check('move_asset rejects a missing source', r.isError && r.text.includes('does not exist'), r.text.slice(0, 200));
r = await callTool('move_asset', { projectPath: PROJ, from: 'textures/hero/pic.png', to: 'data/sword.tres' });
check('move_asset never overwrites an existing destination', r.isError && r.text.includes('already exists'), r.text.slice(0, 200));
r = await callTool('move_asset', { projectPath: PROJ, from: 'project.godot', to: 'p.godot' });
check('move_asset refuses protected files', r.isError && r.text.includes('Refusing'), r.text.slice(0, 200));
r = await callTool('move_asset', { projectPath: PROJ, from: 'moved', to: 'moved/inner' });
check('move_asset refuses to move a folder into itself', r.isError && r.text.includes('into itself'), r.text.slice(0, 200));
r = await callTool('move_asset', { projectPath: PROJ, from: '../x', to: 'y' });
check('move_asset rejects path traversal', r.isError, r.text.slice(0, 200));

// ---- UID headers survive edits (the UID cache is not populated for fresh clones) ----
fsx.writeFileSync(`${PROJ}/scenes/uid_scene.tscn`, '[gd_scene format=3 uid="uid://b4f3k9q2xw7ab"]\n\n[node name="Root" type="Node2D"]\n\n[node name="Child" type="Node2D" parent="."]\n');
r = await callTool('set_node_properties', { projectPath: PROJ, scenePath: 'scenes/uid_scene.tscn', nodePath: 'root/Child', properties: { position: [1, 2] } });
check('scene edits keep the scene\'s uid header exactly', !r.isError && mvText('scenes/uid_scene.tscn').split('\n')[0] === '[gd_scene format=3 uid="uid://b4f3k9q2xw7ab"]', mvText('scenes/uid_scene.tscn').split('\n')[0]);
r = await callTool('add_node', { projectPath: PROJ, scenePath: 'scenes/uid_scene.tscn', nodeType: 'Node2D', nodeName: 'Extra' });
check('...including through the upstream add_node', !r.isError && mvText('scenes/uid_scene.tscn').split('\n')[0] === '[gd_scene format=3 uid="uid://b4f3k9q2xw7ab"]', mvText('scenes/uid_scene.tscn').split('\n')[0]);

// ---- Phase 4 ----
r = await callTool('signal_list', { projectPath: PROJ, scenePath: 'scenes/main.tscn', nodePath: 'root/Player' });
const sigs = r.json?.signals ?? [];
const died = sigs.find((s) => s.name === 'died');
check('signal_list script + builtin', !r.isError && died != null && sigs.some((s) => s.name === 'tree_entered'), r.text.slice(0, 200));
check('signal_list args', died?.args?.length === 1 && died.args[0].name === 'cause', JSON.stringify(died));

r = await callTool('signal_connect', {
  projectPath: PROJ, scenePath: 'scenes/main.tscn',
  sourceNodePath: 'root/Player', signalName: 'died',
  targetNodePath: 'root', targetMethod: '_on_player_died',
});
check('signal_connect', !r.isError && r.json?.connected?.signal === 'died' && r.json?.warning === undefined, r.text.slice(0, 300));

r = await callTool('read_scene', { projectPath: PROJ, scenePath: 'scenes/main.tscn' });
check('connection persisted in scene', r.json?.connections?.some((c) => c.signal === 'died' && c.method === '_on_player_died'), JSON.stringify(r.json?.connections));

r = await callTool('signal_connect', {
  projectPath: PROJ, scenePath: 'scenes/main.tscn',
  sourceNodePath: 'root/Player', signalName: 'died',
  targetNodePath: 'root', targetMethod: '_on_player_died',
});
check('signal_connect duplicate rejected', r.isError && r.text.includes('already connected'), r.text.slice(0, 200));

r = await callTool('signal_emit', {
  projectPath: PROJ, scenePath: 'scenes/main.tscn',
  nodePath: 'root/Player', signalName: 'died', args: ['lava'],
});
check('signal_emit fires handler', !r.isError && r.json?.listeners === 1 && r.json?.output?.prints?.some((p) => p.includes('MAIN SAW DEATH: lava')), r.text.slice(0, 500));

r = await callTool('signal_list', { projectPath: PROJ, scenePath: 'scenes/main.tscn', nodePath: 'root/Player' });
const diedNow = r.json?.signals?.find((s) => s.name === 'died');
check('signal_list shows connection', diedNow?.connections?.some((c) => c.method === '_on_player_died'), JSON.stringify(diedNow));

r = await callTool('signal_disconnect', {
  projectPath: PROJ, scenePath: 'scenes/main.tscn',
  sourceNodePath: 'root/Player', signalName: 'died',
  targetNodePath: 'root', targetMethod: '_on_player_died',
});
check('signal_disconnect', !r.isError, r.text.slice(0, 300));

r = await callTool('read_scene', { projectPath: PROJ, scenePath: 'scenes/main.tscn' });
check('disconnect persisted', !(r.json?.connections ?? []).some((c) => c.signal === 'died'), JSON.stringify(r.json?.connections));

// reconnect for the run_and_verify test below
await callTool('signal_connect', {
  projectPath: PROJ, scenePath: 'scenes/main.tscn',
  sourceNodePath: 'root/Player', signalName: 'died',
  targetNodePath: 'root', targetMethod: '_on_player_died',
});

// ---- Phase 2 ----
r = await callTool('run_and_verify', { projectPath: PROJ, quitAfterFrames: 3, includeSceneTree: true, timeoutMs: 30000 });
check('run_and_verify clean run', !r.isError && r.json?.timedOut === false && r.json?.errorCount === 0
  && r.json?.prints?.some((p) => p.includes('main ready')), r.text.slice(0, 600));
check('run_and_verify scene tree', r.json?.sceneTree?.name === 'Main'
  && r.json?.sceneTree?.children?.some((c) => c.name === 'Player' && c.script === 'res://scripts/player.gd'), JSON.stringify(r.json?.sceneTree)?.slice(0, 400));

// introduce a script error and confirm classification.
// The broken scene is written by hand: attaching a script that fails to compile
// via batch_add_nodes is correctly rejected (verified below), so an operable
// broken scene can only be produced outside the tools.
await callTool('write_script', { projectPath: PROJ, scriptPath: 'scripts/broken.gd', content: 'extends Node\n\nfunc _ready():\n\tthis_function_does_not_exist()\n' });
writeFileSync(`${PROJ}/scenes/broken.tscn`,
  '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://scripts/broken.gd" id="1"]\n\n[node name="root" type="Node"]\nscript = ExtResource("1")\n');

r = await callTool('create_scene', { projectPath: PROJ, scenePath: 'scenes/empty.tscn', rootNodeType: 'Node' });
r = await callTool('batch_add_nodes', { projectPath: PROJ, scenePath: 'scenes/empty.tscn', nodes: [{ nodeType: 'Node', nodeName: 'Bad', properties: { script: 'res://scripts/does_not_compile_or_exist.gd' } }] });
check('batch_add_nodes reports failed resource load', r.isError && r.text.includes('Failed to load resource'), r.text.slice(0, 300));

r = await callTool('run_and_verify', { projectPath: PROJ, scene: 'scenes/broken.tscn', quitAfterFrames: 3, timeoutMs: 30000 });
check('run_and_verify classifies script error', !r.isError && r.json?.errorCount > 0
  && r.json?.errors?.some((e) => e.message.includes('this_function_does_not_exist')), r.text.slice(0, 600));
check('run_and_verify attaches error location', r.json?.errors?.some((e) => e.location && e.location.includes('broken.gd')), JSON.stringify(r.json?.errors));

r = await callTool('validate_project', { projectPath: PROJ });
check('validate_project clean', !r.isError && r.json?.ok === true, r.text.slice(0, 400));

// break things: missing preload, orphaned .import, broken scene ref
await callTool('edit_script', { projectPath: PROJ, scriptPath: 'scripts/util.gd', lineStart: 2, lineEnd: 1, newText: 'const Missing = preload("res://scripts/nope.gd")' });
writeFileSync(`${PROJ}/scenes/ghost.png.import`, '[remap]\n');
r = await callTool('validate_project', { projectPath: PROJ });
check('validate_project finds broken preload', r.json?.brokenScriptLoads?.some((b) => b.reference === 'res://scripts/nope.gd' && b.file === 'scripts/util.gd'), r.text.slice(0, 500));
check('validate_project finds orphaned import', r.json?.orphanedImports?.includes('scenes/ghost.png.import'), r.text.slice(0, 500));
check('validate_project ok=false', r.json?.ok === false, r.text.slice(0, 200));

console.log(`\n${passed} passed, ${failed} failed${skipped > 0 ? `, ${skipped} skipped` : ''}`);
server.kill();
process.exit(failed > 0 ? 1 : 0);
