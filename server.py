#!/usr/bin/env python3
import argparse
import json
import mimetypes
import os
import re
import socket
import threading
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse


BASE_DIR = Path(__file__).resolve().parent
WEB_DIR = BASE_DIR / "web"
DATA_DIR = BASE_DIR / "data"
BACKUP_DIR = DATA_DIR / "backups"
CONTEST_FILE = DATA_DIR / "contest.json"
STATE_FILE = DATA_DIR / "state.json"
LOCK = threading.Lock()
DEFAULT_PROFILE = "user1"
PROFILE_NAMES = {
    "user1": "Пользователь 1",
    "user2": "Пользователь 2",
}


def utc_now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def load_json(path):
    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


def atomic_write(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    with tmp_path.open("w", encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
    os.replace(tmp_path, path)


def backup_file(path, prefix):
    if not path.exists():
        return
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    backup_path = BACKUP_DIR / f"{prefix}-{stamp}.json"
    backup_path.write_text(path.read_text(encoding="utf-8"), encoding="utf-8")


def safe_profile(value):
    value = (value or DEFAULT_PROFILE).strip().lower()
    value = re.sub(r"[^a-z0-9_-]+", "-", value)
    value = value.strip("-")[:40] or DEFAULT_PROFILE
    return value if value in PROFILE_NAMES else DEFAULT_PROFILE


def contest_ids(contest):
    return [item["id"] for item in contest.get("participants", [])]


def get_show(contest, show_id):
    for show in contest.get("shows", []):
        if show.get("id") == show_id:
            return show
    return None


def show_order(contest, show_id):
    show = get_show(contest, show_id)
    if not show:
        return []
    valid = set(contest_ids(contest))
    return [item for item in show.get("running_order", []) if item in valid]


def default_show_id(contest):
    return contest.get("default_show_id") or (contest.get("shows") or [{}])[0].get("id", "")


def normalize_order(order, active_order):
    active_set = set(active_order)
    result = []
    seen = set()
    for item in order or []:
        if item in active_set and item not in seen:
            result.append(item)
            seen.add(item)
    for item in active_order:
        if item not in seen:
            result.append(item)
            seen.add(item)
    return result


def ensure_user_show(user, show_id, active_order):
    user.setdefault("shows", {})
    if show_id not in user["shows"]:
        user["shows"][show_id] = {
            "lists": {
                "favorites": list(active_order),
                "prediction": list(active_order),
            },
            "notes": {},
            "updated_at": utc_now(),
        }

    show_data = user["shows"][show_id]
    show_data.setdefault("lists", {})
    show_data["lists"]["favorites"] = normalize_order(
        show_data["lists"].get("favorites", []),
        active_order,
    )
    show_data["lists"]["prediction"] = normalize_order(
        show_data["lists"].get("prediction", []),
        active_order,
    )
    show_data.setdefault("notes", {})
    show_data["notes"] = {
        key: value
        for key, value in show_data["notes"].items()
        if key in set(active_order) and isinstance(value, str)
    }
    user["shows"] = {show_id: show_data}
    return show_data


def empty_state(contest):
    return {
        "shared": {
            "show_id": default_show_id(contest),
            "current_index": -1,
            "version": 1,
            "updated_at": utc_now(),
        },
        "users": {},
    }


def load_state(contest):
    if STATE_FILE.exists():
        state = load_json(STATE_FILE)
    else:
        state = empty_state(contest)
        atomic_write(STATE_FILE, state)

    state.setdefault("shared", {})
    state["shared"].setdefault("show_id", default_show_id(contest))
    state["shared"].setdefault("current_index", -1)
    state["shared"].setdefault("version", 1)
    state["shared"].setdefault("updated_at", utc_now())
    state.setdefault("users", {})
    return state


def ensure_profile(state, profile, display_name=None):
    users = state.setdefault("users", {})
    if profile not in users:
        users[profile] = {
            "profile": profile,
            "display_name": display_name or PROFILE_NAMES.get(profile, profile),
            "shows": {},
            "created_at": utc_now(),
            "updated_at": utc_now(),
        }
    elif display_name:
        users[profile]["display_name"] = display_name[:60]
        users[profile]["updated_at"] = utc_now()
    return users[profile]


def clamp_current_index(index, active_order):
    try:
        index = int(index)
    except (TypeError, ValueError):
        index = -1
    return max(-1, min(index, len(active_order)))


def normalize_state(contest, state):
    shared = state["shared"]
    show_id = default_show_id(contest)
    if not get_show(contest, show_id):
        show_id = (contest.get("shows") or [{}])[0].get("id", "")
    shared["show_id"] = show_id

    active_order = show_order(contest, show_id)
    shared["current_index"] = clamp_current_index(
        shared.get("current_index", -1),
        active_order,
    )

    for user in state.get("users", {}).values():
        ensure_user_show(user, show_id, active_order)
    return active_order


def state_payload(profile):
    contest = load_json(CONTEST_FILE)
    state = load_state(contest)
    active_order = normalize_state(contest, state)
    user = ensure_profile(state, profile)
    show_data = ensure_user_show(user, state["shared"]["show_id"], active_order)
    atomic_write(STATE_FILE, state)
    return {
        "contest": contest,
        "shared": state["shared"],
        "active_order": active_order,
        "profile": profile,
        "profiles": {
            key: value.get("display_name", key)
            for key, value in state.get("users", {}).items()
        },
        "user": {
            "profile": user["profile"],
            "display_name": user.get("display_name", profile),
            "lists": show_data["lists"],
            "notes": show_data["notes"],
            "updated_at": show_data.get("updated_at"),
        },
        "server_time": utc_now(),
    }


def request_json(handler):
    length = int(handler.headers.get("Content-Length", "0"))
    raw = handler.rfile.read(length) if length else b"{}"
    if not raw:
        return {}
    return json.loads(raw.decode("utf-8"))


class EurovisionHandler(BaseHTTPRequestHandler):
    server_version = "EurovisionWatchParty/1.0"

    def log_message(self, fmt, *args):
        print("[%s] %s" % (self.log_date_time_string(), fmt % args))

    def send_json(self, payload, status=200):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_error_json(self, status, message):
        self.send_json({"error": message}, status=status)

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/state":
            query = parse_qs(parsed.query)
            profile = safe_profile((query.get("profile") or [DEFAULT_PROFILE])[0])
            with LOCK:
                self.send_json(state_payload(profile))
            return

        if parsed.path == "/api/export":
            with LOCK:
                contest = load_json(CONTEST_FILE)
                state = load_state(contest)
                normalize_state(contest, state)
                atomic_write(STATE_FILE, state)
                self.send_json({"contest": contest, "state": state})
            return

        self.serve_static(parsed.path)

    def do_POST(self):
        parsed = urlparse(self.path)
        try:
            payload = request_json(self)
            with LOCK:
                if parsed.path == "/api/profile":
                    self.update_profile(payload)
                elif parsed.path == "/api/list":
                    self.update_list(payload)
                elif parsed.path == "/api/note":
                    self.update_note(payload)
                elif parsed.path == "/api/shared":
                    self.update_shared(payload)
                else:
                    self.send_error_json(404, "Unknown endpoint")
        except json.JSONDecodeError:
            self.send_error_json(400, "Invalid JSON")
        except ValueError as exc:
            self.send_error_json(400, str(exc))
        except Exception as exc:
            self.send_error_json(500, f"Server error: {exc}")

    def update_profile(self, payload):
        profile = safe_profile(payload.get("profile"))
        display_name = str(payload.get("display_name") or "").strip()
        contest = load_json(CONTEST_FILE)
        state = load_state(contest)
        ensure_profile(state, profile, display_name or None)
        atomic_write(STATE_FILE, state)
        self.send_json(state_payload(profile))

    def update_list(self, payload):
        profile = safe_profile(payload.get("profile"))
        kind = str(payload.get("kind") or "")
        if kind not in {"favorites", "prediction"}:
            raise ValueError("Unknown list kind")

        contest = load_json(CONTEST_FILE)
        state = load_state(contest)
        show_id = default_show_id(contest)
        if not get_show(contest, show_id):
            raise ValueError("Unknown show")
        active_order = show_order(contest, show_id)
        user = ensure_profile(state, profile)
        show_data = ensure_user_show(user, show_id, active_order)
        show_data["lists"][kind] = normalize_order(payload.get("order", []), active_order)
        show_data["updated_at"] = utc_now()
        user["updated_at"] = utc_now()
        atomic_write(STATE_FILE, state)
        self.send_json(state_payload(profile))

    def update_note(self, payload):
        profile = safe_profile(payload.get("profile"))
        participant_id = str(payload.get("participant_id") or "")
        note = str(payload.get("note") or "")[:1000]

        contest = load_json(CONTEST_FILE)
        state = load_state(contest)
        show_id = default_show_id(contest)
        active_order = show_order(contest, show_id)
        if participant_id not in active_order:
            raise ValueError("Unknown participant for this show")
        user = ensure_profile(state, profile)
        show_data = ensure_user_show(user, show_id, active_order)
        if note.strip():
            show_data["notes"][participant_id] = note
        else:
            show_data["notes"].pop(participant_id, None)
        show_data["updated_at"] = utc_now()
        user["updated_at"] = utc_now()
        atomic_write(STATE_FILE, state)
        self.send_json({"ok": True, "updated_at": show_data["updated_at"]})

    def update_shared(self, payload):
        contest = load_json(CONTEST_FILE)
        state = load_state(contest)
        shared = state["shared"]
        show_id = default_show_id(contest)
        if not get_show(contest, show_id):
            raise ValueError("Unknown show")
        active_order = show_order(contest, show_id)

        shared["show_id"] = show_id
        if "current_index" in payload:
            shared["current_index"] = clamp_current_index(payload.get("current_index"), active_order)
        shared["version"] = int(shared.get("version", 0)) + 1
        shared["updated_at"] = utc_now()

        for user in state.get("users", {}).values():
            ensure_user_show(user, show_id, active_order)
        atomic_write(STATE_FILE, state)
        profile = safe_profile(payload.get("profile"))
        self.send_json(state_payload(profile))

    def serve_static(self, path):
        if path in {"", "/"}:
            target = WEB_DIR / "index.html"
        else:
            clean = unquote(path).lstrip("/")
            target = (WEB_DIR / clean).resolve()
            if not str(target).startswith(str(WEB_DIR.resolve())):
                self.send_error(403)
                return

        if not target.exists() or not target.is_file():
            self.send_error(404)
            return

        content_type = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        body = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        if str(target).startswith(str((WEB_DIR / "photos").resolve())):
            self.send_header("Cache-Control", "public, max-age=604800, immutable")
        else:
            self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)


def local_addresses(port):
    addresses = {"127.0.0.1"}
    try:
        hostname = socket.gethostname()
        for item in socket.gethostbyname_ex(hostname)[2]:
            if not item.startswith("127."):
                addresses.add(item)
    except socket.error:
        pass

    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.connect(("8.8.8.8", 80))
            addresses.add(probe.getsockname()[0])
    except OSError:
        pass

    return [f"http://{address}:{port}" for address in sorted(addresses)]


def main():
    parser = argparse.ArgumentParser(description="Local Eurovision ranking web app")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", default=8787, type=int)
    parser.add_argument(
        "--fresh",
        action="store_true",
        help="start with an empty state.json; the previous file is backed up first",
    )
    args = parser.parse_args()

    if not CONTEST_FILE.exists():
        raise SystemExit(f"Missing data file: {CONTEST_FILE}")
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    mimetypes.add_type("text/javascript", ".js")
    mimetypes.add_type("image/webp", ".webp")

    if args.fresh:
        contest = load_json(CONTEST_FILE)
        backup_file(STATE_FILE, "state")
        atomic_write(STATE_FILE, empty_state(contest))
        print("Started with a clean state. Previous state was backed up in data/backups.")

    server = ThreadingHTTPServer((args.host, args.port), EurovisionHandler)
    print("Eurovision Watch Party is running.")
    for url in local_addresses(args.port):
        print(f"  {url}")
    print("Stop with Ctrl+C.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
