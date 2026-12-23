#!/usr/bin/env python3
"""Проверка ссылок, навигации и изображений в исходниках Wiki и локальных ссылках README."""
from __future__ import annotations

from collections import Counter
from pathlib import Path
import re
import sys
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
WIKI = ROOT / "wiki"
META = WIKI / "_meta"
LINK = re.compile(r"\[[^\]\n]*\]\(([^\s)]+)\)")
FENCE = re.compile(r"^`{3,}")


def prose(path: Path):
    fenced = False
    for line in path.read_text(encoding="utf-8").splitlines():
        if FENCE.match(line):
            fenced = not fenced
        elif not fenced:
            yield re.sub(r"`[^`]+`", "", line)


def anchors(lines):
    headings = Counter()
    for line in lines:
        if heading := re.match(r"^#{1,6}\s+(.+)", line):
            title = re.sub(r"[`*_]", "", heading[1]).lower()
            slug = re.sub(r"[^\w -]", "", title).replace(" ", "-")
            occurrence = headings[slug]
            headings[slug] += 1
            yield f"{slug}-{occurrence}" if occurrence else slug


def is_external(link: str) -> bool:
    target = urlsplit(link)
    return bool(target.scheme or target.netloc or link.startswith("//"))


def main() -> int:
    errors: list[str] = []
    pages = {path.stem: list(prose(path)) for path in sorted(WIKI.glob("*.md"))}
    page_anchors = {name: set(anchors(lines)) for name, lines in pages.items()}
    for required in ("Home", "_Sidebar", "_Footer"):
        if required not in pages:
            errors.append(f"Отсутствует wiki/{required}.md")

    sidebar_targets: set[str] = set()
    for page, lines in pages.items():
        for line in lines:
            if "[[" in line:
                errors.append(f"{page}: используйте ссылки Markdown, а не wiki-скобки [[...]]")
            for link in LINK.findall(line):
                if is_external(link):
                    continue
                target = urlsplit(link)
                path_part = unquote(target.path)
                if not path_part:
                    if target.fragment and unquote(target.fragment) not in page_anchors[page]:
                        errors.append(f"{page}: неизвестный заголовок {link}")
                    continue
                if path_part.startswith("images/"):
                    candidate = (WIKI / path_part).resolve()
                    if not candidate.is_relative_to((WIKI / "images").resolve()) or not candidate.is_file():
                        errors.append(f"{page}: отсутствует или недопустим файл {path_part}")
                    continue
                if path_part.startswith("/") or "/" in path_part.strip("/") or path_part.endswith(".md"):
                    errors.append(
                        f"{page}: ссылка {link} — для страниц Wiki используйте (Имя-Страницы), "
                        "для файлов репозитория полный URL https://github.com/..."
                    )
                    continue
                name = path_part
                if name not in pages:
                    errors.append(f"{page}: неизвестная страница {path_part}")
                elif target.fragment and unquote(target.fragment) not in page_anchors[name]:
                    errors.append(f"{page}: неизвестный заголовок {link}")
                if page == "_Sidebar" and name in pages:
                    sidebar_targets.add(name)

    for page in sorted(set(pages) - sidebar_targets):
        if not page.startswith("_"):
            errors.append(f"{page}: страница не добавлена в _Sidebar.md")

    # Служебные файлы _meta проверяются как обычные Markdown-файлы репозитория.
    if META.is_dir():
        for meta_file in sorted(META.glob("*.md")):
            for link in LINK.findall("\n".join(prose(meta_file))):
                if is_external(link) or link.startswith("#"):
                    continue
                path_part = unquote(urlsplit(link).path)
                if path_part and not (meta_file.parent / path_part).resolve().exists():
                    errors.append(f"_meta/{meta_file.name}: битая относительная ссылка {link}")

    # README: локальные ссылки и картинки должны существовать в репозитории.
    readme = ROOT / "README.md"
    if readme.is_file():
        for link in LINK.findall("\n".join(prose(readme))):
            if is_external(link) or link.startswith("#"):
                continue
            path_part = unquote(urlsplit(link).path)
            if path_part and not (ROOT / path_part).resolve().exists():
                errors.append(f"README.md: битая локальная ссылка {link}")

    if errors:
        print("\n".join(errors))
        return 1
    public_count = sum(1 for name in pages if not name.startswith("_"))
    print(f"Проверены ссылки, навигация и изображения: {public_count} публичных страниц Wiki, README и _meta.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
