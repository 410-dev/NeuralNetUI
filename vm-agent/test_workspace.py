"""What the virtual computer server does in workspaces: python3 -m unittest vm-agent/test_workspace.py

Run as root on Linux, the file tests use the existing account "nobody" as a workspace's account, so that the kernel
decides what it can reach; elsewhere those tests are skipped. Everything happens in temporary folders."""
import importlib.util
import json
import os
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import types
import unittest
import urllib.request

spec = importlib.util.spec_from_file_location("vm", os.path.join(os.path.dirname(os.path.abspath(__file__)), "neuralnetui_vm.py"))
vm = importlib.util.module_from_spec(spec); spec.loader.exec_module(vm)
ACCOUNTS = vm.IS_ROOT and vm.SYSTEM == "Linux" and bool(vm.system_tool("runuser"))
KEY = "test-key-0123456789abcdef"


def cookie(name, value="1"):
    return {"name": name, "value": value, "domain": "example.com", "path": "/"}


class Case(unittest.TestCase):
    def setUp(self):
        self.root = os.path.realpath(tempfile.mkdtemp(prefix="nnui-vm-test-")); self.addCleanup(shutil.rmtree, self.root, True)
        os.chmod(self.root, 0o755)
        vm.CONFIG = types.SimpleNamespace(home=self.root, key=KEY, shared_user=None, obscura=None, stealth=True, idle_minutes=10, vnc_port=0, memory_mb=0, browser="obscura")
        self.ws = self.workspace("home", "nobody" if ACCOUNTS else None)

    def workspace(self, name, account=None):
        home = os.path.join(self.root, name); os.mkdir(home, 0o700)
        if account: shutil.chown(home, account)
        ws = vm.PlainHome(home, account); ws.caller = "caller"
        ws.state = os.path.join(self.root, "state", name); os.makedirs(ws.state)
        return ws

    def secret(self):
        """A file only the server itself may read."""
        folder = os.path.join(self.root, "private"); os.mkdir(folder, 0o700)
        with open(os.path.join(folder, "secret.txt"), "w") as handle: handle.write("secret")
        return folder

    def as_account(self, script):
        return subprocess.run(self.ws.command(script), cwd="/", env=self.ws.env(), capture_output=True, text=True, check=True).stdout


class Profiles(Case):
    def test_a_session_starts_from_the_account_and_gives_back_what_changed(self):
        account, session = vm.account_profile(self.ws), vm.session_profile(self.ws, "chat")
        vm.write_cookies(self.ws, account, [cookie("a"), cookie("b")])
        seed = vm.parse_cookies(vm.work(self.ws, "begin", account, session))
        self.assertEqual([c["name"] for c in seed], ["a", "b"])
        self.as_account(f"mkdir {session}/localStorage && echo x > {session}/localStorage/site")
        vm.work(self.ws, "storage", session, account); vm.work(self.ws, "remove", session)
        self.assertFalse(os.path.exists(session))
        self.assertTrue(os.path.exists(os.path.join(account, "localStorage", "site")))
        self.assertEqual(os.stat(account).st_mode & 0o777, 0o700)
        if ACCOUNTS: self.assertEqual(vm.pwd.getpwuid(os.stat(os.path.join(account, "cookies.json")).st_uid).pw_name, "nobody")

    def test_cleanup_keeps_only_the_account_profile(self):
        home = os.path.join(self.root, "workspaces", "w"); browser = os.path.join(home, ".neuralnetui", "browser")
        for name in ("account", "sessions/old", "conversation-1"): os.makedirs(os.path.join(browser, name))
        # Only the folder above: this machine may have real workspaces.
        saved = vm.pwd.getpwall; vm.pwd.getpwall = list; self.addCleanup(setattr, vm.pwd, "getpwall", saved)
        vm.cleanup_browser_profiles()
        self.assertEqual(os.listdir(browser), ["account"])

    @unittest.skipUnless(ACCOUNTS, "needs root on Linux")
    def test_links_lead_nowhere_the_account_cannot_go(self):
        secret = self.secret(); account, session = vm.account_profile(self.ws), vm.session_profile(self.ws, "chat")
        self.as_account(f"mkdir -p {account} && ln -s {secret} {account}/x && ln -s {secret}/secret.txt {account}/cookies.json.tmp")
        vm.work(self.ws, "begin", account, session)
        self.assertNotEqual(subprocess.run(self.ws.command(f"cat {session}/x/secret.txt"), cwd="/", capture_output=True).returncode, 0)
        vm.write_cookies(self.ws, account, [cookie("a")])
        # The whole folder as a link: nothing behind it is read, written or deleted.
        self.as_account(f"rm -rf {vm.browser_root(self.ws)} && ln -s {secret} {vm.browser_root(self.ws)}")
        self.assertEqual(vm.read_cookies(self.ws, account), [[]])
        for work in (lambda: vm.write_cookies(self.ws, account, [cookie("a")]), lambda: vm.work(self.ws, "begin", account, session), lambda: vm.work(self.ws, "tidy", vm.browser_root(self.ws))):
            with self.assertRaises(vm.WorkspaceError) as caught: work()
            self.assertEqual(caught.exception.kind, "PermissionError")
        self.assertEqual(os.listdir(secret), ["secret.txt"])
        with open(os.path.join(secret, "secret.txt")) as handle: self.assertEqual(handle.read(), "secret")
        self.assertEqual(os.stat(os.path.join(secret, "secret.txt")).st_uid, 0)


