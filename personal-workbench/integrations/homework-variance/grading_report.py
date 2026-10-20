# -*- coding: utf-8 -*-
"""生成一份作业一份的本地批阅 PDF，不复制作答正文或认证信息。"""
from __future__ import annotations

import html
import json
import math
import os
import re
import uuid
from datetime import datetime
from pathlib import Path

SCHEMA_VERSION = "grading-report.v1"
MANIFEST_VERSION = "grading-report-manifest.v1"
MAX_FIELD_CHARS = 12_000
MAX_REPORT_CHARS = 48_000


def _number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    value = float(value)
    if not math.isfinite(value):
        return None
    return int(value) if value.is_integer() else value


def _safe_text(value, limit: int = MAX_FIELD_CHARS) -> str:
    if not isinstance(value, str):
        return ""
    text = value.replace("\x00", "")
    text = re.sub(r"[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]", "", text)
    text = re.sub(r"(?is)<(script|style)\b[^>]*>.*?</\1\s*>", "", text)
    text = re.sub(r"(?s)<!--.*?-->", "", text)
    text = re.sub(r"(?i)</(?:p|div|li|br|h[1-6])\s*>", "\n", text)
    text = re.sub(r"<[^>]*>", "", text)
    text = html.unescape(text)
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"[\t\f\v ]+", " ", text)
    text = re.sub(r"\n[ \t]+", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()[:limit]


def _filename_only(value) -> str:
    text = _safe_text(value, 300).replace("\\", "/").split("/")[-1].strip(" .")
    return text or "未命名作业"


def safe_download_filename(value) -> str:
    name = _filename_only(value)
    stem = Path(name).stem or "作业"
    safe_stem = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", stem).strip(" .")[:100]
    return f"{safe_stem or '作业'}_批阅报告.pdf"


def _mapping(value) -> dict:
    return value if isinstance(value, dict) else {}


def _task_data_part(task_payload) -> dict:
    task = _mapping(task_payload)
    data = task.get("data")
    if isinstance(data, str):
        try:
            data = json.loads(data)
        except (ValueError, TypeError):
            return {}
    data = _mapping(data)
    artifacts = data.get("artifacts")
    if not isinstance(artifacts, list) or not artifacts:
        return {}
    artifact = _mapping(artifacts[0])
    parts = artifact.get("parts")
    part = _mapping(parts[0]) if isinstance(parts, list) and parts else artifact
    payload = part.get("data")
    if isinstance(payload, str):
        try:
            payload = json.loads(payload)
        except (ValueError, TypeError):
            return {}
    return _mapping(payload)


def _plain_suggestions(value) -> list[str]:
    values = value if isinstance(value, list) else [value] if isinstance(value, str) else []
    out = []
    for item in values:
        if isinstance(item, dict):
            item = item.get("suggestion") or item.get("content") or item.get("text")
        text = _safe_text(item, 3000)
        if text:
            out.append(text)
        if len(out) >= 30:
            break
    return out


def _normalized_items(source: dict, run: dict, report_type: str) -> list[dict]:
    values = source.get("breakdown") or source.get("score_breakdown")
    if not isinstance(values, list):
        values = run.get("score_breakdown")
    out = []
    if isinstance(values, list):
        for index, raw in enumerate(values):
            item = _mapping(raw)
            name = _safe_text(item.get("name"), 500) or f"评分项 {index + 1}"
            out.append(
                {
                    "id": _safe_text(item.get("id"), 100) or f"item:{index}",
                    "name": name,
                    "score": _number(item.get("score")),
                    "max_score": _number(item.get("max_score")),
                    "reason": _safe_text(item.get("reason") or item.get("comment")),
                    "description": _safe_text(item.get("description")),
                }
            )
        return out

    items = source.get("items") if isinstance(source.get("items"), dict) else run.get("items")
    max_items = source.get("max_items") if isinstance(source.get("max_items"), dict) else run.get("max_items")
    for index, (name, score) in enumerate((_mapping(items)).items()):
        label = _safe_text(name, 500) or f"评分项 {index + 1}"
        out.append(
            {
                "id": f"item:{index}",
                "name": label,
                "score": _number(score),
                "max_score": _number(_mapping(max_items).get(name)),
                "reason": "",
                "description": "",
            }
        )
    return out


def extract_grading_report(
    task_payload=None,
    *,
    archived_scores=None,
    run=None,
    assignment_name="",
    source_run_index: int | None = None,
) -> dict | None:
    """将平台题卷/论文产物投影为只包含批阅报告字段的稳定契约。"""
    raw = _task_data_part(task_payload)
    scores = _mapping(archived_scores)
    state_run = _mapping(run)
    question_items = raw.get("questionScores")
    dimension_items = raw.get("dimensionScores")
    question_items = [item for item in question_items if isinstance(item, dict)] if isinstance(question_items, list) else []
    dimension_items = [item for item in dimension_items if isinstance(item, dict)] if isinstance(dimension_items, list) else []

    if question_items:
        report_type = "question_item"
        items = []
        for index, item in enumerate(question_items):
            items.append(
                {
                    "id": f"question:{index}",
                    "name": _safe_text(item.get("name") or item.get("questionName"), 500) or f"第 {index + 1} 题",
                    "score": _number(item.get("score")),
                    "max_score": _number(item.get("totalScore") if item.get("totalScore") is not None else item.get("fullMark")),
                    "reason": _safe_text(item.get("comment") or item.get("scoreReason") or item.get("evaluationComment")),
                    "description": _safe_text(item.get("description") or item.get("evaluationDescription")),
                }
            )
    elif dimension_items:
        report_type = "dimension"
        items = []
        for index, item in enumerate(dimension_items):
            items.append(
                {
                    "id": f"dimension:{index}",
                    "name": _safe_text(item.get("evaluationDimension") or item.get("name"), 500) or f"评价维度 {index + 1}",
                    "score": _number(item.get("dimensionScore") if item.get("dimensionScore") is not None else item.get("score")),
                    "max_score": _number(item.get("dimensionFullMark") if item.get("dimensionFullMark") is not None else item.get("fullMark")),
                    "reason": _safe_text(item.get("scoreReason") or item.get("comment")),
                    "description": _safe_text(item.get("evaluationDescription") or item.get("description")),
                }
            )
    else:
        report_type = scores.get("score_mode") or state_run.get("score_mode")
        if report_type not in {"question_item", "dimension"}:
            return None
        items = _normalized_items(scores, state_run, report_type)

    total = None
    for value in (raw.get("totalScore"), raw.get("total_score"), raw.get("finalScore"), scores.get("total"), scores.get("total_score"), state_run.get("total_score")):
        total = _number(value)
        if total is not None:
            break
    full_mark = None
    for value in (raw.get("fullMark"), raw.get("full_mark"), raw.get("totalFullMark"), scores.get("full_mark"), state_run.get("full_mark")):
        full_mark = _number(value)
        if full_mark is not None:
            break
    has_item_score = any(item["score"] is not None for item in items)
    if total is None and not has_item_score:
        return None

    word_count = _number(raw.get("wordCount") if raw.get("wordCount") is not None else raw.get("word_count"))
    if word_count is not None and word_count < 0:
        word_count = None
    overall_comment = _safe_text(
        raw.get("overallComment")
        or raw.get("comprehensiveComment")
        or scores.get("overall_comment")
        or state_run.get("overall_comment")
    )
    suggestions = _plain_suggestions(
        raw.get("improvementSuggestions")
        or raw.get("improvement_suggestions")
        or raw.get("suggestions")
    )

    return {
        "schema_version": SCHEMA_VERSION,
        "report_type": report_type,
        "source_run_index": int(source_run_index) if isinstance(source_run_index, int) else None,
        "assignment_name": _filename_only(assignment_name),
        "total_score": total,
        "full_mark": full_mark,
        "word_count": int(word_count) if word_count is not None else None,
        "items": items,
        "overall_comment": overall_comment,
        "improvement_suggestions": suggestions,
    }


def _archive_for_run(runs_root: Path, job_root: Path, level: str, run_index: int) -> dict:
    try:
        runs_real = runs_root.resolve()
        job_real = job_root.resolve()
        if runs_real.parent != job_real:
            return {}
        candidate = (runs_real / f"{level}_run{run_index}.json").resolve()
        if candidate.parent != runs_real or not candidate.is_file():
            return {}
        value = json.loads(candidate.read_text(encoding="utf-8"))
        return _mapping(value)
    except (OSError, ValueError, TypeError):
        return {}


def _successful_run(run) -> bool:
    run = _mapping(run)
    if run.get("error"):
        return False
    phase = run.get("phase")
    state = run.get("state")
    if phase is not None and phase != "done":
        return False
    if state is not None and str(state).lower() not in {"completed", "done", "success", "succeeded"}:
        return False
    return phase == "done" or str(state).lower() in {"completed", "done", "success", "succeeded"}


def select_report_source(
    job: dict,
    runs_root: str | Path,
    job_root: str | Path | None = None,
    preferred_run_index: int | None = None,
) -> dict:
    """先复用固定来源，再按 run_index 从小到大选第一个成功且可解析的产物。"""
    job = _mapping(job)
    runs_path = Path(runs_root)
    root = Path(job_root) if job_root is not None else runs_path.parent
    level = str(job.get("level") or "")
    filename = job.get("filename") or job.get("level")
    indexed_runs = []
    for run in job.get("runs") or []:
        run = _mapping(run)
        index = run.get("run_index")
        if isinstance(index, int) and index > 0:
            indexed_runs.append((index, run))
    indexed_runs.sort(key=lambda pair: pair[0])
    if preferred_run_index is not None:
        indexed_runs.sort(key=lambda pair: pair[0] != preferred_run_index)

    for run_index, run in indexed_runs:
        if not _successful_run(run):
            continue
        archived = _archive_for_run(runs_path, root, level, run_index) if level else {}
        report = extract_grading_report(
            archived.get("task"),
            archived_scores=archived.get("scores"),
            run=run,
            assignment_name=filename,
            source_run_index=run_index,
        )
        if report:
            return {"report": report, "source_run_index": run_index, "reason": ""}
    return {
        "report": None,
        "source_run_index": None,
        "reason": "平台归档中没有可识别的题卷/论文批阅结果。",
    }


def _report_directory(root: Path, *, create: bool) -> Path:
    report_dir = root / "reports"
    if create:
        report_dir.mkdir(parents=True, exist_ok=True)
    if report_dir.is_symlink() or not report_dir.exists():
        if create or report_dir.is_symlink():
            try:
                resolved = report_dir.resolve(strict=True)
            except OSError as exc:
                raise ValueError("报告目录不可用") from exc
            if resolved.parent != root:
                raise ValueError("报告目录路径越界")
            return resolved
        return report_dir
    resolved = report_dir.resolve()
    if resolved.parent != root:
        raise ValueError("报告目录路径越界")
    return resolved


def _report_path(report_dir: Path, file_index: int) -> Path:
    candidate = (report_dir / f"report_{file_index}.pdf").resolve()
    if candidate.parent != report_dir:
        raise ValueError("报告文件路径越界")
    return candidate


def _read_manifest(report_dir: Path) -> dict:
    path = report_dir / "manifest.json"
    if path.is_symlink():
        raise ValueError("报告清单路径异常")
    if not path.is_file():
        return {"schema_version": MANIFEST_VERSION, "reports": {}}
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise ValueError("报告清单损坏") from exc
    if not isinstance(value, dict) or not isinstance(value.get("reports"), dict):
        raise ValueError("报告清单格式不正确")
    return value


def _write_manifest(report_dir: Path, manifest: dict) -> None:
    path = report_dir / f"manifest.{uuid.uuid4().hex}.tmp"
    path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    path.replace(report_dir / "manifest.json")


def _manifest_status(entry: dict, report_path: Path) -> dict | None:
    entry = _mapping(entry)
    status = entry.get("report_status")
    if status == "ready" and report_path.is_file():
        return {
            "report_available": True,
            "report_status": "ready",
            "report_source_run_index": entry.get("source_run_index"),
            "reason": "",
        }
    if status == "unavailable":
        return {
            "report_available": False,
            "report_status": "unavailable",
            "report_source_run_index": None,
            "reason": entry.get("reason") or "没有可下载的批阅报告。",
        }
    if status == "error":
        return {
            "report_available": True,
            "report_status": "error",
            "report_source_run_index": entry.get("source_run_index"),
            "reason": entry.get("reason") or "上次生成失败，点击按钮可重试。",
        }
    return None


def get_grading_report_status(out_dir: str | Path, job: dict, file_index: int) -> dict:
    root = Path(out_dir).resolve()
    try:
        report_dir = _report_directory(root, create=False)
        report_path = _report_path(report_dir, file_index)
        manifest = _read_manifest(report_dir) if report_dir.exists() else {"reports": {}}
        known = _manifest_status(manifest.get("reports", {}).get(str(file_index)), report_path)
        if known:
            return known
    except (OSError, ValueError):
        return {
            "report_available": False,
            "report_status": "error",
            "report_source_run_index": None,
            "reason": "报告记录不可读取。",
        }

    selected = select_report_source(job, root / "runs", root)
    if selected["report"]:
        return {
            "report_available": True,
            "report_status": "ready",
            "report_source_run_index": selected["source_run_index"],
            "reason": "首次下载时将生成报告。",
        }
    return {
        "report_available": False,
        "report_status": "unavailable",
        "report_source_run_index": None,
        "reason": selected["reason"],
    }


def ensure_grading_report(out_dir: str | Path, job: dict, file_index: int) -> dict:
    """幂等地生成固定 reports/report_<file_index>.pdf，并记录无正文清单。"""
    root = Path(out_dir).resolve()
    report_dir = _report_directory(root, create=True)
    report_path = _report_path(report_dir, file_index)
    manifest = _read_manifest(report_dir)
    reports = manifest.setdefault("reports", {})
    existing = _mapping(reports.get(str(file_index)))
    if existing.get("report_status") == "ready" and report_path.is_file():
        return {
            "report_available": True,
            "report_status": "ready",
            "source_run_index": existing.get("source_run_index"),
            "path": report_path,
            "reason": "",
        }
    if existing.get("report_status") == "unavailable":
        return {
            "report_available": False,
            "report_status": "unavailable",
            "source_run_index": None,
            "path": None,
            "reason": existing.get("reason") or "没有可下载的批阅报告。",
        }

    preferred = existing.get("source_run_index")
    selected = select_report_source(
        job,
        root / "runs",
        root,
        preferred_run_index=preferred if isinstance(preferred, int) else None,
    )
    if not selected["report"]:
        entry = {
            "file_index": file_index,
            "schema_version": SCHEMA_VERSION,
            "source_run_index": None,
            "report_status": "unavailable",
            "filename": report_path.name,
            "generated_at": datetime.now().isoformat(timespec="seconds"),
            "reason": selected["reason"],
        }
        reports[str(file_index)] = entry
        manifest["schema_version"] = MANIFEST_VERSION
        _write_manifest(report_dir, manifest)
        return {"report_available": False, "report_status": "unavailable", "source_run_index": None, "path": None, "reason": entry["reason"]}

    temp_path = report_dir / f"report_{file_index}.{uuid.uuid4().hex}.tmp.pdf"
    try:
        render_grading_report_pdf(selected["report"], temp_path)
        import pymupdf

        with pymupdf.open(temp_path) as document:
            if not document.page_count or not any(page.get_text().strip() for page in document):
                raise ValueError("生成的 PDF 没有可读内容")
        temp_path.replace(report_path)
        entry = {
            "file_index": file_index,
            "schema_version": SCHEMA_VERSION,
            "source_run_index": selected["source_run_index"],
            "report_status": "ready",
            "filename": report_path.name,
            "generated_at": datetime.now().isoformat(timespec="seconds"),
        }
        reports[str(file_index)] = entry
        manifest["schema_version"] = MANIFEST_VERSION
        _write_manifest(report_dir, manifest)
        return {
            "report_available": True,
            "report_status": "ready",
            "source_run_index": selected["source_run_index"],
            "path": report_path,
            "reason": "",
        }
    except Exception as exc:
        try:
            temp_path.unlink(missing_ok=True)
        except OSError:
            pass
        if isinstance(exc, ImportError):
            error_reason = "未安装 PyMuPDF；请安装 requirements.txt 中的依赖后重试。"
        elif isinstance(exc, RuntimeError) and str(exc).startswith("找不到可嵌入的中文字体"):
            error_reason = str(exc)
        else:
            error_reason = "PDF 生成失败；可稍后重试。"
        entry = {
            "file_index": file_index,
            "schema_version": SCHEMA_VERSION,
            "source_run_index": selected["source_run_index"],
            "report_status": "error",
            "filename": report_path.name,
            "generated_at": datetime.now().isoformat(timespec="seconds"),
            "reason": error_reason,
        }
        reports[str(file_index)] = entry
        manifest["schema_version"] = MANIFEST_VERSION
        try:
            _write_manifest(report_dir, manifest)
        except OSError:
            pass
        return {
            "report_available": True,
            "report_status": "error",
            "source_run_index": selected["source_run_index"],
            "path": None,
            "reason": entry["reason"],
        }


def _find_cjk_fonts() -> tuple[Path, Path]:
    windows = Path(os.environ.get("WINDIR") or r"C:\Windows") / "Fonts"
    candidates = [
        (windows / "msyh.ttc", windows / "msyhbd.ttc"),
        (windows / "simsun.ttc", windows / "simsun.ttc"),
        (windows / "simhei.ttf", windows / "simhei.ttf"),
        (Path("/System/Library/Fonts/PingFang.ttc"), Path("/System/Library/Fonts/PingFang.ttc")),
        (Path("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"), Path("/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc")),
        (Path("/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc"), Path("/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc")),
    ]
    for regular, bold in candidates:
        if regular.is_file():
            return regular, bold if bold.is_file() else regular
    raise RuntimeError("找不到可嵌入的中文字体；请安装微软雅黑、宋体或黑体后重试。")


def _format_number(value) -> str:
    value = _number(value)
    if value is None:
        return "未返回"
    return str(value) if isinstance(value, int) else f"{value:.2f}".rstrip("0").rstrip(".")


def render_grading_report_pdf(report: dict, destination: str | Path) -> None:
    """使用系统中可用的 CJK 字体生成可搜索、可复制的文本型 A4 PDF。"""
    import pymupdf

    regular_path, bold_path = _find_cjk_fonts()
    regular_font = pymupdf.Font(fontfile=str(regular_path))
    bold_font = pymupdf.Font(fontfile=str(bold_path))
    document = pymupdf.open()
    page_width, page_height = 595.28, 841.89
    margin = 48
    content_width = page_width - margin * 2
    regular_name, bold_name = "report-cjk", "report-cjk-bold"
    char_widths = {}
    report_type = "题卷 · 逐项评分" if report.get("report_type") == "question_item" else "论文 / 报告 · 维度评分"
    generated_at = datetime.now().astimezone().strftime("%Y-%m-%d %H:%M:%S %Z")
    source_index = report.get("source_run_index")

    def new_page(continuation=False):
        page = document.new_page(width=page_width, height=page_height)
        page.insert_font(fontname=regular_name, fontfile=str(regular_path))
        page.insert_font(fontname=bold_name, fontfile=str(bold_path))
        if continuation:
            page.insert_text((margin, 42), "批阅报告（续）", fontname=bold_name, fontfile=str(bold_path), fontsize=11, color=(0.30, 0.33, 0.43))
        return page, 68 if continuation else 54

    page, y = new_page()

    def ensure_line_room(line_height):
        nonlocal page, y
        if y + line_height > page_height - 58:
            page, y = new_page(continuation=True)

    def draw_line(text, fontsize=10.5, *, bold=False, color=(0.12, 0.16, 0.24), x=margin, gap_after=0):
        nonlocal y
        text = _safe_text(text, MAX_REPORT_CHARS)
        font = bold_font if bold else regular_font
        font_name = bold_name if bold else regular_name
        max_width = page_width - margin - x
        lines = []
        for paragraph in text.split("\n") or [""]:
            if not paragraph:
                lines.append("")
                continue
            current = ""
            width = 0.0
            for char in paragraph:
                key = (font_name, fontsize, char)
                char_width = char_widths.get(key)
                if char_width is None:
                    char_width = font.text_length(char, fontsize=fontsize)
                    char_widths[key] = char_width
                if current and width + char_width > max_width:
                    lines.append(current)
                    current = char
                    width = char_width
                else:
                    current += char
                    width += char_width
            if current:
                lines.append(current)
        line_height = fontsize * 1.48
        for line in lines:
            ensure_line_room(line_height)
            if line:
                page.insert_text(
                    (x, y + fontsize),
                    line,
                    fontname=font_name,
                    fontfile=str(bold_path if bold else regular_path),
                    fontsize=fontsize,
                    color=color,
                )
            y += line_height
        y += gap_after

    def section(title):
        draw_line(title, 13, bold=True, color=(0.20, 0.24, 0.40), gap_after=3)

    title = "作业批阅报告"
    draw_line(title, 21, bold=True, color=(0.10, 0.13, 0.23), gap_after=3)
    draw_line(report.get("assignment_name") or "未命名作业", 12, bold=True, color=(0.24, 0.29, 0.40), gap_after=3)
    draw_line(report_type, 9.5, color=(0.38, 0.43, 0.54), gap_after=11)

    card_top = y
    card_bottom = card_top + 72
    page.draw_rect(
        pymupdf.Rect(margin, card_top, page_width - margin, card_bottom),
        color=(0.88, 0.90, 0.95),
        fill=(0.96, 0.97, 0.99),
        width=0.8,
    )
    page.insert_text(
        (margin + 14, card_top + 30),
        f"总分  {_format_number(report.get('total_score'))} / {_format_number(report.get('full_mark'))}",
        fontname=bold_name,
        fontfile=str(bold_path),
        fontsize=17,
        color=(0.19, 0.23, 0.53),
    )
    secondary = f"字数  {report['word_count']}" if report.get("word_count") is not None else "平台批阅结果"
    page.insert_text(
        (margin + 14, card_top + 54),
        secondary,
        fontname=regular_name,
        fontfile=str(regular_path),
        fontsize=9.5,
        color=(0.40, 0.44, 0.52),
    )
    y = card_bottom + 20

    section("评分详情")
    items = report.get("items") if isinstance(report.get("items"), list) else []
    if not items:
        draw_line("平台未返回可识别的分项得分。", 10, color=(0.40, 0.44, 0.52), gap_after=7)
    for index, item in enumerate(items, 1):
        item = _mapping(item)
        title_line = f"{index}. {item.get('name') or f'评分项 {index}'}    {_format_number(item.get('score'))} / {_format_number(item.get('max_score'))}"
        draw_line(title_line, 10.5, bold=True, color=(0.16, 0.19, 0.29), gap_after=2)
        if item.get("reason"):
            draw_line(f"评分说明：{item['reason']}", 9.5, color=(0.32, 0.36, 0.44), x=margin + 12)
        if item.get("description"):
            draw_line(f"评价维度：{item['description']}", 9.5, color=(0.42, 0.46, 0.54), x=margin + 12)
        y += 6

    if report.get("overall_comment"):
        section("综合评语")
        draw_line(report["overall_comment"], 10, color=(0.27, 0.31, 0.39), gap_after=8)

    suggestions = report.get("improvement_suggestions") if isinstance(report.get("improvement_suggestions"), list) else []
    if suggestions:
        section("改进建议")
        for index, suggestion in enumerate(suggestions, 1):
            draw_line(f"{index}. {suggestion}", 10, color=(0.27, 0.31, 0.39), gap_after=3)

    page_count = document.page_count
    for page_number, footer_page in enumerate(document, 1):
        footer_y = page_height - 38
        footer_page.draw_line((margin, footer_y - 8), (page_width - margin, footer_y - 8), color=(0.87, 0.89, 0.92), width=0.6)
        footer = f"来源：第 {source_index or '未知'} 次批阅  ·  生成时间：{generated_at}  ·  {page_number}/{page_count}"
        footer_page.insert_text(
            (margin, footer_y + 2),
            footer,
            fontname=regular_name,
            fontfile=str(regular_path),
            fontsize=8,
            color=(0.50, 0.54, 0.61),
        )

    document.set_metadata({
        "title": "作业批阅报告",
        "subject": report_type,
        "creator": "个人工作台 · 作业批阅",
        "creationDate": "",
        "modDate": "",
    })
    target = Path(destination)
    target.parent.mkdir(parents=True, exist_ok=True)
    document.save(target, garbage=4, deflate=True)
    document.close()
