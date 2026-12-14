import os, re, struct, sys, json
root = sys.argv[1]; out = {}
for dp, _, files in os.walk(root):
    for fn in files:
        if not fn.endswith('.sds'): continue
        p = os.path.join(dp, fn)
        try:
            with open(p, 'rb') as f:
                h = f.read(0x20)
                if h[:4] != b'SDS\0': continue
                xo = struct.unpack_from('<I', h, 0x18)[0]
                f.seek(xo); x = f.read().decode('utf-8', 'replace')
        except Exception as e:
            print('skip', p, e, file=sys.stderr); continue
        rel = os.path.relpath(p, root)
        for t, n in re.findall(r'<TypeName>([^<]+)</TypeName>\s*<SourceDataDescription>([^<]*)', x):
            if t == 'Animation2': out.setdefault(n, set()).add(rel)
json.dump({k: sorted(v) for k, v in out.items()}, open(sys.argv[2], 'w'), indent=0)
print(len(out), 'animation clips')
