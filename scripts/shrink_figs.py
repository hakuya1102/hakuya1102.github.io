# /// script
# requires-python = ">=3.11"
# dependencies = [
#     "pillow",
#     "pillow-heif",
# ]
# ///
r"""Optimize blog figures: auto-orient, convert P3/ICC to sRGB, strip EXIF/GPS, resize <=1920px, convert to WebP, and update Markdown links.

Supports JPG, PNG, BMP, TIFF, and Apple HEIC/HEIF photos.

Usage:
    .\shrink.cmd                                # scan all posts under E:\hakuya1102.github.io\content
    .\shrink.cmd content\travel\2026-Italy      # optimize one specific post folder
    .\shrink.cmd content\travel\2026-Italy --dry-run
"""

from __future__ import annotations

import argparse
import io
import re
import sys
from pathlib import Path

from PIL import Image, ImageCms, ImageOps

try:
    from pillow_heif import register_heif_opener

    register_heif_opener()
    HEIF_ENABLED = True
except ImportError:
    HEIF_ENABLED = False

SOURCE_EXTS = {".jpg", ".jpeg", ".png", ".bmp", ".tif", ".tiff", ".heic", ".heif"}
HEIF_EXTS = {".heic", ".heif"}
SIDECAR_VIDEO_EXTS = {".mov"}
SRGB_PROFILE = ImageCms.createProfile("sRGB")


def human_size(num_bytes: int) -> str:
    if num_bytes < 1024:
        return f"{num_bytes} B"
    if num_bytes < 1024 * 1024:
        return f"{num_bytes / 1024:.1f} KB"
    return f"{num_bytes / (1024 * 1024):.2f} MB"


def convert_to_srgb(img: Image.Image, icc_profile: bytes | None, target_mode: str) -> Image.Image:
    """Convert wide-gamut images (e.g. Apple Display P3) to sRGB so web browsers don't wash out colors."""
    if not icc_profile:
        return img.convert(target_mode)

    try:
        src_profile = ImageCms.ImageCmsProfile(io.BytesIO(icc_profile))
        color_space = (src_profile.profile.xcolor_space or "").strip().upper()
        if color_space == "RGB":
            work = img if img.mode in ("RGB", "RGBA") else img.convert(target_mode)
            return ImageCms.profileToProfile(
                work,
                src_profile,
                SRGB_PROFILE,
                renderingIntent=ImageCms.Intent.PERCEPTUAL,
                outputMode=target_mode,
            )
        if color_space == "CMYK" and img.mode == "CMYK":
            return ImageCms.profileToProfile(
                img,
                src_profile,
                SRGB_PROFILE,
                renderingIntent=ImageCms.Intent.PERCEPTUAL,
                outputMode=target_mode,
            )
    except Exception as exc:
        print(f"[WARN] ICC -> sRGB conversion skipped ({exc}); falling back to direct {target_mode}.")

    return img.convert(target_mode)


def convert_image(src: Path, max_width: int, quality: int, dry_run: bool) -> tuple[Path | None, int, int]:
    if src.suffix.lower() in HEIF_EXTS and not HEIF_ENABLED:
        print(
            f"[ERROR] {src.name}: pillow-heif is required for HEIC/HEIF files. Run via .\\shrink.cmd.",
            file=sys.stderr,
        )
        return None, 0, 0

    orig_size = src.stat().st_size
    dst = src.with_suffix(".webp")

    if dry_run:
        with Image.open(src) as raw:
            # Show post-orientation dimensions so vertical phone photos display accurately
            img = ImageOps.exif_transpose(raw)
            w, h = img.size
            icc_tag = ", ICC->sRGB" if raw.info.get("icc_profile") else ""
            print(f"[DRY-RUN] {src} ({w}x{h}, {human_size(orig_size)}{icc_tag}) -> {dst.name}")
        return dst, orig_size, orig_size

    with Image.open(src) as raw:
        # Capture ICC profile before exif_transpose (which may drop info metadata)
        icc_profile = raw.info.get("icc_profile")
        has_alpha = raw.mode in ("RGBA", "LA") or (raw.mode == "P" and "transparency" in raw.info)
        target_mode = "RGBA" if has_alpha else "RGB"

        # Apply EXIF orientation so vertical phone photos don't rotate sideways
        img = ImageOps.exif_transpose(raw)
        w, h = img.size
        if w > max_width:
            new_h = round(h * (max_width / w))
            img = img.resize((max_width, new_h), Image.Resampling.LANCZOS)

        img = convert_to_srgb(img, icc_profile, target_mode)

        # Save WebP WITHOUT copying exif/gps metadata
        img.save(dst, format="WEBP", quality=quality, method=6)

    new_size = dst.stat().st_size
    if src != dst and src.exists():
        src.unlink()

    delta_pct = ((new_size - orig_size) / orig_size) * 100 if orig_size else 0
    print(f"[OK] {src.name} -> {dst.name}  ({human_size(orig_size)} -> {human_size(new_size)}, {delta_pct:+.0f}%)")
    return dst, orig_size, new_size