# A stand-in for Obscura: answers MCP with who it runs as, adds a cookie when it ends, and "fetches" its cookies.
OBSCURA = """#!/bin/sh
case "$*" in
  *--version*) echo "fake $(id -un)" ;;
  *fetch*) for last; do [ "$previous" = --storage-dir ] && folder="$last"; previous="$last"; done; id -un; cat "$folder/cookies.json" ;;
  *) while read -r line; do printf '{"jsonrpc":"2.0","id":1,"result":"%s"}\\n' "$(id -un)"; done
     printf '[{"name":"new","value":"1","domain":"example.com","path":"/"}]' > "$OBSCURA_STORAGE_DIR/cookies.json" ;;
esac
"""


class Browser(Case):
    def setUp(self):
        super().setUp()
        vm.CONFIG.obscura = os.path.join(self.root, "obscura")
        with open(vm.CONFIG.obscura, "w") as handle: handle.write(OBSCURA)
        os.chmod(vm.CONFIG.obscura, 0o755); vm._obscura_version = None
        vm.BROWSERS = vm.Browsers()
        self.who = self.as_account("id -un").strip()

    def test_a_session_runs_as_the_account_and_its_cookies_are_merged(self):
        vm.write_cookies(self.ws, vm.account_profile(self.ws), [cookie("old")])
        session = vm.BROWSERS.get(self.ws, "chat")
        self.assertEqual(session.send({"jsonrpc": "2.0", "id": 1, "method": "ping"}, timeout=10)["result"], self.who)
        got = []
        vm.browser_download(self.ws, "chat", "https://example.com/file", got.append)
        who, cookies = b"".join(got).decode().split("\n", 1)
        self.assertEqual([who, [c["name"] for c in json.loads(cookies)]], [self.who, ["old"]])
        vm.BROWSERS.close_all()
        # The session's own jar held only the new cookie, so the old one was removed in it.
        self.assertEqual([c["name"] for c in vm.read_cookies(self.ws, vm.account_profile(self.ws))[0]], ["new"])
        self.assertEqual(os.listdir(os.path.join(vm.browser_root(self.ws), "sessions")), [])

    def test_the_version_is_asked_once_and_not_as_root(self):
        version = vm.obscura_version()
        self.assertTrue(version.startswith("fake "))
        if ACCOUNTS: self.assertEqual(version, "fake nobody")
        mtime = os.stat(vm.CONFIG.obscura).st_mtime_ns
        with open(vm.CONFIG.obscura, "w") as handle: handle.write("#!/bin/sh\necho changed\n")
        os.utime(vm.CONFIG.obscura, ns=(mtime, mtime)); self.assertEqual(vm.obscura_version(), version)
        os.utime(vm.CONFIG.obscura, ns=(mtime + 1, mtime + 1)); self.assertEqual(vm.obscura_version(), "changed")


class Accounts(Case):
    def recreate(self, owner, taken=()):
        """ensure_account with a stand-in for the system's account tools; returns the commands it ran."""
        home = self.workspace("nnui-0123456789ab").home
        if owner and ACCOUNTS: os.chown(home, owner, owner)
        ran = []
        def run(argv, **_):
            ran.append([os.path.basename(argv[0]), *argv[1:]])
            return types.SimpleNamespace(returncode=1 if ran[-1][0] == "id" else 0, stderr="")
        def lookup(number):
            if number not in taken: raise KeyError(number)
        saved = vm.subprocess.run, vm.pwd.getpwuid, vm.grp.getgrgid
        vm.subprocess.run, vm.pwd.getpwuid, vm.grp.getgrgid = run, lookup, lookup
        try: self.assertTrue(vm.ensure_account("nnui-0123456789ab", home))
        finally: vm.subprocess.run, vm.pwd.getpwuid, vm.grp.getgrgid = saved
        return ran[1:]

    @unittest.skipUnless(ACCOUNTS, "needs root on Linux")
    def test_a_recreated_account_gets_the_number_that_owns_its_home(self):
        group, user = self.recreate(4321)
        self.assertEqual(group, ["groupadd", "-g", "4321", "nnui-0123456789ab"])
        self.assertEqual([user[user.index("-u") + 1], user[user.index("-g") + 1], "-M" in user, "-m" in user], ["4321", "4321", True, False])

    @unittest.skipUnless(ACCOUNTS, "needs root on Linux")
    def test_a_number_somebody_else_has_is_not_shared(self):
        user, chown = self.recreate(4321, taken=(4321,))
        self.assertNotIn("-u", user); self.assertEqual(chown[:2], ["chown", "-hR"])

    def test_commands_do_not_see_the_secrets_of_the_server(self):
        secrets = {"CLOUDFLARE_TUNNEL_TOKEN": "t", "FC_VM_KEY": "k", "NNUI_VM_KEY": "k"}
        os.environ.update(secrets); self.addCleanup(lambda: [os.environ.pop(name) for name in secrets])
        seen = vm.shell_run(self.ws, "env")["stdout"]
        for name in secrets: self.assertNotIn(name, seen)
        self.assertIn("PATH=", seen)
        self.assertEqual(self.ws.env()["HOME"], self.ws.home)


