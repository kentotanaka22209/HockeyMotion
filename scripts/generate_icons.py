"""Generate crisp dark-sports-telemetry PNG icons for HockeyMotion Web PWA and iOS AppIcon."""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent


def draw_icon(size: int, opaque: bool = True) -> Image.Image:
    s = size
    scale = 2  # supersampling for crisp edges
    w = s * scale
    img = Image.new("RGBA", (w, w), (9, 13, 20, 255))
    d = ImageDraw.Draw(img)

    # Outer subtle radial/ring background
    pad = int(w * 0.08)
    d.rounded_rectangle(
        [pad, pad, w - pad, w - pad],
        radius=int(w * 0.22),
        fill=(14, 21, 34, 255),
        outline=(34, 211, 238, 120),
        width=max(2, int(w * 0.012)),
    )

    # Motion arc (orange pro trail)
    arc_box = [int(w * 0.16), int(w * 0.18), int(w * 0.84), int(w * 0.86)]
    d.arc(arc_box, start=198, end=330, fill=(251, 146, 60, 230), width=max(4, int(w * 0.032)))

    # Motion arc (cyan mine trail)
    arc_box2 = [int(w * 0.22), int(w * 0.24), int(w * 0.78), int(w * 0.80)]
    d.arc(arc_box2, start=15, end=145, fill=(34, 211, 238, 255), width=max(4, int(w * 0.036)))

    # Stylized hockey stick shaft + blade (crisp geometric white/cyan)
    stick_pts = [
        (int(w * 0.67), int(w * 0.22)),
        (int(w * 0.39), int(w * 0.68)),
        (int(w * 0.72), int(w * 0.68)),
    ]
    d.line(stick_pts[:2], fill=(226, 232, 240, 255), width=max(6, int(w * 0.068)), joint="curve")
    d.line(
        [(int(w * 0.39), int(w * 0.68)), (int(w * 0.68), int(w * 0.65))],
        fill=(34, 211, 238, 255),
        width=max(6, int(w * 0.072)),
        joint="curve",
    )
    # Round caps
    for cx, cy, r, col in [
        (w * 0.67, w * 0.22, w * 0.034, (226, 232, 240, 255)),
        (w * 0.39, w * 0.68, w * 0.036, (34, 211, 238, 255)),
        (w * 0.68, w * 0.65, w * 0.036, (34, 211, 238, 255)),
    ]:
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=col)

    # Pose joints along stick/telemetry motif
    for cx, cy, r, col in [
        (w * 0.32, w * 0.34, w * 0.042, (251, 146, 60, 255)),
        (w * 0.45, w * 0.43, w * 0.030, (251, 146, 60, 255)),
        (w * 0.28, w * 0.50, w * 0.028, (34, 211, 238, 255)),
    ]:
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=col)

    # Neon green puck
    px, py, pr = w * 0.72, w * 0.77, w * 0.068
    d.ellipse([px - pr * 1.4, py - pr * 0.9, px + pr * 1.4, py + pr * 0.9], fill=(74, 222, 128, 70))
    d.ellipse([px - pr, py - pr * 0.62, px + pr, py + pr * 0.62], fill=(74, 222, 128, 255))

    resized = img.resize((s, s), Image.Resampling.LANCZOS)
    if opaque:
        bg = Image.new("RGB", (s, s), (9, 13, 20))
        bg.paste(resized, mask=resized.split()[3])
        return bg
    return resized


def main() -> None:
    web_icons = ROOT / "web" / "icons"
    web_icons.mkdir(parents=True, exist_ok=True)
    draw_icon(192, opaque=True).save(web_icons / "icon-192.png", format="PNG")
    draw_icon(512, opaque=True).save(web_icons / "icon-512.png", format="PNG")

    ios_icon_dir = ROOT / "ios" / "App" / "Assets.xcassets" / "AppIcon.appiconset"
    ios_icon_dir.mkdir(parents=True, exist_ok=True)
    draw_icon(1024, opaque=True).save(ios_icon_dir / "AppIcon-1024.png", format="PNG")
    print("Generated icons successfully.")


if __name__ == "__main__":
    main()
