#!/usr/bin/env python3
"""
Polymas 作业批阅前端 API。

用户本机启动（推荐桌面「启动批阅台.bat」）:
  cd homework_variance_tool
  set PYTHONUTF8=1
  python web_server.py
  # 界面已迁入工作台（作业批阅视图）；本服务仅提供 API（/health 与 /api/*）

表单只需: 作业 URL + JWT + Cookie（user_nid 等自动解析）。
"""
from __future__ import annotations

import argparse
import asyncio
import hashlib
import hmac
import json
import logging
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
from datetime import datetime
from pathlib import Path
from urllib.parse import parse_qs, urlparse

LOG = logging.getLogger("homework_variance.web_server")


def _default_log_dir() -> Path:
    data_root = os.environ.get("PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_DATA", "").strip()
    base = Path(data_root).expanduser() if data_root else Path(__file__).resolve().parent / "output"
    return base / "logs"


def _setup_logging() -> None:
    """stderr + 文件双 handler；在三方库导入前初始化，保证启动失败也能落盘。"""
    if LOG.handlers:
        return
    LOG.setLevel(logging.INFO)
    formatter = logging.Formatter("%(asctime)s [%(levelname)s] %(name)s: %(message)s")
    console = logging.StreamHandler(sys.stderr)
    console.setFormatter(formatter)
    LOG.addHandler(console)
    try:
        log_dir = _default_log_dir()
        log_dir.mkdir(parents=True, exist_ok=True)
        file_handler = logging.FileHandler(log_dir / "web_server.log", encoding="utf-8")
        file_handler.setFormatter(formatter)
        LOG.addHandler(file_handler)
    except Exception:
        LOG.warning("无法创建日志文件 handler，仅输出到 stderr", exc_info=True)


_setup_logging()

try:
    from fastapi import FastAPI, File, Form, HTTPException, Query, Request, UploadFile
    from fastapi.responses import FileResponse, JSONResponse
except Exception:
    LOG.exception("依赖导入失败，侧车无法启动（请确认已安装 fastapi/uvicorn）")
    raise

from polymas_grade_engine import (
    aggregate_score_breakdown,
    extract_local_file_text,
    extract_scores,
    llm_chat,
    resolve_llm_cfg,
    score_breakdown_from_run,
)
from grading_report import (
    ensure_grading_report,
    get_grading_report_status,
    safe_download_filename,
)
from rubric_analysis import (
    MAX_TEXT,
    build_analysis_messages,
    build_sync_preview,
    normalize_analysis_payload,
    parse_json_object,
    validate_rubric,
)

ROOT = Path(__file__).resolve().parent
ENGINE = ROOT / "polymas_grade_engine.py"
DATA_ROOT = ROOT / "output"
UPLOADS = DATA_ROOT / "uploads"
JOBS = DATA_ROOT / "web_jobs"
ANALYSES = DATA_ROOT / "analyses"
ACCESS_TOKEN = ""
MAX_UPLOAD_BYTES = 50 * 1024 * 1024
MAX_UPLOAD_FILES = 100
JOB_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,80}$")
ANALYSIS_ID_RE = re.compile(r"^analysis_[A-Za-z0-9_-]{1,80}$")


def configure_runtime(data_root: str | None = None, access_token: str | None = None) -> None:
    """Configure writable data and the optional local IPC token before serving."""
    global DATA_ROOT, UPLOADS, JOBS, ANALYSES, ACCESS_TOKEN
    configured_root = data_root or os.environ.get("PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_DATA")
    DATA_ROOT = Path(configured_root).expanduser().resolve() if configured_root else ROOT / "output"
    UPLOADS = DATA_ROOT / "uploads"
    JOBS = DATA_ROOT / "web_jobs"
    ANALYSES = DATA_ROOT / "analyses"
    ACCESS_TOKEN = (access_token if access_token is not None else os.environ.get(
        "PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_TOKEN", ""
    )).strip()
    UPLOADS.mkdir(parents=True, exist_ok=True)
    JOBS.mkdir(parents=True, exist_ok=True)
    ANALYSES.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="Polymas 作业批阅控制台", version="1.1.0")

# job_id -> runtime
RUNTIME: dict[str, dict] = {}
LOCK = threading.Lock()
REPORT_LOCKS: dict[tuple[str, int], threading.Lock] = {}
REPORT_LOCKS_GUARD = threading.Lock()


@app.middleware("http")
async def local_access_guard(request: Request, call_next):
    """Protect the API when launched by the workbench without affecting standalone mode."""
    if ACCESS_TOKEN and request.url.path.startswith("/api/"):
        supplied = request.headers.get("x-workbench-token", "") or request.query_params.get("token", "")
        if not hmac.compare_digest(supplied, ACCESS_TOKEN):
            return JSONResponse({"detail": "本地服务访问令牌无效或已缺失"}, status_code=401)
    return await call_next(request)


@app.get("/health")
def health():
    return {"ok": True, "service": "homework-variance"}


def parse_homework_url(url: str) -> dict:
    """从智慧树作业页 URL 提取 course_id / instance_nid / agent_id 等。"""
    out = {
        "course_id": None,
        "instance_nid": None,
        "agent_id": None,
        "library_id": None,
        "raw": url.strip(),
    }
    if not url or not url.strip():
        return out
    u = url.strip()
    try:
        p = urlparse(u)
        qs = parse_qs(p.query)
        for key, field in (
            ("instanceNid", "instance_nid"),
            ("instanceId", "instance_nid"),
            ("agentId", "agent_id"),
            ("libraryId", "library_id"),
            ("courseId", "course_id"),
        ):
            if key in qs and qs[key]:
                out[field] = qs[key][0]
        # path: /{courseId}/resource/paper/create
        parts = [x for x in p.path.split("/") if x]
        if "resource" in parts:
            i = parts.index("resource")
            if i >= 1 and not out["course_id"]:
                out["course_id"] = parts[i - 1]
        if "agent-review" in parts:
            i = parts.index("agent-review")
            if i >= 1 and not out["course_id"]:
                out["course_id"] = parts[i - 1]
    except Exception:
        pass
    # bare instance nid
    if not out["instance_nid"] and re.fullmatch(r"[A-Za-z0-9_-]{6,}", u):
        out["instance_nid"] = u
    return out