class Shell(Case):
    def test_a_program_left_in_the_background_neither_hides_the_output_nor_delays_it(self):
        result = vm.shell_run(self.ws, "echo started; echo warn >&2; (sleep 20; echo late) & echo done")
        self.assertEqual([result["exit_code"], result["stdout"], result["stderr"]], [0, "started\ndone\n", "warn\n"])
        self.assertLess(result["seconds"], 3)

    def test_long_output_keeps_its_beginning_and_end(self):
        result = vm.shell_run(self.ws, "echo first; head -c 30000000 /dev/zero | tr '\\0' x; echo; echo last")
        self.assertTrue(result["stdout"].startswith("first\n") and result["stdout"].endswith("\nlast\n"))
        self.assertIn("bytes cut", result["stdout"]); self.assertLess(len(result["stdout"]), vm.MAX_OUTPUT + 200)
        self.assertEqual(len(vm.shell_run(self.ws, "head -c 90000 /dev/zero | tr '\\0' x")["stdout"]), 90000)
        self.assertEqual(vm.shell_run(self.ws, "printf '안녕%.0s' $(seq 2000)")["stdout"], "안녕" * 2000)

    def test_a_timeout_ends_everything_the_script_started(self):
        mark = os.path.join(self.ws.home, "mark")
        result = vm.shell_run(self.ws, f"(while true; do date >> {mark}; sleep 0.1; done) & sleep 30", timeout=1)
        self.assertTrue(result["timed_out"])
        size = os.path.getsize(mark); time.sleep(0.5); self.assertEqual(os.path.getsize(mark), size)


class JobList(Case):
    def setUp(self):
        super().setUp(); self.jobs = vm.Jobs()

    def finish(self, *ids):
        for job in ids: self.jobs.get(self.ws, job)["proc"].wait()

    def test_finished_jobs_leave_no_open_files_and_only_the_newest_stay(self):
        self.jobs.KEEP_FINISHED = 3
        folder = "/proc/self/fd" if os.path.isdir("/proc/self/fd") else "/dev/fd"
        before = len(os.listdir(folder))
        ids = []
        for index in range(8): ids.append(self.jobs.start(self.ws, f"echo {index}")["job_id"]); self.finish(ids[-1])
        self.jobs.tidy()
        self.assertEqual([item["job_id"] for item in self.jobs.list(self.ws)], ids[-3:])
        self.assertEqual(len(os.listdir(self.ws.state)), 3)
        self.assertLessEqual(len(os.listdir(folder)), before + 1)
        self.assertEqual(self.jobs.output(self.ws, ids[-1])["output"], "7\n")

    def test_an_endless_log_is_cut_and_reading_goes_on(self):
        self.jobs.MAX_LOG = 1000
        job = self.jobs.start(self.ws, "head -c 5000 /dev/zero | tr '\\0' a; sleep 1; echo more; sleep 20")["job_id"]
        time.sleep(0.6); self.jobs.tidy(); time.sleep(1)
        result = self.jobs.output(self.ws, job, 4000)
        self.assertEqual([result["output"].splitlines()[-1], result["next_offset"], result["more"], result["running"]], ["more", 5005, False, True])
        self.assertIn("1000 bytes of older output", result["output"])
        self.assertEqual(self.jobs.output(self.ws, job, result["next_offset"])["output"], "")
        self.assertFalse(self.jobs.kill(self.ws, job)["running"])


