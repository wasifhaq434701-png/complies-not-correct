"""Shrink the GLBs: store normals as normalized int8 (KHR_mesh_quantization), which three.js reads natively.

Run after make_assets.py:  python3 assets/src/pack_normals.py assets/models/*.glb
Positions stay float32 because scene.js uses the raw geometry (quantized positions need a node transform).
"""
import json
import struct
import sys

import numpy as np


def pack(path):
    b = open(path, 'rb').read()
    n = struct.unpack('<I', b[12:16])[0]
    j = json.loads(b[20:20 + n])
    bo = 20 + n
    bin_len = struct.unpack('<I', b[bo:bo + 4])[0]
    bin_ = b[bo + 8:bo + 8 + bin_len]
    if 'KHR_mesh_quantization' in j.get('extensionsUsed', []):
        print(path, 'already packed'); return
    normals = {p['attributes']['NORMAL'] for m in j['meshes'] for p in m['primitives'] if 'NORMAL' in p['attributes']}
    keep = sorted({a['bufferView'] for i, a in enumerate(j['accessors']) if i not in normals and 'bufferView' in a})
    out, views, remap = bytearray(), [], {}

    def add(data, view):
        while len(out) % 4: out.append(0)
        view = dict(view, byteOffset=len(out), byteLength=len(data)); view.pop('buffer', None); view['buffer'] = 0
        out.extend(data); views.append(view); return len(views) - 1

    for v in keep:
        bv = j['bufferViews'][v]
        o = bv.get('byteOffset', 0)
        remap[v] = add(bin_[o:o + bv['byteLength']], {k: bv[k] for k in ('byteStride', 'target') if k in bv})
    for i, a in enumerate(j['accessors']):
        if i in normals:
            bv = j['bufferViews'][a['bufferView']]
            stride = bv.get('byteStride', 12)
            o = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
            raw = np.frombuffer(bin_, np.uint8, a['count'] * stride, o).reshape(a['count'], stride)[:, :12].copy()
            f = raw.view(np.float32).reshape(-1, 3)
            q = np.zeros((a['count'], 4), np.int8)
            q[:, :3] = np.clip(np.round(f * 127), -127, 127)
            assert np.abs(q[:, :3] / 127.0 - f).max() < 0.005, 'normal lost precision'   # self-check
            a.update(bufferView=add(q.tobytes(), {'byteStride': 4, 'target': 34962}), componentType=5120, normalized=True)
            a.pop('byteOffset', None); a.pop('min', None); a.pop('max', None)
        elif 'bufferView' in a:
            a['bufferView'] = remap[a['bufferView']]
    while len(out) % 4: out.append(0)
    j['bufferViews'] = views
    j['buffers'] = [{'byteLength': len(out)}]
    for k in ('extensionsUsed', 'extensionsRequired'):
        j[k] = sorted(set(j.get(k, [])) | {'KHR_mesh_quantization'})
    js = json.dumps(j, separators=(',', ':')).encode()
    js += b' ' * (-len(js) % 4)
    glb = struct.pack('<III', 0x46546C67, 2, 28 + len(js) + len(out)) + struct.pack('<II', len(js), 0x4E4F534A) + js + struct.pack('<II', len(out), 0x004E4942) + out
    open(path, 'wb').write(glb)
    print(path, len(b) // 1024, '->', len(glb) // 1024, 'KB')


for p in sys.argv[1:]:
    pack(p)
