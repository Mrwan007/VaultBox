"""Generate the VaultBox app icon (1024x1024 PNG) without external assets.

Run from repo root:
    python scripts/make_icon.py
Then regenerate the Tauri icon set:
    npx tauri icon src-tauri/icons/source-icon.png
"""

from __future__ import annotations

import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

SIZE = 1024
SS = 2  # supersampling factor for crisp edges
W = SIZE * SS
OUT = Path(__file__).resolve().parent.parent / "src-tauri" / "icons" / "source-icon.png"


def hex_rgb(value: str) -> tuple[int, int, int]:
    value = value.lstrip("#")
    return tuple(int(value[i : i + 2], 16) for i in (0, 2, 4))  # type: ignore[return-value]


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def lerp_color(c1: tuple[int, int, int], c2: tuple[int, int, int], t: float) -> tuple[int, int, int, int]:
    return (
        int(round(lerp(c1[0], c2[0], t))),
        int(round(lerp(c1[1], c2[1], t))),
        int(round(lerp(c1[2], c2[2], t))),
        255,
    )


def gradient_image(size: int, stops: list[tuple[float, tuple[int, int, int]]], diagonal: bool = True) -> Image.Image:
    """Small tile gradient (resized later) between color stops along t in [0, 1]."""
    n = 256
    img = Image.new("RGBA", (n, n))
    px = img.load()
    for y in range(n):
        for x in range(n):
            t = (x + y) / (2 * (n - 1)) if diagonal else y / (n - 1)
            c = stops[-1][1]
            for i in range(len(stops) - 1):
                t0, c0 = stops[i]
                t1, c1 = stops[i + 1]
                if t0 <= t <= t1:
                    c = lerp_color(c0, c1, (t - t0) / (t1 - t0) if t1 > t0 else 0)[:3]
                    break
            px[x, y] = (*c, 255)
    return img.resize((size, size), Image.LANCZOS)


def cubic(p0, p1, p2, p3, steps=28):
    pts = []
    for i in range(1, steps + 1):
        t = i / steps
        mt = 1 - t
        x = mt**3 * p0[0] + 3 * mt**2 * t * p1[0] + 3 * mt * t**2 * p2[0] + t**3 * p3[0]
        y = mt**3 * p0[1] + 3 * mt**2 * t * p1[1] + 3 * mt * t**2 * p2[1] + t**3 * p3[1]
        pts.append((x, y))
    return pts


def shield_points(cx: float, cy: float, scale: float) -> list[tuple[float, float]]:
    """Shield outline centered around (cx, cy) in 1024-space, scaled."""
    raw: list[tuple[float, float]] = []
    # top edge (left shoulder -> top center -> right shoulder)
    raw += cubic((308, 338), (380, 312), (450, 288), (512, 250))
    raw += cubic((512, 250), (574, 288), (644, 312), (716, 338))
    # right side down to the point
    raw += cubic((716, 338), (722, 470), (716, 610), (640, 690))
    raw += cubic((640, 690), (600, 735), (552, 770), (512, 796))
    # left side back up
    raw += cubic((512, 796), (472, 770), (424, 735), (384, 690))
    raw += cubic((384, 690), (308, 610), (302, 470), (308, 338))

    def tr(p):
        return (cx + (p[0] - 512) * scale, cy + (p[1] - 520) * scale)

    return [tr(p) for p in raw]


def paste_glow(base: Image.Image, mask: Image.Image, color: tuple[int, int, int], blur: int, alpha: int = 255):
    layer = Image.new("RGBA", base.size, (0, 0, 0, 0))
    fill = Image.new("RGBA", base.size, (*color, alpha))
    layer.paste(fill, (0, 0), mask)
    layer = layer.filter(ImageFilter.GaussianBlur(blur))
    base.alpha_composite(layer)


