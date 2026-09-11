# -*- coding: utf-8 -*-
"""评分分项 API：覆盖新状态格式与旧归档兼容路径。"""
import json

from fastapi.testclient import TestClient

import web_server


def _write_job(root, job_id, state):
    job_dir = root / "web_jobs" / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    (job_dir / "meta.json").write_text(
        json.dumps({"job_id": job_id, "title": "测试任务", "status": "done"}, ensure_ascii=False),
        encoding="utf-8",
    )
    (job_dir / "state.json").write_text(json.dumps(state, ensure_ascii=False), encoding="utf-8")
    return job_dir


def _state(runs, times=2, level="论文答案"):
    return {
        "times": times,
        "jobs": [
            {
                "file_index": 0,
                "level": level,
                "filename": f"{level}.docx",
                "runs": runs,
            }
        ],
    }


def test_score_breakdown_api_returns_dimension_round_matrix(tmp_path):
    web_server.configure_runtime(str(tmp_path), "local-test-token")
    state = _state(
        [
            {
                "run_index": 1,
                "phase": "done",
                "state": "completed",
                "total_score": 80,
                "score_mode": "dimension",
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
                "score_breakdown": [
                    {"id": "dimension:0", "name": "结构", "score": 34, "max_score": 40, "source_index": 0},
                    {"id": "dimension:1", "name": "论证", "score": 50, "max_score": 60, "source_index": 1},
                ],
            },
        ]
    )
    _write_job(tmp_path, "job_breakdown", state)
    client = TestClient(web_server.app)

    response = client.get("/api/jobs/job_breakdown/score-breakdown?file_index=0&token=local-test-token")

    assert response.status_code == 200
    body = response.json()
    assert body["score_mode"] == "dimension"
    assert body["totals"] == [80.0, 84.0]
    assert body["expected_runs"] == 2
    assert [(part["name"], part["scores"]) for part in body["parts"]] == [
        ("结构", [30.0, 34.0]),
        ("论证", [50.0, 50.0]),
    ]


def test_score_breakdown_api_reads_legacy_run_archive(tmp_path):
    web_server.configure_runtime(str(tmp_path), "local-test-token")
    job_id = "job_legacy"
    job_dir = _write_job(
        tmp_path,
        job_id,
        _state(
            [
                {
                    "run_index": 1,
                    "phase": "done",
                    "state": "completed",
                    "total_score": 82,
                    "items": {},
                }
            ],
            times=1,
        ),
    )
    runs_dir = job_dir / "runs"
    runs_dir.mkdir()
    (runs_dir / "论文答案_run1.json").write_text(
        json.dumps(
            {
                "scores": {
                    "total": 82,
                    "items": {},
                    "max_items": {},
                },
                "task": {
                    "data": {
                        "artifacts": [
                            {
                                "parts": [
                                    {
                                        "data": {
                                            "totalScore": 82,
                                            "dimensionScores": [
                                                {"evaluationDimension": "结构", "dimensionScore": 34, "dimensionFullMark": 40},
                                                {"evaluationDimension": "论证", "dimensionScore": 48, "dimensionFullMark": 60},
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
    client = TestClient(web_server.app)

    response = client.get(f"/api/jobs/{job_id}/score-breakdown?token=local-test-token")

    assert response.status_code == 200
    assert [part["name"] for part in response.json()["parts"]] == ["结构", "论证"]
    assert response.json()["parts"][0]["max_score"] == 40.0


def test_score_breakdown_api_keeps_local_token_guard(tmp_path):
    web_server.configure_runtime(str(tmp_path), "local-test-token")
    _write_job(tmp_path, "job_guard", _state([]))
    response = TestClient(web_server.app).get("/api/jobs/job_guard/score-breakdown")
    assert response.status_code == 401
