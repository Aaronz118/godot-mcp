#!/usr/bin/env node
/**
 * Godot MCP Server
 *
 * This MCP server provides tools for interacting with the Godot game engine.
 * It enables AI assistants to launch the Godot editor, run Godot projects,
 * capture debug output, and control project execution.
 */

import { fileURLToPath } from 'url';
import { join, dirname, basename, normalize, isAbsolute } from 'path';
import { existsSync, readdirSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, unlinkSync, statSync, renameSync } from 'fs';
import { spawn, execFile } from 'child_process';
import { promisify } from 'util';
import { tmpdir } from 'os';

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';

// Check if debug mode is enabled
const DEBUG_MODE: boolean = process.env.DEBUG === 'true';
const GODOT_DEBUG_MODE: boolean = true; // Always use GODOT DEBUG MODE

const execFileAsync = promisify(execFile);

// Derive __filename and __dirname in ESM
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/**
 * Interface representing a running Godot process
 */
interface GodotProcess {
  process: any;
  output: string[];
  errors: string[];
}

/**
 * Interface for server configuration
 */
interface GodotServerConfig {
  godotPath?: string;
  debugMode?: boolean;
  godotDebugMode?: boolean;
  strictPathValidation?: boolean; // New option to control path validation behavior
}

/**
 * Interface for operation parameters
 */
interface OperationParams {
  [key: string]: any;
}

/**
 * Main server class for the Godot MCP server
 */
class GodotServer {
  private server: Server;
  private activeProcess: GodotProcess | null = null;
  private godotPath: string | null = null;
  private operationsScriptPath: string;
  private validatedPaths: Map<string, boolean> = new Map();
  private strictPathValidation: boolean = false;

  /**
   * Parameter name mappings between snake_case and camelCase
   * This allows the server to accept both formats
   */
  private parameterMappings: Record<string, string> = {
    'project_path': 'projectPath',
    'scene_path': 'scenePath',
    'root_node_type': 'rootNodeType',
    'parent_node_path': 'parentNodePath',
    'node_type': 'nodeType',
    'node_name': 'nodeName',
    'texture_path': 'texturePath',
    'node_path': 'nodePath',
    'output_path': 'outputPath',
    'mesh_item_names': 'meshItemNames',
    'new_path': 'newPath',
    'file_path': 'filePath',
    'directory': 'directory',
    'recursive': 'recursive',
    'scene': 'scene',
  };

  /**
   * Reverse mapping from camelCase to snake_case
   * Generated from parameterMappings for quick lookups
   */
  private reverseParameterMappings: Record<string, string> = {};

  constructor(config?: GodotServerConfig) {
    // Initialize reverse parameter mappings
    for (const [snakeCase, camelCase] of Object.entries(this.parameterMappings)) {
      this.reverseParameterMappings[camelCase] = snakeCase;
    }
    // Apply configuration if provided
    let debugMode = DEBUG_MODE;
    let godotDebugMode = GODOT_DEBUG_MODE;

    if (config) {
      if (config.debugMode !== undefined) {
        debugMode = config.debugMode;
      }
      if (config.godotDebugMode !== undefined) {
        godotDebugMode = config.godotDebugMode;
      }
      if (config.strictPathValidation !== undefined) {
        this.strictPathValidation = config.strictPathValidation;
      }

      // Store and validate custom Godot path if provided
      if (config.godotPath) {
        const normalizedPath = normalize(config.godotPath);
        this.godotPath = normalizedPath;
        this.logDebug(`Custom Godot path provided: ${this.godotPath}`);

        // Validate immediately with sync check
        if (!this.isValidGodotPathSync(this.godotPath)) {
          console.warn(`[SERVER] Invalid custom Godot path provided: ${this.godotPath}`);
          this.godotPath = null; // Reset to trigger auto-detection later
        }
      }
    }

    // Set the path to the operations script
    this.operationsScriptPath = join(__dirname, 'scripts', 'godot_operations.gd');
    if (debugMode) console.error(`[DEBUG] Operations script path: ${this.operationsScriptPath}`);

    // Initialize the MCP server
    this.server = new Server(
      {
        name: 'godot-mcp',
        version: '0.1.0',
      },
      {
        capabilities: {
          tools: {},
        },
      }
    );

    // Set up tool handlers
    this.setupToolHandlers();

    // Error handling
    this.server.onerror = (error) => console.error('[MCP Error]', error);

    // Cleanup on exit
    process.on('SIGINT', async () => {
      await this.cleanup();
      process.exit(0);
    });
  }

  /**
   * Log debug messages if debug mode is enabled
   * Using stderr instead of stdout to avoid interfering with JSON-RPC communication
   */
  private logDebug(message: string): void {
    if (DEBUG_MODE) {
      console.error(`[DEBUG] ${message}`);
    }
  }

  /**
   * Create a standardized error response with possible solutions
   */
  private createErrorResponse(message: string, possibleSolutions: string[] = []): any {
    // Log the error
    console.error(`[SERVER] Error response: ${message}`);
    if (possibleSolutions.length > 0) {
      console.error(`[SERVER] Possible solutions: ${possibleSolutions.join(', ')}`);
    }

    const response: any = {
      content: [
        {
          type: 'text',
          text: message,
        },
      ],
      isError: true,
    };

    if (possibleSolutions.length > 0) {
      response.content.push({
        type: 'text',
        text: 'Possible solutions:\n- ' + possibleSolutions.join('\n- '),
      });
    }

    return response;
  }

  /**
   * Validate a path to prevent path traversal attacks
   */
  private validatePath(path: string): boolean {
    // Basic validation to prevent path traversal
    if (!path || path.includes('..')) {
      return false;
    }

    // Add more validation as needed
    return true;
  }