def extract_jwt(auth_or_cookie: str) -> str:
    s = (auth_or_cookie or "").strip()
    if not s:
        return ""
    if s.lower().startswith("bearer "):
        return s[7:].strip()
    # cookie string with ai-poly=
    m = re.search(r"(?:^|;\s*)ai-poly=([^;]+)", s, flags=re.I)
    if m:
        return m.group(1).strip().strip('"')
    # raw JWT-like
    if s.count(".") >= 2 and " " not in s.split(".")[0] and len(s) > 20:
        # if entire string is jwt
        if re.fullmatch(r"[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+", s):
            return s
        # if Authorization-like free text, take first jwt-looking token
        m2 = re.search(r"(eyJ[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+)", s)
        if m2:
            return m2.group(1)
    return s


def _b64url_json(segment: str) -> dict | None:
    """Decode JWT payload segment without verifying signature."""
    import base64

    s = (segment or "").strip()
    if not s:
        return None
    pad = "=" * ((4 - len(s) % 4) % 4)
    try:
        raw = base64.urlsafe_b64decode(s + pad)
        data = json.loads(raw.decode("utf-8", errors="replace"))
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def decode_jwt_payload(token: str) -> dict | None:
    t = extract_jwt(token)
    if not t or t.count(".") < 2:
        return None
    return _b64url_json(t.split(".")[1])


def _cookie_map(cookie: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for part in (cookie or "").split(";"):
        part = part.strip()
        if not part or "=" not in part:
            continue
        k, v = part.split("=", 1)
        out[k.strip()] = v.strip()
    return out


def _parse_loose_json(raw: str) -> dict | None:
    """Parse cookie values that may be URL-encoded or use single quotes / JS object style."""
    from urllib.parse import unquote

    if not raw:
        return None
    s = unquote(raw.strip())
    # try strict JSON
    for candidate in (s, s.replace("'", '"')):
        try:
            data = json.loads(candidate)
            if isinstance(data, dict):
                return data
        except Exception:
            pass
    # AI-POLY-UINFO sometimes uses {%22key%22:...} already unquoted to {"key":...}
    # CASLOGC may look like {%22realName%22:...} with braces
    if s.startswith("{") and s.endswith("}"):
        try:
            # convert {key:val} loosely — only if already double-quoted keys
            data = json.loads(s)
            if isinstance(data, dict):
                return data
        except Exception:
            pass
    return None


def extract_user_nid(jwt: str = "", cookie: str = "", explicit: str = "") -> tuple[str, str]:
    """
    自动解析 user_nid。返回 (user_nid, source)。
    优先级：显式填写 → JWT payload → Cookie 中的用户信息字段。
    """
    if (explicit or "").strip():
        return explicit.strip(), "form"

    # 1) JWT payload: userNid / loginId / nid / userId(string)
    for raw in (jwt, cookie):
        payload = decode_jwt_payload(raw or "")
        if not payload:
            continue
        for key in ("userNid", "user_nid", "nid", "loginId", "login_id"):
            val = payload.get(key)
            if isinstance(val, str) and val.strip() and not val.isdigit():
                return val.strip(), f"jwt.{key}"
            if isinstance(val, str) and val.strip() and key in ("userNid", "nid", "loginId"):
                # nid 有时是字母数字混合；纯数字也可能是 uid，优先非纯数字
                return val.strip(), f"jwt.{key}"
        # nested userInfo
        for nest_key in ("userInfo", "user", "data"):
            nest = payload.get(nest_key)
            if isinstance(nest, dict):
                for key in ("userNid", "nid", "loginId"):
                    val = nest.get(key)
                    if isinstance(val, str) and val.strip():
                        return val.strip(), f"jwt.{nest_key}.{key}"

    # 2) Cookie map
    cmap = _cookie_map(cookie)
    # AI-POLY-UINFO / AI_POLY_UINFO 等
    for ck in list(cmap.keys()):
        if re.search(r"AI.?POLY.?UINFO|poly.?uinfo|userinfo|UINFO", ck, flags=re.I):
            data = _parse_loose_json(cmap[ck])
            if data:
                for key in ("nid", "userNid", "user_nid", "loginId"):
                    val = data.get(key)
                    if isinstance(val, str) and val.strip():
                        return val.strip(), f"cookie.{ck}.{key}"
        if re.search(r"CASLOGC|caslogc", ck, flags=re.I):
            data = _parse_loose_json(cmap[ck])
            if data:
                for key in ("nid", "userNid", "uuid"):
                    val = data.get(key)
                    # CASLOGC 的 uuid 不一定是 userNid；优先 nid
                    if key != "uuid" and isinstance(val, str) and val.strip():
                        return val.strip(), f"cookie.{ck}.{key}"

    # 3) ai-poly JWT inside cookie already handled via decode_jwt_payload(cookie)
    # 4) Regex fallback on whole cookie for "nid":"XXXX"
    m = re.search(
        r'["\'](?:userNid|user_nid|nid)["\']\s*:\s*["\']([A-Za-z0-9_-]{6,})["\']',
        cookie or "",
        flags=re.I,
    )
    if m:
        return m.group(1), "cookie.regex"

    m2 = re.search(
        r'["\'](?:userNid|user_nid|nid)["\']\s*:\s*["\']([A-Za-z0-9_-]{6,})["\']',
        jwt or "",
        flags=re.I,
    )
    if m2:
        return m2.group(1), "jwt.regex"

    return "", ""


def job_dir(job_id: str) -> Path:
    if not isinstance(job_id, str) or not JOB_ID_RE.fullmatch(job_id):
        raise HTTPException(400, "非法任务编号")
    return JOBS / job_id


def resolve_job_root(job_id: str) -> Path:
    """Resolve one web job directory and reject symlink escapes from the data root."""
    candidate = job_dir(job_id)
    try:
        data_root = DATA_ROOT.resolve()
        jobs_root = JOBS.resolve()
        if jobs_root.parent != data_root:
            raise HTTPException(500, "任务数据目录路径异常")
        resolved = candidate.resolve(strict=True)
    except FileNotFoundError as exc:
        raise HTTPException(404, f"job not found: {job_id}") from exc
    except OSError as exc:
        raise HTTPException(404, f"job not found: {job_id}") from exc
    if resolved.parent != jobs_root or not resolved.is_dir():
        raise HTTPException(404, f"job not found: {job_id}")
    return resolved


def report_lock(job_id: str, file_index: int) -> threading.Lock:
    key = (job_id, file_index)
    with REPORT_LOCKS_GUARD:
        return REPORT_LOCKS.setdefault(key, threading.Lock())


def cfg_path(job_id: str) -> Path:
    return job_dir(job_id) / "job.json"


def load_job_meta(job_id: str) -> dict:
    p = job_dir(job_id) / "meta.json"
    if not p.exists():
        raise HTTPException(404, f"job not found: {job_id}")
    return json.loads(p.read_text(encoding="utf-8"))


def save_job_meta(job_id: str, meta: dict) -> None:
    d = job_dir(job_id)
    d.mkdir(parents=True, exist_ok=True)
    (d / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2, default=str), encoding="utf-8")


