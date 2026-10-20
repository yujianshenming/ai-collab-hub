# -*- coding: utf-8 -*-
"""受保护的单作业批阅报告下载接口回归。"""
import json
from urllib.parse import unquote

from fastapi.testclient import TestClient
import pytest

import web_server


def _task_report(total=82):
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
                                        "scoreReason": "组织清楚",
                                    },
                                    {
                                        "evaluationDimension": "论证",
                                        "dimensionScore": 50,
                                        "dimensionFullMark": 60,
                                    },
                                ],
                                "comprehensiveComment": "整体表现良好。",
                                "improvementSuggestions": ["增加案例"],
                            }
                        }
                    ]
                }
            ]
        }
    }


def _write_job(root, job_id="job_report", *, status="done", with_report=True):
    job_root = root / "web_jobs" / job_id
    job_root.mkdir(parents=True, exist_ok=True)
    (job_root / "meta.json").write_text(
        json.dumps({"job_id": job_id, "title": "报告测试", "status": status}, ensure_ascii=False),
        encoding="utf-8",
    )
    run = {"run_index": 1, "phase": "done", "state": "completed", "total_score": 82}
    if with_report:
        run.update(
            {
                "score_mode": "dimension",
                "full_mark": 100,
                "score_breakdown": [
                    {"id": "dimension:0", "name": "结构", "score": 32, "max_score": 40}
                ],
            }
        )
        runs = job_root / "runs"
        runs.mkdir(exist_ok=True)
        (runs / "论文答案_run1.json").write_text(
            json.dumps({"task": _task_report()}, ensure_ascii=False), encoding="utf-8"
        )
    state = {
        "times": 1,
        "done": True,
        "jobs": [
            {
                "file_index": 0,
                "level": "论文答案",
                "filename": "论文答案.docx",
                "runs": [run],
            }
        ],
    }
    (job_root / "state.json").write_text(json.dumps(state, ensure_ascii=False), encoding="utf-8")
    return job_root


def test_download_is_token_guarded_and_lazily_generates_one_stable_report(tmp_path):
    web_server.configure_runtime(str(tmp_path), "report-test-token")
    job_root = _write_job(tmp_path)
    client = TestClient(web_server.app)

    assert client.post("/api/jobs/job_report/grading-reports/0/download").status_code == 401
    assert client.post(
        "/api/jobs/job_report/grading-reports/0/download",
        headers={"X-Workbench-Token": "wrong-token"},
    ).status_code == 401
    status = client.get("/api/jobs/job_report?token=report-test-token").json()
    assert status["progress"]["jobs"][0]["report_available"] is True
    assert status["progress"]["jobs"][0]["report_source_run_index"] == 1

    response = client.post(
        "/api/jobs/job_report/grading-reports/0/download",
        headers={"X-Workbench-Token": "report-test-token"},
    )
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/pdf")
    assert "filename*=utf-8''" in response.headers["content-disposition"]
    assert "_批阅报告.pdf" in unquote(response.headers["content-disposition"].split("filename*=utf-8''", 1)[1])
    assert response.content.startswith(b"%PDF-")
    first_pdf = response.content

    repeated = client.post(
        "/api/jobs/job_report/grading-reports/0/download",
        headers={"X-Workbench-Token": "report-test-token"},
    )
    assert repeated.status_code == 200
    assert repeated.content == first_pdf
    assert list((job_root / "reports").glob("report_*.pdf")) == [job_root / "reports" / "report_0.pdf"]
    manifest = json.loads((job_root / "reports" / "manifest.json").read_text(encoding="utf-8"))
    entry = manifest["reports"]["0"]
    assert entry["source_run_index"] == 1
    assert entry["report_status"] == "ready"
    assert "整体表现良好" not in json.dumps(manifest, ensure_ascii=False)


def test_download_rejects_out_of_range_and_untyped_total(tmp_path):
    web_server.configure_runtime(str(tmp_path), "report-test-token")
    _write_job(tmp_path, "job_total_only", with_report=False)
    client = TestClient(web_server.app)
    headers = {"X-Workbench-Token": "report-test-token"}

    missing = client.post("/api/jobs/job_total_only/grading-reports/1/download", headers=headers)
    assert missing.status_code == 404
    unavailable = client.post("/api/jobs/job_total_only/grading-reports/0/download", headers=headers)
    assert unavailable.status_code == 409
    assert "没有可识别" in unavailable.json()["detail"]
    assert not list((tmp_path / "web_jobs" / "job_total_only").glob("reports/report_*.pdf"))


def test_download_is_blocked_until_job_is_done(tmp_path):
    web_server.configure_runtime(str(tmp_path), "report-test-token")
    _write_job(tmp_path, "job_running", status="running")
    response = TestClient(web_server.app).post(
        "/api/jobs/job_running/grading-reports/0/download",
        headers={"X-Workbench-Token": "report-test-token"},
    )
    assert response.status_code == 409
    assert not (tmp_path / "web_jobs" / "job_running" / "reports").exists()


def test_report_endpoint_ignores_manifest_file_paths(tmp_path):
    web_server.configure_runtime(str(tmp_path), "report-test-token")
    job_root = _write_job(tmp_path)
    report_dir = job_root / "reports"
    report_dir.mkdir()
    (report_dir / "manifest.json").write_text(
        json.dumps(
            {
                "schema_version": "grading-report-manifest.v1",
                "reports": {
                    "0": {
                        "file_index": 0,
                        "source_run_index": 1,
                        "report_status": "ready",
                        "filename": "../../outside.pdf",
                    }
                },
            }
        ),
        encoding="utf-8",
    )

    response = TestClient(web_server.app).post(
        "/api/jobs/job_report/grading-reports/0/download",
        headers={"X-Workbench-Token": "report-test-token"},
    )

    assert response.status_code == 200
    assert (report_dir / "report_0.pdf").is_file()
    assert not (job_root.parent / "outside.pdf").exists()


def test_download_rejects_job_directory_symlink_escape(tmp_path):
    web_server.configure_runtime(str(tmp_path), "report-test-token")
    jobs_root = tmp_path / "web_jobs"
    jobs_root.mkdir(exist_ok=True)
    outside = tmp_path / "outside-job"
    outside.mkdir()
    try:
        (jobs_root / "job_link").symlink_to(outside, target_is_directory=True)
    except OSError:
        pytest.skip("当前 Windows 环境不允许创建目录符号链接")

    response = TestClient(web_server.app).post(
        "/api/jobs/job_link/grading-reports/0/download",
        headers={"X-Workbench-Token": "report-test-token"},
    )
    assert response.status_code == 404


def test_download_rejects_reports_directory_symlink_escape(tmp_path):
    web_server.configure_runtime(str(tmp_path), "report-test-token")
    job_root = _write_job(tmp_path)
    outside = tmp_path / "outside-reports"
    outside.mkdir()
    try:
        (job_root / "reports").symlink_to(outside, target_is_directory=True)
    except OSError:
        pytest.skip("当前 Windows 环境不允许创建目录符号链接")

    response = TestClient(web_server.app).post(
        "/api/jobs/job_report/grading-reports/0/download",
        headers={"X-Workbench-Token": "report-test-token"},
    )
    assert response.status_code == 500
    assert not list(outside.glob("*.pdf"))
