#!/usr/bin/env -S godot --headless --script
extends SceneTree

# Debug mode flag
var debug_mode = false

func _init():
    var args = OS.get_cmdline_args()
    
    # Check for debug flag
    debug_mode = "--debug-godot" in args
    
    # Find the script argument and determine the positions of operation and params
    var script_index = args.find("--script")
    if script_index == -1:
        log_error("Could not find --script argument")
        quit(1)
    
    # The operation should be 2 positions after the script path (script_index + 1 is the script path itself)
    var operation_index = script_index + 2
    # The params should be 3 positions after the script path
    var params_index = script_index + 3
    
    if args.size() <= params_index:
        log_error("Usage: godot --headless --script godot_operations.gd <operation> <json_params>")
        log_error("Not enough command-line arguments provided.")
        quit(1)
    
    # Log all arguments for debugging
    log_debug("All arguments: " + str(args))
    log_debug("Script index: " + str(script_index))
    log_debug("Operation index: " + str(operation_index))
    log_debug("Params index: " + str(params_index))
    
    var operation = args[operation_index]
    var params_json = args[params_index]
    
    log_info("Operation: " + operation)
    log_debug("Params JSON: " + params_json)
    
    # Parse JSON using Godot 4.x API
    var json = JSON.new()
    var error = json.parse(params_json)
    var params = null
    
    if error == OK:
        params = json.get_data()
    else:
        log_error("Failed to parse JSON parameters: " + params_json)
        log_error("JSON Error: " + json.get_error_message() + " at line " + str(json.get_error_line()))
        quit(1)
    
    if not params:
        log_error("Failed to parse JSON parameters: " + params_json)
        quit(1)
    
    log_info("Executing operation: " + operation)
    
    # Autoloads are only registered once the first frame has run. Scripts that
    # reference them fail to compile if loaded earlier, and a scene re-saved
    # with such a script silently loses it.
    await process_frame
    
    match operation:
        "create_scene":
            create_scene(params)
        "add_node":
            add_node(params)
        "load_sprite":
            load_sprite(params)
        "export_mesh_library":
            export_mesh_library(params)
        "save_scene":
            save_scene(params)
        "get_uid":
            get_uid(params)
        "resave_resources":
            resave_resources(params)
        "read_scene":
            read_scene(params)
        "get_runtime_scene_tree":
            get_runtime_scene_tree(params)
        "batch_add_nodes":
            batch_add_nodes(params)
        "tilemap_read":
            tilemap_read(params)
        "tilemap_set_cells":
            tilemap_set_cells(params)
        "tilemap_fill_rect":
            tilemap_fill_rect(params)
        "tilemap_copy":
            tilemap_copy(params)
        "tilemap_paste":
            tilemap_paste(params)
        "signal_list":
            signal_list(params)
        "signal_connect":
            signal_connect(params)
        "signal_disconnect":
            signal_disconnect(params)
        "signal_emit":
            signal_emit(params)
        "set_node_properties":
            set_node_properties(params)
        "remove_node":
            remove_node(params)
        "instance_scene":
            instance_scene(params)
        "load_audio":
            load_audio(params)
        "check_scripts":
            check_scripts(params)
        "rename_node":
            rename_node(params)
        "move_node":
            move_node(params)
        "duplicate_node":
            duplicate_node(params)
        "set_node_groups":
            set_node_groups(params)
        "read_resource":
            read_resource(params)
        "create_resource":
            create_resource(params)
        "set_resource_properties":
            set_resource_properties(params)
        "create_sprite_frames":
            create_sprite_frames(params)
        "read_import_options":
            read_import_options(params)
        "set_import_options":
            set_import_options(params)
        _:
            log_error("Unknown operation: " + operation)
            quit(1)
    
    quit()

# Logging functions
func log_debug(message):
    if debug_mode:
        print("[DEBUG] " + message)

func log_info(message):
    print("[INFO] " + message)

func log_error(message):
    printerr("[ERROR] " + message)

# Get a script by registered class name.
# Only looks up names via the project's global class registry. Raw paths
# (e.g. "res://evil.gd") are intentionally not accepted here to prevent
# arbitrary script instantiation from agent-supplied input.
func get_script_by_name(name_of_class):
    if debug_mode:
        print("Attempting to get script for class: " + name_of_class)

    # Search for it in the global class registry if it's a class name
    var global_classes = ProjectSettings.get_global_class_list()
    if debug_mode:
        print("Searching through " + str(global_classes.size()) + " global classes")
    
    for global_class in global_classes:
        var found_name_of_class = global_class["class"]
        var found_path = global_class["path"]
        
        if found_name_of_class == name_of_class:
            if debug_mode:
                print("Found matching class in registry: " + found_name_of_class + " at path: " + found_path)
            var script = load(found_path) as Script
            if script:
                if debug_mode:
                    print("Successfully loaded script from registry")
                return script
            else:
                printerr("Failed to load script from registry path: " + found_path)
                break
    
    printerr("Could not find script for class: " + name_of_class)
    return null

# Instantiate a class by name
func instantiate_class(name_of_class):
    if name_of_class.is_empty():
        printerr("Cannot instantiate class: name is empty")
        return null
    
    var result = null
    if debug_mode:
        print("Attempting to instantiate class: " + name_of_class)
    
    # Check if it's a built-in class
    if ClassDB.class_exists(name_of_class):
        if debug_mode:
            print("Class exists in ClassDB, using ClassDB.instantiate()")
        if ClassDB.can_instantiate(name_of_class):
            result = ClassDB.instantiate(name_of_class)
            if result == null:
                printerr("ClassDB.instantiate() returned null for class: " + name_of_class)
        else:
            printerr("Class exists but cannot be instantiated: " + name_of_class)
            printerr("This may be an abstract class or interface that cannot be directly instantiated")
    else:
        # Try to get the script
        if debug_mode:
            print("Class not found in ClassDB, trying to get script")
        var script = get_script_by_name(name_of_class)
        if script is GDScript:
            if debug_mode:
                print("Found GDScript, creating instance")
            result = script.new()
        else:
            printerr("Failed to get script for class: " + name_of_class)
            return null
    
    if result == null:
        printerr("Failed to instantiate class: " + name_of_class)
    elif debug_mode:
        print("Successfully instantiated class: " + name_of_class + " of type: " + result.get_class())
    
    return result

# Create a new scene with a specified root node type
func create_scene(params):
    print("Creating scene: " + params.scene_path)
    
    # Get project paths and log them for debugging
    var project_res_path = "res://"
    var project_user_path = "user://"
    var global_res_path = ProjectSettings.globalize_path(project_res_path)
    var global_user_path = ProjectSettings.globalize_path(project_user_path)
    
    if debug_mode:
        print("Project paths:")
        print("- res:// path: " + project_res_path)
        print("- user:// path: " + project_user_path)
        print("- Globalized res:// path: " + global_res_path)
        print("- Globalized user:// path: " + global_user_path)
        
        # Print some common environment variables for debugging
        print("Environment variables:")
        var env_vars = ["PATH", "HOME", "USER", "TEMP", "GODOT_PATH"]
        for env_var in env_vars:
            if OS.has_environment(env_var):
                print("  " + env_var + " = " + OS.get_environment(env_var))
    
    # Normalize the scene path
    var full_scene_path = params.scene_path
    if not full_scene_path.begins_with("res://"):
        full_scene_path = "res://" + full_scene_path
    if debug_mode:
        print("Scene path (with res://): " + full_scene_path)
    
    # Convert resource path to an absolute path
    var absolute_scene_path = ProjectSettings.globalize_path(full_scene_path)
    if debug_mode:
        print("Absolute scene path: " + absolute_scene_path)
    
    # Get the scene directory paths
    var scene_dir_res = full_scene_path.get_base_dir()
    var scene_dir_abs = absolute_scene_path.get_base_dir()
    if debug_mode:
        print("Scene directory (resource path): " + scene_dir_res)
        print("Scene directory (absolute path): " + scene_dir_abs)
    
    # Only do extensive testing in debug mode
    if debug_mode:
        # Try to create a simple test file in the project root to verify write access
        var initial_test_file_path = "res://godot_mcp_test_write.tmp"
        var initial_test_file = FileAccess.open(initial_test_file_path, FileAccess.WRITE)
        if initial_test_file:
            initial_test_file.store_string("Test write access")
            initial_test_file.close()
            print("Successfully wrote test file to project root: " + initial_test_file_path)
            
            # Verify the test file exists
            var initial_test_file_exists = FileAccess.file_exists(initial_test_file_path)
            print("Test file exists check: " + str(initial_test_file_exists))
            
            # Clean up the test file
            if initial_test_file_exists:
                var remove_error = DirAccess.remove_absolute(ProjectSettings.globalize_path(initial_test_file_path))
                print("Test file removal result: " + str(remove_error))
        else:
            var write_error = FileAccess.get_open_error()
            printerr("Failed to write test file to project root: " + str(write_error))
            printerr("This indicates a serious permission issue with the project directory")
    
    # Use traditional if-else statement for better compatibility
    var root_node_type = "Node2D"  # Default value
    if params.has("root_node_type"):
        root_node_type = params.root_node_type
    if debug_mode:
        print("Root node type: " + root_node_type)
    
    # Create the root node
    var scene_root = instantiate_class(root_node_type)
    if not scene_root:
        printerr("Failed to instantiate node of type: " + root_node_type)
        printerr("Make sure the class exists and can be instantiated")
        printerr("Check if the class is registered in ClassDB or available as a script")
        quit(1)
    
    scene_root.name = "root"
    if debug_mode:
        print("Root node created with name: " + scene_root.name)
    
    # Set the owner of the root node to itself (important for scene saving)
    scene_root.owner = scene_root
    
    # Pack the scene
    var packed_scene = PackedScene.new()
    var result = packed_scene.pack(scene_root)
    if debug_mode:
        print("Pack result: " + str(result) + " (OK=" + str(OK) + ")")
    
    if result == OK:
        # Only do extensive testing in debug mode
        if debug_mode:
            # First, let's verify we can write to the project directory
            print("Testing write access to project directory...")
            var test_write_path = "res://test_write_access.tmp"
            var test_write_abs = ProjectSettings.globalize_path(test_write_path)
            var test_file = FileAccess.open(test_write_path, FileAccess.WRITE)
            
            if test_file:
                test_file.store_string("Write test")
                test_file.close()
                print("Successfully wrote test file to project directory")
                
                # Clean up test file
                if FileAccess.file_exists(test_write_path):
                    var remove_error = DirAccess.remove_absolute(test_write_abs)
                    print("Test file removal result: " + str(remove_error))
            else:
                var write_error = FileAccess.get_open_error()
                printerr("Failed to write test file to project directory: " + str(write_error))
                printerr("This may indicate permission issues with the project directory")
                # Continue anyway, as the scene directory might still be writable
        
        # Ensure the scene directory exists using DirAccess
        if debug_mode:
            print("Ensuring scene directory exists...")
        
        # Get the scene directory relative to res://
        var scene_dir_relative = scene_dir_res.substr(6)  # Remove "res://" prefix
        if debug_mode:
            print("Scene directory (relative to res://): " + scene_dir_relative)
        
        # Create the directory if needed
        if not scene_dir_relative.is_empty():
            # First check if it exists
            var dir_exists = DirAccess.dir_exists_absolute(scene_dir_abs)
            if debug_mode:
                print("Directory exists check (absolute): " + str(dir_exists))
            
            if not dir_exists:
                if debug_mode:
                    print("Directory doesn't exist, creating: " + scene_dir_relative)
                
                # Try to create the directory using DirAccess
                var dir = DirAccess.open("res://")
                if dir == null:
                    var open_error = DirAccess.get_open_error()
                    printerr("Failed to open res:// directory: " + str(open_error))
                    
                    # Try alternative approach with absolute path
                    if debug_mode:
                        print("Trying alternative directory creation approach...")
                    var make_dir_error = DirAccess.make_dir_recursive_absolute(scene_dir_abs)
                    if debug_mode:
                        print("Make directory result (absolute): " + str(make_dir_error))
                    
                    if make_dir_error != OK:
                        printerr("Failed to create directory using absolute path")
                        printerr("Error code: " + str(make_dir_error))
                        quit(1)
                else:
                    # Create the directory using the DirAccess instance
                    if debug_mode:
                        print("Creating directory using DirAccess: " + scene_dir_relative)
                    var make_dir_error = dir.make_dir_recursive(scene_dir_relative)
                    if debug_mode:
                        print("Make directory result: " + str(make_dir_error))
                    
                    if make_dir_error != OK:
                        printerr("Failed to create directory: " + scene_dir_relative)
                        printerr("Error code: " + str(make_dir_error))
                        quit(1)
                
                # Verify the directory was created
                dir_exists = DirAccess.dir_exists_absolute(scene_dir_abs)
                if debug_mode:
                    print("Directory exists check after creation: " + str(dir_exists))
                
                if not dir_exists:
                    printerr("Directory reported as created but does not exist: " + scene_dir_abs)
                    printerr("This may indicate a problem with path resolution or permissions")
                    quit(1)
            elif debug_mode:
                print("Directory already exists: " + scene_dir_abs)
        
        # Save the scene
        if debug_mode:
            print("Saving scene to: " + full_scene_path)
        var save_error = ResourceSaver.save(packed_scene, full_scene_path)
        if debug_mode:
            print("Save result: " + str(save_error) + " (OK=" + str(OK) + ")")
        
        if save_error == OK:
            # Only do extensive testing in debug mode
            if debug_mode:
                # Wait a moment to ensure file system has time to complete the write
                print("Waiting for file system to complete write operation...")
                OS.delay_msec(500)  # 500ms delay
                
                # Verify the file was actually created using multiple methods
                var file_check_abs = FileAccess.file_exists(absolute_scene_path)
                print("File exists check (absolute path): " + str(file_check_abs))
                
                var file_check_res = FileAccess.file_exists(full_scene_path)
                print("File exists check (resource path): " + str(file_check_res))
                
                var res_exists = ResourceLoader.exists(full_scene_path)
                print("Resource exists check: " + str(res_exists))
                
                # If file doesn't exist by absolute path, try to create a test file in the same directory
                if not file_check_abs and not file_check_res:
                    printerr("Scene file not found after save. Trying to diagnose the issue...")
                    
                    # Try to write a test file to the same directory
                    var test_scene_file_path = scene_dir_res + "/test_scene_file.tmp"
                    var test_scene_file = FileAccess.open(test_scene_file_path, FileAccess.WRITE)
                    
                    if test_scene_file:
                        test_scene_file.store_string("Test scene directory write")
                        test_scene_file.close()
                        print("Successfully wrote test file to scene directory: " + test_scene_file_path)
                        
                        # Check if the test file exists
                        var test_file_exists = FileAccess.file_exists(test_scene_file_path)
                        print("Test file exists: " + str(test_file_exists))
                        
                        if test_file_exists:
                            # Directory is writable, so the issue is with scene saving
                            printerr("Directory is writable but scene file wasn't created.")
                            printerr("This suggests an issue with ResourceSaver.save() or the packed scene.")
                            
                            # Try saving with a different approach
                            print("Trying alternative save approach...")
                            var alt_save_error = ResourceSaver.save(packed_scene, test_scene_file_path + ".tscn")
                            print("Alternative save result: " + str(alt_save_error))
                            
                            # Clean up test files
                            DirAccess.remove_absolute(ProjectSettings.globalize_path(test_scene_file_path))
                            if alt_save_error == OK:
                                DirAccess.remove_absolute(ProjectSettings.globalize_path(test_scene_file_path + ".tscn"))
                        else:
                            printerr("Test file couldn't be verified. This suggests filesystem access issues.")
                    else:
                        var write_error = FileAccess.get_open_error()
                        printerr("Failed to write test file to scene directory: " + str(write_error))
                        printerr("This confirms there are permission or path issues with the scene directory.")
                    
                    # Return error since we couldn't create the scene file
                    printerr("Failed to create scene: " + params.scene_path)
                    quit(1)
                
                # If we get here, at least one of our file checks passed
                if file_check_abs or file_check_res or res_exists:
                    print("Scene file verified to exist!")
                    
                    # Try to load the scene to verify it's valid
                    var test_load = ResourceLoader.load(full_scene_path)
                    if test_load:
                        print("Scene created and verified successfully at: " + params.scene_path)
                        print("Scene file can be loaded correctly.")
                    else:
                        print("Scene file exists but cannot be loaded. It may be corrupted or incomplete.")
                        # Continue anyway since the file exists
                    
                    print("Scene created successfully at: " + params.scene_path)
                else:
                    printerr("All file existence checks failed despite successful save operation.")
                    printerr("This indicates a serious issue with file system access or path resolution.")
                    quit(1)
            else:
                # In non-debug mode, just check if the file exists
                var file_exists = FileAccess.file_exists(full_scene_path)
                if file_exists:
                    print("Scene created successfully at: " + params.scene_path)
                else:
                    printerr("Failed to create scene: " + params.scene_path)
                    quit(1)
        else:
            # Handle specific error codes
            var error_message = "Failed to save scene. Error code: " + str(save_error)
            
            if save_error == ERR_CANT_CREATE:
                error_message += " (ERR_CANT_CREATE - Cannot create the scene file)"
            elif save_error == ERR_CANT_OPEN:
                error_message += " (ERR_CANT_OPEN - Cannot open the scene file for writing)"
            elif save_error == ERR_FILE_CANT_WRITE:
                error_message += " (ERR_FILE_CANT_WRITE - Cannot write to the scene file)"
            elif save_error == ERR_FILE_NO_PERMISSION:
                error_message += " (ERR_FILE_NO_PERMISSION - No permission to write the scene file)"
            
            printerr(error_message)
            quit(1)
    else:
        printerr("Failed to pack scene: " + str(result))
        printerr("Error code: " + str(result))
        quit(1)