def load_job_state(job_id: str) -> dict:
    path = job_dir(job_id) / "state.json"
    if not path.exists():
        raise HTTPException(404, "任务尚未生成评分状态")
    try:
        state = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise HTTPException(500, "评分状态记录损坏") from exc
    if not isinstance(state, dict):
        raise HTTPException(500, "评分状态格式不正确")
    return state


def score_record_for_run(job_id: str, job: dict, run: dict) -> dict:
    """Read current normalized fields, then fall back to a legacy run archive."""
    run = run if isinstance(run, dict) else {}
    if run.get("score_breakdown"):
        return score_breakdown_from_run(run)
    record = score_breakdown_from_run(run)
    level = str(job.get("level") or "")
    run_index = run.get("run_index")
    if not level or not isinstance(run_index, int):
        return record
    root = (job_dir(job_id) / "runs").resolve()
    candidate = (root / f"{level}_run{run_index}.json").resolve()
    if candidate.parent != root or not candidate.is_file():
        return record
    try:
        archived = json.loads(candidate.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return record
    if not isinstance(archived, dict):
        return record
    scores = archived.get("scores")
    task = archived.get("task")
    task_scores = extract_scores(task) if isinstance(task, dict) else None
    if task_scores and task_scores.get("breakdown"):
        scores = task_scores
    return score_breakdown_from_run(run, scores if isinstance(scores, dict) else task_scores)


def analysis_dir(analysis_id: str) -> Path:
    if not isinstance(analysis_id, str) or not ANALYSIS_ID_RE.fullmatch(analysis_id):
        raise HTTPException(400, "非法评分标准分析编号")
    return ANALYSES / analysis_id


def load_analysis(analysis_id: str) -> dict:
    p = analysis_dir(analysis_id) / "analysis.json"
    if not p.exists():
        raise HTTPException(404, f"analysis not found: {analysis_id}")
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise HTTPException(500, "评分标准分析记录损坏") from exc
    if not isinstance(data, dict):
        raise HTTPException(500, "评分标准分析记录格式不正确")
    return data


def save_analysis(analysis_id: str, data: dict) -> None:
    d = analysis_dir(analysis_id)
    d.mkdir(parents=True, exist_ok=True)
    target = d / "analysis.json"
    tmp = d / "analysis.json.tmp"
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
    tmp.replace(target)


def _extract_analysis_text(path: Path) -> tuple[str, list[str]]:
    """尽量提取常见文档正文；OCR 作为后续阶段，当前明确提示而不是伪造内容。"""
    suffix = path.suffix.lower()
    warnings: list[str] = []
    if suffix in {".txt", ".md", ".csv", ".docx"}:
        text = extract_local_file_text(path, max_chars=MAX_TEXT)
        return text, warnings
    if suffix == ".pdf":
        try:
            import fitz  # type: ignore

            chunks = []
            with fitz.open(path) as doc:
                for page in doc:
                    chunks.append(page.get_text("text"))
                    if sum(len(x) for x in chunks) >= MAX_TEXT:
                        break
            text = "\n".join(chunks)[:MAX_TEXT]
            if not text.strip():
                warnings.append("PDF 没有可复制文本，扫描件需要 OCR 阶段。")
            return text, warnings
        except ImportError:
            warnings.append("当前环境未安装 PDF 文本提取依赖；扫描件还需要 OCR。")
            return "", warnings
        except Exception as exc:
            warnings.append(f"PDF 文本提取失败：{type(exc).__name__}")
            return "", warnings
    if suffix == ".pptx":
        try:
            from pptx import Presentation  # type: ignore

            prs = Presentation(str(path))
            chunks = []
            for slide in prs.slides:
                for shape in slide.shapes:
                    if hasattr(shape, "text") and shape.text:
                        chunks.append(shape.text)
                if sum(len(x) for x in chunks) >= MAX_TEXT:
                    break
            return "\n".join(chunks)[:MAX_TEXT], warnings
        except ImportError:
            warnings.append("当前环境未安装 PPTX 文本提取依赖。")
            return "", warnings
        except Exception as exc:
            warnings.append(f"PPTX 文本提取失败：{type(exc).__name__}")
            return "", warnings
    if suffix in {".doc", ".ppt", ".png", ".jpg", ".jpeg"}:
        warnings.append(f"暂不支持 {suffix} 的正文/OCR 提取，请先转换为 DOCX、PDF 或 PPTX。")
        return "", warnings
    warnings.append(f"不支持的评分标准文件类型：{suffix or '无扩展名'}。")
    return "", warnings


def _safe_analysis_error(exc: Exception) -> str:
    # 不把请求体、密钥或模型原始回复写入本地记录/前端。
    return f"{type(exc).__name__}: 评分标准分析请求失败"


def resolve_job_file(job_id: str, candidate: str | Path) -> Path | None:
    """Resolve generated files without allowing metadata to escape the job directory."""
    root = job_dir(job_id).resolve()
    path = Path(candidate)
    if not path.is_absolute():
        path = root / path
    try:
        resolved = path.resolve()
        resolved.relative_to(root)
    except (OSError, ValueError):
        return None
    return resolved


# 内置 Python 为 embeddable 发行版（python311._pth → sys.path 不含脚本目录），
# 直接执行引擎脚本会找不到同目录模块；用 -c 引导恢复“脚本目录语义”。
# 与 main.js 的 HOMEWORK_VARIANCE_SCRIPT_BOOTSTRAP 保持同步（两处语义必须一致）。
_ENGINE_BOOTSTRAP = (
    "import os, runpy, sys;"
    " script = sys.argv[1];"
    " sys.argv = sys.argv[1:];"
    " sys.path.insert(0, os.path.dirname(os.path.abspath(script)));"
    " runpy.run_path(script, run_name='__main__')"
)


def engine_cmd(*args: str) -> list[str]:
    return [sys.executable, "-c", _ENGINE_BOOTSTRAP, str(ENGINE), *args]


def _engine_env() -> dict:
    """子进程强制 UTF-8，避免 Windows 下中文文件名/level 乱码。"""
    import os

    env = os.environ.copy()
    env["PYTHONIOENCODING"] = "utf-8"
    env["PYTHONUTF8"] = "1"
    # 部分 Windows 终端仍按系统代码页读管道；明确声明
    env.setdefault("LANG", "C.UTF-8")
    env.setdefault("LC_ALL", "C.UTF-8")
    env.setdefault("PERSONAL_WORKBENCH_HOMEWORK_VARIANCE_SECRETS", str(DATA_ROOT / "secrets.json"))
    return env


def run_engine(job_id: str, *args: str, timeout: float = 120) -> dict:
    cp = cfg_path(job_id)
    cmd = engine_cmd(*args, "--config", str(cp))
    try:
        r = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=timeout,
            cwd=str(ROOT),
            encoding="utf-8",
            errors="replace",
            env=_engine_env(),
        )
        return {
            "returncode": r.returncode,
            "stdout": r.stdout,
            "stderr": r.stderr,
        }
    except subprocess.TimeoutExpired as e:
        out = e.stdout
        if isinstance(out, bytes):
            out = out.decode("utf-8", errors="replace")
        return {
            "returncode": -1,
            "stdout": out or "",
            "stderr": f"timeout after {timeout}s",
        }


