# -*- coding: utf-8 -*-
"""从以图片为主的 docx 中按文档顺序提取文字（Word 文本 + Windows OCR）。"""
import hashlib
import io
import os
import re
import sys
import tempfile
import zipfile
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8")
sys.stderr = io.TextIOWrapper(sys.stderr.buffer, encoding="utf-8")

_data_root = os.environ.get("PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_DATA", "").strip()
CACHE_DIR = (
    Path(_data_root).expanduser() / "tmp" / "ocr_cache"
    if _data_root
    # The packaged integration directory is read-only in production and is
    # also covered by the contract tests' integration-directory hygiene
    # checks. Keep the developer/test fallback cache in the OS temp area
    # instead of creating generated state inside the shipped integration tree.
    else Path(tempfile.gettempdir()) / "personal-workbench-homework-injector" / "ocr_cache"
)


def compact_ocr_text(s: str) -> str:
    s = (s or "").replace("\u3000", " ")
    s = re.sub(r"(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])", "", s)
    s = re.sub(r"(?<=[\u4e00-\u9fff])\s+(?=[A-Za-z0-9])", "", s)
    s = re.sub(r"(?<=[A-Za-z0-9])\s+(?=[\u4e00-\u9fff])", "", s)
    s = re.sub(r"[ \t]{2,}", " ", s)
    s = re.sub(r"\n{3,}", "\n\n", s)
    return s.strip()


def ocr_bytes(data: bytes, lang: str = "zh-Hans") -> str:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    key = hashlib.sha256(data).hexdigest()
    cache = CACHE_DIR / f"{key}.txt"
    if cache.exists():
        return cache.read_text(encoding="utf-8")
    from PIL import Image
    from winocr import recognize_pil_sync

    im = Image.open(io.BytesIO(data))
    if im.mode not in ("RGB", "L"):
        im = im.convert("RGB")
    result = recognize_pil_sync(im, lang)
    text = ""
    if isinstance(result, dict):
        lines = result.get("lines") or []
        if lines:
            text = "\n".join(str(x.get("text") or "") for x in lines)
        else:
            text = str(result.get("text") or "")
    elif hasattr(result, "text"):
        text = str(result.text or "")
    else:
        text = str(result or "")
    text = compact_ocr_text(text)
    cache.write_text(text, encoding="utf-8")
    return text


def parse_rels(z: zipfile.ZipFile) -> dict:
    rels = {}
    try:
        xml = z.read("word/_rels/document.xml.rels").decode("utf-8")
    except KeyError:
        return rels
    for m in re.finditer(r'Id="(rId\d+)"[^>]*Target="([^"]+)"', xml):
        rels[m.group(1)] = m.group(2).replace("\\", "/")
    for m in re.finditer(r'Target="([^"]+)"[^>]*Id="(rId\d+)"', xml):
        rels[m.group(2)] = m.group(1).replace("\\", "/")
    return rels


def extract_docx_with_ocr(path: str, detailed: bool = False):
    z = zipfile.ZipFile(path)
    rels = parse_rels(z)
    xml = z.read("word/document.xml").decode("utf-8")
    token_re = re.compile(
        r"<w:t(?:\s[^>]*)?>([^<]*)</w:t>|<a:blip[^>]*r:embed=\"(rId\d+)\"",
        re.I,
    )
    parts = []
    segments = []

    def append_text(value: str):
        if value:
            parts.append(value)
            segments.append({"kind": "text", "text": value})

    def append_image(image_index: int, value: str):
        parts.append(value)
        segments.append({"kind": "image", "imageIndex": image_index, "text": value})

    img_i = 0
    img_total = len(re.findall(r"<a:blip[^>]*r:embed=", xml, re.I))
    for m in token_re.finditer(xml):
        if m.group(1) is not None:
            t = m.group(1)
            append_text(t)
            continue
        rid = m.group(2)
        target = rels.get(rid, "")
        if not target:
            continue
        if not target.startswith("word/"):
            target = "word/" + target.lstrip("/")
        img_i += 1
        try:
            data = z.read(target)
        except KeyError:
            print(f"  [ocr] 跳过缺失图片 {target}", file=sys.stderr, flush=True)
            continue
        print(f"  [ocr] {img_i}/{img_total} {os.path.basename(target)} {len(data)}B", file=sys.stderr, flush=True)
        try:
            txt = ocr_bytes(data)
        except Exception as e:
            print(f"  [ocr] 失败 {target}: {e}", file=sys.stderr, flush=True)
            txt = ""
        if txt:
            append_image(img_i, "\n" + txt + "\n")
        else:
            append_image(img_i, "\n")
    z.close()
    text = "".join(parts)
    text = re.sub(r"解：\s*", "\n解：\n", text)
    # OCR 常把题号 10-1 认成 10 · 1 / 10．1 / 10一1；不要误伤 0.25、1.8、10^{-3}
    qno = r"([1-9]|1\d|20)"
    qsub = r"([1-9]|[1-3]\d)"
    # 题号中的点/中点两侧可能被 OCR 插入空格；只处理行首，避免改动公式正文。
    text = re.sub(rf"(?m)^([ \t]*){qno}[ \t]*[·．。•⋅][ \t]*{qsub}(?!\d)", r"\1\2-\3", text)
    text = re.sub(rf"题[ \t]*{qno}[ \t]*[·．。•⋅][ \t]*{qsub}(?!\d)", r"题\1-\2", text)
    text = re.sub(rf"(?m)^([ \t]*){qno}一{qsub}(?![ \t]*[CNnMmGg\d])", r"\1\2-\3", text)
    # Windows OCR 偶尔把「-5」识别为「巧」；限定位于题号行/题号短语，
    # 不触碰诸如「10一6 C」这类科学计数法。
    text = re.sub(rf"(?m)^([ \t]*){qno}[ \t]*巧(?![ \t]*[A-Za-z\d])", r"\1\2-5", text)
    text = re.sub(rf"题[ \t]*{qno}[ \t]*巧(?![ \t]*[A-Za-z\d])", r"题\1-5", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    result = text.strip()
    if detailed:
        return {"text": result, "segments": segments}
    return result


def main():
    if len(sys.argv) < 2:
        print("用法: python ocrDocx.py <file.docx>", file=sys.stderr)
        sys.exit(2)
    path = sys.argv[1]
    if not os.path.isfile(path):
        print(f"文件不存在: {path}", file=sys.stderr)
        sys.exit(1)
    detailed = len(sys.argv) >= 3 and sys.argv[2] == "--segments"
    result = extract_docx_with_ocr(path, detailed=detailed)
    if detailed:
        import json

        print(json.dumps(result, ensure_ascii=False))
    else:
        print(result)


if __name__ == "__main__":
    main()