# Add a node to an existing scene
func add_node(params):
    print("Adding node to scene: " + params.scene_path)
    
    var full_scene_path = params.scene_path
    if not full_scene_path.begins_with("res://"):
        full_scene_path = "res://" + full_scene_path
    if debug_mode:
        print("Scene path (with res://): " + full_scene_path)
    
    var absolute_scene_path = ProjectSettings.globalize_path(full_scene_path)
    if debug_mode:
        print("Absolute scene path: " + absolute_scene_path)
    
    if not FileAccess.file_exists(absolute_scene_path):
        printerr("Scene file does not exist at: " + absolute_scene_path)
        quit(1)
    
    var scene = load(full_scene_path)
    if not scene:
        printerr("Failed to load scene: " + full_scene_path)
        quit(1)
    if not guard_scene_dependencies(full_scene_path):
        return
    
    if debug_mode:
        print("Scene loaded successfully")
    var scene_root = scene.instantiate()
    if debug_mode:
        print("Scene instantiated")
    
    # Use traditional if-else statement for better compatibility
    var parent_path = "root"  # Default value
    if params.has("parent_node_path"):
        parent_path = params.parent_node_path
    if debug_mode:
        print("Parent path: " + parent_path)
    
    var parent = scene_root
    if parent_path != "root":
        parent = scene_root.get_node(parent_path.replace("root/", ""))
        if not parent:
            printerr("Parent node not found: " + parent_path)
            quit(1)
    if debug_mode:
        print("Parent node found: " + parent.name)
    
    if debug_mode:
        print("Instantiating node of type: " + params.node_type)
    var new_node = instantiate_class(params.node_type)
    if not new_node:
        printerr("Failed to instantiate node of type: " + params.node_type)
        printerr("Make sure the class exists and can be instantiated")
        printerr("Check if the class is registered in ClassDB or available as a script")
        quit(1)
    new_node.name = params.node_name
    if debug_mode:
        print("New node created with name: " + new_node.name)
    
    if params.has("properties"):
        if debug_mode:
            print("Setting properties on node")
        var properties = params.properties
        for property in properties:
            if debug_mode:
                print("Setting property: " + property + " = " + str(properties[property]))
            var value = properties[property]
            if typeof(value) == TYPE_STRING and value.begins_with("res://"):
                value = load(value)
                if debug_mode:
                    print("Loaded resource for property: " + property + " -> " + str(value))
            new_node.set(property, value)
    
    parent.add_child(new_node)
    new_node.owner = scene_root
    if debug_mode:
        print("Node added to parent and ownership set")
    
    var packed_scene = PackedScene.new()
    var result = packed_scene.pack(scene_root)
    if debug_mode:
        print("Pack result: " + str(result) + " (OK=" + str(OK) + ")")
    
    if result == OK:
        if debug_mode:
            print("Saving scene to: " + absolute_scene_path)
        var save_error = save_preserving_uid(packed_scene, absolute_scene_path)
        if debug_mode:
            print("Save result: " + str(save_error) + " (OK=" + str(OK) + ")")
        if save_error == OK:
            if debug_mode:
                var file_check_after = FileAccess.file_exists(absolute_scene_path)
                print("File exists check after save: " + str(file_check_after))
                if file_check_after:
                    print("Node '" + params.node_name + "' of type '" + params.node_type + "' added successfully")
                else:
                    printerr("File reported as saved but does not exist at: " + absolute_scene_path)
            else:
                print("Node '" + params.node_name + "' of type '" + params.node_type + "' added successfully")
        else:
            printerr("Failed to save scene: " + str(save_error))
    else:
        printerr("Failed to pack scene: " + str(result))

# Load a sprite into a Sprite2D node
func load_sprite(params):
    print("Loading sprite into scene: " + params.scene_path)
    
    # Ensure the scene path starts with res:// for Godot's resource system
    var full_scene_path = params.scene_path
    if not full_scene_path.begins_with("res://"):
        full_scene_path = "res://" + full_scene_path
    
    if debug_mode:
        print("Full scene path (with res://): " + full_scene_path)
    
    # Check if the scene file exists
    var file_check = FileAccess.file_exists(full_scene_path)
    if debug_mode:
        print("Scene file exists check: " + str(file_check))
    
    if not file_check:
        printerr("Scene file does not exist at: " + full_scene_path)
        # Get the absolute path for reference
        var absolute_path = ProjectSettings.globalize_path(full_scene_path)
        printerr("Absolute file path that doesn't exist: " + absolute_path)
        quit(1)
    
    # Ensure the texture path starts with res:// for Godot's resource system
    var full_texture_path = params.texture_path
    if not full_texture_path.begins_with("res://"):
        full_texture_path = "res://" + full_texture_path
    
    if debug_mode:
        print("Full texture path (with res://): " + full_texture_path)
    
    # Load the scene
    var scene = load(full_scene_path)
    if not scene:
        printerr("Failed to load scene: " + full_scene_path)
        quit(1)
    if not guard_scene_dependencies(full_scene_path):
        return
    
    if debug_mode:
        print("Scene loaded successfully")
    
    # Instance the scene
    var scene_root = scene.instantiate()
    if debug_mode:
        print("Scene instantiated")
    
    # Find the sprite node
    var node_path = params.node_path
    if debug_mode:
        print("Original node path: " + node_path)
    
    if node_path.begins_with("root/"):
        node_path = node_path.substr(5)  # Remove "root/" prefix
        if debug_mode:
            print("Node path after removing 'root/' prefix: " + node_path)
    
    var sprite_node = null
    if node_path == "":
        # If no node path, assume root is the sprite
        sprite_node = scene_root
        if debug_mode:
            print("Using root node as sprite node")
    else:
        sprite_node = scene_root.get_node(node_path)
        if sprite_node and debug_mode:
            print("Found sprite node: " + sprite_node.name)
    
    if not sprite_node:
        printerr("Node not found: " + params.node_path)
        quit(1)
    
    # Check if the node is a Sprite2D or compatible type
    if debug_mode:
        print("Node class: " + sprite_node.get_class())
    if not (sprite_node is Sprite2D or sprite_node is Sprite3D or sprite_node is TextureRect):
        printerr("Node is not a sprite-compatible type: " + sprite_node.get_class())
        quit(1)
    
    # Load the texture
    if debug_mode:
        print("Loading texture from: " + full_texture_path)
    var texture = load(full_texture_path)
    if not texture:
        printerr("Failed to load texture: " + full_texture_path)
        quit(1)
    
    if debug_mode:
        print("Texture loaded successfully")
    
    # Set the texture on the sprite
    if sprite_node is Sprite2D or sprite_node is Sprite3D:
        sprite_node.texture = texture
        if debug_mode:
            print("Set texture on Sprite2D/Sprite3D node")
    elif sprite_node is TextureRect:
        sprite_node.texture = texture
        if debug_mode:
            print("Set texture on TextureRect node")
    
    # Save the modified scene
    var packed_scene = PackedScene.new()
    var result = packed_scene.pack(scene_root)
    if debug_mode:
        print("Pack result: " + str(result) + " (OK=" + str(OK) + ")")
    
    if result == OK:
        if debug_mode:
            print("Saving scene to: " + full_scene_path)
        var error = save_preserving_uid(packed_scene, full_scene_path)
        if debug_mode:
            print("Save result: " + str(error) + " (OK=" + str(OK) + ")")
        
        if error == OK:
            # Verify the file was actually updated
            if debug_mode:
                var file_check_after = FileAccess.file_exists(full_scene_path)
                print("File exists check after save: " + str(file_check_after))
                
                if file_check_after:
                    print("Sprite loaded successfully with texture: " + full_texture_path)
                    # Get the absolute path for reference
                    var absolute_path = ProjectSettings.globalize_path(full_scene_path)
                    print("Absolute file path: " + absolute_path)
                else:
                    printerr("File reported as saved but does not exist at: " + full_scene_path)
            else:
                print("Sprite loaded successfully with texture: " + full_texture_path)
        else:
            printerr("Failed to save scene: " + str(error))
    else:
        printerr("Failed to pack scene: " + str(result))

