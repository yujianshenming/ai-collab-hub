# -*- coding: utf-8 -*-
"""单份批阅报告的解析、稳定选源与 PDF 生成回归。"""
import json

import pymupdf

import grading_report
from grading_report import (
    ensure_grading_report,
    extract_grading_report,
    get_grading_report_status,
    render_grading_report_pdf,
    select_report_source,
)


def _question_task(total=84):
    return {
        "data": {
            "artifacts": [
                {
                    "parts": [
                        {
                            "data": {
                                "totalScore": total,
                                "fullMark": 100,
                                "wordCount": 420,
                                "questionScores": [
                                    {"name": "第一题", "score": 34, "totalScore": 40, "comment": "论点明确"},
                                    {"name": "第二题", "score": None, "totalScore": 60, "comment": "<script>bad()</script><b>补充依据</b>"},
                                ],
                                "comprehensiveComment": "整体结构完整。",
                                "improvementSuggestions": ["补充来源", "强化结论"],
                            }
                        }
                    ]
                }
            ]
        }
    }


def _dimension_task(total=82):
    return {
        "data": {
            "artifacts": [
                {
                    "parts": [
                        {
                            "data": {
                                "totalScore": total,
                                "fullMark": 100,
                                "dimensionScores": [
                                    {
                                        "evaluationDimension": "结构",
                                        "dimensionScore": 32,
                                        "dimensionFullMark": 40,
                                        "scoreReason": "章节组织清晰",
                                        "evaluationDescription": "考察结构完整性",
                                    },
                                    {
                                        "evaluationDimension": "论证",
                                        "dimensionScore": 50,
                                        "dimensionFullMark": 60,
                                        "scoreReason": "证据充分",
                                    },
                                ],
                                "overallComment": "论证总体连贯。",
                                "improvementSuggestions": [{"suggestion": "补充反例"}],
                            }
                        }
                    ]
                }
            ]
        }
    }


def _write_run(root, level, index, phase, task):
    runs = root / "runs"
    runs.mkdir(exist_ok=True)
    (runs / f"{level}_run{index}.json").write_text(
        json.dumps({"task": task}, ensure_ascii=False), encoding="utf-8"
    )


def test_extracts_question_report_and_keeps_missing_scores_missing():
    report = extract_grading_report(
        _question_task(), assignment_name="第一份作业.docx", source_run_index=1
    )

    assert report["schema_version"] == "grading-report.v1"
    assert report["report_type"] == "question_item"
    assert report["total_score"] == 84
    assert report["full_mark"] == 100
    assert report["word_count"] == 420
    assert [(item["name"], item["score"], item["max_score"]) for item in report["items"]] == [
        ("第一题", 34, 40),
        ("第二题", None, 60),
    ]
    assert "bad()" not in report["items"][1]["reason"]
    assert "补充依据" in report["items"][1]["reason"]
    assert report["improvement_suggestions"] == ["补充来源", "强化结论"]


def test_extracts_dimension_report_and_rejects_invalid_score_types():
    report = extract_grading_report(_dimension_task(), assignment_name="论文.docx", source_run_index=2)
    assert report["report_type"] == "dimension"
    assert report["items"][0] == {
        "id": "dimension:0",
        "name": "结构",
        "score": 32,
        "max_score": 40,
        "reason": "章节组织清晰",
        "description": "考察结构完整性",
    }
    malformed = _dimension_task()
    malformed["data"]["artifacts"][0]["parts"][0]["data"]["totalScore"] = "82"
    assert extract_grading_report(malformed, assignment_name="论文.docx", source_run_index=2)["total_score"] is None


