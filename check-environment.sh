#!/bin/bash

# Environment Check Script for Clickable MCP Server
# This script verifies that your environment is properly configured
# Updated for Xwayland + xdotool architecture (post-refactoring)

set -e

echo "🔍 Checking Clickable MCP Server Environment..."
echo ""

# Color codes
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

check_pass() {
    echo -e "${GREEN}✓${NC} $1"
}

check_fail() {
    echo -e "${RED}✗${NC} $1"
}

check_warn() {
    echo -e "${YELLOW}⚠${NC} $1"
}

check_info() {
    echo -e "${BLUE}ℹ${NC} $1"
}

# Check for display server
echo "📺 Display Server Configuration:"
if [ -n "$WAYLAND_DISPLAY" ]; then
    check_pass "Wayland detected: $WAYLAND_DISPLAY"
    DISPLAY_SERVER="wayland"
    check_info "Server will automatically start rootful Xwayland session"
elif [ -n "$DISPLAY" ]; then
    check_pass "X11 detected: $DISPLAY"
    DISPLAY_SERVER="x11"
else
    check_fail "No display server detected (DISPLAY and WAYLAND_DISPLAY are not set)"
    echo "   → See XWAYLAND_REFACTOR.md for configuration help"
    exit 1
fi
echo ""

# Check X11 specific
if [ "$DISPLAY_SERVER" = "x11" ] || [ -n "$DISPLAY" ]; then
    echo "🖥️  X11 Configuration:"
    
    if [ -n "$XAUTHORITY" ]; then
        check_pass "XAUTHORITY set: $XAUTHORITY"
        if [ -f "$XAUTHORITY" ]; then
            check_pass "XAUTHORITY file exists"
        else
            check_warn "XAUTHORITY file does not exist: $XAUTHORITY"
        fi
    else
        check_warn "XAUTHORITY not set (may use default ~/.Xauthority)"
        if [ -f ~/.Xauthority ]; then
            check_pass "Default ~/.Xauthority exists"
        else
            check_fail "No .Xauthority file found"
        fi
    fi
    
    # Check if X server is accessible
    if command -v xdpyinfo &> /dev/null; then
        if xdpyinfo &> /dev/null; then
            check_pass "X server is accessible"
        else
            check_fail "X server is not accessible (xdpyinfo failed)"
            echo "   → Try: export DISPLAY=:0"
        fi
    else
        check_warn "xdpyinfo not installed (cannot verify X server)"
        echo "   → Install: sudo apt install x11-utils"
    fi
    echo ""
fi

# Check Wayland specific
if [ "$DISPLAY_SERVER" = "wayland" ]; then
    echo "🌊 Wayland Configuration:"
    
    if [ -n "$XDG_SESSION_TYPE" ]; then
        check_pass "XDG_SESSION_TYPE: $XDG_SESSION_TYPE"
    fi
    
    if [ -n "$XDG_CURRENT_DESKTOP" ]; then
        check_pass "Desktop environment: $XDG_CURRENT_DESKTOP"
    fi
    
    # Check for Xwayland (required for our architecture)
    if command -v Xwayland &> /dev/null; then
        check_pass "Xwayland binary found"
    else
        check_fail "Xwayland not installed (REQUIRED)"
        echo "   → Install: sudo apt install xwayland"
    fi
    
    # Check if xdpyinfo is available (for display verification)
    if command -v xdpyinfo &> /dev/null; then
        check_pass "xdpyinfo installed (for display verification)"
    else
        check_warn "xdpyinfo not installed (display verification limited)"
        echo "   → Install: sudo apt install x11-utils"
    fi
    echo ""
fi

# Check required tools
echo "🔧 Required Tools:"

if command -v clickable &> /dev/null; then
    check_pass "clickable installed ($(clickable --version 2>&1 | head -n1))"
else
    check_fail "clickable not found"
    echo "   → Install: pip install clickable-ut"
fi

if command -v node &> /dev/null; then
    check_pass "Node.js installed ($(node --version))"
