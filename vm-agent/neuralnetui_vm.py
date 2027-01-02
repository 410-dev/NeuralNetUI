#!/usr/bin/env python3
"""
NeuralNetUI virtual computer server.

One file, Python 3.9+ standard library only. It turns a Linux machine (LXC, Docker, bare metal) or a Mac into a
"virtual computer" a NeuralNetUI model can use:

  POST /mcp                     MCP (Streamable HTTP): computer info, shell, background jobs, screen and input
  POST /browser/<session>       MCP proxy to the browser: an Obscura headless browser, one process per session, or
                                (NNUI_VM_BROWSER=noheadless) the computer's real Chrome through a NoHeadless gateway
  GET  /browser-download        a file fetched by the browser with the account's cookies
  GET|PUT /browser-cookies      the account browser's cookies as cookies.txt (Netscape format); kept only here
  GET|PUT /files?path=...       file transfer with the caller's workspace

Connecting to NeuralNetUI. The computer calls NeuralNetUI, not the other way round: with a link file (address and
secret, written by --join with a one-time code from NeuralNetUI's Settings > Computer) it keeps one WebSocket open and
answers the requests that arrive on it from its own server below. No port, tunnel or address of its own is needed.
Registering the address and key by hand still works.

Every request to the server needs "Authorization: Bearer <key>". NeuralNetUI also sends "X-NNUI-User", an opaque id: each id
gets its own workspace (its own Linux account and home folder when the server runs as root on Linux, otherwise a
folder), so several NeuralNetUI accounts can share one computer without seeing each other's files.

Configuration (environment variables override the JSON config file given with --config):
  NNUI_VM_KEY       access key (required)
  NNUI_VM_BIND      address to listen on (default 127.0.0.1)
  NNUI_VM_PORT      port (default 8765)
  NNUI_VM_HOME      data folder (workspaces, browser profiles)
  NNUI_VM_OBSCURA   path to the obscura binary (default: next to this file in bin/, else on PATH)
  NNUI_VM_ACCOUNTS  0 keeps workspaces as folders instead of separate Linux accounts
  NNUI_VM_SHARED_USER  one Linux account every caller shares (its home, its desktop, its browser) instead of a
                    workspace per caller; Full Computer runs this way
  NNUI_VM_BROWSER   "obscura" (default) or "noheadless": the browser tools drive Chrome on this computer through
                    the NoHeadless gateway at NNUI_VM_NOHEAD_URL (default http://127.0.0.1:7333) with the API key
                    in NNUI_VM_NOHEAD_KEY (or the file NNUI_VM_NOHEAD_KEY_FILE)
  NNUI_VM_LINK_FILE  where the link to NeuralNetUI is kept (default: link.json next to the config file)
  NNUI_VM_VNC_PORT  port of a VNC server on this computer that shows its desktop inside NeuralNetUI (none: no desktop)
  NNUI_VM_AGENT_DESKTOP  path to the agent-desktop binary (github.com/vercel-labs/agent-desktop): adds desktop_* tools
                    that read and operate apps by element through the accessibility tree. Needs a desktop session of
                    the account commands run as: DISPLAY and DBUS_SESSION_BUS_ADDRESS in this server's environment
  DISPLAY           X display for screen and input tools on Linux (no display means no GUI tools)
"""
import argparse
import base64
import grp
import hashlib
import hmac
import http.client
import ipaddress
import json
import os
import platform
import pwd
import queue
import random
import re
import secrets
import shlex
import shutil
import select
import signal
import socket
import ssl
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, unquote, urlparse

VERSION = "1.6.0"
PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"]
MAX_OUTPUT = 100_000
SYSTEM = platform.system()  # "Linux" or "Darwin"
IS_ROOT = hasattr(os, "geteuid") and os.geteuid() == 0


def log(*parts):
    print(time.strftime("%Y-%m-%d %H:%M:%S"), *parts, file=sys.stderr, flush=True)


# ------------------------------------------------------------------------------------------------ configuration

class Config:
    def __init__(self, path=None):
        data = {}
        if path and os.path.exists(path):
            with open(path, "r", encoding="utf-8") as handle:
                data = json.load(handle)
        self.key = os.environ.get("NNUI_VM_KEY") or data.get("key") or ""
        self.bind = os.environ.get("NNUI_VM_BIND") or data.get("bind") or "127.0.0.1"
        self.port = int(os.environ.get("NNUI_VM_PORT") or data.get("port") or 8765)
        default_home = "/var/lib/neuralnetui-vm" if IS_ROOT and SYSTEM == "Linux" else os.path.expanduser("~/.neuralnetui-vm")
        self.home = os.environ.get("NNUI_VM_HOME") or data.get("home") or default_home
        here = os.path.dirname(os.path.abspath(__file__))
        candidates = [os.environ.get("NNUI_VM_OBSCURA"), data.get("obscura"), os.path.join(here, "bin", "obscura"), shutil.which("obscura")]
        self.obscura = next((c for c in candidates if c and os.path.isfile(c) and os.access(c, os.X_OK)), None)
        # Obscura renders pages itself; stealth is on unless turned off.
        self.stealth = str(os.environ.get("NNUI_VM_STEALTH", data.get("stealth", "1"))).lower() not in ("0", "false", "no")
        self.idle_minutes = int(os.environ.get("NNUI_VM_BROWSER_IDLE_MINUTES") or data.get("browserIdleMinutes") or 10)
        self.shared_user = os.environ.get("NNUI_VM_SHARED_USER") or data.get("sharedUser") or None
        self.browser = (os.environ.get("NNUI_VM_BROWSER") or data.get("browser") or "obscura").lower()
        self.nohead_url = (os.environ.get("NNUI_VM_NOHEAD_URL") or data.get("noheadUrl") or "http://127.0.0.1:7333").rstrip("/")
        self.nohead_key_file = os.environ.get("NNUI_VM_NOHEAD_KEY_FILE") or data.get("noheadKeyFile") or None
        self.link_file = os.environ.get("NNUI_VM_LINK_FILE") or data.get("linkFile") or os.path.join(os.path.dirname(os.path.abspath(path)) if path else self.home, "link.json")
        # What the machine really has, when a container inside it cannot see that (written by the installer).
        self.memory_mb = int(os.environ.get("NNUI_VM_MEMORY_MB") or data.get("memoryMb") or 0)
        self.vnc_port = int(os.environ.get("NNUI_VM_VNC_PORT") or data.get("vncPort") or 0)
        self.agent_desktop = os.environ.get("NNUI_VM_AGENT_DESKTOP") or data.get("agentDesktop") or None
        self._nohead_key = os.environ.get("NNUI_VM_NOHEAD_KEY") or data.get("noheadKey") or ""

    @property
    def nohead_key(self):
        """Read on use: Full Computer writes the key file when the gateway first starts, possibly after this server."""
        if self._nohead_key: return self._nohead_key
        try:
            with open(self.nohead_key_file, encoding="utf-8") as handle: return handle.read().strip()
        except (OSError, TypeError):
            return ""


CONFIG = None


# ------------------------------------------------------------------------------------------------ workspaces

USER_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def system_tool(name):
    """A system binary even when /usr/sbin is not on PATH (services often run with a short PATH)."""
    return shutil.which(name) or next((p for p in (f"/usr/sbin/{name}", f"/sbin/{name}", f"/usr/bin/{name}", f"/bin/{name}") if os.path.exists(p)), None)


_workspace_lock = threading.Lock()
# What commands and browsers get from this server's environment. Everything else stays here: in a container it holds the
# Cloudflare Tunnel token and the access key, and a command can print or send whatever it can read.
SHARED_ENV = re.compile(r"^(PATH|LANG|LANGUAGE|LC_[A-Z]+|TZ|TERM|COLORTERM|SHELL|TMPDIR|DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|XDG_[A-Z_]+|DBUS_SESSION_BUS_ADDRESS|AT_SPI_BUS_ADDRESS"
                        r"|SSL_CERT_(FILE|DIR)|(HTTP|HTTPS|NO|ALL|http|https|no|all)_(PROXY|proxy)|__CF_USER_TEXT_ENCODING)$")


def base_env():
    return {k: v for k, v in os.environ.items() if SHARED_ENV.match(k)}


def separate_accounts():
    """Whether each caller gets a Linux account. NNUI_VM_ACCOUNTS=0 keeps workspaces as folders even as root (e.g. when testing on a shared machine)."""
    return IS_ROOT and SYSTEM == "Linux" and not CONFIG.shared_user and os.environ.get("NNUI_VM_ACCOUNTS", "1") != "0"


ACCOUNT_NAME = re.compile(r"^nnui-[0-9a-f]{12}$")


def ensure_account(account, home=None):
    """Makes a workspace's Linux account if it is missing. Recreating a container loses the account list but keeps /home:
    the account then gets the number that owns its home again, not the next free one, which may be another caller's."""
    if subprocess.run([system_tool("id") or "id", "-u", account], capture_output=True).returncode == 0: return True
    home = home or f"/home/{account}"
    argv = [system_tool("useradd") or "useradd", "-s", "/bin/bash", "-c", "NeuralNetUI workspace"]
    try: owner = os.lstat(home)
    except OSError: argv += ["-m"]
    else:
        argv += ["-M", "-d", home]
        # A number that is root's or already taken is not this caller's: then a new one, and the home is handed over below.
        if owner.st_uid and not number_taken(pwd.getpwuid, owner.st_uid): argv += ["-u", str(owner.st_uid)]
        if owner.st_gid and not number_taken(grp.getgrgid, owner.st_gid):
            subprocess.run([system_tool("groupadd") or "groupadd", "-g", str(owner.st_gid), account], capture_output=True)
            argv += ["-g", str(owner.st_gid)]
    created = subprocess.run(argv + [account], capture_output=True, text=True)
    if created.returncode != 0:
        log("could not create workspace account:", created.stderr.strip()); return False
    if "-M" in argv and "-u" not in argv: subprocess.run(["chown", "-hR", f"{account}:", home], capture_output=True)
    return True


def number_taken(lookup, number):
    try: lookup(number); return True
    except KeyError: return False


def restore_accounts(base="/home"):
    """At start, before anyone new can take a number: the accounts of every workspace whose home is here."""
    if not separate_accounts() or not system_tool("useradd") or not os.path.isdir(base): return
    for name in sorted(os.listdir(base)):
        home = os.path.join(base, name)
        if ACCOUNT_NAME.match(name) and os.path.isdir(home) and not os.path.islink(home): ensure_account(name, home)


class Workspace:
    """Where one caller's commands run and files live."""

    def __init__(self, caller):
        if not USER_ID.match(caller or ""):
            raise PermissionError("Missing or invalid X-NNUI-User header.")
        if CONFIG.shared_user:
            caller = "shared"
        digest = hashlib.sha256(caller.encode()).hexdigest()[:12]
        self.caller = caller
        self.account = None
        useradd, runuser = system_tool("useradd"), system_tool("runuser")
        if CONFIG.shared_user:
            # Everyone uses the one desktop account: the same home, screen and browser profile.
            exists = subprocess.run([system_tool("id") or "id", "-u", CONFIG.shared_user], capture_output=True).returncode == 0
            if not exists: raise RuntimeError(f"The shared account {CONFIG.shared_user} does not exist.")
            if IS_ROOT and runuser and SYSTEM == "Linux":
                self.account, self.runuser = CONFIG.shared_user, runuser
            self.home = os.path.expanduser(f"~{CONFIG.shared_user}")
            self.state = os.path.join(CONFIG.home, "state", digest)
            os.makedirs(self.state, mode=0o700, exist_ok=True)
            return
        if separate_accounts() and useradd and runuser:
            account = f"nnui-{digest}"
            with _workspace_lock: exists = ensure_account(account)
            if exists:
                self.account, self.runuser = account, runuser
                self.home = os.path.expanduser(f"~{account}")
        if not self.account:
            self.home = os.path.join(CONFIG.home, "workspaces", digest)
            os.makedirs(self.home, mode=0o700, exist_ok=True)
        self.state = os.path.join(CONFIG.home, "state", digest)
        os.makedirs(self.state, mode=0o700, exist_ok=True)

    def command(self, script):
        """The argv that runs a shell script as this workspace."""
        if self.account:
            return [self.runuser, "-u", self.account, "--", "bash", "-lc", script]
        shell = "/bin/zsh" if SYSTEM == "Darwin" and os.path.exists("/bin/zsh") else "/bin/bash"
        return [shell, "-lc", script]

    def env(self):
        env = base_env()
        env["HOME"] = self.home
        if self.account:
            env["USER"] = env["LOGNAME"] = self.account
        return env

    def resolve(self, path):
        """A path inside the workspace (relative paths start at its home)."""
        target = os.path.realpath(os.path.join(self.home, os.path.expanduser(path)) if not os.path.isabs(path) else path)
        home = os.path.realpath(self.home)
        if target != home and not target.startswith(home + os.sep):
            raise PermissionError(f"Paths must stay inside the workspace ({self.home}).")
        return target


_workspaces = {}


