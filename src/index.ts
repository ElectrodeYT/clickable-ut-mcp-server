#!/usr/bin/env node

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { execFile, spawn, ChildProcess, exec } from "child_process";
import { promisify } from "util";
import { readFile, unlink } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

const execFileAsync = promisify(execFile);
const execAsync = promisify(exec);

// Xwayland session management
let xwaylandProcess: ChildProcess | null = null;
let xwaylandDisplay: string | null = null;
let fluxboxProcess: ChildProcess | null = null;

// Check if fluxbox is installed
async function checkFluxboxInstalled(): Promise<boolean> {
  try {
    await execFileAsync("which", ["fluxbox"]);
    return true;
  } catch {
    return false;
  }
}

// Get a random DISPLAY number in range 100-200
function getRandomDisplayNumber(): number {
  return Math.floor(Math.random() * 101) + 100;
}

// Start rootful Xwayland session
async function startXwayland(): Promise<string> {
  // Try up to 10 times to find an available DISPLAY
  for (let attempt = 0; attempt < 10; attempt++) {
    const displayNum = getRandomDisplayNumber();
    const display = `:${displayNum}`;
    
    try {
      // Check if display is already in use
      await execFileAsync("xdpyinfo", ["-display", display]);
      // If we get here, display is in use, try another
      continue;
    } catch {
      // Display not in use, start Xwayland on it
      try {
        const xwaylandProc = spawn("Xwayland", [
          display,
          "-ac", // Disable access control
          "-retro", // Enable window decorations
          "-decorate", // Enable window decorations
          "-noreset", // Don't reset after last client exits
          "-geometry", "1024x768", // Set geometry
        ], {
          stdio: "ignore",
          detached: true,
        });
        
        // Give Xwayland time to start
        await new Promise(resolve => setTimeout(resolve, 2000));
        
        // Verify it's running
        try {
          await execFileAsync("xdpyinfo", ["-display", display]);
          xwaylandProcess = xwaylandProc;
          xwaylandDisplay = display;
          console.error(`Started Xwayland on ${display}`);
          return display;
        } catch {
          // Failed to start, kill and try again
          xwaylandProc.kill();
          continue;
        }
      } catch (error) {
        console.error(`Failed to start Xwayland on ${display}:`, error);
        continue;
      }
    }
  }
  
  throw new Error("Failed to start Xwayland after 10 attempts");
}

// Start fluxbox window manager in Xwayland session
async function startFluxbox(display: string): Promise<void> {
  const hasFluxbox = await checkFluxboxInstalled();
  if (!hasFluxbox) {
    console.error("fluxbox not found, skipping window manager startup");
    return;
  }
  
  try {
    const fluxboxProc = spawn("fluxbox", [], {
      stdio: "ignore",
      detached: true,
      env: {
        ...process.env,
        DISPLAY: display,
      },
    });
    
    fluxboxProcess = fluxboxProc;
    console.error("Started fluxbox window manager");
  } catch (error) {
    console.error("Failed to start fluxbox:", error);
  }
}

// Stop Xwayland session and fluxbox
function stopXwayland(): void {
  if (fluxboxProcess) {
    fluxboxProcess.kill();
    fluxboxProcess = null;
    console.error("Stopped fluxbox window manager");
  }
  
  if (xwaylandProcess) {
    xwaylandProcess.kill();
    xwaylandProcess = null;
    xwaylandDisplay = null;
    console.error("Stopped Xwayland session");
  }
}

// Track running desktop applications with window information
interface AppInfo {
  process: ChildProcess;
  windowId?: string;
  windowGeometry?: { x: number; y: number; width: number; height: number };
  appName?: string;
  lastHealthCheck?: number;
  windowsBefore?: Set<string>; // Windows that existed before app launch
  hasExited?: boolean;
}

const runningApps: Map<string, AppInfo> = new Map();

// Check if clickable is installed
async function checkClickableInstalled(): Promise<boolean> {
  try {
    await execFileAsync("which", ["clickable"]);
    return true;
  } catch {
    return false;
  }
}

// Check if xdotool is installed
async function checkXdotoolInstalled(): Promise<boolean> {
  try {
    await execFileAsync("which", ["xdotool"]);
    return true;
  } catch {
    return false;
  }
}

// Detect if running on native Wayland (before Xwayland startup)
async function isNativeWayland(): Promise<boolean> {
  const waylandDisplay = process.env.WAYLAND_DISPLAY;
  const xdgSessionType = process.env.XDG_SESSION_TYPE;
  return !!(waylandDisplay || xdgSessionType === "wayland");
}

// Get environment with X display (Xwayland if on Wayland, otherwise default X)
async function getEnvironmentWithDisplay(): Promise<NodeJS.ProcessEnv> {
  const env = { ...process.env };
  
  // If we have an Xwayland session, use that
  if (xwaylandDisplay) {
    env.DISPLAY = xwaylandDisplay;
  } else if (!env.DISPLAY) {
    // Set DISPLAY default if not already set
    env.DISPLAY = ":0";
  }
  
  // Set XAUTHORITY default if not already set
  if (!env.XAUTHORITY) {
    const homeDir = env.HOME || process.env.HOME;
    if (homeDir) {
      env.XAUTHORITY = `${homeDir}/.Xauthority`;
    }
  }
  
  return env;
}