def test_selects_first_successful_renderable_round_and_records_only_one_pdf(tmp_path):
    level = "学生甲"
    _write_run(tmp_path, level, 1, "error", _question_task(0))
    _write_run(tmp_path, level, 2, "done", _dimension_task(82))
    _write_run(tmp_path, level, 3, "done", _dimension_task(99))
    job = {
        "level": level,
        "filename": "学生甲.docx",
        "runs": [
            {"run_index": 1, "phase": "error", "error": "failed"},
            {"run_index": 2, "phase": "done", "state": "completed", "total_score": 82},
            {"run_index": 3, "phase": "done", "state": "completed", "total_score": 99},
        ],
    }

    source = select_report_source(job, tmp_path / "runs", tmp_path)
    assert source["source_run_index"] == 2
    first = ensure_grading_report(tmp_path, job, 0)
    assert first["report_status"] == "ready"
    assert first["source_run_index"] == 2
    assert first["path"].name == "report_0.pdf"
    assert len(list((tmp_path / "reports").glob("report_*.pdf"))) == 1

    _write_run(tmp_path, level, 1, "done", _question_task(77))
    second = ensure_grading_report(tmp_path, job, 0)
    assert second["source_run_index"] == 2
    assert first["path"].read_bytes() == second["path"].read_bytes()


def test_uses_normalized_legacy_state_when_run_archive_has_no_feedback(tmp_path):
    job = {
        "level": "旧作业",
        "filename": "旧作业.pdf",
        "runs": [
            {
                "run_index": 1,
                "phase": "done",
                "state": "completed",
                "total_score": 73,
                "full_mark": 100,
                "score_mode": "question_item",
                "score_breakdown": [
                    {"id": "question:0", "name": "选择题", "score": 73, "max_score": 100}
                ],
            }
        ],
    }
    source = select_report_source(job, tmp_path / "runs", tmp_path)
    assert source["source_run_index"] == 1
    assert source["report"]["items"][0]["name"] == "选择题"


def test_status_is_unavailable_when_only_untyped_total_exists(tmp_path):
    job = {
        "level": "总分作业",
        "filename": "总分作业.docx",
        "runs": [{"run_index": 1, "phase": "done", "state": "completed", "total_score": 80}],
    }
    status = get_grading_report_status(tmp_path, job, 0)
    assert status["report_available"] is False
    assert status["report_status"] == "unavailable"


def test_pdf_embeds_cjk_font_and_contains_report_sections(tmp_path):
    report = extract_grading_report(
        _dimension_task(), assignment_name="论文批阅样例.docx", source_run_index=3
    )
    target = tmp_path / "report.pdf"
    render_grading_report_pdf(report, target)

    with pymupdf.open(target) as document:
        text = "\n".join(page.get_text() for page in document)
        assert "论文批阅样例.docx" in text
        assert "82" in text
        assert "结构" in text
        assert "论证" in text
        assert "章节组织清晰" in text
        assert "补充反例" in text
        assert "第\xa03\xa0次" in text or "第 3 次" in text
        assert document.get_page_fonts(0)


def test_pdf_paginates_long_feedback_and_keeps_tail_text(tmp_path):
    report = extract_grading_report(
        _dimension_task(), assignment_name="长评语论文.docx", source_run_index=1
    )
    report["overall_comment"] = "结构完整，论证充分。" * 1300 + "长评语末尾标记"
    target = tmp_path / "long-report.pdf"
    render_grading_report_pdf(report, target)

    with pymupdf.open(target) as document:
        text = "\n".join(page.get_text() for page in document)
        assert document.page_count > 1
        assert "长评语末尾标记" in text
        assert f"{document.page_count}/{document.page_count}" in text


def test_font_failure_is_clear_and_report_can_be_retried(tmp_path, monkeypatch):
    job = {
        "level": "论文答案",
        "filename": "论文答案.docx",
        "runs": [
            {
                "run_index": 1,
                "phase": "done",
                "state": "completed",
                "total_score": 82,
                "score_mode": "dimension",
                "score_breakdown": [{"id": "dimension:0", "name": "结构", "score": 32, "max_score": 40}],
            }
        ],
    }
    monkeypatch.setattr(
        grading_report,
        "_find_cjk_fonts",
        lambda: (_ for _ in ()).throw(RuntimeError("找不到可嵌入的中文字体；请安装字体后重试。")),
    )
    failed = ensure_grading_report(tmp_path, job, 0)
    assert failed["report_status"] == "error"
    assert "中文字体" in failed["reason"]
    assert get_grading_report_status(tmp_path, job, 0)["report_available"] is True

    monkeypatch.undo()
    retried = ensure_grading_report(tmp_path, job, 0)
    assert retried["report_status"] == "ready"
    assert retried["path"].is_file()
