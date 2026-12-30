"""Deploy only Panel, retaining its LAN address, library and persistent SQLite volume.

python -B tools/deploy_sync.py check
python -B tools/deploy_sync.py release <token-from-check>
python -B tools/deploy_sync.py check --server-only
python -B tools/deploy_sync.py release <token-from-check> --server-only

The token covers both the live files and the staged release. Run check again
if any input changes. Neither command pulls images or removes Docker volumes.
The default release includes all PWA assets. The service worker is installed
last. Use --server-only to preserve all live browser files and sync/client.js.
"""

import argparse
import base64
import hashlib
import json
from pathlib import Path
import shlex
import subprocess

import publish_library

PROJECT = Path(__file__).resolve().parents[1]
WEB_FILES = ("icon-192.png", "icon-512.png", "icon-maskable.png",
             "manifest.webmanifest", "index.html", "sw.js")
SOURCES = {
    "compose.yaml": "deploy/compose.yaml",
    "default.conf": "deploy/default.conf",
    "sync/server.cjs": "sync/server.cjs",
    "sync/client.js": "sync/client.js",
    "sync/translation.cjs": "sync/translation.cjs",
    "sync/reviewed.cjs": "sync/reviewed.cjs",
    **{"public/" + name: "public/" + name for name in WEB_FILES},
}

