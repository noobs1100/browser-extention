#!/usr/bin/env python3
"""Generate the PNG extension icons (no third-party imaging library needed)."""

from __future__ import annotations

import math
import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "extension" / "icons"
SIZES = (16, 32, 48, 128)
SS = 4  # supersampling factor


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def mix(c1, c2, t):
    return tuple(round(lerp(c1[i], c2[i], t)) for i in range(len(c1)))


def in_rounded_rect(x, y, w, h, r):
    if x < 0 or y < 0 or x > w or y > h:
        return False
    if x < r and y < r:
        return (x - r) ** 2 + (y - r) ** 2 <= r * r
    if x > w - r and y < r:
        return (x - (w - r)) ** 2 + (y - r) ** 2 <= r * r
    if x < r and y > h - r:
        return (x - r) ** 2 + (y - (h - r)) ** 2 <= r * r
    if x > w - r and y > h - r:
        return (x - (w - r)) ** 2 + (y - (h - r)) ** 2 <= r * r
    return True


def magnet_mask(x, y):
    """A U-shaped magnet with a gap at the top, coordinates in 0..1."""
    leg_left = 0.245 <= x <= 0.395 and 0.205 <= y <= 0.565
    leg_right = 0.605 <= x <= 0.755 and 0.205 <= y <= 0.565

    dx = x - 0.5
    dy = y - 0.565
    if dy >= -0.002:
        rr = dx * dx + dy * dy
        if 0.105 ** 2 <= rr <= 0.255 ** 2:
            return True

    # soft ends so the magnet does not look like a raw rectangle
    for cy in (0.205,):
        if (x - 0.32) ** 2 + (y - cy) ** 2 <= 0.075 ** 2:
            return True
        if (x - 0.68) ** 2 + (y - cy) ** 2 <= 0.075 ** 2:
            return True

    return leg_left or leg_right


def render(size: int) -> bytes:
    big = size * SS
    pixels = bytearray(size * size * 4)

    bg1 = (79, 70, 229)
    bg2 = (124, 58, 237)
    white = (255, 255, 255)
    tip = (251, 113, 133)

    for py in range(size):
        for px in range(size):
            r = g = b = a = 0.0
            for sy in range(SS):
                for sx in range(SS):
                    fx = (px + (sx + 0.5) / SS) / size
                    fy = (py + (sy + 0.5) / SS) / size

                    if not in_rounded_rect(fx, fy, 1.0, 1.0, 0.225):
                        continue

                    base = mix(bg1, bg2, fy)
                    # subtle diagonal highlight
                    shine = math.sin((fx + fy) * math.pi) * 0.05
                    base = tuple(min(255, round(c + 255 * shine)) for c in base)

                    if magnet_mask(fx, fy):
                        if fy < 0.285:
                            color = tip
                        else:
                            # very soft shading on the legs
                            shade = 1.0 - 0.06 * max(0.0, (fy - 0.3))
                            color = tuple(round(c * shade) for c in white)
                    else:
                        color = base

                    r += color[0]
                    g += color[1]
                    b += color[2]
                    a += 255

            count = SS * SS
            if a == 0:
                continue
            # a is the coverage sum; color must be averaged over covered samples
            coverage = a / 255.0
            r = r / coverage
            g = g / coverage
            b = b / coverage
            index = (py * size + px) * 4
            pixels[index] = round(r)
            pixels[index + 1] = round(g)
            pixels[index + 2] = round(b)
            pixels[index + 3] = round(255 * coverage / count)

    raw = b"".join(
        b"\x00" + bytes(pixels[(y * size) * 4:(y + 1) * size * 4])
        for y in range(size)
    )
    return raw


def chunk(tag: bytes, data: bytes) -> bytes:
    return (
        struct.pack(">I", len(data))
        + tag
        + data
        + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    )


def write_png(path: Path, size: int) -> None:
    raw = render(size)
    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw, 9))
        + chunk(b"IEND", b"")
    )
    path.write_bytes(png)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for size in SIZES:
        target = OUT / f"icon{size}.png"
        write_png(target, size)
        print(f"wrote {target.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
