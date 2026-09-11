# -*- coding: utf-8 -*-
import json

import pytest
from fastapi.testclient import TestClient

import web_server


@pytest.fixture()
def api(tmp_path, monkeypatch):
    web_server.configure_runtime(str(tmp_path), "local-test-token")
    monkeypatch.setattr(web_server, "resolve_llm_cfg", lambda cfg: {"api_key": "fake", "base_url": "http://fake", "model": "test-model"})
    monkeypatch.setattr(
        web_server,
        "llm_chat",
        lambda *args, **kwargs: json.dumps(
            {
                "document_type": "report",
                "confidence": 0.92,
                "title": "报告评分表",
                "summary": "按维度评价",
                "items": [
                    {
                        "dimension_name": "结构",
                        "score": 25,
                        "dimension_description": "结构完整",
                        "source_evidence": ["评分表第 1 页"],
                    }
                ],
            },
            ensure_ascii=False,
        ),
    )
    return TestClient(web_server.app), tmp_path


def test_analysis_api_requires_local_token(api):
    client, _ = api
    response = client.get("/api/analyses/analysis_missing")
    assert response.status_code == 401


def test_analysis_api_roundtrip_and_preview_does_not_store_url_query(api):
    client, root = api
    response = client.post(
        "/api/analyses?token=local-test-token",
        data={"url": "https://x.example/course/resource/paper?instanceNid=i-123&token=secret-query"},
        files={"source_file": ("rubric.txt", "结构完整，满分 25 分", "text/plain")},
    )
    assert response.status_code == 200
    record = response.json()
    assert record["rubric"]["document_type"] == "report"
    assert record["target"]["instance_nid"] == "i-123"
    analysis_id = record["analysis_id"]

    approved = client.post(f"/api/analyses/{analysis_id}/approve?token=local-test-token")
    assert approved.status_code == 200
    assert approved.json()["approved"] is True

    preview = client.post(f"/api/analyses/{analysis_id}/sync-preview?token=local-test-token")
    assert preview.status_code == 200
    assert preview.json()["mappings"][0]["target"] == "维度评分"

    stored = (root / "analyses" / analysis_id / "analysis.json").read_text(encoding="utf-8")
    assert "secret-query" not in stored
    assert "Authorization" not in stored
    assert "Cookie" not in stored


def test_low_confidence_can_be_reviewed_but_preview_is_not_syncable(api, monkeypatch):
    client, _ = api
    monkeypatch.setattr(
        web_server,
        "llm_chat",
        lambda *args, **kwargs: '{"document_type":"report","confidence":0.5,"items":[{"dimension_name":"结构","score":10,"source_evidence":["页 1"]}]}',
    )
    response = client.post(
        "/api/analyses?token=local-test-token",
        files={"source_file": ("rubric.txt", "结构 10 分", "text/plain")},
    )
    analysis_id = response.json()["analysis_id"]
    approved = client.post(f"/api/analyses/{analysis_id}/approve?token=local-test-token")
    assert approved.status_code == 200
    assert approved.json()["sync_allowed"] is False
    preview = client.post(f"/api/analyses/{analysis_id}/sync-preview?token=local-test-token")
    assert preview.status_code == 200
    assert preview.json()["sync_allowed"] is False


def test_analysis_id_path_is_bounded(api):
    client, _ = api
    response = client.get("/api/analyses/../secrets?token=local-test-token")
    assert response.status_code in {400, 404}

