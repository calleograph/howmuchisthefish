#!/usr/bin/env python3
"""Безопасный обмен файлами между backend (uid 10001) и root-helper (root).

Модель угрозы: backend-контейнер скомпрометирован (uid/gid 10001). Каталог обмена
root:10001 с sticky bit (1770) не даёт uid 10001 удалять/переименовывать файлы root,
а предсозданные файлы root (0640, обычные, nlink=1) нельзя перезаписать содержимым.
Все чтения root — через O_NOFOLLOW на одном fd; все JSON — через json.dumps.
"""
import json
import os
import datetime
import re
import stat
import sys
import tempfile

HELPER_UID = 10001
SEMVER_RE = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+$")
ACTION_RE = re.compile(r"^[a-z]{1,32}$")
MAX_REQUEST_BYTES = 65536

# Файлы, которые пишет только root-helper. request.json сюда не входит —
# его пишет только backend, root его только читает (O_NOFOLLOW) и удаляет.
ROOT_FILES = (
    "result.json",
    "helper.json",
    "version_info.json",
    "status.json",
    "report.json",
    "history.ndjson",
    "updater.log",
    "update.log",
)


def _atomic_write_bytes(path: str, data: bytes) -> None:
    directory = os.path.dirname(os.path.abspath(path))
    fd, tmp = tempfile.mkstemp(dir=directory, prefix=".hmf-w-", text=False)
    try:
        os.write(fd, data)
        if os.geteuid() == 0:
            os.fchown(fd, 0, HELPER_UID)
            os.fchmod(fd, 0o640)
        else:
            os.fchmod(fd, 0o640)
        os.close(fd)
        fd = -1
        # rename(2) заменяет саму запись (в т.ч. symlink), но никогда не идёт по symlink.
        os.replace(tmp, path)
    except Exception:
        if fd >= 0:
            os.close(fd)
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _read_regular_bytes_nofollow(path: str, max_bytes: int = 32 * 1024 * 1024) -> bytes | None:
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    except OSError:
        return None
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_size > max_bytes:
            return None
        if os.geteuid() == 0 and st.st_uid != 0:
            return None
        return os.read(fd, max_bytes + 1)
    except OSError:
        return None
    finally:
        os.close(fd)


def init_dir(exchange_dir: str) -> None:
    os.makedirs(exchange_dir, exist_ok=True)
    if os.geteuid() == 0:
        os.chown(exchange_dir, 0, HELPER_UID)
        os.chmod(exchange_dir, 0o1770)
    else:
        os.chmod(exchange_dir, 0o700)
    for name in ROOT_FILES:
        path = os.path.join(exchange_dir, name)
        existing = _read_regular_bytes_nofollow(path)
        if existing is None:
            existing = b"{}\n" if name.endswith(".json") else b""
        _atomic_write_bytes(path, existing)


def _build_obj(pairs: list[str], single_line: bool) -> dict[str, object]:
    root: dict[str, object] = {}
    for pair in pairs:
        key, sep, raw = pair.partition("=")
        if not sep or not key:
            raise SystemExit(f"Неверный аргумент key=value: {pair!r}")
        value: object = raw.replace("\r", " ").replace("\n", " ") if single_line else raw
        if raw.startswith("i:"):
            try:
                value = int(raw[2:])
            except ValueError:
                raise SystemExit(f"Ожидалось целое для {key}") from None
        cur = root
        parts = key.split(".")
        for part in parts[:-1]:
            nxt = cur.get(part)
            if not isinstance(nxt, dict):
                nxt = {}
                cur[part] = nxt
            cur = nxt
        cur[parts[-1]] = value
    return root


def write_json(exchange_dir: str, filename: str, pairs: list[str]) -> None:
    if filename not in ROOT_FILES:
        raise SystemExit(f"Запрещённое имя выходного файла: {filename}")
    obj = _build_obj(pairs, single_line=False)
    payload = (json.dumps(obj, ensure_ascii=False) + "\n").encode("utf-8")
    _atomic_write_bytes(os.path.join(exchange_dir, filename), payload)