else
    check_fail "Node.js not found"
    echo "   → Install: sudo apt install nodejs"
fi

echo ""

# Check desktop control tools
echo "🎮 Desktop Control Tools (Universal X11 Stack):"

# xdotool is REQUIRED for all operations
if command -v xdotool &> /dev/null; then
    check_pass "xdotool installed (REQUIRED)"
else
    check_fail "xdotool not installed (REQUIRED for all input/window operations)"
    echo "   → Install: sudo apt install xdotool"
fi

# netpbm is REQUIRED for screenshots
if command -v xwd &> /dev/null && command -v xwdtopnm &> /dev/null && command -v pnmtopng &> /dev/null; then
    check_pass "netpbm tools installed (xwd, xwdtopnm, pnmtopng)"
else
    check_fail "netpbm not fully installed (REQUIRED for screenshots)"
    echo "   → Install: sudo apt install netpbm"
    if ! command -v xwd &> /dev/null; then
        echo "   → Also need: sudo apt install x11-apps (for xwd)"
    fi
fi

# fluxbox is OPTIONAL but recommended
if command -v fluxbox &> /dev/null; then
    check_pass "fluxbox installed (OPTIONAL - provides window manager)"
else
    check_warn "fluxbox not installed (optional but recommended)"
    echo "   → Install: sudo apt install fluxbox"
    echo "   → Provides: window decorations, desktop menu, better UX"
fi

# Check MCP server build
echo "📦 MCP Server:"

if [ -f "builddist/index.js" ]; then
    check_pass "Server built (build/index.js exists)"
else
    check_warn "Server not built"
    echo "   → Build: npm run build"
fi

if [ -f "package.json" ]; then
    check_pass "package.json exists"
else
    check_fail "package.json not found"
fi

echo ""

# Summary
echo "📊 Summary:"
echo ""

if [ "$DISPLAY_SERVER" = "x11" ] && [ -n "$DISPLAY" ]; then
    echo "✅ X11 environment configured"
    echo "   DISPLAY=$DISPLAY"
    [ -n "$XAUTHORITY" ] && echo "   XAUTHORITY=$XAUTHORITY"
    echo ""
    check_info "Server will use X11 directly (no Xwayland needed)"
elif [ "$DISPLAY_SERVER" = "wayland" ] && [ -n "$WAYLAND_DISPLAY" ]; then
    echo "✅ Wayland environment configured"
    echo "   WAYLAND_DISPLAY=$WAYLAND_DISPLAY"
    echo ""
    check_info "Server will automatically start rootful Xwayland session"
    check_info "Xwayland will run on random DISPLAY (:100-:200 range)"
    if command -v fluxbox &> /dev/null; then
        check_info "Fluxbox will provide window management in Xwayland"
    else
        check_warn "Install fluxbox for better window management"
    fi
fi

echo ""
echo "🔧 Required Dependencies:"
echo "   • xdotool - for all input and window operations"
echo "   • netpbm (xwd, xwdtopnm, pnmtopng) - for screenshots"
if [ "$DISPLAY_SERVER" = "wayland" ]; then
    echo "   • xwayland - for X11 compatibility on Wayland"
fi
echo ""
echo "🎨 Optional but Recommended:"
echo "   • fluxbox - window manager (decorations, menus, taskbar)"
echo ""
echo "📖 Documentation:"
echo "   → XWAYLAND_REFACTOR.md - Architecture overview"
echo "   → FLUXBOX_WINDOW_MANAGER.md - Window manager setup"
echo "   → DRAG_SCROLL_TOOLS.md - New input tools"
echo "   → DESKTOP_APP_START_BUILD_FIRST.md - Build behavior"
echo ""
echo "🚀 To run the server:"
echo "   → npm run build && npm start"
echo ""
echo "🧪 To test with clickable apps:"
echo "   → Use desktop_app_start tool (builds and launches app)"
echo "   → Use desktop_input_* tools (click, drag, scroll, type, key)"
echo "   → Use desktop_screenshot tool (captures app window)"
echo ""