def worker_loop(job_id: str) -> None:
    with LOCK:
        rt = RUNTIME.get(job_id)
        if not rt:
            return
        rt["status"] = "running"
        rt["message"] = "批阅中…"
        rt["started_at"] = time.time()
    save_job_meta(job_id, {**load_job_meta(job_id), "status": "running"})

    try:
        # init
        res = run_engine(job_id, "init", timeout=90)
        if res["returncode"] != 0:
            raise RuntimeError(f"init failed: {res['stderr'] or res['stdout']}")
        with LOCK:
            RUNTIME[job_id]["logs"].append(res["stdout"][-2000:])
            RUNTIME[job_id]["message"] = "初始化完成，开始轮询批阅"

        # loop next until done
        for _ in range(500):
            with LOCK:
                if RUNTIME.get(job_id, {}).get("cancel"):
                    RUNTIME[job_id]["status"] = "cancelled"
                    RUNTIME[job_id]["message"] = "已取消"
                    save_job_meta(job_id, {**load_job_meta(job_id), "status": "cancelled"})
                    return
            res = run_engine(job_id, "next", timeout=90)
            out = res["stdout"] or ""
            err = res["stderr"] or ""
            with LOCK:
                RUNTIME[job_id]["logs"].append((out + err)[-3000:])
                if len(RUNTIME[job_id]["logs"]) > 80:
                    RUNTIME[job_id]["logs"] = RUNTIME[job_id]["logs"][-80:]
            # status snapshot
            st = run_engine(job_id, "status", timeout=30)
            try:
                # last JSON object in stdout
                text = st["stdout"] or ""
                # find outermost {
                idx = text.find("{")
                if idx >= 0:
                    info = json.loads(text[idx:])
                    with LOCK:
                        RUNTIME[job_id]["progress"] = info
                        RUNTIME[job_id]["message"] = f"进度 {info.get('progress')}  wall≈{info.get('wall_so_far')}s"
                    if info.get("done"):
                        break
            except Exception:
                pass
            if res["returncode"] not in (0, 3) and "still_polling" not in out:
                # soft fail: check if all done
                pass
            time.sleep(0.3)

        # report
        rep = run_engine(job_id, "report", timeout=60)
        with LOCK:
            RUNTIME[job_id]["logs"].append(rep["stdout"][-2000:])
        excel = None
        try:
            text = rep["stdout"] or ""
            idx = text.find("{")
            if idx >= 0:
                info = json.loads(text[idx:])
                excel = info.get("excel")
                with LOCK:
                    RUNTIME[job_id]["excel"] = excel
                    RUNTIME[job_id]["summary"] = info.get("files")
        except Exception:
            pass
        # find excel if path missing
        if not excel:
            outs = list(job_dir(job_id).glob("*.xlsx"))
            if outs:
                excel = str(outs[0])
                with LOCK:
                    RUNTIME[job_id]["excel"] = excel

        with LOCK:
            RUNTIME[job_id]["status"] = "done"
            RUNTIME[job_id]["message"] = "批阅完成"
            RUNTIME[job_id]["finished_at"] = time.time()
        meta = load_job_meta(job_id)
        meta["status"] = "done"
        meta["excel"] = excel
        meta["finished_at"] = datetime.now().isoformat(timespec="seconds")
        save_job_meta(job_id, meta)
    except Exception as e:
        LOG.exception("worker_loop 异常终止 (job_id=%s)", job_id)
        with LOCK:
            RUNTIME[job_id]["status"] = "error"
            RUNTIME[job_id]["message"] = str(e)
            RUNTIME[job_id]["logs"].append(f"ERROR: {e}")
        try:
            meta = load_job_meta(job_id)
            meta["status"] = "error"
            meta["error"] = str(e)
            save_job_meta(job_id, meta)
        except Exception:
            pass


