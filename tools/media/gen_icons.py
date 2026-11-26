#!/usr/bin/env python3
"""Generate the Shelf app icons with nothing but the Python standard library.

Run:  python3 tools/media/gen_icons.py

Draws a small shelf of three books on a midnight-to-indigo square.  The icons are
PNG (RGBA), supersampled 3x for clean edges.  No Pillow, ImageMagick, or font
rasteriser required.
"""
import struct
import zlib
from pathlib import Path

OUT = Path(__file__).resolve().parent / "static" / "icons"
SS = 3  # supersampling factor

CREAM = (236, 244, 255)
TAN = (94, 234, 212)
SAGE = (167, 139, 250)
GOLD = (251, 191, 36)
SHELF = (203, 213, 225)
ACCENT = (21, 60, 92)

# (x0, y0, x1, y1, radius, colour) in 0..1 coordinates
SHAPES = [
    # books
    (0.245, 0.315, 0.352, 0.735, 0.014, CREAM),
    (0.378, 0.245, 0.505, 0.735, 0.014, TAN),
    (0.532, 0.335, 0.625, 0.735, 0.014, SAGE),
    # bookmark
    (0.438, 0.245, 0.472, 0.395, 0.005, GOLD),
    # title lines on the cream book
    (0.267, 0.370, 0.330, 0.383, 0.005, ACCENT),
    (0.267, 0.410, 0.330, 0.423, 0.005, ACCENT),
    (0.267, 0.450, 0.315, 0.463, 0.005, ACCENT),
    # title lines on the sage book
    (0.552, 0.390, 0.605, 0.402, 0.005, CREAM),
    (0.552, 0.430, 0.605, 0.442, 0.005, CREAM),
    # shelf
    (0.200, 0.735, 0.800, 0.768, 0.016, SHELF),
]


def background(x, y):
    """Vertical terracotta gradient with a soft top-left glow."""
    top = (30, 27, 75)
    bottom = (8, 47, 73)
    t = min(1.0, max(0.0, y))
    colour = [round(top[i] + (bottom[i] - top[i]) * t) for i in range(3)]
    dx, dy = x - 0.28, y - 0.22
    glow = max(0.0, 1.0 - (dx * dx + dy * dy) ** 0.5 / 0.9) * 0.22
    cyan = (14, 116, 144)
    return tuple(round(colour[i] * (1 - glow) + cyan[i] * glow) for i in range(3))


def inside_rounded(x, y, x0, y0, x1, y1, radius):
    if x < x0 or x > x1 or y < y0 or y > y1:
        return False
    cx = min(max(x, x0 + radius), x1 - radius)
    cy = min(max(y, y0 + radius), y1 - radius)
    dx, dy = x - cx, y - cy
    return dx * dx + dy * dy <= radius * radius


def transformed(scale):
    out = []
    for x0, y0, x1, y1, radius, colour in SHAPES:
        out.append((
            0.5 + (x0 - 0.5) * scale,
            0.5 + (y0 - 0.5) * scale,
            0.5 + (x1 - 0.5) * scale,
            0.5 + (y1 - 0.5) * scale,
            radius * scale,
            colour,
        ))
    return out


def render(size, scale=1.0):
    big = size * SS
    shapes = transformed(scale)
    pixels = bytearray(big * big * 4)
    for py in range(big):
        y = py / big
        for px in range(big):
            x = px / big
            colour = background(x, y)
            for x0, y0, x1, y1, radius, shape_colour in shapes:
                if inside_rounded(x, y, x0, y0, x1, y1, radius):
                    colour = shape_colour
            index = (py * big + px) * 4
            pixels[index:index + 4] = bytes((*colour, 255))

    out = bytearray(size * size * 4)
    samples = SS * SS
    for y in range(size):
        for x in range(size):
            red = green = blue = 0
            for sy in range(SS):
                row = (y * SS + sy) * big
                for sx in range(SS):
                    index = (row + x * SS + sx) * 4
                    red += pixels[index]
                    green += pixels[index + 1]
                    blue += pixels[index + 2]
            index = (y * size + x) * 4
            out[index:index + 4] = bytes((red // samples, green // samples, blue // samples, 255))
    return out


def write_png(path, size, rgba):
    raw = bytearray()
    stride = size * 4
    for y in range(size):
        raw.append(0)
        raw.extend(rgba[y * stride:(y + 1) * stride])

    def chunk(kind, data):
        return (
            struct.pack(">I", len(data))
            + kind
            + data
            + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
        )

    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(bytes(raw), 9))
    png += chunk(b"IEND", b"")
    path.write_bytes(png)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    targets = [
        ("apple-touch-icon.png", 180, 1.0),
        ("icon-192.png", 192, 1.0),
        ("icon-512.png", 512, 1.0),
        ("icon-maskable-512.png", 512, 0.78),
        ("favicon-32.png", 32, 1.0),
    ]
    for name, size, scale in targets:
        path = OUT / name
        write_png(path, size, render(size, scale))
        print(f"wrote {path.relative_to(OUT.parent.parent.parent)} ({size}x{size})")


if __name__ == "__main__":
    main()