# Export a scene as a MeshLibrary resource
func export_mesh_library(params):
    print("Exporting MeshLibrary from scene: " + params.scene_path)
    
    # Ensure the scene path starts with res:// for Godot's resource system
    var full_scene_path = params.scene_path
    if not full_scene_path.begins_with("res://"):
        full_scene_path = "res://" + full_scene_path
    
    if debug_mode:
        print("Full scene path (with res://): " + full_scene_path)
    
    # Ensure the output path starts with res:// for Godot's resource system
    var full_output_path = params.output_path
    if not full_output_path.begins_with("res://"):
        full_output_path = "res://" + full_output_path
    
    if debug_mode:
        print("Full output path (with res://): " + full_output_path)
    
    # Check if the scene file exists
    var file_check = FileAccess.file_exists(full_scene_path)
    if debug_mode:
        print("Scene file exists check: " + str(file_check))
    
    if not file_check:
        printerr("Scene file does not exist at: " + full_scene_path)
        # Get the absolute path for reference
        var absolute_path = ProjectSettings.globalize_path(full_scene_path)
        printerr("Absolute file path that doesn't exist: " + absolute_path)
        quit(1)
    
    # Load the scene
    if debug_mode:
        print("Loading scene from: " + full_scene_path)
    var scene = load(full_scene_path)
    if not scene:
        printerr("Failed to load scene: " + full_scene_path)
        quit(1)
    
    if debug_mode:
        print("Scene loaded successfully")
    
    # Instance the scene
    var scene_root = scene.instantiate()
    if debug_mode:
        print("Scene instantiated")
    
    # Create a new MeshLibrary
    var mesh_library = MeshLibrary.new()
    if debug_mode:
        print("Created new MeshLibrary")
    
    # Get mesh item names if provided
    var mesh_item_names = params.mesh_item_names if params.has("mesh_item_names") else []
    var use_specific_items = mesh_item_names.size() > 0
    
    if debug_mode:
        if use_specific_items:
            print("Using specific mesh items: " + str(mesh_item_names))
        else:
            print("Using all mesh items in the scene")
    
    # Process all child nodes
    var item_id = 0
    if debug_mode:
        print("Processing child nodes...")
    
    for child in scene_root.get_children():
        if debug_mode:
            print("Checking child node: " + child.name)
        
        # Skip if not using all items and this item is not in the list
        if use_specific_items and not (child.name in mesh_item_names):
            if debug_mode:
                print("Skipping node " + child.name + " (not in specified items list)")
            continue
            
        # Check if the child has a mesh
        var mesh_instance = null
        if child is MeshInstance3D:
            mesh_instance = child
            if debug_mode:
                print("Node " + child.name + " is a MeshInstance3D")
        else:
            # Try to find a MeshInstance3D in the child's descendants
            if debug_mode:
                print("Searching for MeshInstance3D in descendants of " + child.name)
            for descendant in child.get_children():
                if descendant is MeshInstance3D:
                    mesh_instance = descendant
                    if debug_mode:
                        print("Found MeshInstance3D in descendant: " + descendant.name)
                    break
        
        if mesh_instance and mesh_instance.mesh:
            if debug_mode:
                print("Adding mesh: " + child.name)
            
            # Add the mesh to the library
            mesh_library.create_item(item_id)
            mesh_library.set_item_name(item_id, child.name)
            mesh_library.set_item_mesh(item_id, mesh_instance.mesh)
            if debug_mode:
                print("Added mesh to library with ID: " + str(item_id))
            
            # Add collision shape if available
            var collision_added = false
            for collision_child in child.get_children():
                if collision_child is CollisionShape3D and collision_child.shape:
                    mesh_library.set_item_shapes(item_id, [collision_child.shape])
                    if debug_mode:
                        print("Added collision shape from: " + collision_child.name)
                    collision_added = true
                    break
            
            if debug_mode and not collision_added:
                print("No collision shape found for mesh: " + child.name)
            
            # Add preview if available
            if mesh_instance.mesh:
                mesh_library.set_item_preview(item_id, mesh_instance.mesh)
                if debug_mode:
                    print("Added preview for mesh: " + child.name)
            
            item_id += 1
        elif debug_mode:
            print("Node " + child.name + " has no valid mesh")
    
    if debug_mode:
        print("Processed " + str(item_id) + " meshes")
    
    # Create directory if it doesn't exist
    var dir = DirAccess.open("res://")
    if dir == null:
        printerr("Failed to open res:// directory")
        printerr("DirAccess error: " + str(DirAccess.get_open_error()))
        quit(1)
        
    var output_dir = full_output_path.get_base_dir()
    if debug_mode:
        print("Output directory: " + output_dir)
    
    if output_dir != "res://" and not dir.dir_exists(output_dir.substr(6)):  # Remove "res://" prefix
        if debug_mode:
            print("Creating directory: " + output_dir)
        var error = dir.make_dir_recursive(output_dir.substr(6))  # Remove "res://" prefix
        if error != OK:
            printerr("Failed to create directory: " + output_dir + ", error: " + str(error))
            quit(1)
    
    # Save the mesh library
    if item_id > 0:
        if debug_mode:
            print("Saving MeshLibrary to: " + full_output_path)
        var error = ResourceSaver.save(mesh_library, full_output_path)
        if debug_mode:
            print("Save result: " + str(error) + " (OK=" + str(OK) + ")")
        
        if error == OK:
            # Verify the file was actually created
            if debug_mode:
                var file_check_after = FileAccess.file_exists(full_output_path)
                print("File exists check after save: " + str(file_check_after))
                
                if file_check_after:
                    print("MeshLibrary exported successfully with " + str(item_id) + " items to: " + full_output_path)
                    # Get the absolute path for reference
                    var absolute_path = ProjectSettings.globalize_path(full_output_path)
                    print("Absolute file path: " + absolute_path)
                else:
                    printerr("File reported as saved but does not exist at: " + full_output_path)
            else:
                print("MeshLibrary exported successfully with " + str(item_id) + " items to: " + full_output_path)
        else:
            printerr("Failed to save MeshLibrary: " + str(error))
    else:
        printerr("No valid meshes found in the scene")

# Find files with a specific extension recursively
func find_files(path, extension):
    var files = []
    var dir = DirAccess.open(path)
    
    if dir:
        dir.list_dir_begin()
        var file_name = dir.get_next()
        
        while file_name != "":
            if dir.current_is_dir() and not file_name.begins_with("."):
                files.append_array(find_files(path + file_name + "/", extension))
            elif file_name.ends_with(extension):
                files.append(path + file_name)
            
            file_name = dir.get_next()
    
    return files

# Get UID for a specific file
func get_uid(params):
    if not params.has("file_path"):
        printerr("File path is required")
        quit(1)
    
    # Ensure the file path starts with res:// for Godot's resource system
    var file_path = params.file_path
    if not file_path.begins_with("res://"):
        file_path = "res://" + file_path
    
    print("Getting UID for file: " + file_path)
    if debug_mode:
        print("Full file path (with res://): " + file_path)
    
    # Get the absolute path for reference
    var absolute_path = ProjectSettings.globalize_path(file_path)
    if debug_mode:
        print("Absolute file path: " + absolute_path)
    
    # Ensure the file exists
    var file_check = FileAccess.file_exists(file_path)
    if debug_mode:
        print("File exists check: " + str(file_check))
    
    if not file_check:
        printerr("File does not exist at: " + file_path)
        printerr("Absolute file path that doesn't exist: " + absolute_path)
        quit(1)
    
    # Check if the UID file exists
    var uid_path = file_path + ".uid"
    if debug_mode:
        print("UID file path: " + uid_path)
    
    var uid_check = FileAccess.file_exists(uid_path)
    if debug_mode:
        print("UID file exists check: " + str(uid_check))
    
    var f = FileAccess.open(uid_path, FileAccess.READ)
    
    if f:
        # Read the UID content
        var uid_content = f.get_as_text()
        f.close()
        if debug_mode:
            print("UID content read successfully")
        
        # Return the UID content
        var result = {
            "file": file_path,
            "absolutePath": absolute_path,
            "uid": uid_content.strip_edges(),
            "exists": true
        }
        if debug_mode:
            print("UID result: " + JSON.stringify(result))
        print(JSON.stringify(result))
    else:
        if debug_mode:
            print("UID file does not exist or could not be opened")
        
        # UID file doesn't exist
        var result = {
            "file": file_path,
            "absolutePath": absolute_path,
            "exists": false,
            "message": "UID file does not exist for this file. Use resave_resources to generate UIDs."
        }
        if debug_mode:
            print("UID result: " + JSON.stringify(result))
        print(JSON.stringify(result))

# Resave all resources to update UID references
func resave_resources(params):
    print("Resaving all resources to update UID references...")
    
    # Get project path if provided
    var project_path = "res://"
    if params.has("project_path"):
        project_path = params.project_path
        if not project_path.begins_with("res://"):
            project_path = "res://" + project_path
        if not project_path.ends_with("/"):
            project_path += "/"
    
    if debug_mode:
        print("Using project path: " + project_path)
    
    # Get all .tscn files
    if debug_mode:
        print("Searching for scene files in: " + project_path)
    var scenes = find_files(project_path, ".tscn")
    if debug_mode:
        print("Found " + str(scenes.size()) + " scenes")
    
    # Resave each scene
    var success_count = 0
    var error_count = 0
    
    for scene_path in scenes:
        if debug_mode:
            print("Processing scene: " + scene_path)
        
        # Check if the scene file exists
        var file_check = FileAccess.file_exists(scene_path)
        if debug_mode:
            print("Scene file exists check: " + str(file_check))
        
        if not file_check:
            printerr("Scene file does not exist at: " + scene_path)
            error_count += 1
            continue
        
        # Load the scene
        var dep_problems = scene_dependency_problems(scene_path)
        if dep_problems.size() > 0:
            error_count += 1
            printerr("Skipping " + scene_path + " (resaving would drop dependencies that fail to load): " + "; ".join(dep_problems))
            continue
        var scene = load(scene_path)
        if scene:
            if debug_mode:
                print("Scene loaded successfully, saving...")
            var error = save_preserving_uid(scene, scene_path)
            if debug_mode:
                print("Save result: " + str(error) + " (OK=" + str(OK) + ")")
            
            if error == OK:
                success_count += 1
                if debug_mode:
                    print("Scene saved successfully: " + scene_path)
                
                    # Verify the file was actually updated
                    var file_check_after = FileAccess.file_exists(scene_path)
                    print("File exists check after save: " + str(file_check_after))
                
                    if not file_check_after:
                        printerr("File reported as saved but does not exist at: " + scene_path)
            else:
                error_count += 1
                printerr("Failed to save: " + scene_path + ", error: " + str(error))
        else:
            error_count += 1
            printerr("Failed to load: " + scene_path)
    
    # Get all .gd and .shader files
    if debug_mode:
        print("Searching for script and shader files in: " + project_path)
    var scripts = find_files(project_path, ".gd") + find_files(project_path, ".shader") + find_files(project_path, ".gdshader")
    if debug_mode:
        print("Found " + str(scripts.size()) + " scripts/shaders")
    
    # Check for missing .uid files
    var missing_uids = 0
    var generated_uids = 0
    
    for script_path in scripts:
        if debug_mode:
            print("Checking UID for: " + script_path)
        var uid_path = script_path + ".uid"
        
        var uid_check = FileAccess.file_exists(uid_path)
        if debug_mode:
            print("UID file exists check: " + str(uid_check))
        
        var f = FileAccess.open(uid_path, FileAccess.READ)
        if not f:
            missing_uids += 1
            if debug_mode:
                print("Missing UID file for: " + script_path + ", generating...")
            
            # Force a save to generate UID
            var res = load(script_path)
            if res:
                var error = ResourceSaver.save(res, script_path)
                if debug_mode:
                    print("Save result: " + str(error) + " (OK=" + str(OK) + ")")
                
                if error == OK:
                    generated_uids += 1
                    if debug_mode:
                        print("Generated UID for: " + script_path)
                    
                        # Verify the UID file was actually created
                        var uid_check_after = FileAccess.file_exists(uid_path)
                        print("UID file exists check after save: " + str(uid_check_after))
                    
                        if not uid_check_after:
                            printerr("UID file reported as generated but does not exist at: " + uid_path)
                else:
                    printerr("Failed to generate UID for: " + script_path + ", error: " + str(error))
            else:
                printerr("Failed to load resource: " + script_path)
        elif debug_mode:
            print("UID file already exists for: " + script_path)
    
    if debug_mode:
        print("Summary:")
        print("- Scenes processed: " + str(scenes.size()))
        print("- Scenes successfully saved: " + str(success_count))
        print("- Scenes with errors: " + str(error_count))
        print("- Scripts/shaders missing UIDs: " + str(missing_uids))
        print("- UIDs successfully generated: " + str(generated_uids))
    print("Resave operation complete")

# Save changes to a scene file
func save_scene(params):
    print("Saving scene: " + params.scene_path)
    
    # Ensure the scene path starts with res:// for Godot's resource system
    var full_scene_path = params.scene_path
    if not full_scene_path.begins_with("res://"):
        full_scene_path = "res://" + full_scene_path
    
    if debug_mode:
        print("Full scene path (with res://): " + full_scene_path)
    
    # Check if the scene file exists
    var file_check = FileAccess.file_exists(full_scene_path)
    if debug_mode:
        print("Scene file exists check: " + str(file_check))
    
    if not file_check:
        printerr("Scene file does not exist at: " + full_scene_path)
        # Get the absolute path for reference
        var absolute_path = ProjectSettings.globalize_path(full_scene_path)
        printerr("Absolute file path that doesn't exist: " + absolute_path)
        quit(1)
    
    # Load the scene
    var scene = load(full_scene_path)
    if not scene:
        printerr("Failed to load scene: " + full_scene_path)
        quit(1)
    if not guard_scene_dependencies(full_scene_path):
        return
    
    if debug_mode:
        print("Scene loaded successfully")
    
    # Instance the scene
    var scene_root = scene.instantiate()
    if debug_mode:
        print("Scene instantiated")
    
    # Determine save path
    var save_path = params.new_path if params.has("new_path") else full_scene_path
    if params.has("new_path") and not save_path.begins_with("res://"):
        save_path = "res://" + save_path
    
    if debug_mode:
        print("Save path: " + save_path)
    
    # Create directory if it doesn't exist
    if params.has("new_path"):
        var dir = DirAccess.open("res://")
        if dir == null:
            printerr("Failed to open res:// directory")
            printerr("DirAccess error: " + str(DirAccess.get_open_error()))
            quit(1)
            
        var scene_dir = save_path.get_base_dir()
        if debug_mode:
            print("Scene directory: " + scene_dir)
        
        if scene_dir != "res://" and not dir.dir_exists(scene_dir.substr(6)):  # Remove "res://" prefix
            if debug_mode:
                print("Creating directory: " + scene_dir)
            var error = dir.make_dir_recursive(scene_dir.substr(6))  # Remove "res://" prefix
            if error != OK:
                printerr("Failed to create directory: " + scene_dir + ", error: " + str(error))
                quit(1)
    
    # Create a packed scene
    var packed_scene = PackedScene.new()
    var result = packed_scene.pack(scene_root)
    if debug_mode:
        print("Pack result: " + str(result) + " (OK=" + str(OK) + ")")
    
    if result == OK:
        if debug_mode:
            print("Saving scene to: " + save_path)
        var error = save_preserving_uid(packed_scene, save_path)
        if debug_mode:
            print("Save result: " + str(error) + " (OK=" + str(OK) + ")")
        
        if error == OK:
            # Verify the file was actually created/updated
            if debug_mode:
                var file_check_after = FileAccess.file_exists(save_path)
                print("File exists check after save: " + str(file_check_after))
                
                if file_check_after:
                    print("Scene saved successfully to: " + save_path)
                    # Get the absolute path for reference
                    var absolute_path = ProjectSettings.globalize_path(save_path)
                    print("Absolute file path: " + absolute_path)
                else:
                    printerr("File reported as saved but does not exist at: " + save_path)
            else:
                print("Scene saved successfully to: " + save_path)
        else:
            printerr("Failed to save scene: " + str(error))
    else:
        printerr("Failed to pack scene: " + str(result))

# ============================================================
# Fork additions: structured read/write, tilemap, and signal ops
# ============================================================

# Print a machine-parseable result line for the MCP server to extract.
# All fork-added operations report through this instead of free-form prints.
func output_result(result):
    print("GODOT_MCP_RESULT:" + JSON.stringify(result))