@app.post("/api/parse-url")
def api_parse_url(body: dict):
    """从 URL + JWT + Cookie 自动解析作业上下文与 user_nid。"""
    url = body.get("url") or ""
    jwt = body.get("jwt") or ""
    cookie = body.get("cookie") or ""
    parsed = parse_homework_url(url)
    token = extract_jwt(jwt) or extract_jwt(cookie)
    uid, uid_src = extract_user_nid(jwt=jwt or token, cookie=cookie)
    return {
        **parsed,
        "jwt_extracted": bool(token),
        "user_nid": uid or None,
        "user_nid_source": uid_src or None,
    }


ANALYSIS_EXTENSIONS = {".txt", ".md", ".csv", ".docx", ".pdf", ".pptx", ".doc", ".ppt", ".png", ".jpg", ".jpeg"}


def _analyze_source(path: Path, file_name: str, expected_total: str, parsed_target: dict) -> dict:
    text, extraction_warnings = _extract_analysis_text(path)
    if not text.strip():
        detail = "；".join(extraction_warnings) or "没有提取到正文文本。"
        raise RuntimeError(f"无法分析评分标准文件：{detail}")
    llm_cfg = resolve_llm_cfg({})
    if not llm_cfg:
        raise RuntimeError("未配置评分标准分析模型，请在 secrets.json 或 POLY_LLM_API_KEY 中配置。")
    content = llm_chat(
        llm_cfg,
        build_analysis_messages(text, file_name=file_name, expected_total=expected_total),
        temperature=0.1,
        max_tokens=12000,
    )
    raw = parse_json_object(content)
    rubric = normalize_analysis_payload(raw, source_text=text, file_name=file_name)
    rubric["model"] = llm_cfg.get("model", "")
    rubric["warnings"] = list(dict.fromkeys(extraction_warnings + rubric.get("warnings", [])))
    return {"rubric": rubric, "extraction_warnings": extraction_warnings, "source_text": text, "target": parsed_target}


@app.post("/api/analyses")
async def create_analysis(
    source_file: UploadFile = File(...),
    expected_total: str = Form(""),
    url: str = Form(""),
):
    """上传评分标准来源，分类并生成题卷/报告结构化草稿。

    此接口不接收 JWT/Cookie：分析本身不需要平台会话，避免把凭证带进
    LLM 请求或分析记录。平台凭证仍只在创建批阅任务时使用。
    """
    file_name = Path(source_file.filename or "rubric.txt").name
    suffix = Path(file_name).suffix.lower()
    if suffix not in ANALYSIS_EXTENSIONS:
        raise HTTPException(415, "评分标准文件仅支持 TXT、MD、CSV、DOCX、PDF、PPTX（图片/旧格式需转换或 OCR）")
    content = await source_file.read(MAX_UPLOAD_BYTES + 1)
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, f"评分标准文件不能超过 {MAX_UPLOAD_BYTES // (1024 * 1024)} MB")
    analysis_id = "analysis_" + datetime.now().strftime("%Y%m%d_%H%M%S") + "_" + uuid.uuid4().hex[:8]
    d = analysis_dir(analysis_id)
    d.mkdir(parents=True, exist_ok=True)
    stored = d / ("source" + suffix if suffix else "source.bin")
    stored.write_bytes(content)
    parsed_target = parse_homework_url(url)
    # 不把可能含 query token 的原始 URL 写入分析记录；只保留路由所需的 ID。
    target = {key: parsed_target.get(key) for key in ("course_id", "instance_nid", "agent_id", "library_id")}
    try:
        result = await asyncio.to_thread(_analyze_source, stored, file_name, expected_total, target)
    except RuntimeError as exc:
        # 删除只属于本次请求的临时分析目录，避免失败文件无限堆积。
        shutil.rmtree(d, ignore_errors=True)
        message = str(exc)
        if message.startswith("未配置"):
            raise HTTPException(503, message) from exc
        raise HTTPException(422, message) from exc
    except Exception as exc:
        LOG.exception("评分标准分析失败 (analysis_id=%s)", analysis_id)
        shutil.rmtree(d, ignore_errors=True)
        raise HTTPException(502, _safe_analysis_error(exc)) from exc

    extracted = result.pop("source_text")
    (d / "extracted.txt").write_text(extracted, encoding="utf-8")
    record = {
        "analysis_id": analysis_id,
        "status": "ready",
        "approved": False,
        "sync_allowed": False,
        "created_at": datetime.now().isoformat(timespec="seconds"),
        "source": {
            "name": file_name,
            "bytes": len(content),
            "sha256": hashlib.sha256(content).hexdigest(),
            "stored": stored.name,
        },
        "target": result["target"],
        "extraction_warnings": result["extraction_warnings"],
        "rubric": result["rubric"],
    }
    save_analysis(analysis_id, record)
    return record


@app.get("/api/analyses/{analysis_id}")
def get_analysis(analysis_id: str):
    return load_analysis(analysis_id)


@app.patch("/api/analyses/{analysis_id}")
def update_analysis(analysis_id: str, body: dict):
    record = load_analysis(analysis_id)
    rubric = body.get("rubric") if isinstance(body, dict) else None
    if not isinstance(rubric, dict):
        raise HTTPException(400, "请求中缺少 rubric 对象")
    normalized = normalize_analysis_payload(
        rubric,
        file_name=(record.get("source") or {}).get("name", ""),
    )
    # 编辑器只允许修改结构化草稿，不允许从请求体改变来源文件或目标凭证。
    record["rubric"] = normalized
    record["approved"] = False
    record["sync_allowed"] = False
    record.pop("approval", None)
    record["updated_at"] = datetime.now().isoformat(timespec="seconds")
    save_analysis(analysis_id, record)
    return record


