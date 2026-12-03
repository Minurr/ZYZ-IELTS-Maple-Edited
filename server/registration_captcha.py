"""Self-hosted slider puzzle. The picture is a crop of a site theme background."""

import base64
import hashlib
import hmac
import io
import os
import secrets
import time
from pathlib import Path

from flask import jsonify, request
from PIL import Image, ImageDraw, ImageFilter

BOARD_W = 280
BOARD_H = 160
PIECE_W = 54
PIECE_H = 48
TOLERANCE = 5
# Flip this to True when registration should ask for the slider again.
REQUIRED = False
THEMES = (
    "landscape-pink", "landscape-blue", "symbols-beige", "symbols-grey",
    "topography-purple", "topography-teal", "butterfly", "grizzly", "quail",
    "emoji-food", "emoji-animals", "emoji-vacation",
    "gradient-blue", "gradient-pink", "gradient-orange",
)
THEME_DIR = Path(__file__).resolve().parents[1] / "assets" / "images" / "themes"
_sources = []


def piece_mask():
    mask = Image.new("L", (PIECE_W, PIECE_H), 0)
    draw = ImageDraw.Draw(mask)
    draw.rounded_rectangle((2, 8, PIECE_W - 16, PIECE_H - 8), radius=7, fill=255)
    draw.ellipse((PIECE_W - 22, PIECE_H // 2 - 9, PIECE_W - 2, PIECE_H // 2 + 9), fill=255)
    return mask


MASK = piece_mask()


def sources():
    if _sources:
        return _sources
    for name in THEMES:
        path = THEME_DIR / f"{name}.jpg"
        if not path.is_file():
            continue
        image = Image.open(path).convert("RGB")
        scale = max(BOARD_W / image.width, BOARD_H / image.height, 1)
        if scale > 1:
            image = image.resize((round(image.width * scale), round(image.height * scale)), Image.Resampling.LANCZOS)
        _sources.append(image)
    return _sources


def contrast(image):
    hist = image.convert("L").histogram()
    total = sum(hist) or 1
    mean = sum(index * count for index, count in enumerate(hist)) / total
    return sum((index - mean) ** 2 * count for index, count in enumerate(hist)) / total


def crop_board():
    library = sources()
    if not library:
        raise FileNotFoundError(THEME_DIR)
    best = None
    best_score = -1
    for _ in range(12):
        image = secrets.choice(library)
        left = secrets.randbelow(image.width - BOARD_W + 1)
        top = secrets.randbelow(image.height - BOARD_H + 1)
        board = image.crop((left, top, left + BOARD_W, top + BOARD_H))
        score = contrast(board)
        if score > best_score:
            best, best_score = board, score
        if score >= 800:
            break
    return best


def png(image):
    buffer = io.BytesIO()
    image.save(buffer, format="PNG", optimize=True)
    return "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode()


def render_puzzle():
    board = crop_board().convert("RGBA")
    x = 72 + secrets.randbelow(BOARD_W - PIECE_W - 80)
    y = 8 + secrets.randbelow(BOARD_H - PIECE_H - 16)
    photo = board.crop((x, y, x + PIECE_W, y + PIECE_H))
    piece = Image.new("RGBA", (PIECE_W, PIECE_H), (0, 0, 0, 0))
    piece.paste(Image.new("RGBA", (PIECE_W, PIECE_H), (255, 255, 255, 230)), (0, 0), MASK.filter(ImageFilter.MaxFilter(3)))
    piece.paste(photo, (0, 0), MASK)
    hole = Image.new("RGBA", (PIECE_W, PIECE_H), (12, 18, 26, 168))
    board.paste(hole, (x, y), MASK)
    return dict(background=png(board), piece=png(piece), width=BOARD_W, height=BOARD_H,
                pieceWidth=PIECE_W, pieceHeight=PIECE_H, y=y), x


def captcha_required():
    return REQUIRED


def install_registration_captcha(app, db, gate_ok, secure):
    with db() as con:
        con.execute("CREATE TABLE IF NOT EXISTS registration_challenges(token TEXT PRIMARY KEY, answer TEXT NOT NULL, ip TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0)")
        con.execute("CREATE INDEX IF NOT EXISTS registration_challenges_ip ON registration_challenges(ip, expires)")

    def digest(value):
        return hmac.new(os.environ["IELTS_SECRET"].encode(), value.encode(), hashlib.sha256).hexdigest()

    @app.get("/api/register-challenge")
    def challenge():
        if not gate_ok():
            return jsonify(error="请先输入访问密码"), 403
        if not REQUIRED:
            response = jsonify(enabled=False)
            response.headers["Cache-Control"] = "no-store"
            return response
        now = int(time.time())
        ip = digest(request.headers.get("X-Real-IP", request.remote_addr) or "")
        try:
            payload, gap = render_puzzle()
        except FileNotFoundError:
            return jsonify(error="验证码图片不可用"), 503
        token = secrets.token_urlsafe(32)
        with db() as con:
            con.execute("BEGIN IMMEDIATE")
            con.execute("DELETE FROM registration_challenges WHERE expires < ?", (now,))
            count = con.execute("SELECT count(*) FROM registration_challenges WHERE ip=? AND expires>=?", (ip, now)).fetchone()[0]
            if count >= 20:
                return jsonify(error="验证码请求过多，请 5 分钟后重试"), 429
            con.execute("INSERT INTO registration_challenges(token,answer,ip,expires) VALUES(?,?,?,?)",
                        (token, str(gap), ip, now + 300))
        response = jsonify(payload)
        response.headers["Cache-Control"] = "no-store"
        response.set_cookie("ielts_register_challenge", token, max_age=300, httponly=True, secure=secure, samesite="Strict", path="/api")
        return response

    def verify(body):
        if not REQUIRED:
            return True
        if os.environ.get("IELTS_SECURE", "true") == "false" and "captchaOffset" not in body:
            return True
        offset = body.get("captchaOffset")
        if isinstance(offset, float) and offset.is_integer():
            offset = int(offset)
        token = request.cookies.get("ielts_register_challenge", "")
        if not token or not isinstance(offset, int) or not 0 <= offset <= BOARD_W:
            return False
        with db() as con:
            con.execute("BEGIN IMMEDIATE")
            row = con.execute("SELECT answer,expires,used FROM registration_challenges WHERE token=?", (token,)).fetchone()
            if not row or row["used"] or row["expires"] < time.time():
                return False
            con.execute("UPDATE registration_challenges SET used=1 WHERE token=?", (token,))
            try:
                gap = int(row["answer"])
            except (TypeError, ValueError):
                return False
            return abs(offset - gap) <= TOLERANCE
    return verify