# Print a structured failure and request a non-zero exit.
# Callers must return immediately afterwards: quit() does not halt execution.
func fail_op(message):
    printerr("[ERROR] " + message)
    output_result({"success": false, "error": message})
    quit(1)

func normalize_res_path(path):
    if path.begins_with("res://"):
        return path
    return "res://" + path

# Resolve "root/Child/Sub" style node paths against an instantiated scene root
func resolve_node(scene_root, node_path):
    if node_path == null or node_path == "" or node_path == "root" or node_path == ".":
        return scene_root
    var p = str(node_path)
    if p.begins_with("root/"):
        p = p.substr(5)
    return scene_root.get_node_or_null(p)

# Load a scene file, or report a structured failure and return null
# A scene that depends on something that fails to load (a script with a compile
# error, a texture that was never imported, a missing file) loads with that
# property silently null, and re-saving it would then drop the reference for
# good. Detect that up front and refuse instead.
func scene_dependency_problems(scene_path):
    var problems = []
    for dep in ResourceLoader.get_dependencies(scene_path):
        var text = str(dep)
        var at = text.rfind("res://")
        if at == -1:
            problems.append(text + " (path could not be resolved)")
            continue
        var res_path = text.substr(at)
        var loaded = ResourceLoader.load(res_path)
        if loaded == null:
            if FileAccess.file_exists(res_path):
                problems.append(res_path + " (fails to load: compile error, or not imported yet)")
            else:
                problems.append(res_path + " (file is missing)")
        elif loaded is GDScript:
            var abstract_script = loaded.has_method("is_abstract") and loaded.is_abstract()
            if not loaded.can_instantiate() and not abstract_script:
                problems.append(res_path + " (script has errors)")
    return problems

# Returns true when it is safe to load, edit, and re-save this scene
func guard_scene_dependencies(scene_path):
    var problems = scene_dependency_problems(scene_path)
    if problems.size() == 0:
        return true
    fail_op("Failed to edit " + scene_path + ": it depends on resources that fail to load, and saving would silently drop them from the scene. Fix these first (check_scripts for script errors, run_import for unimported assets, validate_project for missing files): " + "; ".join(problems))
    return false

func load_scene_checked(scene_path):
    var full_path = normalize_res_path(scene_path)
    if not FileAccess.file_exists(full_path):
        fail_op("Scene file does not exist: " + full_path)
        return null
    if not guard_scene_dependencies(full_path):
        return null
    var scene = load(full_path)
    if not (scene is PackedScene):
        fail_op("Not a valid scene: " + full_path)
        return null
    return scene

# The UID a text scene/resource declares in its header line
func text_header_uid(path):
    var local = ProjectSettings.localize_path(path)
    if not (local.ends_with(".tscn") or local.ends_with(".tres")):
        return ""
    if not FileAccess.file_exists(local):
        return ""
    var f = FileAccess.open(local, FileAccess.READ)
    if f == null:
        return ""
    var first_line = f.get_line()
    f.close()
    var marker = "uid=\""
    var at = first_line.find(marker)
    if at == -1:
        return ""
    var rest = first_line.substr(at + marker.length())
    return rest.substr(0, rest.find("\""))

# ResourceSaver only writes a UID header if the project's UID cache already knows
# the file, and that cache lives in .godot/ (not in git), so after a fresh clone a
# plain save silently strips UIDs and breaks uid:// references. Carry the
# existing header across the save.
func save_preserving_uid(res, path):
    var uid_text = text_header_uid(path)
    var err = ResourceSaver.save(res, path)
    if err == OK and uid_text != "" and text_header_uid(path) == "":
        restore_header_uid(path, uid_text)
    return err

# Re-add the uid to the header line verbatim (going through the numeric ID and back
# could alter an identifier that Godot did not generate)
func restore_header_uid(path, uid_text):
    var local = ProjectSettings.localize_path(path)
    var text = FileAccess.get_file_as_string(local)
    var newline = text.find("\n")
    if newline == -1:
        return
    var first_line = text.substr(0, newline)
    if not first_line.ends_with("]"):
        return
    var f = FileAccess.open(local, FileAccess.WRITE)
    if f == null:
        return
    f.store_string(first_line.substr(0, first_line.length() - 1) + " uid=\"" + uid_text + "\"]" + text.substr(newline))
    f.close()

# Pack and save a scene root back to disk. Returns true on success.
func save_scene_root(scene_root, full_path):
    var packed_scene = PackedScene.new()
    var result = packed_scene.pack(scene_root)
    if result != OK:
        fail_op("Failed to pack scene: error " + str(result))
        return false
    var save_error = save_preserving_uid(packed_scene, full_path)
    if save_error != OK:
        fail_op("Failed to save scene: error " + str(save_error))
        return false
    return true

# Serialize a property value into something JSON-representable.
# Math types (Vector2, Color, ...) become var_to_str strings; resources become their path.
func serialize_value(value):
    match typeof(value):
        TYPE_NIL, TYPE_BOOL, TYPE_INT, TYPE_FLOAT, TYPE_STRING:
            return value
        TYPE_STRING_NAME, TYPE_NODE_PATH:
            return str(value)
        TYPE_OBJECT:
            if value == null:
                return null
            if value is Resource and value.resource_path != "":
                return value.resource_path
            return "<" + value.get_class() + ">"
        TYPE_DICTIONARY:
            var d = {}
            for k in value:
                d[str(k)] = serialize_value(value[k])
            return d
        TYPE_ARRAY:
            var a = []
            for v in value:
                a.append(serialize_value(v))
            return a
        _:
            return var_to_str(value)

# Coerce a JSON-supplied property value to the type the node's property expects.
# Arrays of numbers become Vector2/Vector2i/Vector3/Color based on the current value's type;
# "res://" strings are loaded as resources.
func coerce_property_value(node, property, value):
    if typeof(value) == TYPE_STRING and value.begins_with("res://"):
        return load(value)
    if typeof(value) == TYPE_ARRAY:
        var current = node.get(property)
        match typeof(current):
            TYPE_VECTOR2:
                if value.size() == 2:
                    return Vector2(value[0], value[1])
            TYPE_VECTOR2I:
                if value.size() == 2:
                    return Vector2i(int(value[0]), int(value[1]))
            TYPE_VECTOR3:
                if value.size() == 3:
                    return Vector3(value[0], value[1], value[2])
            TYPE_VECTOR3I:
                if value.size() == 3:
                    return Vector3i(int(value[0]), int(value[1]), int(value[2]))
            TYPE_COLOR:
                if value.size() >= 3:
                    var alpha = 1.0
                    if value.size() > 3:
                        alpha = value[3]
                    return Color(value[0], value[1], value[2], alpha)
    return value

# Read a scene file's node tree without instantiating it (no script side effects).
# Uses SceneState, so properties are exactly the overrides stored in the .tscn.
func read_scene(params):
    var full_path = normalize_res_path(params.scene_path)
    if not FileAccess.file_exists(full_path):
        fail_op("Scene file does not exist: " + full_path)
        return
    var packed = load(full_path)
    if not (packed is PackedScene):
        fail_op("Not a valid scene: " + full_path)
        return
    var state = packed.get_state()
    var node_map = {}
    var root_entry = null
    for i in range(state.get_node_count()):
        var np = str(state.get_node_path(i))
        var entry = {
            "name": str(state.get_node_name(i)),
            "type": state.get_node_type(i),
            "path": np,
            "properties": {},
            "children": []
        }
        var inst = state.get_node_instance(i)
        if inst != null:
            entry["instance"] = inst.resource_path
            if entry["type"] == "":
                entry["type"] = "<instance>"
        var groups = state.get_node_groups(i)
        if groups.size() > 0:
            var group_names = []
            for g in groups:
                group_names.append(str(g))
            entry["groups"] = group_names
        for j in range(state.get_node_property_count(i)):
            var prop_name = str(state.get_node_property_name(i, j))
            entry["properties"][prop_name] = serialize_value(state.get_node_property_value(i, j))
        node_map[np] = entry
        if np == ".":
            root_entry = entry
        else:
            var parent_path = "."
            var slash = np.rfind("/")
            if slash != -1:
                parent_path = np.substr(0, slash)
            if node_map.has(parent_path):
                node_map[parent_path]["children"].append(entry)
    var connections = []
    for i in range(state.get_connection_count()):
        connections.append({
            "from": str(state.get_connection_source(i)),
            "signal": str(state.get_connection_signal(i)),
            "to": str(state.get_connection_target(i)),
            "method": str(state.get_connection_method(i))
        })
    output_result({
        "success": true,
        "scene": full_path,
        "node_count": state.get_node_count(),
        "root": root_entry,
        "connections": connections
    })

# Instantiate a scene, enter the tree (so _ready runs), and dump the runtime node tree.
# Unlike read_scene this expands instanced sub-scenes and nodes created in _ready.
func get_runtime_scene_tree(params):
    var scene = load_scene_checked(params.scene_path)
    if scene == null:
        return
    var scene_root = scene.instantiate()
    root.add_child(scene_root)
    output_result({
        "success": true,
        "scene": normalize_res_path(params.scene_path),
        "tree": build_runtime_tree(scene_root)
    })

func build_runtime_tree(node):
    var entry = {"name": str(node.name), "type": node.get_class(), "children": []}
    var script = node.get_script()
    if script != null and script.resource_path != "":
        entry["script"] = script.resource_path
    for child in node.get_children():
        entry["children"].append(build_runtime_tree(child))
    return entry

# Add multiple nodes to a scene in one load + pack + save cycle.
# Nodes are added in order, so later entries can be parented to earlier ones.
func batch_add_nodes(params):
    var full_path = normalize_res_path(params.scene_path)
    var scene = load_scene_checked(params.scene_path)
    if scene == null:
        return
    var scene_root = scene.instantiate()
    var added = []
    var errors = []
    for node_def in params.nodes:
        var node_type = node_def.get("node_type", "")
        var node_name = node_def.get("node_name", "")
        if node_type == "" or node_name == "":
            errors.append("Node definition missing node_type or node_name: " + JSON.stringify(node_def))
            continue
        var parent_path = node_def.get("parent_node_path", "root")
        var parent = resolve_node(scene_root, parent_path)
        if parent == null:
            errors.append("Parent node not found for '" + node_name + "': " + str(parent_path))
            continue
        var new_node = instantiate_class(node_type)
        if new_node == null:
            errors.append("Failed to instantiate node type: " + node_type)
            continue
        new_node.name = node_name
        if node_def.has("properties"):
            for property in node_def.properties:
                var raw_value = node_def.properties[property]
                var value = coerce_property_value(new_node, property, raw_value)
                if value == null and typeof(raw_value) == TYPE_STRING and raw_value.begins_with("res://"):
                    errors.append("Failed to load resource for property '" + property + "' on node '" + node_name + "': " + raw_value)
                    continue
                new_node.set(property, value)
        parent.add_child(new_node)
        new_node.owner = scene_root
        added.append(str(parent_path) + "/" + node_name)
    if added.size() > 0:
        if not save_scene_root(scene_root, full_path):
            return
    output_result({
        "success": errors.size() == 0,
        "scene": full_path,
        "added": added,
        "errors": errors
    })

# --- TileMap helpers (support both TileMap and the 4.3+ TileMapLayer) ---
# Class checks and method calls are string/duck typed so this file parses on
# Godot versions where one of the classes is missing.

func get_tilemap_checked(scene_root, node_path):
    var node = resolve_node(scene_root, node_path)
    if node == null:
        fail_op("Node not found: " + str(node_path))
        return null
    if not (node.is_class("TileMap") or node.is_class("TileMapLayer")):
        fail_op("Node is not a TileMap or TileMapLayer: " + node.get_class())
        return null
    return node

func check_tilemap_layer(node, layer):
    if node.is_class("TileMap") and (layer < 0 or layer >= node.get_layers_count()):
        fail_op("Layer " + str(layer) + " out of range: TileMap has " + str(node.get_layers_count()) + " layer(s)")
        return false
    return true

func tilemap_get_cell_data(node, layer, coords):
    if node.is_class("TileMapLayer"):
        var atlas = node.get_cell_atlas_coords(coords)
        return {
            "source": node.get_cell_source_id(coords),
            "atlas": [atlas.x, atlas.y],
            "alt": node.get_cell_alternative_tile(coords)
        }
    var atlas = node.get_cell_atlas_coords(layer, coords)
    return {
        "source": node.get_cell_source_id(layer, coords),
        "atlas": [atlas.x, atlas.y],
        "alt": node.get_cell_alternative_tile(layer, coords)
    }

func tilemap_set_cell_data(node, layer, coords, source, atlas, alt):
    if node.is_class("TileMapLayer"):
        if source == -1:
            node.erase_cell(coords)
        else:
            node.set_cell(coords, source, atlas, alt)
    else:
        if source == -1:
            node.erase_cell(layer, coords)
        else:
            node.set_cell(layer, coords, source, atlas, alt)

const TILEMAP_MAX_CELLS = 16384

func rect_from_region(region):
    return Rect2i(int(region[0]), int(region[1]), int(region[2]), int(region[3]))

# Read non-empty cells in a region (or the whole used rect if no region given)
func tilemap_read(params):
    var scene = load_scene_checked(params.scene_path)
    if scene == null:
        return
    var scene_root = scene.instantiate()
    var node = get_tilemap_checked(scene_root, params.node_path)
    if node == null:
        return
    var layer = int(params.get("layer", 0))
    if not check_tilemap_layer(node, layer):
        return
    var rect
    if params.has("region"):
        rect = rect_from_region(params.region)
    else:
        rect = node.get_used_rect()
    var cell_count = rect.size.x * rect.size.y
    if cell_count > TILEMAP_MAX_CELLS:
        fail_op("Region covers " + str(cell_count) + " cells (max " + str(TILEMAP_MAX_CELLS) + "). Pass a smaller region parameter.")
        return
    var cells = []
    for y in range(rect.position.y, rect.position.y + rect.size.y):
        for x in range(rect.position.x, rect.position.x + rect.size.x):
            var cell = tilemap_get_cell_data(node, layer, Vector2i(x, y))
            if cell.source != -1:
                cells.append({"x": x, "y": y, "source": cell.source, "atlas": cell.atlas, "alt": cell.alt})
    var used = node.get_used_rect()
    output_result({
        "success": true,
        "scene": normalize_res_path(params.scene_path),
        "node": str(params.node_path),
        "node_class": node.get_class(),
        "layer": layer,
        "region": [rect.position.x, rect.position.y, rect.size.x, rect.size.y],
        "used_rect": [used.position.x, used.position.y, used.size.x, used.size.y],
        "cell_count": cells.size(),
        "cells": cells
    })

