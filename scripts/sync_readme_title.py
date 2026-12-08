"""把 README 第一行的標題換成試算表名稱（部署時由 GitHub Actions 執行）。

用法：python scripts/sync_readme_title.py README.md "試算表名稱"
標題一樣就不動檔案；有改的話印出 changed。
"""
import sys
from pathlib import Path


def main(path, title):
    title = " ".join((title or "").split())
    if not title:
        print("沒有試算表名稱，README 不動")
        return
    p = Path(path)
    lines = p.read_text(encoding="utf-8").split("\n")
    for i, line in enumerate(lines):
        if line.startswith("# "):
            new = f"# {title}"
            if line == new:
                print("README 標題已經是最新的")
                return
            lines[i] = new
            p.write_text("\n".join(lines), encoding="utf-8")
            print("changed", new)
            return
    print("README 找不到 # 開頭的標題，不動")


if __name__ == "__main__":
    main(*sys.argv[1:3])
