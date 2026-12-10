"""
Copy the live website camera.4chra.com (Cloudflare Pages project camera-4chra) into site/public/.
The site was deployed by direct upload, so its files lived only on Cloudflare; this keeps a copy
in GitHub. It starts from the pages and follows every same-site file they use (scripts, styles,
fonts, icons, the service worker's file list), skipping the dynamic /api routes.
Design & Development Hemn A.Muhammad
"""
import os, re, sys, urllib.request, urllib.parse, hashlib, json

SITE = "https://camera.4chra.com"
OUT = sys.argv[1] if len(sys.argv) > 1 else "site/public"
START = ["/", "/index.html", "/admin", "/admin.html", "/sw.js", "/manifest.webmanifest", "/cameras.json",
         "/robots.txt", "/_headers", "/_redirects", "/offline.html", "/privacy.html"]
SKIP = ("/api/", "/admin/cameras", "/cdn-cgi/")
TEXT = (".html", ".js", ".css", ".json", ".webmanifest", ".txt", ".svg", ".xml")

def get(path):
    req = urllib.request.Request(SITE + path, headers={"User-Agent": "TCK site backup (GitHub Actions)"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, r.headers.get("Content-Type", ""), r.read()
    except urllib.error.HTTPError as e:
        return e.code, "", b""

def refs(path, body):
    s = body.decode("utf-8", "replace")
    found = set()
    for m in re.finditer(r'''(?:src|href|content)\s*=\s*["']([^"'#]+)["']''', s): found.add(m.group(1))
    for m in re.finditer(r'''url\(\s*["']?([^"')]+)["']?\s*\)''', s): found.add(m.group(1))
    for m in re.finditer(r'''["'`](\.?/?[A-Za-z0-9_\-./]+\.(?:js|css|png|jpe?g|svg|ico|webp|woff2?|ttf|json|webmanifest|wav|mp3|html))(?:\?[^"'`]*)?["'`]''', s): found.add(m.group(1))
    out = set()
    for f in found:
        u = urllib.parse.urlparse(urllib.parse.urljoin(SITE + path, f))
        if u.netloc and u.netloc != urllib.parse.urlparse(SITE).netloc: continue
        p = u.path or "/"
        if p.startswith(SKIP) or "${" in p: continue
        if not re.search(r"\.(js|css|png|jpe?g|svg|ico|webp|woff2?|ttf|json|webmanifest|wav|mp3|html|txt)$", p): continue
        out.add(p)
    return out

seen, queue, saved = set(), list(START), []
home = get("/")[2]          # Pages answers unknown paths with the home page: those are not files
while queue:
    p = queue.pop(0)
    if p in seen: continue
    seen.add(p)
    code, ctype, body = get(p)
    if code != 200 or not body: continue
    if p not in ("/", "/index.html") and body == home: continue
    name = p.lstrip("/") or "index.html"
    if name.endswith("/"): name += "index.html"
    if "." not in os.path.basename(name): name += ".html" if "html" in ctype else ""
    if any(n == name for n, _, _ in saved): continue       # "/admin" and "/admin.html" are the same file
    dst = os.path.join(OUT, name)
    os.makedirs(os.path.dirname(dst) or ".", exist_ok=True)
    with open(dst, "wb") as f: f.write(body)
    saved.append((name, len(body), hashlib.sha256(body).hexdigest()[:12]))
    if name.endswith(TEXT) or "text" in ctype or "javascript" in ctype or "json" in ctype:
        for r in sorted(refs(p, body)):
            if r not in seen: queue.append(r)
saved.sort()
with open(os.path.join(os.path.dirname(OUT.rstrip("/")) or ".", "FILES.txt"), "w") as f:
    for n, size, h in saved: f.write(f"{n}\t{size}\t{h}\n")
print(f"saved {len(saved)} files")
for n, size, h in saved: print(f"  {n} ({size} bytes)")