# Set (or erase, with source -1) a list of cells, then save the scene
func tilemap_set_cells(params):
    var full_path = normalize_res_path(params.scene_path)
    var scene = load_scene_checked(params.scene_path)
    if scene == null:
        return
    var scene_root = scene.instantiate()
    var node = get_tilemap_checked(scene_root, params.node_path)
    if node == null:
        return
    var layer = int(params.get("layer", 0))
    if not check_tilemap_layer(node, layer):
        return
    var count = 0
    for cell in params.cells:
        var coords = Vector2i(int(cell.x), int(cell.y))
        var source = int(cell.get("source", -1))
        var atlas = Vector2i(0, 0)
        if cell.has("atlas"):
            atlas = Vector2i(int(cell.atlas[0]), int(cell.atlas[1]))
        var alt = int(cell.get("alt", 0))
        tilemap_set_cell_data(node, layer, coords, source, atlas, alt)
        count += 1
    if not save_scene_root(scene_root, full_path):
        return
    output_result({"success": true, "scene": full_path, "cells_set": count})

# Fill a rectangular region with one tile (or erase it with source -1), then save
func tilemap_fill_rect(params):
    var full_path = normalize_res_path(params.scene_path)
    var scene = load_scene_checked(params.scene_path)
    if scene == null:
        return
    var scene_root = scene.instantiate()
    var node = get_tilemap_checked(scene_root, params.node_path)
    if node == null:
        return
    var layer = int(params.get("layer", 0))
    if not check_tilemap_layer(node, layer):
        return
    var rect = rect_from_region(params.region)
    var cell_count = rect.size.x * rect.size.y
    if cell_count > TILEMAP_MAX_CELLS:
        fail_op("Region covers " + str(cell_count) + " cells (max " + str(TILEMAP_MAX_CELLS) + "). Fill in smaller batches.")
        return
    var source = int(params.get("source", -1))
    var atlas = Vector2i(0, 0)
    if params.has("atlas"):
        atlas = Vector2i(int(params.atlas[0]), int(params.atlas[1]))
    var alt = int(params.get("alt", 0))
    for y in range(rect.position.y, rect.position.y + rect.size.y):
        for x in range(rect.position.x, rect.position.x + rect.size.x):
            tilemap_set_cell_data(node, layer, Vector2i(x, y), source, atlas, alt)
    if not save_scene_root(scene_root, full_path):
        return
    output_result({
        "success": true,
        "scene": full_path,
        "region": [rect.position.x, rect.position.y, rect.size.x, rect.size.y],
        "cells_set": cell_count
    })

# Copy a region as a reusable template: cells with coordinates relative to the region origin
func tilemap_copy(params):
    var scene = load_scene_checked(params.scene_path)
    if scene == null:
        return
    var scene_root = scene.instantiate()
    var node = get_tilemap_checked(scene_root, params.node_path)
    if node == null:
        return
    var layer = int(params.get("layer", 0))
    if not check_tilemap_layer(node, layer):
        return
    var rect = rect_from_region(params.region)
    var cell_count = rect.size.x * rect.size.y
    if cell_count > TILEMAP_MAX_CELLS:
        fail_op("Region covers " + str(cell_count) + " cells (max " + str(TILEMAP_MAX_CELLS) + "). Copy a smaller region.")
        return
    var cells = []
    for y in range(rect.size.y):
        for x in range(rect.size.x):
            var cell = tilemap_get_cell_data(node, layer, rect.position + Vector2i(x, y))
            if cell.source != -1:
                cells.append({"x": x, "y": y, "source": cell.source, "atlas": cell.atlas, "alt": cell.alt})
    output_result({
        "success": true,
        "scene": normalize_res_path(params.scene_path),
        "node": str(params.node_path),
        "template": {"width": rect.size.x, "height": rect.size.y, "cells": cells}
    })

# Paste a template (from tilemap_copy) at a target position, then save.
# Only cells present in the template are written; pass clear=true to erase the
# full template rectangle first for a clean stamp.
func tilemap_paste(params):
    var full_path = normalize_res_path(params.scene_path)
    var scene = load_scene_checked(params.scene_path)
    if scene == null:
        return
    var scene_root = scene.instantiate()
    var node = get_tilemap_checked(scene_root, params.node_path)
    if node == null:
        return
    var layer = int(params.get("layer", 0))
    if not check_tilemap_layer(node, layer):
        return
    var template = params.get("template", params)
    if not template.has("cells"):
        fail_op("Missing template.cells: pass the template object returned by tilemap_copy")
        return
    var pos = Vector2i(int(params.position[0]), int(params.position[1]))
    if params.get("clear", false) and template.has("width") and template.has("height"):
        for y in range(int(template.height)):
            for x in range(int(template.width)):
                tilemap_set_cell_data(node, layer, pos + Vector2i(x, y), -1, Vector2i(0, 0), 0)
    var count = 0
    for cell in template.cells:
        var coords = pos + Vector2i(int(cell.x), int(cell.y))
        var atlas = Vector2i(0, 0)
        if cell.has("atlas"):
            atlas = Vector2i(int(cell.atlas[0]), int(cell.atlas[1]))
        tilemap_set_cell_data(node, layer, coords, int(cell.get("source", -1)), atlas, int(cell.get("alt", 0)))
        count += 1
    if not save_scene_root(scene_root, full_path):
        return
    output_result({
        "success": true,
        "scene": full_path,
        "position": [pos.x, pos.y],
        "cells_pasted": count
    })

# --- Signal operations ---

# List all signals on a node, with argument names/types and current connections
func signal_list(params):
    var scene = load_scene_checked(params.scene_path)
    if scene == null:
        return
    var scene_root = scene.instantiate()
    var node = resolve_node(scene_root, params.node_path)
    if node == null:
        fail_op("Node not found: " + str(params.node_path))
        return
    var signals = []
    for sig in node.get_signal_list():
        var sig_args = []
        for a in sig.args:
            sig_args.append({"name": str(a.name), "type": type_string(a.type)})
        var connections = []
        for conn in node.get_signal_connection_list(sig.name):
            var callable = conn["callable"]
            var target = callable.get_object()
            var target_desc = str(target)
            if target is Node and (target == scene_root or scene_root.is_ancestor_of(target)):
                target_desc = str(scene_root.get_path_to(target))
            connections.append({"target": target_desc, "method": str(callable.get_method())})
        signals.append({"name": str(sig.name), "args": sig_args, "connections": connections})
    output_result({
        "success": true,
        "scene": normalize_res_path(params.scene_path),
        "node": str(params.node_path),
        "node_class": node.get_class(),
        "signals": signals
    })

# Connect a signal between two nodes and persist the connection into the scene file
func signal_connect(params):
    var full_path = normalize_res_path(params.scene_path)
    var scene = load_scene_checked(params.scene_path)
    if scene == null:
        return
    var scene_root = scene.instantiate()
    var source = resolve_node(scene_root, params.source_node_path)
    if source == null:
        fail_op("Source node not found: " + str(params.source_node_path))
        return
    var target = resolve_node(scene_root, params.target_node_path)
    if target == null:
        fail_op("Target node not found: " + str(params.target_node_path))
        return
    var signal_name = str(params.signal_name)
    if not source.has_signal(signal_name):
        fail_op("Node " + str(params.source_node_path) + " has no signal '" + signal_name + "'. Use signal_list to see available signals.")
        return
    var method = str(params.target_method)
    var callable = Callable(target, method)
    if source.is_connected(signal_name, callable):
        fail_op("Signal '" + signal_name + "' is already connected to " + str(params.target_node_path) + "." + method)
        return
    var err = source.connect(signal_name, callable, CONNECT_PERSIST)
    if err != OK:
        fail_op("Failed to connect signal: error " + str(err))
        return
    if not save_scene_root(scene_root, full_path):
        return
    var result = {
        "success": true,
        "scene": full_path,
        "connected": {
            "from": str(params.source_node_path),
            "signal": signal_name,
            "to": str(params.target_node_path),
            "method": method
        }
    }
    if not target.has_method(method):
        result["warning"] = "Target node has no method '" + method + "' yet. The connection is saved, but emitting will error until the method is defined."
    output_result(result)

# Disconnect a persisted signal connection and save the scene
func signal_disconnect(params):
    var full_path = normalize_res_path(params.scene_path)
    var scene = load_scene_checked(params.scene_path)
    if scene == null:
        return
    var scene_root = scene.instantiate()
    var source = resolve_node(scene_root, params.source_node_path)
    if source == null:
        fail_op("Source node not found: " + str(params.source_node_path))
        return
    var target = resolve_node(scene_root, params.target_node_path)
    if target == null:
        fail_op("Target node not found: " + str(params.target_node_path))
        return
    var signal_name = str(params.signal_name)
    var method = str(params.target_method)
    var callable = Callable(target, method)
    if not source.has_signal(signal_name) or not source.is_connected(signal_name, callable):
        fail_op("No connection found: " + str(params.source_node_path) + "." + signal_name + " -> " + str(params.target_node_path) + "." + method)
        return
    source.disconnect(signal_name, callable)
    if not save_scene_root(scene_root, full_path):
        return
    output_result({
        "success": true,
        "scene": full_path,
        "disconnected": {
            "from": str(params.source_node_path),
            "signal": signal_name,
            "to": str(params.target_node_path),
            "method": method
        }
    })

# Instantiate a scene inside the running tree (so _ready fires and connections are live),
# emit a signal on a node, and report how many listeners it had. Handler output/errors
# appear in the captured process output.
func signal_emit(params):
    var scene = load_scene_checked(params.scene_path)
    if scene == null:
        return
    var scene_root = scene.instantiate()
    root.add_child(scene_root)
    var node = resolve_node(scene_root, params.node_path)
    if node == null:
        fail_op("Node not found: " + str(params.node_path))
        return
    var signal_name = str(params.signal_name)
    if not node.has_signal(signal_name):
        fail_op("Node " + str(params.node_path) + " has no signal '" + signal_name + "'. Use signal_list to see available signals.")
        return
    var listener_count = node.get_signal_connection_list(signal_name).size()
    var args = []
    if params.has("args"):
        for a in params.args:
            # JSON numbers arrive as floats; whole numbers are emitted as ints
            # since GDScript auto-converts int->float but not float->int
            if typeof(a) == TYPE_FLOAT and a == floor(a):
                args.append(int(a))
            else:
                args.append(a)
    var emit_args = [signal_name]
    emit_args.append_array(args)
    node.callv("emit_signal", emit_args)
    output_result({
        "success": true,
        "scene": normalize_res_path(params.scene_path),
        "node": str(params.node_path),
        "signal": signal_name,
        "args": args,
        "listeners": listener_count
    })

# --- Scene editing operations ---

# Apply property values to a node in the tree, shared by set_node_properties,
# instance_scene, and load_audio. Returns {"changed": {...}, "errors": [...]}.
func apply_node_properties(node, properties):
    var changed = {}
    var errors = []
    for property in properties:
        if not (property in node):
            errors.append("Node '" + str(node.name) + "' has no property '" + property + "'")
            continue
        var raw_value = properties[property]
        var value = coerce_property_value(node, property, raw_value)
        if value == null and typeof(raw_value) == TYPE_STRING and raw_value.begins_with("res://"):
            errors.append("Failed to load resource for property '" + property + "': " + raw_value)
            continue
        node.set(property, value)
        changed[property] = serialize_value(node.get(property))
    return {"changed": changed, "errors": errors}

# Modify properties on an existing node and save the scene
func set_node_properties(params):
    var full_path = normalize_res_path(params.scene_path)
    var scene = load_scene_checked(params.scene_path)
    if scene == null:
        return
    var scene_root = scene.instantiate()
    var node = resolve_node(scene_root, params.node_path)
    if node == null:
        fail_op("Node not found: " + str(params.node_path))
        return
    var result = apply_node_properties(node, params.properties)
    if result.changed.size() == 0:
        fail_op("No properties were changed: " + "; ".join(result.errors))
        return
    if not save_scene_root(scene_root, full_path):
        return
    output_result({
        "success": result.errors.size() == 0,
        "scene": full_path,
        "node": str(params.node_path),
        "changed": result.changed,
        "errors": result.errors
    })

func count_subtree(node):
    var count = 1
    for child in node.get_children():
        count += count_subtree(child)
    return count

# Remove a node (and its subtree) from a scene. Confirmation is enforced
# server-side; by the time this runs the removal is intended.
func remove_node(params):
    var full_path = normalize_res_path(params.scene_path)
    var scene = load_scene_checked(params.scene_path)
    if scene == null:
        return
    var scene_root = scene.instantiate()
    var node = resolve_node(scene_root, params.node_path)
    if node == null:
        fail_op("Node not found: " + str(params.node_path))
        return
    if node == scene_root:
        fail_op("Cannot remove the scene root. Delete the scene file instead if that is intended.")
        return
    var nodes_removed = count_subtree(node)
    node.get_parent().remove_child(node)
    node.free()
    if not save_scene_root(scene_root, full_path):
        return
    output_result({
        "success": true,
        "scene": full_path,
        "removed": str(params.node_path),
        "nodes_removed": nodes_removed
    })

