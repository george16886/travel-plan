"""把 Google 試算表匯出的 xlsx 轉成網頁用的 data/snapshot.json。

格式與 apps-script/Code.gs 的 readAll_() 相同，網頁讀不到 Apps Script 時就用這份快照。

用法：python scripts/build_snapshot.py <sheet.xlsx> <輸出.json> [試算表標題]
"""
import datetime as dt
import json
import sys

import openpyxl

SHEETS = ["行程表", "記帳", "吃", "景點", "物品", "日常用語", "備註", "設定"]  # 設定：整趟旅行的主題（沒有這個分頁就跳過）


def to_value(v):
    if v is None:
        return None
    if isinstance(v, dt.datetime):
        if v.hour or v.minute:
            return v.strftime("%Y-%m-%d %H:%M")
        return v.strftime("%Y-%m-%d")
    if isinstance(v, dt.date):
        return v.strftime("%Y-%m-%d")
    if isinstance(v, dt.time):
        return v.strftime("%H:%M")
    if isinstance(v, bool):
        return "TRUE" if v else "FALSE"
    if isinstance(v, (int, float)):
        r = round(v, 2)
        return str(int(r)) if r == int(r) else str(r)
    s = str(v)
    return s if s != "" else None


def main(src, dst, title):
    wb_f = openpyxl.load_workbook(src)  # 看得到公式
    wb_v = openpyxl.load_workbook(src, data_only=True)  # 公式的計算結果
    out = {
        "title": title,
        "updated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "source": "snapshot",
        "sheets": {},
    }
    for name in SHEETS:
        if name not in wb_v.sheetnames:
            continue
        ws_v, ws_f = wb_v[name], wb_f[name]
        rows = []
        for r in range(1, ws_v.max_row + 1):
            row = []
            for c in range(1, ws_v.max_column + 1):
                cv, cf = ws_v.cell(r, c), ws_f.cell(r, c)
                v = to_value(cv.value)
                if v is None:
                    row.append(None)
                    continue
                cell = {"v": v}
                if cf.hyperlink is not None and cf.hyperlink.target:
                    cell["l"] = cf.hyperlink.target
                if isinstance(cf.value, str) and cf.value.startswith("="):
                    cell["f"] = 1
                row.append(cell)
            while row and row[-1] is None:
                row.pop()
            rows.append(row)
        while rows and not rows[-1]:
            rows.pop()
        merges = [
            [m.min_row - 1, m.min_col - 1, m.max_row - 1, m.max_col - 1]
            for m in ws_f.merged_cells.ranges
        ]
        out["sheets"][name] = {"rows": rows, "merges": merges}
    with open(dst, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    print(f"wrote {dst}: " + ", ".join(f"{k}={len(v['rows'])} rows" for k, v in out["sheets"].items()))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else "")