  /**
   * Validate a Godot class name to prevent arbitrary script instantiation.
   * Class names must be simple identifiers (e.g. "Node2D", "CharacterBody3D").
   * Rejects anything that looks like a path (res://, absolute paths, dots, slashes, colons).
   */
  private validateClassName(name: string): boolean {
    if (!name) return false;
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);
  }

  /**
   * Synchronous validation for constructor use
   * This is a quick check that only verifies file existence, not executable validity
   * Full validation will be performed later in detectGodotPath
   * @param path Path to check
   * @returns True if the path exists or is 'godot' (which might be in PATH)
   */
  private isValidGodotPathSync(path: string): boolean {
    try {
      this.logDebug(`Quick-validating Godot path: ${path}`);
      return path === 'godot' || existsSync(path);
    } catch (error) {
      this.logDebug(`Invalid Godot path: ${path}, error: ${error}`);
      return false;
    }
  }

  /**
   * Validate if a Godot path is valid and executable
   */
  private async isValidGodotPath(path: string): Promise<boolean> {
    // Check cache first
    if (this.validatedPaths.has(path)) {
      return this.validatedPaths.get(path)!;
    }

    try {
      this.logDebug(`Validating Godot path: ${path}`);

      // Check if the file exists (skip for 'godot' which might be in PATH)
      if (path !== 'godot' && !existsSync(path)) {
        this.logDebug(`Path does not exist: ${path}`);
        this.validatedPaths.set(path, false);
        return false;
      }

      // Try to execute Godot with --version flag
      // Using execFileAsync with argument array to prevent command injection
      await execFileAsync(path, ['--version']);

      this.logDebug(`Valid Godot path: ${path}`);
      this.validatedPaths.set(path, true);
      return true;
    } catch (error) {
      this.logDebug(`Invalid Godot path: ${path}, error: ${error}`);
      this.validatedPaths.set(path, false);
      return false;
    }
  }

  /**
   * Detect the Godot executable path based on the operating system
   */
  private async detectGodotPath() {
    // If godotPath is already set and valid, use it
    if (this.godotPath && await this.isValidGodotPath(this.godotPath)) {
      this.logDebug(`Using existing Godot path: ${this.godotPath}`);
      return;
    }

    // Check environment variable next
    if (process.env.GODOT_PATH) {
      const normalizedPath = normalize(process.env.GODOT_PATH);
      this.logDebug(`Checking GODOT_PATH environment variable: ${normalizedPath}`);
      if (await this.isValidGodotPath(normalizedPath)) {
        this.godotPath = normalizedPath;
        this.logDebug(`Using Godot path from environment: ${this.godotPath}`);
        return;
      } else {
        this.logDebug(`GODOT_PATH environment variable is invalid`);
      }
    }

    // Auto-detect based on platform
    const osPlatform = process.platform;
    this.logDebug(`Auto-detecting Godot path for platform: ${osPlatform}`);

    const possiblePaths: string[] = [
      'godot', // Check if 'godot' is in PATH first
    ];

    // Add platform-specific paths
    if (osPlatform === 'darwin') {
      possiblePaths.push(
        '/Applications/Godot.app/Contents/MacOS/Godot',
        '/Applications/Godot_4.app/Contents/MacOS/Godot',
        `${process.env.HOME}/Applications/Godot.app/Contents/MacOS/Godot`,
        `${process.env.HOME}/Applications/Godot_4.app/Contents/MacOS/Godot`,
        `${process.env.HOME}/Library/Application Support/Steam/steamapps/common/Godot Engine/Godot.app/Contents/MacOS/Godot`
      );
    } else if (osPlatform === 'win32') {
      possiblePaths.push(
        'C:\\Program Files\\Godot\\Godot.exe',
        'C:\\Program Files (x86)\\Godot\\Godot.exe',
        'C:\\Program Files\\Godot_4\\Godot.exe',
        'C:\\Program Files (x86)\\Godot_4\\Godot.exe',
        `${process.env.USERPROFILE}\\Godot\\Godot.exe`
      );
    } else if (osPlatform === 'linux') {
      possiblePaths.push(
        '/usr/bin/godot',
        '/usr/local/bin/godot',
        '/snap/bin/godot',
        `${process.env.HOME}/.local/bin/godot`
      );
    }

    // Try each possible path
    for (const path of possiblePaths) {
      const normalizedPath = normalize(path);
      if (await this.isValidGodotPath(normalizedPath)) {
        this.godotPath = normalizedPath;
        this.logDebug(`Found Godot at: ${normalizedPath}`);
        return;
      }
    }

    // If we get here, we couldn't find Godot
    this.logDebug(`Warning: Could not find Godot in common locations for ${osPlatform}`);
    console.error(`[SERVER] Could not find Godot in common locations for ${osPlatform}`);
    console.error(`[SERVER] Set GODOT_PATH=/path/to/godot environment variable or pass { godotPath: '/path/to/godot' } in the config to specify the correct path.`);

    if (this.strictPathValidation) {
      // In strict mode, throw an error
      throw new Error(`Could not find a valid Godot executable. Set GODOT_PATH or provide a valid path in config.`);
    } else {
      // Fallback to a default path in non-strict mode; this may not be valid and requires user configuration for reliability
      if (osPlatform === 'win32') {
        this.godotPath = normalize('C:\\Program Files\\Godot\\Godot.exe');
      } else if (osPlatform === 'darwin') {
        this.godotPath = normalize('/Applications/Godot.app/Contents/MacOS/Godot');
      } else {
        this.godotPath = normalize('/usr/bin/godot');
      }

      this.logDebug(`Using default path: ${this.godotPath}, but this may not work.`);
      console.error(`[SERVER] Using default path: ${this.godotPath}, but this may not work.`);
      console.error(`[SERVER] This fallback behavior will be removed in a future version. Set strictPathValidation: true to opt-in to the new behavior.`);
    }
  }

  /**
   * Set a custom Godot path
   * @param customPath Path to the Godot executable
   * @returns True if the path is valid and was set, false otherwise
   */
  public async setGodotPath(customPath: string): Promise<boolean> {
    if (!customPath) {
      return false;
    }

    // Normalize the path to ensure consistent format across platforms
    // (e.g., backslashes to forward slashes on Windows, resolving relative paths)
    const normalizedPath = normalize(customPath);
    if (await this.isValidGodotPath(normalizedPath)) {
      this.godotPath = normalizedPath;
      this.logDebug(`Godot path set to: ${normalizedPath}`);
      return true;
    }

    this.logDebug(`Failed to set invalid Godot path: ${normalizedPath}`);
    return false;
  }

  /**
   * Clean up resources when shutting down
   */
  private async cleanup() {
    this.logDebug('Cleaning up resources');
    if (this.activeProcess) {
      this.logDebug('Killing active Godot process');
      this.activeProcess.process.kill();
      this.activeProcess = null;
    }
    await this.server.close();
  }

  /**
   * Check if the Godot version is 4.4 or later
   * @param version The Godot version string
   * @returns True if the version is 4.4 or later
   */
  private isGodot44OrLater(version: string): boolean {
    const match = version.match(/^(\d+)\.(\d+)/);
    if (match) {
      const major = parseInt(match[1], 10);
      const minor = parseInt(match[2], 10);
      return major > 4 || (major === 4 && minor >= 4);
    }
    return false;
  }

  /**
   * Normalize parameters to camelCase format
   * @param params Object with either snake_case or camelCase keys
   * @returns Object with all keys in camelCase format
   */
  private normalizeParameters(params: OperationParams): OperationParams {
    if (!params || typeof params !== 'object') {
      return params;
    }
    
    const result: OperationParams = {};

    for (const key in params) {
      if (Object.prototype.hasOwnProperty.call(params, key)) {
        let normalizedKey = key;

        // If the key is in snake_case, convert it to camelCase using our mapping,
        // falling back to a generic snake_case -> camelCase conversion
        if (key.includes('_')) {
          normalizedKey = this.parameterMappings[key] ||
            key.replace(/_([a-z0-9])/g, (_match, char) => char.toUpperCase());
        }

        // Handle nested objects and arrays of objects recursively
        if (Array.isArray(params[key])) {
          result[normalizedKey] = params[key].map((item: any) =>
            typeof item === 'object' && item !== null && !Array.isArray(item)
              ? this.normalizeParameters(item as OperationParams)
              : item
          );
        } else if (typeof params[key] === 'object' && params[key] !== null) {
          result[normalizedKey] = this.normalizeParameters(params[key] as OperationParams);
        } else {
          result[normalizedKey] = params[key];
        }
      }
    }

    return result;
  }

  /**
   * Convert camelCase keys to snake_case
   * @param params Object with camelCase keys
   * @returns Object with snake_case keys
   */
  private convertCamelToSnakeCase(params: OperationParams): OperationParams {
    const result: OperationParams = {};

    for (const key in params) {
      if (Object.prototype.hasOwnProperty.call(params, key)) {
        // Convert camelCase to snake_case
        const snakeKey = this.reverseParameterMappings[key] || key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);

        // Handle nested objects and arrays of objects recursively
        if (Array.isArray(params[key])) {
          result[snakeKey] = params[key].map((item: any) =>
            typeof item === 'object' && item !== null && !Array.isArray(item)
              ? this.convertCamelToSnakeCase(item as OperationParams)
              : item
          );
        } else if (typeof params[key] === 'object' && params[key] !== null) {
          result[snakeKey] = this.convertCamelToSnakeCase(params[key] as OperationParams);
        } else {
          result[snakeKey] = params[key];
        }
      }
    }

    return result;
  }

  /**
   * Execute a Godot operation using the operations script
   * @param operation The operation to execute
   * @param params The parameters for the operation
   * @param projectPath The path to the Godot project
   * @returns The stdout and stderr from the operation
   */
  private async executeOperation(
    operation: string,
    params: OperationParams,
    projectPath: string
  ): Promise<{ stdout: string; stderr: string }> {
    this.logDebug(`Executing operation: ${operation} in project: ${projectPath}`);
    this.logDebug(`Original operation params: ${JSON.stringify(params)}`);

    // Convert camelCase parameters to snake_case for Godot script
    const snakeCaseParams = this.convertCamelToSnakeCase(params);
    this.logDebug(`Converted snake_case params: ${JSON.stringify(snakeCaseParams)}`);


    // Ensure godotPath is set
    if (!this.godotPath) {
      await this.detectGodotPath();
      if (!this.godotPath) {
        throw new Error('Could not find a valid Godot executable path');
      }
    }

    try {
      // Serialize the snake_case parameters to a valid JSON string
      const paramsJson = JSON.stringify(snakeCaseParams);

      // Build argument array for execFile to prevent command injection
      // Using execFile with argument arrays avoids shell interpretation entirely
      const args = [
        '--headless',
        '--path',
        projectPath,  // Safe: passed as argument, not interpolated into shell command
        '--script',
        this.operationsScriptPath,
        operation,
        paramsJson,  // Safe: passed as argument, not interpreted by shell
      ];

      
      if (GODOT_DEBUG_MODE) {
        args.push('--debug-godot');
      }

      this.logDebug(`Executing: ${this.godotPath} ${args.join(' ')}`);

      const { stdout, stderr } = await execFileAsync(this.godotPath!, args, {
        timeout: 60000, // A stuck operation should not hang the MCP server indefinitely
        maxBuffer: 16 * 1024 * 1024, // Tilemap reads and scene dumps can exceed the 1MB default
      });

      return { stdout: stdout ?? '', stderr: stderr ?? '' };
    } catch (error: unknown) {
      // If execFileAsync throws, it still contains stdout/stderr
      if (error instanceof Error && 'stdout' in error && 'stderr' in error) {
        const execError = error as Error & { stdout: string; stderr: string };
        return {
          stdout: execError.stdout ?? '',
          stderr: execError.stderr ?? '',
        };
      }

      throw error;
    }
  }

  /**
   * Get the structure of a Godot project
   * @param projectPath Path to the Godot project
   * @returns Object representing the project structure
   */
  private async getProjectStructure(projectPath: string): Promise<any> {
    try {
      // Get top-level directories in the project
      const entries = readdirSync(projectPath, { withFileTypes: true });

      const structure: any = {
        scenes: [],
        scripts: [],
        assets: [],
        other: [],
      };

      for (const entry of entries) {
        if (entry.isDirectory()) {
          const dirName = entry.name.toLowerCase();

          // Skip hidden directories
          if (dirName.startsWith('.')) {
            continue;
          }

          // Count files in common directories
          if (dirName === 'scenes' || dirName.includes('scene')) {
            structure.scenes.push(entry.name);
          } else if (dirName === 'scripts' || dirName.includes('script')) {
            structure.scripts.push(entry.name);
          } else if (
            dirName === 'assets' ||
            dirName === 'textures' ||
            dirName === 'models' ||
            dirName === 'sounds' ||
            dirName === 'music'
          ) {
            structure.assets.push(entry.name);
          } else {
            structure.other.push(entry.name);
          }
        }
      }

      return structure;
    } catch (error) {
      this.logDebug(`Error getting project structure: ${error}`);
      return { error: 'Failed to get project structure' };
    }
  }

  /**
   * Find Godot projects in a directory
   * @param directory Directory to search
   * @param recursive Whether to search recursively
   * @returns Array of Godot projects
   */
  private findGodotProjects(directory: string, recursive: boolean): Array<{ path: string; name: string }> {
    const projects: Array<{ path: string; name: string }> = [];

    try {
      // Check if the directory itself is a Godot project
      const projectFile = join(directory, 'project.godot');
      if (existsSync(projectFile)) {
        projects.push({
          path: directory,
          name: basename(directory),
        });
      }

      // If not recursive, only check immediate subdirectories
      if (!recursive) {
        const entries = readdirSync(directory, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isDirectory()) {
            const subdir = join(directory, entry.name);
            const projectFile = join(subdir, 'project.godot');
            if (existsSync(projectFile)) {
              projects.push({
                path: subdir,
                name: entry.name,
              });
            }
          }
        }
      } else {
        // Recursive search
        const entries = readdirSync(directory, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isDirectory()) {
            const subdir = join(directory, entry.name);
            // Skip hidden directories
            if (entry.name.startsWith('.')) {
              continue;
            }
            // Check if this directory is a Godot project
            const projectFile = join(subdir, 'project.godot');
            if (existsSync(projectFile)) {
              projects.push({
                path: subdir,
                name: entry.name,
              });
            } else {
              // Recursively search this directory
              const subProjects = this.findGodotProjects(subdir, true);
              projects.push(...subProjects);
            }
          }
        }
      }
    } catch (error) {
      this.logDebug(`Error searching directory ${directory}: ${error}`);
    }

    return projects;
  }

  /**
   * Set up the tool handlers for the MCP server
   */
  private setupToolHandlers() {
    // Define available tools
    this.server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        {
          name: 'launch_editor',
          description: 'Launch Godot editor for a specific project',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
            },
            required: ['projectPath'],
          },
        },
        {
          name: 'run_project',
          description: 'Run the Godot project and capture output',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              scene: {
                type: 'string',
                description: 'Optional: Specific scene to run',
              },
            },
            required: ['projectPath'],
          },
        },
        {
          name: 'get_debug_output',
          description: 'Get the current debug output and errors',
          inputSchema: {
            type: 'object',
            properties: {},
            required: [],
          },
        },
        {
          name: 'stop_project',
          description: 'Stop the currently running Godot project',
          inputSchema: {
            type: 'object',
            properties: {},
            required: [],
          },
        },
        {
          name: 'get_godot_version',
          description: 'Get the installed Godot version',
          inputSchema: {
            type: 'object',
            properties: {},
            required: [],
          },
        },
        {
          name: 'list_projects',
          description: 'List Godot projects in a directory',
          inputSchema: {
            type: 'object',
            properties: {
              directory: {
                type: 'string',
                description: 'Directory to search for Godot projects',
              },
              recursive: {
                type: 'boolean',
                description: 'Whether to search recursively (default: false)',
              },
            },
            required: ['directory'],
          },
        },
        {
          name: 'get_project_info',
          description: 'Retrieve metadata about a Godot project',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
            },
            required: ['projectPath'],
          },
        },
        {
          name: 'create_scene',
          description: 'Create a new Godot scene file',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              scenePath: {
                type: 'string',
                description: 'Path where the scene file will be saved (relative to project)',
              },
              rootNodeType: {
                type: 'string',
                description: 'Type of the root node (e.g., Node2D, Node3D)',
              },
            },
            required: ['projectPath', 'scenePath'],
          },
        },
        {
          name: 'add_node',
          description: 'Add a node to an existing scene',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              scenePath: {
                type: 'string',
                description: 'Path to the scene file (relative to project)',
              },
              parentNodePath: {
                type: 'string',
                description: 'Path to the parent node (e.g., "root" or "root/Player")',
              },
              nodeType: {
                type: 'string',
                description: 'Type of node to add (e.g., Sprite2D, CollisionShape2D)',
              },
              nodeName: {
                type: 'string',
                description: 'Name for the new node',
              },
              properties: {
                type: 'object',
                description: 'Optional properties to set on the node',
              },
            },
            required: ['projectPath', 'scenePath', 'nodeType', 'nodeName'],
          },
        },
        {
          name: 'load_sprite',
          description: 'Load a texture into a Sprite2D, Sprite3D, or TextureRect node',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              scenePath: {
                type: 'string',
                description: 'Path to the scene file (relative to project)',
              },
              nodePath: {
                type: 'string',
                description: 'Path to the Sprite2D, Sprite3D, or TextureRect node (e.g., "root/Player/Sprite2D")',
              },
              texturePath: {
                type: 'string',
                description: 'Path to the texture file (relative to project)',
              },
            },
            required: ['projectPath', 'scenePath', 'nodePath', 'texturePath'],
          },
        },
        {
          name: 'export_mesh_library',
          description: 'Export a scene as a MeshLibrary resource',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              scenePath: {
                type: 'string',
                description: 'Path to the scene file (.tscn) to export',
              },
              outputPath: {
                type: 'string',
                description: 'Path where the mesh library (.res) will be saved',
              },
              meshItemNames: {
                type: 'array',
                items: {
                  type: 'string',
                },
                description: 'Optional: Names of specific mesh items to include (defaults to all)',
              },
            },
            required: ['projectPath', 'scenePath', 'outputPath'],
          },
        },
        {
          name: 'save_scene',
          description: 'Save changes to a scene file',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              scenePath: {
                type: 'string',
                description: 'Path to the scene file (relative to project)',
              },
              newPath: {
                type: 'string',
                description: 'Optional: New path to save the scene to (for creating variants)',
              },
            },
            required: ['projectPath', 'scenePath'],
          },
        },
        {
          name: 'get_uid',
          description: 'Get the UID for a specific file in a Godot project (for Godot 4.4+)',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              filePath: {
                type: 'string',
                description: 'Path to the file (relative to project) for which to get the UID',
              },
            },
            required: ['projectPath', 'filePath'],
          },
        },
        {
          name: 'update_project_uids',
          description: 'Update UID references in a Godot project by resaving resources (for Godot 4.4+)',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
            },
            required: ['projectPath'],
          },
        },
        {
          name: 'read_scene',
          description: 'Read a scene file structure: the full node tree with types, properties set in the scene, groups, instanced sub-scenes, and signal connections. Parses the .tscn without running any scripts.',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              scenePath: {
                type: 'string',
                description: 'Path to the scene file (relative to project, e.g. "scenes/main.tscn")',
              },
            },
            required: ['projectPath', 'scenePath'],
          },
        },
        {
          name: 'read_script',
          description: 'Read a GDScript file: full content plus metadata (class_name, extends, signals, functions, exported vars)',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              scriptPath: {
                type: 'string',
                description: 'Path to the .gd file (relative to project or res://)',
              },
            },
            required: ['projectPath', 'scriptPath'],
          },
        },
        {
          name: 'write_script',
          description: 'Create a GDScript file, creating directories as needed. Overwriting an existing file requires confirmOverwrite: true.',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              scriptPath: {
                type: 'string',
                description: 'Path for the .gd file (relative to project or res://)',
              },
              content: {
                type: 'string',
                description: 'Full source of the script',
              },
              confirmOverwrite: {
                type: 'boolean',
                description: 'Must be true to overwrite an existing file',
              },
            },
            required: ['projectPath', 'scriptPath', 'content'],
          },
        },
        {
          name: 'edit_script',
          description: 'Replace a 1-based inclusive line range in an existing GDScript file. Returns a unified diff of the change. Pass lineEnd = lineStart - 1 to insert before lineStart; pass an empty newText to delete the range.',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              scriptPath: {
                type: 'string',
                description: 'Path to the .gd file (relative to project or res://)',
              },
              lineStart: {
                type: 'number',
                description: 'First line of the range to replace (1-based, inclusive)',
              },
              lineEnd: {
                type: 'number',
                description: 'Last line of the range to replace (1-based, inclusive). Use lineStart - 1 for pure insertion.',
              },
              newText: {
                type: 'string',
                description: 'Replacement text (may span multiple lines). Empty string deletes the range.',
              },
            },
            required: ['projectPath', 'scriptPath', 'lineStart', 'lineEnd', 'newText'],
          },
        },
        {
          name: 'run_import',
          description: 'Run Godot\'s import pipeline headless (godot --headless --import) and wait for it to finish. Required before any asset copied into the project outside the editor (FBX/glTF models, textures, audio, ...) can be loaded, referenced, or instanced by other tools - they will fail with a missing .import sidecar until this runs.',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              timeoutMs: {
                type: 'number',
                description: 'How long to let the import run before killing it (default 120000, max 600000). Large asset batches can take a while.',
              },
            },
            required: ['projectPath'],
          },
        },
        {
          name: 'check_scripts',
          description: 'Check GDScript files for parse and compile errors without running the game. Loads every .gd file (or the given ones) the way the engine does and returns the errors with file and line. Project autoloads and global classes resolve correctly, so there are no false errors for scripts that use singletons. A script that fails can cascade errors into scripts that depend on it. Reports errors only: Godot emits GDScript warnings (unused variables and the like) only inside the editor. addons/ is skipped unless includeAddons is true (editor plugins reference classes that do not exist at runtime).',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: { type: 'string', description: 'Path to the Godot project directory' },
              paths: {
                type: 'array',
                items: { type: 'string' },
                description: 'Optional: specific .gd files to check (relative to project). Omit to check every script.',
              },
              includeAddons: { type: 'boolean', description: 'Also check scripts under addons/ (default false)' },
            },
            required: ['projectPath'],
          },
        },
        {
          name: 'rename_node',
          description: 'Rename a node in a scene. NodePath properties elsewhere in the scene that pointed at the renamed node (or anything under it) are rewritten to follow it, and signal connections follow automatically. Not updated: animation track paths and NodePaths stored inside resources. Nodes inside an instanced sub-scene belong to that scene and cannot be renamed here.',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: { type: 'string', description: 'Path to the Godot project directory' },
              scenePath: { type: 'string', description: 'Path to the scene file (relative to project)' },
              nodePath: { type: 'string', description: 'Path to the node (e.g. "root/Player")' },
              newName: { type: 'string', description: 'New name; cannot be empty or contain . : @ / " %' },
            },
            required: ['projectPath', 'scenePath', 'nodePath', 'newName'],
          },
        },
        {
          name: 'move_node',
          description: 'Reparent a node (with its whole subtree) under a different parent, optionally at a given child index. By default the node keeps its position in the world (global transform, for 2D and 3D nodes), the way the editor does; pass keepGlobalTransform: false to keep its local values instead. NodePath properties pointing at the moved nodes are rewritten. Refuses to move into its own subtree, onto a name clash, or nodes owned by an instanced sub-scene.',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: { type: 'string', description: 'Path to the Godot project directory' },
              scenePath: { type: 'string', description: 'Path to the scene file (relative to project)' },
              nodePath: { type: 'string', description: 'Path to the node to move' },
              newParentPath: { type: 'string', description: 'Path to the new parent (e.g. "root/Enemies")' },
              index: { type: 'number', description: 'Optional position among the new parent\'s children (0 = first, -1 = last)' },
              keepGlobalTransform: { type: 'boolean', description: 'Keep the node\'s world position/rotation/scale when changing parent (default true)' },
            },
            required: ['projectPath', 'scenePath', 'nodePath', 'newParentPath'],
          },
        },
        {
          name: 'duplicate_node',
          description: 'Duplicate a node and its subtree (properties, scripts, groups, signal connections; instanced sub-scenes stay instances). The copy goes under the same parent unless parentNodePath is given, and gets a unique name (e.g. "Goblin2") unless newName is given.',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: { type: 'string', description: 'Path to the Godot project directory' },
              scenePath: { type: 'string', description: 'Path to the scene file (relative to project)' },
              nodePath: { type: 'string', description: 'Path to the node to duplicate' },
              newName: { type: 'string', description: 'Optional name for the copy' },
              parentNodePath: { type: 'string', description: 'Optional parent for the copy (default: the original\'s parent)' },
            },
            required: ['projectPath', 'scenePath', 'nodePath'],
          },
        },
        {
          name: 'set_node_groups',
          description: 'Add and/or remove a node\'s groups (e.g. "enemies"). Groups are saved with the scene. Returns the node\'s resulting groups.',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: { type: 'string', description: 'Path to the Godot project directory' },
              scenePath: { type: 'string', description: 'Path to the scene file (relative to project)' },
              nodePath: { type: 'string', description: 'Path to the node' },
              add: { type: 'array', items: { type: 'string' }, description: 'Groups to add' },
              remove: { type: 'array', items: { type: 'string' }, description: 'Groups to remove' },
            },
            required: ['projectPath', 'scenePath', 'nodePath'],
          },
        },
        {
          name: 'read_resource',
          description: 'Read a data resource (.tres/.res): materials, themes, TileSets, SpriteFrames, curves, and custom Resource scripts such as item or ability definitions. Returns its class, script, and properties that differ from their defaults (includeDefaults for all). Value forms: JSON-native values as-is; StringName/NodePath as strings; {"$res": "res://..."} for an external resource; {"$resource": {class, properties}} for an embedded sub-resource; {"$var": "Vector2(1, 2)"} for other Godot types. For scenes use read_scene.',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: { type: 'string', description: 'Path to the Godot project directory' },
              resourcePath: { type: 'string', description: 'Path to the .tres/.res file (relative to project)' },
              includeDefaults: { type: 'boolean', description: 'Include properties that still have their default value (default false)' },
            },
            required: ['projectPath', 'resourcePath'],
          },
        },
        {
          name: 'create_resource',
          description: 'Create a data resource file (.tres/.res) of a built-in Resource class (TileSet, StandardMaterial3D, Curve, ...) or a custom class_name script that extends Resource (e.g. an ItemData or AbilityData), with initial properties. Nothing is written if any property is invalid. Property values: numbers/strings/bools; [x, y] arrays become Vector2/Vector2i/Vector3/Rect2/Color where the property expects one; "res://" strings and {"$res": "..."} load resources; {"$var": "<variant text>"} sets any Godot type; {"$new": {"class": "AtlasTexture", "properties": {...}}} creates an embedded sub-resource (nest them to build things like a TileSet with an atlas source: {"sources/0": {"$new": {"class": "TileSetAtlasSource", "properties": {"texture": "res://tiles.png", "texture_region_size": [16, 16], "0:0/0": 0}}}}). Typed arrays (Array[ItemData]) are built automatically. Overwriting an existing file requires confirmOverwrite: true.',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: { type: 'string', description: 'Path to the Godot project directory' },
              resourcePath: { type: 'string', description: 'Where to save it (relative to project, ending in .tres or .res)' },
              type: { type: 'string', description: 'Resource class: a built-in name (e.g. "TileSet") or a class_name script that extends Resource' },
              properties: { type: 'object', description: 'Initial property values' },
              confirmOverwrite: { type: 'boolean', description: 'Must be true to overwrite an existing file' },
            },
            required: ['projectPath', 'resourcePath', 'type'],
          },
        },
        {
          name: 'set_resource_properties',
          description: 'Change properties on an existing data resource (.tres/.res) and save it; the file\'s UID is preserved. Same value forms as create_resource ($res, $var, $new, vectors as arrays, typed arrays). Returns before/after per property; nothing is written if any property is invalid. Refuses if the resource depends on something that fails to load.',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: { type: 'string', description: 'Path to the Godot project directory' },
              resourcePath: { type: 'string', description: 'Path to the .tres/.res file (relative to project)' },
              properties: { type: 'object', description: 'Property name -> new value' },
            },
            required: ['projectPath', 'resourcePath', 'properties'],
          },
        },
        {
          name: 'create_sprite_frames',
          description: 'Build a SpriteFrames resource (for AnimatedSprite2D/3D) from a sprite sheet, the way the editor\'s "add frames from sprite sheet" does. Give the frame size and a list of animations; each is a sheet row (optionally startColumn and frameCount) or an explicit list of frame indices (index = row * columns + column, counting left to right, top to bottom), with fps (default 10) and loop (default true). Returns the sheet\'s column/row count. Then assign it with set_node_properties: {"sprite_frames": "res://x.tres", "animation": "walk"}. The texture must be imported (run_import). Overwriting requires confirmOverwrite: true.',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: { type: 'string', description: 'Path to the Godot project directory' },
              resourcePath: { type: 'string', description: 'Where to save the SpriteFrames (relative to project, ending in .tres or .res)' },
              texturePath: { type: 'string', description: 'The sprite sheet image (relative to project)' },
              frameWidth: { type: 'number', description: 'Width of one frame in pixels' },
              frameHeight: { type: 'number', description: 'Height of one frame in pixels' },
              animations: {
                type: 'array',
                items: { type: 'object' },
                description: 'Animations: [{name, row, startColumn?, frameCount?, fps?, loop?} or {name, frames: [indices], fps?, loop?}, ...]',
              },
              margin: { type: 'number', description: 'Pixels of border around the whole sheet (default 0)' },
              separation: { type: 'number', description: 'Pixels between frames (default 0)' },
              confirmOverwrite: { type: 'boolean', description: 'Must be true to overwrite an existing file' },
            },
            required: ['projectPath', 'resourcePath', 'texturePath', 'frameWidth', 'frameHeight', 'animations'],
          },
        },
        {
          name: 'move_asset',
          description: 'Move or rename a file or a whole folder and fix every reference to it, the way the editor\'s FileSystem dock does. Moves the file with its .import and .uid sidecars, rewrites res:// paths in scenes, resources, scripts, shaders, project.godot, export presets and JSON, then runs an import pass so Godot\'s caches follow. Refuses if the destination exists. References by uid:// are unaffected. Not rewritten: relative paths, and paths built at runtime from strings; binary .res/.scn files that reference the old path are reported. Use dryRun: true to preview.',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: { type: 'string', description: 'Path to the Godot project directory' },
              from: { type: 'string', description: 'Current path of the file or folder (relative to project or res://)' },
              to: { type: 'string', description: 'New path (relative to project or res://); parent folders are created' },
              dryRun: { type: 'boolean', description: 'Report what would change without changing anything' },
              refreshImport: { type: 'boolean', description: 'Run an import pass afterwards so caches (global classes, UIDs) are refreshed (default true)' },
            },
            required: ['projectPath', 'from', 'to'],
          },
        },
        {
          name: 'read_import_options',
          description: 'Read a file\'s import settings from its .import sidecar (model scale/root type/animation import, texture compression, audio loop mode, ...). Returns every option with its current value. Values that are not plain JSON come back tagged: {"$var": "Vector2(1, 2)"} for other Godot types, {"$raw": "..."} for data Godot cannot parse standalone (e.g. a BoneMap Object(...)). The file must already have been imported once (run_import).',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              filePath: {
                type: 'string',
                description: 'Source asset path relative to the project (e.g. "models/character.fbx"); a trailing ".import" is also accepted',
              },
            },
            required: ['projectPath', 'filePath'],
          },
        },
        {
          name: 'set_import_options',
          description: 'Change import settings in a file\'s .import sidecar; takes effect on the next run_import. Only the named options are touched - every other byte of the file is preserved. Unknown option names are rejected with the list of valid ones. Numbers are coerced to the option\'s existing type (int vs float). Dictionary options (e.g. _subresources) are deep-merged; {"$delete": true} removes a nested key. {"$var": "<Godot variant text>"} sets any Godot type; {"$raw": "<variant text>"} writes text verbatim, which is how to set options holding Object(...) data such as a retarget BoneMap. Returns before/after for every changed option.',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              filePath: {
                type: 'string',
                description: 'Source asset path relative to the project (e.g. "models/character.fbx")',
              },
              options: {
                type: 'object',
                description: 'Option name -> new value, using the exact keys from read_import_options (e.g. {"nodes/root_scale": 2.0, "animation/fps": 24})',
              },
            },
            required: ['projectPath', 'filePath', 'options'],
          },
        },
        {
          name: 'capture_screenshot',
          description: 'Render the project (or one scene) for a few frames and return the last frame as a PNG. NOTE: this cannot run under --headless - Godot\'s headless mode uses a dummy render driver with no real GPU work (confirmed: it crashes on frame capture). This tool instead runs with a real renderer, positioned far off-screen to avoid disrupting the desktop; it needs a logged-in GUI session on the host machine and will not work over a headless SSH-only connection. No ffmpeg dependency - Godot writes numbered PNG frames directly when given a .png path.',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              scene: {
                type: 'string',
                description: 'Optional: specific scene to capture instead of the main scene',
              },
              quitAfterFrames: {
                type: 'number',
                description: 'Frames to render before capturing (default 30). Higher values let animations/physics settle before the shot.',
              },
              outputPath: {
                type: 'string',
                description: 'Optional: absolute filesystem path to save the PNG to (NOT res://-relative - this is a dev-tool artifact, not a project asset). Defaults to a temp file if omitted.',
              },
              timeoutMs: {
                type: 'number',
                description: 'How long to wait for the capture before giving up (default 30000, max 120000)',
              },
            },
            required: ['projectPath'],
          },
        },
        {
          name: 'run_and_verify',
          description: 'Run the project (or one scene) headless, capture output until exit or timeout, and return classified errors/warnings/prints instead of a raw log. Timing out is normal for games with no quit condition. Optionally returns the runtime scene tree.',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              scene: {
                type: 'string',
                description: 'Optional: specific scene to run instead of the main scene',
              },
              timeoutMs: {
                type: 'number',
                description: 'How long to let the project run before killing it (default 15000, max 300000)',
              },
              quitAfterFrames: {
                type: 'number',
                description: 'Optional: quit automatically after this many frames (passed to Godot as --quit-after)',
              },
              includeSceneTree: {
                type: 'boolean',
                description: 'Also return the runtime node tree of the scene (instanced sub-scenes expanded, _ready executed)',
              },
            },
            required: ['projectPath'],
          },
        },
        {
          name: 'validate_project',
          description: 'Statically scan the project for broken references: missing ext_resource paths in scenes/resources, broken preload()/load() literals in scripts, dead res:// references in project.godot, and orphaned .import files.',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
            },
            required: ['projectPath'],
          },
        },
        {
          name: 'tilemap_read',
          description: 'Read non-empty cells from a TileMap or TileMapLayer node. Returns {x, y, source, atlas, alt} per cell. Defaults to the used rect; pass region to narrow (max 16384 cells per call).',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              scenePath: {
                type: 'string',
                description: 'Path to the scene file (relative to project)',
              },
              nodePath: {
                type: 'string',
                description: 'Path to the TileMap or TileMapLayer node (e.g. "root/Ground")',
              },
              layer: {
                type: 'number',
                description: 'TileMap layer index (ignored for TileMapLayer nodes, default 0)',
              },
              region: {
                type: 'array',
                items: { type: 'number' },
                description: '[x, y, width, height] in cell coordinates',
              },
            },
            required: ['projectPath', 'scenePath', 'nodePath'],
          },
        },
        {
          name: 'tilemap_set_cells',
          description: 'Set or erase tiles on a TileMap/TileMapLayer node and save the scene. Each cell: {x, y, source, atlas: [ax, ay], alt}. Use source: -1 to erase a cell.',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              scenePath: {
                type: 'string',
                description: 'Path to the scene file (relative to project)',
              },
              nodePath: {
                type: 'string',
                description: 'Path to the TileMap or TileMapLayer node',
              },
              layer: {
                type: 'number',
                description: 'TileMap layer index (ignored for TileMapLayer nodes, default 0)',
              },
              cells: {
                type: 'array',
                items: { type: 'object' },
                description: 'Cells to set: [{x, y, source, atlas: [ax, ay], alt}, ...]. source is the TileSet source id; atlas defaults to [0, 0]; alt defaults to 0.',
              },
            },
            required: ['projectPath', 'scenePath', 'nodePath', 'cells'],
          },
        },
        {
          name: 'tilemap_fill_rect',
          description: 'Fill a rectangular region with one tile and save the scene. Use source: -1 to erase the region. Max 16384 cells per call.',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              scenePath: {
                type: 'string',
                description: 'Path to the scene file (relative to project)',
              },
              nodePath: {
                type: 'string',
                description: 'Path to the TileMap or TileMapLayer node',
              },
              layer: {
                type: 'number',
                description: 'TileMap layer index (ignored for TileMapLayer nodes, default 0)',
              },
              region: {
                type: 'array',
                items: { type: 'number' },
                description: '[x, y, width, height] in cell coordinates',
              },
              source: {
                type: 'number',
                description: 'TileSet source id to fill with (-1 erases the region)',
              },
              atlas: {
                type: 'array',
                items: { type: 'number' },
                description: 'Atlas coordinates of the tile as [ax, ay] (default [0, 0])',
              },
              alt: {
                type: 'number',
                description: 'Alternative tile id (default 0)',
              },
            },
            required: ['projectPath', 'scenePath', 'nodePath', 'region', 'source'],
          },
        },
        {
          name: 'tilemap_copy',
          description: 'Copy a tile region as a reusable template (cell coordinates relative to the region origin). Pass the returned template to tilemap_paste, which may target a different scene or node.',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              scenePath: {
                type: 'string',
                description: 'Path to the scene file (relative to project)',
              },
              nodePath: {
                type: 'string',
                description: 'Path to the TileMap or TileMapLayer node',
              },
              layer: {
                type: 'number',
                description: 'TileMap layer index (ignored for TileMapLayer nodes, default 0)',
              },
              region: {
                type: 'array',
                items: { type: 'number' },
                description: '[x, y, width, height] in cell coordinates',
              },
            },
            required: ['projectPath', 'scenePath', 'nodePath', 'region'],
          },
        },
        {
          name: 'tilemap_paste',
          description: 'Paste a template from tilemap_copy at a position and save the scene. Only cells present in the template are written; pass clear: true to erase the full template rectangle first.',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              scenePath: {
                type: 'string',
                description: 'Path to the scene file (relative to project)',
              },
              nodePath: {
                type: 'string',
                description: 'Path to the TileMap or TileMapLayer node',
              },
              layer: {
                type: 'number',
                description: 'TileMap layer index (ignored for TileMapLayer nodes, default 0)',
              },
              template: {
                type: 'object',
                description: 'Template object returned by tilemap_copy: {width, height, cells}',
              },
              position: {
                type: 'array',
                items: { type: 'number' },
                description: 'Target cell coordinates [x, y] for the template origin',
              },
              clear: {
                type: 'boolean',
                description: 'Erase the full width x height rectangle before pasting (default false)',
              },
            },
            required: ['projectPath', 'scenePath', 'nodePath', 'template', 'position'],
          },
        },
        {
          name: 'batch_add_nodes',
          description: 'Add multiple nodes to a scene in one load+save. Nodes are added in order, so later entries can be parented to earlier ones. Property values: numbers/strings/bools; "res://" strings load resources; [x, y] arrays become Vector2/Vector2i/Vector3/Color where the property expects one.',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              scenePath: {
                type: 'string',
                description: 'Path to the scene file (relative to project)',
              },
              nodes: {
                type: 'array',
                items: { type: 'object' },
                description: 'Nodes to add: [{nodeType, nodeName, parentNodePath (default "root"), properties (optional)}, ...]',
              },
            },
            required: ['projectPath', 'scenePath', 'nodes'],
          },
        },
        {
          name: 'signal_list',
          description: 'List all signals available on a node (built-in and script-defined), with argument names/types and existing connections',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              scenePath: {
                type: 'string',
                description: 'Path to the scene file (relative to project)',
              },
              nodePath: {
                type: 'string',
                description: 'Path to the node (e.g. "root/Player")',
              },
            },
            required: ['projectPath', 'scenePath', 'nodePath'],
          },
        },
        {
          name: 'signal_connect',
          description: 'Connect a signal from one node to a method on another node and persist the connection in the scene file',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              scenePath: {
                type: 'string',
                description: 'Path to the scene file (relative to project)',
              },
              sourceNodePath: {
                type: 'string',
                description: 'Node that emits the signal (e.g. "root/Player")',
              },
              signalName: {
                type: 'string',
                description: 'Name of the signal on the source node',
              },
              targetNodePath: {
                type: 'string',
                description: 'Node whose method will be called',
              },
              targetMethod: {
                type: 'string',
                description: 'Method name to call on the target node',
              },
            },
            required: ['projectPath', 'scenePath', 'sourceNodePath', 'signalName', 'targetNodePath', 'targetMethod'],
          },
        },
        {
          name: 'signal_disconnect',
          description: 'Remove a persisted signal connection from a scene',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              scenePath: {
                type: 'string',
                description: 'Path to the scene file (relative to project)',
              },
              sourceNodePath: {
                type: 'string',
                description: 'Node that emits the signal',
              },
              signalName: {
                type: 'string',
                description: 'Name of the signal on the source node',
              },
              targetNodePath: {
                type: 'string',
                description: 'Node whose method is connected',
              },
              targetMethod: {
                type: 'string',
                description: 'Connected method name on the target node',
              },
            },
            required: ['projectPath', 'scenePath', 'sourceNodePath', 'signalName', 'targetNodePath', 'targetMethod'],
          },
        },
        {
          name: 'signal_emit',
          description: 'Instantiate a scene (running _ready, with persisted connections live) and emit a signal on a node for testing. Handler prints and errors are captured in the returned output. Args support numbers, strings, and booleans.',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              scenePath: {
                type: 'string',
                description: 'Path to the scene file (relative to project)',
              },
              nodePath: {
                type: 'string',
                description: 'Path to the node that owns the signal',
              },
              signalName: {
                type: 'string',
                description: 'Name of the signal to emit',
              },
              args: {
                type: 'array',
                description: 'Signal arguments (numbers, strings, booleans)',
              },
            },
            required: ['projectPath', 'scenePath', 'nodePath', 'signalName'],
          },
        },
        {
          name: 'set_node_properties',
          description: 'Modify properties on an existing node in a scene and save. Values: numbers/strings/bools; "res://" strings load resources; [x, y] arrays become Vector2/Vector2i/Vector3/Color where the property expects one. Sub-resources inside an imported model can be addressed as "res://model.gltf::ResourceName" (e.g. a mesh baked in an FBX/glTF) - confirmed working, but note this embeds a copy of the resource into the target scene rather than keeping a live link back to the source file; reimporting the model will NOT update it. For a live-linked whole model, use instance_scene instead.',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              scenePath: {
                type: 'string',
                description: 'Path to the scene file (relative to project)',
              },
              nodePath: {
                type: 'string',
                description: 'Path to the node to modify (e.g. "root/Player/Sprite")',
              },
              properties: {
                type: 'object',
                description: 'Property name -> value map to apply (e.g. {"position": [100, 50], "visible": false})',
              },
            },
            required: ['projectPath', 'scenePath', 'nodePath', 'properties'],
          },
        },
        {
          name: 'remove_node',
          description: 'Remove a node and its entire subtree from a scene. Destructive: requires confirm: true.',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              scenePath: {
                type: 'string',
                description: 'Path to the scene file (relative to project)',
              },
              nodePath: {
                type: 'string',
                description: 'Path to the node to remove (the scene root cannot be removed)',
              },
              confirm: {
                type: 'boolean',
                description: 'Must be true to actually remove the node',
              },
            },
            required: ['projectPath', 'scenePath', 'nodePath', 'confirm'],
          },
        },
        {
          name: 'instance_scene',
          description: 'Place a packed scene as a child inside a host scene, like dragging a scene into the editor dock. Works for .tscn prefabs and for imported 3D models (.fbx, .gltf/.glb, .obj) - Godot treats an imported model as a PackedScene, confirmed against a real imported .gltf. Run run_import first if the model was added outside the editor. The instance keeps its link to the source file (reimporting the model updates every placement). Optional properties (e.g. position) are applied to the instance root.',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              scenePath: {
                type: 'string',
                description: 'Host scene file to modify (relative to project)',
              },
              instanceScenePath: {
                type: 'string',
                description: 'Scene file to instance into the host (relative to project)',
              },
              parentNodePath: {
                type: 'string',
                description: 'Parent node for the instance (default "root")',
              },
              instanceName: {
                type: 'string',
                description: 'Optional name for the instanced node (defaults to the source scene root name)',
              },
              properties: {
                type: 'object',
                description: 'Optional properties for the instance root (e.g. {"position": [320, 240]})',
              },
            },
            required: ['projectPath', 'scenePath', 'instanceScenePath'],
          },
        },
        {
          name: 'load_audio',
          description: 'Load a sound/music file (wav/ogg/mp3) into an AudioStreamPlayer, AudioStreamPlayer2D, or AudioStreamPlayer3D node, optionally setting player properties (volume_db, autoplay, bus, pitch_scale, ...). Files added outside the editor must be imported first (godot --headless --import).',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {
                type: 'string',
                description: 'Path to the Godot project directory',
              },
              scenePath: {
                type: 'string',
                description: 'Path to the scene file (relative to project)',
              },
              nodePath: {
                type: 'string',
                description: 'Path to the audio player node (e.g. "root/Music")',
              },
              audioPath: {
                type: 'string',
                description: 'Path to the audio file (relative to project)',
              },
              properties: {
                type: 'object',
                description: 'Optional player properties (e.g. {"volume_db": -6, "autoplay": true, "bus": "Music"})',
              },
            },
            required: ['projectPath', 'scenePath', 'nodePath', 'audioPath'],
          },
        },
      ],
    }));

    // Handle tool calls
    this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      this.logDebug(`Handling tool request: ${request.params.name}`);
      switch (request.params.name) {
        case 'launch_editor':
          return await this.handleLaunchEditor(request.params.arguments);
        case 'run_project':
          return await this.handleRunProject(request.params.arguments);
        case 'get_debug_output':
          return await this.handleGetDebugOutput();
        case 'stop_project':
          return await this.handleStopProject();
        case 'get_godot_version':
          return await this.handleGetGodotVersion();
        case 'list_projects':
          return await this.handleListProjects(request.params.arguments);
        case 'get_project_info':
          return await this.handleGetProjectInfo(request.params.arguments);
        case 'create_scene':
          return await this.handleCreateScene(request.params.arguments);
        case 'add_node':
          return await this.handleAddNode(request.params.arguments);
        case 'load_sprite':
          return await this.handleLoadSprite(request.params.arguments);
        case 'export_mesh_library':
          return await this.handleExportMeshLibrary(request.params.arguments);
        case 'save_scene':
          return await this.handleSaveScene(request.params.arguments);
        case 'get_uid':
          return await this.handleGetUid(request.params.arguments);
        case 'update_project_uids':
          return await this.handleUpdateProjectUids(request.params.arguments);
        case 'read_scene':
          return await this.handleReadScene(request.params.arguments);
        case 'read_script':
          return await this.handleReadScript(request.params.arguments);
        case 'write_script':
          return await this.handleWriteScript(request.params.arguments);
        case 'edit_script':
          return await this.handleEditScript(request.params.arguments);
        case 'run_and_verify':
          return await this.handleRunAndVerify(request.params.arguments);
        case 'validate_project':
          return await this.handleValidateProject(request.params.arguments);
        case 'tilemap_read':
          return await this.handleTilemapRead(request.params.arguments);
        case 'tilemap_set_cells':
          return await this.handleTilemapSetCells(request.params.arguments);
        case 'tilemap_fill_rect':
          return await this.handleTilemapFillRect(request.params.arguments);
        case 'tilemap_copy':
          return await this.handleTilemapCopy(request.params.arguments);
        case 'tilemap_paste':
          return await this.handleTilemapPaste(request.params.arguments);
        case 'batch_add_nodes':
          return await this.handleBatchAddNodes(request.params.arguments);
        case 'signal_list':
          return await this.handleSignalList(request.params.arguments);
        case 'signal_connect':
          return await this.handleSignalConnect(request.params.arguments);
        case 'signal_disconnect':
          return await this.handleSignalDisconnect(request.params.arguments);
        case 'signal_emit':
          return await this.handleSignalEmit(request.params.arguments);
        case 'set_node_properties':
          return await this.handleSetNodeProperties(request.params.arguments);
        case 'remove_node':
          return await this.handleRemoveNode(request.params.arguments);
        case 'instance_scene':
          return await this.handleInstanceScene(request.params.arguments);
        case 'load_audio':
          return await this.handleLoadAudio(request.params.arguments);
        case 'run_import':
          return await this.handleRunImport(request.params.arguments);
        case 'capture_screenshot':
          return await this.handleCaptureScreenshot(request.params.arguments);
        case 'check_scripts':
          return await this.handleCheckScripts(request.params.arguments);
        case 'rename_node':
          return await this.handleRenameNode(request.params.arguments);
        case 'move_node':
          return await this.handleMoveNode(request.params.arguments);
        case 'duplicate_node':
          return await this.handleDuplicateNode(request.params.arguments);
        case 'set_node_groups':
          return await this.handleSetNodeGroups(request.params.arguments);
        case 'read_resource':
          return await this.handleReadResource(request.params.arguments);
        case 'create_resource':
          return await this.handleCreateResource(request.params.arguments);
        case 'set_resource_properties':
          return await this.handleSetResourceProperties(request.params.arguments);
        case 'create_sprite_frames':
          return await this.handleCreateSpriteFrames(request.params.arguments);
        case 'move_asset':
          return await this.handleMoveAsset(request.params.arguments);
        case 'read_import_options':
          return await this.handleReadImportOptions(request.params.arguments);
        case 'set_import_options':
          return await this.handleSetImportOptions(request.params.arguments);
        default:
          throw new McpError(
            ErrorCode.MethodNotFound,
            `Unknown tool: ${request.params.name}`
          );
      }
    });
  }

  /**
   * Handle the launch_editor tool
   * @param args Tool arguments
   */
  private async handleLaunchEditor(args: any) {
    // Normalize parameters to camelCase
    args = this.normalizeParameters(args);
    
    if (!args.projectPath) {
      return this.createErrorResponse(
        'Project path is required',
        ['Provide a valid path to a Godot project directory']
      );
    }

    if (!this.validatePath(args.projectPath)) {
      return this.createErrorResponse(
        'Invalid project path',
        ['Provide a valid path without ".." or other potentially unsafe characters']
      );
    }

    try {
      // Ensure godotPath is set
      if (!this.godotPath) {
        await this.detectGodotPath();
        if (!this.godotPath) {
          return this.createErrorResponse(
            'Could not find a valid Godot executable path',
            [
              'Ensure Godot is installed correctly',
              'Set GODOT_PATH environment variable to specify the correct path',
            ]
          );
        }
      }

      // Check if the project directory exists and contains a project.godot file
      const projectFile = join(args.projectPath, 'project.godot');
      if (!existsSync(projectFile)) {
        return this.createErrorResponse(
          `Not a valid Godot project: ${args.projectPath}`,
          [
            'Ensure the path points to a directory containing a project.godot file',
            'Use list_projects to find valid Godot projects',
          ]
        );
      }

      this.logDebug(`Launching Godot editor for project: ${args.projectPath}`);
      const process = spawn(this.godotPath, ['-e', '--path', args.projectPath], {
        stdio: 'pipe',
      });

      process.on('error', (err: Error) => {
        console.error('Failed to start Godot editor:', err);
      });

      return {
        content: [
          {
            type: 'text',
            text: `Godot editor launched successfully for project at ${args.projectPath}.`,
          },
        ],
      };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      return this.createErrorResponse(
        `Failed to launch Godot editor: ${errorMessage}`,
        [
          'Ensure Godot is installed correctly',
          'Check if the GODOT_PATH environment variable is set correctly',
          'Verify the project path is accessible',
        ]
      );
    }
  }

  /**
   * Handle the run_project tool
   * @param args Tool arguments
   */
  private async handleRunProject(args: any) {
    // Normalize parameters to camelCase
    args = this.normalizeParameters(args);
    
    if (!args.projectPath) {
      return this.createErrorResponse(
        'Project path is required',
        ['Provide a valid path to a Godot project directory']
      );
    }

    if (!this.validatePath(args.projectPath)) {
      return this.createErrorResponse(
        'Invalid project path',
        ['Provide a valid path without ".." or other potentially unsafe characters']
      );
    }

    try {
      // Check if the project directory exists and contains a project.godot file
      const projectFile = join(args.projectPath, 'project.godot');
      if (!existsSync(projectFile)) {
        return this.createErrorResponse(
          `Not a valid Godot project: ${args.projectPath}`,
          [
            'Ensure the path points to a directory containing a project.godot file',
            'Use list_projects to find valid Godot projects',
          ]
        );
      }

      // Kill any existing process
      if (this.activeProcess) {
        this.logDebug('Killing existing Godot process before starting a new one');
        this.activeProcess.process.kill();
      }

      const cmdArgs = ['-d', '--path', args.projectPath];
      if (args.scene && this.validatePath(args.scene)) {
        this.logDebug(`Adding scene parameter: ${args.scene}`);
        cmdArgs.push(args.scene);
      }

      this.logDebug(`Running Godot project: ${args.projectPath}`);
      const process = spawn(this.godotPath!, cmdArgs, { stdio: 'pipe' });
      const output: string[] = [];
      const errors: string[] = [];

      process.stdout?.on('data', (data: Buffer) => {
        const lines = data.toString().split('\n');
        output.push(...lines);
        lines.forEach((line: string) => {
          if (line.trim()) this.logDebug(`[Godot stdout] ${line}`);
        });
      });

      process.stderr?.on('data', (data: Buffer) => {
        const lines = data.toString().split('\n');
        errors.push(...lines);
        lines.forEach((line: string) => {
          if (line.trim()) this.logDebug(`[Godot stderr] ${line}`);
        });
      });

      process.on('exit', (code: number | null) => {
        this.logDebug(`Godot process exited with code ${code}`);
        if (this.activeProcess && this.activeProcess.process === process) {
          this.activeProcess = null;
        }
      });

      process.on('error', (err: Error) => {
        console.error('Failed to start Godot process:', err);
        if (this.activeProcess && this.activeProcess.process === process) {
          this.activeProcess = null;
        }
      });

      this.activeProcess = { process, output, errors };

      return {
        content: [
          {
            type: 'text',
            text: `Godot project started in debug mode. Use get_debug_output to see output.`,
          },
        ],
      };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      return this.createErrorResponse(
        `Failed to run Godot project: ${errorMessage}`,
        [
          'Ensure Godot is installed correctly',
          'Check if the GODOT_PATH environment variable is set correctly',
          'Verify the project path is accessible',
        ]
      );
    }
  }

  /**
   * Handle the get_debug_output tool
   */
  private async handleGetDebugOutput() {
    if (!this.activeProcess) {
      return this.createErrorResponse(
        'No active Godot process.',
        [
          'Use run_project to start a Godot project first',
          'Check if the Godot process crashed unexpectedly',
        ]
      );
    }

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              output: this.activeProcess.output,
              errors: this.activeProcess.errors,
            },
            null,
            2
          ),
        },
      ],
    };
  }

  /**
   * Handle the stop_project tool
   */
  private async handleStopProject() {
    if (!this.activeProcess) {
      return this.createErrorResponse(
        'No active Godot process to stop.',
        [
          'Use run_project to start a Godot project first',
          'The process may have already terminated',
        ]
      );
    }

    this.logDebug('Stopping active Godot process');
    this.activeProcess.process.kill();
    const output = this.activeProcess.output;
    const errors = this.activeProcess.errors;
    this.activeProcess = null;

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              message: 'Godot project stopped',
              finalOutput: output,
              finalErrors: errors,
            },
            null,
            2
          ),
        },
      ],
    };
  }

  /**
   * Handle the get_godot_version tool
   */
  private async handleGetGodotVersion() {
    try {
      // Ensure godotPath is set
      if (!this.godotPath) {
        await this.detectGodotPath();
        if (!this.godotPath) {
          return this.createErrorResponse(
            'Could not find a valid Godot executable path',
            [
              'Ensure Godot is installed correctly',
              'Set GODOT_PATH environment variable to specify the correct path',
            ]
          );
        }
      }

      this.logDebug('Getting Godot version');
      const { stdout } = await execFileAsync(this.godotPath!, ['--version']);
      return {
        content: [
          {
            type: 'text',
            text: stdout.trim(),
          },
        ],
      };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      return this.createErrorResponse(
        `Failed to get Godot version: ${errorMessage}`,
        [
          'Ensure Godot is installed correctly',
          'Check if the GODOT_PATH environment variable is set correctly',
        ]
      );
    }
  }

  /**
   * Handle the list_projects tool
   */
  private async handleListProjects(args: any) {
    // Normalize parameters to camelCase
    args = this.normalizeParameters(args);
    
    if (!args.directory) {
      return this.createErrorResponse(
        'Directory is required',
        ['Provide a valid directory path to search for Godot projects']
      );
    }

    if (!this.validatePath(args.directory)) {
      return this.createErrorResponse(
        'Invalid directory path',
        ['Provide a valid path without ".." or other potentially unsafe characters']
      );
    }

    try {
      this.logDebug(`Listing Godot projects in directory: ${args.directory}`);
      if (!existsSync(args.directory)) {
        return this.createErrorResponse(
          `Directory does not exist: ${args.directory}`,
          ['Provide a valid directory path that exists on the system']
        );
      }

      const recursive = args.recursive === true;
      const projects = this.findGodotProjects(args.directory, recursive);

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(projects, null, 2),
          },
        ],
      };
    } catch (error: any) {
      return this.createErrorResponse(
        `Failed to list projects: ${error?.message || 'Unknown error'}`,
        [
          'Ensure the directory exists and is accessible',
          'Check if you have permission to read the directory',
        ]
      );
    }
  }

  /**
   * Get the structure of a Godot project asynchronously by counting files recursively
   * @param projectPath Path to the Godot project
   * @returns Promise resolving to an object with counts of scenes, scripts, assets, and other files
   */
  private getProjectStructureAsync(projectPath: string): Promise<any> {
    return new Promise((resolve) => {
      try {
        const structure = {
          scenes: 0,
          scripts: 0,
          assets: 0,
          other: 0,
        };

        const scanDirectory = (currentPath: string) => {
          const entries = readdirSync(currentPath, { withFileTypes: true });
          
          for (const entry of entries) {
            const entryPath = join(currentPath, entry.name);
            
            // Skip hidden files and directories
            if (entry.name.startsWith('.')) {
              continue;
            }
            
            if (entry.isDirectory()) {
              // Recursively scan subdirectories
              scanDirectory(entryPath);
            } else if (entry.isFile()) {
              // Count file by extension
              const ext = entry.name.split('.').pop()?.toLowerCase();
              
              if (ext === 'tscn') {
                structure.scenes++;
              } else if (ext === 'gd' || ext === 'gdscript' || ext === 'cs') {
                structure.scripts++;
              } else if (['png', 'jpg', 'jpeg', 'webp', 'svg', 'ttf', 'wav', 'mp3', 'ogg'].includes(ext || '')) {
                structure.assets++;
              } else {
                structure.other++;
              }
            }
          }
        };
        
        // Start scanning from the project root
        scanDirectory(projectPath);
        resolve(structure);
      } catch (error) {
        this.logDebug(`Error getting project structure asynchronously: ${error}`);
        resolve({ 
          error: 'Failed to get project structure',
          scenes: 0,
          scripts: 0,
          assets: 0,
          other: 0
        });
      }
    });
  }

  /**
   * Handle the get_project_info tool
   */
  private async handleGetProjectInfo(args: any) {
    // Normalize parameters to camelCase
    args = this.normalizeParameters(args);
    
    if (!args.projectPath) {
      return this.createErrorResponse(
        'Project path is required',
        ['Provide a valid path to a Godot project directory']
      );
    }
  
    if (!this.validatePath(args.projectPath)) {
      return this.createErrorResponse(
        'Invalid project path',
        ['Provide a valid path without ".." or other potentially unsafe characters']
      );
    }
  
    try {
      // Ensure godotPath is set
      if (!this.godotPath) {
        await this.detectGodotPath();
        if (!this.godotPath) {
          return this.createErrorResponse(
            'Could not find a valid Godot executable path',
            [
              'Ensure Godot is installed correctly',
              'Set GODOT_PATH environment variable to specify the correct path',
            ]
          );
        }
      }
  
      // Check if the project directory exists and contains a project.godot file
      const projectFile = join(args.projectPath, 'project.godot');
      if (!existsSync(projectFile)) {
        return this.createErrorResponse(
          `Not a valid Godot project: ${args.projectPath}`,
          [
            'Ensure the path points to a directory containing a project.godot file',
            'Use list_projects to find valid Godot projects',
          ]
        );
      }
  
      this.logDebug(`Getting project info for: ${args.projectPath}`);
  
      // Get Godot version
      const execOptions = { timeout: 10000 }; // 10 second timeout
      const { stdout } = await execFileAsync(this.godotPath!, ['--version'], execOptions);
  
      // Get project structure using the recursive method
      const projectStructure = await this.getProjectStructureAsync(args.projectPath);
  
      // Extract project name from project.godot file
      let projectName = basename(args.projectPath);
      try {
        const fs = require('fs');
        const projectFileContent = fs.readFileSync(projectFile, 'utf8');
        const configNameMatch = projectFileContent.match(/config\/name="([^"]+)"/);
        if (configNameMatch && configNameMatch[1]) {
          projectName = configNameMatch[1];
          this.logDebug(`Found project name in config: ${projectName}`);
        }
      } catch (error) {
        this.logDebug(`Error reading project file: ${error}`);
        // Continue with default project name if extraction fails
      }
  
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                name: projectName,
                path: args.projectPath,
                godotVersion: stdout.trim(),
                structure: projectStructure,
              },
              null,
              2
            ),
          },
        ],
      };
    } catch (error: any) {
      return this.createErrorResponse(
        `Failed to get project info: ${error?.message || 'Unknown error'}`,
        [
          'Ensure Godot is installed correctly',
          'Check if the GODOT_PATH environment variable is set correctly',
          'Verify the project path is accessible',
        ]
      );
    }
  }

  /**
   * Handle the create_scene tool
   */
  private async handleCreateScene(args: any) {
    // Normalize parameters to camelCase
    args = this.normalizeParameters(args);
    
    if (!args.projectPath || !args.scenePath) {
      return this.createErrorResponse(
        'Project path and scene path are required',
        ['Provide valid paths for both the project and the scene']
      );
    }

    if (!this.validatePath(args.projectPath) || !this.validatePath(args.scenePath)) {
      return this.createErrorResponse(
        'Invalid path',
        ['Provide valid paths without ".." or other potentially unsafe characters']
      );
    }

    const rootNodeType = args.rootNodeType || 'Node2D';
    if (!this.validateClassName(rootNodeType)) {
      return this.createErrorResponse(
        'Invalid rootNodeType',
        ['rootNodeType must be a built-in Godot class name (no paths, no file extensions)']
      );
    }

    try {
      // Check if the project directory exists and contains a project.godot file
      const projectFile = join(args.projectPath, 'project.godot');
      if (!existsSync(projectFile)) {
        return this.createErrorResponse(
          `Not a valid Godot project: ${args.projectPath}`,
          [
            'Ensure the path points to a directory containing a project.godot file',
            'Use list_projects to find valid Godot projects',
          ]
        );
      }

      // Prepare parameters for the operation (already in camelCase)
      const params = {
        scenePath: args.scenePath,
        rootNodeType,
      };

      // Execute the operation
      const { stdout, stderr } = await this.executeOperation('create_scene', params, args.projectPath);

      if (stderr && stderr.includes('Failed to')) {
        return this.createErrorResponse(
          `Failed to create scene: ${stderr}`,
          [
            'Check if the root node type is valid',
            'Ensure you have write permissions to the scene path',
            'Verify the scene path is valid',
          ]
        );
      }

      return {
        content: [
          {
            type: 'text',
            text: `Scene created successfully at: ${args.scenePath}\n\nOutput: ${stdout}`,
          },
        ],
      };
    } catch (error: any) {
      return this.createErrorResponse(
        `Failed to create scene: ${error?.message || 'Unknown error'}`,
        [
          'Ensure Godot is installed correctly',
          'Check if the GODOT_PATH environment variable is set correctly',
          'Verify the project path is accessible',
        ]
      );
    }
  }

  /**
   * Handle the add_node tool
   */
  private async handleAddNode(args: any) {
    // Normalize parameters to camelCase
    args = this.normalizeParameters(args);
    
    if (!args.projectPath || !args.scenePath || !args.nodeType || !args.nodeName) {
      return this.createErrorResponse(
        'Missing required parameters',
        ['Provide projectPath, scenePath, nodeType, and nodeName']
      );
    }

    if (!this.validatePath(args.projectPath) || !this.validatePath(args.scenePath)) {
      return this.createErrorResponse(
        'Invalid path',
        ['Provide valid paths without ".." or other potentially unsafe characters']
      );
    }

    if (!this.validateClassName(args.nodeType)) {
      return this.createErrorResponse(
        'Invalid nodeType',
        ['nodeType must be a built-in Godot class name (no paths, no file extensions)']
      );
    }

    try {
      // Check if the project directory exists and contains a project.godot file
      const projectFile = join(args.projectPath, 'project.godot');
      if (!existsSync(projectFile)) {
        return this.createErrorResponse(
          `Not a valid Godot project: ${args.projectPath}`,
          [
            'Ensure the path points to a directory containing a project.godot file',
            'Use list_projects to find valid Godot projects',
          ]
        );
      }

      // Check if the scene file exists
      const scenePath = join(args.projectPath, args.scenePath);
      if (!existsSync(scenePath)) {
        return this.createErrorResponse(
          `Scene file does not exist: ${args.scenePath}`,
          [
            'Ensure the scene path is correct',
            'Use create_scene to create a new scene first',
          ]
        );
      }

      // Prepare parameters for the operation (already in camelCase)
      const params: any = {
        scenePath: args.scenePath,
        nodeType: args.nodeType,
        nodeName: args.nodeName,
      };

      // Add optional parameters
      if (args.parentNodePath) {
        params.parentNodePath = args.parentNodePath;
      }

      if (args.properties) {
        params.properties = args.properties;
      }

      // Execute the operation
      const { stdout, stderr } = await this.executeOperation('add_node', params, args.projectPath);

      if (stderr && stderr.includes('Failed to')) {
        return this.createErrorResponse(
          `Failed to add node: ${stderr}`,
          [
            'Check if the node type is valid',
            'Ensure the parent node path exists',
            'Verify the scene file is valid',
          ]
        );
      }

      return {
        content: [
          {
            type: 'text',
            text: `Node '${args.nodeName}' of type '${args.nodeType}' added successfully to '${args.scenePath}'.\n\nOutput: ${stdout}`,
          },
        ],
      };
    } catch (error: any) {
      return this.createErrorResponse(
        `Failed to add node: ${error?.message || 'Unknown error'}`,
        [
          'Ensure Godot is installed correctly',
          'Check if the GODOT_PATH environment variable is set correctly',
          'Verify the project path is accessible',
        ]
      );
    }
  }

  /**
   * Handle the load_sprite tool
   */
  private async handleLoadSprite(args: any) {
    // Normalize parameters to camelCase
    args = this.normalizeParameters(args);
    
    if (!args.projectPath || !args.scenePath || !args.nodePath || !args.texturePath) {
      return this.createErrorResponse(
        'Missing required parameters',
        ['Provide projectPath, scenePath, nodePath, and texturePath']
      );
    }

    if (
      !this.validatePath(args.projectPath) ||
      !this.validatePath(args.scenePath) ||
      !this.validatePath(args.nodePath) ||
      !this.validatePath(args.texturePath)
    ) {
      return this.createErrorResponse(
        'Invalid path',
        ['Provide valid paths without ".." or other potentially unsafe characters']
      );
    }

    try {
      // Check if the project directory exists and contains a project.godot file
      const projectFile = join(args.projectPath, 'project.godot');
      if (!existsSync(projectFile)) {
        return this.createErrorResponse(
          `Not a valid Godot project: ${args.projectPath}`,
          [
            'Ensure the path points to a directory containing a project.godot file',
            'Use list_projects to find valid Godot projects',
          ]
        );
      }

      // Check if the scene file exists
      const scenePath = join(args.projectPath, args.scenePath);
      if (!existsSync(scenePath)) {
        return this.createErrorResponse(
          `Scene file does not exist: ${args.scenePath}`,
          [
            'Ensure the scene path is correct',
            'Use create_scene to create a new scene first',
          ]
        );
      }

      // Check if the texture file exists
      const texturePath = join(args.projectPath, args.texturePath);
      if (!existsSync(texturePath)) {
        return this.createErrorResponse(
          `Texture file does not exist: ${args.texturePath}`,
          [
            'Ensure the texture path is correct',
            'Upload or create the texture file first',
          ]
        );
      }

      // Prepare parameters for the operation (already in camelCase)
      const params = {
        scenePath: args.scenePath,
        nodePath: args.nodePath,
        texturePath: args.texturePath,
      };

      // Execute the operation
      const { stdout, stderr } = await this.executeOperation('load_sprite', params, args.projectPath);

      if (stderr && stderr.includes('Failed to')) {
        return this.createErrorResponse(
          `Failed to load sprite: ${stderr}`,
          [
            'Check if the node path is correct',
            'Ensure the node is a Sprite2D, Sprite3D, or TextureRect',
            'Verify the texture file is a valid image format',
          ]
        );
      }

      return {
        content: [
          {
            type: 'text',
            text: `Sprite loaded successfully with texture: ${args.texturePath}\n\nOutput: ${stdout}`,
          },
        ],
      };
    } catch (error: any) {
      return this.createErrorResponse(
        `Failed to load sprite: ${error?.message || 'Unknown error'}`,
        [
          'Ensure Godot is installed correctly',
          'Check if the GODOT_PATH environment variable is set correctly',
          'Verify the project path is accessible',
        ]
      );
    }
  }

  /**
   * Handle the export_mesh_library tool
   */
  private async handleExportMeshLibrary(args: any) {
    // Normalize parameters to camelCase
    args = this.normalizeParameters(args);
    
    if (!args.projectPath || !args.scenePath || !args.outputPath) {
      return this.createErrorResponse(
        'Missing required parameters',
        ['Provide projectPath, scenePath, and outputPath']
      );
    }

    if (
      !this.validatePath(args.projectPath) ||
      !this.validatePath(args.scenePath) ||
      !this.validatePath(args.outputPath)
    ) {
      return this.createErrorResponse(
        'Invalid path',
        ['Provide valid paths without ".." or other potentially unsafe characters']
      );
    }

    try {
      // Check if the project directory exists and contains a project.godot file
      const projectFile = join(args.projectPath, 'project.godot');
      if (!existsSync(projectFile)) {
        return this.createErrorResponse(
          `Not a valid Godot project: ${args.projectPath}`,
          [
            'Ensure the path points to a directory containing a project.godot file',
            'Use list_projects to find valid Godot projects',
          ]
        );
      }

      // Check if the scene file exists
      const scenePath = join(args.projectPath, args.scenePath);
      if (!existsSync(scenePath)) {
        return this.createErrorResponse(
          `Scene file does not exist: ${args.scenePath}`,
          [
            'Ensure the scene path is correct',
            'Use create_scene to create a new scene first',
          ]
        );
      }

      // Prepare parameters for the operation (already in camelCase)
      const params: any = {
        scenePath: args.scenePath,
        outputPath: args.outputPath,
      };

      // Add optional parameters
      if (args.meshItemNames && Array.isArray(args.meshItemNames)) {
        params.meshItemNames = args.meshItemNames;
      }

      // Execute the operation
      const { stdout, stderr } = await this.executeOperation('export_mesh_library', params, args.projectPath);

      if (stderr && stderr.includes('Failed to')) {
        return this.createErrorResponse(
          `Failed to export mesh library: ${stderr}`,
          [
            'Check if the scene contains valid 3D meshes',
            'Ensure the output path is valid',
            'Verify the scene file is valid',
          ]
        );
      }

      return {
        content: [
          {
            type: 'text',
            text: `MeshLibrary exported successfully to: ${args.outputPath}\n\nOutput: ${stdout}`,
          },
        ],
      };
    } catch (error: any) {
      return this.createErrorResponse(
        `Failed to export mesh library: ${error?.message || 'Unknown error'}`,
        [
          'Ensure Godot is installed correctly',
          'Check if the GODOT_PATH environment variable is set correctly',
          'Verify the project path is accessible',
        ]
      );
    }
  }

  /**
   * Handle the save_scene tool
   */
  private async handleSaveScene(args: any) {
    // Normalize parameters to camelCase
    args = this.normalizeParameters(args);
    
    if (!args.projectPath || !args.scenePath) {
      return this.createErrorResponse(
        'Missing required parameters',
        ['Provide projectPath and scenePath']
      );
    }

    if (!this.validatePath(args.projectPath) || !this.validatePath(args.scenePath)) {
      return this.createErrorResponse(
        'Invalid path',
        ['Provide valid paths without ".." or other potentially unsafe characters']
      );
    }

    // If newPath is provided, validate it
    if (args.newPath && !this.validatePath(args.newPath)) {
      return this.createErrorResponse(
        'Invalid new path',
        ['Provide a valid new path without ".." or other potentially unsafe characters']
      );
    }

    try {
      // Check if the project directory exists and contains a project.godot file
      const projectFile = join(args.projectPath, 'project.godot');
      if (!existsSync(projectFile)) {
        return this.createErrorResponse(
          `Not a valid Godot project: ${args.projectPath}`,
          [
            'Ensure the path points to a directory containing a project.godot file',
            'Use list_projects to find valid Godot projects',
          ]
        );
      }

      // Check if the scene file exists
      const scenePath = join(args.projectPath, args.scenePath);
      if (!existsSync(scenePath)) {
        return this.createErrorResponse(
          `Scene file does not exist: ${args.scenePath}`,
          [
            'Ensure the scene path is correct',
            'Use create_scene to create a new scene first',
          ]
        );
      }

      // Prepare parameters for the operation (already in camelCase)
      const params: any = {
        scenePath: args.scenePath,
      };

      // Add optional parameters
      if (args.newPath) {
        params.newPath = args.newPath;
      }

      // Execute the operation
      const { stdout, stderr } = await this.executeOperation('save_scene', params, args.projectPath);

      if (stderr && stderr.includes('Failed to')) {
        return this.createErrorResponse(
          `Failed to save scene: ${stderr}`,
          [
            'Check if the scene file is valid',
            'Ensure you have write permissions to the output path',
            'Verify the scene can be properly packed',
          ]
        );
      }

      const savePath = args.newPath || args.scenePath;
      return {
        content: [
          {
            type: 'text',
            text: `Scene saved successfully to: ${savePath}\n\nOutput: ${stdout}`,
          },
        ],
      };
    } catch (error: any) {
      return this.createErrorResponse(
        `Failed to save scene: ${error?.message || 'Unknown error'}`,
        [
          'Ensure Godot is installed correctly',
          'Check if the GODOT_PATH environment variable is set correctly',
          'Verify the project path is accessible',
        ]
      );
    }
  }

  /**
   * Handle the get_uid tool
   */
  private async handleGetUid(args: any) {
    // Normalize parameters to camelCase
    args = this.normalizeParameters(args);
    
    if (!args.projectPath || !args.filePath) {
      return this.createErrorResponse(
        'Missing required parameters',
        ['Provide projectPath and filePath']
      );
    }

    if (!this.validatePath(args.projectPath) || !this.validatePath(args.filePath)) {
      return this.createErrorResponse(
        'Invalid path',
        ['Provide valid paths without ".." or other potentially unsafe characters']
      );
    }

    try {
      // Ensure godotPath is set
      if (!this.godotPath) {
        await this.detectGodotPath();
        if (!this.godotPath) {
          return this.createErrorResponse(
            'Could not find a valid Godot executable path',
            [
              'Ensure Godot is installed correctly',
              'Set GODOT_PATH environment variable to specify the correct path',
            ]
          );
        }
      }

      // Check if the project directory exists and contains a project.godot file
      const projectFile = join(args.projectPath, 'project.godot');
      if (!existsSync(projectFile)) {
        return this.createErrorResponse(
          `Not a valid Godot project: ${args.projectPath}`,
          [
            'Ensure the path points to a directory containing a project.godot file',
            'Use list_projects to find valid Godot projects',
          ]
        );
      }

      // Check if the file exists
      const filePath = join(args.projectPath, args.filePath);
      if (!existsSync(filePath)) {
        return this.createErrorResponse(
          `File does not exist: ${args.filePath}`,
          ['Ensure the file path is correct']
        );
      }

      // Get Godot version to check if UIDs are supported
      const { stdout: versionOutput } = await execFileAsync(this.godotPath!, ['--version']);
      const version = versionOutput.trim();

      if (!this.isGodot44OrLater(version)) {
        return this.createErrorResponse(
          `UIDs are only supported in Godot 4.4 or later. Current version: ${version}`,
          [
            'Upgrade to Godot 4.4 or later to use UIDs',
            'Use resource paths instead of UIDs for this version of Godot',
          ]
        );
      }

      // Prepare parameters for the operation (already in camelCase)
      const params = {
        filePath: args.filePath,
      };

      // Execute the operation
      const { stdout, stderr } = await this.executeOperation('get_uid', params, args.projectPath);

      if (stderr && stderr.includes('Failed to')) {
        return this.createErrorResponse(
          `Failed to get UID: ${stderr}`,
          [
            'Check if the file is a valid Godot resource',
            'Ensure the file path is correct',
          ]
        );
      }

      return {
        content: [
          {
            type: 'text',
            text: `UID for ${args.filePath}: ${stdout.trim()}`,
          },
        ],
      };
    } catch (error: any) {
      return this.createErrorResponse(
        `Failed to get UID: ${error?.message || 'Unknown error'}`,
        [
          'Ensure Godot is installed correctly',
          'Check if the GODOT_PATH environment variable is set correctly',
          'Verify the project path is accessible',
        ]
      );
    }
  }

  /**
   * Handle the update_project_uids tool
   */
  private async handleUpdateProjectUids(args: any) {
    // Normalize parameters to camelCase
    args = this.normalizeParameters(args);
    
    if (!args.projectPath) {
      return this.createErrorResponse(
        'Project path is required',
        ['Provide a valid path to a Godot project directory']
      );
    }

    if (!this.validatePath(args.projectPath)) {
      return this.createErrorResponse(
        'Invalid project path',
        ['Provide a valid path without ".." or other potentially unsafe characters']
      );
    }

    try {
      // Ensure godotPath is set
      if (!this.godotPath) {
        await this.detectGodotPath();
        if (!this.godotPath) {
          return this.createErrorResponse(
            'Could not find a valid Godot executable path',
            [
              'Ensure Godot is installed correctly',
              'Set GODOT_PATH environment variable to specify the correct path',
            ]
          );
        }
      }

      // Check if the project directory exists and contains a project.godot file
      const projectFile = join(args.projectPath, 'project.godot');
      if (!existsSync(projectFile)) {
        return this.createErrorResponse(
          `Not a valid Godot project: ${args.projectPath}`,
          [
            'Ensure the path points to a directory containing a project.godot file',
            'Use list_projects to find valid Godot projects',
          ]
        );
      }

      // Get Godot version to check if UIDs are supported
      const { stdout: versionOutput } = await execFileAsync(this.godotPath!, ['--version']);
      const version = versionOutput.trim();

      if (!this.isGodot44OrLater(version)) {
        return this.createErrorResponse(
          `UIDs are only supported in Godot 4.4 or later. Current version: ${version}`,
          [
            'Upgrade to Godot 4.4 or later to use UIDs',
            'Use resource paths instead of UIDs for this version of Godot',
          ]
        );
      }

      // Prepare parameters for the operation (already in camelCase)
      const params = {
        projectPath: args.projectPath,
      };

      // Execute the operation
      const { stdout, stderr } = await this.executeOperation('resave_resources', params, args.projectPath);

      if (stderr && stderr.includes('Failed to')) {
        return this.createErrorResponse(
          `Failed to update project UIDs: ${stderr}`,
          [
            'Check if the project is valid',
            'Ensure you have write permissions to the project directory',
          ]
        );
      }

      return {
        content: [
          {
            type: 'text',
            text: `Project UIDs updated successfully.\n\nOutput: ${stdout}`,
          },
        ],
      };
    } catch (error: any) {
      return this.createErrorResponse(
        `Failed to update project UIDs: ${error?.message || 'Unknown error'}`,
        [
          'Ensure Godot is installed correctly',
          'Check if the GODOT_PATH environment variable is set correctly',
          'Verify the project path is accessible',
        ]
      );
    }
  }

  // ============================================================
  // Fork additions: shared helpers for the read/write/verify tools
  // ============================================================

  /**
   * Create a success response whose text content is a JSON object
   */
  private createJsonResponse(data: any): any {
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(data, null, 2),
        },
      ],
    };
  }

  /**
   * Extract the structured GODOT_MCP_RESULT line printed by godot_operations.gd
   */
  private parseOperationResult(stdout: string): any | null {
    for (const line of stdout.split('\n')) {
      if (line.startsWith('GODOT_MCP_RESULT:')) {
        try {
          return JSON.parse(line.slice('GODOT_MCP_RESULT:'.length));
        } catch {
          return null;
        }
      }
    }
    return null;
  }

  /**
   * Execute a Godot operation that reports through GODOT_MCP_RESULT and
   * convert its output into an MCP response
   */
  private async runStructuredOperation(
    operation: string,
    params: OperationParams,
    projectPath: string,
    possibleSolutions: string[] = []
  ): Promise<any> {
    try {
      const { stdout, stderr } = await this.executeOperation(operation, params, projectPath);
      const result = this.parseOperationResult(stdout);
      if (!result) {
        return this.createErrorResponse(
          `Operation ${operation} returned no result.\nstdout: ${stdout}\nstderr: ${stderr}`,
          possibleSolutions
        );
      }
      if (result.success === false) {
        const message = result.error
          || (Array.isArray(result.errors) ? result.errors.join('; ') : 'Unknown error');
        return this.createErrorResponse(`${operation} failed: ${message}`, possibleSolutions);
      }
      return this.createJsonResponse(result);
    } catch (error: any) {
      return this.createErrorResponse(
        `Failed to execute ${operation}: ${error?.message || 'Unknown error'}`,
        [
          'Ensure Godot is installed correctly',
          'Check if the GODOT_PATH environment variable is set correctly',
        ]
      );
    }
  }

  /**
   * Validate common preconditions for project-scoped tools: the listed
   * parameters are present and traversal-safe, and projectPath contains a
   * project.godot file. Returns an error response, or null if all checks pass.
   */
  private validateProjectArgs(args: any, requiredKeys: string[]): any | null {
    for (const key of requiredKeys) {
      if (args[key] === undefined || args[key] === null || args[key] === '') {
        return this.createErrorResponse(
          `Missing required parameter: ${key}`,
          [`Provide ${requiredKeys.join(', ')}`]
        );
      }
      if (typeof args[key] === 'string' && !this.validatePath(args[key])) {
        return this.createErrorResponse(
          `Invalid path in parameter: ${key}`,
          ['Provide valid paths without ".." or other potentially unsafe characters']
        );
      }
    }
    const projectFile = join(args.projectPath, 'project.godot');
    if (!existsSync(projectFile)) {
      return this.createErrorResponse(
        `Not a valid Godot project: ${args.projectPath}`,
        [
          'Ensure the path points to a directory containing a project.godot file',
          'Use list_projects to find valid Godot projects',
        ]
      );
    }
    return null;
  }

  /**
   * Resolve a project-relative or res:// path to absolute and res:// forms
   */
  private resolveProjectFile(projectPath: string, filePath: string): { abs: string; res: string } {
    const rel = filePath.startsWith('res://') ? filePath.slice('res://'.length) : filePath;
    return { abs: join(projectPath, rel), res: `res://${rel}` };
  }

  /**
   * Validate a [x, y, width, height] region parameter
   */
  private validateRegion(region: any, required: boolean): any | null {
    if (region === undefined || region === null) {
      return required
        ? this.createErrorResponse('Missing required parameter: region', ['Pass region as [x, y, width, height] in cell coordinates'])
        : null;
    }
    if (
      !Array.isArray(region) ||
      region.length !== 4 ||
      region.some((v: any) => !Number.isFinite(Number(v))) ||
      Number(region[2]) < 1 ||
      Number(region[3]) < 1
    ) {
      return this.createErrorResponse(
        'Invalid region: expected [x, y, width, height] with positive width and height'
      );
    }
    return null;
  }

  /**
   * Extract lightweight metadata from GDScript source
   */
  private extractScriptMetadata(content: string): any {
    const classNameMatch = content.match(/^class_name\s+([A-Za-z_][A-Za-z0-9_]*)/m);
    const extendsMatch = content.match(/^extends\s+([^\s#]+)/m);
    const collect = (regex: RegExp): string[] => {
      const names: string[] = [];
      let match: RegExpExecArray | null;
      while ((match = regex.exec(content)) !== null) {
        names.push(match[1]);
      }
      return names;
    };
    return {
      className: classNameMatch ? classNameMatch[1] : null,
      extends: extendsMatch ? extendsMatch[1] : null,
      signals: collect(/^signal\s+([A-Za-z_][A-Za-z0-9_]*)/gm),
      functions: collect(/^(?:static\s+)?func\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/gm),
      exportedVars: collect(/^@export[^\n]*?\bvar\s+([A-Za-z_][A-Za-z0-9_]*)/gm),
    };
  }

  /**
   * Classify raw Godot output into errors, warnings, and prints.
   * "at: ..." continuation lines are attached to the preceding error/warning.
   */
  private classifyGodotOutput(stdout: string, stderr: string): {
    errors: Array<{ message: string; location?: string }>;
    warnings: Array<{ message: string; location?: string }>;
    prints: string[];
    shutdownNotes: Array<{ message: string; location?: string }>;
  } {
    const errors: Array<{ message: string; location?: string }> = [];
    const warnings: Array<{ message: string; location?: string }> = [];
    const prints: string[] = [];
    const shutdownNotes: Array<{ message: string; location?: string }> = [];
    let last: { message: string; location?: string } | null = null;

    // Leak reports at exit are expected when a running game is force-quit
    // (--quit-after or timeout kill), e.g. an autoplaying audio stream still
    // in use. Real problems, if any, will also show up as ordinary errors.
    const isShutdownNoise = (line: string): boolean =>
      /(resources still in use at exit|ObjectDB instances (were )?leaked)/.test(line);

    // Import progress bars print ANSI color codes; strip them so classified
    // output (and any diff/log a human reads) isn't full of escape sequences
    const stripAnsi = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, '');

    for (const raw of [...stdout.split('\n'), ...stderr.split('\n')]) {
      const line = stripAnsi(raw.replace(/\r$/, ''));
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }
      if (/^at:\s/.test(trimmed) && last) {
        last.location = trimmed.replace(/^at:\s*/, '');
        last = null;
        continue;
      }
      if (/^(SCRIPT ERROR:|ERROR:|USER ERROR:|WARNING:|USER WARNING:)/.test(trimmed)) {
        last = { message: trimmed };
        if (isShutdownNoise(trimmed)) {
          shutdownNotes.push(last);
        } else if (/^(SCRIPT ERROR:|ERROR:|USER ERROR:)/.test(trimmed)) {
          errors.push(last);
        } else {
          warnings.push(last);
        }
        continue;
      }
      prints.push(line);
    }

    return { errors, warnings, prints, shutdownNotes };
  }

  /**
   * Recursively collect project files as res://-relative paths (forward slashes).
   * Hidden directories (.godot, .git, ...) are skipped.
   */
  private walkProjectFiles(dir: string, base: string, out: string[]): void {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.')) {
        continue;
      }
      const full = join(dir, entry.name);
      const rel = base ? `${base}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        this.walkProjectFiles(full, rel, out);
      } else if (entry.isFile()) {
        out.push(rel);
      }
    }
  }

  // ============================================================
  // Fork additions: Phase 1 - read/write loop
  // ============================================================

  /**
   * Handle the read_scene tool
   */
  private async handleReadScene(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateProjectArgs(args, ['projectPath', 'scenePath']);
    if (invalid) {
      return invalid;
    }

    const scene = this.resolveProjectFile(args.projectPath, args.scenePath);
    if (!existsSync(scene.abs)) {
      return this.createErrorResponse(
        `Scene file does not exist: ${args.scenePath}`,
        [
          'Ensure the scene path is correct',
          'Use create_scene to create a new scene first',
        ]
      );
    }

    return await this.runStructuredOperation(
      'read_scene',
      { scenePath: args.scenePath },
      args.projectPath,
      ['Ensure the scene file is a valid .tscn that loads in the editor']
    );
  }

  /**
   * Handle the read_script tool
   */
  private async handleReadScript(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateProjectArgs(args, ['projectPath', 'scriptPath']);
    if (invalid) {
      return invalid;
    }

    const script = this.resolveProjectFile(args.projectPath, args.scriptPath);
    if (!existsSync(script.abs)) {
      return this.createErrorResponse(
        `Script file does not exist: ${args.scriptPath}`,
        [
          'Ensure the script path is correct',
          'Use write_script to create a new script',
        ]
      );
    }

    try {
      const content = readFileSync(script.abs, 'utf8');
      return this.createJsonResponse({
        path: script.res,
        lines: content.split('\n').length,
        metadata: this.extractScriptMetadata(content),
        content,
      });
    } catch (error: any) {
      return this.createErrorResponse(
        `Failed to read script: ${error?.message || 'Unknown error'}`,
        ['Check if you have permission to read the file']
      );
    }
  }

  /**
   * Handle the write_script tool
   */
  private async handleWriteScript(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateProjectArgs(args, ['projectPath', 'scriptPath']);
    if (invalid) {
      return invalid;
    }

    if (typeof args.content !== 'string') {
      return this.createErrorResponse(
        'Missing required parameter: content',
        ['Provide the full script source as a string']
      );
    }

    const script = this.resolveProjectFile(args.projectPath, args.scriptPath);
    const exists = existsSync(script.abs);
    if (exists && args.confirmOverwrite !== true) {
      let existingLines = 0;
      try {
        existingLines = readFileSync(script.abs, 'utf8').split('\n').length;
      } catch {
        // Size is informational only; the refusal below stands either way
      }
      return this.createErrorResponse(
        `Script already exists: ${script.res} (${existingLines} lines). Overwriting requires confirmation.`,
        [
          'Pass confirmOverwrite: true to replace the existing file',
          'Use read_script first to inspect the current content',
          'Use edit_script for targeted changes instead of a full overwrite',
        ]
      );
    }

    try {
      mkdirSync(dirname(script.abs), { recursive: true });
      writeFileSync(script.abs, args.content, 'utf8');
      return this.createJsonResponse({
        path: script.res,
        action: exists ? 'overwritten' : 'created',
        lines: args.content.split('\n').length,
      });
    } catch (error: any) {
      return this.createErrorResponse(
        `Failed to write script: ${error?.message || 'Unknown error'}`,
        ['Check if you have write permission to the project directory']
      );
    }
  }

  /**
   * Handle the edit_script tool
   */
  private async handleEditScript(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateProjectArgs(args, ['projectPath', 'scriptPath']);
    if (invalid) {
      return invalid;
    }

    const lineStart = Number(args.lineStart);
    const lineEnd = Number(args.lineEnd);
    if (!Number.isInteger(lineStart) || !Number.isInteger(lineEnd)) {
      return this.createErrorResponse(
        'lineStart and lineEnd must be integers (1-based, inclusive)',
        ['For pure insertion before lineStart, pass lineEnd = lineStart - 1']
      );
    }
    if (typeof args.newText !== 'string') {
      return this.createErrorResponse(
        'Missing required parameter: newText',
        ['Pass the replacement text; an empty string deletes the line range']
      );
    }

    const script = this.resolveProjectFile(args.projectPath, args.scriptPath);
    if (!existsSync(script.abs)) {
      return this.createErrorResponse(
        `Script file does not exist: ${args.scriptPath}`,
        ['Use write_script to create new files']
      );
    }

    try {
      const original = readFileSync(script.abs, 'utf8');
      const lines = original.split('\n');
      if (lineStart < 1 || lineStart > lines.length + 1 || lineEnd < lineStart - 1 || lineEnd > lines.length) {
        return this.createErrorResponse(
          `Line range ${lineStart}-${lineEnd} is out of bounds (file has ${lines.length} lines)`,
          [
            'Use read_script to check the current line numbers',
            'lineEnd must be >= lineStart - 1 and <= the file length',
          ]
        );
      }

      let newText = args.newText as string;
      if (newText.endsWith('\n')) {
        newText = newText.slice(0, -1);
      }
      const newLines = newText === '' ? [] : newText.split('\n');
      const removed = lines.slice(lineStart - 1, lineEnd);

      const contextBefore = lines.slice(Math.max(0, lineStart - 3), lineStart - 1);
      const contextAfter = lines.slice(lineEnd, Math.min(lines.length, lineEnd + 2));
      const diff = [
        `@@ -${lineStart},${removed.length} +${lineStart},${newLines.length} @@`,
        ...contextBefore.map((l) => ` ${l}`),
        ...removed.map((l) => `-${l}`),
        ...newLines.map((l) => `+${l}`),
        ...contextAfter.map((l) => ` ${l}`),
      ].join('\n');

      const updated = [...lines.slice(0, lineStart - 1), ...newLines, ...lines.slice(lineEnd)];
      writeFileSync(script.abs, updated.join('\n'), 'utf8');

      return this.createJsonResponse({
        path: script.res,
        replacedLines: [lineStart, lineEnd],
        previousLineCount: lines.length,
        newLineCount: updated.length,
        diff,
      });
    } catch (error: any) {
      return this.createErrorResponse(
        `Failed to edit script: ${error?.message || 'Unknown error'}`,
        ['Check if you have write permission to the file']
      );
    }
  }

  // ============================================================
  // Fork additions: Phase 2 - verify loop
  // ============================================================

  /**
   * Spawn a headless Godot CLI invocation, collecting stdout/stderr and
   * killing it if it runs past timeoutMs. Shared by run_and_verify (running
   * the game) and run_import (running the import pipeline) since both are
   * bare CLI invocations with no .gd operation script involved.
   */
  private spawnGodotWithTimeout(
    cmdArgs: string[],
    timeoutMs: number
  ): Promise<{ stdout: string; stderr: string; exitCode: number | null; signal: string | null; timedOut: boolean; spawnError?: string }> {
    return new Promise((resolve) => {
      const child = spawn(this.godotPath!, cmdArgs, { stdio: 'pipe' });
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeoutMs);
      child.stdout?.on('data', (data: Buffer) => {
        stdout += data.toString();
      });
      child.stderr?.on('data', (data: Buffer) => {
        stderr += data.toString();
      });
      child.on('error', (err: Error) => {
        clearTimeout(timer);
        resolve({ stdout, stderr, exitCode: null, signal: null, timedOut, spawnError: err.message });
      });
      child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
        clearTimeout(timer);
        resolve({ stdout, stderr, exitCode: code, signal, timedOut });
      });
    });
  }

  /**
   * Handle the run_import tool
   */
  private async handleRunImport(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateProjectArgs(args, ['projectPath']);
    if (invalid) {
      return invalid;
    }

    if (!this.godotPath) {
      await this.detectGodotPath();
      if (!this.godotPath) {
        return this.createErrorResponse(
          'Could not find a valid Godot executable path',
          [
            'Ensure Godot is installed correctly',
            'Set GODOT_PATH environment variable to specify the correct path',
          ]
        );
      }
    }

    // Large asset batches (FBX/glTF packs, texture sets) can take a while to
    // import, so this defaults far more generous than run_and_verify's 15s.
    const timeoutMs = Math.min(Math.max(Number(args.timeoutMs) || 120000, 5000), 600000);
    const cmdArgs = ['--headless', '--path', args.projectPath, '--import'];

    this.logDebug(`run_import: ${this.godotPath} ${cmdArgs.join(' ')} (timeout ${timeoutMs}ms)`);
    const startTime = Date.now();
    const run = await this.spawnGodotWithTimeout(cmdArgs, timeoutMs);

    if (run.spawnError) {
      return this.createErrorResponse(
        `Failed to run Godot import: ${run.spawnError}`,
        ['Ensure Godot is installed correctly', 'Check the GODOT_PATH environment variable']
      );
    }

    const { errors, warnings, prints, shutdownNotes } = this.classifyGodotOutput(run.stdout, run.stderr);
    const maxPrints = 200;
    const result: any = {
      exitCode: run.exitCode,
      timedOut: run.timedOut,
      durationMs: Date.now() - startTime,
      errorCount: errors.length,
      warningCount: warnings.length,
      errors,
      warnings,
      prints: prints.slice(-maxPrints),
    };
    if (shutdownNotes.length > 0) {
      result.shutdownNotes = shutdownNotes;
    }
    if (prints.length > maxPrints) {
      result.printsTruncated = prints.length - maxPrints;
    }
    if (run.timedOut) {
      result.timeoutNote = 'Import did not finish within timeoutMs. Re-run with a larger timeoutMs, or split the asset batch and import in smaller groups.';
    }
    if (run.signal && !run.timedOut) {
      result.signal = run.signal;
      result.crashNote = `Godot was terminated by ${run.signal} before finishing, so the import may be incomplete. If it was an engine crash the output above holds the backtrace; re-running usually succeeds.`;
    }

    return this.createJsonResponse(result);
  }

  /**
   * Handle the capture_screenshot tool
   */
  private async handleCaptureScreenshot(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateProjectArgs(args, ['projectPath']);
    if (invalid) {
      return invalid;
    }
    if (args.scene && !this.validatePath(args.scene)) {
      return this.createErrorResponse(
        'Invalid scene path',
        ['Provide a valid path without ".." or other potentially unsafe characters']
      );
    }
    if (args.outputPath && !this.validatePath(args.outputPath)) {
      return this.createErrorResponse(
        'Invalid outputPath',
        ['Provide a valid path without ".." or other potentially unsafe characters']
      );
    }

    if (!this.godotPath) {
      await this.detectGodotPath();
      if (!this.godotPath) {
        return this.createErrorResponse(
          'Could not find a valid Godot executable path',
          [
            'Ensure Godot is installed correctly',
            'Set GODOT_PATH environment variable to specify the correct path',
          ]
        );
      }
    }

    const quitAfterFrames = Math.min(Math.max(Number(args.quitAfterFrames) || 30, 1), 600);
    const timeoutMs = Math.min(Math.max(Number(args.timeoutMs) || 30000, 5000), 120000);

    // --headless cannot render at all: it forces --display-driver headless,
    // which only supports the "dummy" rendering driver (no real GPU work) -
    // confirmed by testing, it crashes on frame capture with a null texture.
    // So this runs with a real renderer, positioned far off-screen instead.
    const tmpBase = `godot-mcp-capture-${Date.now()}-${process.pid}`;
    const tmpMoviePath = join(tmpdir(), `${tmpBase}.png`);
    const cmdArgs = [
      '--path', args.projectPath,
      '--windowed',
      '--position', '-10000,-10000',
      '--write-movie', tmpMoviePath,
      '--quit-after', String(quitAfterFrames),
    ];
    if (args.scene) {
      cmdArgs.push(args.scene);
    }

    this.logDebug(`capture_screenshot: ${this.godotPath} ${cmdArgs.join(' ')} (timeout ${timeoutMs}ms)`);
    const startTime = Date.now();
    const run = await this.spawnGodotWithTimeout(cmdArgs, timeoutMs);

    // Frames land next to tmpMoviePath as "<tmpBase>########.png" (8-digit,
    // zero-padded, no separator); an audio sidecar "<tmpBase>.wav" is written
    // too, even for a silent scene. Find frames via readdir, not a shell glob,
    // since tmpBase already ends in digits (the pid) and could collide with a
    // naive pattern.
    const tmpDir = tmpdir();
    const frameRegex = new RegExp(`^${tmpBase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\d{8})\\.png$`);
    let frameFiles: Array<{ file: string; index: number }> = [];
    try {
      frameFiles = readdirSync(tmpDir)
        .map((f) => {
          const match = f.match(frameRegex);
          return match ? { file: f, index: parseInt(match[1], 10) } : null;
        })
        .filter((f): f is { file: string; index: number } => f !== null);
    } catch {
      // readdir failure surfaces below as "no frames were captured"
    }

    const cleanup = (keepFile?: string) => {
      for (const { file } of frameFiles) {
        if (file !== keepFile) {
          try { unlinkSync(join(tmpDir, file)); } catch { /* best-effort cleanup */ }
        }
      }
      try { unlinkSync(join(tmpDir, `${tmpBase}.wav`)); } catch { /* sidecar may not exist */ }
    };

    if (run.spawnError) {
      cleanup();
      return this.createErrorResponse(
        `Failed to run Godot for screenshot capture: ${run.spawnError}`,
        ['Ensure Godot is installed correctly', 'Check the GODOT_PATH environment variable']
      );
    }

    const { errors, warnings } = this.classifyGodotOutput(run.stdout, run.stderr);

    if (frameFiles.length === 0) {
      cleanup();
      return this.createErrorResponse(
        'No frames were captured. This usually means the real renderer could not start.',
        [
          'capture_screenshot needs a real (non-headless) rendering context - it will not work over a headless SSH-only connection with no GUI session',
          errors.length > 0 ? `Godot reported: ${errors.map((e) => e.message).join('; ')}` : 'Run with DEBUG=true for more detail',
          run.timedOut ? `Capture timed out after ${timeoutMs}ms - try a larger timeoutMs` : 'Check that the scene/project loads correctly with run_and_verify first',
        ]
      );
    }

    frameFiles.sort((a, b) => a.index - b.index);
    const lastFrame = frameFiles[frameFiles.length - 1].file;
    const lastFramePath = join(tmpDir, lastFrame);

    let finalPath = lastFramePath;
    if (args.outputPath) {
      finalPath = args.outputPath;
      try {
        mkdirSync(dirname(finalPath), { recursive: true });
        copyFileSync(lastFramePath, finalPath);
      } catch (error: any) {
        cleanup();
        return this.createErrorResponse(
          `Captured the frame but failed to save it to outputPath: ${error?.message || 'Unknown error'}`,
          ['Check that the outputPath directory is writable']
        );
      }
    }

    const result: any = {
      pngPath: finalPath,
      framesRendered: frameFiles.length,
      durationMs: Date.now() - startTime,
    };
    if (warnings.length > 0) {
      result.warnings = warnings;
    }

    try {
      const stat = statSync(finalPath);
      const maxInlineBytes = 8 * 1024 * 1024;
      if (stat.size <= maxInlineBytes) {
        result.base64 = readFileSync(finalPath).toString('base64');
      } else {
        result.base64Note = `PNG is ${stat.size} bytes, over the ${maxInlineBytes}-byte inline limit; read it from pngPath instead`;
      }
    } catch (error: any) {
      result.base64Note = `Frame was captured but could not be read for base64 encoding: ${error?.message || 'Unknown error'}`;
    }

    cleanup(args.outputPath ? undefined : lastFrame);
    return this.createJsonResponse(result);
  }

  // ============================================================
  // check_scripts, node restructuring, resources, sprite frames, move_asset
  // ============================================================

  /**
   * Turn Godot's script error output into per-file diagnostics. Errors look like
   *   SCRIPT ERROR: Parse Error: Expected parameter name.
   *             at: GDScript::reload (res://scripts/x.gd:3)
   */
  private parseScriptDiagnostics(output: string): {
    byFile: Map<string, Array<{ severity: 'error' | 'warning'; line: number | null; message: string }>>;
    unattributed: string[];
  } {
    const byFile = new Map<string, Array<{ severity: 'error' | 'warning'; line: number | null; message: string }>>();
    const unattributed: string[] = [];
    const seen = new Set<string>();
    let pending: { severity: 'error' | 'warning'; message: string } | null = null;

    const flush = () => {
      if (pending) {
        const key = `-|${pending.severity}|${pending.message}`;
        if (!seen.has(key)) {
          seen.add(key);
          unattributed.push(pending.message);
        }
        pending = null;
      }
    };

    for (const raw of output.split('\n')) {
      const line = raw.replace(/\x1b\[[0-9;]*m/g, '').replace(/\r$/, '');
      const header = line.match(/^(SCRIPT ERROR|SCRIPT WARNING|ERROR|WARNING):\s*(.*)$/);
      if (header) {
        flush();
        const message = header[2];
        const isScriptLine = header[1].startsWith('SCRIPT') || /^(Parse|Compile) Error/.test(message);
        // "Failed to load script ..." repeats an error already reported with its line
        if (!isScriptLine || /^Failed to load script/.test(message)) {
          pending = null;
          continue;
        }
        pending = { severity: header[1].includes('WARNING') ? 'warning' : 'error', message: message.replace(/^(Parse|Compile) Error:\s*/, '') };
        continue;
      }
      const location = line.match(/^\s*at:\s+.*\((res:\/\/[^()]+?):(\d+)\)\s*$/);
      if (location && pending) {
        const file = location[1];
        const entry = { severity: pending.severity, line: parseInt(location[2], 10), message: pending.message };
        const key = `${file}|${entry.line}|${entry.severity}|${entry.message}`;
        if (!seen.has(key)) {
          seen.add(key);
          if (!byFile.has(file)) {
            byFile.set(file, []);
          }
          byFile.get(file)!.push(entry);
        }
        pending = null;
      }
    }
    flush();
    return { byFile, unattributed };
  }

  /**
   * Handle the check_scripts tool
   */
  private async handleCheckScripts(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateProjectArgs(args, ['projectPath']);
    if (invalid) {
      return invalid;
    }
    const params: any = {};
    if (args.paths !== undefined) {
      if (!Array.isArray(args.paths) || args.paths.some((p: any) => typeof p !== 'string' || !p.endsWith('.gd') || !this.validatePath(p))) {
        return this.createErrorResponse(
          'paths must be an array of .gd file paths without ".."',
          ['Example: ["scripts/player.gd", "scripts/combat/abilities.gd"]']
        );
      }
      params.paths = args.paths;
    }
    if (args.includeAddons === true) {
      params.includeAddons = true;
    }

    try {
      const { stdout, stderr } = await this.executeOperation('check_scripts', params, args.projectPath);
      const result = this.parseOperationResult(stdout);
      if (!result || result.success === false) {
        return this.createErrorResponse(`check_scripts failed: ${result?.error || 'no result returned'}\n${stderr.slice(0, 500)}`);
      }
      const { byFile, unattributed } = this.parseScriptDiagnostics(`${stdout}\n${stderr}`);
      const files: any[] = [];
      let errorCount = 0;
      let warningCount = 0;
      let failing = 0;
      for (const entry of result.results as Array<{ path: string; ok: boolean; missing?: boolean }>) {
        const diagnostics = byFile.get(entry.path) ?? [];
        const errors = diagnostics.filter((d) => d.severity === 'error').map(({ line, message }) => ({ line, message }));
        const warnings = diagnostics.filter((d) => d.severity === 'warning').map(({ line, message }) => ({ line, message }));
        if (!entry.ok) {
          failing++;
          if (entry.missing) {
            errors.push({ line: null, message: 'File does not exist' });
          } else if (errors.length === 0) {
            errors.push({ line: null, message: 'Failed to load (no error detail was captured)' });
          }
        }
        errorCount += errors.length;
        warningCount += warnings.length;
        if (!entry.ok || warnings.length > 0) {
          files.push({ path: entry.path, ok: entry.ok, errors, warnings });
        }
      }
      return this.createJsonResponse({
        ok: failing === 0,
        checked: result.checked,
        failing,
        errorCount,
        ...(warningCount > 0 ? { warningCount } : {}),
        files,
        ...(unattributed.length > 0 ? { unattributed } : {}),
      });
    } catch (error: any) {
      return this.createErrorResponse(
        `Failed to run check_scripts: ${error?.message || 'Unknown error'}`,
        ['Ensure Godot is installed correctly', 'Check the GODOT_PATH environment variable']
      );
    }
  }

  /**
   * Handle the rename_node tool
   */
  private async handleRenameNode(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateSceneArgs(args, ['projectPath', 'scenePath', 'nodePath']);
    if (invalid) {
      return invalid;
    }
    if (typeof args.newName !== 'string' || args.newName.trim() === '' || /[.:@/"%]/.test(args.newName)) {
      return this.createErrorResponse(
        'Invalid newName: it cannot be empty or contain . : @ / " %',
        ['Pass a plain node name such as "Goblin" or "Boss_Arena"']
      );
    }
    return await this.runStructuredOperation(
      'rename_node',
      { scenePath: args.scenePath, nodePath: args.nodePath, newName: args.newName },
      args.projectPath,
      ['Use read_scene to check the node path', 'A sibling may already use that name']
    );
  }

  /**
   * Handle the move_node tool
   */
  private async handleMoveNode(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateSceneArgs(args, ['projectPath', 'scenePath', 'nodePath', 'newParentPath']);
    if (invalid) {
      return invalid;
    }
    if (args.index !== undefined && !Number.isInteger(Number(args.index))) {
      return this.createErrorResponse('index must be an integer (0 = first child, -1 = last)');
    }
    const params: any = { scenePath: args.scenePath, nodePath: args.nodePath, newParentPath: args.newParentPath };
    if (args.index !== undefined) {
      params.index = Number(args.index);
    }
    if (args.keepGlobalTransform !== undefined) {
      params.keepGlobalTransform = args.keepGlobalTransform === true;
    }
    return await this.runStructuredOperation('move_node', params, args.projectPath, [
      'Use read_scene to check both node paths',
      'The new parent may already have a child with this name; rename one first',
    ]);
  }

  /**
   * Handle the duplicate_node tool
   */
  private async handleDuplicateNode(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateSceneArgs(args, ['projectPath', 'scenePath', 'nodePath']);
    if (invalid) {
      return invalid;
    }
    if (args.newName !== undefined && (typeof args.newName !== 'string' || /[.:@/"%]/.test(args.newName))) {
      return this.createErrorResponse('Invalid newName: it cannot contain . : @ / " %');
    }
    if (args.parentNodePath && !this.validatePath(args.parentNodePath)) {
      return this.createErrorResponse(`Invalid parentNodePath: ${args.parentNodePath}`);
    }
    const params: any = { scenePath: args.scenePath, nodePath: args.nodePath };
    if (args.newName) {
      params.newName = args.newName;
    }
    if (args.parentNodePath) {
      params.parentNodePath = args.parentNodePath;
    }
    return await this.runStructuredOperation('duplicate_node', params, args.projectPath, [
      'Use read_scene to check the node path',
      'The scene root cannot be duplicated',
    ]);
  }

  /**
   * Handle the set_node_groups tool
   */
  private async handleSetNodeGroups(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateSceneArgs(args, ['projectPath', 'scenePath', 'nodePath']);
    if (invalid) {
      return invalid;
    }
    const clean = (value: any): string[] | null =>
      Array.isArray(value) && value.every((g: any) => typeof g === 'string' && g.trim() !== '') ? value : null;
    const add = args.add === undefined ? [] : clean(args.add);
    const remove = args.remove === undefined ? [] : clean(args.remove);
    if (add === null || remove === null) {
      return this.createErrorResponse('add and remove must be arrays of non-empty group names');
    }
    if (add.length === 0 && remove.length === 0) {
      return this.createErrorResponse('Nothing to do: pass add and/or remove', ['Example: {"add": ["enemies"], "remove": ["neutral"]}']);
    }
    return await this.runStructuredOperation(
      'set_node_groups',
      { scenePath: args.scenePath, nodePath: args.nodePath, add, remove },
      args.projectPath,
      ['Use read_scene to check the node path']
    );
  }

  /**
   * Shared checks for the resource tools: a project, a .tres/.res path
   */
  private validateResourceArgs(args: any, mustExist: boolean): any | null {
    const invalid = this.validateProjectArgs(args, ['projectPath', 'resourcePath']);
    if (invalid) {
      return invalid;
    }
    if (!/\.(tres|res)$/.test(args.resourcePath)) {
      return this.createErrorResponse(
        'resourcePath must end in .tres (text) or .res (binary)',
        ['Scenes (.tscn) are handled by the scene tools, not the resource tools']
      );
    }
    const file = this.resolveProjectFile(args.projectPath, args.resourcePath);
    if (mustExist && !existsSync(file.abs)) {
      return this.createErrorResponse(
        `Resource does not exist: ${args.resourcePath}`,
        ['Use create_resource to make a new one']
      );
    }
    return null;
  }

  /**
   * Handle the read_resource tool
   */
  private async handleReadResource(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateResourceArgs(args, true);
    if (invalid) {
      return invalid;
    }
    const params: any = { resourcePath: args.resourcePath };
    if (args.includeDefaults === true) {
      params.includeDefaults = true;
    }
    return await this.runStructuredOperation('read_resource', params, args.projectPath, [
      'The resource may depend on a script with errors (check_scripts) or an unimported asset (run_import)',
    ]);
  }

  /**
   * Handle the create_resource tool
   */
  private async handleCreateResource(args: any) {
    // Property names/values can hold keys the snake/camel normalizer would corrupt,
    // so they are captured untouched and passed to Godot as an opaque JSON string
    const rawProperties = args?.properties;
    args = this.normalizeParameters(args);
    const invalid = this.validateResourceArgs(args, false);
    if (invalid) {
      return invalid;
    }
    if (!this.validateClassName(args.type)) {
      return this.createErrorResponse(
        'Invalid type: it must be a class name such as "TileSet" or "ItemData"',
        ['Use a built-in Resource class or the class_name of a script that extends Resource']
      );
    }
    if (rawProperties !== undefined && (typeof rawProperties !== 'object' || rawProperties === null || Array.isArray(rawProperties))) {
      return this.createErrorResponse('properties must be an object');
    }
    const file = this.resolveProjectFile(args.projectPath, args.resourcePath);
    if (existsSync(file.abs) && args.confirmOverwrite !== true) {
      return this.createErrorResponse(
        `Resource already exists: ${file.res}. Overwriting requires confirmation.`,
        [
          'Pass confirmOverwrite: true to replace it',
          'Use set_resource_properties to change an existing resource instead of recreating it',
        ]
      );
    }
    return await this.runStructuredOperation(
      'create_resource',
      { resourcePath: args.resourcePath, type: args.type, propertiesJson: JSON.stringify(rawProperties ?? {}) },
      args.projectPath,
      [
        'Check the class name (custom classes need a class_name and must extend Resource; run_import refreshes the class list)',
        'Use read_resource on a similar file to see the property names and value forms',
      ]
    );
  }

  /**
   * Handle the set_resource_properties tool
   */
  private async handleSetResourceProperties(args: any) {
    const rawProperties = args?.properties;
    args = this.normalizeParameters(args);
    const invalid = this.validateResourceArgs(args, true);
    if (invalid) {
      return invalid;
    }
    if (typeof rawProperties !== 'object' || rawProperties === null || Array.isArray(rawProperties) || Object.keys(rawProperties).length === 0) {
      return this.createErrorResponse(
        'Missing or empty properties parameter',
        ['Pass properties as an object, e.g. {"damage": 12}; use read_resource to see names and value forms']
      );
    }
    return await this.runStructuredOperation(
      'set_resource_properties',
      { resourcePath: args.resourcePath, propertiesJson: JSON.stringify(rawProperties) },
      args.projectPath,
      ['Use read_resource to see the valid property names and current values']
    );
  }

  /**
   * Handle the create_sprite_frames tool
   */
  private async handleCreateSpriteFrames(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateResourceArgs(args, false) || this.validateProjectArgs(args, ['texturePath']);
    if (invalid) {
      return invalid;
    }
    for (const key of ['frameWidth', 'frameHeight']) {
      if (!Number.isInteger(Number(args[key])) || Number(args[key]) < 1) {
        return this.createErrorResponse(`${key} must be a positive integer (pixels)`);
      }
    }
    for (const key of ['margin', 'separation']) {
      if (args[key] !== undefined && (!Number.isInteger(Number(args[key])) || Number(args[key]) < 0)) {
        return this.createErrorResponse(`${key} must be a non-negative integer (pixels)`);
      }
    }
    if (!Array.isArray(args.animations) || args.animations.length === 0) {
      return this.createErrorResponse(
        'animations must be a non-empty array',
        ['Example: [{"name": "walk", "row": 1, "fps": 8}, {"name": "idle", "frames": [0, 1], "loop": true}]']
      );
    }
    const names = new Set<string>();
    for (const anim of args.animations) {
      if (typeof anim !== 'object' || anim === null || typeof anim.name !== 'string' || anim.name === '') {
        return this.createErrorResponse(`Every animation needs a name: ${JSON.stringify(anim)}`);
      }
      if (names.has(anim.name)) {
        return this.createErrorResponse(`Duplicate animation name: ${anim.name}`);
      }
      names.add(anim.name);
      if (anim.row === undefined && !Array.isArray(anim.frames)) {
        return this.createErrorResponse(`Animation '${anim.name}' needs either row or frames`, ['row: a sheet row (0-based); frames: explicit indices (row * columns + column)']);
      }
      if (anim.fps !== undefined && !(Number(anim.fps) > 0)) {
        return this.createErrorResponse(`Animation '${anim.name}': fps must be greater than 0`);
      }
    }
    const texture = this.resolveProjectFile(args.projectPath, args.texturePath);
    if (!existsSync(texture.abs)) {
      return this.createErrorResponse(`Texture does not exist: ${args.texturePath}`);
    }
    if (!existsSync(`${texture.abs}.import`)) {
      return this.createErrorResponse(
        `Texture has not been imported yet: ${args.texturePath}`,
        ['Run run_import first so Godot generates its import data']
      );
    }
    const file = this.resolveProjectFile(args.projectPath, args.resourcePath);
    if (existsSync(file.abs) && args.confirmOverwrite !== true) {
      return this.createErrorResponse(
        `Resource already exists: ${file.res}. Overwriting requires confirmation.`,
        ['Pass confirmOverwrite: true to replace it']
      );
    }
    const params: any = {
      resourcePath: args.resourcePath,
      texturePath: args.texturePath,
      frameWidth: Number(args.frameWidth),
      frameHeight: Number(args.frameHeight),
      animations: args.animations,
    };
    if (args.margin !== undefined) {
      params.margin = Number(args.margin);
    }
    if (args.separation !== undefined) {
      params.separation = Number(args.separation);
    }
    return await this.runStructuredOperation('create_sprite_frames', params, args.projectPath, [
      'Check that the frame size divides the sheet (the error names the sheet size)',
      'Frame indices count left to right, top to bottom',
    ]);
  }

  /**
   * Handle the move_asset tool
   */
  private async handleMoveAsset(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateProjectArgs(args, ['projectPath', 'from', 'to']);
    if (invalid) {
      return invalid;
    }
    const clean = (p: string): string => p.replace(/^res:\/\//, '').replace(/\/+$/, '');
    const from = clean(args.from);
    const to = clean(args.to);
    if (isAbsolute(from) || isAbsolute(to) || from === '' || to === '') {
      return this.createErrorResponse('from and to must be paths inside the project (relative, or res://...)');
    }
    if (from === to) {
      return this.createErrorResponse('from and to are the same path');
    }
    const protectedPaths = ['project.godot', 'export_presets.cfg'];
    const isProtected = (p: string) => protectedPaths.includes(p) || p === '.godot' || p.startsWith('.godot/') || p === '.git' || p.startsWith('.git/');
    if (isProtected(from) || isProtected(to)) {
      return this.createErrorResponse(
        'Refusing to move project.godot, export presets, or anything under .godot/ or .git/',
        ['These are managed by Godot or by git']
      );
    }
    const srcAbs = join(args.projectPath, from);
    const dstAbs = join(args.projectPath, to);
    if (!existsSync(srcAbs)) {
      return this.createErrorResponse(`Nothing to move: ${from} does not exist`);
    }
    if (existsSync(dstAbs)) {
      return this.createErrorResponse(
        `Destination already exists: ${to}`,
        ['Pick a different destination; move_asset never overwrites']
      );
    }
    const isDir = statSync(srcAbs).isDirectory();
    if (isDir && `${to}/`.startsWith(`${from}/`)) {
      return this.createErrorResponse('Cannot move a folder into itself');
    }

    const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const oldRes = `res://${from}`;
    const newRes = `res://${to}`;
    // A file path must not be a prefix of a longer name (res://a.png vs res://a.png2)
    const pattern = isDir
      ? new RegExp(escapeRegex(`${oldRes}/`), 'g')
      : new RegExp(`${escapeRegex(oldRes)}(?![A-Za-z0-9_\\-./])`, 'g');
    const replacement = isDir ? `${newRes}/` : newRes;

    // Where each existing file ends up after the move
    const sidecars = isDir ? [] : ['.import', '.uid'];
    const afterMove = (rel: string): string => {
      if (isDir && rel.startsWith(`${from}/`)) {
        return `${to}${rel.slice(from.length)}`;
      }
      if (!isDir) {
        if (rel === from) {
          return to;
        }
        for (const suffix of sidecars) {
          if (rel === `${from}${suffix}`) {
            return `${to}${suffix}`;
          }
        }
      }
      return rel;
    };

    const textExtensions = new Set(['.tscn', '.tres', '.gd', '.gdshader', '.gdshaderinc', '.cfg', '.import', '.json', '.godot']);
    const files: string[] = [];
    this.walkProjectFiles(args.projectPath, '', files);
    const rewrites: Array<{ before: string; after: string; count: number }> = [];
    const binaryReferences: string[] = [];
    for (const rel of files) {
      const dot = rel.lastIndexOf('.');
      const ext = dot === -1 ? '' : rel.slice(dot);
      const abs = join(args.projectPath, rel);
      if (ext === '.res' || ext === '.scn') {
        if (readFileSync(abs).includes(isDir ? `${oldRes}/` : oldRes)) {
          binaryReferences.push(rel);
        }
        continue;
      }
      if (!textExtensions.has(ext) && rel !== 'project.godot') {
        continue;
      }
      const matches = readFileSync(abs, 'utf8').match(pattern);
      if (matches && matches.length > 0) {
        rewrites.push({ before: rel, after: afterMove(rel), count: matches.length });
      }
    }

    const summary: any = {
      from,
      to,
      kind: isDir ? 'folder' : 'file',
      dryRun: args.dryRun === true,
      filesWithUpdatedReferences: rewrites.length,
      referencesUpdated: rewrites.reduce((sum, r) => sum + r.count, 0),
      files: rewrites.map((r) => ({ file: r.after, references: r.count })),
    };
    if (binaryReferences.length > 0) {
      summary.binaryReferences = binaryReferences;
      summary.binaryReferencesNote = 'These binary resources reference the old path and cannot be rewritten here; re-save them from the editor or recreate them.';
    }
    if (args.dryRun === true) {
      return this.createJsonResponse(summary);
    }

    try {
      mkdirSync(dirname(dstAbs), { recursive: true });
      renameSync(srcAbs, dstAbs);
      for (const suffix of sidecars) {
        if (existsSync(`${srcAbs}${suffix}`)) {
          renameSync(`${srcAbs}${suffix}`, `${dstAbs}${suffix}`);
        }
      }
      for (const rewrite of rewrites) {
        const abs = join(args.projectPath, rewrite.after);
        writeFileSync(abs, readFileSync(abs, 'utf8').replace(pattern, replacement), 'utf8');
      }
    } catch (error: any) {
      return this.createErrorResponse(
        `Move failed part-way: ${error?.message || 'Unknown error'}`,
        ['Check git status / the file system: some files may already have moved', 'Run validate_project to find any broken references']
      );
    }

    if (args.refreshImport !== false) {
      if (!this.godotPath) {
        await this.detectGodotPath();
      }
      if (this.godotPath) {
        const run = await this.spawnGodotWithTimeout(['--headless', '--path', args.projectPath, '--import'], 120000);
        const { errors } = this.classifyGodotOutput(run.stdout, run.stderr);
        summary.refresh = { ran: !run.spawnError, exitCode: run.exitCode, timedOut: run.timedOut, errorCount: errors.length, errors: errors.slice(0, 5) };
      }
    }
    summary.note = 'Run validate_project to confirm no references were missed.';
    return this.createJsonResponse(summary);
  }

  /**
   * Shared checks for the import-option tools: valid project and path, and the
   * .import sidecar must exist (a file is only editable once it has been imported)
   */
  private validateImportFileArgs(args: any): any | null {
    const invalid = this.validateProjectArgs(args, ['projectPath', 'filePath']);
    if (invalid) {
      return invalid;
    }
    const source = args.filePath.replace(/\.import$/, '');
    const sidecar = this.resolveProjectFile(args.projectPath, `${source}.import`);
    if (!existsSync(sidecar.abs)) {
      return this.createErrorResponse(
        `No .import file for ${args.filePath}`,
        [
          'Run run_import first so Godot generates the .import sidecar',
          'Not every file type is imported (scripts, scenes, and resources are not)',
        ]
      );
    }
    return null;
  }

  /**
   * Handle the read_import_options tool
   */
  private async handleReadImportOptions(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateImportFileArgs(args);
    if (invalid) {
      return invalid;
    }
    return await this.runStructuredOperation(
      'read_import_options',
      { filePath: args.filePath },
      args.projectPath,
      ['Run run_import first if the file was added outside the editor']
    );
  }

  /**
   * Handle the set_import_options tool
   */
  private async handleSetImportOptions(args: any) {
    // Option names contain slashes, capitals and colons ("PATH:Skeleton3D") that the
    // snake/camel key normalizer would corrupt, so options are captured untouched
    // and handed to Godot as an opaque JSON string
    const rawOptions = args?.options;
    args = this.normalizeParameters(args);
    const invalid = this.validateImportFileArgs(args);
    if (invalid) {
      return invalid;
    }
    if (typeof rawOptions !== 'object' || rawOptions === null || Array.isArray(rawOptions)
      || Object.keys(rawOptions).length === 0) {
      return this.createErrorResponse(
        'Missing or empty options parameter',
        ['Pass options as an object, e.g. {"nodes/root_scale": 2.0}; use read_import_options to see valid names']
      );
    }
    return await this.runStructuredOperation(
      'set_import_options',
      { filePath: args.filePath, optionsJson: JSON.stringify(rawOptions) },
      args.projectPath,
      [
        'Use read_import_options to see the valid option names and their current values',
        'Options holding Object(...) data must be replaced whole with {"$raw": "..."}',
      ]
    );
  }

  /**
   * Handle the run_and_verify tool
   */
  private async handleRunAndVerify(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateProjectArgs(args, ['projectPath']);
    if (invalid) {
      return invalid;
    }
    if (args.scene && !this.validatePath(args.scene)) {
      return this.createErrorResponse(
        'Invalid scene path',
        ['Provide a valid path without ".." or other potentially unsafe characters']
      );
    }

    if (!this.godotPath) {
      await this.detectGodotPath();
      if (!this.godotPath) {
        return this.createErrorResponse(
          'Could not find a valid Godot executable path',
          [
            'Ensure Godot is installed correctly',
            'Set GODOT_PATH environment variable to specify the correct path',
          ]
        );
      }
    }

    const timeoutMs = Math.min(Math.max(Number(args.timeoutMs) || 15000, 1000), 300000);
    const cmdArgs = ['--headless', '--path', args.projectPath];
    const quitAfterFrames = Number(args.quitAfterFrames);
    if (Number.isInteger(quitAfterFrames) && quitAfterFrames > 0) {
      cmdArgs.push('--quit-after', String(quitAfterFrames));
    }
    if (args.scene) {
      cmdArgs.push(args.scene);
    }

    this.logDebug(`run_and_verify: ${this.godotPath} ${cmdArgs.join(' ')} (timeout ${timeoutMs}ms)`);
    const startTime = Date.now();
    const run = await this.spawnGodotWithTimeout(cmdArgs, timeoutMs);

    if (run.spawnError) {
      return this.createErrorResponse(
        `Failed to run Godot: ${run.spawnError}`,
        ['Ensure Godot is installed correctly', 'Check the GODOT_PATH environment variable']
      );
    }

    const { errors, warnings, prints, shutdownNotes } = this.classifyGodotOutput(run.stdout, run.stderr);
    const maxPrints = 200;
    const result: any = {
      exitCode: run.exitCode,
      // Games with no quit condition always run to the timeout; that is expected, not a failure
      timedOut: run.timedOut,
      durationMs: Date.now() - startTime,
      errorCount: errors.length,
      warningCount: warnings.length,
      errors,
      warnings,
      prints: prints.slice(-maxPrints),
    };
    if (shutdownNotes.length > 0) {
      // Leak reports from the forced quit; expected for a running game, listed separately
      result.shutdownNotes = shutdownNotes;
    }
    if (run.signal && !run.timedOut) {
      result.signal = run.signal;
      result.crashNote = `Godot was terminated by ${run.signal}. If it was an engine crash the output above holds the backtrace.`;
    }
    if (prints.length > maxPrints) {
      result.printsTruncated = prints.length - maxPrints;
    }

    if (args.includeSceneTree === true) {
      let scenePath: string | null = args.scene || null;
      if (!scenePath) {
        try {
          const projectConfig = readFileSync(join(args.projectPath, 'project.godot'), 'utf8');
          const mainScene = projectConfig.match(/run\/main_scene="([^"]+)"/);
          if (mainScene && mainScene[1].startsWith('res://')) {
            scenePath = mainScene[1];
          }
        } catch {
          // Fall through to the "no scene" error below
        }
      }
      if (scenePath) {
        try {
          const { stdout } = await this.executeOperation('get_runtime_scene_tree', { scenePath }, args.projectPath);
          const treeResult = this.parseOperationResult(stdout);
          if (treeResult && treeResult.success) {
            result.sceneTree = treeResult.tree;
          } else {
            result.sceneTreeError = treeResult?.error || 'Failed to capture scene tree';
          }
        } catch (error: any) {
          result.sceneTreeError = error?.message || 'Failed to capture scene tree';
        }
      } else {
        result.sceneTreeError = 'No scene specified and no res:// main scene found in project.godot';
      }
    }

    return this.createJsonResponse(result);
  }

  /**
   * Handle the validate_project tool
   */
  private async handleValidateProject(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateProjectArgs(args, ['projectPath']);
    if (invalid) {
      return invalid;
    }

    try {
      const files: string[] = [];
      this.walkProjectFiles(args.projectPath, '', files);
      files.push('project.godot'); // walk skips nothing at root, but ensure it is in the set
      const fileSet = new Set(files);

      const brokenResourceRefs: Array<{ file: string; reference: string }> = [];
      const brokenScriptLoads: Array<{ file: string; line: number; reference: string }> = [];
      const orphanedImports: string[] = [];

      const refExists = (ref: string): boolean => fileSet.has(ref.slice('res://'.length));

      for (const file of files) {
        const abs = join(args.projectPath, file);

        if (file.endsWith('.import')) {
          if (!fileSet.has(file.slice(0, -'.import'.length))) {
            orphanedImports.push(file);
          }
          continue;
        }

        if (file.endsWith('.tscn') || file.endsWith('.tres')) {
          const content = readFileSync(abs, 'utf8');
          const refRegex = /\[ext_resource[^\]]*?\spath="(res:\/\/[^"]+)"/g;
          let match: RegExpExecArray | null;
          while ((match = refRegex.exec(content)) !== null) {
            if (!refExists(match[1])) {
              brokenResourceRefs.push({ file, reference: match[1] });
            }
          }
          continue;
        }

        if (file === 'project.godot') {
          const content = readFileSync(abs, 'utf8');
          const refRegex = /"\*?(res:\/\/[^"]+)"/g;
          let match: RegExpExecArray | null;
          while ((match = refRegex.exec(content)) !== null) {
            if (!refExists(match[1])) {
              brokenResourceRefs.push({ file, reference: match[1] });
            }
          }
          continue;
        }

        if (file.endsWith('.gd')) {
          const contentLines = readFileSync(abs, 'utf8').split('\n');
          for (let i = 0; i < contentLines.length; i++) {
            const loadRegex = /\b(?:preload|load)\s*\(\s*"(res:\/\/[^"]+)"\s*\)/g;
            let match: RegExpExecArray | null;
            while ((match = loadRegex.exec(contentLines[i])) !== null) {
              if (!refExists(match[1])) {
                brokenScriptLoads.push({ file, line: i + 1, reference: match[1] });
              }
            }
          }
        }
      }

      return this.createJsonResponse({
        projectPath: args.projectPath,
        filesScanned: fileSet.size,
        ok: brokenResourceRefs.length === 0 && brokenScriptLoads.length === 0 && orphanedImports.length === 0,
        summary: {
          brokenResourceRefs: brokenResourceRefs.length,
          brokenScriptLoads: brokenScriptLoads.length,
          orphanedImports: orphanedImports.length,
        },
        brokenResourceRefs,
        brokenScriptLoads,
        orphanedImports,
      });
    } catch (error: any) {
      return this.createErrorResponse(
        `Failed to validate project: ${error?.message || 'Unknown error'}`,
        ['Ensure the project directory is readable']
      );
    }
  }

  // ============================================================
  // Fork additions: Phase 3 - world/content tools
  // ============================================================

  /**
   * Shared precondition checks for the tilemap tools
   */
  private validateTilemapArgs(args: any): any | null {
    const invalid = this.validateProjectArgs(args, ['projectPath', 'scenePath', 'nodePath']);
    if (invalid) {
      return invalid;
    }
    const scene = this.resolveProjectFile(args.projectPath, args.scenePath);
    if (!existsSync(scene.abs)) {
      return this.createErrorResponse(
        `Scene file does not exist: ${args.scenePath}`,
        ['Ensure the scene path is correct', 'Use read_scene on another scene to check structure']
      );
    }
    if (args.layer !== undefined && (!Number.isInteger(Number(args.layer)) || Number(args.layer) < 0)) {
      return this.createErrorResponse('Invalid layer: must be a non-negative integer');
    }
    return null;
  }

  /**
   * Handle the tilemap_read tool
   */
  private async handleTilemapRead(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateTilemapArgs(args) || this.validateRegion(args.region, false);
    if (invalid) {
      return invalid;
    }

    const params: any = { scenePath: args.scenePath, nodePath: args.nodePath };
    if (args.region) {
      params.region = args.region;
    }
    if (args.layer !== undefined) {
      params.layer = args.layer;
    }
    return await this.runStructuredOperation('tilemap_read', params, args.projectPath, [
      'Check that nodePath points to a TileMap or TileMapLayer node',
      'Use read_scene to inspect the scene structure',
    ]);
  }

  /**
   * Handle the tilemap_set_cells tool
   */
  private async handleTilemapSetCells(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateTilemapArgs(args);
    if (invalid) {
      return invalid;
    }
    if (!Array.isArray(args.cells) || args.cells.length === 0) {
      return this.createErrorResponse(
        'Missing or empty cells parameter',
        ['Pass cells as [{x, y, source, atlas: [ax, ay], alt}, ...]']
      );
    }
    for (const cell of args.cells) {
      if (typeof cell !== 'object' || cell === null || !Number.isFinite(Number(cell.x)) || !Number.isFinite(Number(cell.y))) {
        return this.createErrorResponse(
          `Invalid cell entry: ${JSON.stringify(cell)}`,
          ['Each cell needs numeric x and y; source defaults to -1 (erase)']
        );
      }
    }

    const params: any = { scenePath: args.scenePath, nodePath: args.nodePath, cells: args.cells };
    if (args.layer !== undefined) {
      params.layer = args.layer;
    }
    return await this.runStructuredOperation('tilemap_set_cells', params, args.projectPath, [
      'Check that nodePath points to a TileMap or TileMapLayer node',
      'Check that source refers to a valid TileSet source id (use tilemap_read to see existing cells)',
    ]);
  }

  /**
   * Handle the tilemap_fill_rect tool
   */
  private async handleTilemapFillRect(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateTilemapArgs(args) || this.validateRegion(args.region, true);
    if (invalid) {
      return invalid;
    }
    if (!Number.isInteger(Number(args.source))) {
      return this.createErrorResponse(
        'Missing required parameter: source',
        ['Pass the TileSet source id to fill with, or -1 to erase the region']
      );
    }

    const params: any = {
      scenePath: args.scenePath,
      nodePath: args.nodePath,
      region: args.region,
      source: args.source,
    };
    if (args.atlas !== undefined) {
      params.atlas = args.atlas;
    }
    if (args.alt !== undefined) {
      params.alt = args.alt;
    }
    if (args.layer !== undefined) {
      params.layer = args.layer;
    }
    return await this.runStructuredOperation('tilemap_fill_rect', params, args.projectPath, [
      'Check that nodePath points to a TileMap or TileMapLayer node',
      'Check that source refers to a valid TileSet source id',
    ]);
  }

  /**
   * Handle the tilemap_copy tool
   */
  private async handleTilemapCopy(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateTilemapArgs(args) || this.validateRegion(args.region, true);
    if (invalid) {
      return invalid;
    }

    const params: any = { scenePath: args.scenePath, nodePath: args.nodePath, region: args.region };
    if (args.layer !== undefined) {
      params.layer = args.layer;
    }
    return await this.runStructuredOperation('tilemap_copy', params, args.projectPath, [
      'Check that nodePath points to a TileMap or TileMapLayer node',
    ]);
  }

  /**
   * Handle the tilemap_paste tool
   */
  private async handleTilemapPaste(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateTilemapArgs(args);
    if (invalid) {
      return invalid;
    }
    if (typeof args.template !== 'object' || args.template === null || !Array.isArray(args.template.cells)) {
      return this.createErrorResponse(
        'Missing or invalid template parameter',
        ['Pass the template object returned by tilemap_copy: {width, height, cells}']
      );
    }
    if (
      !Array.isArray(args.position) ||
      args.position.length !== 2 ||
      args.position.some((v: any) => !Number.isFinite(Number(v)))
    ) {
      return this.createErrorResponse('Invalid position: expected [x, y] cell coordinates');
    }

    const params: any = {
      scenePath: args.scenePath,
      nodePath: args.nodePath,
      template: args.template,
      position: args.position,
    };
    if (args.clear !== undefined) {
      params.clear = args.clear === true;
    }
    if (args.layer !== undefined) {
      params.layer = args.layer;
    }
    return await this.runStructuredOperation('tilemap_paste', params, args.projectPath, [
      'Check that nodePath points to a TileMap or TileMapLayer node',
    ]);
  }

  /**
   * Handle the batch_add_nodes tool
   */
  private async handleBatchAddNodes(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateProjectArgs(args, ['projectPath', 'scenePath']);
    if (invalid) {
      return invalid;
    }
    const scene = this.resolveProjectFile(args.projectPath, args.scenePath);
    if (!existsSync(scene.abs)) {
      return this.createErrorResponse(
        `Scene file does not exist: ${args.scenePath}`,
        ['Use create_scene to create a new scene first']
      );
    }
    if (!Array.isArray(args.nodes) || args.nodes.length === 0) {
      return this.createErrorResponse(
        'Missing or empty nodes parameter',
        ['Pass nodes as [{nodeType, nodeName, parentNodePath, properties}, ...]']
      );
    }
    for (const node of args.nodes) {
      if (typeof node !== 'object' || node === null || !node.nodeType || !node.nodeName) {
        return this.createErrorResponse(
          `Invalid node entry: ${JSON.stringify(node)}`,
          ['Each node needs nodeType and nodeName']
        );
      }
      if (!this.validateClassName(node.nodeType)) {
        return this.createErrorResponse(
          `Invalid nodeType: ${node.nodeType}`,
          ['nodeType must be a built-in Godot class name (no paths, no file extensions)']
        );
      }
      if (node.parentNodePath && !this.validatePath(node.parentNodePath)) {
        return this.createErrorResponse(`Invalid parentNodePath: ${node.parentNodePath}`);
      }
    }

    return await this.runStructuredOperation(
      'batch_add_nodes',
      { scenePath: args.scenePath, nodes: args.nodes },
      args.projectPath,
      [
        'Check that every nodeType is a valid, instantiable Godot class',
        'Check that parent node paths exist (nodes are added in array order)',
      ]
    );
  }

  // ============================================================
  // Fork additions: Phase 4 - signal tools
  // ============================================================

  /**
   * Validate an identifier used as a signal or method name
   */
  private validateIdentifier(name: any): boolean {
    return typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);
  }

  /**
   * Handle the signal_list tool
   */
  private async handleSignalList(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateProjectArgs(args, ['projectPath', 'scenePath', 'nodePath']);
    if (invalid) {
      return invalid;
    }

    return await this.runStructuredOperation(
      'signal_list',
      { scenePath: args.scenePath, nodePath: args.nodePath },
      args.projectPath,
      ['Use read_scene to check the node path']
    );
  }

  /**
   * Shared validation for signal_connect / signal_disconnect
   */
  private validateSignalWiringArgs(args: any): any | null {
    const invalid = this.validateProjectArgs(args, [
      'projectPath',
      'scenePath',
      'sourceNodePath',
      'targetNodePath',
    ]);
    if (invalid) {
      return invalid;
    }
    if (!this.validateIdentifier(args.signalName)) {
      return this.createErrorResponse(
        'Invalid or missing signalName',
        ['Use signal_list to see the signals available on the source node']
      );
    }
    if (!this.validateIdentifier(args.targetMethod)) {
      return this.createErrorResponse(
        'Invalid or missing targetMethod',
        ['targetMethod must be a plain method name, e.g. "_on_player_died"']
      );
    }
    return null;
  }

  /**
   * Handle the signal_connect tool
   */
  private async handleSignalConnect(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateSignalWiringArgs(args);
    if (invalid) {
      return invalid;
    }

    return await this.runStructuredOperation(
      'signal_connect',
      {
        scenePath: args.scenePath,
        sourceNodePath: args.sourceNodePath,
        signalName: args.signalName,
        targetNodePath: args.targetNodePath,
        targetMethod: args.targetMethod,
      },
      args.projectPath,
      [
        'Use signal_list to see available signals and existing connections',
        'Use read_scene to check node paths',
      ]
    );
  }

  /**
   * Handle the signal_disconnect tool
   */
  private async handleSignalDisconnect(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateSignalWiringArgs(args);
    if (invalid) {
      return invalid;
    }

    return await this.runStructuredOperation(
      'signal_disconnect',
      {
        scenePath: args.scenePath,
        sourceNodePath: args.sourceNodePath,
        signalName: args.signalName,
        targetNodePath: args.targetNodePath,
        targetMethod: args.targetMethod,
      },
      args.projectPath,
      ['Use signal_list to see the connections that currently exist']
    );
  }

  /**
   * Handle the signal_emit tool
   */
  private async handleSignalEmit(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateProjectArgs(args, ['projectPath', 'scenePath', 'nodePath']);
    if (invalid) {
      return invalid;
    }
    if (!this.validateIdentifier(args.signalName)) {
      return this.createErrorResponse(
        'Invalid or missing signalName',
        ['Use signal_list to see the signals available on the node']
      );
    }
    if (args.args !== undefined) {
      if (!Array.isArray(args.args)) {
        return this.createErrorResponse('args must be an array');
      }
      for (const value of args.args) {
        if (!['number', 'string', 'boolean'].includes(typeof value)) {
          return this.createErrorResponse(
            `Unsupported signal argument: ${JSON.stringify(value)}`,
            ['signal_emit supports number, string, and boolean arguments only']
          );
        }
      }
    }

    const params: any = {
      scenePath: args.scenePath,
      nodePath: args.nodePath,
      signalName: args.signalName,
    };
    if (args.args !== undefined) {
      params.args = args.args;
    }

    const solutions = [
      'Use signal_list to see the signals available on the node',
      'Check the argument count matches the signal definition',
    ];
    try {
      const { stdout, stderr } = await this.executeOperation('signal_emit', params, args.projectPath);
      const result = this.parseOperationResult(stdout);
      if (!result) {
        return this.createErrorResponse(
          `Operation signal_emit returned no result.\nstdout: ${stdout}\nstderr: ${stderr}`,
          solutions
        );
      }
      if (result.success === false) {
        return this.createErrorResponse(`signal_emit failed: ${result.error}`, solutions);
      }
      // Handler side effects (prints, script errors) are the point of this tool,
      // so return the classified process output along with the result
      const { errors, warnings, prints } = this.classifyGodotOutput(stdout, stderr);
      result.output = {
        errors,
        warnings,
        prints: prints.filter(
          (line) =>
            !line.startsWith('GODOT_MCP_RESULT:') &&
            !line.startsWith('[INFO]') &&
            !line.startsWith('Godot Engine v')
        ),
      };
      return this.createJsonResponse(result);
    } catch (error: any) {
      return this.createErrorResponse(
        `Failed to execute signal_emit: ${error?.message || 'Unknown error'}`,
        ['Ensure Godot is installed correctly', 'Check the GODOT_PATH environment variable']
      );
    }
  }

  // ============================================================
  // Fork additions: scene editing and audio tools
  // ============================================================

  /**
   * Shared precondition checks for tools operating on an existing scene
   */
  private validateSceneArgs(args: any, requiredKeys: string[]): any | null {
    const invalid = this.validateProjectArgs(args, requiredKeys);
    if (invalid) {
      return invalid;
    }
    const scene = this.resolveProjectFile(args.projectPath, args.scenePath);
    if (!existsSync(scene.abs)) {
      return this.createErrorResponse(
        `Scene file does not exist: ${args.scenePath}`,
        ['Ensure the scene path is correct', 'Use create_scene to create a new scene first']
      );
    }
    return null;
  }

  /**
   * Handle the set_node_properties tool
   */
  private async handleSetNodeProperties(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateSceneArgs(args, ['projectPath', 'scenePath', 'nodePath']);
    if (invalid) {
      return invalid;
    }
    if (typeof args.properties !== 'object' || args.properties === null || Array.isArray(args.properties)
      || Object.keys(args.properties).length === 0) {
      return this.createErrorResponse(
        'Missing or empty properties parameter',
        ['Pass properties as an object, e.g. {"position": [100, 50], "visible": false}']
      );
    }

    return await this.runStructuredOperation(
      'set_node_properties',
      { scenePath: args.scenePath, nodePath: args.nodePath, properties: args.properties },
      args.projectPath,
      [
        'Use read_scene to check the node path and current properties',
        'Property names are the snake_case Godot names (e.g. "position", "volume_db")',
      ]
    );
  }

  /**
   * Handle the remove_node tool
   */
  private async handleRemoveNode(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateSceneArgs(args, ['projectPath', 'scenePath', 'nodePath']);
    if (invalid) {
      return invalid;
    }
    if (args.confirm !== true) {
      return this.createErrorResponse(
        `Removing '${args.nodePath}' deletes the node and its entire subtree from ${args.scenePath}. Confirmation required.`,
        [
          'Pass confirm: true to remove the node',
          'Use read_scene first to see what the subtree contains',
        ]
      );
    }

    return await this.runStructuredOperation(
      'remove_node',
      { scenePath: args.scenePath, nodePath: args.nodePath },
      args.projectPath,
      ['Use read_scene to check the node path']
    );
  }

  /**
   * Handle the instance_scene tool
   */
  private async handleInstanceScene(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateSceneArgs(args, ['projectPath', 'scenePath', 'instanceScenePath']);
    if (invalid) {
      return invalid;
    }
    const instance = this.resolveProjectFile(args.projectPath, args.instanceScenePath);
    if (!existsSync(instance.abs)) {
      return this.createErrorResponse(
        `Scene to instance does not exist: ${args.instanceScenePath}`,
        ['Ensure the path is correct', 'Use list_projects/get_project_info to explore the project']
      );
    }
    if (args.parentNodePath && !this.validatePath(args.parentNodePath)) {
      return this.createErrorResponse(`Invalid parentNodePath: ${args.parentNodePath}`);
    }

    const params: any = {
      scenePath: args.scenePath,
      instanceScenePath: args.instanceScenePath,
    };
    if (args.parentNodePath) {
      params.parentNodePath = args.parentNodePath;
    }
    if (args.instanceName) {
      params.instanceName = args.instanceName;
    }
    if (args.properties) {
      params.properties = args.properties;
    }
    return await this.runStructuredOperation('instance_scene', params, args.projectPath, [
      'Check that the parent node path exists (use read_scene)',
      'A scene cannot be instanced into itself or into one of its own instances',
    ]);
  }

  /**
   * Handle the load_audio tool
   */
  private async handleLoadAudio(args: any) {
    args = this.normalizeParameters(args);
    const invalid = this.validateSceneArgs(args, ['projectPath', 'scenePath', 'nodePath', 'audioPath']);
    if (invalid) {
      return invalid;
    }
    const audio = this.resolveProjectFile(args.projectPath, args.audioPath);
    if (!existsSync(audio.abs)) {
      return this.createErrorResponse(
        `Audio file does not exist: ${args.audioPath}`,
        ['Ensure the audio path is correct', 'Supported formats: wav, ogg, mp3']
      );
    }

    const params: any = {
      scenePath: args.scenePath,
      nodePath: args.nodePath,
      audioPath: args.audioPath,
    };
    if (args.properties) {
      params.properties = args.properties;
    }
    return await this.runStructuredOperation('load_audio', params, args.projectPath, [
      'The node must be an AudioStreamPlayer, AudioStreamPlayer2D, or AudioStreamPlayer3D (add one with add_node/batch_add_nodes)',
      'Audio files added outside the editor must be imported: run godot --headless --path <project> --import once, or open the project in the editor',
    ]);
  }

  /**
   * Run the MCP server
   */
  async run() {
    try {
      // Detect Godot path before starting the server
      await this.detectGodotPath();

      if (!this.godotPath) {
        console.error('[SERVER] Failed to find a valid Godot executable path');
        console.error('[SERVER] Please set GODOT_PATH environment variable or provide a valid path');
        process.exit(1);
      }

      // Check if the path is valid
      const isValid = await this.isValidGodotPath(this.godotPath);

      if (!isValid) {
        if (this.strictPathValidation) {
          // In strict mode, exit if the path is invalid
          console.error(`[SERVER] Invalid Godot path: ${this.godotPath}`);
          console.error('[SERVER] Please set a valid GODOT_PATH environment variable or provide a valid path');
          process.exit(1);
        } else {
          // In compatibility mode, warn but continue with the default path
          console.error(`[SERVER] Warning: Using potentially invalid Godot path: ${this.godotPath}`);
          console.error('[SERVER] This may cause issues when executing Godot commands');
          console.error('[SERVER] This fallback behavior will be removed in a future version. Set strictPathValidation: true to opt-in to the new behavior.');
        }
      }

      console.error(`[SERVER] Using Godot at: ${this.godotPath}`);

      const transport = new StdioServerTransport();
      await this.server.connect(transport);
      console.error('Godot MCP server running on stdio');
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      console.error('[SERVER] Failed to start:', errorMessage);
      process.exit(1);
    }
  }
}

// Create and run the server
const server = new GodotServer();
server.run().catch((error: unknown) => {
  const errorMessage = error instanceof Error ? error.message : 'Unknown error';
  console.error('Failed to run server:', errorMessage);
  process.exit(1);
});