# Instance a packed scene (.tscn prefab) as a child inside a host scene.
# The child keeps its link to the source scene file, like dragging a scene
# into the editor's scene dock.
func instance_scene(params):
    var host_path = normalize_res_path(params.scene_path)
    var instance_path = normalize_res_path(params.instance_scene_path)
    if instance_path == host_path:
        fail_op("Cannot instance a scene into itself")
        return
    if not FileAccess.file_exists(instance_path):
        fail_op("Scene to instance does not exist: " + instance_path)
        return
    var scene = load_scene_checked(params.scene_path)
    if scene == null:
        return
    var packed_child = load(instance_path)
    if not (packed_child is PackedScene):
        fail_op("Not a valid scene: " + instance_path)
        return
    var scene_root = scene.instantiate()
    var parent_path = params.get("parent_node_path", "root")
    var parent = resolve_node(scene_root, parent_path)
    if parent == null:
        fail_op("Parent node not found: " + str(parent_path))
        return
    var child = packed_child.instantiate()
    if params.get("instance_name", "") != "":
        child.name = params.instance_name
    var prop_result = {"changed": {}, "errors": []}
    if params.has("properties"):
        prop_result = apply_node_properties(child, params.properties)
    parent.add_child(child)
    child.owner = scene_root
    if not save_scene_root(scene_root, host_path):
        return
    output_result({
        "success": prop_result.errors.size() == 0,
        "scene": host_path,
        "instanced": instance_path,
        "as": str(child.name),
        "parent": str(parent_path),
        "changed": prop_result.changed,
        "errors": prop_result.errors
    })

# Load an audio file into an AudioStreamPlayer / AudioStreamPlayer2D /
# AudioStreamPlayer3D node's stream, optionally setting player properties
# (volume_db, autoplay, bus, pitch_scale, ...), then save the scene.
func load_audio(params):
    var full_path = normalize_res_path(params.scene_path)
    var scene = load_scene_checked(params.scene_path)
    if scene == null:
        return
    var scene_root = scene.instantiate()
    var node = resolve_node(scene_root, params.node_path)
    if node == null:
        fail_op("Node not found: " + str(params.node_path))
        return
    if not (node is AudioStreamPlayer or node is AudioStreamPlayer2D or node is AudioStreamPlayer3D):
        fail_op("Node is not an audio player (AudioStreamPlayer/2D/3D): " + node.get_class())
        return
    var audio_path = normalize_res_path(params.audio_path)
    if not FileAccess.file_exists(audio_path):
        fail_op("Audio file does not exist: " + audio_path)
        return
    var stream = load(audio_path)
    if stream == null or not (stream is AudioStream):
        fail_op("Failed to load audio stream: " + audio_path + ". If the file was added outside the editor, import it first (open the project in the editor, or run: godot --headless --path <project> --import)")
        return
    node.stream = stream
    var prop_result = {"changed": {}, "errors": []}
    if params.has("properties"):
        prop_result = apply_node_properties(node, params.properties)
    if not save_scene_root(scene_root, full_path):
        return
    output_result({
        "success": prop_result.errors.size() == 0,
        "scene": full_path,
        "node": str(params.node_path),
        "stream": audio_path,
        "stream_class": stream.get_class(),
        "changed": prop_result.changed,
        "errors": prop_result.errors
    })

# --- Import options (.import sidecar files) ---
#
# A .import file is ConfigFile-style text, but ConfigFile cannot be used to edit
# it: loading drops null-valued keys (e.g. nodes/root_script=null), so saving
# would silently rewrite the file. Instead the text is scanned for [params]
# entries (including multi-line dictionaries) and only the entries being
# changed are replaced; every other byte is left alone. Values are parsed with
# str_to_var and written with var_to_str, which reproduces Godot's own lines.
#
# JSON <-> Variant mapping: JSON-native values map directly; other Variant
# types use {"$var": "<variant text>"}; values Godot can't parse standalone
# (anything containing Object(...), e.g. a BoneMap) read back as
# {"$raw": "<text>"} and can be written back verbatim the same way.

const IMPORT_OPAQUE_TOKENS = ["Object(", "ExtResource(", "SubResource(", "Resource("]

func import_sidecar_path(file_path):
    var p = normalize_res_path(str(file_path))
    if p.ends_with(".import"):
        p = p.substr(0, p.length() - 7)
    return p + ".import"

# Advance the bracket/string state across one chunk of text. state is a
# Dictionary so the caller sees the mutation.
func scan_import_text(text, state):
    var i = 0
    while i < text.length():
        var c = text[i]
        if state.in_str:
            if c == "\\":
                i += 1
            elif c == "\"":
                state.in_str = false
        elif c == "\"":
            state.in_str = true
        elif c == "[" or c == "{" or c == "(":
            state.depth += 1
        elif c == "]" or c == "}" or c == ")":
            state.depth -= 1
        i += 1

# Find the "=" separating key from value, ignoring any inside a quoted key
func find_import_eq(line):
    var in_q = false
    for i in range(line.length()):
        var c = line[i]
        if c == "\"":
            in_q = not in_q
        elif c == "=" and not in_q:
            return i
    return -1

# Returns {"lines": Array, "entries": [{section, key, key_text, start, end, raw}]}
func scan_import_entries(text):
    var lines = Array(text.split("\n"))
    var entries = []
    var section = ""
    var state = {"depth": 0, "in_str": false}
    var pending = null
    for i in range(lines.size()):
        var line = lines[i]
        if pending != null:
            pending.value_lines.append(line)
            scan_import_text(line, state)
            pending.end = i
            if state.depth <= 0 and not state.in_str:
                entries.append(pending)
                pending = null
            continue
        var stripped = line.strip_edges()
        if stripped == "" or stripped.begins_with(";"):
            continue
        if stripped.begins_with("[") and stripped.ends_with("]") and find_import_eq(stripped) == -1:
            section = stripped.substr(1, stripped.length() - 2)
            continue
        var eq = find_import_eq(line)
        if eq == -1:
            continue
        var key_text = line.substr(0, eq)
        var key = key_text.strip_edges()
        if key.begins_with("\"") and key.ends_with("\"") and key.length() >= 2:
            key = key.substr(1, key.length() - 2)
        state = {"depth": 0, "in_str": false}
        var value_part = line.substr(eq + 1)
        scan_import_text(value_part, state)
        var entry = {"section": section, "key": key, "key_text": key_text, "start": i, "end": i, "value_lines": [value_part]}
        if state.depth <= 0 and not state.in_str:
            entries.append(entry)
        else:
            pending = entry
    for e in entries:
        e["raw"] = "\n".join(e.value_lines).strip_edges()
        e.erase("value_lines")
    return {"lines": lines, "entries": entries}

func import_raw_is_opaque(raw):
    for token in IMPORT_OPAQUE_TOKENS:
        if raw.contains(token):
            return true
    return false

# Parse an entry's raw text. Returns {"opaque": bool, "value": Variant}
func parse_import_raw(raw):
    if import_raw_is_opaque(raw):
        return {"opaque": true, "value": null}
    var v = str_to_var(raw)
    if v == null and raw != "null":
        return {"opaque": true, "value": null}
    return {"opaque": false, "value": v}

func import_value_to_json(v):
    match typeof(v):
        TYPE_NIL, TYPE_BOOL, TYPE_INT, TYPE_FLOAT, TYPE_STRING:
            return v
        TYPE_DICTIONARY:
            var d = {}
            for k in v:
                d[str(k)] = import_value_to_json(v[k])
            return d
        TYPE_ARRAY:
            var a = []
            for item in v:
                a.append(import_value_to_json(item))
            return a
        _:
            return {"$var": var_to_str(v)}

func import_entry_to_json(parsed, raw):
    if parsed.opaque:
        return {"$raw": raw}
    return import_value_to_json(parsed.value)

func is_tagged_import_value(v, tag):
    return typeof(v) == TYPE_DICTIONARY and v.size() == 1 and v.has(tag)

# Convert a JSON value to a Variant, guided by the existing value's type.
# Returns {"ok": bool, "value": Variant, "error": String}
func json_to_import_value(v, existing, has_existing, where):
    if is_tagged_import_value(v, "$var"):
        var text = str(v["$var"])
        var parsed = str_to_var(text)
        if parsed == null and text.strip_edges() != "null":
            return {"ok": false, "error": where + ": cannot parse $var text: " + text}
        return {"ok": true, "value": parsed}
    if typeof(v) == TYPE_DICTIONARY and v.size() == 1 and v.has("$raw"):
        return {"ok": false, "error": where + ": $raw is only supported for a whole top-level option"}
    match typeof(v):
        TYPE_FLOAT:
            if has_existing and typeof(existing) == TYPE_INT:
                if v != floor(v):
                    return {"ok": false, "error": where + ": option is an integer but got " + str(v)}
                return {"ok": true, "value": int(v)}
            if has_existing and typeof(existing) == TYPE_FLOAT:
                return {"ok": true, "value": float(v)}
            # No type to go on: JSON can't tell 2 from 2.0, so whole numbers become ints
            # (use {"$var": "2.0"} to force a float)
            if v == floor(v) and abs(v) < 9007199254740992.0:
                return {"ok": true, "value": int(v)}
            return {"ok": true, "value": v}
        TYPE_ARRAY:
            if has_existing:
                var nums = true
                for item in v:
                    if typeof(item) != TYPE_FLOAT:
                        nums = false
                if nums:
                    match typeof(existing):
                        TYPE_VECTOR2:
                            if v.size() == 2:
                                return {"ok": true, "value": Vector2(v[0], v[1])}
                        TYPE_VECTOR2I:
                            if v.size() == 2:
                                return {"ok": true, "value": Vector2i(int(v[0]), int(v[1]))}
                        TYPE_VECTOR3:
                            if v.size() == 3:
                                return {"ok": true, "value": Vector3(v[0], v[1], v[2])}
                        TYPE_VECTOR3I:
                            if v.size() == 3:
                                return {"ok": true, "value": Vector3i(int(v[0]), int(v[1]), int(v[2]))}
                        TYPE_COLOR:
                            if v.size() >= 3:
                                var alpha = 1.0
                                if v.size() > 3:
                                    alpha = v[3]
                                return {"ok": true, "value": Color(v[0], v[1], v[2], alpha)}
            var arr = []
            for i in range(v.size()):
                var r = json_to_import_value(v[i], null, false, where + "[" + str(i) + "]")
                if not r.ok:
                    return r
                arr.append(r.value)
            return {"ok": true, "value": arr}
        TYPE_DICTIONARY:
            var base = {}
            if has_existing and typeof(existing) == TYPE_DICTIONARY:
                base = existing.duplicate(true)
            return merge_import_dict(base, v, where)
        TYPE_STRING:
            if has_existing and typeof(existing) == TYPE_STRING_NAME:
                return {"ok": true, "value": StringName(v)}
            return {"ok": true, "value": v}
        _:
            return {"ok": true, "value": v}

# Deep-merge incoming into base: dictionaries merge, everything else replaces,
# and {"$delete": true} removes a key
func merge_import_dict(base, incoming, where):
    for k in incoming:
        var item = incoming[k]
        var here = where + "." + str(k)
        if is_tagged_import_value(item, "$delete"):
            base.erase(k)
            continue
        var has_existing = base.has(k)
        var r = json_to_import_value(item, base[k] if has_existing else null, has_existing, here)
        if not r.ok:
            return r
        base[k] = r.value
    return {"ok": true, "value": base}

func load_import_sidecar(file_path):
    var path = import_sidecar_path(file_path)
    if not FileAccess.file_exists(path):
        fail_op("No .import file for " + normalize_res_path(str(file_path)) + ". Run run_import first (or this file type is not imported).")
        return null
    var text = FileAccess.get_file_as_string(path)
    var scan = scan_import_entries(text)
    scan["path"] = path
    scan["text"] = text
    return scan

# Read a file's import settings from its .import sidecar
func read_import_options(params):
    var scan = load_import_sidecar(params.file_path)
    if scan == null:
        return
    var options = {}
    for e in scan.entries:
        if e.section == "params":
            options[e.key] = import_entry_to_json(parse_import_raw(e.raw), e.raw)
    var cf = ConfigFile.new()
    cf.load(scan.path)
    output_result({
        "success": true,
        "import_file": scan.path,
        "source_file": cf.get_value("deps", "source_file", ""),
        "importer": cf.get_value("remap", "importer", ""),
        "type": cf.get_value("remap", "type", ""),
        "uid": cf.get_value("remap", "uid", ""),
        "option_count": options.size(),
        "options": options
    })

# Change import settings in a file's .import sidecar. Takes effect on the next
# import pass (run_import). Only [params] entries named in options are touched.
func set_import_options(params):
    var scan = load_import_sidecar(params.file_path)
    if scan == null:
        return
    var options = JSON.parse_string(str(params.get("options_json", "")))
    if typeof(options) != TYPE_DICTIONARY or options.size() == 0:
        fail_op("options must be a non-empty object")
        return
    var by_key = {}
    for e in scan.entries:
        if e.section == "params":
            by_key[e.key] = e
    var unknown = []
    for key in options:
        if not by_key.has(key):
            unknown.append(str(key))
    if unknown.size() > 0:
        fail_op("Unknown import option(s): " + ", ".join(unknown) + ". Valid options for this file: " + ", ".join(by_key.keys()))
        return
    var edits = []
    var changed = {}
    var unchanged = []
    for key in options:
        var e = by_key[key]
        var parsed = parse_import_raw(e.raw)
        var incoming = options[key]
        var new_text = ""
        var after_json = null
        if is_tagged_import_value(incoming, "$raw"):
            new_text = str(incoming["$raw"]).strip_edges()
            var check = {"depth": 0, "in_str": false}
            scan_import_text(new_text, check)
            if check.depth != 0 or check.in_str or new_text == "":
                fail_op("Option '" + key + "': $raw text has unbalanced brackets/quotes or is empty")
                return
            after_json = {"$raw": new_text}
        else:
            if parsed.opaque and typeof(incoming) == TYPE_DICTIONARY and not is_tagged_import_value(incoming, "$var"):
                fail_op("Option '" + key + "' contains Object(...) data that can't be partially edited. Replace it whole with {\"$raw\": \"<variant text>\"} (copy the text from read_import_options or a hand-configured .import).")
                return
            var r = json_to_import_value(incoming, parsed.value, not parsed.opaque, key)
            if not r.ok:
                fail_op(r.error)
                return
            new_text = var_to_str(r.value)
            after_json = import_value_to_json(r.value)
        if new_text == e.raw:
            unchanged.append(str(key))
            continue
        changed[key] = {"before": import_entry_to_json(parsed, e.raw), "after": after_json}
        edits.append({"start": e.start, "end": e.end, "text": e.key_text + "=" + new_text})
    if edits.size() > 0:
        edits.sort_custom(func(a, b): return a.start > b.start)
        var lines = scan.lines
        for edit in edits:
            lines = lines.slice(0, edit.start) + Array(edit.text.split("\n")) + lines.slice(edit.end + 1)
        var f = FileAccess.open(scan.path, FileAccess.WRITE)
        if f == null:
            fail_op("Failed to open " + scan.path + " for writing: error " + str(FileAccess.get_open_error()))
            return
        f.store_string("\n".join(lines))
        f.close()
    output_result({
        "success": true,
        "import_file": scan.path,
        "changed": changed,
        "unchanged": unchanged,
        "note": "Run run_import to reimport with the new settings." if edits.size() > 0 else "No changes: every option already had that value."
    })

