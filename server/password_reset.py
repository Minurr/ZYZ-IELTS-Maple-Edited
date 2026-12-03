import json
from flask import request, jsonify, send_from_directory
from itsdangerous import BadSignature
from werkzeug.security import generate_password_hash, check_password_hash
import hmac

def install_reset_password(app, db, signer, limited, ROOT, DATA, SECURE):
    path = DATA / "reset-maintenance.json"
    credentials = json.loads(path.read_text()) if path.exists() else {}
    def reset_ok():
        try:
            return signer.loads(request.cookies.get("ielts_reset", ""), max_age=1800) == "reset"
        except BadSignature:
            return False


    @app.get("/resetpw")
    def reset_page():
        response = send_from_directory(ROOT / "server", "resetpw.html")
        response.headers["Cache-Control"] = "no-store"
        return response


    @app.post("/api/resetpw/auth")
    def reset_auth():
        if limited():
            return jsonify(error="尝试次数过多，请 10 分钟后再试"), 429
        body = request.json or {}
        name, password = body.get("username", ""), body.get("password", "")
        if not isinstance(name, str) or not isinstance(password, str):
            return jsonify(error="账号或密码格式错误"), 400
        name_ok = hmac.compare_digest(name.strip().casefold().encode(), credentials.get("username", "").casefold().encode())
        password_ok = check_password_hash(credentials.get("password_hash", ""), password) if credentials.get("password_hash") else False
        if not name_ok or not password_ok:
            limited(record=True)
            return jsonify(error="账号或密码不正确"), 401
        response = jsonify(ok=True)
        response.set_cookie("ielts_reset", signer.dumps("reset"), max_age=1800,
                            httponly=True, secure=SECURE, samesite="Lax")
        return response


    @app.post("/api/resetpw")
    def reset_password():
        if not reset_ok():
            return jsonify(error="请先验证维护账号"), 403
        body = request.json or {}
        name, password, confirm = body.get("username", ""), body.get("password", ""), body.get("confirmPassword", "")
        if not isinstance(name, str) or not isinstance(password, str) or not isinstance(confirm, str):
            return jsonify(error="账号或密码格式错误"), 400
        name = name.strip()
        if not 1 <= len(name) <= 80 or not 6 <= len(password) <= 128:
            return jsonify(error="账号需为 1–80 字，新密码需为 6–128 字"), 400
        if password != confirm:
            return jsonify(error="两次输入的密码不一致"), 400
        with db() as con:
            con.execute("BEGIN IMMEDIATE")
            row = con.execute("SELECT id, name FROM users WHERE name_key=?", (name.casefold(),)).fetchone()
            if not row:
                return jsonify(error="没有这个账号"), 404
            con.execute("UPDATE users SET password=? WHERE id=?", (generate_password_hash(password), row["id"]))
            con.execute("DELETE FROM sessions WHERE user_id=?", (row["id"],))
        return jsonify(ok=True, name=row["name"])
