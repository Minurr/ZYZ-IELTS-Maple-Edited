"""Map a visitor IP to the network label shown in system settings."""
import json
import threading
import time
import urllib.request

_cache = {}
_lock = threading.Lock()
_MUNICIPALITIES = {"北京": "北京市", "上海": "上海市", "天津": "天津市", "重庆": "重庆市"}
_REGIONS = {
    "内蒙古": "内蒙古自治区",
    "广西": "广西壮族自治区",
    "西藏": "西藏自治区",
    "宁夏": "宁夏回族自治区",
    "新疆": "新疆维吾尔自治区",
    "香港": "香港",
    "澳门": "澳门",
    "台湾": "台湾",
}


def request_ip():
    from flask import request
    raw = request.headers.get("X-Forwarded-For") or request.headers.get("X-Real-IP") or request.remote_addr or ""
    return raw.split(",")[0].strip()[:64]


def describe_network(ip):
    return (province_of(ip) or "未知") + "-公域网"


def province_of(ip):
    parts = ip.split(".")
    if len(parts) != 4 or not all(part.isdigit() and 0 <= int(part) <= 255 for part in parts):
        return ""
    first = int(parts[0])
    if ip.startswith("127.") or ip.startswith("10.") or ip.startswith("192.168.") or (first == 172 and 16 <= int(parts[1]) <= 31):
        return ""
    now = time.time()
    with _lock:
        cached = _cache.get(ip)
        if cached and cached[0] > now:
            return cached[1]
    province = lookup(ip)
    with _lock:
        _cache[ip] = (now + (86400 if province else 60), province)
        if len(_cache) > 4000:
            _cache.clear()
            _cache[ip] = (now + (86400 if province else 60), province)
    return province


def lookup(ip):
    local = pacific(ip)
    if local:
        return local
    return ipapi(ip)


def pacific(ip):
    url = "https://whois.pconline.com.cn/ipJson.jsp?json=true&ip=" + ip
    try:
        with urllib.request.urlopen(url, timeout=3) as response:
            payload = json.loads(response.read().decode("gbk", "replace").strip() or "{}")
    except (OSError, ValueError, json.JSONDecodeError):
        return ""
    name = str(payload.get("pro") or "").strip()
    if name:
        return name
    addr = str(payload.get("addr") or "").strip()
    return addr.split()[0] if addr else ""


def ipapi(ip):
    url = "http://ip-api.com/json/" + ip + "?lang=zh-CN&fields=status,country,regionName"
    try:
        with urllib.request.urlopen(url, timeout=3) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except (OSError, ValueError, json.JSONDecodeError):
        return ""
    if payload.get("status") != "success":
        return ""
    if payload.get("country") not in ("中国", "China"):
        return str(payload.get("country") or "")
    name = str(payload.get("regionName") or "").strip()
    if not name:
        return "中国"
    if name in _MUNICIPALITIES:
        return _MUNICIPALITIES[name]
    if name in _REGIONS:
        return _REGIONS[name]
    if name.endswith(("省", "市", "区", "自治区")):
        return name
    return name + "省"


def install_network(app):
    from flask import jsonify

    @app.get("/api/network")
    def current_network():
        return jsonify(network=describe_network(request_ip()))
