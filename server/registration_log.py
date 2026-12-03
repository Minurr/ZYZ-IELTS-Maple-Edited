"""Registration audit for the teacher admin page.

MAC addresses are not available: a browser never sends the client MAC to a
remote server, and neither the account database nor nginx recorded one.
"""
import re
import time
from datetime import datetime, timedelta, timezone
from flask import jsonify, request, send_from_directory

TZ = timezone(timedelta(hours=8))


def ensure_registration_log(db):
    with db() as con:
        con.execute(
            "CREATE TABLE IF NOT EXISTS registration_log("
            "id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, username TEXT, "
            "ip TEXT NOT NULL DEFAULT '', mac TEXT NOT NULL DEFAULT '', "
            "user_agent TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, source TEXT NOT NULL)"
        )
        con.execute("CREATE UNIQUE INDEX IF NOT EXISTS registration_log_user ON registration_log(user_id) WHERE user_id IS NOT NULL")
        con.execute("CREATE UNIQUE INDEX IF NOT EXISTS registration_log_event ON registration_log(ip, created, source)")


def client_ip():
    return (request.headers.get("X-Real-IP") or request.remote_addr or "")[:64]


def record_registration(con, user_id, username):
    con.execute(
        "INSERT OR IGNORE INTO registration_log(user_id,username,ip,mac,user_agent,created,source) "
        "VALUES(?,?,?,'',?,?,?)",
        (user_id, username, client_ip(), (request.headers.get("User-Agent") or "")[:300],
         int(time.time()), "live"),
    )


def install_registration_log(app, db, is_admin, server_dir):
    ensure_registration_log(db)

    @app.get("/admin/reglog")
    def registration_log_page():
        if not is_admin():
            return "仅授权教师可以访问此页面。", 403
        return send_from_directory(server_dir, "admin_reglog.html")

    @app.get("/api/admin/reglog")
    def registration_log_api():
        if not is_admin():
            return jsonify(error="仅管理员可以查看"), 403
        with db() as con:
            logged = con.execute(
                "SELECT l.user_id,l.username,l.ip,l.mac,l.user_agent,l.created,l.source,"
                "u.name AS account_name,p.school_name,p.grade,p.class_name "
                "FROM registration_log l LEFT JOIN users u ON u.id=l.user_id "
                "LEFT JOIN profiles p ON p.user_id=l.user_id ORDER BY l.created DESC"
            ).fetchall()
            missing = con.execute(
                "SELECT u.id,u.name,u.created,p.school_name,p.grade,p.class_name "
                "FROM users u LEFT JOIN registration_log l ON l.user_id=u.id "
                "LEFT JOIN profiles p ON p.user_id=u.id WHERE l.id IS NULL ORDER BY u.created DESC"
            ).fetchall()
        items = [_row(row) for row in logged]
        items.extend({
            "username": row["name"], "ip": "", "mac": "", "userAgent": "",
            "created": created_of(row["created"]), "source": "account",
            "school": _school(row), "matched": False,
        } for row in missing)
        items.sort(key=lambda item: created_of(item["created"]), reverse=True)
        return jsonify(items=items, macAvailable=False)


def created_of(value):
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def _school(row):
    parts = [row["school_name"] or "", row["grade"] or "", row["class_name"] or ""]
    return " ".join(part for part in parts if part).strip()


def _row(row):
    return {
        "username": row["account_name"] or row["username"] or "",
        "ip": row["ip"] or "",
        "mac": row["mac"] or "",
        "userAgent": row["user_agent"] or "",
        "created": created_of(row["created"]),
        "source": row["source"],
        "school": _school(row),
        "matched": bool(row["user_id"]),
    }


LOG_LINE = re.compile(
    r'^(\S+) \S+ \S+ \[(\d{2}/\w{3}/\d{4}:\d{2}:\d{2}:\d{2}) ([+-]\d{4})\] '
    r'"POST /api/register HTTP/[^"]+" (\d{3}) \S+ "[^"]*" "([^"]*)"'
)


def parse_register_hits(text):
    hits = []
    for line in text.splitlines():
        match = LOG_LINE.match(line)
        if not match or match.group(4) != "200":
            continue
        stamp = datetime.strptime(match.group(2), "%d/%b/%Y:%H:%M:%S")
        offset = match.group(3)
        sign = 1 if offset.startswith("+") else -1
        hours, minutes = int(offset[1:3]), int(offset[3:5])
        stamp = stamp.replace(tzinfo=timezone(sign * timedelta(hours=hours, minutes=minutes)))
        hits.append((int(stamp.timestamp()), match.group(1)[:64], match.group(5)[:300]))
    return hits