def append_json_line(exchange_dir: str, filename: str, pairs: list[str]) -> None:
    if filename not in ROOT_FILES:
        raise SystemExit(f"Запрещённое имя файла: {filename}")
    obj = _build_obj(pairs, single_line=True)
    line = (json.dumps(obj, ensure_ascii=False) + "\n").encode("utf-8")
    path = os.path.join(exchange_dir, filename)
    # O_APPEND | O_NOFOLLOW атомарны на открытии; проверяем сам открытый inode.
    try:
        fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW, 0o640)
    except OSError:
        _atomic_write_bytes(path, line)
        return
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1:
            os.close(fd)
            _atomic_write_bytes(path, line)
            return
        if os.geteuid() == 0 and st.st_uid != 0:
            os.close(fd)
            _atomic_write_bytes(path, line)
            return
        os.write(fd, line)
    finally:
        try:
            os.close(fd)
        except OSError:
            pass


def read_request_action(request_path: str) -> None:
    try:
        fd = os.open(request_path, os.O_RDONLY | os.O_NOFOLLOW)
    except OSError as exc:
        raise SystemExit(f"request.json недоступен/симлинк: {exc.strerror}") from None
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_size > MAX_REQUEST_BYTES:
            raise SystemExit("request.json не обычный файл или слишком большой")
        if os.geteuid() == 0 and st.st_uid not in (0, HELPER_UID):
            raise SystemExit(f"request.json принадлежит недоверенному uid={st.st_uid}")
        raw = os.read(fd, MAX_REQUEST_BYTES + 1)
    finally:
        os.close(fd)
    try:
        obj = json.loads(raw.decode("utf-8"))
    except Exception:
        raise SystemExit("request.json не JSON") from None
    if not isinstance(obj, dict):
        raise SystemExit("request.json должен быть JSON-объектом")
    action = obj.get("action")
    if not isinstance(action, str) or not ACTION_RE.fullmatch(action):
        raise SystemExit("action должен быть строкой [a-z] до 32 символов")
    requested_at = obj.get("requestedAt")
    if requested_at is not None:
        try:
            ts = datetime.datetime.fromisoformat(str(requested_at).replace("Z", "+00:00"))
            if ts.tzinfo is None:
                ts = ts.replace(tzinfo=datetime.timezone.utc)
            age_s = (datetime.datetime.now(datetime.timezone.utc) - ts).total_seconds()
        except Exception:
            raise SystemExit("requestedAt не ISO-дата") from None
        if age_s > 900 or age_s < -300:
            raise SystemExit(f"request.json устарел или из будущего (age={int(age_s)}s)")
    sys.stdout.write(action)


def get_target_version(exchange_dir: str) -> None:
    raw = _read_regular_bytes_nofollow(os.path.join(exchange_dir, "version_info.json"))
    if not raw:
        sys.stdout.write("")
        return
    try:
        obj = json.loads(raw.decode("utf-8"))
        ver = str(obj.get("latestVersion", ""))
    except Exception:
        ver = ""
    # Возвращаем только чистый semver x.y.z — иначе пустую строку.
    sys.stdout.write(ver if SEMVER_RE.fullmatch(ver) else "")


def truncate_file(exchange_dir: str, filename: str) -> None:
    if filename not in ROOT_FILES:
        raise SystemExit("Запрещённое имя файла")
    _atomic_write_bytes(os.path.join(exchange_dir, filename), b"")


def main() -> None:
    cmd = sys.argv[1]
    if cmd == "init":
        init_dir(sys.argv[2])
    elif cmd == "read-request":
        read_request_action(sys.argv[2])
    elif cmd == "get-target-version":
        get_target_version(sys.argv[2])
    elif cmd == "write-json":
        write_json(sys.argv[2], sys.argv[3], sys.argv[4:])
    elif cmd == "append-json":
        append_json_line(sys.argv[2], sys.argv[3], sys.argv[4:])
    elif cmd == "truncate":
        truncate_file(sys.argv[2], sys.argv[3])
    else:
        raise SystemExit(f"Неизвестная команда: {cmd}")


if __name__ == "__main__":
    main()
