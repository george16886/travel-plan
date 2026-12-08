"""從 data/snapshot.json 算出日期範圍和倒數天數，輸出給 README 的 shields.io 動態按鈕用。

用法：python scripts/build_badges.py <snapshot.json> <輸出資料夾>
會產生 badge-range.json、badge-countdown.json（shields.io endpoint 格式）。
倒數的算法和網頁頁首一樣，以台灣時間的今天為準。
"""
import datetime as dt
import json
import re
import sys
from pathlib import Path
from zoneinfo import ZoneInfo


def trip_days(snapshot):
    rows = ((snapshot.get("sheets") or {}).get("行程表") or {}).get("rows") or []
    first_row = rows[0] if rows else []
    days = []
    for cell in (first_row or [])[1:]:
        m = re.match(r"^(\d{4})[-/](\d{1,2})[-/](\d{1,2})", (cell or {}).get("v") or "")
        if m:
            days.append(dt.date(int(m[1]), int(m[2]), int(m[3])))
    return days


def main(src, out_dir):
    snapshot = json.loads(Path(src).read_text(encoding="utf-8"))
    days = trip_days(snapshot)
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    badge = lambda label, message, color: {
        "schemaVersion": 1, "label": label, "message": message, "color": color,
        "labelColor": "16324f", "cacheSeconds": 1800,
    }
    if days:
        first, last = days[0], days[-1]
        today = dt.datetime.now(ZoneInfo("Asia/Taipei")).date()
        left = (first - today).days
        n = (today - first).days + 1
        rng = f"{first.year}/{first.month}/{first.day} – {last.month}/{last.day}・{len(days)} 天"
        if left > 0:
            cd, color = f"倒數 {left} 天", "e2574c"
        elif n <= len(days):
            cd, color = f"旅途第 {n} 天", "1f9d6b"
        else:
            cd, color = "旅程結束，下次見 👋", "6b7c8f"
    else:
        rng, cd, color = "還沒排日期", "—", "6b7c8f"
    (out / "badge-range.json").write_text(json.dumps(badge("📅 日期", rng, "2f80c9"), ensure_ascii=False), encoding="utf-8")
    (out / "badge-countdown.json").write_text(json.dumps(badge("✈️", cd, color), ensure_ascii=False), encoding="utf-8")
    print("README 按鈕：", rng, "/", cd)


if __name__ == "__main__":
    main(*sys.argv[1:3])
