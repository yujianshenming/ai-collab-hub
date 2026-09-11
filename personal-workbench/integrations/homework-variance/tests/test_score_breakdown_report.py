# -*- coding: utf-8 -*-
"""Excel 导出必须保留论文/报告的逐维度评分。"""
import json

from openpyxl import load_workbook

from polymas_grade_engine import cmd_report, save_state


def test_report_includes_dimension_scores_and_coverage(tmp_path, capsys):
    cfg = {
        "out_dir": str(tmp_path),
        "excel_name": "评分表.xlsx",
        "times": 2,
        "fix_empty_answers": False,
    }
    cfg_path = tmp_path / "job.json"
    cfg_path.write_text(json.dumps(cfg, ensure_ascii=False), encoding="utf-8")
    save_state(
        cfg,
        {
            "times": 2,
            "title": "报告测试",
            "instance_nid": "instance-test",
            "course_id": "course-test",
            "done": True,
            "wall_seconds": 1.2,
            "jobs": [
                {
                    "file_index": 0,
                    "level": "论文答案",
                    "filename": "论文答案.docx",
                    "runs": [
                        {
                            "run_index": 1,
                            "phase": "done",
                            "state": "completed",
                            "total_score": 80,
                            "score_mode": "dimension",
                            "full_mark": 100,
                            "score_breakdown": [
                                {"id": "dimension:0", "name": "结构", "score": 30, "max_score": 40, "source_index": 0},
                                {"id": "dimension:1", "name": "论证", "score": 50, "max_score": 60, "source_index": 1},
                            ],
                        },
                        {
                            "run_index": 2,
                            "phase": "done",
                            "state": "completed",
                            "total_score": 84,
                            "score_mode": "dimension",
                            "full_mark": 100,
                            "score_breakdown": [
                                {"id": "dimension:0", "name": "结构", "score": 34, "max_score": 40, "source_index": 0},
                                {"id": "dimension:1", "name": "论证", "score": 50, "max_score": 60, "source_index": 1},
                            ],
                        },
                    ],
                }
            ],
        },
    )

    cmd_report(cfg_path)
    capsys.readouterr()

    workbook = load_workbook(tmp_path / "评分表.xlsx", data_only=True)
    sheet = workbook["评分表"]
    headers = [sheet.cell(1, column).value for column in range(1, 10)]
    assert headers[:3] == ["档次/学生", "评价维度", "满分"]
    assert "均值" in headers
    assert "有效轮次" in headers
    assert "数据状态" in headers
    rows = list(sheet.iter_rows(min_row=2, values_only=True))
    dimension_rows = {row[1]: row for row in rows if row[1] in {"总分", "结构", "论证"}}
    assert dimension_rows["结构"][2:5] == (40.0, 30.0, 34.0)
    assert dimension_rows["结构"][-2:] == (2, "完整")

    detail = workbook["批阅明细"]
    detail_headers = [cell.value for cell in detail[1]]
    assert "结构" in detail_headers
    assert "论证" in detail_headers

    summary = json.loads((tmp_path / "summary.json").read_text(encoding="utf-8"))
    assert summary["files"][0]["score_mode"] == "dimension"
    assert summary["files"][0]["breakdown"][0]["scores"] == [30.0, 34.0]


def test_report_upgrades_legacy_dimension_archive(tmp_path, capsys):
    cfg = {"out_dir": str(tmp_path), "excel_name": "legacy.xlsx", "times": 1}
    cfg_path = tmp_path / "job.json"
    cfg_path.write_text(json.dumps(cfg, ensure_ascii=False), encoding="utf-8")
    save_state(
        cfg,
        {
            "times": 1,
            "title": "旧任务",
            "done": True,
            "jobs": [
                {
                    "file_index": 0,
                    "level": "报告答案",
                    "filename": "报告答案.docx",
                    "runs": [{"run_index": 1, "phase": "done", "total_score": 82}],
                }
            ],
        },
    )
    runs_dir = tmp_path / "runs"
    runs_dir.mkdir()
    (runs_dir / "报告答案_run1.json").write_text(
        json.dumps(
            {
                "scores": {"total": 82, "items": {}, "max_items": {}},
                "task": {
                    "data": {
                        "artifacts": [
                            {
                                "parts": [
                                    {
                                        "data": {
                                            "totalScore": 82,
                                            "dimensionScores": [
                                                {"evaluationDimension": "结构", "dimensionScore": 32, "dimensionFullMark": 40}
                                            ],
                                        }
                                    }
                                ]
                            }
                        ]
                    }
                },
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    cmd_report(cfg_path)
    capsys.readouterr()

    workbook = load_workbook(tmp_path / "legacy.xlsx", data_only=True)
    rows = list(workbook["评分表"].iter_rows(min_row=2, values_only=True))
    structure = next(row for row in rows if row[1] == "结构")
    assert structure[2:4] == (40.0, 32.0)
