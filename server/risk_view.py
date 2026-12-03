import sqlite3
import time
from datetime import datetime,timedelta,timezone
from markupsafe import escape
from flask import Response, request, url_for

def install_risk(app,user,owner,data):
    @app.get('/admin/risk')
    def risk_page():
        if (user() or {}).get('id')!=owner: return '仅站长可查看',403
        def clock(t):
            return datetime.fromtimestamp(t,timezone(timedelta(hours=8))).strftime('%m-%d %H:%M')
        try:
            con=sqlite3.connect((data/'risk.sqlite3').as_uri()+'?mode=ro',uri=True)
            try:
                if request.args.get('detail')=='sensitive':
                    conditions=['ts>=?']
                    args=[int(time.time())-30*86400]
                    bucket=request.args.get('bucket',type=int)
                    source=request.args.get('source')
                    if source and bucket is not None and 0<=bucket<10**11:
                        conditions.extend(['source=?','ts>=?','ts<?'])
                        args.extend([source,bucket,bucket+600])
                    before=request.args.get('before',type=int)
                    if before is not None and 0<before<2**63:
                        conditions.append('rowid<?')
                        args.append(before)
                    hits=con.execute('select rowid,ts,source,method,path,bytes,preview from sensitive_hits where '
                                     +' and '.join(conditions)+' order by rowid desc limit 101',args).fetchall()
                    lines=[]
                    for _,ts,src,method,path,size,preview in hits[:100]:
                        moment=datetime.fromtimestamp(ts,timezone(timedelta(hours=8))).strftime('%Y-%m-%d %H:%M:%S')
                        cells=(moment,src,method,path,200,size if size is not None else '—')
                        if size==0 or method=='HEAD':
                            content='空正文'
                        elif preview is not None:
                            content='<details><summary>查看 HTML 正文</summary><pre>'+str(escape(preview))+'</pre></details>'
                        else:
                            content='未记录正文'
                        lines.append('<tr>'+''.join('<td>'+str(escape(v))+'</td>' for v in cells)+'<td>'+content+'</td></tr>')
                    more=''
                    if len(hits)>100:
                        href=url_for('risk_page',detail='sensitive',source=source,bucket=bucket,before=hits[99][0])
                        more='<p><a href="'+str(escape(href))+'">下一页</a></p>'
                    page=('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
                          '<title>敏感路径请求明细</title><style>body{margin:24px auto;padding:0 16px;max-width:1100px;font:15px/1.6 system-ui}section{overflow:auto}table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:8px;white-space:nowrap;border-bottom:1px solid #ddd}pre{white-space:pre-wrap;overflow-wrap:anywhere;min-width:18em;max-width:40em}</style>'
                          '<a href="/admin/risk">返回风险记录</a><h1>敏感路径请求明细</h1><p>北京时间 · 路径已解码，省略查询参数。响应字节数为 Nginx 记录的响应体大小。</p>'
                          '<section><table><tr><th>请求时间</th><th>匿名来源</th><th>方法</th><th>请求路径</th><th>响应</th><th>字节数</th><th>返回内容</th></tr>'
                          +(''.join(lines) or '<tr><td colspan="6">暂无可用请求明细</td></tr>')+'</table></section>'+more+'</html>')
                    return Response(page,headers={'Cache-Control':'no-store'})
                updated=con.execute("select v from meta where k='updated'").fetchone()
                rows=con.execute("""select bucket,source,kind,status,n from events
                    where bucket>=? and (kind!='网站登录失败' or n>=8) and (kind!='SSH 密码认证失败' or n>=5)
                    order by bucket desc,n desc limit 300""",(int(time.time())-30*86400,)).fetchall()
            finally: con.close()
        except sqlite3.Error: return '风险记录暂不可用',503
        body=''.join('<tr>'+''.join('<td>'+str(escape(v))+'</td>' for v in (clock(t),src,k,st,n))+'<td>'+('<a href="'+str(escape(url_for('risk_page',detail='sensitive',source=src,bucket=t)))+'">查看明细</a>' if k=='敏感配置探测' and st=='200' else '')+'</td></tr>'
                     for t,src,k,st,n in rows)
        html="""<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>风险记录</title>
        <style>body{font:15px/1.6 system-ui;color:#22332e;background:#f5f7f6;margin:0}main{max-width:1050px;margin:auto;padding:28px 18px}section{overflow:auto;background:white;border-radius:10px}table{width:100%;border-collapse:collapse;white-space:nowrap}th,td{padding:9px 14px;border-bottom:1px solid #ddd;text-align:left}th{background:#edf3ef}small{color:#52645c}a{color:#165b46}</style>
        <main><a href="/usage">返回维护统计</a><h1>风险记录</h1><a href="?detail=sensitive">全部敏感路径 200 请求</a><p>整台服务器 · 北京时间 · 最近 30 天，最多显示 300 组</p>
        <small>按来源与 10 分钟窗口汇总。网站登录失败同状态至少 8 次、SSH 密码失败至少 5 次才列出。HTTP 状态码表示请求响应，不能单独证明入侵成功。</small>
        <p>最近采集　"""+(clock(int(updated[0])) if updated else '首次采集中')+"""</p><section><table><thead><tr><th>窗口开始</th><th>匿名来源</th><th>匹配事件</th><th>响应</th><th>次数</th><th>详情</th></tr></thead><tbody>"""+(body or '<tr><td colspan="5">暂无匹配事件</td></tr>')+'</tbody></table></section></main></html>'
        return Response(html,headers={'Cache-Control':'no-store'})
