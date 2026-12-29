import json, re, sys, html, urllib.request, urllib.parse, xml.etree.ElementTree as ET
from datetime import datetime, timezone, timedelta
from email.utils import parsedate_to_datetime
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor

SOURCES = {
    "CoinDesk": ("https://www.coindesk.com/arc/outboundfeeds/rss/", "coindesk.com"),
    "Cointelegraph": ("https://cointelegraph.com/rss", "cointelegraph.com"),
    "Federal Reserve": ("https://www.federalreserve.gov/feeds/press_monetary.xml", "federalreserve.gov"),
}
now = datetime.now(timezone.utc)
def iso(d): return d.astimezone(timezone.utc).isoformat()
def date(s):
    try: return datetime.fromisoformat(s.replace("Z", "+00:00")).astimezone(timezone.utc)
    except ValueError:
        try: return parsedate_to_datetime(s).astimezone(timezone.utc)
        except Exception: return None
def domain_ok(url, domain):
    p=urllib.parse.urlsplit(url)
    return p.scheme=="https" and (p.hostname==domain or (p.hostname or "").endswith("."+domain))
def fetch(item):
    name,(url,domain)=item
    try:
        req=urllib.request.Request(url, headers={"User-Agent":"MarketLab/3.0 RSS reader", "Accept":"application/rss+xml, application/xml, text/xml, */*"})
        with urllib.request.urlopen(req,timeout=15) as f:
            if not domain_ok(f.geturl(),domain): raise ValueError("unexpected redirect")
            data=f.read(3000001)
        if len(data)>3000000: raise ValueError("feed too large")
        root=ET.fromstring(data)
        if root.tag.rsplit("}",1)[-1] not in ("rss","feed","RDF"): raise ValueError("not a feed")
        entries=[]
        for node in root.iter():
            if node.tag.rsplit("}",1)[-1] not in ("item","entry"): continue
            fields={}
            for x in node:
                key=x.tag.rsplit("}",1)[-1]
                if key=="link": fields[key]=x.get("href") or x.text or ""
                else: fields[key]=x.text or ""
            title=re.sub(r"\s+"," ",html.unescape(fields.get("title",""))).strip()
            link=urllib.parse.urljoin(url,fields.get("link",""))
            published=date(fields.get("pubDate") or fields.get("published") or fields.get("updated") or "")
            if not title or not published or not domain_ok(link,domain): continue
            if not now-timedelta(days=3)<=published<=now+timedelta(minutes=5): continue
            entries.append(dict(source=name,title=title[:500],url=link,publishedAt=iso(published)))
        return name,entries,{"ok":True,"lastSuccessAt":iso(now),"count":len(entries)}
    except Exception as e:
        return name,[],{"ok":False,"error":str(e)[:180]}
def run():
    path=Path(sys.argv[1])/"news.json"
    try: old=json.loads(path.read_text())
    except (OSError,ValueError): old={}
    statuses={}; records={i["url"]:i for i in old.get("items",[]) if isinstance(i,dict) and "url" in i}
    with ThreadPoolExecutor(max_workers=3) as ex:
        for name,new,status in ex.map(fetch,SOURCES.items()):
            if not status["ok"]: status["lastSuccessAt"]=old.get("sources",{}).get(name,{}).get("lastSuccessAt")
            statuses[name]=status
            print(name, status)
            for item in new:
                item["firstSeenAt"]=records.get(item["url"],{}).get("firstSeenAt",iso(now))
                records[item["url"]]=item
    fresh=[i for i in records.values() if (d:=date(i.get("publishedAt",""))) and d>=now-timedelta(days=3)]
    fresh.sort(key=lambda i:i["publishedAt"], reverse=True)
    path.write_text(json.dumps({"schema":1,"checkedAt":iso(now),"sources":statuses,"items":fresh[:160]},ensure_ascii=False,indent=2)+"\n")
if __name__=="__main__": run()