@app.post("/api/analyses/{analysis_id}/approve")
def approve_analysis(analysis_id: str):
    record = load_analysis(analysis_id)
    rubric = record.get("rubric")
    errors = validate_rubric(rubric)
    if errors:
        raise HTTPException(422, {"message": "评分标准还不能确认", "errors": errors})
    confidence = float((rubric or {}).get("confidence") or 0)
    record["approved"] = True
    record["sync_allowed"] = confidence >= 0.60
    record["approval"] = {
        "approved_at": datetime.now().isoformat(timespec="seconds"),
        "confidence": confidence,
        "requires_manual_type_review": confidence < 0.85,
        "sync_blocked_reason": "置信度低于 0.60" if confidence < 0.60 else None,
    }
    record["status"] = "approved"
    save_analysis(analysis_id, record)
    return record


@app.post("/api/analyses/{analysis_id}/sync-preview")
def analysis_sync_preview(analysis_id: str):
    record = load_analysis(analysis_id)
    if not record.get("approved"):
        raise HTTPException(409, "请先人工确认评分标准")
    preview = build_sync_preview(record.get("rubric"))
    preview["analysis_id"] = analysis_id
    preview["sync_allowed"] = bool(record.get("sync_allowed"))
    if not record.get("sync_allowed"):
        preview["reason"] = "识别置信度低于 0.60，已阻止平台写回；请重新核对或手工编辑。"
    return preview


@app.post("/api/analyses/{analysis_id}/sync")
def sync_analysis(analysis_id: str):
    """保留显式写回入口；平台协议未确认前绝不猜测远端字段或发起写入。"""
    record = load_analysis(analysis_id)
    preview = build_sync_preview(record.get("rubric"))
    preview["analysis_id"] = analysis_id
    preview["sync_allowed"] = False
    raise HTTPException(
        409,
        {
            "message": "平台评分标准写回尚未启用",
            "reason": preview["reason"],
            "preview": preview,
        },
    )


@app.post("/api/jobs")
async def create_job(
    title: str = Form(""),
    url: str = Form(""),
    instance_nid: str = Form(""),
    agent_id: str = Form(""),
    course_id: str = Form(""),
    user_nid: str = Form(""),
    jwt: str = Form(""),
    cookie: str = Form(""),
    times: int = Form(3),
    poll_interval: float = Form(3.0),
    fix_empty_answers: str = Form("true"),
    bust_cache: str = Form("true"),
    analysis_id: str = Form(""),
    files: list[UploadFile] = File(...),
):
    if not files:
        raise HTTPException(400, "请至少上传一份作业文件")
    if len(files) > MAX_UPLOAD_FILES:
        raise HTTPException(413, f"一次最多上传 {MAX_UPLOAD_FILES} 个文件")
    parsed = parse_homework_url(url)
    inst = (instance_nid or "").strip() or parsed.get("instance_nid") or ""
    ag = (agent_id or "").strip() or parsed.get("agent_id") or "zsxGPgjvWx"
    cid = (course_id or "").strip() or parsed.get("course_id") or ""
    if not inst:
        raise HTTPException(400, "缺少 instance_nid：请粘贴完整作业页 URL")
    token = extract_jwt(jwt) or extract_jwt(cookie)
    if not token:
        raise HTTPException(400, "请填写 JWT 或 Cookie（含 ai-poly）")

    uid, uid_src = extract_user_nid(jwt=jwt or token, cookie=cookie, explicit=user_nid)
    if not uid:
        raise HTTPException(
            400,
            "无法从 JWT/Cookie 自动解析 user_nid。请确认 Cookie 含 AI-POLY-UINFO 或 JWT payload 含 userNid",
        )
    try:
        times = max(1, min(int(times), 20))
        poll_interval = max(0.5, min(float(poll_interval), 60.0))
    except (TypeError, ValueError):
        raise HTTPException(400, "批阅次数或轮询间隔无效")
    fix_flag = str(fix_empty_answers or "true").strip().lower() in {"1", "true", "yes", "on"}
    bust_flag = str(bust_cache or "true").strip().lower() in {"1", "true", "yes", "on"}

    rubric_record = None
    if (analysis_id or "").strip():
        rubric_record = load_analysis(analysis_id.strip())
        if not rubric_record.get("approved"):
            raise HTTPException(409, "评分标准分析尚未人工确认")
        if not isinstance(rubric_record.get("rubric"), dict):
            raise HTTPException(422, "评分标准分析记录缺少 rubric")

    job_id = datetime.now().strftime("%Y%m%d_%H%M%S") + "_" + uuid.uuid4().hex[:6]
    d = job_dir(job_id)
    d.mkdir(parents=True, exist_ok=True)
    files_dir = d / "files"
    files_dir.mkdir(exist_ok=True)

    file_entries = []
    for uf in files:
        name = Path(uf.filename or "file.docx").name
        if name in {"", ".", ".."}:
            name = "file.docx"
        dest = files_dir / name
        if dest.exists():
            dest = files_dir / f"{dest.stem}_{uuid.uuid4().hex[:4]}{dest.suffix}"
        content = await uf.read(MAX_UPLOAD_BYTES + 1)
        if len(content) > MAX_UPLOAD_BYTES:
            raise HTTPException(413, f"单个文件不能超过 {MAX_UPLOAD_BYTES // (1024 * 1024)} MB")
        dest.write_bytes(content)
        file_entries.append({"label": dest.stem, "path": str(dest)})

    cookie_val = (cookie or "").strip()
    if "ai-poly=" not in cookie_val:
        cookie_val = f"ai-poly={token}" + (f"; {cookie_val}" if cookie_val else "")

    cfg = {
        "title": title or f"批阅任务 {job_id}",
        "instance_nid": inst,
        "agent_id": ag,
        "course_id": cid,
        "user_nid": uid,
        "auth": {"jwt": token, "cookie": cookie_val},
        "times": times,
        "poll_interval": float(poll_interval),
        "fix_empty_answers": fix_flag,
        "bust_cache": bust_flag,
        "out_dir": str(d),
        "excel_name": f"评分表_{job_id}.xlsx",
        "files": file_entries,
    }
    if rubric_record:
        cfg["rubric_analysis_id"] = rubric_record["analysis_id"]
        cfg["rubric"] = rubric_record["rubric"]
        cfg["rubric_approval"] = rubric_record.get("approval") or {}
    # LLM 凭证不进 job.json（防泄漏进 output）；引擎从 secrets.json / 环境变量读取
    cfg_path(job_id).write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")

    meta = {
        "job_id": job_id,
        "title": cfg["title"],
        "instance_nid": inst,
        "agent_id": ag,
        "course_id": cid,
        "user_nid": uid,
        "user_nid_source": uid_src,
        "times": times,
        "fix_empty_answers": fix_flag,
        "bust_cache": bust_flag,
        "files": [{"label": f["label"], "name": Path(f["path"]).name} for f in file_entries],
        "status": "created",
        "created_at": datetime.now().isoformat(timespec="seconds"),
        "excel": None,
    }
    if rubric_record:
        meta.update({
            "analysis_id": rubric_record["analysis_id"],
            "rubric_type": (rubric_record.get("rubric") or {}).get("document_type"),
            "rubric_items": len((rubric_record.get("rubric") or {}).get("items") or []),
            "rubric_total": (rubric_record.get("rubric") or {}).get("expected_total_score"),
            "rubric_reviewed": True,
        })
    save_job_meta(job_id, meta)

    with LOCK:
        RUNTIME[job_id] = {
            "status": "created",
            "message": f"已创建（user_nid={uid} ← {uid_src}"
            + ("，空题LLM回填开" if fix_flag else "，空题回填关")
            + "），等待启动",
            "logs": [],
            "progress": None,
            "excel": None,
            "summary": None,
            "cancel": False,
        }

    return {"job_id": job_id, "meta": meta}