// Get window information using xdotool
async function getWindowInfo(appName?: string): Promise<string> {
  const env = await getEnvironmentWithDisplay();
  
  try {
    if (appName) {
      // Search for window by name
      const { stdout } = await execFileAsync("xdotool", ["search", "--name", appName], { env });
      return `Window IDs matching "${appName}":\n${stdout}`;
    } else {
      // List all windows
      const { stdout } = await execFileAsync("xdotool", ["search", "--onlyvisible", "--name", "."], { env });
      return `All visible windows:\n${stdout}`;
    }
  } catch (error: any) {
    return `Error getting window info: ${error.message}`;
  }
}

// Get list of all current window IDs using xdotool
async function getWindowList(): Promise<Set<string>> {
  const windowIds = new Set<string>();
  const env = await getEnvironmentWithDisplay();
  
  try {
    const { stdout } = await execFileAsync("xdotool", ["search", "--onlyvisible", "--name", "."], { env });
    const lines = stdout.trim().split("\n");
    for (const line of lines) {
      const windowId = line.trim();
      if (windowId) {
        windowIds.add(windowId);
      }
    }
  } catch (error) {
    // xdotool not available or failed
  }
  return windowIds;
}

// Find new window by comparing before/after window lists
async function findNewWindow(windowsBefore: Set<string>): Promise<{ windowId: string; geometry: { x: number; y: number; width: number; height: number } } | null> {
  const env = await getEnvironmentWithDisplay();
  
  try {
    const { stdout } = await execFileAsync("xdotool", ["search", "--onlyvisible", "--name", "."], { env });
    const lines = stdout.trim().split("\n");
    
    for (const line of lines) {
      const windowId = line.trim();
      if (!windowId) continue;
      
      // Check if this is a new window (not in the before list)
      if (!windowsBefore.has(windowId)) {
        // Get geometry using xdotool
        try {
          const { stdout: geoOut } = await execFileAsync("xdotool", [
            "getwindowgeometry",
            "--shell",
            windowId
          ], { env });
          
          // Parse shell format output: X=123\nY=456\nWIDTH=800\nHEIGHT=600...
          const x = parseInt(geoOut.match(/X=(\d+)/)?.[1] || "0");
          const y = parseInt(geoOut.match(/Y=(\d+)/)?.[1] || "0");
          const width = parseInt(geoOut.match(/WIDTH=(\d+)/)?.[1] || "0");
          const height = parseInt(geoOut.match(/HEIGHT=(\d+)/)?.[1] || "0");
          
          return {
            windowId,
            geometry: { x, y, width, height }
          };
        } catch {
          // Failed to get geometry, skip this window
          continue;
        }
      }
    }
  } catch (error) {
    // xdotool failed
  }
  
  return null;
}

// Find window using xdotool
async function findWindow(appId: string, appInfo: AppInfo): Promise<{ windowId: string; geometry: { x: number; y: number; width: number; height: number } } | null> {
  const env = await getEnvironmentWithDisplay();
  
  // If we have a stored window ID, verify it still exists and get updated geometry
  if (appInfo.windowId) {
    try {
      const { stdout } = await execFileAsync("xdotool", [
        "getwindowgeometry",
        "--shell",
        appInfo.windowId
      ], { env });
      
      // Parse shell format output
      const x = parseInt(stdout.match(/X=(\d+)/)?.[1] || "0");
      const y = parseInt(stdout.match(/Y=(\d+)/)?.[1] || "0");
      const width = parseInt(stdout.match(/WIDTH=(\d+)/)?.[1] || "0");
      const height = parseInt(stdout.match(/HEIGHT=(\d+)/)?.[1] || "0");
      
      return {
        windowId: appInfo.windowId,
        geometry: { x, y, width, height }
      };
    } catch (error) {
      // Window not found or xdotool failed
    }
  }
  
  // If we have a before list, try to find the new window
  if (appInfo.windowsBefore) {
    return await findNewWindow(appInfo.windowsBefore);
  }
  
  return null;
}

// Check if app window is still alive
async function checkWindowAlive(appId: string, appInfo: AppInfo): Promise<boolean> {
  // Check if process is still running
  if (!appInfo.process || appInfo.process.killed) {
    return false;
  }
  
  // Try to find the window
  const windowInfo = await findWindow(appId, appInfo);
  return windowInfo !== null;
}

// Update window information for an app
async function updateWindowInfo(appId: string): Promise<void> {
  const appInfo = runningApps.get(appId);
  if (!appInfo) return;
  
  const windowInfo = await findWindow(appId, appInfo);
  if (windowInfo) {
    appInfo.windowId = windowInfo.windowId;
    appInfo.windowGeometry = windowInfo.geometry;
    appInfo.lastHealthCheck = Date.now();
  }
}

// Convert relative coordinates to absolute
function toAbsoluteCoordinates(appInfo: AppInfo, relX: number, relY: number): { x: number; y: number } {
  if (appInfo.windowGeometry) {
    return {
      x: appInfo.windowGeometry.x + relX,
      y: appInfo.windowGeometry.y + relY
    };
  }
  // Fallback to relative coordinates if no window geometry
  return { x: relX, y: relY };
}

// Focus window using xdotool with short timeout for rapid testing
async function focusWindow(windowId: string): Promise<void> {
  const env = await getEnvironmentWithDisplay();
  
  try {
    await execFileAsync("xdotool", ["windowactivate", "--sync", windowId], {
      timeout: 500, // Short timeout for rapid testing
      env,
    });
    // Brief delay to let the window come into focus
    await new Promise(resolve => setTimeout(resolve, 100));
  } catch (error) {
    // Ignore errors - window might already be focused or xdotool might not be available
  }
}