# ============================================================
# Script checking, node restructuring, resources, sprite frames
# ============================================================

# --- check_scripts ---

# Load every script (or the given ones) the way the engine does and report which
# fail. The error text itself goes to stderr; the server attributes it to files.
# Runs after the first frame (see _init) so autoload references resolve.
func check_scripts(params):
    var targets = []
    if params.has("paths") and params.paths.size() > 0:
        for p in params.paths:
            targets.append(normalize_res_path(str(p)))
    else:
        for f in find_files("res://", ".gd"):
            if f.begins_with("res://addons/") and not params.get("include_addons", false):
                continue
            targets.append(f)
    targets.sort()
    var results = []
    for path in targets:
        if not FileAccess.file_exists(path):
            results.append({"path": path, "ok": false, "missing": true})
            continue
        var script = ResourceLoader.load(path, "", ResourceLoader.CACHE_MODE_IGNORE)
        var ok = script != null
        if ok and script is GDScript:
            var abstract_script = script.has_method("is_abstract") and script.is_abstract()
            ok = script.can_instantiate() or abstract_script
        results.append({"path": path, "ok": ok})
    output_result({"success": true, "checked": results.size(), "results": results})

# --- node restructuring ---

func node_display_path(scene_root, node):
    if node == scene_root:
        return "root"
    return "root/" + str(scene_root.get_path_to(node))

func collect_subtree(node):
    var out = [node]
    for c in node.get_children():
        out.append_array(collect_subtree(c))
    return out

# Resolve a node that this scene owns and can therefore change. Nodes inside an
# instanced sub-scene belong to that other scene, so edits to them would not be
# saved here.
func restructure_target(scene_root, node_path, action, allow_root):
    var node = resolve_node(scene_root, node_path)
    if node == null:
        fail_op("Node not found: " + str(node_path))
        return null
    if node == scene_root and not allow_root:
        fail_op("Cannot " + action + " the scene root")
        return null
    if node != scene_root and node.owner != scene_root:
        fail_op("Cannot " + action + " '" + str(node_path) + "': it belongs to an instanced scene, so the change would not be saved in this scene. Edit that scene instead.")
        return null
    return node

# NodePath properties (e.g. an exported NodePath) that point at any of the given
# nodes. A rename or move changes the path they need, so these are rewritten.
func collect_node_path_refs(scene_root, targets):
    var refs = []
    for n in collect_subtree(scene_root):
        if n != scene_root and n.owner != scene_root:
            continue
        for prop in n.get_property_list():
            if prop.type != TYPE_NODE_PATH or not (prop.usage & PROPERTY_USAGE_STORAGE):
                continue
            var value = n.get(prop.name)
            if typeof(value) != TYPE_NODE_PATH or value.is_empty() or value.get_subname_count() > 0:
                continue
            var resolved = n.get_node_or_null(value)
            if resolved != null and resolved in targets:
                refs.append({"node": n, "prop": prop.name, "target": resolved})
    return refs

func restore_node_path_refs(refs):
    for r in refs:
        r.node.set(r.prop, r.node.get_path_to(r.target))
    return refs.size()

# Global transform without needing the scene to be in the tree
func global_transform_2d(node):
    var chain = []
    var cur = node
    while cur != null:
        chain.push_front(cur)
        cur = cur.get_parent()
    var t = Transform2D()
    for n in chain:
        if n is Node2D:
            t = t * n.transform
    return t

func global_transform_3d(node):
    var chain = []
    var cur = node
    while cur != null:
        chain.push_front(cur)
        cur = cur.get_parent()
    var t = Transform3D()
    for n in chain:
        if n is Node3D:
            t = t * n.transform
    return t

func rename_node(params):
    var full_path = normalize_res_path(params.scene_path)
    var scene = load_scene_checked(params.scene_path)
    if scene == null:
        return
    var scene_root = scene.instantiate()
    var node = restructure_target(scene_root, params.node_path, "rename", true)
    if node == null:
        return
    var new_name = str(params.new_name)
    if new_name == "" or new_name.validate_node_name() != new_name:
        fail_op("Invalid node name '" + new_name + "': names cannot be empty or contain . : @ / \" %")
        return
    if node != scene_root:
        var clash = node.get_parent().get_node_or_null(NodePath(new_name))
        if clash != null and clash != node:
            fail_op("Cannot rename: '" + node_display_path(scene_root, node.get_parent()) + "' already has a child named '" + new_name + "'")
            return
    var old_path = node_display_path(scene_root, node)
    var refs = collect_node_path_refs(scene_root, collect_subtree(node))
    node.name = new_name
    var fixed = restore_node_path_refs(refs)
    if not save_scene_root(scene_root, full_path):
        return
    output_result({
        "success": true,
        "scene": full_path,
        "old_path": old_path,
        "new_path": node_display_path(scene_root, node),
        "node_path_references_updated": fixed
    })

func move_node(params):
    var full_path = normalize_res_path(params.scene_path)
    var scene = load_scene_checked(params.scene_path)
    if scene == null:
        return
    var scene_root = scene.instantiate()
    var node = restructure_target(scene_root, params.node_path, "move", false)
    if node == null:
        return
    var new_parent = resolve_node(scene_root, params.new_parent_path)
    if new_parent == null:
        fail_op("New parent not found: " + str(params.new_parent_path))
        return
    if new_parent == node or node.is_ancestor_of(new_parent):
        fail_op("Cannot move a node into itself or one of its own descendants")
        return
    var same_parent = node.get_parent() == new_parent
    if not same_parent:
        var clash = new_parent.get_node_or_null(NodePath(str(node.name)))
        if clash != null:
            fail_op("Cannot move: '" + node_display_path(scene_root, new_parent) + "' already has a child named '" + str(node.name) + "'. Rename one of them first.")
            return
    var old_path = node_display_path(scene_root, node)
    var subtree = collect_subtree(node)
    var owned = []
    for n in subtree:
        if n.owner == scene_root:
            owned.append(n)
    var refs = collect_node_path_refs(scene_root, subtree)
    var keep_global = params.get("keep_global_transform", true)
    if not same_parent:
        var old_global_2d = global_transform_2d(node)
        var old_global_3d = global_transform_3d(node)
        node.reparent(new_parent, false)
        if keep_global:
            if node is Node2D:
                node.transform = global_transform_2d(new_parent).affine_inverse() * old_global_2d
            elif node is Node3D:
                node.transform = global_transform_3d(new_parent).affine_inverse() * old_global_3d
    if params.has("index"):
        var count = new_parent.get_child_count()
        var idx = int(params.index)
        if idx >= count:
            idx = count - 1
        new_parent.move_child(node, idx)
    for n in owned:
        n.owner = scene_root
    var fixed = restore_node_path_refs(refs)
    if not save_scene_root(scene_root, full_path):
        return
    output_result({
        "success": true,
        "scene": full_path,
        "old_path": old_path,
        "new_path": node_display_path(scene_root, node),
        "index": node.get_index(),
        "kept_global_transform": keep_global and not same_parent and (node is Node2D or node is Node3D),
        "node_path_references_updated": fixed
    })

func duplicate_node(params):
    var full_path = normalize_res_path(params.scene_path)
    var scene = load_scene_checked(params.scene_path)
    if scene == null:
        return
    var scene_root = scene.instantiate()
    var node = restructure_target(scene_root, params.node_path, "duplicate", false)
    if node == null:
        return
    var parent = node.get_parent()
    if params.has("parent_node_path"):
        parent = resolve_node(scene_root, params.parent_node_path)
        if parent == null:
            fail_op("Parent not found: " + str(params.parent_node_path))
            return
    var new_name = str(params.get("new_name", ""))
    if new_name != "":
        if new_name.validate_node_name() != new_name:
            fail_op("Invalid node name '" + new_name + "': names cannot contain . : @ / \" %")
            return
        if parent.get_node_or_null(NodePath(new_name)) != null:
            fail_op("Cannot duplicate: '" + node_display_path(scene_root, parent) + "' already has a child named '" + new_name + "'")
            return
    var original_nodes = collect_subtree(node)
    var copy = node.duplicate()
    if copy == null:
        fail_op("Failed to duplicate node")
        return
    var copy_nodes = collect_subtree(copy)
    if copy_nodes.size() != original_nodes.size():
        fail_op("Failed to duplicate node: the copy's structure does not match the original")
        return
    if new_name != "":
        copy.name = new_name
    parent.add_child(copy, true)
    # Nodes this scene owns stay owned by it; nodes inside instanced sub-scenes
    # keep their sub-scene as owner, which duplication already arranged.
    for i in range(original_nodes.size()):
        if original_nodes[i] == node or original_nodes[i].owner == scene_root:
            copy_nodes[i].owner = scene_root
    if not save_scene_root(scene_root, full_path):
        return
    output_result({
        "success": true,
        "scene": full_path,
        "source": node_display_path(scene_root, node),
        "copy": node_display_path(scene_root, copy),
        "nodes_copied": copy_nodes.size()
    })

func set_node_groups(params):
    var full_path = normalize_res_path(params.scene_path)
    var scene = load_scene_checked(params.scene_path)
    if scene == null:
        return
    var scene_root = scene.instantiate()
    var node = restructure_target(scene_root, params.node_path, "change groups of", true)
    if node == null:
        return
    for g in params.get("remove", []):
        node.remove_from_group(str(g))
    for g in params.get("add", []):
        node.add_to_group(str(g), true)
    var groups = []
    for g in node.get_groups():
        if not str(g).begins_with("_"):
            groups.append(str(g))
    groups.sort()
    if not save_scene_root(scene_root, full_path):
        return
    output_result({
        "success": true,
        "scene": full_path,
        "node": node_display_path(scene_root, node),
        "groups": groups
    })

# --- resources (.tres / .res) ---
#
# JSON <-> Variant mapping for resource properties: JSON-native values map
# directly; StringName/NodePath are plain strings; other Godot types use
# {"$var": "<variant text>"} (arrays of numbers also work for vectors/colors);
# an external resource is {"$res": "res://..."} (a bare "res://" string also
# loads one); an embedded sub-resource reads back as {"$resource": {...}} and
# is created with {"$new": {"class": "...", "properties": {...}}}.

const RESOURCE_MAX_DEPTH = 6
const RESOURCE_SKIP_PROPS = ["resource_local_to_scene", "resource_path", "resource_scene_unique_id"]

func resource_value_to_json(v, depth):
    match typeof(v):
        TYPE_NIL, TYPE_BOOL, TYPE_INT, TYPE_FLOAT, TYPE_STRING:
            return v
        TYPE_STRING_NAME, TYPE_NODE_PATH:
            return str(v)
        TYPE_ARRAY:
            var a = []
            for item in v:
                a.append(resource_value_to_json(item, depth))
            return a
        TYPE_DICTIONARY:
            var d = {}
            for k in v:
                d[str(k)] = resource_value_to_json(v[k], depth)
            return d
        TYPE_OBJECT:
            if v == null:
                return null
            if v is Resource:
                var rp = v.resource_path
                if rp != "" and not rp.contains("::"):
                    return {"$res": rp}
                if depth >= RESOURCE_MAX_DEPTH:
                    return {"$resource_depth_limit": v.get_class()}
                return {"$resource": resource_to_json_dict(v, depth + 1, false)}
            return {"$object": v.get_class()}
        _:
            return {"$var": var_to_str(v)}

func resource_value_is_default(res, prop, value):
    if typeof(value) == TYPE_OBJECT:
        return value == null
    var script = res.get_script()
    var default_value = null
    var found = false
    if script != null:
        for info in script.get_script_property_list():
            if info.name == prop:
                default_value = script.get_property_default_value(prop)
                found = true
                break
    if not found:
        default_value = ClassDB.class_get_property_default_value(res.get_class(), prop)
    return typeof(default_value) == typeof(value) and default_value == value

func resource_to_json_dict(res, depth, include_defaults):
    var props = {}
    for info in res.get_property_list():
        if not (info.usage & PROPERTY_USAGE_STORAGE):
            continue
        var prop_name = str(info.name)
        if prop_name == "" or prop_name in RESOURCE_SKIP_PROPS:
            continue
        var value = res.get(prop_name)
        if not include_defaults and resource_value_is_default(res, prop_name, value):
            continue
        props[prop_name] = resource_value_to_json(value, depth)
    var script = res.get_script()
    var cls = res.get_class()
    var script_path = ""
    if script != null:
        script_path = script.resource_path
        if script.has_method("get_global_name") and str(script.get_global_name()) != "":
            cls = str(script.get_global_name())
    return {"class": cls, "script": script_path, "properties": props}

# Godot's own UID cache only learns about new files on the next import pass, so
# read the file itself for text resources
func resource_header_uid(path):
    if path.ends_with(".tres"):
        return text_header_uid(path)
    var cached = ResourceLoader.get_resource_uid(path)
    return ResourceUID.id_to_text(cached) if cached != ResourceUID.INVALID_ID else ""

