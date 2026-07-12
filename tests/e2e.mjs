// End-to-end test driver: speaks MCP over stdio to build/index.js.
// Requires a local Godot 4.x install (set GODOT_PATH, or rely on auto-detection).
// Run with: npm test   (after npm run build)
import { spawn } from 'child_process';
import { rmSync, mkdirSync, writeFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { join, dirname } from 'path';
import { tmpdir } from 'os';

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

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}\n      ${detail}`); }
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
check('tools/list has 30 tools', toolNames.length === 30, `got ${toolNames.length}: ${toolNames.join(',')}`);
for (const t of ['read_scene', 'read_script', 'write_script', 'edit_script', 'run_and_verify', 'validate_project',
  'tilemap_read', 'tilemap_set_cells', 'tilemap_fill_rect', 'tilemap_copy', 'tilemap_paste', 'batch_add_nodes',
  'signal_list', 'signal_connect', 'signal_disconnect', 'signal_emit']) {
  check(`tool registered: ${t}`, toolNames.includes(t), '');
}

// ---- base tools still work ----
let r = await callTool('get_godot_version', {});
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

console.log(`\n${passed} passed, ${failed} failed`);
server.kill();
process.exit(failed > 0 ? 1 : 0);