// Execute clickable command
async function executeClickable(args: string[], directory?: string): Promise<{ stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync("clickable", args, {
      maxBuffer: 10 * 1024 * 1024, // 10MB buffer
      cwd: directory,
    });
    return { stdout, stderr };
  } catch (error: any) {
    return {
      stdout: error.stdout || "",
      stderr: error.stderr || error.message || "Unknown error occurred",
    };
  }
}

// Define available tools
const TOOLS: Tool[] = [
  {
    name: "clickable_build",
    description: "Build the Ubuntu Touch application using clickable. This compiles your app and creates a click package.",
    inputSchema: {
      type: "object",
      properties: {
        architecture: {
          type: "string",
          description: "Target architecture (e.g., armhf, arm64, amd64). Optional, uses default if not specified.",
        },
        directory: {
          type: "string",
          description: "Project directory path. If not specified, uses current directory.",
        },
        skip_review: {
          type: "boolean",
          description: "Skip click review process",
          default: false,
        },
      },
    },
  },
  {
    name: "clickable_clean",
    description: "Clean build artifacts and temporary files created by clickable.",
    inputSchema: {
      type: "object",
      properties: {
        directory: {
          type: "string",
          description: "Project directory path. If not specified, uses current directory.",
        },
      },
    },
  },
  {
    name: "clickable_install",
    description: "Install the built click package to a connected Ubuntu Touch device.",
    inputSchema: {
      type: "object",
      properties: {
        directory: {
          type: "string",
          description: "Project directory path. If not specified, uses current directory.",
        },
        architecture: {
          type: "string",
          description: "Target architecture (e.g., armhf, arm64, amd64).",
        },
      },
    },
  },
  {
    name: "clickable_launch",
    description: "Launch the application on the connected Ubuntu Touch device.",
    inputSchema: {
      type: "object",
      properties: {
        directory: {
          type: "string",
          description: "Project directory path. If not specified, uses current directory.",
        },
      },
    },
  },
  {
    name: "clickable_logs",
    description: "View application logs from the Ubuntu Touch device.",
    inputSchema: {
      type: "object",
      properties: {
        directory: {
          type: "string",
          description: "Project directory path. If not specified, uses current directory.",
        },
      },
    },
  },
  {
    name: "clickable_shell",
    description: "Open a shell in the clickable build container or on the device.",
    inputSchema: {
      type: "object",
      properties: {
        directory: {
          type: "string",
          description: "Project directory path. If not specified, uses current directory.",
        },
        container: {
          type: "boolean",
          description: "Open shell in build container instead of device",
          default: false,
        },
      },
    },
  },
  {
    name: "clickable_devices",
    description: "List connected Ubuntu Touch devices.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "clickable_review",
    description: "Run click-review to check the package for potential issues.",
    inputSchema: {
      type: "object",
      properties: {
        directory: {
          type: "string",
          description: "Project directory path. If not specified, uses current directory.",
        },
      },
    },
  },
  {
    name: "clickable_custom",
    description: "Execute a custom clickable command with any arguments.",
    inputSchema: {
      type: "object",
      properties: {
        command: {
          type: "string",
          description: "The clickable command to run (e.g., 'build --debug')",
        },
        directory: {
          type: "string",
          description: "Project directory path. If not specified, uses current directory.",
        },
      },
      required: ["command"],
    },
  },
  {
    name: "desktop_app_start",
    description: "Start the application in desktop mode (non-blocking). Returns an app ID that can be used to control the application.",
    inputSchema: {
      type: "object",
      properties: {
        directory: {
          type: "string",
          description: "Project directory path. If not specified, uses current directory.",
        },
        app_id: {
          type: "string",
          description: "Custom identifier for this app instance. If not specified, uses the app name from clickable.yaml",
        },
      },
    },
  },
  {
    name: "desktop_app_stop",
    description: "Stop a running desktop application by app ID.",
    inputSchema: {
      type: "object",
      properties: {
        app_id: {
          type: "string",
          description: "The app ID returned from desktop_app_start",
        },
      },
      required: ["app_id"],
    },
  },
  {
    name: "desktop_app_list",
    description: "List all running desktop applications managed by this server.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "desktop_input_click",
    description: "Simulate a mouse click at coordinates relative to the app window. Coordinates are automatically adjusted based on window position. Uses xdotool (works with Xwayland on Wayland systems). Gracefully handles if window was closed.",
    inputSchema: {
      type: "object",
      properties: {
        app_id: {
          type: "string",
          description: "App ID from desktop_app_start. If provided, coordinates are relative to the app window.",
        },
        x: {
          type: "number",
          description: "X coordinate relative to the app window (or absolute if no app_id provided)",
        },
        y: {
          type: "number",
          description: "Y coordinate relative to the app window (or absolute if no app_id provided)",
        },
        button: {
          type: "string",
          description: "Mouse button: 'left', 'right', or 'middle'",
          default: "left",
        },
      },
      required: ["x", "y"],
    },
  },
  {
    name: "desktop_input_drag",
    description: "Simulate a mouse click-and-drag operation from start coordinates to end coordinates. Useful for dragging UI elements, selecting text, or drawing. Uses xdotool (works with Xwayland on Wayland systems). Gracefully handles if window was closed.",
    inputSchema: {
      type: "object",
      properties: {
        app_id: {
          type: "string",
          description: "App ID from desktop_app_start. If provided, coordinates are relative to the app window.",
        },
        x1: {
          type: "number",
          description: "Starting X coordinate relative to the app window (or absolute if no app_id provided)",
        },
        y1: {
          type: "number",
          description: "Starting Y coordinate relative to the app window (or absolute if no app_id provided)",
        },
        x2: {
          type: "number",
          description: "Ending X coordinate relative to the app window (or absolute if no app_id provided)",
        },
        y2: {
          type: "number",
          description: "Ending Y coordinate relative to the app window (or absolute if no app_id provided)",
        },
        button: {
          type: "string",
          description: "Mouse button: 'left', 'right', or 'middle'",
          default: "left",
        },
      },
      required: ["x1", "y1", "x2", "y2"],
    },
  },
  {
    name: "desktop_input_scroll",
    description: "Simulate mouse wheel scrolling at a specific position. Positive values scroll up/away, negative values scroll down/towards. Uses xdotool (works with Xwayland on Wayland systems). Gracefully handles if window was closed.",
    inputSchema: {
      type: "object",
      properties: {
        app_id: {
          type: "string",
          description: "App ID from desktop_app_start. If provided, coordinates are relative to the app window.",
        },
        x: {
          type: "number",
          description: "X coordinate where to scroll, relative to the app window (or absolute if no app_id provided)",
        },
        y: {
          type: "number",
          description: "Y coordinate where to scroll, relative to the app window (or absolute if no app_id provided)",
        },
        amount: {
          type: "number",
          description: "Number of scroll steps. Positive = scroll up/away, negative = scroll down/towards. Each step is typically one notch of the mouse wheel.",
        },
      },
      required: ["x", "y", "amount"],
    },
  },
  {
    name: "desktop_input_type",
    description: "Simulate keyboard typing using xdotool (works with Xwayland on Wayland systems). Gracefully handles if window was closed.",
    inputSchema: {
      type: "object",
      properties: {
        app_id: {
          type: "string",
          description: "App ID from desktop_app_start. If provided, verifies app is still running before typing.",
        },
        text: {
          type: "string",
          description: "Text to type",
        },
        delay_ms: {
          type: "number",
          description: "Delay in milliseconds between keystrokes",
          default: 50,
        },
      },
      required: ["text"],
    },
  },
  {
    name: "desktop_input_key",
    description: "Simulate pressing a specific key or key combination using xdotool (works with Xwayland on Wayland systems). Gracefully handles if window was closed.",
    inputSchema: {
      type: "object",
      properties: {
        app_id: {
          type: "string",
          description: "App ID from desktop_app_start. If provided, verifies app is still running before key press.",
        },
        key: {
          type: "string",
          description: "Key to press (e.g., 'Return', 'Tab', 'Escape', 'ctrl+c', 'alt+Tab')",
        },
      },
      required: ["key"],
    },
  },
  {
    name: "desktop_window_info",
    description: "Get information about windows using xdotool (works with Xwayland on Wayland systems).",
    inputSchema: {
      type: "object",
      properties: {
        app_name: {
          type: "string",
          description: "Optional: filter by application name",
        },
      },
    },
  },
  {
    name: "desktop_screenshot",
    description: "Take a screenshot of the desktop or a specific app window and return it as base64-encoded image data. The model can view and analyze the screenshot directly.",
    inputSchema: {
      type: "object",
      properties: {
        app_id: {
          type: "string",
          description: "Optional: App ID to capture its window specifically. If provided, only that app's window will be captured.",
        },
        description: {
          type: "string",
          description: "Optional: Description of what you're capturing (e.g., 'login screen', 'error message') for context.",
        },
      },
    },
  },
];