def workspace_for(caller):
    if CONFIG.shared_user and USER_ID.match(caller or ""):
        caller = "shared"
    with _workspace_lock:
        found = _workspaces.get(caller)
    if found:
        return found
    created = Workspace(caller)
    with _workspace_lock:
        _workspaces[caller] = created
    return created


# ------------------------------------------------------------------------------------------------ files of a workspace

# A workspace's account decides what its home holds, links included, and can change that at any moment. So this server,
# which may run as root, never opens, writes or deletes anything in there itself: it starts the program below as the
# account, which can reach exactly what the account can. Where there are no accounts it runs the same way, as we do.
WORKER = r"""
import json, os, shutil, stat, sys, tempfile
op, args = sys.argv[1], sys.argv[2:]
LIMIT = 32 << 20

def plain(path):
    # Opening a pipe or device somebody put there would wait for ever.
    handle = os.fdopen(os.open(path, os.O_RDONLY | os.O_NONBLOCK), "rb")
    if stat.S_ISREG(os.fstat(handle.fileno()).st_mode): return handle
    handle.close(); raise FileNotFoundError("No such file.")

def cookies(folder):
    try:
        with plain(os.path.join(folder, "cookies.json")) as handle: return handle.read(LIMIT).decode("utf-8", "replace")
    except OSError: return "[]"

def remove(path):
    if os.path.islink(path) or os.path.isfile(path): os.unlink(path)
    else: shutil.rmtree(path, ignore_errors=True)

def folder(path):
    os.makedirs(path, mode=0o700, exist_ok=True)

def save(target, source, size):
    # Next to its destination first, so the old file stays whole until the new one has arrived completely.
    place = os.path.dirname(target); os.makedirs(place, exist_ok=True)
    try: mode = stat.S_IMODE(os.stat(target).st_mode)
    except OSError: mask = os.umask(0); os.umask(mask); mode = 0o666 & ~mask
    if os.path.isdir(target): raise IsADirectoryError(f"{target} is a folder.")
    handle, name = tempfile.mkstemp(prefix=".nnui-", dir=place)
    try:
        left = size
        with os.fdopen(handle, "wb") as out:
            while left is None or left > 0:
                chunk = source.read(65536 if left is None else min(65536, left))
                if not chunk: break
                out.write(chunk)
                if left is not None: left -= len(chunk)
        if left: raise EOFError("The file did not arrive completely; nothing was changed.")
        os.chmod(name, mode); os.replace(name, target)
    except BaseException:
        os.unlink(name); raise

try:
    if op == "begin":      # account profile -> working folder of a session; prints its cookies
        account, session = args
        remove(session); folder(os.path.dirname(session))
        if os.path.isdir(account): shutil.copytree(account, session, symlinks=True)
        else: folder(session)
        os.chmod(session, 0o700); print(cookies(session))
    elif op == "cookies": print(json.dumps([cookies(path) for path in args]))
    elif op == "keep":     # a folder's cookies from stdin
        folder(args[0]); os.chmod(args[0], 0o700); save(os.path.join(args[0], "cookies.json"), sys.stdin.buffer, None)
    elif op == "storage":  # localStorage of a session -> account profile
        source = os.path.join(args[0], "localStorage")
        if os.path.isdir(source): shutil.copytree(source, os.path.join(args[1], "localStorage"), symlinks=True, dirs_exist_ok=True)
    elif op == "remove":
        for path in args: remove(path)
    elif op == "tidy":     # everything but the account profile; prints how much went
        names = [name for name in os.listdir(args[0]) if name != "account"] if os.path.isdir(args[0]) else []
        for name in names: remove(os.path.join(args[0], name))
        print(len(names))
    elif op == "receive": save(args[0], sys.stdin.buffer, int(args[1]))
    elif op == "send":
        with plain(args[0]) as handle:
            sys.stdout.buffer.write(b"%d\n" % os.fstat(handle.fileno()).st_size); sys.stdout.buffer.flush()
            shutil.copyfileobj(handle, sys.stdout.buffer, 65536)
except Exception as error:
    print(json.dumps({"kind": type(error).__name__, "message": str(error)}), file=sys.stderr); sys.exit(1)
"""


class WorkspaceError(RuntimeError):
    """A file operation the workspace's account could not do; `kind` is the Python error it met."""
    def __init__(self, kind, message):
        super().__init__(message); self.kind = kind


def worker(ws, op, *args):
    """Starts one operation as the workspace's account, with pipes for its data."""
    argv = [sys.executable or shutil.which("python3") or "python3", "-I", "-c", WORKER, op, *args]
    if ws.account: argv = [ws.runuser, "-u", ws.account, "--", *argv]
    return subprocess.Popen(argv, cwd="/", env=ws.env(), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)


def worker_failure(err):
    try: problem = json.loads(err.decode("utf-8", "replace").strip().splitlines()[-1]); return WorkspaceError(problem["kind"], problem["message"])
    except (ValueError, IndexError, KeyError, TypeError): return WorkspaceError("RuntimeError", err.decode("utf-8", "replace").strip()[-500:] or "The file operation failed.")


def work(ws, op, *args, data=b""):
    """One operation from start to end; returns what it printed."""
    proc = worker(ws, op, *args)
    out, err = proc.communicate(data)
    if proc.returncode != 0: raise worker_failure(err)
    return out


# ------------------------------------------------------------------------------------------------ GUI

def gui_status():
    if SYSTEM == "Darwin":
        ok = bool(shutil.which("screencapture"))
        return {"available": ok, "kind": "macos", "control": bool(shutil.which("cliclick")), "reason": None if ok else "screencapture is missing"}
    if not os.environ.get("DISPLAY"):
        return {"available": False, "kind": None, "control": False, "reason": "No X display (headless)."}
    capture = bool(shutil.which("import") or shutil.which("magick"))
    control = bool(shutil.which("xdotool"))
    if not capture:
        return {"available": False, "kind": "x11", "control": control, "reason": "ImageMagick (import) is not installed."}
    return {"available": True, "kind": "x11", "control": control, "reason": None if control else "xdotool is not installed; screenshots only."}


_scale = {"factor": 1.0}


def screenshot(max_width=1600):
    with tempfile.TemporaryDirectory() as folder:
        raw = os.path.join(folder, "screen.png")
        if SYSTEM == "Darwin":
            subprocess.run(["screencapture", "-x", "-t", "png", raw], check=True, timeout=30)
        else:
            tool = ["import"] if shutil.which("import") else ["magick", "import"]
            subprocess.run(tool + ["-silent", "-window", "root", raw], check=True, timeout=30, capture_output=True)
        size = image_size(raw)
        factor = 1.0
        if size and size[0] > max_width:
            factor = size[0] / max_width
            resized = os.path.join(folder, "small.png")
            resize = shutil.which("magick") and ["magick", raw, "-resize", f"{max_width}x", resized] or (shutil.which("convert") and ["convert", raw, "-resize", f"{max_width}x", resized])
            if SYSTEM == "Darwin":
                resize = ["sips", "--resampleWidth", str(max_width), raw, "--out", resized]
            if resize and subprocess.run(resize, capture_output=True, timeout=30).returncode == 0:
                raw = resized
            else:
                factor = 1.0
        _scale["factor"] = factor
        with open(raw, "rb") as handle:
            data = handle.read()
        shown = image_size(raw) or size
        return data, size, shown, factor


def image_size(path):
    with open(path, "rb") as handle:
        head = handle.read(24)
    if head[:8] == b"\x89PNG\r\n\x1a\n":
        return int.from_bytes(head[16:20], "big"), int.from_bytes(head[20:24], "big")
    return None


def to_screen(value):
    return int(round(float(value) * _scale["factor"]))


def run_input(argv):
    result = subprocess.run(argv, capture_output=True, text=True, timeout=30)
    if result.returncode != 0:
        raise RuntimeError((result.stderr or result.stdout or f"{argv[0]} failed").strip())


MAC_KEYS = {"enter": "return", "return": "return", "esc": "esc", "escape": "esc", "tab": "tab", "space": "space", "backspace": "delete", "delete": "fwd-delete",
            "up": "arrow-up", "down": "arrow-down", "left": "arrow-left", "right": "arrow-right", "home": "home", "end": "end", "pageup": "page-up", "pagedown": "page-down"}
MAC_MODIFIERS = {"cmd": "cmd", "command": "cmd", "super": "cmd", "ctrl": "ctrl", "control": "ctrl", "alt": "alt", "option": "alt", "shift": "shift", "fn": "fn"}


def mouse(action, x=None, y=None, to_x=None, to_y=None, button="left", amount=3):
    if SYSTEM == "Darwin":
        if not shutil.which("cliclick"):
            raise RuntimeError("cliclick is not installed (brew install cliclick).")
        point = f"{to_screen(x)},{to_screen(y)}" if x is not None else None
        if action == "move": run_input(["cliclick", f"m:{point}"])
        elif action == "click": run_input(["cliclick", f"{'rc' if button == 'right' else 'c'}:{point}"])
        elif action == "double_click": run_input(["cliclick", f"dc:{point}"])
        elif action == "right_click": run_input(["cliclick", f"rc:{point}"])
        elif action == "drag": run_input(["cliclick", f"dd:{point}", f"du:{to_screen(to_x)},{to_screen(to_y)}"])
        else: raise RuntimeError(f"{action} is not supported on macOS.")
        return
    base = ["xdotool"]
    if x is not None and action != "scroll":
        run_input(base + ["mousemove", str(to_screen(x)), str(to_screen(y))])
    number = {"left": "1", "middle": "2", "right": "3"}.get(button, "1")
    if action == "move": return
    if action == "click": run_input(base + ["click", number])
    elif action == "double_click": run_input(base + ["click", "--repeat", "2", number])
    elif action == "right_click": run_input(base + ["click", "3"])
    elif action == "drag":
        run_input(base + ["mousedown", number]); run_input(base + ["mousemove", str(to_screen(to_x)), str(to_screen(to_y))]); run_input(base + ["mouseup", number])
    elif action == "scroll":
        if x is not None: run_input(base + ["mousemove", str(to_screen(x)), str(to_screen(y))])
        steps = int(amount or 3)
        run_input(base + ["click", "--repeat", str(abs(steps)), "5" if steps > 0 else "4"])
    else:
        raise RuntimeError(f"Unknown mouse action {action}.")


def keyboard(text=None, keys=None):
    if SYSTEM == "Darwin":
        if not shutil.which("cliclick"):
            raise RuntimeError("cliclick is not installed (brew install cliclick).")
        if text: run_input(["cliclick", f"t:{text}"])
        if keys:
            for combo in keys.split():
                parts = [p.lower() for p in combo.split("+")]
                mods = [MAC_MODIFIERS[p] for p in parts[:-1] if p in MAC_MODIFIERS]
                key = parts[-1]
                argv = ["cliclick"] + [f"kd:{','.join(mods)}"] * bool(mods)
                argv.append(f"kp:{MAC_KEYS[key]}" if key in MAC_KEYS else f"t:{key}")
                if mods: argv.append(f"ku:{','.join(mods)}")
                run_input(argv)
        return
    if text: run_input(["xdotool", "type", "--delay", "12", "--", text])
    if keys: run_input(["xdotool", "key", "--"] + keys.split())


# ------------------------------------------------------------------------------------------------ shell

