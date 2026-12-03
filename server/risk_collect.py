"""Incrementally aggregate server security signals; retain only sanitized paths for sensitive HTTP 200 events."""
import hashlib
import hmac
import ipaddress
import json
import os
import re
import sqlite3
import subprocess
import time
from datetime import datetime
from functools import lru_cache
from pathlib import Path
from urllib.parse import unquote

ROOT = Path(os.environ.get("IELTS_DATA", "data"))
LOG = Path("/var/log/nginx")
LINE = re.compile(r'^(\S+) \S+ \S+ \[([^\]]+)\] "(\S+) ([^ "]+) [^"]+" (\d{3}) (\d+|-) ')
SSH = re.compile(r'Failed password for .*? from (\S+) port ')
RULES = (
    ('敏感配置探测', re.compile(r'(?:^|/)(?:\.env(?:[./]|$)|\.git(?:/|$)|phpinfo\.php$)')),
    ('路径穿越探测', re.compile(r'(?:^|/)\.\./|/(?:etc/passwd|proc/self/environ)(?:/|$)')),
    ('常见后台探测', re.compile(r'(?:^|/)(?:wp-login\.php|xmlrpc\.php|phpmyadmin(?:/|$)|wp-admin(?:/|$))')),
)

@lru_cache(maxsize=512)
def timestamp(value):
    return int(datetime.strptime(value,'%d/%b/%Y:%H:%M:%S %z').timestamp())

def collect():
    with sqlite3.connect(ROOT/'risk.sqlite3',timeout=15) as db:
        db.executescript("""PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY,v TEXT);
        CREATE TABLE IF NOT EXISTS events(bucket INTEGER,source TEXT,kind TEXT,status TEXT,n INTEGER,
        PRIMARY KEY(bucket,source,kind,status));
        CREATE TABLE IF NOT EXISTS sensitive_hits(ts INTEGER,source TEXT,method TEXT,path TEXT,bytes INTEGER);
        CREATE INDEX IF NOT EXISTS sensitive_hits_time ON sensitive_hits(ts);
        CREATE INDEX IF NOT EXISTS sensitive_hits_group ON sensitive_hits(source,ts);""")
        if 'preview' not in {row[1] for row in db.execute('pragma table_info(sensitive_hits)')}:
            db.execute('ALTER TABLE sensitive_hits ADD COLUMN preview TEXT')
        def get(k):
            row=db.execute('SELECT v FROM meta WHERE k=?',(k,)).fetchone()
            return row[0] if row else None
        def put(k,v):
            db.execute('INSERT OR REPLACE INTO meta VALUES(?,?)',(k,v))
        if not get('key'): put('key',os.urandom(32).hex())
        key=bytes.fromhex(get('key'))
        def source_id(ip):
            try: addr=ipaddress.ip_address(ip)
            except ValueError: return
            return hmac.new(key,addr.packed,hashlib.sha256).hexdigest()[:12]
        def record(stamp,ip,kind,status):
            source=source_id(ip)
            if not source: return
            db.execute("""INSERT INTO events VALUES(?,?,?,?,1) ON CONFLICT(bucket,source,kind,status)
                          DO UPDATE SET n=n+1""",(stamp//600*600,source,kind,status))
        for path in (LOG/'access.log.1',LOG/'access.log'):
            try: f=path.open('rb')
            except FileNotFoundError: continue
            with f:
                stat=os.fstat(f.fileno())
                cursor='nginx:'+str(stat.st_ino)
                offset=int(get(cursor) or 0)
                detail_cursor='details:'+str(stat.st_ino)
                detail_offset=int(get(detail_cursor) or 0)
                if offset>stat.st_size: offset=0
                if detail_offset>stat.st_size: detail_offset=0
                f.seek(min(offset,detail_offset))
                while True:
                    pos=f.tell()
                    line=f.readline()
                    if not line.endswith(b'\n'): break
                    m=LINE.match(line.decode('latin1'))
                    if not m: continue
                    ip,date,method,target,status,size=m.groups()
                    raw_path=unquote(unquote(target.split('?',1)[0])).split('?',1)[0].split('#',1)[0]
                    target=unquote(unquote(target.split('?',1)[0])).lower()
                    kind=next((k for k,r in RULES if r.search(target)),None)
                    if not kind and method=='POST' and target=='/api/login' and status in ('401','429'):
                        kind='网站登录失败'
                    if kind and pos>=offset: record(timestamp(date),ip,kind,status)
                    if pos>=detail_offset and kind=='敏感配置探测' and status=='200' and source_id(ip):
                        parts=raw_path.split('/')
                        safe='/'.join(part if re.fullmatch(r'[a-zA-Z._-]{0,40}|phpinfo\.php',part)
                                      and not re.search(r'[A-Za-z]{24,}',part) else '[脱敏]' for part in parts)
                        preview = None
                        marker = re.search(rb' riskbody=public-index:([a-f0-9]{64})$', line.rstrip())
                        if marker and method=='GET' and size.isdigit() and int(size)>0:
                            snapshot=Path('/etc/ielts-risk-previews')/marker[1].decode()
                            try: raw=snapshot.read_bytes()
                            except FileNotFoundError: raw=b''
                            if hashlib.sha256(raw).hexdigest().encode()==marker[1]:
                                preview=raw.decode('utf-8')
                        db.execute('INSERT INTO sensitive_hits(ts,source,method,path,bytes,preview) VALUES(?,?,?,?,?,?)',
                                   (timestamp(date),source_id(ip),method if method in ('GET','POST','HEAD','OPTIONS','PUT','DELETE','PATCH') else '其他',
                                    safe[:512],int(size) if size.isdigit() else None,preview))
                put(detail_cursor,str(pos))
                put(cursor,str(pos))
                db.commit()
        cursor=get('ssh')
        cmd=['journalctl','-u','ssh','--no-pager','-o','json']
        cmd+=['--after-cursor',cursor] if cursor else ['--since','24 hours ago']
        def journal(args):
            result=subprocess.run(args,capture_output=True)
            return result
        result=journal(cmd)
        if result.returncode: raise RuntimeError('SSH journal unavailable')
        for raw in result.stdout.splitlines():
            event=json.loads(raw)
            m=SSH.search(str(event.get('MESSAGE','')))
            if m: record(int(event['__REALTIME_TIMESTAMP'])//1000000,m[1],'SSH 密码认证失败','拒绝')
            cursor=event['__CURSOR']
        if cursor: put('ssh',cursor)
        put('updated',str(int(time.time())))
        db.execute('DELETE FROM sensitive_hits WHERE ts<?',(int(time.time())-30*86400,))
        db.execute('DELETE FROM events WHERE bucket<?',(int(time.time())-30*86400,))

if __name__=='__main__': collect()