@app.post("/api/jobs/{job_id}/start")
def start_job(job_id: str):
    meta = load_job_meta(job_id)
    with LOCK:
        rt = RUNTIME.get(job_id)
        if rt and rt.get("status") in {"running", "starting"}:
            return {"ok": True, "message": "已在运行"}
        if not rt:
            RUNTIME[job_id] = {
                "status": "starting",
                "message": "",
                "logs": [],
                "progress": None,
                "excel": None,
                "summary": None,
                "cancel": False,
            }
        else:
            RUNTIME[job_id]["status"] = "starting"
        RUNTIME[job_id]["cancel"] = False
    t = threading.Thread(target=worker_loop, args=(job_id,), daemon=True)
    t.start()
    return {"ok": True, "job_id": job_id}


@app.post("/api/jobs/{job_id}/cancel")
def cancel_job(job_id: str):
    with LOCK:
        if job_id in RUNTIME:
            RUNTIME[job_id]["cancel"] = True
            RUNTIME[job_id]["message"] = "取消中…"
    return {"ok": True}


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str):
    meta = load_job_meta(job_id)
    with LOCK:
        rt = RUNTIME.get(job_id, {})
    progress = rt.get("progress")
    status = rt.get("status") or meta.get("status")
    sp = job_dir(job_id) / "state.json"
    if sp.exists():
        try:
            st = load_job_state(job_id)
            state_jobs = st.get("jobs") or []
            if not progress:
                done_runs = sum(1 for j in state_jobs for r in j.get("runs", []) if r.get("phase") == "done")
                total_runs = len(state_jobs) * int(st.get("times") or 3)
                progress = {
                    "done": st.get("done"),
                    "progress": f"{done_runs}/{total_runs}",
                    "progress_num": done_runs,
                    "progress_den": total_runs,
                    "jobs": [],
                }
            if isinstance(progress, dict):
                existing_jobs = {
                    item.get("file_index", index): item
                    for index, item in enumerate(progress.get("jobs") or [])
                    if isinstance(item, dict)
                }
                progress_jobs = []
                for index, assignment in enumerate(state_jobs):
                    file_index = assignment.get("file_index", index)
                    if not isinstance(file_index, int) or file_index < 0:
                        file_index = index
                    runs = assignment.get("runs") or []
                    item = dict(existing_jobs.get(file_index) or {})
                    item.update(
                        {
                            "file_index": file_index,
                            "level": item.get("level") or assignment.get("level"),
                            "filename": item.get("filename") or assignment.get("filename"),
                            "scores": item.get("scores") or [run.get("total_score") for run in runs],
                            "score_mode": item.get("score_mode") or next(
                                (run.get("score_mode") for run in runs if run.get("score_mode") and run.get("score_mode") != "total_only"),
                                "total_only",
                            ),
                            "breakdown_count": item.get("breakdown_count") or max(
                                (len(run.get("score_breakdown") or run.get("items") or {}) for run in runs),
                                default=0,
                            ),
                        }
                    )
                    if status == "done":
                        report_status = get_grading_report_status(job_dir(job_id), assignment, file_index)
                        item.update(
                            {
                                "report_available": report_status["report_available"],
                                "report_status": report_status["report_status"],
                                "report_source_run_index": report_status["report_source_run_index"],
                                "report_reason": report_status.get("reason", ""),
                            }
                        )
                    else:
                        item.update(
                            {
                                "report_available": False,
                                "report_status": "pending",
                                "report_source_run_index": None,
                            }
                        )
                    progress_jobs.append(item)
                progress = {**progress, "jobs": progress_jobs}
        except Exception:
            pass
    return {
        "meta": meta,
        "status": status,
        "message": rt.get("message") or "",
        "progress": progress,
        "excel": rt.get("excel") or meta.get("excel"),
        "summary": rt.get("summary"),
        "logs": (rt.get("logs") or [])[-30:],
    }


