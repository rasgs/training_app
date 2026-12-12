"""Draw CaliTracker's app icons: a gymnastics ring hanging from its strap, open
on the right so it doubles as a C. Lime on the app's dark background.

No dependencies. Run from the repository root:  python3 tools/make_icons.py
The mark stays inside the central circle Android uses for "maskable" icons,
so one image serves every icon slot. The 1024 px icon (opaque, as Apple requires)
is also written into the iOS app's asset catalog when ios/ exists.
"""
import math
import struct
import zlib
from pathlib import Path

BG = (0x12, 0x13, 0x11)   # --bg
FG = (0xc8, 0xf0, 0x4a)   # --accent

STRAP = ((.5, .12), (.5, .27), .05)          # from, to, width (fractions of the icon)
RING = ((.5, .55), .27, .095, (-40, 40))     # center, radius, width, opening (degrees, clockwise from 3 o'clock)

def seg_dist(px, py, a, b):
    dx, dy = b[0] - a[0], b[1] - a[1]
    t = max(0.0, min(1.0, ((px - a[0]) * dx + (py - a[1]) * dy) / (dx * dx + dy * dy)))
    return math.hypot(px - a[0] - t * dx, py - a[1] - t * dy)

def covered(x, y):
    a, b, w = STRAP
    if seg_dist(x, y, a, b) <= w / 2:
        return True
    (cx, cy), r, w, (g0, g1) = RING
    if abs(math.hypot(x - cx, y - cy) - r) <= w / 2:
        return not (g0 <= math.degrees(math.atan2(y - cy, x - cx)) <= g1)
    return False

def png(size, path, ss=4):
    rows = []
    for py in range(size):
        row = bytearray([0])
        for px in range(size):
            hits = sum(covered((px + (i + .5) / ss) / size, (py + (j + .5) / ss) / size)
                       for i in range(ss) for j in range(ss))
            a = hits / (ss * ss)
            row += bytes(round(BG[c] + (FG[c] - BG[c]) * a) for c in range(3))
        rows.append(bytes(row))
    chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    Path(path).write_bytes(b'\x89PNG\r\n\x1a\n'
                           + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 2, 0, 0, 0))
                           + chunk(b'IDAT', zlib.compress(b''.join(rows), 9)) + chunk(b'IEND', b''))

IOS_ICON = Path('ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png')

if __name__ == '__main__':
    out = Path('icons')
    out.mkdir(exist_ok=True)
    for size, name in [(1024, 'icon-1024.png'), (512, 'icon-512.png'), (192, 'icon-192.png'),
                       (180, 'apple-touch-icon.png'), (32, 'favicon-32.png'), (120, 'logo-120.png')]:
        png(size, out / name, ss=3 if size > 512 else 4)
        print(out / name)
    if IOS_ICON.parent.is_dir():
        IOS_ICON.write_bytes((out / 'icon-1024.png').read_bytes())
        print(IOS_ICON)
