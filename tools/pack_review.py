"""Build and verify the two private FIELD ZERO review archives (Python 3.10+)."""

from __future__ import annotations

import hashlib
import argparse
from pathlib import Path, PurePosixPath
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
REVIEW = ROOT / "review"
RUNTIME = ROOT / "game/public/assets"
PROJECT_FILES = (
    ".gitattributes",
    ".github/ISSUE_TEMPLATE/bug_report.md",
    ".github/workflows/ci.yml",
    ".github/workflows/pages.yml",
    ".gitignore",
    "AGENTS.md",
    "CHANGELOG.md",
    "CONTRIBUTING.md",
    "README.md",
    "ROADMAP.md",
    "THIRD_PARTY_NOTICES.md",
    "game/ASSET_SOURCES.md",
    "game/index.html",
    "game/package-lock.json",
    "game/package.json",
    "game/tsconfig.json",
    "game/vite.config.ts",
    "tools/pack_review.py",
)
REVIEW_FILES = (
    "REVIEW_README.md",
    "CURRENT_IMPLEMENTATION_STATUS.md",
    "ARCHITECTURE_MAP.md",
    "TECHNICAL_AUDIT.md",
    "PERFORMANCE_AUDIT.md",
    "PHYSICS_AND_DESTRUCTION_AUDIT.md",
    "CHARACTER_AND_NPC_AUDIT.md",
    "UI_UX_AND_VISUAL_AUDIT.md",
    "ASSET_INVENTORY.md",
    "KNOWN_ISSUES.md",
    "DEVELOPMENT_BACKLOG.md",
    "RELEASE_READINESS.md",
    "CLEANUP_CHANGELOG.md",
)
RUNTIME_FORMATS = {".bin", ".glb", ".gltf", ".html", ".ogg", ".png", ".svg", ".txt", ".wav"}
SOURCE_SPRITES = {"field-zero/fx/slash.png", "particles/smoke_01.png"}
REQUIRED_RUNTIME = {
    "ambience/rain-bed.wav",
    "field-zero/characters/operator.glb",
    "field-zero/characters/motion-2.glb",
    "field-zero/district/expansion/loader.glb",
    "nature/Tree_1_A_Color1.gltf",
    "village/T_Brick_BaseColor.png",
}
MANIFEST = "review/FILE_MANIFEST.tsv"
OMISSIONS = "review/ASSET_OMISSIONS.tsv"


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def files_in(directory: str, extensions: set[str]) -> list[Path]:
    return sorted(
        path for path in (ROOT / directory).rglob("*")
        if path.is_file() and path.suffix.lower() in extensions
    )


def portable_name(file: Path) -> str:
    if file.is_symlink() or file.resolve() != file:
        raise ValueError(f"Symlink or non-canonical review file: {file.name}")
    relative = file.relative_to(ROOT)
    if any(part in {"..", "node_modules", "dist", ".git"} or
           any(char in part for char in ("\\", ":", "\t", "\n", "\r"))
           for part in relative.parts):
        raise ValueError(f"Invalid review path: {relative}")
    return relative.as_posix()


def archive_member(archive: ZipFile, name: str, data: bytes) -> None:
    entry = ZipInfo(name)
    entry.create_system = 3
    entry.external_attr = 0o100644 << 16
    archive.writestr(entry, data, ZIP_DEFLATED, compresslevel=6)


