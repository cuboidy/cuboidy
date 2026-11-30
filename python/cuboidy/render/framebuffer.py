"""A software framebuffer: colour plus a depth buffer, filled a triangle at a
time. The counterpart of ts/packages/core/src/render/framebuffer.ts.

The reference tests every pixel of a triangle's bounding box against its
three edges. Pure Python cannot afford that per pixel, so each scanline here
solves the three edge inequalities for the run of pixels inside and walks
only that run, with depth stepped linearly along it -- the same coverage
rule (pixel centres, a shared edge drawn by one triangle only) and the same
depth test.
"""

from __future__ import annotations

import math
from typing import List, Tuple

Rgb = Tuple[float, float, float]
ScreenVert = Tuple[float, float, float]  # x, y in pixels; depth, smaller = nearer


def to8(c: float) -> int:
    if c <= 0:
        return 0
    if c >= 1:
        return 255
    return int(math.floor(c * 255 + 0.5))


def _is_top_left(ax: float, ay: float, bx: float, by: float) -> bool:
    if ay == by:
        return bx > ax
    return by < ay


class Framebuffer:
    def __init__(self, width: int, height: int, bg: Rgb):
        self.width = width
        self.height = height
        r, g, b = to8(bg[0]), to8(bg[1]), to8(bg[2])
        self.color = bytearray(bytes((r, g, b)) * (width * height))
        self.depth: List[float] = [math.inf] * (width * height)

    def fill_triangle(self, a: ScreenVert, b: ScreenVert, c: ScreenVert, rgb: Rgb, alpha: float = 1.0) -> None:
        if alpha <= 0:
            return
        w, h = self.width, self.height
        min_y = max(0, int(math.floor(min(a[1], b[1], c[1]))))
        max_y = min(h - 1, int(math.ceil(max(a[1], b[1], c[1]))))
        min_x = max(0, int(math.floor(min(a[0], b[0], c[0]))))
        max_x = min(w - 1, int(math.ceil(max(a[0], b[0], c[0]))))
        if min_x > max_x or min_y > max_y:
            return

        # Orient so the area is positive.
        v1, v2 = b, c
        area = (v1[0] - a[0]) * (v2[1] - a[1]) - (v1[1] - a[1]) * (v2[0] - a[0])
        if area < 0:
            v1, v2 = c, b
            area = -area
        if area == 0:
            return
        inv = 1 / area

        # Edge i runs p -> q and is weighted by the vertex opposite it:
        # e(px, py) = (qx - px0) * (py - py0) - (qy - py0) * (px - px0)
        #           = C(py) - D * px
        edges = []
        for (p, q, opposite) in ((v1, v2, a), (v2, a, v1), (a, v1, v2)):
            dx = q[0] - p[0]
            dy = q[1] - p[1]
            edges.append((p[0], p[1], dx, dy, _is_top_left(p[0], p[1], q[0], q[1]), opposite[2]))

        r8, g8, b8 = to8(rgb[0]), to8(rgb[1]), to8(rgb[2])
        opaque = alpha >= 1
        color = self.color
        depth = self.depth

        for y in range(min_y, max_y + 1):
            py = y + 0.5
            lo = min_x
            hi = max_x
            c_sum = 0.0
            d_sum = 0.0
            empty = False
            for (px0, py0, dx, dy, top_left, z) in edges:
                # e(px) = cc - dy * px
                cc = dx * (py - py0) + dy * px0
                c_sum += cc * z
                d_sum += dy * z
                if dy == 0:
                    if cc < 0 or (cc == 0 and not top_left):
                        empty = True
                        break
                    continue
                bound = cc / dy - 0.5  # pixel index where e crosses zero
                if dy > 0:
                    # e >= 0  <=>  x <= bound (strict when not top-left)
                    edge_hi = math.floor(bound)
                    if not top_left and edge_hi == bound:
                        edge_hi -= 1
                    if edge_hi < hi:
                        hi = int(edge_hi)
                else:
                    edge_lo = math.ceil(bound)
                    if not top_left and edge_lo == bound:
                        edge_lo += 1
                    if edge_lo > lo:
                        lo = int(edge_lo)
                if lo > hi:
                    empty = True
                    break
            if empty or lo > hi:
                continue
            # depth(px) = (c_sum - d_sum * px) * inv
            row = y * w
            dz = -d_sum * inv
            d = (c_sum - d_sum * (lo + 0.5)) * inv
            for x in range(lo, hi + 1):
                i = row + x
                if d < depth[i]:
                    o = i * 3
                    if opaque:
                        depth[i] = d
                        color[o] = r8
                        color[o + 1] = g8
                        color[o + 2] = b8
                    else:
                        cr = color[o]
                        cg = color[o + 1]
                        cb = color[o + 2]
                        color[o] = int(math.floor(cr + (r8 - cr) * alpha + 0.5))
                        color[o + 1] = int(math.floor(cg + (g8 - cg) * alpha + 0.5))
                        color[o + 2] = int(math.floor(cb + (b8 - cb) * alpha + 0.5))
                d += dz

    def set_pixel(self, x: int, y: int, rgb: Rgb) -> None:
        if x < 0 or y < 0 or x >= self.width or y >= self.height:
            return
        o = (y * self.width + x) * 3
        self.color[o] = to8(rgb[0])
        self.color[o + 1] = to8(rgb[1])
        self.color[o + 2] = to8(rgb[2])

    def fill_rect(self, x0: int, y0: int, w: int, h: int, rgb: Rgb) -> None:
        xs, ys = max(0, x0), max(0, y0)
        xe, ye = min(self.width, x0 + w), min(self.height, y0 + h)
        if xs >= xe:
            return
        run = bytes((to8(rgb[0]), to8(rgb[1]), to8(rgb[2]))) * (xe - xs)
        for y in range(ys, ye):
            o = (y * self.width + xs) * 3
            self.color[o:o + len(run)] = run

    def draw_line(self, x0: float, y0: float, x1: float, y1: float, rgb: Rgb) -> None:
        ax, ay = int(math.floor(x0 + 0.5)), int(math.floor(y0 + 0.5))
        bx, by = int(math.floor(x1 + 0.5)), int(math.floor(y1 + 0.5))
        dx = abs(bx - ax)
        dy = -abs(by - ay)
        sx = 1 if ax < bx else -1
        sy = 1 if ay < by else -1
        err = dx + dy
        while True:
            self.set_pixel(ax, ay, rgb)
            if ax == bx and ay == by:
                break
            e2 = 2 * err
            if e2 >= dy:
                err += dy
                ax += sx
            if e2 <= dx:
                err += dx
                ay += sy

    def blit(self, src: "Framebuffer", dx: int, dy: int) -> None:
        for y in range(src.height):
            ty = dy + y
            if ty < 0 or ty >= self.height:
                continue
            x0 = max(0, dx)
            x1 = min(self.width, dx + src.width)
            if x0 >= x1:
                continue
            so = (y * src.width + (x0 - dx)) * 3
            to = (ty * self.width + x0) * 3
            n = (x1 - x0) * 3
            self.color[to:to + n] = src.color[so:so + n]

    def downsample(self, factor: int) -> "Framebuffer":
        """Box-filter `factor` x `factor` samples into one pixel."""
        if factor <= 1:
            return self
        w = self.width // factor
        h = self.height // factor
        out = Framebuffer(w, h, (0.0, 0.0, 0.0))
        n = factor * factor
        src = self.color
        sw = self.width
        dst = out.color
        for y in range(h):
            for x in range(w):
                r = g = b = 0
                for sy in range(factor):
                    o = ((y * factor + sy) * sw + x * factor) * 3
                    for _ in range(factor):
                        r += src[o]
                        g += src[o + 1]
                        b += src[o + 2]
                        o += 3
                q = (y * w + x) * 3
                dst[q] = (2 * r + n) // (2 * n)
                dst[q + 1] = (2 * g + n) // (2 * n)
                dst[q + 2] = (2 * b + n) // (2 * n)
        return out