REMOTE = publish_library.GUARDS + "\nweb_files=" + repr(["public/"+s for s in WEB_FILES]) + r"""
import base64, fcntl, time, urllib.request, urllib.error

request = json.load(sys.stdin)
os.chdir(root)
lock = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
node = 'node:24-alpine'
nginx = 'nginx:1.27-alpine'
compose = ['docker','compose','-p','panel-comics']
address = 'http://192.168.50.10:8731'
catalog = library/'index.json'
page = 'public/index.html'
api_files = ['sync/server.cjs','sync/client.js','sync/translation.cjs','sync/reviewed.cjs']
files = ['compose.yaml','default.conf',*api_files,*web_files]
preserved = {*web_files,api_files[1]} if request['server_only'] else set()
require(set(files)-preserved==set(request['files']), 'Unexpected release contents')
require(not any(os.path.lexists(root/n) for n in ('.env','compose.override.yaml','compose.override.yml')),
        'Review Compose overrides before deploying')
require(not os.path.lexists(root/'sync') or ((root/'sync').is_dir() and not (root/'sync').is_symlink()),
        'Unexpected sync directory')

def command(*args):
    return subprocess.check_output(args, text=True).strip()

def read(path):
    require(not path.is_symlink() and path.is_file(), 'Invalid file: '+path.name)
    return path.read_bytes()

def sha(data):
    return hashlib.sha256(data).hexdigest()

def write(path, data):
    path.parent.mkdir(parents=True,exist_ok=True)
    with path.open('xb') as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    require(read(path)==data, 'Write mismatch')

def replace(target, data):
    with tempfile.TemporaryDirectory(dir=root, prefix='.swap-') as tmp:
        src = Path(tmp)/'new'
        write(src,data)
        target.parent.mkdir(exist_ok=True)
        os.replace(src, target)

def snapshot():
    return {f:read(root/f) if os.path.lexists(root/f) else None for f in files}

def digests(items):
    return {f:sha(data) if data is not None else None for f,data in items.items()}

def inspect(kind, name):
    return json.loads(command('docker',kind,'inspect',name))[0]

def check_catalog():
    data = read(catalog)
    require(sha(data)==request['catalog'], 'Library differs from the local catalog')
    records = json.loads(data)
    require(isinstance(records,list) and records, 'Empty catalog')
    ids = set()
    for row in records:
        key,n = row['id'],row['pages']
        require(re.fullmatch('[a-z0-9][a-z0-9-]{0,80}',key) and key not in ids and
                type(n) is int and n>0 and isinstance(row['title'],str) and row['title'].strip(),
                'Invalid catalog record')
        ids.add(key)
        folder = library/key
        require(not folder.is_symlink() and folder.is_dir() and
                set(os.listdir(folder))=={'cover.jpg',*(str(i)+'.jpg' for i in range(1,n+1))},
                'Incomplete book: '+key)
    return data

def check_api_files(cid, base):
    for local, inside in [(catalog,'/library/index.json'),(base/api_files[0],'/app/server.cjs'),
                          (base/api_files[1],'/app/client.js'),(base/api_files[2],'/app/translation.cjs'),
                          (base/api_files[3],'/app/reviewed.cjs')]:
        require(command('docker','exec',cid,'sha256sum',inside).split()[0]==sha(read(local)),
                'Container mount mismatch: '+inside)

def retry(fn):
    for attempt in range(15):
        try:
            return fn()
        except (OSError,ValueError,subprocess.CalledProcessError):
            if attempt==14:
                raise
            time.sleep(1)

client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
def live_checks(html, sync):
    for url,expected in [('/',html),('/library/index.json',check_catalog())]:
        with client.open(address+url,timeout=5) as response:
            require(response.status==200 and response.read()==expected, 'HTTP mismatch: '+url)
            if sync and url=='/':
                require(response.headers.get('Cache-Control','') in ('no-store','no-cache'), 'Stale page risk')
            print(url,200,sha(expected),flush=True)
    if sync:
        req=urllib.request.Request(address+'/api/progress',data=b'{"changes":[]}',
            headers={'X-Panel':'1','Content-Type':'application/json','Origin':address})
        with client.open(req,timeout=5) as response:
            require(response.status==200 and isinstance(json.load(response),list)
                    and 'no-store' in response.headers.get('Cache-Control',''), 'API failed')
        print('POST /api/progress 200, no changes sent',flush=True)

def stage_test(stage):
    cfg=json.loads(command('docker','compose','-f',str(stage/'compose.yaml'),
                           '-p','panel-comics','config','--format','json'))
    require(set(cfg['services'])=={'web','progress'}, 'Unexpected services')
    web,api = cfg['services']['web'],cfg['services']['progress']
    require(web['image']==nginx and api['image']==node and not api.get('ports')
            and len(web['ports'])==1 and web['ports'][0]['host_ip']=='192.168.50.10'
            and web['ports'][0]['published']=='8731' and web['ports'][0]['target']==80,
            'Unexpected service bindings')
    require(set(api['networks'])=={'sync'} and 'sync' in web['networks']
            and cfg['networks']['sync']['internal'], 'Unexpected networking')
    require(api['environment']=={'HOST':'0.0.0.0','DB':'/data/progress.sqlite',
                                  'CATALOG':'/library/index.json'}, 'Unexpected API environment')
    require(all(v.get('read_only') for v in web['volumes']+api['volumes'] if v['type']=='bind'),
            'Writable bind mount')
    require(any(v['type']=='volume' and v['target']=='/data' and v['source']=='panel-progress'
                for v in api['volumes']), 'Unexpected data volume')
    # No published ports, no production volume. Exercise the real nginx and Node
    # images on a transient internal network before replacing any live files.
    network=command('docker','network','create','--internal','panel-'+stage.name.lstrip('.'))
    running=[]
    def run(alias,*args):
        cid=command('docker','run','--rm','--pull=never','-d','--network',network,
                    '--network-alias',alias,*args)
        running.append(cid)
        return cid
    def probe(js):
        command('docker','run','--pull=never','--rm','--network','container:'+web_id,
                '--read-only',node,'node','--input-type=module','-e',js)
    try:
        web_id=run('web','-v',str(stage/'public')+':/usr/share/nginx/html:ro',
                   '-v',str(stage/'default.conf')+':/etc/nginx/conf.d/default.conf:ro',nginx)
        command('docker','exec',web_id,'nginx','-t')
        probe('''
const r=await fetch("http://127.0.0.1/");
if(r.status!==200||!r.headers.get("content-type").includes("text/html")||
   r.headers.get("cache-control")!=="no-cache") throw Error("offline shelf");
for (const [url,cache,type] of [
  ['/index.html','no-cache','text/html'],
  ['/library/index.json','no-cache','application/json'],
  ['/sw.js','no-cache','javascript'],
  ['/manifest.webmanifest','no-cache','application/manifest+json'],
  ['/library/probe-1/12.jpg','no-store','image/jpeg']
]) {
  const res=await fetch("http://127.0.0.1"+url);
  if(res.status!==200||res.headers.get("cache-control")!==cache||
     !res.headers.get("content-type").includes(type)) throw Error("Bad headers "+url);
}
''')
        api_id=run('progress','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges',
                   '-e','HOST=0.0.0.0','-e','DB=:memory:','-e','CATALOG=/library/index.json',
                   '-v',str(library)+':/library:ro',
                   '-v',str(stage/api_files[0])+':/app/server.cjs:ro',
                   '-v',str(stage/api_files[1])+':/app/client.js:ro',
                   '-v',str(stage/api_files[2])+':/app/translation.cjs:ro',
                   '-v',str(stage/api_files[3])+':/app/reviewed.cjs:ro',node,'node','/app/server.cjs')
        check_api_files(api_id,stage)
        print('Node/SQLite',command('docker','exec',api_id,'node','-p',
              'process.version+" / "+process.versions.sqlite'),flush=True)
        probe('''
import http from "node:http";
function post(host,changes=[],origin="http://"+host) {
  return new Promise((resolve,reject)=>{
    const req=http.request({hostname:"127.0.0.1",path:"/api/progress",method:"POST",
      headers:{Host:host,Origin:origin,"Content-Type":"application/json","X-Panel":"1"}},res=>{
      let data=""; res.on("data",s=>data+=s);
      res.on("end",()=>resolve([res.statusCode,data,res.headers["cache-control"]]));
    });
    req.on("error",reject); req.end(JSON.stringify({changes}));
  });
}
const secure="panel.lan.example.com";
for(const [host,origin,status] of [
  [secure,"https://"+secure,200],
  [secure,"http://"+secure,403],
  [secure,"https://"+secure+".other",403],
  ["192.168.50.10:8731","https://"+secure,403]
]) {
  if((await post(host,[],origin))[0]!==status) throw Error("Unexpected origin result: "+origin);
}
for(const host of ["192.168.50.10:8731","panelhost.local:8731","panelhost:8731","invalid.local:8731","panelhost"]){
  const [status,data,cache]=await post(host);
  const allowed=host!=="invalid.local:8731" && host!=="panelhost";
  if(status!==(allowed?200:403)||!cache?.includes("no-store")||
      (allowed&&data!=="[]")) throw Error("Stage POST "+status+" "+host);
}
const [book]=await (await fetch("http://127.0.0.1/library/index.json")).json();
const page=Math.min(2,book.pages);
const [write]=await post("panelhost:8731",[[book.id,"page",page,0]]);
const [read,body]=await post("192.168.50.10:8731");
if(write!==200||read!==200||new Map(JSON.parse(body)).get(book.id)?.page[0]!==page)
  throw Error("Temporary database round trip failed");
''')
        print('Staging OK: shelf, catalog, PWA headers, HTTPS and HTTP origins, SQLite round trip',flush=True)
    finally:
        for cid in reversed(running):
            if cid in command('docker','ps','--no-trunc','-q','--filter','network='+network).split():
                command('docker','stop','-t','5',cid)
        command('docker','network','rm',network)

def recreate(service):
    subprocess.run([*compose,'up','-d','--pull','never','--no-deps','--force-recreate',service],
                   check=True)
    cid=command(*compose,'ps','-q',service)
    require(cid and inspect('container',cid)['State']['Running'], 'Service failed: '+service)
    return cid

def verify_progress(cid):
    check_api_files(cid,root)
    info=inspect('container',cid)
    require(not info['HostConfig']['PortBindings'] and
            set(info['NetworkSettings']['Networks'])=={'panel-comics_sync'} and
            inspect('network','panel-comics_sync')['Internal'], 'API is not private')
    require(any(m['Type']=='volume' and m['Name']=='panel-comics_panel-progress'
                and m['Destination']=='/data' and m['RW'] for m in info['Mounts']),
            'Progress volume missing')
    command('docker','exec',cid,'node','--input-type=module','-e','''
const r=await fetch("http://127.0.0.1:8787/api/progress",{
  method:"POST",headers:{"X-Panel":"1","Content-Type":"application/json"},body:'{"changes":[]}'});
if(r.status!==200||!Array.isArray(await r.json()))throw Error("API unavailable");
''')

def deploy():
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    require(snapshot()==before,'Live files changed during staging')
    check_catalog()
    backup=Path(tempfile.mkdtemp(prefix='.sync-backup-',dir=root))
    for name,data in before.items():
        if data is not None:
            write(backup/name,data)
    print('Verified backup outside public:',backup.name,flush=True)
    installed=[]
    api_started=web_started=False
    try:
        for name in [*api_files,'default.conf','compose.yaml']:
            if before[name]!=desired[name]:
                replace(root/name,desired[name])
                installed.append(name)
        # A file bind refers to the old inode after os.replace. Recreate both
        # consumers instead of reloading a process with stale mounted files.
        api_started=any(name in installed for name in [*api_files,'compose.yaml'])
        api_id=recreate('progress') if api_started else command(*compose,'ps','-q','progress')
        retry(lambda:verify_progress(api_id))
        check_catalog()
        web_started=any(name in installed for name in ['default.conf','compose.yaml'])
        web_id=recreate('web') if web_started else command(*compose,'ps','-q','web')
        command('docker','exec',web_id,'nginx','-t')
        retry(lambda:live_checks(before[page],True))
        for name in web_files:
            if before[name]!=desired[name]:
                require(snapshot()[name]==before[name], 'Concurrent change: '+name)
                replace(root/name,desired[name])
                installed.append(name)
            if desired[name] is not None:
                url='/'+name.split('/',1)[1]
                with client.open(address+url,timeout=5) as response:
                    require(response.status==200 and response.read()==desired[name],'Asset mismatch: '+name)
                    print('Verified',url,sha(desired[name]),flush=True)
        require(snapshot()==desired, 'Release mismatch')
        live_checks(desired[page],True)
        print('Panel sync deployment verified')
    except BaseException:
        print('Restoring previous Panel files; the SQLite volume is retained',flush=True)
        if api_started and not was_sync:
            subprocess.run([*compose,'stop','progress'],check=False)
        for name in reversed(installed):
            require(read(root/name)==desired[name],'Concurrent edit; refusing to overwrite '+name)
            if before[name] is None:
                target=backup/'failed'/name
                target.parent.mkdir(parents=True,exist_ok=True)
                os.replace(root/name,target)
            else:
                replace(root/name,read(backup/name))
        if api_started and was_sync:
            recreate('progress')
        if web_started:
            recreate('web')
        retry(lambda:live_checks(before[page],was_sync))
        raise

require('node@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f'
        in inspect('image',node)['RepoDigests'],'Unexpected cached Node image')
require(inspect('image',nginx)['Id']==container['Image'], 'Nginx tag changed')
before=snapshot()
desired={k:base64.b64decode(v,validate=True) for k,v in request['files'].items()}
was_sync=before['default.conf'] is not None
require(all((before[k] is not None)==was_sync for k in api_files[:2]), 'Incomplete previous configuration')
require(was_sync or all(before[k] is None for k in api_files[2:]), 'Unexpected translation module')
if not was_sync:
    require(sha(before['compose.yaml'])=='3089ba85fa4e13ea60384d28d8799abec5ec00a51a256328108b581a4ce0e0ea',
            'Unexpected original Compose configuration')
services=set(command(*compose,'config','--services').splitlines())
require(services==({'web','progress'} if was_sync else {'web'}),'Unexpected Panel services')
check_catalog()
require(digests(desired)==request['sha'],'Corrupt release payload')
for key in preserved:
    require(before[key] is not None or key in web_files and key!=page, 'Missing live file: '+key)
    desired[key]=before[key]
token=sha(json.dumps([digests(before),digests(desired),request['catalog']],sort_keys=True).encode())
print('Current files:',digests(before),flush=True)
print('Staged files:',digests(desired),flush=True)
if request['release']:
    require(request['release']==token,'Stale release token')
live_checks(before[page],was_sync)
with tempfile.TemporaryDirectory(dir=root,prefix='.sync-check-') as tmp:
    stage=Path(tmp)
    for name,data in desired.items():
        if data is not None:
            write(stage/name,data)
    write(stage/'public/library/index.json',check_catalog())
    write(stage/'public/library/probe-1/12.jpg',b'header check only')
    if desired['public/sw.js'] is None:
        write(stage/'public/sw.js',b'// header check only')
    if desired['public/manifest.webmanifest'] is None:
        write(stage/'public/manifest.webmanifest',b'{}')
    stage_test(stage)
require(snapshot()==before, 'Site changed during validation')
check_catalog()
if request['release']:
    deploy()
else:
    print('Check only. Release token:',token)
"""