def main() -> None:
    # ---------- rounded-square background ----------
    radius = int(232 * SS)
    bg_mask = Image.new("L", (W, W), 0)
    ImageDraw.Draw(bg_mask).rounded_rectangle((0, 0, W - 1, W - 1), radius=radius, fill=255)

    bg = gradient_image(
        W,
        [
            (0.0, hex_rgb("#0A1630")),
            (0.45, hex_rgb("#0B2238")),
            (0.78, hex_rgb("#0A3340")),
            (1.0, hex_rgb("#08424A")),
        ],
    )

    # soft radial teal glow around the shield center
    radial = Image.new("L", (256, 256), 0)
    rpx = radial.load()
    for y in range(256):
        for x in range(256):
            dx = (x - 128) / 128.0
            dy = (y - 112) / 128.0
            d = math.sqrt(dx * dx + dy * dy)
            rpx[x, y] = int(max(0.0, 1.0 - d) ** 2 * 150)
    radial = radial.resize((W, W), Image.LANCZOS)
    teal = Image.new("RGBA", (W, W), (20, 184, 166, 255))
    bg = Image.composite(teal, bg, radial.point(lambda v: int(v * 0.55)))

    # subtle inner vignette at the bottom
    vign = Image.new("L", (256, 256), 0)
    vpx = vign.load()
    for y in range(256):
        for x in range(256):
            vpx[x, y] = int((y / 255.0) ** 2 * 90)
    vign = vign.resize((W, W), Image.LANCZOS)
    bg = Image.composite(Image.new("RGBA", (W, W), (2, 8, 16, 255)), bg, vign)

    # top inner highlight (glass-like)
    hl = Image.new("L", (W, W), 0)
    hd = ImageDraw.Draw(hl)
    hd.ellipse((-260, -820, W + 260, 360), fill=70)
    hl = hl.filter(ImageFilter.GaussianBlur(90))
    bg = Image.composite(Image.new("RGBA", (W, W), (120, 220, 240, 255)), bg, hl)

    canvas = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    canvas.paste(bg, (0, 0), bg_mask)

    # thin inner border highlight
    border = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    bd = ImageDraw.Draw(border)
    inset = int(14 * SS)
    bd.rounded_rectangle(
        (inset, inset, W - 1 - inset, W - 1 - inset),
        radius=radius - inset,
        outline=(125, 226, 232, 70),
        width=int(3 * SS),
    )
    canvas.alpha_composite(Image.composite(border, Image.new("RGBA", (W, W), (0, 0, 0, 0)), bg_mask))

    # ---------- shield ----------
    cx, cy = 512 * SS, 530 * SS
    outer = shield_points(cx, cy, 1.0 * SS)
    outer_mask = Image.new("L", (W, W), 0)
    ImageDraw.Draw(outer_mask).polygon(outer, fill=255)

    # glow behind shield
    paste_glow(canvas, outer_mask, (34, 211, 238), blur=int(34 * SS), alpha=130)

    shield_fill = gradient_image(
        W,
        [
            (0.0, hex_rgb("#B8FFF4")),
            (0.22, hex_rgb("#5EEAD4")),
            (0.5, hex_rgb("#22B8CF")),
            (0.78, hex_rgb("#0E8FA3")),
            (1.0, hex_rgb("#0A5E70")),
        ],
    )
    shield_layer = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    shield_layer.paste(shield_fill, (0, 0), outer_mask)
    canvas.alpha_composite(shield_layer)

    # crisp outer rim
    rim = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    ImageDraw.Draw(rim).line(outer + [outer[0]], fill=(224, 255, 252, 200), width=int(4 * SS), joint="curve")
    canvas.alpha_composite(rim)

    # inner shield window (dark)
    inner_pts = shield_points(cx, cy, 0.80 * SS)
    inner_mask = Image.new("L", (W, W), 0)
    ImageDraw.Draw(inner_mask).polygon(inner_pts, fill=255)
    inner_fill = gradient_image(
        W,
        [
            (0.0, hex_rgb("#12324A")),
            (0.5, hex_rgb("#0A2033")),
            (1.0, hex_rgb("#06131F")),
        ],
    )
    inner_layer = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    inner_layer.paste(inner_fill, (0, 0), inner_mask)
    canvas.alpha_composite(inner_layer)

    rim2 = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    ImageDraw.Draw(rim2).line(inner_pts + [inner_pts[0]], fill=(94, 234, 212, 120), width=int(3 * SS), joint="curve")
    canvas.alpha_composite(rim2)

    # ---------- vault dial ----------
    dial = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    dd = ImageDraw.Draw(dial)
    dcx, dcy = 512 * SS, 518 * SS
    r_outer = 128 * SS

    # dial glow
    glow = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    ImageDraw.Draw(glow).ellipse(
        (dcx - r_outer, dcy - r_outer, dcx + r_outer, dcy + r_outer),
        fill=(34, 211, 238, 120),
    )
    glow = glow.filter(ImageFilter.GaussianBlur(int(26 * SS)))
    canvas.alpha_composite(glow)

    # outer ring
    dd.ellipse(
        (dcx - r_outer, dcy - r_outer, dcx + r_outer, dcy + r_outer),
        outline=(153, 246, 228, 255),
        width=int(14 * SS),
    )
    # inner subtle ring
    r2 = 106 * SS
    dd.ellipse((dcx - r2, dcy - r2, dcx + r2, dcy + r2), outline=(45, 212, 191, 170), width=int(4 * SS))

    # tick marks
    for i in range(24):
        ang = math.radians(i * 15 - 90)
        major = i % 6 == 0
        r_in = (84 if major else 90) * SS
        r_out = 100 * SS
        p1 = (dcx + math.cos(ang) * r_in, dcy + math.sin(ang) * r_in)
        p2 = (dcx + math.cos(ang) * r_out, dcy + math.sin(ang) * r_out)
        dd.line(
            [p1, p2],
            fill=(165, 243, 252, 230 if major else 140),
            width=int((6 if major else 3) * SS),
        )

    # dial hub
    r_hub = 70 * SS
    dd.ellipse(
        (dcx - r_hub, dcy - r_hub, dcx + r_hub, dcy + r_hub),
        fill=(8, 24, 38, 255),
        outline=(94, 234, 212, 220),
        width=int(6 * SS),
    )

    # composite the dial layer (rings, tick marks, hub) onto the icon
    canvas.alpha_composite(dial)

    # keyhole glow + shape
    key = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    kd = ImageDraw.Draw(key)
    k_cy = dcy - 12 * SS
    kd.ellipse((dcx - 24 * SS, k_cy - 24 * SS, dcx + 24 * SS, k_cy + 24 * SS), fill=(190, 255, 244, 255))
    kd.polygon(
        [
            (dcx - 14 * SS, k_cy + 8 * SS),
            (dcx + 14 * SS, k_cy + 8 * SS),
            (dcx + 26 * SS, k_cy + 82 * SS),
            (dcx - 26 * SS, k_cy + 82 * SS),
        ],
        fill=(190, 255, 244, 255),
    )
    key_glow = key.filter(ImageFilter.GaussianBlur(int(14 * SS)))
    canvas.alpha_composite(key_glow)
    canvas.alpha_composite(key)

    # top-left specular arc on the dial
    spec = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    ImageDraw.Draw(spec).arc(
        (dcx - r_outer + 6 * SS, dcy - r_outer + 6 * SS, dcx + r_outer - 6 * SS, dcy + r_outer - 6 * SS),
        start=196,
        end=252,
        fill=(255, 255, 255, 190),
        width=int(5 * SS),
    )
    canvas.alpha_composite(spec.filter(ImageFilter.GaussianBlur(int(1 * SS))))

    # downscale for smooth anti-aliasing
    final = canvas.resize((SIZE, SIZE), Image.LANCZOS)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    final.save(OUT, "PNG")
    print(f"Wrote {OUT} ({final.size[0]}x{final.size[1]})")


if __name__ == "__main__":
    main()