class Server(Case):
    """The real HTTP server on loopback, with the test's workspace behind it."""

    def setUp(self):
        super().setUp()
        vm.JOBS, vm.BROWSERS, vm.NOHEAD = vm.Jobs(), None, None
        saved = vm.workspace_for; vm.workspace_for = lambda _caller: self.ws; self.addCleanup(setattr, vm, "workspace_for", saved)
        self.server = vm.ThreadingHTTPServer(("127.0.0.1", 0), vm.Handler); self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close); self.addCleanup(self.server.shutdown)
        self.port = self.server.server_address[1]

    def request(self, method, path, body=None):
        request = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", body, {"Authorization": f"Bearer {KEY}", "X-NNUI-User": "u"}, method=method)
        try:
            with urllib.request.urlopen(request, timeout=20) as response: return response.status, response.read()
        except urllib.error.HTTPError as error: return error.code, error.read()

    def raw(self, head, body=b""):
        sock = socket.create_connection(("127.0.0.1", self.port)); self.addCleanup(sock.close)
        sock.sendall(f"{head}\r\nAuthorization: Bearer {KEY}\r\nX-NNUI-User: u\r\n\r\n".encode() + body)
        return sock

    def test_files_go_both_ways_and_new_folders_belong_to_the_account(self):
        data = os.urandom(300_000)
        status, answer = self.request("PUT", "/files?path=new/sub/data.bin", data)
        self.assertEqual([status, json.loads(answer)], [200, {"path": os.path.join(self.ws.home, "new/sub/data.bin"), "size": len(data)}])
        self.assertEqual(self.request("GET", "/files?path=new/sub/data.bin"), (200, data))
        self.as_account(f"echo more > {self.ws.home}/new/sub/next.txt")
        self.assertEqual(self.request("GET", "/files?path=missing")[0], 404)
        self.assertEqual(self.request("GET", "/files?path=new")[0], 404)
        self.assertEqual(self.request("GET", "/files?path=/etc/passwd")[0], 403)

    def test_an_interrupted_copy_leaves_the_old_file(self):
        self.request("PUT", "/files?path=data.csv", b"the old content")
        self.as_account(f"chmod 640 {self.ws.home}/data.csv")
        sock = self.raw("PUT /files?path=data.csv HTTP/1.1\r\nHost: x\r\nContent-Length: 5000", b"partial")
        sock.shutdown(socket.SHUT_WR)
        self.assertIn(b" 400 ", sock.recv(4096).split(b"\r\n")[0])
        self.assertEqual(self.request("GET", "/files?path=data.csv"), (200, b"the old content"))
        self.assertEqual(os.listdir(self.ws.home), ["data.csv"])
        self.request("PUT", "/files?path=data.csv", b"new")
        self.assertEqual(os.stat(os.path.join(self.ws.home, "data.csv")).st_mode & 0o777, 0o640)

    @unittest.skipUnless(ACCOUNTS, "needs root on Linux")
    def test_a_link_swapped_in_after_the_check_opens_nothing(self):
        secret = self.secret()
        self.ws.resolve = lambda _path: os.path.join(self.ws.home, "link")   # what the check saw a moment ago
        self.as_account(f"ln -s {secret}/secret.txt {self.ws.home}/link")
        status, answer = self.request("GET", "/files?path=link")
        self.assertEqual(status, 403); self.assertNotIn(b"secret\n", answer)
        self.request("PUT", "/files?path=link", b"overwritten")
        with open(os.path.join(secret, "secret.txt")) as handle: self.assertEqual(handle.read(), "secret")

    def call(self, command, stream):
        message = {"jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": {"name": "shell_run", "arguments": {"command": command}, **({"_meta": {"progressToken": 1}} if stream else {})}}
        body = json.dumps(message).encode()
        return self.raw(f"POST /mcp HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\nContent-Length: {len(body)}", body)

    def test_leaving_ends_the_command_but_not_a_background_job(self):
        job = vm.JOBS.start(self.ws, "sleep 30")["job_id"]; self.addCleanup(vm.JOBS.kill, self.ws, job)
        for stream in (True, False):
            mark = os.path.join(self.ws.home, f"mark-{stream}")
            sock = self.call(f"(while true; do date >> {mark}; sleep 0.1; done) & while true; do date >> {mark}; sleep 0.1; done", stream)
            for _ in range(100):
                if os.path.exists(mark): break
                time.sleep(0.05)
            sock.shutdown(socket.SHUT_RDWR); sock.close()
            time.sleep(3.5)
            size = os.path.getsize(mark); time.sleep(0.5)
            self.assertEqual(os.path.getsize(mark), size, f"stream={stream}")
        self.assertTrue(vm.JOBS.list(self.ws)[0]["running"])

    def test_a_finished_call_answers_as_before(self):
        for stream in (True, False):
            sock = self.call("echo hi", stream); data = b""
            while b"exit_code" not in data: data += sock.recv(65536)
            self.assertIn(b'\\"exit_code\\": 0', data)


if __name__ == "__main__":
    unittest.main()