def read(name):
    path = PROJECT / name
    if path.resolve(strict=True) != path:
        raise ValueError(f"Unexpected link: {name}")
    return path.read_bytes()


def main():
    cli = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    modes = cli.add_subparsers(dest="action", required=True)
    check = modes.add_parser("check")
    release = modes.add_parser("release")
    release.add_argument("token")
    for mode in (check, release):
        mode.add_argument("--server-only", action="store_true", help="Keep live HTML and sync/client.js")
    args = cli.parse_args()
    files = {target: read(path) for target, path in SOURCES.items()
             if not (args.server_only and (target.startswith("public/") or target=="sync/client.js"))}
    if not args.server_only and not all(token in files["public/index.html"] for token in (b"PanelSync.start", b"editionActions")):
        cli.error("Rebuild the HTML with progress sync and edition actions before deploying")
    payload = {
        "files": {name: base64.b64encode(data).decode("ascii") for name, data in files.items()},
        "sha": {name: hashlib.sha256(data).hexdigest() for name, data in files.items()},
        "catalog": hashlib.sha256(read(".panel-stage/library/index.json")).hexdigest(),
        "release": getattr(args, "token", None),
        "server_only": args.server_only,
    }
    if args.action == "release" and not args.token:
        cli.error("Use a nonempty release token from check")
    ssh = [*publish_library.SSH, "python3 -B -u -c " + shlex.quote(REMOTE)]
    ssh.insert(1, "-4")
    result = subprocess.run(ssh, input=json.dumps(payload).encode())
    if result.returncode:
        raise SystemExit(result.returncode)


if __name__ == "__main__":
    main()
