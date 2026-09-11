# hermes_agent.py 纯函数单测（无需网络/依赖，对应 CODE_REVIEW_STANDARD §4.1 测试要求）
from hermes_agent import (
    ChatTurn,
    Evaluation,
    Evaluator,
    HarnessResult,
    HarnessRound,
    HermesAgent,
    normalize_dialogue_output,
    get_card_transition_word,
    compile_card_prompt,
    result_to_dict,
    summarize_document,
)
import hermes_agent as hermes_agent_module


class _EvaluatorLLM:
    provider = "openai-compatible:test-model"

    def __init__(self, response: str) -> None:
        self.response = response

    def chat(self, messages: list[dict[str, str]]) -> str:
        return self.response


def _evaluate(response: str) -> Evaluation:
    evaluator = Evaluator(_EvaluatorLLM(response))
    return evaluator.evaluate([ChatTurn("Student", "student", "回答")], "训练提示词")


def test_evaluator_parses_valid_model_output():
    evaluation = _evaluate(
        '{"score": 92, "dimensions": {"objective_alignment": 90}, '
        '"diagnosis": ["目标清晰"], "recommendations": ["保持当前结构"]}'
    )

    assert evaluation.status == "completed"
    assert evaluation.error is None
    assert evaluation.score == 92
    assert evaluation.dimensions == {"objective_alignment": 90}


def test_evaluator_reports_malformed_model_output_without_fake_score():
    evaluation = _evaluate("not valid json")

    assert evaluation.status == "failed"
    assert evaluation.score is None
    assert evaluation.dimensions == {}
    assert evaluation.error and "JSON" in evaluation.error


def test_evaluator_reports_missing_model_fields_without_fake_score():
    evaluation = _evaluate('{"score": 92, "diagnosis": [], "recommendations": []}')

    assert evaluation.status == "failed"
    assert evaluation.score is None
    assert evaluation.error and "dimensions" in evaluation.error


def test_result_to_dict_records_evaluation_failure():
    error = "模型评估 JSON 解析失败: malformed"
    evaluation = Evaluation(
        score=None,
        dimensions={},
        diagnosis=[error],
        recommendations=["请检查并重试模型输出。"],
        status="failed",
        error=error,
    )
    result = HarnessResult(
        task_summary="任务摘要",
        provider="openai-compatible:test-model",
        started_at="2026-07-31T00:00:00",
        threshold=85,
        status="failed",
        rounds=[
            HarnessRound(
                round_number=1,
                trainer_prompt="训练提示词",
                student_prompt="学生提示词",
                transcript=[ChatTurn("Student", "student", "回答")],
                evaluation=evaluation,
            )
        ],
    )

    payload = result_to_dict(result)

    assert payload["status"] == "failed"
    assert payload["rounds"][0]["evaluation"] == {
        "score": None,
        "dimensions": {},
        "diagnosis": [error],
        "recommendations": ["请检查并重试模型输出。"],
        "status": "failed",
        "error": error,
    }


def test_harness_run_records_evaluation_failure_and_stops(monkeypatch):
    class _Analyzer:
        def __init__(self, llm) -> None:
            pass

        def analyze_task(self, task_document: str, transition_word: str) -> dict:
            return {
                "cards": [],
                "evaluation_criteria": [],
                "student_persona": "学生提示词",
                "transition_word": transition_word,
            }

    class _Generator:
        def create_trainer_prompt(self, task_document, **kwargs) -> str:
            return "训练提示词"

    class _Sandbox:
        def simulate(self, trainer_prompt, student_prompt, round_number, **kwargs) -> list[ChatTurn]:
            return [ChatTurn("Student", "student", "回答")]

    class _LLM:
        provider = "openai-compatible:test-model"

    class _FailedEvaluator:
        def evaluate(self, transcript, trainer_prompt) -> Evaluation:
            return _evaluate("not valid json")

    agent = HermesAgent.__new__(HermesAgent)
    agent.llm = _LLM()
    agent.generator = _Generator()
    agent.sandbox = _Sandbox()
    agent.evaluator = _FailedEvaluator()
    monkeypatch.setattr(hermes_agent_module, "TaskAnalyzer", _Analyzer)

    result = agent.run("任务文档")

    assert result.status == "failed"
    assert len(result.rounds) == 1
    assert result.rounds[0].evaluation.status == "failed"
    assert result.rounds[0].evaluation.score is None


# ---------- normalize_dialogue_output ----------

def test_normalize_removes_think_block():
    out = normalize_dialogue_output("正常回答<think>我在思考</think>后续")
    assert "<think>" not in out
    assert "我在思考" not in out
    assert "正常回答" in out


def test_normalize_removes_asterisk_emphasis():
    out = normalize_dialogue_output("*点头* 你好呀")
    assert "*" not in out
    assert "你好呀" in out


def test_normalize_removes_action_parentheses():
    out = normalize_dialogue_output("你好（微笑）再见")
    assert "微笑" not in out
    assert "你好" in out and "再见" in out


def test_normalize_transition_word_exact_match():
    # 完全相等（含去尾标点）时只返回跳转词
    assert normalize_dialogue_output("下个阶段", "下个阶段") == "下个阶段"
    assert normalize_dialogue_output("下个阶段。", "下个阶段") == "下个阶段"


def test_normalize_transition_word_no_false_positive():
    # 文本包含跳转词但不是整句相等 -> 不误判为跳转
    out = normalize_dialogue_output("请进入下个阶段继续", "下个阶段")
    assert out != "下个阶段"
    assert "请进入下个阶段继续" in out


def test_normalize_length_limit():
    out = normalize_dialogue_output("字" * 250, limit=100)
    assert len(out) <= 100


# ---------- get_card_transition_word ----------

def test_get_card_transition_word_present():
    assert get_card_transition_word({"transition_word": "下一板块"}, "默认词") == "下一板块"


def test_get_card_transition_word_missing_falls_back():
    assert get_card_transition_word({}, "默认词") == "默认词"
    assert get_card_transition_word({"transition_word": "  "}, "默认词") == "默认词"


# ---------- compile_card_prompt ----------

def _card():
    return {
        "name": "阶段一：任务理解",
        "description": "引导学生明确目标",
        "max_rounds": 6,
        "evaluation_points": "说清背景与目标",
        "prompt": "引导学生完成任务理解",
        "transition_word": "",
    }


def test_compile_card_prompt_tutor_mode():
    tpl = compile_card_prompt(
        _card(),
        "下个阶段",
        metadata={"ai_role": "实训导师", "dialogue_mode": "tutor", "transition_rule_desc": "达成目标时"},
    )
    assert "实训导师" in tpl
    assert "下个阶段" in tpl
    assert "被动角色" not in tpl


def test_compile_card_prompt_passive_mode():
    tpl = compile_card_prompt(
        _card(),
        "下个阶段",
        metadata={"ai_role": "脑卒中患者李阿姨", "dialogue_mode": "passive", "transition_rule_desc": "学生问完时"},
    )
    assert "被动角色" in tpl
    assert "脑卒中患者李阿姨" in tpl


# ---------- summarize_document ----------

def test_summarize_empty_returns_default():
    out = summarize_document("")
    assert "导师提示词" in out  # 默认说明句


def test_summarize_truncates_long():
    out = summarize_document("A" * 600)
    assert len(out) <= 503  # 500 + "..."
    assert out.endswith("...")