def write_archive(
    target: Path,
    files: list[Path],
    omitted: list[Path],
) -> tuple[int, int, str]:
    manifest = ["path\tbytes\tsha256"]
    omissions = ["path\tbytes\treason"]
    for path in omitted:
        omissions.append(
            f"{portable_name(path)}\t{path.stat().st_size}\tRuntime media omitted from compact source review"
        )
    omission_data = ("\n".join(omissions) + "\n").encode("utf-8")
    contents = {portable_name(path): path for path in files}
    names = [*contents, OMISSIONS, MANIFEST]
    if len(names) != len(set(name.casefold() for name in names)):
        raise ValueError("Archive contains duplicate or case-conflicting paths")
    with ZipFile(target, "w") as archive:
        for name, path in sorted(contents.items()):
            data = path.read_bytes()
            archive_member(archive, name, data)
            manifest.append(f"{name}\t{len(data)}\t{sha256(data)}")
        archive_member(archive, OMISSIONS, omission_data)
        manifest.append(f"{OMISSIONS}\t{len(omission_data)}\t{sha256(omission_data)}")
        manifest_data = ("\n".join(manifest) + "\n").encode("utf-8")
        archive_member(archive, MANIFEST, manifest_data)

    with ZipFile(target) as archive:
        if archive.testzip() is not None or set(archive.namelist()) != set(names):
            raise ValueError(f"Failed archive integrity check: {target.name}")
        for row in archive.read(MANIFEST).decode("utf-8").splitlines()[1:]:
            name, size, digest = row.split("\t")
            path = PurePosixPath(name)
            if path.is_absolute() or ".." in path.parts or path.suffix.lower() in {".zip", ".rar", ".7z"}:
                raise ValueError(f"Unexpected archive path: {name}")
            data = archive.read(name)
            if len(data) != int(size) or sha256(data) != digest:
                raise ValueError(f"Manifest mismatch: {name}")

    if not omitted:
        (ROOT / MANIFEST).write_bytes(manifest_data)
        (ROOT / OMISSIONS).write_bytes(omission_data)
    digest = hashlib.sha256()
    with target.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return len(names), target.stat().st_size, digest.hexdigest()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-only", action="store_true", help="Refresh the compact archive only")
    args = parser.parse_args()
    common = [ROOT / name for name in PROJECT_FILES]
    common.extend(REVIEW / name for name in REVIEW_FILES)
    common.extend(files_in("game/src", {".ts", ".css", ".glsl", ".wgsl"}))
    common.extend(files_in("game/tests", {".mjs", ".ts", ".json"}))
    common.extend(files_in("game/licenses", {".txt", ".md"}))
    common.extend(files_in("design", {".md"}))
    common.extend(files_in("docs", {".md", ".jpg", ".png", ".webp"}))
    common.extend(path for path in files_in("review/screenshots", {".jpg"})
                  if path.name.startswith(("market-square-", "larch-terrace-", "waterfront-", "public-spaces-"))
                  or path.name in {"foundation-director.jpg", "foundation-duel.jpg", "foundation-flight.jpg",
                                   "foundation-market.jpg", "foundation-sandbox-rules.jpg"}
                  or path.name == "clones-inhabit.jpg")
    runtime = files_in("game/public/assets", RUNTIME_FORMATS)
    missing = REQUIRED_RUNTIME - {path.relative_to(RUNTIME).as_posix() for path in runtime}
    if missing:
        raise ValueError(f"Package from a complete runtime checkout. Missing: {sorted(missing)}")
    unexpected = [path for path in RUNTIME.rglob("*") if path.is_file() and path not in runtime]
    if unexpected:
        raise ValueError(f"Review unclassified runtime files before packaging: {unexpected}")
    compact = [
        path for path in runtime
        if path.suffix in {".svg", ".txt", ".html"} or path.relative_to(RUNTIME).as_posix() in SOURCE_SPRITES
    ]
    builds = [
        ("FIELD_ZERO_SOURCE_REVIEW.zip", compact, sorted(set(runtime) - set(compact))),
        ("FIELD_ZERO_COMPLETE_REVIEW.zip", runtime, []),
    ]
    sums = []
    for name, assets, omitted in builds[:1] if args.source_only else builds:
        count, size, digest = write_archive(REVIEW / name, common + assets, omitted)
        sums.append(f"{digest}  {name}")
        print(f"{name}: {count} files, {size} bytes, SHA-256 {digest}")
    (REVIEW / "SHA256SUMS.txt").write_text("\n".join(sums) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
