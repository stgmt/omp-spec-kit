"""Drive the owner CLI through a real PTY; never through redirected stdin.

On Windows this uses the installed pywinpty test dependency. On POSIX it uses
the standard-library PTY. The driver is only for synthetic test fixtures.
"""
import json
import os
import queue
import re
import subprocess
import sys
import threading
import time

sys.stdout.reconfigure(encoding="utf-8")
node, script, root, spec, map_path, mode = sys.argv[1:]
command = [node, script, "--spec", spec, "--proposal" if mode.startswith("migration-") else "--map", map_path]
events = queue.Queue()
output = []

if os.name == "nt":
    try:
        from winpty import PtyProcess
    except ImportError as error:
        raise SystemExit("The Windows PTY acceptance test requires pywinpty: " + str(error))
    child = PtyProcess.spawn(command, cwd=root, env=dict(os.environ), dimensions=(80, 200))

    def read_chunk():
        return child.read(4096)

    def send(value):
        child.write(value)

    def running():
        return child.isalive()

    def result():
        return child.wait()

    def terminate():
        child.terminate(force=True)
else:
    import pty
    master, slave = pty.openpty()
    child = subprocess.Popen(command, cwd=root, env=dict(os.environ), stdin=slave,
                             stdout=slave, stderr=slave, start_new_session=True)
    os.close(slave)

    def read_chunk():
        return os.read(master, 4096).decode("utf-8", errors="replace")

    def send(value):
        os.write(master, value.encode("utf-8"))

    def running():
        return child.poll() is None

    def result():
        return child.wait()

    def terminate():
        child.kill()


def reader():
    try:
        while True:
            chunk = read_chunk()
            if not chunk:
                break
            events.put(chunk)
    except (EOFError, OSError):
        pass
    finally:
        events.put(None)


threading.Thread(target=reader, daemon=True).start()
deadline = time.monotonic() + (90 if mode == "migration-approve" else 35)
prompt = re.compile(r"Type (APPROVE [0-9a-f]{12}) to confirm this BDD coverage map")
answered = False
ended = False
scanned = 0
while time.monotonic() < deadline:
    try:
        chunk = events.get(timeout=0.1)
    except queue.Empty:
        if not running() and ended:
            break
        continue
    if chunk is None:
        ended = True
        if not running():
            break
        continue
    output.append(chunk)
    text = "".join(output)
    if mode == "migration-approve":
        choices = [("Accept [a], reject [r], skip [s]:", "a\r"),
                   ("Reason for this decision:", "Synthetic owner reviewed this target\r"),
                   ("Type REVIEW to confirm:", "REVIEW\r")]
        while True:
            remaining = text[scanned:]
            found = [(remaining.find(label), label, reply) for label, reply in choices if label in remaining]
            if not found:
                break
            offset, label, reply = min(found)
            scanned += offset + len(label)
            send(reply)
            answered = True
        continue
    match = prompt.search(text) if not answered else None
    if match:
        if mode == "tamper-map":
            with open(map_path, "ab") as stream:
                stream.write(b"\n")
        elif mode == "tamper-scenario":
            scenario_path = os.path.join(root, ".specs", spec, spec + "-user-stories.feature")
            with open(scenario_path, "rb") as stream:
                content = stream.read()
            changed = content.replace(b"Then it is bounded", b"Then it is rejected", 1)
            if changed == content:
                raise RuntimeError("Could not find the synthetic scenario to tamper with")
            with open(scenario_path, "wb") as stream:
                stream.write(changed)
        send("REJECT\r" if mode == "reject" else match.group(1) + "\r")
        answered = True
else:
    terminate()
    raise SystemExit("Timed out waiting for the synthetic owner review")

status = result()
if os.name != "nt":
    os.close(master)
print(json.dumps({"exitCode": status, "promptSeen": answered, "output": "".join(output)}, ensure_ascii=False))