def clip(text):
    return text if len(text) <= MAX_OUTPUT else text[:MAX_OUTPUT // 2] + f"\n[... {len(text) - MAX_OUTPUT} characters cut ...]\n" + text[-MAX_OUTPUT // 2:]


class Output:
    """A pipe's output as it arrives: its beginning and its end are kept, the middle of a very long one is only counted.
    It keeps emptying the pipe after the script ended, since a program left in the background may still write to it."""

    KEEP = 4 * MAX_OUTPUT  # bytes at each end; a character takes up to four

    def __init__(self, pipe):
        self.pipe, self.head, self.tail, self.size = pipe, bytearray(), bytearray(), 0
        self.touched, self.taken = time.monotonic(), False
        self.lock = threading.Lock()
        self.thread = threading.Thread(target=self.read, daemon=True); self.thread.start()

    def read(self):
        with self.pipe:
            while True:
                chunk = os.read(self.pipe.fileno(), 65536)
                if not chunk: return
                with self.lock:
                    self.touched = time.monotonic()
                    if self.taken: continue
                    self.size += len(chunk)
                    room = self.KEEP - len(self.head)
                    if room > 0: self.head += chunk[:room]; chunk = chunk[room:]
                    self.tail += chunk
                    if len(self.tail) > 2 * self.KEEP: del self.tail[:-self.KEEP]

    def settled(self, ended):
        """True at the end of the pipe, or when nothing came for a moment after the script ended (something it left in the
        background holds the pipe open)."""
        return not self.thread.is_alive() or time.monotonic() - max(self.touched, ended) > 0.3

    def take(self):
        with self.lock:
            self.taken = True
            if len(self.head) + len(self.tail) == self.size: return clip((self.head + self.tail).decode("utf-8", "replace"))
            head, tail = self.head.decode("utf-8", "replace")[:MAX_OUTPUT // 2], self.tail[-self.KEEP:].decode("utf-8", "replace")[-(MAX_OUTPUT // 2):]
            return f"{head}\n[... about {self.size - len(head.encode()) - len(tail.encode())} bytes cut ...]\n{tail}"


def end_group(proc):
    """Ends a script and everything it started, except what moved to a session of its own."""
    def send(sig):
        try: os.killpg(proc.pid, sig)
        except (ProcessLookupError, PermissionError): pass
    send(signal.SIGTERM)
    try: proc.wait(timeout=2)
    except subprocess.TimeoutExpired: pass
    send(signal.SIGKILL)   # also what outlived the script itself
    try: proc.wait(timeout=5)
    except subprocess.TimeoutExpired: pass


def shell_run(ws, command, cwd=None, timeout=120, progress=None, gone=None):
    """`gone` says whether whoever asked has left (pressed Stop, lost the connection): then the script is ended too."""
    directory = ws.resolve(cwd) if cwd else ws.home
    proc = subprocess.Popen(ws.command(command), cwd=directory, env=ws.env(), stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
    out, err = Output(proc.stdout), Output(proc.stderr)
    started, told = time.time(), 0.0; timed_out = False
    while True:
        try: proc.wait(timeout=0.5); break
        except subprocess.TimeoutExpired: pass
        elapsed = time.time() - started
        if elapsed > timeout: timed_out = True
        if timed_out or (gone and gone()): end_group(proc); break
        if progress and elapsed - told >= 5: told = elapsed; progress(elapsed, f"Running for {int(elapsed)} s")
    ended = time.monotonic()
    while time.monotonic() < ended + 5 and not (out.settled(ended) and err.settled(ended)): time.sleep(0.02)
    return {"exit_code": None if timed_out else proc.returncode, "timed_out": timed_out, "seconds": round(time.time() - started, 1), "stdout": out.take(), "stderr": err.take(), "cwd": directory}


class Jobs:
    KEEP_FINISHED = 50                  # per caller
    MAX_LOG = 64 << 20                  # bytes of a job's output kept on disk; older output goes first

    def __init__(self):
        self.lock = threading.Lock()
        self.items = {}

    def start(self, ws, command, cwd=None):
        directory = ws.resolve(cwd) if cwd else ws.home
        job = uuid.uuid4().hex[:12]
        log_path = os.path.join(ws.state, f"job-{job}.log")
        # The job has its own copy of the handle; appending lets tidy() empty the file under it.
        with open(log_path, "ab") as handle:
            proc = subprocess.Popen(ws.command(command), cwd=directory, env=ws.env(), stdout=handle, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, start_new_session=True)
        item = {"id": job, "caller": ws.caller, "command": command, "cwd": directory, "proc": proc, "log": log_path, "dropped": 0, "started": time.time(), "ended": None}
        with self.lock: self.items[job] = item
        self.tidy()
        return self.describe(item)

    def describe(self, item):
        code = item["proc"].poll()
        if code is not None and item["ended"] is None: item["ended"] = time.time()
        return {"job_id": item["id"], "command": item["command"], "cwd": item["cwd"], "running": code is None, "exit_code": code, "seconds": round((item["ended"] or time.time()) - item["started"], 1)}

    def get(self, ws, job):
        with self.lock:
            item = self.items.get(job)
        if not item or item["caller"] != ws.caller:
            raise KeyError(f"No job {job}.")
        return item

    def output(self, ws, job, offset=0, limit=MAX_OUTPUT):
        """Offsets count from the job's first byte, also after old output was dropped."""
        item = self.get(ws, job)
        with self.lock:
            dropped, wanted = item["dropped"], max(0, int(offset))
            with open(item["log"], "rb") as handle:
                handle.seek(max(0, wanted - dropped))
                chunk = handle.read(limit)
                end = handle.tell() + dropped
            size = os.path.getsize(item["log"]) + dropped
        note = f"[... {dropped - wanted} bytes of older output were dropped ...]\n" if wanted < dropped else ""
        return {**self.describe(item), "output": note + chunk.decode("utf-8", "replace"), "next_offset": end, "more": end < size}

    def kill(self, ws, job):
        item = self.get(ws, job)
        if item["proc"].poll() is None: end_group(item["proc"])
        return self.describe(item)

    def list(self, ws):
        with self.lock: items = [item for item in self.items.values() if item["caller"] == ws.caller]
        return [self.describe(item) for item in items]

    def tidy(self):
        """Forgets all but the newest finished jobs of each caller with their logs, and empties logs that grew too long."""
        with self.lock:
            finished = {}
            for item in self.items.values():
                if item["proc"].poll() is not None: finished.setdefault(item["caller"], []).append(item)
                try: size = os.path.getsize(item["log"])
                except OSError: continue
                if size > self.MAX_LOG: os.truncate(item["log"], 0); item["dropped"] += size
            for items in finished.values():
                for item in sorted(items, key=lambda item: item["started"])[:-self.KEEP_FINISHED]:
                    del self.items[item["id"]]
                    try: os.unlink(item["log"])
                    except OSError: pass

    def watch(self):
        """Runs for as long as the server: first away with the logs of jobs an earlier run of it knew."""
        states = os.path.join(CONFIG.home, "state")
        for folder in os.listdir(states) if os.path.isdir(states) else []:
            for name in os.listdir(os.path.join(states, folder)):
                if re.match(r"^job-[0-9a-f]{12}\.log$", name) and name[4:-4] not in self.items:
                    try: os.unlink(os.path.join(states, folder, name))
                    except OSError: pass
        while True:
            time.sleep(5)
            try: self.tidy()
            except Exception as error: log("job clean-up failed:", repr(error))


JOBS = Jobs()


# ------------------------------------------------------------------------------------------------ MCP tools

def text(value):
    return {"content": [{"type": "text", "text": value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, indent=2)}]}


_obscura_version = None


def obscura_version():
    """Asked once per installed file, and never as root: the program comes from somebody else."""
    global _obscura_version
    if not CONFIG.obscura: return None
    try:
        installed = os.stat(CONFIG.obscura).st_mtime_ns
        if not _obscura_version or _obscura_version[0] != installed:
            argv, runuser = [CONFIG.obscura, "--version"], system_tool("runuser")
            if IS_ROOT and SYSTEM == "Linux" and runuser: argv = [runuser, "-u", CONFIG.shared_user or "nobody", "--", *argv]
            answer = subprocess.run(argv, capture_output=True, text=True, timeout=10, cwd="/", env={**base_env(), "HOME": "/"}).stdout.strip()
            _obscura_version = (installed, answer or "installed")
        return _obscura_version[1]
    except Exception: return "installed"


def computer_info(ws):
    return {**machine_info(), "workspace": {"home": ws.home, "account": ws.account, "shared": bool(CONFIG.shared_user)}}


def machine_info():
    gui = gui_status()
    distro = None
    if SYSTEM == "Linux" and os.path.exists("/etc/os-release"):
        with open("/etc/os-release", encoding="utf-8") as handle:
            fields = dict(line.rstrip("\n").split("=", 1) for line in handle if "=" in line)
        distro = fields.get("PRETTY_NAME", "").strip('"')
    elif SYSTEM == "Darwin":
        distro = f"macOS {platform.mac_ver()[0]}"
    kind = "docker" if os.path.exists("/.dockerenv") else "lxc" if os.environ.get("container") == "lxc" or os.path.exists("/run/host/container-manager") else "machine"
    return {"server_version": VERSION, "os": SYSTEM, "distribution": distro, "kernel": platform.release(), "architecture": platform.machine(), "hostname": platform.node(),
            "environment": kind, "gui": gui, "desktop_tools": DESKTOP.info() if DESKTOP else None, "browser": browser_info(),
            "python": platform.python_version(), "cpus": os.cpu_count()}


def browser_info():
    if CONFIG.browser == "noheadless":
        info = {"engine": "chrome", "via": "noheadless", "cookies": "managed in Chrome", "online": False}
        try:
            with urllib.request.urlopen(urllib.request.Request(f"{CONFIG.nohead_url}/health"), timeout=5) as response:
                health = json.loads(response.read() or b"{}")
            info["online"] = "chrome" in (health.get("browsers") or [])
            info["gateway"] = health.get("version")
        except Exception as error:
            info["error"] = str(error)
        return info
    return {"engine": "obscura", "version": obscura_version(), "stealth": CONFIG.stealth}


TOOLS = {
    "computer_info": {"description": "Describe the virtual computer: operating system, distribution, architecture, whether it has a screen (GUI) and input control, the browser, and your workspace folder. Call it first.",
                      "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False}, "annotations": {"readOnlyHint": True}},
    "shell_run": {"description": "Run a shell script (bash; zsh on macOS) in your workspace and wait for it. Returns exit code, stdout and stderr. Use for commands that finish within the timeout; start long work with shell_start.",
                  "inputSchema": {"type": "object", "additionalProperties": False, "required": ["command"], "properties": {
                      "command": {"type": "string", "description": "The complete script; multiple lines, pipes and && are fine."},
                      "cwd": {"type": "string", "description": "Folder inside the workspace (default: home)."},
                      "timeout_seconds": {"type": "integer", "minimum": 1, "maximum": 3600, "description": "Default 120."}}},
                  "annotations": {"destructiveHint": True}},
    "shell_start": {"description": "Start a long-running script in the background (builds, downloads, servers) and return a job id at once. Read its output with shell_output and stop it with shell_kill.",
                    "inputSchema": {"type": "object", "additionalProperties": False, "required": ["command"], "properties": {"command": {"type": "string"}, "cwd": {"type": "string"}}},
                    "annotations": {"destructiveHint": True}},
    "shell_output": {"description": "Read a background job's combined output from an offset (use next_offset from the previous call) and whether it is still running.",
                     "inputSchema": {"type": "object", "additionalProperties": False, "required": ["job_id"], "properties": {"job_id": {"type": "string"}, "offset": {"type": "integer", "minimum": 0}}},
                     "annotations": {"readOnlyHint": True}},
    "shell_jobs": {"description": "List your background jobs.", "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False}, "annotations": {"readOnlyHint": True}},
    "shell_kill": {"description": "Stop a background job.", "inputSchema": {"type": "object", "additionalProperties": False, "required": ["job_id"], "properties": {"job_id": {"type": "string"}}},
                   "annotations": {"destructiveHint": True}},
}

GUI_TOOLS = {
    "screen_capture": {"description": "Take a screenshot of the computer's screen. Coordinates for mouse actions are in this image's pixels.",
                       "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False}, "annotations": {"readOnlyHint": True}},
    "mouse": {"description": "Move, click, double-click, right-click, drag or scroll at screen coordinates taken from the latest screen_capture.",
              "inputSchema": {"type": "object", "additionalProperties": False, "required": ["action"], "properties": {
                  "action": {"type": "string", "enum": ["move", "click", "double_click", "right_click", "drag", "scroll"]},
                  "x": {"type": "number"}, "y": {"type": "number"}, "to_x": {"type": "number"}, "to_y": {"type": "number"},
                  "button": {"type": "string", "enum": ["left", "middle", "right"]}, "amount": {"type": "integer", "description": "Scroll steps; positive scrolls down."}}},
              "annotations": {"destructiveHint": True}},
    "keyboard": {"description": "Type text, and/or press keys or shortcuts separated by spaces (e.g. \"ctrl+l Return\"; on macOS \"cmd+c\").",
                 "inputSchema": {"type": "object", "additionalProperties": False, "properties": {"text": {"type": "string"}, "keys": {"type": "string"}}},
                 "annotations": {"destructiveHint": True}},
}


def available_tools():
    tools = dict(TOOLS)
    gui = gui_status()
    if gui["available"]:
        tools["screen_capture"] = GUI_TOOLS["screen_capture"]
        if gui["control"]:
            tools["mouse"] = GUI_TOOLS["mouse"]; tools["keyboard"] = GUI_TOOLS["keyboard"]
    if DESKTOP: tools.update(DESKTOP.tools())
    return [{"name": name, **spec} for name, spec in tools.items()]


def call_tool(ws, name, args, progress, gone=None):
    if name not in {tool["name"] for tool in available_tools()}:
        raise ValueError(f"Unknown or unavailable tool {name}.")
    if name == "computer_info": return text(computer_info(ws))
    if name == "shell_run":
        result = shell_run(ws, str(args.get("command") or ""), args.get("cwd"), min(3600, max(1, int(args.get("timeout_seconds") or 120))), progress, gone)
        return {**text(result), "isError": result["exit_code"] != 0}
    if name == "shell_start": return text(JOBS.start(ws, str(args.get("command") or ""), args.get("cwd")))
    if name == "shell_output": return text(JOBS.output(ws, str(args.get("job_id") or ""), int(args.get("offset") or 0)))
    if name == "shell_jobs": return text(JOBS.list(ws))
    if name == "shell_kill": return text(JOBS.kill(ws, str(args.get("job_id") or "")))
    if name == "screen_capture":
        data, size, shown, factor = screenshot()
        note = f"Screen {size[0]}x{size[1]}" + (f", shown at {shown[0]}x{shown[1]} (use these image coordinates)" if factor != 1.0 else "") if size else "Screenshot"
        return {"content": [{"type": "image", "data": base64.b64encode(data).decode(), "mimeType": "image/png"}, {"type": "text", "text": note}]}
    if name == "mouse":
        mouse(str(args.get("action")), args.get("x"), args.get("y"), args.get("to_x"), args.get("to_y"), str(args.get("button") or "left"), args.get("amount"))
        return text("Done.")
    if name == "keyboard":
        if not args.get("text") and not args.get("keys"): raise ValueError("Give text or keys.")
        keyboard(args.get("text"), args.get("keys"))
        return text("Done.")
    if DESKTOP and name in DesktopTools.OFFERED: return DESKTOP.call(ws, name, args)
    raise ValueError(f"Unknown tool {name}.")


# ------------------------------------------------------------------------------------------------ desktop_* tools (agent-desktop)

class DesktopTools:
    """Apps on the screen by element (accessibility tree) instead of by pixel, through agent-desktop's own MCP server.

    Each call runs one short-lived `agent-desktop mcp` as the workspace's account and talks to it over stdin, so typed
    text never shows up in a process list. Nothing is lost between calls: agent-desktop keeps the refs of its snapshots
    in the account's home. It works without moving the pointer or taking the focus; focus_window is the one exception.
    """

    # name: (what the model reads, read-only, runs headed)
    OFFERED = {
        "desktop_snapshot": ("Read an app's window as an outline of its elements, with a ref (@s…:e5) on each one you can act on. Give app or window_id (desktop_list_windows). The contents of closed menus are left out: click the menu, then snapshot with surface \"menu\". Large windows: use skeleton, then root with a ref.", True, False),
        "desktop_find": ("Find elements in an app by role, name, value or text and get their refs, without reading the whole window.", True, False),
        "desktop_get": ("Read one property (text, value, title, bounds, role, states) of an element by ref.", True, False),
        "desktop_list_apps": ("List the running desktop apps.", True, False),
        "desktop_list_windows": ("List the open windows with their ids, titles, positions and which one has the focus.", True, False),
        "desktop_list_surfaces": ("List what an app has open: windows, menus, dialogs, alerts.", True, False),
        "desktop_wait": ("Wait until something appears or changes in an app: a window, text, a menu, an element's state.", True, False),
        "desktop_launch": ("Start an app by program name (e.g. mousepad, thunar) and wait for its window.", False, False),
        "desktop_close_app": ("Close an app. force discards unsaved work: use it only when the person accepts that.", False, False),
        "desktop_focus_window": ("Bring a window to the front and give it the focus, e.g. before using keyboard.", False, True),
        "desktop_click": ("Click an element by ref (buttons, menus, tabs, links).", False, False),
        "desktop_right_click": ("Open an element's context menu by ref.", False, False),
        "desktop_set_value": ("Replace the whole value of a field by ref.", False, False),
        "desktop_type": ("Insert text into a field by ref, keeping what is there.", False, False),
        "desktop_select": ("Choose an option in a list or dropdown by ref.", False, False),
        "desktop_check": ("Turn a checkbox or switch on by ref.", False, False),
        "desktop_uncheck": ("Turn a checkbox or switch off by ref.", False, False),
        "desktop_expand": ("Expand a tree item or disclosure by ref.", False, False),
        "desktop_collapse": ("Collapse a tree item or disclosure by ref.", False, False),
        "desktop_scroll_to": ("Scroll an element into view by ref.", False, False),
    }
    GUIDE = ("For desktop apps prefer the desktop_* tools: they read an app's elements and act on them by ref, without pixels. "
             "Loop: desktop_snapshot, act on a ref, then snapshot again to check the result. Refs go stale when the window changes (STALE_REF): take a new snapshot. "
             "Repeat a failed action only when its disposition.retry is \"safe\". Open a menu before clicking its items. "
             "Use screen_capture, mouse and keyboard for what has no element: canvases, drag, double-click, shortcuts, and apps missing from desktop_list_apps (Google Chrome's own windows are).")
    # Parameters that only matter on other systems, or would open a debugging port.
    HIDDEN = {"force_electron_a11y", "cdp", "native_id"}
    SURFACES = ["window", "focused", "menu", "menubar", "sheet", "popover", "alert"]

    def __init__(self, binary):
        self.binary = binary
        self._tools = None
        self._version = None

    def info(self):
        return {"engine": "agent-desktop", "version": self._version}

    def exchange(self, argv, env, cwd, method, params, timeout):
        """One request to a fresh MCP server process."""
        proc = subprocess.Popen(argv, cwd=cwd, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
        hello = {"protocolVersion": PROTOCOL_VERSIONS[0], "capabilities": {}, "clientInfo": {"name": "neuralnetui-vm", "version": VERSION}}
        messages = [{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": hello}, {"jsonrpc": "2.0", "method": "notifications/initialized"},
                    {"jsonrpc": "2.0", "id": 2, "method": method, "params": params}]
        try:
            out, err = proc.communicate("".join(json.dumps(m) + "\n" for m in messages).encode(), timeout=timeout)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL); proc.communicate()
            raise RuntimeError(f"agent-desktop did not answer within {timeout} s. The action may have happened: check with desktop_snapshot.")
        for line in out.splitlines():
            try: reply = json.loads(line)
            except ValueError: continue
            if reply.get("id") == 1: self._version = ((reply.get("result") or {}).get("serverInfo") or {}).get("version") or self._version
            if reply.get("id") != 2: continue
            if reply.get("error"): raise RuntimeError(reply["error"].get("message") or "agent-desktop refused the call.")
            return reply["result"]
        raise RuntimeError("agent-desktop failed: " + (err.decode("utf-8", "replace").strip()[-500:] or f"exit code {proc.returncode}"))

    def tools(self):
        """The offered tools with the installed version's own input schemas (read once)."""
        if self._tools is None:
            try:
                listed = {t["name"]: t for t in self.exchange([self.binary, "mcp"], {**base_env(), "HOME": os.path.expanduser("~")}, "/", "tools/list", {}, 20)["tools"]}
            except Exception as error:
                log("agent-desktop is not usable:", error)
                return {}
            tools = {}
            for name, (description, read_only, _headed) in self.OFFERED.items():
                if name not in listed: continue
                schema = json.loads(json.dumps(listed[name]["inputSchema"]))
                properties = schema.get("properties") or {}
                for hidden in self.HIDDEN: properties.pop(hidden, None)
                if "surface" in properties and "enum" in properties["surface"]: properties["surface"]["enum"] = self.SURFACES
                tools[name] = {"description": description, "inputSchema": schema, "annotations": {"readOnlyHint": True} if read_only else {"destructiveHint": True}}
            self._tools = tools
        return self._tools

    def call(self, ws, name, args):
        args = {k: v for k, v in args.items() if k not in self.HIDDEN}
        argv = [self.binary] + (["--headed"] if self.OFFERED[name][2] else []) + ["mcp"]
        if ws.account: argv = [ws.runuser, "-u", ws.account, "--"] + argv
        waits = [args.get(key) for key in ("timeout", "timeout_ms", "ms")]
        timeout = 60 + max([w / 1000 for w in waits if isinstance(w, (int, float))] or [0])
        result = self.exchange(argv, ws.env(), ws.home, "tools/call", {"name": name, "arguments": args}, min(900, timeout))
        raw = "\n".join(part.get("text", "") for part in result.get("content") or [])
        try: envelope = json.loads(raw)
        except ValueError: return {**text(clip(raw)), "isError": bool(result.get("isError"))}
        if not envelope.get("ok"):
            error = envelope.get("error") or {}
            kept = {k: error[k] for k in ("code", "message", "suggestion", "platform_detail", "disposition") if error.get(k)}
            return {**text(json.dumps(kept or envelope, ensure_ascii=False)), "isError": True}
        data = envelope.get("data")
        if name == "desktop_snapshot" and isinstance(data, dict) and data.get("tree"):
            return text(clip(self.outline(data)))
        return text(clip(json.dumps(data, ensure_ascii=False)))

    @staticmethod
    def outline(data):
        """The snapshot as indented lines (role "name" value [states] ref), several times shorter than its JSON."""
        window = data.get("window") or {}
        lines = [f"{data.get('app') or 'app'} window {json.dumps(window.get('title') or '', ensure_ascii=False)} ({window.get('id')})"
                 + ("" if data.get("complete", True) else " (incomplete: raise max_depth or timeout_ms, or use root)")]
        def walk(node, depth):
            role, states = node.get("role") or "?", list(node.get("states") or [])
            if "hidden" in states: return  # not on the screen in any form (a toolbar switched off, …)
            parts = [role]
            name = (node.get("name") or "").strip()
            if name: parts.append(json.dumps(name, ensure_ascii=False))
            value = node.get("value")
            if value not in (None, "") and value != name: parts.append(f"value={json.dumps(value, ensure_ascii=False)}")
            hint = (node.get("description") or "").strip()
            if hint and not name: parts.append(f"({hint})")
            shown = len(parts) > 1 or bool(node.get("ref_id") or node.get("bounds"))  # a bare container only adds depth
            if states: parts.append(f"[{', '.join(states)}]")
            if node.get("bounds"): parts.append("bounds=" + json.dumps(node["bounds"]))
            if node.get("ref_id"): parts.append(node["ref_id"])
            children = node.get("children") or []
            # A closed menu lists its items as off screen; they cannot be clicked until it is open.
            if role == "menu" and children and all("offscreen" in (c.get("states") or []) for c in children):
                parts.append(f"(closed menu, {len(children)} items)"); children = []
            if node.get("children_count") and not children: parts.append(f"({node['children_count']} children not shown)")
            shown = shown or bool(node.get("children_count") and not children)
            if shown: lines.append("  " * depth + " ".join(parts))
            for child in children: walk(child, depth + 1 if shown else depth)
        walk(data["tree"], 1)
        return "\n".join(lines)


DESKTOP = None


# ------------------------------------------------------------------------------------------------ Obscura browser sessions

# The account's browser profile is shared by all its conversations: one cookie jar in
# ~/.neuralnetui/browser/account/cookies.json, kept here on the virtual computer only (NeuralNetUI reads and
# writes it through /browser-cookies but keeps no copy). Each browser session works in its own folder under
# browser/sessions/: it starts with a copy of the account profile, and when it closes, the cookies it added,
# changed or removed are merged back into the account jar (a three-way merge against the copy it started with, so
# sessions running side by side, or an edit made meanwhile, are not overwritten), then the folder is deleted.

def _safe(name):
    return re.sub(r"[^A-Za-z0-9_-]", "_", name)[:80] or "_"


def browser_root(ws):
    return os.path.join(ws.home, ".neuralnetui", "browser")


def account_profile(ws):
    return os.path.join(browser_root(ws), "account")


def session_profile(ws, key):
    return os.path.join(browser_root(ws), "sessions", _safe(key))


_jar_locks = {}
_jar_locks_lock = threading.Lock()


def jar_lock(ws):
    with _jar_locks_lock:
        return _jar_locks.setdefault(ws.home, threading.Lock())


def parse_cookies(text):
    try: data = json.loads(text)
    except ValueError: return []
    return [c for c in data if isinstance(c, dict) and c.get("name")] if isinstance(data, list) else []


def read_cookies(ws, *folders):
    """The cookies of each folder in the workspace."""
    return [parse_cookies(text) for text in json.loads(work(ws, "cookies", *folders))]


def write_cookies(ws, folder, cookies):
    work(ws, "keep", folder, data=json.dumps(cookies, ensure_ascii=False).encode())


def cookie_key(cookie):
    return (str(cookie.get("domain") or "").lstrip(".").lower(), cookie.get("path") or "/", cookie.get("name"))


def merge_cookies(account, seed, final):
    """The account jar after a session that started from `seed` ended with `final`: what the session added or changed
    wins, what it removed goes (unless the account changed it meanwhile), everything else stays as the account has it."""
    merged = {cookie_key(c): c for c in account}
    before = {cookie_key(c): c for c in seed}
    after = {cookie_key(c): c for c in final}
    for key, cookie in after.items():
        if before.get(key) != cookie: merged[key] = cookie
    for key, cookie in before.items():
        if key not in after and merged.get(key) == cookie: merged.pop(key, None)
    return list(merged.values())


def cookies_to_netscape(cookies):
    lines = ["# Netscape HTTP Cookie File", "# Cookies of this account's browser on the NeuralNetUI virtual computer.", ""]
    for c in sorted(cookies, key=lambda c: (cookie_key(c)[0], cookie_key(c)[1], str(c.get("name")))):
        domain = str(c.get("domain") or "").lstrip(".")
        sub = not c.get("hostOnly", False)
        expires = c.get("expires")
        lines.append("\t".join([("#HttpOnly_" if c.get("httpOnly") else "") + ("." if sub else "") + domain, "TRUE" if sub else "FALSE",
                                c.get("path") or "/", "TRUE" if c.get("secure") else "FALSE",
                                str(int(expires)) if isinstance(expires, (int, float)) and expires > 0 else "0", str(c.get("name")), str(c.get("value") or "")]))
    return "\n".join(lines) + "\n"


def netscape_to_cookies(text, previous=()):
    """Cookies from a cookies.txt (Netscape format, as browser extensions export it). SameSite is not part of the
    format: a cookie that already existed keeps its setting, a new one gets Lax."""
    known = {cookie_key(c): c for c in previous}
    cookies, problems = {}, []
    for number, raw in enumerate(text.splitlines(), 1):
        line = raw.strip("\r\n")
        http_only = line.startswith("#HttpOnly_")
        if http_only: line = line[len("#HttpOnly_"):]
        elif not line.strip() or line.lstrip().startswith("#"): continue
        fields = line.split("\t")
        if len(fields) < 7: fields = line.split(None, 6)
        if len(fields) < 6:
            problems.append(f"line {number}: expected 7 tab-separated fields"); continue
        if len(fields) == 6: fields.append("")
        domain, include, path, secure, expires, name, value = fields[:7]
        if not domain or not name:
            problems.append(f"line {number}: missing domain or name"); continue
        try: expiry = int(float(expires))
        except ValueError:
            problems.append(f"line {number}: expiry is not a number"); continue
        cookie = {"name": name, "value": value, "domain": domain.lstrip(".").lower(), "path": path or "/",
                  "secure": secure.upper() == "TRUE", "httpOnly": http_only,
                  "sameSite": "Lax", "expires": expiry if expiry > 0 else None,
                  "hostOnly": not (domain.startswith(".") or include.upper() == "TRUE")}
        cookie["sameSite"] = (known.get(cookie_key(cookie)) or {}).get("sameSite") or "Lax"
        cookies[cookie_key(cookie)] = cookie
    return list(cookies.values()), problems


class BrowserSession:
    """One `obscura mcp` process speaking MCP over stdio, in its own working copy of the account profile."""

    def __init__(self, ws, key):
        if not CONFIG.obscura:
            raise RuntimeError("Obscura is not installed on this computer.")
        self.ws, self.key = ws, key
        self.profile = session_profile(ws, key)
        with jar_lock(ws): self.seed = parse_cookies(work(ws, "begin", account_profile(ws), self.profile))
        argv = [CONFIG.obscura] + (["--stealth"] if CONFIG.stealth else []) + ["mcp"]
        if ws.account: argv = [ws.runuser, "-u", ws.account, "--", "env", f"OBSCURA_STORAGE_DIR={self.profile}", "RUST_LOG=error"] + argv
        env = {**ws.env(), "OBSCURA_STORAGE_DIR": self.profile, "RUST_LOG": "error"}
        self.proc = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=env, cwd=ws.home, start_new_session=True)
        self.lock = threading.Lock()
        self.pending = {}
        self.last = time.time()
        self.closed = False
        threading.Thread(target=self.read, daemon=True).start()

    def read(self):
        for line in self.proc.stdout:
            try: message = json.loads(line)
            except ValueError: continue
            waiter = self.pending.pop(message.get("id"), None) if "id" in message else None
            if waiter: waiter.put(message)
        for waiter in list(self.pending.values()): waiter.put({"jsonrpc": "2.0", "error": {"code": -32000, "message": "The browser process exited."}})

    def alive(self):
        return self.proc.poll() is None

    def send(self, message, timeout=120):
        self.last = time.time()
        waiter = None
        if "id" in message and "method" in message:
            waiter = queue.Queue(); self.pending[message["id"]] = waiter
        with self.lock:
            self.proc.stdin.write((json.dumps(message) + "\n").encode()); self.proc.stdin.flush()
        if not waiter: return None
        try: return waiter.get(timeout=timeout)
        except queue.Empty:
            self.pending.pop(message["id"], None)
            return {"jsonrpc": "2.0", "id": message["id"], "error": {"code": -32001, "message": "The browser did not answer in time."}}

    def close(self, keep=True):
        """Ends the browser: closing stdin lets Obscura write its cookies before it exits (a stuck one is killed after
        a few seconds and reaped). With keep, the session's cookie changes are merged into the account jar; then the
        working folder is deleted."""
        if self.closed: return
        self.closed = True
        try: self.proc.stdin.close()
        except Exception: pass
        try: self.proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            try: os.killpg(self.proc.pid, signal.SIGTERM)
            except Exception: pass
            try: self.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                try: os.killpg(self.proc.pid, signal.SIGKILL)
                except Exception: pass
                try: self.proc.wait(timeout=5)
                except Exception: pass
        try:
            if keep:
                with jar_lock(self.ws):
                    account = account_profile(self.ws)
                    jar, final = read_cookies(self.ws, account, self.profile)
                    write_cookies(self.ws, account, merge_cookies(jar, self.seed, final))
                    # Site storage (localStorage) is taken over as the session left it.
                    work(self.ws, "storage", self.profile, account)
        except Exception as error:
            log("browser profile merge failed:", repr(error))
        try: work(self.ws, "remove", self.profile)
        except Exception as error: log("browser session folder was not removed:", repr(error))


class Browsers:
    def __init__(self):
        self.lock = threading.Lock()
        self.items = {}
        threading.Thread(target=self.reap, daemon=True).start()

    def get(self, ws, session):
        key = f"{ws.caller}:{session}"
        stale = None
        with self.lock:
            item = self.items.get(key)
            if item and not item.alive(): stale, item = item, None
            if not item:
                item = BrowserSession(ws, session); self.items[key] = item
        if stale: threading.Thread(target=stale.close, daemon=True).start()
        return item

    def session_profile(self, ws, session):
        """The working folder of a running session, for downloads with its current cookies."""
        with self.lock:
            item = self.items.get(f"{ws.caller}:{session}")
            return item.profile if item and item.alive() else None

    def close_account(self, ws, keep):
        with self.lock:
            items = [(key, item) for key, item in self.items.items() if key.startswith(f"{ws.caller}:")]
            for key, _ in items: del self.items[key]
        for _, item in items: item.close(keep=keep)

    def close_all(self):
        with self.lock:
            items = list(self.items.values()); self.items.clear()
        for item in items: item.close()

    def reap(self):
        while True:
            time.sleep(60)
            cutoff = time.time() - CONFIG.idle_minutes * 60
            with self.lock:
                done = [(key, item) for key, item in self.items.items() if item.last < cutoff or not item.alive()]
                for key, _ in done: del self.items[key]
            for _, item in done: item.close()


# ------------------------------------------------------------------------------------------------ Chrome through NoHeadless

# With NNUI_VM_BROWSER=noheadless the browser is the computer's real Google Chrome, driven by the NoHeadless extension
# through its gateway. /browser/<session> stays an MCP endpoint: each session is a persistent NoHeadless browser session
# (its own tabs in its own window; tabs outlive a reconnect), its tools carry the browser_ prefix NeuralNetUI expects,
# and a few names NeuralNetUI calls itself (browser_fill, browser_markdown) are mapped onto NoHeadless tools. Chrome keeps
# its own cookies and logins, shared by every session and by people using the desktop.

NOHEAD_HIDDEN = {"browsers_list", "browser_select"}  # one Chrome on this computer: nothing to choose


def nohead_session_name(ws, session):
    base = f"nnui-{session}" if ws.caller == "shared" else f"nnui-{ws.caller[:8]}-{session}"
    return re.sub(r"[^\w.:-]", "_", base)[:48]


class NoheadError(RuntimeError):
    pass


class NoheadBrowser:
    def __init__(self):
        self.lock = threading.Lock()
        self.sessions = {}  # session name -> gateway MCP session id
        self.ids = iter(range(1, 1 << 62))

    def _post(self, name, message, sid=None, timeout=180):
        if not CONFIG.nohead_key: raise NoheadError("The NoHeadless gateway key is not available yet.")
        headers = {"Authorization": f"Bearer {CONFIG.nohead_key}", "Content-Type": "application/json", "Accept": "application/json, text/event-stream",
                   "X-Nohead-Session": name, "X-Nohead-Browser": "chrome", "MCP-Protocol-Version": PROTOCOL_VERSIONS[0]}
        if sid: headers["Mcp-Session-Id"] = sid
        request = urllib.request.Request(f"{CONFIG.nohead_url}/mcp", data=json.dumps(message).encode(), headers=headers, method="POST")
        try:
            response = urllib.request.urlopen(request, timeout=timeout)
        except urllib.error.HTTPError as error:
            body = error.read().decode("utf-8", "replace")
            if error.code in (400, 404) and sid: raise KeyError("session expired")
            raise NoheadError(f"The browser gateway answered {error.code}: {body[:300]}")
        except urllib.error.URLError as error:
            raise NoheadError(f"The browser gateway is not reachable: {error.reason}")
        with response:
            new_sid = response.headers.get("Mcp-Session-Id") or sid
            if "id" not in message: return None, new_sid
            kind = response.headers.get("Content-Type") or ""
            if "text/event-stream" not in kind:
                raw = response.read()
                return (json.loads(raw) if raw else None), new_sid
            data = []
            for line in response:
                line = line.decode("utf-8", "replace").rstrip("\r\n")
                if line.startswith("data:"): data.append(line[5:].lstrip())
                elif not line and data:
                    payload = json.loads("\n".join(data)); data = []
                    if payload.get("id") == message["id"] and ("result" in payload or "error" in payload): return payload, new_sid
            raise NoheadError("The browser gateway closed the stream without an answer.")

    def _open(self, name):
        init = {"jsonrpc": "2.0", "id": next(self.ids), "method": "initialize", "params": {"protocolVersion": PROTOCOL_VERSIONS[0], "capabilities": {}, "clientInfo": {"name": "neuralnetui-vm", "version": VERSION}}}
        response, sid = self._post(name, init)
        if not sid: raise NoheadError("The browser gateway did not open a session.")
        self._post(name, {"jsonrpc": "2.0", "method": "notifications/initialized"}, sid)
        with self.lock: self.sessions[name] = sid
        return sid, (response or {}).get("result") or {}

    def request(self, name, method, params, timeout=180):
        """One MCP request on the session `name`, opening (or reopening an expired) gateway session as needed."""
        for attempt in range(2):
            with self.lock: sid = self.sessions.get(name)
            if not sid: sid, _ = self._open(name)
            try:
                response, _ = self._post(name, {"jsonrpc": "2.0", "id": next(self.ids), "method": method, "params": params}, sid, timeout)
                if response and "error" in response: raise NoheadError(response["error"].get("message") or "browser error")
                return (response or {}).get("result") or {}
            except KeyError:
                with self.lock: self.sessions.pop(name, None)
                if attempt: raise NoheadError("The browser session could not be reopened.")

    def call(self, name, tool, args, timeout=180):
        return self.request(name, "tools/call", {"name": tool, "arguments": args}, timeout)

    def tools(self, name):
        tools = []
        for tool in self.request(name, "tools/list", {}).get("tools", []):
            if tool["name"] in NOHEAD_HIDDEN: continue
            tool = dict(tool)
            if not tool["name"].startswith("browser_"): tool["name"] = "browser_" + tool["name"]
            tool["description"] = f"[Chrome on the virtual computer] {tool.get('description') or ''}".strip()
            tools.append(tool)
        tools.append({"name": "browser_markdown", "description": "[Chrome on the virtual computer] Open a URL in your tab (or use the current page) and return the page as markdown. Shortcut for browser_navigate + browser_get_content.",
                      "inputSchema": {"type": "object", "additionalProperties": False, "properties": {"url": {"type": "string", "description": "URL to open first (default: the current page)"}, "max_chars": {"type": "integer"}, "tab": {"type": "integer"}}},
                      "annotations": {"readOnlyHint": True}})
        tools.append({"name": "browser_fill", "description": "[Chrome on the virtual computer] Replace the value of an input (ref from browser_snapshot, or a CSS selector).",
                      "inputSchema": {"type": "object", "additionalProperties": False, "required": ["value"], "properties": {"ref": {"type": "string"}, "selector": {"type": "string"}, "value": {"type": "string"}, "tab": {"type": "integer"}}}})
        return tools

    def ensure_tab(self, name, args):
        """Navigation without a tab of its own opens one (NoHeadless works in the session's own tabs)."""
        listed = self.call(name, "tabs_list", {})
        text = "".join(part.get("text", "") for part in listed.get("content", []) if part.get("type") == "text")
        try: info = json.loads(text)
        except ValueError: info = {}
        if info.get("current") is None:
            return self.call(name, "tab_open", {"url": args.get("url"), **({"wait": args["wait"]} if args.get("wait") else {})})
        return None

    def run(self, name, tool, args):
        args = dict(args or {})
        if tool == "browser_markdown":
            if args.get("url"):
                opened = self.ensure_tab(name, args)
                if not opened or opened.get("isError"):
                    result = self.call(name, "navigate", {"url": args["url"], **({"tab": args["tab"]} if args.get("tab") else {})})
                    if result.get("isError"): return result
            return self.call(name, "get_content", {"format": "markdown", **{k: args[k] for k in ("max_chars", "tab") if args.get(k) is not None}})
        if tool == "browser_fill":
            return self.call(name, "type", {"text": str(args.get("value") or ""), "clear": True, **{k: args[k] for k in ("ref", "selector", "tab") if args.get(k)}})
        source = tool[len("browser_"):] if tool.startswith("browser_") and tool != "browser_select" else tool
        if source == "navigate" and not args.get("tab"):
            opened = self.ensure_tab(name, args)
            if opened and not opened.get("isError"): return opened
        return self.call(name, source, args, timeout=600 if source in ("download_media", "wait_for") else 180)

    def handle(self, ws, session, message):
        """An MCP message from NeuralNetUI for the browser session `session`; returns the response (None for a notification)."""
        name = nohead_session_name(ws, session)
        method, ident, params = message.get("method"), message.get("id"), message.get("params") or {}
        if ident is None: return None
        try:
            if method == "initialize":
                version = params.get("protocolVersion") if params.get("protocolVersion") in PROTOCOL_VERSIONS else PROTOCOL_VERSIONS[0]
                with self.lock: known = name in self.sessions
                upstream = {} if known else self._open(name)[1]
                return {"jsonrpc": "2.0", "id": ident, "result": {"protocolVersion": version, "capabilities": {"tools": {"listChanged": False}}, "serverInfo": {"name": "neuralnetui-vm-chrome", "version": VERSION},
                        "instructions": "Google Chrome on the virtual computer (the same browser people see on its desktop, with its logins). " + (upstream.get("instructions") or "")}}
            if method == "ping": return {"jsonrpc": "2.0", "id": ident, "result": {}}
            if method == "tools/list": return {"jsonrpc": "2.0", "id": ident, "result": {"tools": self.tools(name)}}
            if method == "tools/call": return {"jsonrpc": "2.0", "id": ident, "result": self.run(name, params.get("name") or "", params.get("arguments") or {})}
            return {"jsonrpc": "2.0", "id": ident, "error": {"code": -32601, "message": f"Method not found: {method}"}}
        except NoheadError as error:
            if method == "tools/call": return {"jsonrpc": "2.0", "id": ident, "result": {"content": [{"type": "text", "text": f"Error: {error}"}], "isError": True}}
            return {"jsonrpc": "2.0", "id": ident, "error": {"code": -32000, "message": str(error)}}

    def rpc(self, name, method, params, timeout=900):
        """A NoHeadless JSON-RPC call (downloads) in the session `name`."""
        request = urllib.request.Request(f"{CONFIG.nohead_url}/v1/rpc", data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode(),
                                         headers={"Authorization": f"Bearer {CONFIG.nohead_key}", "Content-Type": "application/json", "X-Nohead-Session": name, "X-Nohead-Browser": "chrome"}, method="POST")
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response: body = json.loads(response.read() or b"{}")
        except urllib.error.URLError as error:
            raise NoheadError(f"The browser gateway is not reachable: {getattr(error, 'reason', error)}")
        if "error" in body: raise NoheadError(body["error"].get("message") or "browser error")
        return body.get("result") or {}

    def download(self, ws, session, url, out):
        """Chrome (with its cookies) saves the file on this computer; it is streamed into `out` and deleted."""
        result = self.rpc(nohead_session_name(ws, session), "media.download", {"urls": [url], "dir": f"nnui-{uuid.uuid4().hex[:8]}", "method": "auto", "streams": "skip"})
        item = next(iter(result.get("results") or []), {})
        if not item.get("ok") or not item.get("path"): raise NoheadError(item.get("error") or "The browser could not download the file.")
        path = item["path"]
        try:
            total = 0
            with open(path, "rb") as handle:
                for chunk in iter(lambda: handle.read(65536), b""):
                    total += len(chunk); out(chunk)
            return total
        finally:
            try:
                os.remove(path); os.rmdir(os.path.dirname(path))
            except OSError: pass


BROWSERS = None
NOHEAD = None


def cleanup_browser_profiles():
    """At start: working folders left by a stop, and the per-conversation profiles of older versions, are deleted."""
    found = []
    folders = os.path.join(CONFIG.home, "workspaces")
    if os.path.isdir(folders): found += [PlainHome(os.path.join(folders, name)) for name in os.listdir(folders)]
    if IS_ROOT and SYSTEM == "Linux" and system_tool("runuser"):
        found += [PlainHome(entry.pw_dir, entry.pw_name) for entry in pwd.getpwall() if ACCOUNT_NAME.match(entry.pw_name) or entry.pw_name == CONFIG.shared_user]
    removed = 0
    for home in found:
        try: removed += int(work(home, "tidy", browser_root(home)) or 0)
        except Exception as error: log("browser profile cleanup failed:", repr(error))
    if removed: log(f"removed {removed} old browser profile folder(s)")


class PlainHome(Workspace):
    """An existing workspace found by its home, for cleaning up before its caller comes back."""
    def __init__(self, home, account=None):
        self.home, self.account, self.runuser, self.caller = home, account, system_tool("runuser"), ""


def browser_download(ws, session, url, out):
    """Streams a file Obscura fetches with the account's cookies (and a running session's newer ones) into `out`."""
    if not CONFIG.obscura: raise RuntimeError("Obscura is not installed on this computer.")
    copy = session_profile(ws, f"download-{uuid.uuid4().hex}")
    try:
        with jar_lock(ws): cookies = parse_cookies(work(ws, "begin", account_profile(ws), copy))
        running = BROWSERS.session_profile(ws, session) if BROWSERS else None
        if running: write_cookies(ws, copy, merge_cookies(cookies, [], read_cookies(ws, running)[0]))
        argv = [CONFIG.obscura] + (["--stealth"] if CONFIG.stealth else []) + ["fetch", url, "--dump", "original", "--quiet", "--storage-dir", copy, "--timeout", "120"]
        if ws.account: argv = [ws.runuser, "-u", ws.account, "--", *argv]
        proc = subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE, cwd="/", env={**ws.env(), "RUST_LOG": "error"}, start_new_session=True)
        try:
            # Read as it comes: a full error pipe would stop the download.
            problems = Output(proc.stderr)
            total = 0
            for chunk in iter(lambda: proc.stdout.read(65536), b""):
                total += len(chunk); out(chunk)
            code = proc.wait(); problems.thread.join(timeout=5)
            error = problems.take().strip()
            if code != 0: raise RuntimeError(error.splitlines()[-1] if error else f"obscura exited {code}")
            return total
        finally:
            if proc.poll() is None: end_group(proc)   # whoever asked went away
    finally: work(ws, "remove", copy)


# ------------------------------------------------------------------------------------------------ HTTP

# ------------------------------------------------------------------------------------------------ usage (the dashboard)

def _number(path):
    """A cgroup or proc file holding one number; None when it is missing or says "max"."""
    try:
        with open(path, encoding="utf-8") as handle: return int(handle.read().strip())
    except (OSError, ValueError): return None


def _fields(path):
    try:
        with open(path, encoding="utf-8") as handle: return {parts[0].rstrip(":"): int(parts[1]) for parts in (line.split() for line in handle) if len(parts) > 1 and parts[1].isdigit()}
    except OSError: return {}


def cores():
    try: return len(os.sched_getaffinity(0)) or 1
    except AttributeError: return os.cpu_count() or 1


def in_container():
    """Docker shows the whole host in /proc, so a container's own use is read from its cgroup instead."""
    return os.path.exists("/.dockerenv") and os.path.exists("/sys/fs/cgroup/cpu.stat")


def cpu_clock():
    """(busy, total) seconds so far; two readings give the share in use. None where only the load is known."""
    if in_container():
        return _fields("/sys/fs/cgroup/cpu.stat").get("usage_usec", 0) / 1e6, time.monotonic() * cores()
    try:
        with open("/proc/stat", encoding="utf-8") as handle: ticks = [int(value) for value in handle.readline().split()[1:9]]
    except (OSError, ValueError): return None
    return sum(ticks) - ticks[3] - ticks[4], sum(ticks)


_cpu_lock, _cpu_last = threading.Lock(), None


def cpu_percent():
    """The share of all cores in use since the previous question, or over a moment when that was long ago."""
    global _cpu_last
    with _cpu_lock:
        now, clock = time.monotonic(), cpu_clock()
        if clock is None:
            try: return min(100.0, os.getloadavg()[0] / cores() * 100)
            except OSError: return None
        if not _cpu_last or not 1 <= now - _cpu_last[0] <= 30:
            _cpu_last = (now, clock); time.sleep(0.4); now, clock = time.monotonic(), cpu_clock()
        busy, total = clock[0] - _cpu_last[1][0], clock[1] - _cpu_last[1][1]
        _cpu_last = (now, clock)
        return max(0.0, min(100.0, busy / total * 100)) if total > 0 else 0.0


def memory_usage():
    if SYSTEM == "Darwin":
        total = int(subprocess.run(["sysctl", "-n", "hw.memsize"], capture_output=True, text=True, timeout=5).stdout or 0)
        pages = subprocess.run(["vm_stat"], capture_output=True, text=True, timeout=5).stdout
        size = int((re.search(r"page size of (\d+)", pages) or [0, 4096])[1])
        count = lambda name: int((re.search(rf"{name}:\s+(\d+)", pages) or [0, 0])[1])
        return {"used": (count("Pages active") + count("Pages wired down") + count("Pages occupied by compressor")) * size, "total": total}
    info = _fields("/proc/meminfo")
    total = info.get("MemTotal", 0) * 1024
    if CONFIG.memory_mb: total = min(total, CONFIG.memory_mb << 20)
    current = _number("/sys/fs/cgroup/memory.current") if in_container() else None
    if current is None: return {"used": max(0, (info.get("MemTotal", 0) - info.get("MemAvailable", 0)) * 1024), "total": total}
    limit = _number("/sys/fs/cgroup/memory.max")
    # Cached files are given back when memory is needed, so they do not count as used.
    return {"used": max(0, current - _fields("/sys/fs/cgroup/memory.stat").get("inactive_file", 0)), "total": min(total, limit) if limit else total}


def tab_count():
    """Open browser tabs; None when the browser cannot tell."""
    if not NOHEAD: return sum(1 for item in list(BROWSERS.items.values()) if item.alive())
    try: return NOHEAD.rpc("nnui-dashboard", "tabs.list", {}, timeout=5).get("total")
    except Exception: return None


def usage(ws):
    disk = shutil.disk_usage(ws.home if os.path.isdir(ws.home) else "/")
    percent, memory = cpu_percent(), memory_usage()
    # used + free leaves out what the file system keeps for root, as df does.
    return {"server_version": VERSION, "cpu": {"percent": None if percent is None else round(percent, 1), "cores": cores()}, "memory": memory,
            "disk": {"used": disk.used, "total": disk.used + disk.free}, "tabs": tab_count(), "tab_kind": "tabs" if NOHEAD else "sessions"}


class Handler(BaseHTTPRequestHandler):
    server_version = f"NeuralNetUI-VM/{VERSION}"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    # -- helpers
    def reply(self, status, body=b"", content_type="application/json", headers=None):
        if isinstance(body, (dict, list)): body = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", content_type); self.send_header("Content-Length", str(len(body)))
        for key, value in (headers or {}).items(): self.send_header(key, value)
        self.end_headers()
        if body: self.wfile.write(body)

    def authorized(self):
        supplied = self.headers.get("Authorization", "")
        token = supplied[7:] if supplied.lower().startswith("bearer ") else ""
        if CONFIG.key and token and hmac.compare_digest(token.encode(), CONFIG.key.encode()):
            return True
        self.reply(401, {"error": "Unauthorized"}, headers={"WWW-Authenticate": "Bearer"})
        return False

    def workspace(self):
        try: return workspace_for(self.headers.get("X-NNUI-User", ""))
        except PermissionError as error:
            self.reply(400, {"error": str(error)}); return None

    def body(self):
        length = int(self.headers.get("Content-Length") or 0)
        return self.rfile.read(length) if length else b""

    # -- routes
    def do_GET(self):
        url = urlparse(self.path)
        if url.path == "/health":
            return self.reply(200, {"ok": True, "version": VERSION})
        if not self.authorized(): return
        if url.path in ("/mcp",) or url.path.startswith("/browser/"):
            return self.reply(405, {"error": "Use POST."}, headers={"Allow": "POST"})
        ws = self.workspace()
        if not ws: return
        query = parse_qs(url.query)
        if url.path == "/usage": return self.reply(200, usage(ws))
        if url.path == "/files":
            return self.send_file(ws, query.get("path", [""])[0])
        if url.path == "/browser-cookies" and NOHEAD:
            return self.reply(409, {"error": "This computer's browser is Google Chrome, which keeps its own cookies: sign in on its desktop instead.", "code": "browser_managed"})
        if url.path == "/browser-cookies":
            with jar_lock(ws): [cookies] = read_cookies(ws, account_profile(ws))
            return self.reply(200, {"cookiesTxt": cookies_to_netscape(cookies), "count": len(cookies)})
        if url.path == "/browser-download":
            session, target = query.get("session", [""])[0], query.get("url", [""])[0]
            if not re.match(r"^https?://", target): return self.reply(400, {"error": "An http(s) url is required."})
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream"); self.send_header("Transfer-Encoding", "chunked"); self.end_headers()
            def write(chunk):
                self.wfile.write(f"{len(chunk):x}\r\n".encode() + chunk + b"\r\n")
            try:
                (NOHEAD.download if NOHEAD else browser_download)(ws, session or "default", target, write)
                self.wfile.write(b"0\r\n\r\n")
            except Exception as error:
                # A failure after the headers went out is signalled by a trailer-less abort: close without the final chunk.
                log("browser download failed:", error)
                self.close_connection = True
            return
        self.reply(404, {"error": "Not found."})

    def do_PUT(self):
        url = urlparse(self.path)
        if not self.authorized(): return
        ws = self.workspace()
        if not ws: return
        if url.path == "/browser-cookies" and NOHEAD:
            return self.reply(409, {"error": "This computer's browser is Google Chrome, which keeps its own cookies: sign in on its desktop instead.", "code": "browser_managed"})
        if url.path == "/browser-cookies": return self.put_cookies(ws)
        if url.path != "/files": return self.reply(404, {"error": "Not found."})
        self.receive_file(ws, parse_qs(url.query).get("path", [""])[0])

    def send_file(self, ws, path):
        try: target = ws.resolve(path)
        except PermissionError as error: return self.reply(403, {"error": str(error)})
        proc = worker(ws, "send", target); proc.stdin.close(); proc.stdin = None
        try:
            size = proc.stdout.readline()
            if not size.strip():
                problem = worker_failure(proc.stderr.read())
                return self.reply(404 if problem.kind in ("FileNotFoundError", "NotADirectoryError", "IsADirectoryError") else 403, {"error": "No such file." if problem.kind != "PermissionError" else str(problem)})
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream"); self.send_header("Content-Length", str(int(size)))
            self.send_header("Content-Disposition", f"attachment; filename*=UTF-8''{quote(os.path.basename(target))}")
            self.end_headers()
            left = int(size)
            while left > 0:
                chunk = proc.stdout.read(min(1 << 16, left))
                if not chunk: self.close_connection = True; break   # it got shorter meanwhile: the length no longer fits
                self.wfile.write(chunk); left -= len(chunk)
        finally: proc.kill(); proc.communicate()

    def receive_file(self, ws, path):
        try: target = ws.resolve(path)
        except PermissionError as error: self.close_connection = True; return self.reply(403, {"error": str(error)})
        left = size = int(self.headers.get("Content-Length") or 0)
        proc = worker(ws, "receive", target, str(size))
        try:
            while left > 0:
                chunk = self.rfile.read(min(1 << 16, left))
                if not chunk: break
                proc.stdin.write(chunk); left -= len(chunk)
        except BrokenPipeError: pass      # it gave up (no room, no permission) and says why below
        except ConnectionError: pass      # the sender is gone; what arrived is thrown away below
        try: _, err = proc.communicate()
        except BrokenPipeError: err = proc.stderr.read(); proc.wait()
        # Read on for a while, so that the sender gets to hear why instead of a broken connection.
        for _ in range(512):
            chunk = self.rfile.read(min(1 << 16, left)) if left and proc.returncode else b""
            if not chunk: break
            left -= len(chunk)
        if left: self.close_connection = True
        if proc.returncode == 0: return self.reply(200, {"path": target, "size": size})
        problem = worker_failure(err)
        self.reply({"EOFError": 400, "PermissionError": 403}.get(problem.kind, 500), {"error": str(problem)})

    def put_cookies(self, ws):
        """Replaces the account's cookie jar with a cookies.txt. Running browsers are closed without merging their
        changes back, so the edit is what every next session starts from."""
        raw = self.body()
        if len(raw) > 4 << 20: return self.reply(413, {"error": "cookies.txt is larger than 4 MB."})
        text = raw.decode("utf-8", "replace")
        with jar_lock(ws): [previous] = read_cookies(ws, account_profile(ws))
        cookies, problems = netscape_to_cookies(text, previous)
        if problems and not cookies and text.strip():
            return self.reply(400, {"error": "No cookie could be read from it.", "problems": problems[:20]})
        BROWSERS.close_account(ws, keep=False)
        with jar_lock(ws): write_cookies(ws, account_profile(ws), cookies)
        self.reply(200, {"count": len(cookies), "problems": problems[:20], "cookiesTxt": cookies_to_netscape(cookies)})

    def do_DELETE(self):
        if not self.authorized(): return
        self.reply(200, {})

    def handle_one_request(self):
        try:
            super().handle_one_request()
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True
        except Exception as error:
            log("request failed:", repr(error))
            try: self.reply(500, {"error": str(error)})
            except Exception: pass
            self.close_connection = True

    def do_POST(self):
        url = urlparse(self.path)
        if not self.authorized(): return
        ws = self.workspace()
        if not ws: return
        try: message = json.loads(self.body() or b"{}")
        except ValueError: return self.reply(400, {"jsonrpc": "2.0", "error": {"code": -32700, "message": "Parse error"}})
        if isinstance(message, list):
            return self.reply(400, {"jsonrpc": "2.0", "error": {"code": -32600, "message": "Batches are not supported."}})
        if url.path == "/mcp": return self.mcp(ws, message)
        if url.path.startswith("/browser/"): return self.browser(ws, unquote(url.path[len("/browser/"):]), message)
        self.reply(404, {"error": "Not found."})

    def mcp(self, ws, message):
        method, ident, params = message.get("method"), message.get("id"), message.get("params") or {}
        if ident is None:
            return self.reply(202)
        if method == "initialize":
            requested = params.get("protocolVersion")
            version = requested if requested in PROTOCOL_VERSIONS else PROTOCOL_VERSIONS[0]
            result = {"protocolVersion": version, "capabilities": {"tools": {"listChanged": False}}, "serverInfo": {"name": "neuralnetui-vm", "version": VERSION},
                      "instructions": ("A virtual computer with a desktop and Google Chrome: run shell scripts, background jobs, and use screen_capture, mouse and keyboard for any app on the screen. " + (DesktopTools.GUIDE + " " if DESKTOP else "") + "For web pages prefer the browser_* tools NeuralNetUI offers with this computer: they drive the same Chrome, with its logins." if NOHEAD else "A virtual computer: run shell scripts, background jobs and (when it has a screen) screen and input tools in your own workspace. For web pages prefer the browser_* tools NeuralNetUI offers with this computer: they use the account's shared cookies. If you run obscura from the shell instead, copy ~/.neuralnetui/browser/account to a new folder and pass --storage-dir after the subcommand (obscura --stealth fetch URL --storage-dir DIR); placed before the subcommand it is ignored and no cookies are used.")}
            return self.reply(200, {"jsonrpc": "2.0", "id": ident, "result": result}, headers={"Mcp-Session-Id": uuid.uuid4().hex})
        if method == "ping": return self.reply(200, {"jsonrpc": "2.0", "id": ident, "result": {}})
        if method == "tools/list": return self.reply(200, {"jsonrpc": "2.0", "id": ident, "result": {"tools": available_tools()}})
        if method != "tools/call": return self.reply(200, {"jsonrpc": "2.0", "id": ident, "error": {"code": -32601, "message": f"Method not found: {method}"}})
        name, args = params.get("name"), params.get("arguments") or {}
        token = (params.get("_meta") or {}).get("progressToken")
        wants_stream = "text/event-stream" in (self.headers.get("Accept") or "") and token is not None
        if not wants_stream:
            result = self.run_tool(ws, name, args, None)
            return None if self.caller_gone() else self.reply(200, {"jsonrpc": "2.0", "id": ident, "result": result})
        # Long calls stream progress notifications, which keep the caller's timeout from expiring.
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream"); self.send_header("Cache-Control", "no-cache"); self.send_header("Connection", "close"); self.end_headers()
        self.close_connection = True
        lock = threading.Lock()
        def event(payload):
            with lock:
                self.wfile.write(f"event: message\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n".encode()); self.wfile.flush()
        def progress(done, note):
            try: event({"jsonrpc": "2.0", "method": "notifications/progress", "params": {"progressToken": token, "progress": done, "message": note}})
            except Exception: pass
        result = self.run_tool(ws, name, args, progress)
        try: event({"jsonrpc": "2.0", "id": ident, "result": result})
        except Exception: pass

    def caller_gone(self):
        """Whether the other end closed the connection: the person pressed Stop, or the link to NeuralNetUI was lost."""
        try: return bool(select.select([self.connection], [], [], 0)[0]) and self.connection.recv(1, socket.MSG_PEEK) == b""
        except OSError: return True

    def run_tool(self, ws, name, args, progress):
        try: return call_tool(ws, name, args, progress, self.caller_gone)
        except Exception as error:
            return {"content": [{"type": "text", "text": f"Error: {error}"}], "isError": True}

    def browser(self, ws, session, message):
        if NOHEAD:
            response = NOHEAD.handle(ws, session, message)
            if response is None: return self.reply(202)
            return self.reply(200, response, headers={"Mcp-Session-Id": session} if message.get("method") == "initialize" else {})
        if message.get("id") is None:
            try: BROWSERS.get(ws, session).send(message)
            except Exception: pass
            return self.reply(202)
        try:
            response = BROWSERS.get(ws, session).send(message, timeout=180)
        except Exception as error:
            response = {"jsonrpc": "2.0", "id": message.get("id"), "error": {"code": -32000, "message": str(error)}}
        headers = {"Mcp-Session-Id": session} if message.get("method") == "initialize" else {}
        self.reply(200, response, headers=headers)


# ------------------------------------------------------------------------------------------------ link to NeuralNetUI

USER_AGENT = f"NeuralNetUI-Computer/{VERSION}"
LINK_WINDOW = 1024 * 1024
LINK_CHUNK = 64 * 1024
OPEN, HEAD, DATA, END, RESET, WINDOW, INFO = 1, 2, 3, 4, 5, 6, 7
# What NeuralNetUI may ask this computer's own server for.
LINK_PATHS = re.compile(r"^/(mcp|files|usage|browser/[^/]+|browser-download|browser-cookies)$")


def private_host(host):
    """Whether a name leads only to this computer, the local network or a tailnet, where plain HTTP is acceptable."""
    try: addresses = {item[4][0].split("%")[0] for item in socket.getaddrinfo(host, None)}
    except OSError: return False
    shared = ipaddress.ip_network("100.64.0.0/10")  # Tailscale
    parsed = [ipaddress.ip_address(a) for a in addresses]
    return bool(parsed) and all(a.is_private or a.is_loopback or (a.version == 4 and a in shared) for a in parsed)


def check_origin(origin):
    url = urlparse(origin)
    if url.scheme not in ("http", "https") or not url.hostname: raise SystemExit(f"Not a NeuralNetUI address: {origin}")
    if url.scheme == "http" and not private_host(url.hostname):
        raise SystemExit("This NeuralNetUI address is public but not encrypted (http://). Open NeuralNetUI with https:// and copy the command again.")
    return f"{url.scheme}://{url.netloc}"


def post_json(url, payload):
    request = urllib.request.Request(url, json.dumps(payload).encode(), {"Content-Type": "application/json", "User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(request, timeout=30) as response: return json.loads(response.read())
    except urllib.error.HTTPError as error:
        try: message = json.loads(error.read()).get("error")
        except Exception: message = None
        raise SystemExit(f"NeuralNetUI answered: {message or f'HTTP {error.code}'}")
    except (urllib.error.URLError, OSError) as error:
        raise SystemExit(f"NeuralNetUI could not be reached at {url}: {getattr(error, 'reason', error)}")


def join(origin, code, kind, name, stage=None):
    """Trades the one-time code for this computer's own secret and keeps it in the link file."""
    origin = check_origin(origin)
    if stage: post_json(f"{origin}/api/computers/join", {"code": code, "stage": stage}); return
    joined = post_json(f"{origin}/api/computers/join", {"code": code, "kind": kind, "name": name or platform.node()})
    os.makedirs(os.path.dirname(CONFIG.link_file), exist_ok=True)
    temporary = f"{CONFIG.link_file}.new"
    with os.fdopen(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as handle:
        json.dump({"url": origin, "token": joined["token"]}, handle)
    os.replace(temporary, CONFIG.link_file)
    if joined.get("invite"):
        print("\nThis computer is ready for its owner. Send them this link (it works once, for 7 days):\n\n"
              f"  {origin}/#computer={joined['invite']}\n")
    else: print("\nConnected. NeuralNetUI shows this computer in Settings > Computer within a few seconds.\n")


class SocketClosed(Exception):
    pass


class WebSocket:
    """A WebSocket client (RFC 6455) on the standard library: binary messages, ping and close."""

    def __init__(self, url, headers):
        target = urlparse(url)
        secure = target.scheme == "https"
        raw = socket.create_connection((target.hostname, target.port or (443 if secure else 80)), timeout=20)
        raw.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        self.sock = ssl.create_default_context().wrap_socket(raw, server_hostname=target.hostname) if secure else raw
        key = base64.b64encode(secrets.token_bytes(16)).decode()
        lines = [f"GET {target.path} HTTP/1.1", f"Host: {target.netloc}", "Upgrade: websocket", "Connection: Upgrade", f"Sec-WebSocket-Key: {key}", "Sec-WebSocket-Version: 13"]
        self.sock.sendall(("\r\n".join(lines + [f"{k}: {v}" for k, v in headers.items()]) + "\r\n\r\n").encode())
        self.reader = self.sock.makefile("rb")
        status = self.reader.readline().decode("latin-1").split(" ")
        self.status = int(status[1]) if len(status) > 1 and status[1].isdigit() else 0
        answer = {}
        while True:
            line = self.reader.readline().decode("latin-1").strip()
            if not line: break
            name, _, value = line.partition(":"); answer[name.strip().lower()] = value.strip()
        wanted = base64.b64encode(hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()).decode()
        if self.status != 101 or answer.get("sec-websocket-accept") != wanted:
            self.close(); raise SocketClosed(f"HTTP {self.status}")
        # NeuralNetUI pings every 25 seconds; silence for much longer means the connection is dead.
        self.sock.settimeout(80)
        self.lock = threading.Lock()

    def send(self, payload, opcode=2):
        mask = secrets.token_bytes(4); size = len(payload)
        head = bytes([0x80 | opcode]) + (bytes([0x80 | size]) if size < 126 else struct.pack("!BH", 0x80 | 126, size) if size < 65536 else struct.pack("!BQ", 0x80 | 127, size))
        # XOR with the repeated mask as one large integer: far faster than byte by byte in Python.
        masked = (int.from_bytes(payload, "big") ^ int.from_bytes((mask * (size // 4 + 1))[:size], "big")).to_bytes(size, "big") if size else b""
        with self.lock: self.sock.sendall(head + mask + masked)

    def exactly(self, size):
        data = self.reader.read(size)
        if data is None or len(data) < size: raise SocketClosed("connection lost")
        return data

    def receive(self):
        """The next binary message; answers pings on the way."""
        message = b""
        while True:
            first, second = self.exactly(2)
            size = second & 0x7f
            if size == 126: size = struct.unpack("!H", self.exactly(2))[0]
            elif size == 127: size = struct.unpack("!Q", self.exactly(8))[0]
            if size > 4 << 20: raise SocketClosed("message too large")
            payload, opcode = self.exactly(size), first & 0x0f
            if opcode == 9: self.send(payload, 10); continue
            if opcode == 10: continue
            if opcode == 8: raise SocketClosed(payload[2:].decode("utf-8", "replace") or "closed by NeuralNetUI")
            message += payload
            if first & 0x80: return message

    def close(self):
        try: self.sock.shutdown(socket.SHUT_RDWR)
        except OSError: pass
        try: self.sock.close()
        except OSError: pass


class Stream:
    """One HTTP exchange or desktop connection carried by the link."""

    def __init__(self, link, ident):
        self.link, self.id = link, ident
        self.incoming = queue.Queue()       # bytes, or None at the end
        self.credit, self.taken, self.over = LINK_WINDOW, 0, False
        self.ready = threading.Condition()
        self.local = None                   # the socket to this computer's own server

    def send(self, data):
        view = memoryview(data)
        while view:
            with self.ready:
                while self.credit <= 0 and not self.over: self.ready.wait()
                if self.over: raise SocketClosed("stream closed")
                size = min(self.credit, LINK_CHUNK, len(view)); self.credit -= size
            self.link.frame(DATA, self.id, bytes(view[:size])); view = view[size:]

    def read(self):
        chunk = self.incoming.get()
        if chunk is None: return b""
        self.taken += len(chunk)
        if self.taken >= LINK_WINDOW // 4: self.link.frame(WINDOW, self.id, struct.pack("!I", self.taken)); self.taken = 0
        return chunk

    def stop(self):
        with self.ready: self.over = True; self.ready.notify_all()
        self.incoming.put(None)
        if self.local:
            try: self.local.shutdown(socket.SHUT_RDWR)
            except OSError: pass

    def run(self, request):
        try:
            if request.get("kind") == "tcp": self.desktop()
            else: self.http(request)
            self.link.frame(END, self.id)
        except Exception as error:
            if not self.over:
                try: self.link.frame(RESET, self.id, json.dumps({"message": str(error)}).encode())
                except Exception: pass
        finally: self.link.streams.pop(self.id, None)

    def http(self, request):
        path = str(request.get("path") or "")
        if not LINK_PATHS.match(path.split("?")[0]): raise PermissionError("This path is not available.")
        headers = {k: v for k, v in (request.get("headers") or {}).items() if k.lower() not in ("authorization", "host", "connection", "transfer-encoding")}
        connection = http.client.HTTPConnection("127.0.0.1", CONFIG.port)
        connection.connect(); self.local = connection.sock
        try:
            connection.putrequest(request.get("method") or "GET", path, skip_accept_encoding=True)
            for name, value in {**headers, "Authorization": f"Bearer {CONFIG.key}"}.items(): connection.putheader(name, value)
            connection.endheaders()
            left = int(next((v for k, v in headers.items() if k.lower() == "content-length"), 0))
            while left > 0:
                chunk = self.read()
                if not chunk: raise SocketClosed("the request ended early")
                connection.sock.sendall(chunk); left -= len(chunk)
            response = connection.getresponse()
            kept = {k: v for k, v in response.getheaders() if k.lower() not in ("connection", "transfer-encoding", "keep-alive", "server", "date")}
            self.link.frame(HEAD, self.id, json.dumps({"status": response.status, "headers": kept}).encode())
            while True:
                chunk = response.read1(LINK_CHUNK)
                if not chunk: break
                self.send(chunk)
            if response.length: raise SocketClosed("the answer ended early")
        finally: connection.close()

    def desktop(self):
        if not CONFIG.vnc_port: raise RuntimeError("This computer has no desktop.")
        self.local = socket.create_connection(("127.0.0.1", CONFIG.vnc_port), timeout=10)
        self.local.settimeout(None); self.local.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        self.link.frame(HEAD, self.id, json.dumps({"status": 200, "headers": {}}).encode())
        def upstream():
            try:
                while True:
                    chunk = self.read()
                    if not chunk: break
                    self.local.sendall(chunk)
            except Exception: pass
            finally:
                try: self.local.shutdown(socket.SHUT_RDWR)
                except OSError: pass
        threading.Thread(target=upstream, daemon=True).start()
        while True:
            chunk = self.local.recv(LINK_CHUNK)
            if not chunk: break
            self.send(chunk)


class Link:
    """Keeps this computer connected to NeuralNetUI, for as long as the link file says so."""

    def __init__(self):
        self.streams = {}
        self.socket = None

    def frame(self, kind, ident, payload=b""):
        if not self.socket: raise SocketClosed("not connected")
        self.socket.send(struct.pack("!BI", kind, ident) + payload)

    def settings(self):
        try:
            with open(CONFIG.link_file, encoding="utf-8") as handle: data = json.load(handle)
            return (data["url"], data["token"]) if data.get("url") and data.get("token") else None
        except (OSError, ValueError, KeyError): return None

    def info(self):
        return {**machine_info(), "desktop": self.has_desktop()}

    @staticmethod
    def has_desktop():
        """Whether a VNC server listens. On Linux this only looks: a connection that leaves without signing in counts as a
        failed attempt for TigerVNC, which after a few of them refuses this address, NeuralNetUI's viewer included."""
        if not CONFIG.vnc_port: return False
        listening = []
        for path in ("/proc/net/tcp", "/proc/net/tcp6"):
            try:
                with open(path, encoding="ascii") as handle: listening += [line.split() for line in handle.readlines()[1:]]
            except OSError: pass
        if listening: return any(row[3] == "0A" and int(row[1].rsplit(":", 1)[1], 16) == CONFIG.vnc_port for row in listening)
        try: socket.create_connection(("127.0.0.1", CONFIG.vnc_port), timeout=2).close(); return True
        except OSError: return False

    def report(self, own):
        """Tells NeuralNetUI what this computer is, now and whenever that changes (Chrome coming up, say)."""
        last = None
        while self.socket is own:
            try:
                info = self.info()
                if info != last: self.frame(INFO, 0, json.dumps(info).encode()); last = info
            except Exception: pass
            time.sleep(20)

    def session(self, url, token):
        self.socket = own = WebSocket(f"{url}/api/computers/link", {"Authorization": f"Bearer {token}", "User-Agent": USER_AGENT})
        log(f"connected to {url}")
        threading.Thread(target=self.report, args=(own,), daemon=True).start()
        try:
            while True:
                message = own.receive()
                kind, ident = struct.unpack("!BI", message[:5]); payload = message[5:]
                if kind == OPEN:
                    stream = self.streams[ident] = Stream(self, ident)
                    threading.Thread(target=stream.run, args=(json.loads(payload),), daemon=True).start()
                    continue
                stream = self.streams.get(ident)
                if not stream: continue
                if kind == DATA: stream.incoming.put(payload)
                elif kind == END: stream.incoming.put(None)
                elif kind == RESET: stream.stop()
                elif kind == WINDOW:
                    with stream.ready: stream.credit += struct.unpack("!I", payload)[0]; stream.ready.notify_all()
        finally:
            self.socket = None; own.close()
            for stream in list(self.streams.values()): stream.stop()

    def run(self):
        delay, refused = 1, False
        while True:
            settings = self.settings()
            if not settings: time.sleep(3); continue
            started = time.time()
            try:
                self.session(check_origin(settings[0]), settings[1])
            except (SystemExit, Exception) as error:
                refused = str(error) == "HTTP 401"
                log("this computer was disconnected in NeuralNetUI; connect it again with a new command" if refused else f"not connected to NeuralNetUI: {error}")
            if time.time() - started > 60: delay = 1
            # A removed computer asks again only now and then, unless it is given a new link.
            wait = 600 if refused else delay * random.uniform(0.7, 1.3); delay = min(30, delay * 2)
            until = time.time() + wait
            while time.time() < until and self.settings() == settings: time.sleep(min(2, max(0.1, until - time.time())))


def main():
    global CONFIG, BROWSERS, NOHEAD, DESKTOP
    parser = argparse.ArgumentParser(description="NeuralNetUI virtual computer server")
    parser.add_argument("--config", default=os.environ.get("NNUI_VM_CONFIG", "/etc/neuralnetui-vm/config.json" if IS_ROOT else os.path.expanduser("~/.neuralnetui-vm/config.json")))
    parser.add_argument("--print-info", action="store_true", help="print what this computer offers and exit")
    parser.add_argument("--join", metavar="URL", help="connect this computer to the NeuralNetUI at URL, with --code, and exit")
    parser.add_argument("--code", help="one-time code from NeuralNetUI's Settings > Computer")
    parser.add_argument("--kind", default="host", choices=["full", "light", "host"], help="what kind of computer to register")
    parser.add_argument("--name", help="name shown in NeuralNetUI (default: the host name)")
    parser.add_argument("--stage", choices=["installing"], help="with --join: only report progress; the code stays valid")
    options = parser.parse_args()
    CONFIG = Config(options.config)
    if options.join: join(options.join, options.code, options.kind, options.name, options.stage); return
    if CONFIG.agent_desktop and os.access(CONFIG.agent_desktop, os.X_OK): DESKTOP = DesktopTools(CONFIG.agent_desktop)
    if options.print_info:
        print(json.dumps({"gui": gui_status(), "desktop_tools": sorted(DESKTOP.tools()) if DESKTOP else None, "obscura": CONFIG.obscura, "os": SYSTEM, "root": IS_ROOT}, indent=2)); return
    if not CONFIG.key or len(CONFIG.key) < 16:
        sys.exit("An access key of at least 16 characters is required (NNUI_VM_KEY or \"key\" in the config file).")
    os.makedirs(CONFIG.home, mode=0o700, exist_ok=True)
    for prepare in (restore_accounts, cleanup_browser_profiles):
        try: prepare()
        except Exception as error: log(f"{prepare.__name__} failed:", repr(error))
    threading.Thread(target=JOBS.watch, daemon=True).start()
    BROWSERS = Browsers()
    if CONFIG.browser == "noheadless": NOHEAD = NoheadBrowser()
    server = ThreadingHTTPServer((CONFIG.bind, CONFIG.port), Handler)
    server.daemon_threads = True
    log(f"NeuralNetUI virtual computer {VERSION} on http://{CONFIG.bind}:{CONFIG.port} ({SYSTEM}, gui: {gui_status()['available']}, browser: {'chrome via NoHeadless at ' + CONFIG.nohead_url if CONFIG.browser == 'noheadless' else 'obscura' if CONFIG.obscura else 'none'}{', shared account ' + CONFIG.shared_user if CONFIG.shared_user else ''})")
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    threading.Thread(target=Link().run, daemon=True).start()
    try: server.serve_forever()
    except (KeyboardInterrupt, SystemExit): pass
    finally: BROWSERS.close_all()   # keeps the running sessions' cookies


if __name__ == "__main__":
    main()