// Create server instance
const server = new Server(
  {
    name: "clickable-mcp-server",
    version: "0.2.0",
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

// Handle list tools request
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: TOOLS,
  };
});

// Handle tool execution
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  // Check if clickable is installed (skip check for desktop control tools)
  if (!name.startsWith("desktop_")) {
    const isInstalled = await checkClickableInstalled();
    if (!isInstalled) {
      return {
        content: [
          {
            type: "text",
            text: "Error: clickable is not installed or not in PATH. Please install clickable first:\npip3 install --user clickable-ut\nOr visit: https://clickable-ut.dev/",
          },
        ],
      };
    }
  }

  try {
    let clickableArgs: string[] = [];
    const toolArgs = args as Record<string, any>;

    switch (name) {
      case "clickable_build": {
        clickableArgs = ["build"];
        if (toolArgs.architecture) {
          clickableArgs.push("--arch", toolArgs.architecture);
        }
        if (toolArgs.skip_review) {
          clickableArgs.push("--skip-review");
        }
        break;
      }

      case "clickable_clean": {
        clickableArgs = ["clean"];
        break;
      }

      case "clickable_install": {
        clickableArgs = ["install"];
        if (toolArgs.architecture) {
          clickableArgs.push("--arch", toolArgs.architecture);
        }
        break;
      }

      case "clickable_launch": {
        clickableArgs = ["launch"];
        break;
      }

      case "clickable_logs": {
        clickableArgs = ["logs"];
        break;
      }

      case "clickable_shell": {
        clickableArgs = toolArgs.container ? ["shell", "--container"] : ["shell"];
        break;
      }

      case "clickable_devices": {
        clickableArgs = ["devices"];
        break;
      }

      case "clickable_review": {
        clickableArgs = ["review"];
        break;
      }

      case "clickable_custom": {
        clickableArgs = toolArgs.command.split(" ");
        break;
      }

      case "desktop_app_start": {
        // First, build the app to avoid timeouts from long builds
        const buildResult = await executeClickable(["build"], toolArgs.directory);
        
        // Check if build failed
        if (buildResult.stderr && (
          buildResult.stderr.includes("Error") || 
          buildResult.stderr.includes("error:") ||
          buildResult.stderr.includes("FAILED") ||
          buildResult.stderr.includes("BUILD FAILED")
        )) {
          return {
            content: [
              {
                type: "text",
                text: `Build failed. Cannot start app.\n\nBuild output:\n${buildResult.stdout}\n\nErrors:\n${buildResult.stderr}`,
              },
            ],
            isError: true,
          };
        }
        
        // Get list of windows before starting the app
        const windowsBefore = await getWindowList();
        
        // Start the app in desktop mode as a background process
        const appId = toolArgs.app_id || `app_${Date.now()}`;
        const args = ["desktop", "--no-nvidia"];

        const env = await getEnvironmentWithDisplay();
        const child = spawn("clickable", args, {
          stdio: "pipe",
          detached: false,
          env, // Use environment with Xwayland or default X display
          cwd: toolArgs.directory,
        });

        // Create AppInfo with process tracking and before-window list
        const appInfo: AppInfo = {
          process: child,
          appName: appId,
          windowsBefore, // Store the before list for later comparison
        };

        runningApps.set(appId, appInfo);

        let output = "";
        child.stdout?.on("data", (data) => {
          output += data.toString();
        });

        child.stderr?.on("data", (data) => {
          output += data.toString();
        });

        // Handle process exit
        child.on("exit", (code) => {
          runningApps.forEach((info, id) => {
            if (info.appName === appId) {
              info.hasExited = true;
            }
          });
          runningApps.delete(appId);
        });

        // Give it a moment to start and find the window
        await new Promise((resolve) => setTimeout(resolve, 3000));

        // Try to find and track the window
        await updateWindowInfo(appId);

        const windowInfo = appInfo.windowGeometry
          ? `\nWindow found at (${appInfo.windowGeometry.x}, ${appInfo.windowGeometry.y}) ` +
            `size: ${appInfo.windowGeometry.width}x${appInfo.windowGeometry.height}` +
            (appInfo.windowId ? `\nWindow ID: ${appInfo.windowId}` : "")
          : "\nWindow tracking: coordinates will be treated as absolute (window not found yet)";

        return {
          content: [
            {
              type: "text",
              text: `Desktop app started with ID: ${appId}\nOutput: ${output}${windowInfo}\n\nNote: All coordinates are relative to the app window. The app ID will automatically track the window position.`,
            },
          ],
        };
      }

      case "desktop_app_stop": {
        const appId = toolArgs.app_id;
        const appInfo = runningApps.get(appId);

        if (!appInfo) {
          return {
            content: [
              {
                type: "text",
                text: `No running app found with ID: ${appId}`,
              },
            ],
            isError: true,
          };
        }

        // Try to close the window gracefully using xdotool
        if (appInfo.windowId) {
          const env = await getEnvironmentWithDisplay();
          
          try {
            // Use xdotool windowclose to send a close event to the window
            await execFileAsync("xdotool", ["windowclose", appInfo.windowId], { env });
            
            // Wait a moment for the window to close gracefully
            await new Promise((resolve) => setTimeout(resolve, 1000));
            
            // Check if the window is actually closed
            const isStillAlive = await checkWindowAlive(appId, appInfo);
            
            if (isStillAlive) {
              // If still alive, try windowkill (force close)
              await execFileAsync("xdotool", ["windowkill", appInfo.windowId], { env });
              await new Promise((resolve) => setTimeout(resolve, 500));
            }
          } catch (error) {
            // If xdotool fails, fall back to process kill
            console.error("xdotool window close failed, falling back to process kill:", error);
            appInfo.process.kill("SIGTERM");
            await new Promise((resolve) => setTimeout(resolve, 1000));
            if (!appInfo.hasExited) {
              appInfo.process.kill("SIGKILL");
            }
          }
        } else {
          // No window ID, fall back to process kill
          appInfo.process.kill("SIGTERM");
          await new Promise((resolve) => setTimeout(resolve, 1000));
          if (!appInfo.hasExited) {
            appInfo.process.kill("SIGKILL");
          }
        }

        // Clean up
        runningApps.delete(appId);

        return {
          content: [
            {
              type: "text",
              text: `App ${appId} stopped successfully`,
            },
          ],
        };
      }

      case "desktop_app_list": {
        const appDetails: string[] = [];
        
        for (const [appId, appInfo] of runningApps.entries()) {
          const isAlive = await checkWindowAlive(appId, appInfo);
          const status = isAlive ? "✓ running" : "⚠ window closed";
          const geometry = appInfo.windowGeometry 
            ? ` [${appInfo.windowGeometry.width}x${appInfo.windowGeometry.height}]`
            : "";
          appDetails.push(`${appId}: ${status}${geometry}`);
          
          // Clean up dead apps
          if (!isAlive && appInfo.process.killed) {
            runningApps.delete(appId);
          }
        }
        
        return {
          content: [
            {
              type: "text",
              text: appDetails.length > 0
                ? `Running apps:\n${appDetails.join("\n")}`
                : "No apps currently running",
            },
          ],
        };
      }

      case "desktop_input_click": {
        // Check if app_id provided and get window info
        let absoluteX = toolArgs.x;
        let absoluteY = toolArgs.y;
        let appStatus = "";
        
        if (toolArgs.app_id) {
          const appInfo = runningApps.get(toolArgs.app_id);
          
          if (!appInfo) {
            return {
              content: [
                {
                  type: "text",
                  text: `Error: No app found with ID: ${toolArgs.app_id}. Use desktop_app_list to see running apps.`,
                },
              ],
              isError: true,
            };
          }
          
          // Check if app is still alive
          const isAlive = await checkWindowAlive(toolArgs.app_id, appInfo);
          if (!isAlive) {
            return {
              content: [
                {
                  type: "text",
                  text: `Error: App window ${toolArgs.app_id} has been closed. Please start a new instance with desktop_app_start.`,
                },
              ],
              isError: true,
            };
          }
          
          // Update window info and convert to absolute coordinates
          await updateWindowInfo(toolArgs.app_id);
          
          // Focus the window first to ensure it's visible
          if (appInfo.windowId) {
            await focusWindow(appInfo.windowId);
          }
          
          const absCoords = toAbsoluteCoordinates(appInfo, toolArgs.x, toolArgs.y);
          absoluteX = absCoords.x;
          absoluteY = absCoords.y;
          appStatus = ` (relative to ${toolArgs.app_id} window at ${appInfo.windowGeometry?.x || 0}, ${appInfo.windowGeometry?.y || 0})`;
        }
        
        // Use xdotool for all input (works with Xwayland on Wayland systems)
        const env = await getEnvironmentWithDisplay();
        
        try {
          const hasXdotool = await checkXdotoolInstalled();
          if (!hasXdotool) {
            return {
              content: [
                {
                  type: "text",
                  text: "Error: xdotool is required for input simulation.\nInstall it with: sudo apt install xdotool",
                },
              ],
              isError: true,
            };
          }

          const button = toolArgs.button === "right" ? "3" : toolArgs.button === "middle" ? "2" : "1";
          await execFileAsync("xdotool", ["mousemove", String(absoluteX), String(absoluteY)], { env });
          await execFileAsync("xdotool", ["click", button], { env });
          
          return {
            content: [
              {
                type: "text",
                text: `Clicked at (${toolArgs.x}, ${toolArgs.y}) → absolute (${absoluteX}, ${absoluteY})${appStatus} with ${toolArgs.button || "left"} button`,
              },
            ],
          };
        } catch (error: any) {
          return {
            content: [
              {
                type: "text",
                text: `Error: xdotool not found. Install it with: sudo apt install xdotool`,
              },
            ],
            isError: true,
          };
        }
      }

      case "desktop_input_drag": {
        let absoluteX1 = toolArgs.x1;
        let absoluteY1 = toolArgs.y1;
        let absoluteX2 = toolArgs.x2;
        let absoluteY2 = toolArgs.y2;
        let appStatus = "";
        
        if (toolArgs.app_id) {
          const appInfo = runningApps.get(toolArgs.app_id);
          
          if (!appInfo) {
            return {
              content: [
                {
                  type: "text",
                  text: `Error: No app found with ID: ${toolArgs.app_id}. Use desktop_app_list to see running apps.`,
                },
              ],
              isError: true,
            };
          }
          
          // Check if app is still alive
          const isAlive = await checkWindowAlive(toolArgs.app_id, appInfo);
          if (!isAlive) {
            return {
              content: [
                {
                  type: "text",
                  text: `Error: App window ${toolArgs.app_id} has been closed. Please start a new instance with desktop_app_start.`,
                },
              ],
              isError: true,
            };
          }
          
          // Update window info and convert to absolute coordinates
          await updateWindowInfo(toolArgs.app_id);
          
          // Focus the window first to ensure it's visible
          if (appInfo.windowId) {
            await focusWindow(appInfo.windowId);
          }
          
          const absCoords1 = toAbsoluteCoordinates(appInfo, toolArgs.x1, toolArgs.y1);
          absoluteX1 = absCoords1.x;
          absoluteY1 = absCoords1.y;
          
          const absCoords2 = toAbsoluteCoordinates(appInfo, toolArgs.x2, toolArgs.y2);
          absoluteX2 = absCoords2.x;
          absoluteY2 = absCoords2.y;
          
          appStatus = ` (relative to ${toolArgs.app_id} window at ${appInfo.windowGeometry?.x || 0}, ${appInfo.windowGeometry?.y || 0})`;
        }
        
        // Use xdotool for all input (works with Xwayland on Wayland systems)
        const env = await getEnvironmentWithDisplay();
        
        try {
          const hasXdotool = await checkXdotoolInstalled();
          if (!hasXdotool) {
            return {
              content: [
                {
                  type: "text",
                  text: "Error: xdotool is required for input simulation.\nInstall it with: sudo apt install xdotool",
                },
              ],
              isError: true,
            };
          }

          const button = toolArgs.button === "right" ? "3" : toolArgs.button === "middle" ? "2" : "1";
          
          // Move to start position
          await execFileAsync("xdotool", ["mousemove", String(absoluteX1), String(absoluteY1)], { env });
          // Press mouse button
          await execFileAsync("xdotool", ["mousedown", button], { env });
          // Drag to end position
          await execFileAsync("xdotool", ["mousemove", String(absoluteX2), String(absoluteY2)], { env });
          // Release mouse button
          await execFileAsync("xdotool", ["mouseup", button], { env });
          
          return {
            content: [
              {
                type: "text",
                text: `Dragged from (${toolArgs.x1}, ${toolArgs.y1}) → (${toolArgs.x2}, ${toolArgs.y2}) / absolute (${absoluteX1}, ${absoluteY1}) → (${absoluteX2}, ${absoluteY2})${appStatus} with ${toolArgs.button || "left"} button`,
              },
            ],
          };
        } catch (error: any) {
          return {
            content: [
              {
                type: "text",
                text: `Error: xdotool not found. Install it with: sudo apt install xdotool`,
              },
            ],
            isError: true,
          };
        }
      }

      case "desktop_input_scroll": {
        let absoluteX = toolArgs.x;
        let absoluteY = toolArgs.y;
        let appStatus = "";
        
        if (toolArgs.app_id) {
          const appInfo = runningApps.get(toolArgs.app_id);
          
          if (!appInfo) {
            return {
              content: [
                {
                  type: "text",
                  text: `Error: No app found with ID: ${toolArgs.app_id}. Use desktop_app_list to see running apps.`,
                },
              ],
              isError: true,
            };
          }
          
          // Check if app is still alive
          const isAlive = await checkWindowAlive(toolArgs.app_id, appInfo);
          if (!isAlive) {
            return {
              content: [
                {
                  type: "text",
                  text: `Error: App window ${toolArgs.app_id} has been closed. Please start a new instance with desktop_app_start.`,
                },
              ],
              isError: true,
            };
          }
          
          // Update window info and convert to absolute coordinates
          await updateWindowInfo(toolArgs.app_id);
          
          // Focus the window first to ensure it's visible
          if (appInfo.windowId) {
            await focusWindow(appInfo.windowId);
          }
          
          const absCoords = toAbsoluteCoordinates(appInfo, toolArgs.x, toolArgs.y);
          absoluteX = absCoords.x;
          absoluteY = absCoords.y;
          appStatus = ` (relative to ${toolArgs.app_id} window at ${appInfo.windowGeometry?.x || 0}, ${appInfo.windowGeometry?.y || 0})`;
        }
        
        // Use xdotool for all input (works with Xwayland on Wayland systems)
        const env = await getEnvironmentWithDisplay();
        
        try {
          const hasXdotool = await checkXdotoolInstalled();
          if (!hasXdotool) {
            return {
              content: [
                {
                  type: "text",
                  text: "Error: xdotool is required for input simulation.\nInstall it with: sudo apt install xdotool",
                },
              ],
              isError: true,
            };
          }

          // Move to scroll position
          await execFileAsync("xdotool", ["mousemove", String(absoluteX), String(absoluteY)], { env });
          
          // Determine scroll direction and button
          // Button 4 = scroll up, Button 5 = scroll down
          const scrollUp = toolArgs.amount > 0;
          const button = scrollUp ? "4" : "5";
          const steps = Math.abs(toolArgs.amount);
          
          // Perform scroll clicks
          for (let i = 0; i < steps; i++) {
            await execFileAsync("xdotool", ["click", button], { env });
          }
          
          const direction = scrollUp ? "up" : "down";
          return {
            content: [
              {
                type: "text",
                text: `Scrolled ${direction} ${steps} step(s) at (${toolArgs.x}, ${toolArgs.y}) → absolute (${absoluteX}, ${absoluteY})${appStatus}`,
              },
            ],
          };
        } catch (error: any) {
          return {
            content: [
              {
                type: "text",
                text: `Error: xdotool not found. Install it with: sudo apt install xdotool`,
              },
            ],
            isError: true,
          };
        }
      }

      case "desktop_input_type": {
        // Check if app is still alive if app_id provided
        if (toolArgs.app_id) {
          const appInfo = runningApps.get(toolArgs.app_id);
          
          if (!appInfo) {
            return {
              content: [
                {
                  type: "text",
                  text: `Error: No app found with ID: ${toolArgs.app_id}`,
                },
              ],
              isError: true,
            };
          }
          
          const isAlive = await checkWindowAlive(toolArgs.app_id, appInfo);
          if (!isAlive) {
            return {
              content: [
                {
                  type: "text",
                  text: `Error: App window ${toolArgs.app_id} has been closed.`,
                },
              ],
              isError: true,
            };
          }
          
          // Focus the window first to ensure it's visible
          if (appInfo.windowId) {
            await focusWindow(appInfo.windowId);
          }
        }
        
        // Use xdotool for all input (works with Xwayland on Wayland systems)
        const env = await getEnvironmentWithDisplay();
        
        try {
          const delay = toolArgs.delay_ms || 50;
          await execFileAsync("xdotool", ["type", "--delay", String(delay), toolArgs.text], { env });
          
          return {
            content: [
              {
                type: "text",
                text: `Typed: ${toolArgs.text}`,
              },
            ],
          };
        } catch (error: any) {
          return {
            content: [
              {
                type: "text",
                text: `Error: xdotool not found. Install it with: sudo apt install xdotool`,
              },
            ],
            isError: true,
          };
        }
      }

      case "desktop_input_key": {
        // Check if app is still alive if app_id provided
        if (toolArgs.app_id) {
          const appInfo = runningApps.get(toolArgs.app_id);
          
          if (!appInfo) {
            return {
              content: [
                {
                  type: "text",
                  text: `Error: No app found with ID: ${toolArgs.app_id}`,
                },
              ],
              isError: true,
            };
          }
          
          const isAlive = await checkWindowAlive(toolArgs.app_id, appInfo);
          if (!isAlive) {
            return {
              content: [
                {
                  type: "text",
                  text: `Error: App window ${toolArgs.app_id} has been closed.`,
                },
              ],
              isError: true,
            };
          }
          
          // Focus the window first to ensure it's visible
          if (appInfo.windowId) {
            await focusWindow(appInfo.windowId);
          }
        }
        
        // Use xdotool for all input (works with Xwayland on Wayland systems)
        const env = await getEnvironmentWithDisplay();
        const keySequence = toolArgs.key;
        
        try {
          await execFileAsync("xdotool", ["key", keySequence], { env });
          
          return {
            content: [
              {
                type: "text",
                text: `Pressed key: ${keySequence}`,
              },
            ],
          };
        } catch (error: any) {
          return {
            content: [
              {
                type: "text",
                text: `Error: xdotool not found. Install it with: sudo apt install xdotool`,
              },
            ],
            isError: true,
          };
        }
      }

      case "desktop_window_info": {
        const info = await getWindowInfo(toolArgs.app_name);
        return {
          content: [
            {
              type: "text",
              text: info,
            },
          ],
        };
      }

      case "desktop_screenshot": {
        const env = await getEnvironmentWithDisplay();
        const tempXwdFile = join(tmpdir(), `mcp-screenshot-${Date.now()}.xwd`);
        const tempFile = join(tmpdir(), `mcp-screenshot-${Date.now()}.png`);
        
        try {
          // Determine what to capture
          let windowId: string | undefined;
          let appStatus = "";
          
          if (toolArgs.app_id) {
            const appInfo = runningApps.get(toolArgs.app_id);
            
            if (!appInfo) {
              return {
                content: [
                  {
                    type: "text",
                    text: `Error: No app found with ID: ${toolArgs.app_id}`,
                  },
                ],
                isError: true,
              };
            }
            
            // Check if app is still alive
            const isAlive = await checkWindowAlive(toolArgs.app_id, appInfo);
            if (!isAlive) {
              return {
                content: [
                  {
                    type: "text",
                    text: `Error: App window ${toolArgs.app_id} has been closed.`,
                  },
                ],
                isError: true,
              };
            }
            
            // Update window info and focus
            await updateWindowInfo(toolArgs.app_id);
            windowId = appInfo.windowId;
            appStatus = ` of app ${toolArgs.app_id}`;
            
            // Focus the window before screenshot
            if (windowId) {
              await focusWindow(windowId);
            }
          }
          
          // Capture screenshot using xwd -> xwdtopnm -> pnmtopng pipeline
          if (windowId) {
            // Capture specific window
            await execFileAsync("xwd", ["-id", windowId, "-out", tempXwdFile], { env });
          } else {
            // Capture root window (full screen)
            await execFileAsync("xwd", ["-root", "-out", tempXwdFile], { env });
          }
          
          // Convert xwd to pnm to png using pipeline
          const pnmData = await execAsync(`xwdtopnm < "${tempXwdFile}" | pnmtopng > "${tempFile}"`, { env });
          
          // Clean up intermediate xwd file
          await unlink(tempXwdFile).catch(() => {});
          
          // Read the screenshot file
          const imageData = await readFile(tempFile);
          const base64Data = imageData.toString("base64");
          
          // Clean up temp file
          await unlink(tempFile).catch(() => {}); // Ignore errors
          
          const description = toolArgs.description || "Screenshot";
          
          return {
            content: [
              {
                type: "image",
                data: base64Data,
                mimeType: "image/png",
              },
              {
                type: "text",
                text: `Screenshot captured${appStatus}${toolArgs.description ? `: ${toolArgs.description}` : ""}`,
              },
            ],
          };
        } catch (error: any) {
          // Clean up temp files on error
          await unlink(tempXwdFile).catch(() => {});
          await unlink(tempFile).catch(() => {});
          
          return {
            content: [
              {
                type: "text",
                text: `Error taking screenshot: ${error.message}\\nMake sure xwd, xwdtopnm, and pnmtopng are installed (netpbm package)`,
              },
            ],
            isError: true,
          };
        }
      }

      default:
        return {
          content: [
            {
              type: "text",
              text: `Unknown tool: ${name}`,
            },
          ],
          isError: true,
        };
    }

    // Only execute clickable commands for non-desktop-control tools
    if (!name.startsWith("desktop_")) {
      const result = await executeClickable(clickableArgs, toolArgs.directory);
      const output = result.stdout + (result.stderr ? "\n\nStderr:\n" + result.stderr : "");

      return {
        content: [
          {
            type: "text",
            text: output || "Command executed successfully (no output)",
          },
        ],
      };
    }

    // This should never be reached as desktop_ tools return in their case blocks
    return {
      content: [
        {
          type: "text",
          text: "Error: Desktop tool handler did not return properly",
        },
      ],
      isError: true,
    };
  } catch (error) {
    return {
      content: [
        {
          type: "text",
          text: `Error executing clickable: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
      isError: true,
    };
  }
});

// Start server
async function main() {
  // Check if we're on Wayland and start Xwayland
  const onWayland = await isNativeWayland();
  if (onWayland) {
    try {
      console.error("Detected Wayland session, starting rootful Xwayland...");
      const display = await startXwayland();
      console.error(`Xwayland started successfully on ${display}`);
      
      // Start fluxbox window manager if available
      await startFluxbox(display);
    } catch (error) {
      console.error("Failed to start Xwayland:", error);
      console.error("Continuing anyway, some features may not work properly");
    }
  }
  
  // Set up cleanup handlers
  process.on("SIGINT", () => {
    console.error("Received SIGINT, cleaning up...");
    stopXwayland();
    process.exit(0);
  });
  
  process.on("SIGTERM", () => {
    console.error("Received SIGTERM, cleaning up...");
    stopXwayland();
    process.exit(0);
  });
  
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Clickable MCP Server running on stdio");
}

main().catch((error) => {
  console.error("Fatal error in main():", error);
  stopXwayland();
  process.exit(1);
});