@app.get("/api/jobs/{job_id}/score-breakdown")
def get_score_breakdown(job_id: str, file_index: int = Query(0, ge=0)):
    load_job_meta(job_id)
    state = load_job_state(job_id)
    jobs = state.get("jobs") or []
    if file_index >= len(jobs):
        raise HTTPException(404, "答卷编号不存在")
    job = jobs[file_index]
    raw_runs = job.get("runs") or []
    records = []
    run_rows = []
    for run in raw_runs:
        record = score_record_for_run(job_id, job, run)
        records.append(
            {
                "schema_version": record["schema_version"],
                "score_mode": record["score_mode"],
                "total": record["total"],
                "full_mark": record["full_mark"],
                "breakdown": record["breakdown"],
                "warnings": record["warnings"],
            }
        )
        run_rows.append(
            {
                "run_index": run.get("run_index"),
                "state": run.get("state"),
                "phase": run.get("phase"),
                "total": record["total"],
                "warnings": record["warnings"],
            }
        )
    aggregate = aggregate_score_breakdown(records, int(state.get("times") or len(raw_runs) or 0))
    return {
        "schema_version": aggregate["schema_version"],
        "file_index": file_index,
        "level": job.get("level"),
        "filename": job.get("filename"),
        "score_mode": aggregate["score_mode"],
        "full_mark": aggregate["full_mark"],
        "totals": aggregate["totals"],
        "mean": aggregate["mean"],
        "variance": aggregate["variance"],
        "valid_runs": aggregate["valid_runs"],
        "expected_runs": aggregate["expected_runs"],
        "parts": aggregate["parts"],
        "warnings": aggregate["warnings"],
        "runs": run_rows,
    }


@app.post("/api/jobs/{job_id}/grading-reports/{file_index}/download")
def download_grading_report(job_id: str, file_index: int):
    if file_index < 0:
        raise HTTPException(422, "答卷编号不能为负数")
    root = resolve_job_root(job_id)
    meta_path = root / "meta.json"
    state_path = root / "state.json"
    if meta_path.is_symlink() or meta_path.resolve().parent != root:
        raise HTTPException(404, "任务记录不存在")
    if state_path.is_symlink() or state_path.resolve().parent != root or not state_path.is_file():
        raise HTTPException(404, "任务尚未生成评分状态")
    meta = load_job_meta(job_id)
    with LOCK:
        runtime_status = RUNTIME.get(job_id, {}).get("status")
    if (runtime_status or meta.get("status")) != "done":
        raise HTTPException(409, "批阅尚未完成，暂不能下载报告")
    state = load_job_state(job_id)
    jobs = state.get("jobs") or []
    if file_index >= len(jobs):
        raise HTTPException(404, "答卷编号不存在")
    assignment = jobs[file_index]
    if not isinstance(assignment, dict):
        raise HTTPException(404, "答卷记录不存在")

    with report_lock(job_id, file_index):
        try:
            result = ensure_grading_report(root, assignment, file_index)
        except (OSError, ValueError) as exc:
            raise HTTPException(500, "批阅报告记录损坏或保存失败") from exc
        if result["report_status"] == "unavailable":
            raise HTTPException(409, result.get("reason") or "该答卷没有可下载的批阅报告")
        if result["report_status"] != "ready" or not result.get("path"):
            raise HTTPException(500, result.get("reason") or "批阅报告生成失败，请重试")
        report_dir = (root / "reports").resolve()
        report_path = Path(result["path"]).resolve()
        if report_dir.parent != root or report_path.parent != report_dir or not report_path.is_file():
            raise HTTPException(404, "批阅报告文件不存在")

    return FileResponse(
        report_path,
        filename=safe_download_filename(assignment.get("filename") or assignment.get("level")),
        media_type="application/pdf",
    )


@app.get("/api/jobs")
def list_jobs():
    items = []
    if not JOBS.exists():
        return {"jobs": []}
    for d in sorted(JOBS.iterdir(), reverse=True):
        if not d.is_dir():
            continue
        mp = d / "meta.json"
        if not mp.exists():
            continue
        try:
            meta = json.loads(mp.read_text(encoding="utf-8"))
            with LOCK:
                rt = RUNTIME.get(meta["job_id"], {})
            items.append(
                {
                    "job_id": meta["job_id"],
                    "title": meta.get("title"),
                    "status": rt.get("status") or meta.get("status"),
                    "created_at": meta.get("created_at"),
                    "files": meta.get("files"),
                    "times": meta.get("times"),
                    "analysis_id": meta.get("analysis_id"),
                    "rubric_type": meta.get("rubric_type"),
                }
            )
        except Exception:
            continue
    return {"jobs": items[:50]}


@app.get("/api/jobs/{job_id}/excel")
def download_excel(job_id: str):
    meta = load_job_meta(job_id)
    excel = meta.get("excel")
    with LOCK:
        rt = RUNTIME.get(job_id, {})
        if rt.get("excel"):
            excel = rt["excel"]
    if not excel:
        candidates = list(job_dir(job_id).glob("*.xlsx"))
        if candidates:
            excel = str(candidates[0])
    excel_path = resolve_job_file(job_id, excel) if excel else None
    if not excel_path or not excel_path.is_file():
        raise HTTPException(404, "评分表尚未生成")
    return FileResponse(
        excel_path,
        filename=excel_path.name,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )


@app.get("/api/jobs/{job_id}/summary")
def get_summary(job_id: str):
    sp = job_dir(job_id) / "summary.json"
    if not sp.exists():
        raise HTTPException(404, "summary not ready")
    return json.loads(sp.read_text(encoding="utf-8"))


@app.delete("/api/jobs/{job_id}")
def delete_job(job_id: str):
    with LOCK:
        if job_id in RUNTIME and RUNTIME[job_id].get("status") == "running":
            raise HTTPException(400, "任务运行中，请先取消")
        RUNTIME.pop(job_id, None)
    d = job_dir(job_id)
    if d.exists():
        shutil.rmtree(d, ignore_errors=True)
    return {"ok": True}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Run the local homework variance service")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--data-root", default="")
    parser.add_argument("--auth-token", default=None)
    args = parser.parse_args()
    try:
        import uvicorn

        configure_runtime(args.data_root or None, args.auth_token)
        LOG.info("Polymas 作业批阅控制台启动 http://%s:%s data_root=%s", args.host, args.port, DATA_ROOT)
        print("=" * 50)
        print("  Polymas 作业批阅 API 服务")
        print(f"  界面已迁入工作台（作业批阅视图）；本服务仅提供 API: http://{args.host}:{args.port}", flush=True)
        print("=" * 50)
        uvicorn.run(app, host=args.host, port=args.port, log_level="info")
    except Exception:
        LOG.exception("侧车启动失败 (host=%s port=%s data_root=%s)", args.host, args.port, args.data_root or "-")
        raise