func read_resource(params):
    var path = normalize_res_path(params.resource_path)
    if not FileAccess.file_exists(path):
        fail_op("Resource file does not exist: " + path)
        return
    var res = ResourceLoader.load(path, "", ResourceLoader.CACHE_MODE_IGNORE)
    if res == null:
        fail_op("Failed to load resource: " + path + ". It may depend on a script with errors or an asset that is not imported (check_scripts, run_import).")
        return
    if res is PackedScene:
        fail_op(path + " is a scene, not a data resource. Use read_scene.")
        return
    var info = resource_to_json_dict(res, 0, params.get("include_defaults", false))
    output_result({
        "success": true,
        "path": path,
        "uid": resource_header_uid(path),
        "class": info["class"],
        "script": info["script"],
        "properties": info["properties"]
    })

# Convert one JSON value for assignment to a resource property.
# prop_type is the property's Variant type from the property list (-1 if unknown).
# Returns {"ok": bool, "value": Variant, "error": String}
func resource_json_to_value(v, prop_type, where, element_type = -1):
    if typeof(v) == TYPE_DICTIONARY and v.size() == 1:
        if v.has("$var"):
            var text = str(v["$var"])
            var parsed = str_to_var(text)
            if parsed == null and text.strip_edges() != "null":
                return {"ok": false, "error": where + ": cannot parse $var text: " + text}
            return {"ok": true, "value": parsed}
        if v.has("$res"):
            var loaded = load(normalize_res_path(str(v["$res"])))
            if loaded == null:
                return {"ok": false, "error": where + ": failed to load resource " + str(v["$res"]) + " (not imported yet, or missing)"}
            return {"ok": true, "value": loaded}
        if v.has("$new"):
            var spec = v["$new"]
            if typeof(spec) != TYPE_DICTIONARY or not spec.has("class"):
                return {"ok": false, "error": where + ": $new needs {\"class\": \"...\", \"properties\": {...}}"}
            var obj = instantiate_class(str(spec["class"]))
            if obj == null or not (obj is Resource):
                if obj is Node:
                    obj.free()
                return {"ok": false, "error": where + ": '" + str(spec["class"]) + "' is not a Resource class that can be created"}
            var errs = apply_resource_properties(obj, spec.get("properties", {}), where)
            if errs.size() > 0:
                return {"ok": false, "error": "; ".join(errs)}
            return {"ok": true, "value": obj}
    match typeof(v):
        TYPE_FLOAT:
            if prop_type == TYPE_INT:
                if v != floor(v):
                    return {"ok": false, "error": where + ": property is an integer but got " + str(v)}
                return {"ok": true, "value": int(v)}
            if prop_type == TYPE_FLOAT:
                return {"ok": true, "value": float(v)}
            if v == floor(v) and abs(v) < 9007199254740992.0:
                return {"ok": true, "value": int(v)}
            return {"ok": true, "value": v}
        TYPE_STRING:
            if prop_type == TYPE_NODE_PATH:
                return {"ok": true, "value": NodePath(v)}
            if prop_type == TYPE_STRING_NAME:
                return {"ok": true, "value": StringName(v)}
            if prop_type == TYPE_OBJECT and v.begins_with("res://"):
                var loaded = load(v)
                if loaded == null:
                    return {"ok": false, "error": where + ": failed to load resource " + v + " (not imported yet, or missing)"}
                return {"ok": true, "value": loaded}
            return {"ok": true, "value": v}
        TYPE_ARRAY:
            var all_numbers = true
            for item in v:
                if typeof(item) != TYPE_FLOAT:
                    all_numbers = false
            if all_numbers:
                match prop_type:
                    TYPE_VECTOR2:
                        if v.size() == 2:
                            return {"ok": true, "value": Vector2(v[0], v[1])}
                    TYPE_VECTOR2I:
                        if v.size() == 2:
                            return {"ok": true, "value": Vector2i(int(v[0]), int(v[1]))}
                    TYPE_VECTOR3:
                        if v.size() == 3:
                            return {"ok": true, "value": Vector3(v[0], v[1], v[2])}
                    TYPE_VECTOR3I:
                        if v.size() == 3:
                            return {"ok": true, "value": Vector3i(int(v[0]), int(v[1]), int(v[2]))}
                    TYPE_VECTOR4:
                        if v.size() == 4:
                            return {"ok": true, "value": Vector4(v[0], v[1], v[2], v[3])}
                    TYPE_RECT2:
                        if v.size() == 4:
                            return {"ok": true, "value": Rect2(v[0], v[1], v[2], v[3])}
                    TYPE_RECT2I:
                        if v.size() == 4:
                            return {"ok": true, "value": Rect2i(int(v[0]), int(v[1]), int(v[2]), int(v[3]))}
                    TYPE_COLOR:
                        if v.size() == 3 or v.size() == 4:
                            return {"ok": true, "value": Color(v[0], v[1], v[2], v[3] if v.size() == 4 else 1.0)}
            var arr = []
            for i in range(v.size()):
                # element_type is known for typed arrays (Array[ItemData], Array[int], ...),
                # which lets "res://" strings load as resources and whole numbers become ints
                var r = resource_json_to_value(v[i], element_type, where + "[" + str(i) + "]")
                if not r.ok:
                    return r
                arr.append(r.value)
            return {"ok": true, "value": arr}
        TYPE_DICTIONARY:
            var d = {}
            for k in v:
                var r = resource_json_to_value(v[k], -1, where + "." + str(k))
                if not r.ok:
                    return r
                d[k] = r.value
            return {"ok": true, "value": d}
        _:
            return {"ok": true, "value": v}

# Build a typed Array (e.g. Array[ItemData]) from a hint string like "24/17:ItemData"
func to_typed_array(items, hint_string):
    var parts = hint_string.split(":", true, 1)
    var element_type = int(parts[0].split("/")[0])
    var class_hint = parts[1] if parts.size() > 1 else ""
    var arr
    if element_type == TYPE_OBJECT:
        var base = StringName(class_hint)
        var element_script = null
        if not ClassDB.class_exists(class_hint):
            element_script = get_script_by_name(class_hint)
            if element_script != null:
                base = element_script.get_instance_base_type()
        arr = Array([], TYPE_OBJECT, base, element_script)
    else:
        arr = Array([], element_type, &"", null)
    for item in items:
        arr.append(item)
    return arr

# Set properties on a resource. Returns a list of error strings (empty on success).
func apply_resource_properties(obj, properties, where):
    var errors = []
    var infos = {}
    for info in obj.get_property_list():
        infos[str(info.name)] = info
    for prop in properties:
        var info = infos.get(str(prop), null)
        var prop_type = int(info.type) if info != null else -1
        var element_type = -1
        if info != null and info.type == TYPE_ARRAY and info.hint == PROPERTY_HINT_TYPE_STRING:
            element_type = int(str(info.hint_string).split(":")[0].split("/")[0])
        var r = resource_json_to_value(properties[prop], prop_type, where + "." + str(prop), element_type)
        if not r.ok:
            errors.append(r.error)
            continue
        var value = r.value
        if info != null and info.type == TYPE_ARRAY and info.hint == PROPERTY_HINT_TYPE_STRING and typeof(value) == TYPE_ARRAY:
            var typed = to_typed_array(value, str(info.hint_string))
            if typed.size() != value.size():
                errors.append(where + "." + str(prop) + ": some elements do not match the array's element type (" + str(info.hint_string) + ")")
                continue
            value = typed
        obj.set(prop, value)
        if info == null and obj.get(prop) == null and value != null:
            errors.append(where + "." + str(prop) + ": no such property on " + obj.get_class() + " (or the value was rejected)")
    return errors

# Resources saved from script have no UID, unlike editor-created ones. Without
# one, references can only be by path. Assign one so they behave like the rest.
func ensure_resource_uid(path):
    if ResourceLoader.get_resource_uid(path) == ResourceUID.INVALID_ID:
        ResourceSaver.set_uid(path, ResourceUID.create_id())

func create_resource(params):
    var path = normalize_res_path(params.resource_path)
    var type_name = str(params.type)
    var res = instantiate_class(type_name)
    if res == null or not (res is Resource):
        if res is Node:
            res.free()
        fail_op("Cannot create a resource of type '" + type_name + "': it must be a built-in Resource class or a registered global class (class_name) that extends Resource")
        return
    var properties = JSON.parse_string(str(params.get("properties_json", "{}")))
    if typeof(properties) != TYPE_DICTIONARY:
        fail_op("properties must be an object")
        return
    var errors = apply_resource_properties(res, properties, type_name)
    if errors.size() > 0:
        fail_op("Failed to create resource, nothing was written: " + "; ".join(errors))
        return
    DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(path.get_base_dir()))
    var save_error = ResourceSaver.save(res, path)
    if save_error != OK:
        fail_op("Failed to save resource: error " + str(save_error))
        return
    ensure_resource_uid(path)
    output_result({
        "success": true,
        "path": path,
        "uid": resource_header_uid(path),
        "class": type_name,
        "native_class": res.get_class(),
        "properties_set": properties.size()
    })

func set_resource_properties(params):
    var path = normalize_res_path(params.resource_path)
    if not FileAccess.file_exists(path):
        fail_op("Resource file does not exist: " + path)
        return
    if not guard_scene_dependencies(path):
        return
    var res = ResourceLoader.load(path, "", ResourceLoader.CACHE_MODE_IGNORE)
    if res == null:
        fail_op("Failed to load resource: " + path)
        return
    if res is PackedScene:
        fail_op(path + " is a scene, not a data resource. Use set_node_properties.")
        return
    var properties = JSON.parse_string(str(params.get("properties_json", "{}")))
    if typeof(properties) != TYPE_DICTIONARY or properties.size() == 0:
        fail_op("properties must be a non-empty object")
        return
    var before = {}
    for prop in properties:
        before[str(prop)] = resource_value_to_json(res.get(str(prop)), 1)
    var errors = apply_resource_properties(res, properties, path.get_file())
    if errors.size() > 0:
        fail_op("Failed to edit resource, nothing was written: " + "; ".join(errors))
        return
    var save_error = save_preserving_uid(res, path)
    if save_error != OK:
        fail_op("Failed to save resource: error " + str(save_error))
        return
    var changed = {}
    for prop in properties:
        changed[str(prop)] = {"before": before[str(prop)], "after": resource_value_to_json(res.get(str(prop)), 1)}
    output_result({"success": true, "path": path, "changed": changed})

# --- sprite sheets -> SpriteFrames ---

# Build a SpriteFrames resource (for AnimatedSprite2D/3D) from a sprite sheet.
# Frame index counts left to right, top to bottom: index = row * columns + column.
func create_sprite_frames(params):
    var path = normalize_res_path(params.resource_path)
    var texture_path = normalize_res_path(params.texture_path)
    var texture = load(texture_path)
    if texture == null or not (texture is Texture2D):
        fail_op("Failed to load texture " + texture_path + ". If it was added outside the editor, run run_import first.")
        return
    var fw = int(params.frame_width)
    var fh = int(params.frame_height)
    var margin = int(params.get("margin", 0))
    var sep = int(params.get("separation", 0))
    if fw < 1 or fh < 1:
        fail_op("frameWidth and frameHeight must be positive")
        return
    var columns = int((texture.get_width() - margin + sep) / (fw + sep))
    var rows = int((texture.get_height() - margin + sep) / (fh + sep))
    if columns < 1 or rows < 1:
        fail_op("A " + str(fw) + "x" + str(fh) + " frame does not fit in the " + str(texture.get_width()) + "x" + str(texture.get_height()) + " texture")
        return
    var frames = SpriteFrames.new()
    var summary = []
    var wants_default = false
    for anim in params.animations:
        if str(anim.get("name", "")) == "default":
            wants_default = true
    if not wants_default:
        frames.remove_animation("default")
    for anim in params.animations:
        var anim_name = str(anim.get("name", ""))
        if anim_name == "":
            fail_op("Every animation needs a name")
            return
        if frames.has_animation(anim_name) and not (anim_name == "default" and frames.get_frame_count("default") == 0):
            fail_op("Duplicate animation name: " + anim_name)
            return
        var indices = []
        if anim.has("frames"):
            for i in anim.frames:
                indices.append(int(i))
        elif anim.has("row"):
            var row = int(anim.row)
            if row < 0 or row >= rows:
                fail_op("Animation '" + anim_name + "': row " + str(row) + " is out of range (the sheet has " + str(rows) + " rows, 0-" + str(rows - 1) + ")")
                return
            var start = int(anim.get("start_column", 0))
            var count = int(anim.get("frame_count", columns - start))
            if start < 0 or count < 1 or start + count > columns:
                fail_op("Animation '" + anim_name + "': columns " + str(start) + ".." + str(start + count - 1) + " are out of range (the sheet has " + str(columns) + " columns)")
                return
            for c in range(start, start + count):
                indices.append(row * columns + c)
        else:
            fail_op("Animation '" + anim_name + "' needs either row or frames")
            return
        if indices.size() == 0:
            fail_op("Animation '" + anim_name + "' has no frames")
            return
        if anim_name != "default" or not frames.has_animation("default"):
            frames.add_animation(anim_name)
        for idx in indices:
            if idx < 0 or idx >= columns * rows:
                fail_op("Animation '" + anim_name + "': frame index " + str(idx) + " is out of range (the sheet has " + str(columns * rows) + " frames, 0-" + str(columns * rows - 1) + ")")
                return
            var atlas = AtlasTexture.new()
            atlas.atlas = texture
            atlas.region = Rect2(margin + (idx % columns) * (fw + sep), margin + int(idx / columns) * (fh + sep), fw, fh)
            frames.add_frame(anim_name, atlas)
        var fps = float(anim.get("fps", 10))
        frames.set_animation_speed(anim_name, fps)
        frames.set_animation_loop(anim_name, bool(anim.get("loop", true)))
        summary.append({"name": anim_name, "frames": indices.size(), "fps": fps, "loop": bool(anim.get("loop", true))})
    DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(path.get_base_dir()))
    var save_error = ResourceSaver.save(frames, path)
    if save_error != OK:
        fail_op("Failed to save SpriteFrames: error " + str(save_error))
        return
    ensure_resource_uid(path)
    output_result({
        "success": true,
        "path": path,
        "texture": texture_path,
        "columns": columns,
        "rows": rows,
        "frame_size": [fw, fh],
        "animations": summary
    })
