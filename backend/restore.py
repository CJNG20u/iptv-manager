"""Restore a trusted manager backup from stdin while the app and worker are stopped."""
import os
import sqlite3
import sys
import tempfile
from pathlib import Path

from .store import DATA

TABLES = {"documents", "catalog", "schedules", "jobs", "releases"}
MAX_BACKUP = 8 * 1024**3


def restore(source):
    DATA.mkdir(parents=True, exist_ok=True)
    temporary = tempfile.NamedTemporaryFile(dir=DATA, delete=False)
    stage = Path(temporary.name)
    try:
        with temporary:
            total = 0
            while chunk := source.read(1024 * 1024):
                total += len(chunk)
                if total > MAX_BACKUP:
                    raise ValueError("Backup exceeds 8 GiB")
                temporary.write(chunk)
            temporary.flush()
            os.fsync(temporary.fileno())
        conn = sqlite3.connect(f"{stage.as_uri()}?mode=ro&immutable=1", uri=True)
        try:
            conn.execute("PRAGMA trusted_schema=OFF")
            try:
                tables = {row[0] for row in conn.execute(
                    "SELECT name FROM sqlite_schema WHERE type='table'")}
                ok = conn.execute("PRAGMA quick_check").fetchone()[0] == "ok"
            except sqlite3.DatabaseError:
                tables, ok = set(), False
            # Older backups may not contain the derived catalog indexes, while
            # newer ones add tables. The core workspace tables are mandatory.
            if not TABLES <= tables or not ok:
                raise ValueError("Invalid IPTV Manager SQLite backup")
        finally:
            conn.close()
        target = DATA / "manager.sqlite3"
        if any(Path(str(target) + suffix).exists() for suffix in ("-wal", "-shm")):
            raise ValueError("Stop the manager and worker before restoring")
        stage.replace(target)
        descriptor = os.open(DATA, os.O_DIRECTORY)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)
        # Run schema migrations while no application process is running.
        from .store import initialize
        initialize()
    finally:
        stage.unlink(missing_ok=True)


if __name__ == "__main__":
    restore(sys.stdin.buffer)