def rewrite_markdown_links(post_dir: Path, renamed: list[tuple[Path, Path]], dry_run: bool) -> None:
    if not renamed:
        return
    for md_file in post_dir.glob("*.md"):
        text = md_file.read_text(encoding="utf-8")
        updated = text
        for old_path, new_path in renamed:
            old_rel = old_path.relative_to(post_dir).as_posix()
            new_rel = new_path.relative_to(post_dir).as_posix()
            # Replace both relative path (images/foo.jpg) and bare filename (e.g. carousel captions / feature.jpg)
            updated = re.sub(re.escape(old_rel), new_rel, updated, flags=re.IGNORECASE)
            updated = re.sub(r"(?<![A-Za-z0-9_.-])" + re.escape(old_path.name), new_path.name, updated, flags=re.IGNORECASE)
        if updated != text:
            if dry_run:
                print(f"[DRY-RUN] Would update image links in {md_file}")
            else:
                md_file.write_text(updated, encoding="utf-8")
                print(f"[LINK] Updated image references in {md_file.name}")


def find_post_dirs(target: Path) -> list[Path]:
    if any(target.glob("*.md")):
        dirs = {p.parent for p in target.rglob("*.md")}
        return sorted(dirs)
    return sorted({p.parent for p in target.rglob("*.md")})


def main() -> int:
    parser = argparse.ArgumentParser(description="Shrink blog images to WebP (<=1920px, EXIF stripped).")
    parser.add_argument("target", nargs="?", default="content", help="Post folder or content root (default: content)")
    parser.add_argument("--max-width", type=int, default=1920, help="Maximum image width in px (default: 1920)")
    parser.add_argument("--quality", type=int, default=82, help="WebP quality 1-100 (default: 82)")
    parser.add_argument("--dry-run", action="store_true", help="Preview files without modifying anything")
    args = parser.parse_args()

    blog_root = Path(__file__).resolve().parent.parent
    target = Path(args.target)
    if not target.is_absolute():
        target = (blog_root / target).resolve()

    if not target.exists():
        print(f"Error: path not found: {target}", file=sys.stderr)
        return 1

    post_dirs = find_post_dirs(target)
    if not post_dirs:
        print(f"No markdown post folders found under {target}")
        return 0

    total_before = 0
    total_after = 0
    converted_count = 0

    for post_dir in post_dirs:
        candidates: list[Path] = []
        sidecar_videos: list[Path] = []
        # Check direct files (e.g. feature.jpg / feature.heic) and images/ subfolder
        for p in sorted(post_dir.iterdir()):
            if not p.is_file():
                continue
            ext = p.suffix.lower()
            if ext in SOURCE_EXTS:
                candidates.append(p)
            elif ext in SIDECAR_VIDEO_EXTS:
                sidecar_videos.append(p)
        img_dir = post_dir / "images"
        if img_dir.is_dir():
            for p in sorted(img_dir.rglob("*")):
                if not p.is_file():
                    continue
                ext = p.suffix.lower()
                if ext in SOURCE_EXTS:
                    candidates.append(p)
                elif ext in SIDECAR_VIDEO_EXTS:
                    sidecar_videos.append(p)

        if not candidates and not sidecar_videos:
            continue

        try:
            display_dir = post_dir.relative_to(blog_root)
        except ValueError:
            display_dir = post_dir
        print(f"\n=== {display_dir} ===")
        renamed: list[tuple[Path, Path]] = []
        for src in candidates:
            dst, before, after = convert_image(src, args.max_width, args.quality, args.dry_run)
            if dst:
                renamed.append((src, dst))
                total_before += before
                total_after += after
                converted_count += 1

        rewrite_markdown_links(post_dir, renamed, args.dry_run)

        if sidecar_videos:
            names = ", ".join(v.name for v in sidecar_videos)
            print(
                f"[WARN] Found {len(sidecar_videos)} .mov file(s) ({names}). "
                "If these are Apple Live Photo sidecars, remove them before committing to git."
            )

    if converted_count == 0:
        print("All figures are already optimized (no raw JPG/PNG/HEIC files found).")
    elif not args.dry_run:
        delta_pct = ((total_after - total_before) / total_before) * 100 if total_before else 0
        print(
            f"\nDone: {converted_count} image(s) optimized | "
            f"{human_size(total_before)} -> {human_size(total_after)} ({delta_pct:+.0f}%)"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
