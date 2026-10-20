/**
 * agent-tool-executor.js
 * 工具执行器：执行 Agent 的文件和命令操作
 */

const fs = require("fs").promises;
const fsSync = require("fs");
const os = require("os");
const path = require("path");
const { exec, spawn } = require("child_process");
const { promisify } = require("util");
const { WorkspaceGuard } = require("./agent-workspace-guard");
const { MemoryManager } = require("./agent-memory-manager");

const execAsync = promisify(exec);

/**
 * 工具执行超时时间（30秒，用于 git 辅助命令）
 */
const TOOL_TIMEOUT = 30000;

/**
 * 杀树（terminateProcessTree）参数：
 * - 首杀 taskkill /T /F 后轮询根进程退出的间隔与窗口；
 * - 未退出时重试 taskkill 的次数与间隔；
 * - 单次 taskkill 等待上限（防御挂死）；
 * - stdio 管道收敛观察窗（close 未触发 ⇒ 仍有后代持有管道 ⇒ 存在逃逸孤儿）；
 * - 孤儿清扫的等待上限（超出后转入后台继续清扫）；
 * - 整个杀树序列的总预算上界：需容纳「轮询窗口 1.5s + 两次重试间隔 400ms×2
 *   + 余量」，保证根进程未退出时重试序列能实际执行（而非被预算截断），
 *   同时超时/取消路径的 resolve 时长有界（整体 ≤ 超时值 + ~2.5s）。
 */
const TERMINATE_POLL_INTERVAL_MS = 200;
const TERMINATE_POLL_WINDOW_MS = 1500;
const TERMINATE_RETRY_COUNT = 2;
const TERMINATE_RETRY_INTERVAL_MS = 400;
const TERMINATE_TASKKILL_TIMEOUT_MS = 1200;
const TERMINATE_CONVERGE_GRACE_MS = 300;
const TERMINATE_SWEEP_AWAIT_MS = 1400;
const TERMINATE_TOTAL_BUDGET_MS = 2500;

/**
 * 子进程上的私有标记（Symbol 避免命名冲突）：
 * - TERMINATE_PROMISE：同一 child 的杀树序列只执行一次（超时与取消可能并发触发）；
 * - CHILD_CLOSE_FIRED：close 事件是否已触发（管道收敛信号，供杀树流程判断逃逸孤儿）。
 */
const TERMINATE_PROMISE = Symbol("agentToolTerminatePromise");
const CHILD_CLOSE_FIRED = Symbol("agentToolChildCloseFired");

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 血统哨兵（win32）：按进程出生事件流思想实现的常驻追踪进程。
 *
 * 背景（实测复现）：taskkill /T /F 是一次性枚举；"枚举完成 → 成员被终止" 的
 * 窗口内，链条正在生成的后代（npm 的 cmd→node 链）会逃逸成孤儿：其父进程随即
 * 死亡，之后任何以原 pid 为根的 taskkill / PPID 清扫都无法再枚举到它
 * （父链断裂，且该中间进程往往只存活几百毫秒——冷启动的 PowerShell 查询
 * 至少 1.4s 后才能运行，事后枚举在时间上就追不上）。
 *
 * 哨兵方案：进程级共享一个常驻 PowerShell（惰性创建、全局暖态、unref 不阻塞
 * 退出）。执行命令前写入 watch 状态 → 哨兵按约 400ms 一轮持续按"父进程 pid ∈
 * 已捕获血统"枚举并累积捕获后代（预杀阶段只记录、不杀）；超时/取消时写入
 * fire 状态 → 哨兵立即 Stop-Process 全部已捕获血统（在 npm-cli 生成 run-cmd
 * 之前抢先终止，从源头消除竞态），随后约 200ms 一轮继续枚举并即杀新捕获的
 * 后代（兜底捕获窗口内出生的中间进程及其子进程）。
 * 命令正常结束（close）写入 idle 状态复位；fire 态最长持续 10s 自动复位；
 * 空闲 90s 自退出；进程退出时由 exit 钩子终止，杜绝残留。
 *
 * watch 态老化退出（防 owner 被硬杀后哨兵永久残留）：owner 被硬杀（崩溃/强杀）
 * 时 exit 钩子不触发、不再有任何状态写入，状态文件会永久停留 watch；在没有
 * job 级子进程回收的环境（如打包后的桌面应用）哨兵会以约 400ms/轮 CIM 轮询
 * 永久循环。为此在 watch 态引入老化时钟——以状态文件 mtime 作为"最后一次事件
 * 活动时间"（owner 的 watch/fire/idle 每次写入都会刷新 mtime）：watch 态下
 * mtime 距今超过「老化预算」即老化退出（清理状态文件后退出）。
 *
 * 老化预算与命令有效超时关联（防长命令误退）：watch 阶段无中间状态写入，
 * 固定 120s 阈值会把"命令仍在运行"误判为"事件已结束"——execute_command 的
 * 超时允许到 600s，长命令运行超过约 120s 时哨兵会在 owner 存活期间提前老化
 * 退出（失去抢先 fire 层，防御纵深降级）。因此命令进入 watch 时把预算写入
 * 状态文件（watchBudgetMs = max(120000, 有效超时 + 30000)）；哨兵按
 * 「env 覆盖(SENTINEL_MAX_WATCH_MS) || state.watchBudgetMs || 120000」解析
 * 阈值——env 覆盖优先级最高（供测试），状态字段缺失/读取失败回落 120000。
 * fire 写入（owner 触发抢先杀）时预算回落 120000：fire 后的清扫窗口恢复
 * 120s 语义，避免超长驻留。owner 存活期间预算覆盖整段命令运行时间，长命令
 * 不会误退；只有预算耗尽且无后续写入（owner 已被硬杀）才老化退出。
 *
 * 为避免与阈值边界上的单次观察竞态，要求连续两次观察到同一 mtime 才退出；
 * 期间任何状态写入（fire/idle/新 watch）都会刷新 mtime 从而不误退。
 *
 * 与 terminateProcessTree 的关系：taskkill 轮询重试流程仍按既定语义执行
 * （哨兵是并行抢先层，taskkill 是主杀层，冷清扫是最终兜底层）。
 */
const SENTINEL_DIR = path.join(os.tmpdir(), `agent-tool-sentinel-${process.pid}`);
const SENTINEL_STATE_FILE = path.join(SENTINEL_DIR, "state.json");
const SENTINEL_IDLE_EXIT_MS = 90000;
const SENTINEL_MAX_WATCH_MS = 120000;
/**
 * watch 老化预算的 fire 后清扫余量：预算 = max(120000, 有效超时 + 该余量)，
 * 保证命令运行到自身超时触发 fire 清扫阶段时预算仍未耗尽（细节见
 * resolveSentinelWatchBudgetMs）。
 */
const SENTINEL_FIRE_GRACE_MS = 30000;
const sentinelState = { child: null, exitHookRegistered: false };

/**
 * 写入哨兵状态文件（watch/fire/idle）。失败不影响主流程。
 * watch 写入携带老化预算（随命令有效超时扩展）；fire 写入把预算回落为
 * SENTINEL_MAX_WATCH_MS（120000）；非正数/缺失/转换失败时不写入该字段
 * （哨兵读取时按 120000 回落）。
 * @param {"watch"|"fire"|"idle"} phase
 * @param {number} rootPid
 * @param {Object} [options]
 * @param {number} [options.watchBudgetMs] - 该状态的 watch 态老化预算（ms）
 */
function writeSentinelState(phase, rootPid, options = {}) {
  if (process.platform !== "win32") {
    return;
  }
  try {
    fsSync.mkdirSync(SENTINEL_DIR, { recursive: true });
    const state = { phase, root: Number(rootPid) || -1, at: Date.now() };
    const budget = Number(options && options.watchBudgetMs);
    if (Number.isFinite(budget) && budget > 0) {
      state.watchBudgetMs = Math.floor(budget);
    }
    fsSync.writeFileSync(SENTINEL_STATE_FILE, JSON.stringify(state));
  } catch (err) {
    // 忽略：哨兵状态写入失败仅降低抢杀覆盖率
  }
}

/**
 * 解析哨兵 watch 态老化阈值的 env 覆盖值（链路优先级最高）：
 * SENTINEL_MAX_WATCH_MS 已设置且为正数时返回该值，否则返回 null
 * （未覆盖——阈值改由状态文件 watchBudgetMs / 120000 默认值决定）。
 */
function resolveSentinelEnvOverrideMs() {
  const raw = Number(process.env.SENTINEL_MAX_WATCH_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : null;
}

/**
 * 计算命令进入 watch 态时的老化预算：max(120000, 有效超时 + 30000)。
 * 预算需覆盖整段命令运行时间（owner 存活期不误退），+30s 保证命令运行到
 * 自身超时触发 fire 后的清扫窗口仍有预算余量；下限 120000 维持短命令/
 * 默认超时的既有语义。
 * @param {number} effectiveTimeoutMs - 命令 clamp 后的真实超时值
 * @returns {number}
 */
function resolveSentinelWatchBudgetMs(effectiveTimeoutMs) {
  const timeoutMs = Number(effectiveTimeoutMs);
  const base = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 0;
  return Math.max(
    SENTINEL_MAX_WATCH_MS,
    Math.floor(base) + SENTINEL_FIRE_GRACE_MS
  );
}

/**
 * 构造哨兵 PowerShell 脚本（状态机：idle → watch → fire → idle）
 *
 * watch 态老化退出：watch 态下状态文件 mtime（最后一次事件活动时间）距今超过
 * 老化阈值时退出（先清理状态文件）。阈值每轮按优先级解析：
 *   env 覆盖（SENTINEL_MAX_WATCH_MS，参数传入；未覆盖传 null）
 *   || 状态文件 watchBudgetMs（命令进入 watch 时写入，随有效超时扩展）
 *   || SENTINEL_MAX_WATCH_MS（120000 默认回落；字段缺失/读取或转换失败同此）。
 * 由此：env 覆盖最高（供测试）；无 env 时长命令在预算内运行不会被误退，
 * fire 写入已把预算回落 120000（fire 后清扫窗口恢复 120s 语义）。
 * 要求连续两次观察到同一 mtime 才退出，消除与阈值边界上的单次观察竞态；
 * 期间任何状态写入都会刷新 mtime，正常路径（owner 存活、watch→fire→idle
 * 流转）不会误退。状态文件缺失时（被外部清理等），以首次观察到缺失的时刻
 * 起算同样的老化时钟，避免"文件不存在但模式停留 watch"成为新的永久循环路径。
 *
 * @param {string} stateFile - 状态文件路径
 * @param {number} idleExitMs - 空闲自退出上限（ms）
 * @param {number|null} envOverrideMs - env 覆盖的老化阈值（null = 未覆盖）
 */
function buildSentinelScript(stateFile, idleExitMs, envOverrideMs) {
  const envThr =
    Number.isFinite(envOverrideMs) && envOverrideMs > 0
      ? Math.floor(envOverrideMs)
      : 0;
  const defaultThr = Math.floor(SENTINEL_MAX_WATCH_MS);
  return [
    "$ErrorActionPreference='SilentlyContinue';",
    `$stateF='${stateFile}';`,
    `$envThr=${envThr};`,
    "$watchRoot=-1; $mode='idle'; $idleAt=Get-Date; $fireAt=Get-Date;",
    "$knownList=New-Object System.Collections.Generic.List[int];",
    "$knownSet=New-Object System.Collections.Generic.HashSet[int];",
    "$lastRound=(Get-Date).AddYears(-1);",
    "$staleTicks=0; $missingSinceTicks=0;",
    "while ($true) {",
    "  $st=$null;",
    "  if (Test-Path $stateF) { $raw=Get-Content $stateF -Raw -ErrorAction SilentlyContinue; if ($raw) { try { $st=$raw | ConvertFrom-Json } catch { $st=$null } } }",
    "  if ($null -ne $st) {",
    "    $r=[int]$st.root;",
    "    if ($st.phase -eq 'watch' -and $r -ne $watchRoot) {",
    "      $watchRoot=$r; $mode='watch'; $fireAt=Get-Date; $idleAt=Get-Date; $lastRound=(Get-Date).AddYears(-1);",
    "      $knownList=New-Object System.Collections.Generic.List[int]; $knownSet=New-Object System.Collections.Generic.HashSet[int];",
    "      [void]$knownSet.Add($r); [void]$knownList.Add($r);",
    "    } elseif ($st.phase -eq 'fire' -and $r -eq $watchRoot -and $mode -eq 'watch') {",
    "      $mode='fire'; $fireAt=Get-Date; $lastRound=(Get-Date).AddYears(-1);",
    "      foreach ($p in @($knownList | Select-Object -Last 512)) { Stop-Process -Id $p -Force -ErrorAction SilentlyContinue }",
    "    } elseif ($st.phase -eq 'idle' -and $r -eq $watchRoot) { $mode='idle'; $idleAt=Get-Date }",
    "  }",
    "  $now=Get-Date;",
    "  if ($mode -eq 'watch' -or $mode -eq 'fire') {",
    "    $gapMs=400; if ($mode -eq 'fire') { $gapMs=200 }",
    "    if (($now-$lastRound).TotalMilliseconds -ge $gapMs) {",
    "      $lastRound=$now;",
    "      $scan=@($knownList | Select-Object -Last 64);",
    "      $filterExpr=(($scan | ForEach-Object { \"ParentProcessId=$_\" }) -join ' or ');",
    "      $kids=@(Get-CimInstance Win32_Process -Filter $filterExpr -ErrorAction SilentlyContinue | Where-Object { $_.ProcessId -gt 4 -and ($knownSet -notcontains [int]$_.ProcessId) } | Select-Object -ExpandProperty ProcessId);",
    "      foreach ($k in $kids) {",
    "        $ki=[int]$k;",
    "        if ($knownSet.Add($ki)) { [void]$knownList.Add($ki) }",
    "        if ($mode -eq 'fire') { Stop-Process -Id $ki -Force -ErrorAction SilentlyContinue }",
    "      }",
    "    }",
    "    if ($mode -eq 'fire' -and ($now-$fireAt).TotalMilliseconds -gt 10000) { $mode='idle'; $idleAt=Get-Date }",
    "  }",
    "  if ($mode -eq 'watch') {",
    `    $thr=${defaultThr};`,
    "    if ($envThr -gt 0) { $thr=$envThr } elseif ($null -ne $st) { $wb=0; try { $wb=[double]$st.watchBudgetMs } catch { $wb=0 }; if ($wb -gt 0) { $thr=$wb } }",
    "    $fi=Get-Item $stateF -ErrorAction SilentlyContinue;",
    "    if ($fi) { $missingSinceTicks=0; $refTicks=$fi.LastWriteTime.Ticks } else { if ($missingSinceTicks -eq 0) { $missingSinceTicks=(Get-Date).Ticks }; $refTicks=$missingSinceTicks }",
    "    if (((Get-Date).Ticks-$refTicks)/10000 -gt $thr) {",
    "      if ($staleTicks -eq $refTicks) { Remove-Item $stateF -Force -ErrorAction SilentlyContinue; exit }",
    "      $staleTicks=$refTicks;",
    "    } else { $staleTicks=0 }",
    "  } else { $staleTicks=0; $missingSinceTicks=0 }",
    `  if ($mode -eq 'idle' -and ($now-$idleAt).TotalMilliseconds -gt ${Math.floor(idleExitMs)}) { exit }`,
    "  Start-Sleep -Milliseconds 100;",
    "}",
  ].join(" ");
}

/**
 * 惰性确保哨兵进程存活（win32）。返回哨兵 ChildProcess 或 null。
 */
function ensureSentinel() {
  if (process.platform !== "win32") {
    return null;
  }
  if (
    sentinelState.child &&
    sentinelState.child.exitCode === null &&
    sentinelState.child.signalCode === null
  ) {
    return sentinelState.child;
  }
  try {
    fsSync.mkdirSync(SENTINEL_DIR, { recursive: true });
    writeSentinelState("idle", -1);
    const child = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        buildSentinelScript(
          SENTINEL_STATE_FILE,
          SENTINEL_IDLE_EXIT_MS,
          resolveSentinelEnvOverrideMs()
        ),
      ],
      { windowsHide: true, stdio: "ignore" }
    );
    child.on("error", () => {
      // 哨兵启动失败不影响主流程（普通命令仍可执行）
    });
    if (typeof child.unref === "function") {
      child.unref();
    }
    sentinelState.child = child;
    if (!sentinelState.exitHookRegistered) {
      sentinelState.exitHookRegistered = true;
      process.on("exit", () => {
        try {
          if (
            sentinelState.child &&
            sentinelState.child.exitCode === null
          ) {
            sentinelState.child.kill();
          }
        } catch (err) {
          // 忽略退出清理失败
        }
      });
    }
    return child;
  } catch (err) {
    sentinelState.child = null;
    return null;
  }
}

/**
 * execute_command 超时范围（默认 2 分钟，夹到 [1秒, 10分钟]）
 */
const COMMAND_TIMEOUT_DEFAULT = 120000;
const COMMAND_TIMEOUT_MIN = 1000;
const COMMAND_TIMEOUT_MAX = 600000;

/**
 * execute_command stdout/stderr 各自的输出上限（64KB）
 */
const COMMAND_OUTPUT_LIMIT = 64 * 1024;

/**
 * read_file 截断上限（先到者）：2000 行 / 256KB
 */
const READ_FILE_MAX_LINES = 2000;
const READ_FILE_MAX_BYTES = 256 * 1024;

/**
 * search_files 默认命中上限
 */
const SEARCH_MATCH_LIMIT_DEFAULT = 200;

class AgentToolExecutor {
  /**
   * @param {string|string[]} rootOrRoots - 工作区根目录（单个或数组）
   * @param {MemoryManager} memoryManager - 记忆管理器实例（可选）
   */
  constructor(rootOrRoots, memoryManager = null) {
    this.guard = new WorkspaceGuard(rootOrRoots);
    this.workspaceRoot = this.guard.getRoot();
    this.memoryManager = memoryManager || new MemoryManager();
    // 文件改动快照：写入前把原内容记在内存里，供撤销使用。
    // 没有它，Agent 写坏一个文件后用户完全无法回退（本仓大量文件未被 git 跟踪，git 救不回来）。
    // 只保留最近 MAX_FILE_CHANGES 条，避免长 run 把内存吃满。
    this.fileChanges = [];
    this.maxFileChanges = 50;
    this.fileChangeSeq = 0;
  }

  /**
   * 记录一次文件写入前的原状态。existedBefore=false 表示新建，撤销语义是删除。
   */
  recordFileChange(relativePath, previousContent, existedBefore) {
    this.fileChangeSeq += 1;
    this.fileChanges.push({
      id: `fc-${this.fileChangeSeq}`,
      path: relativePath,
      previousContent,
      existedBefore,
      recordedAt: new Date().toISOString()
    });
    while (this.fileChanges.length > this.maxFileChanges) this.fileChanges.shift();
  }

  /**
   * 列出可撤销的文件改动（不含原文件内容，避免把整份文件抛给调用方/界面）。
   */
  listFileChanges() {
    return this.fileChanges.map((item) => ({
      id: item.id,
      path: item.path,
      existedBefore: item.existedBefore,
      recordedAt: item.recordedAt,
      previousBytes: Buffer.byteLength(String(item.previousContent || ""), "utf8")
    }));
  }

  /**
   * 撤销一次文件改动：原先存在则写回原内容，原先不存在则删除。
   * 撤销成功后移除该记录，避免重复撤销把后续改动一起吞掉。
   */
  async revertFileChange(changeId) {
    const index = this.fileChanges.findIndex((item) => item.id === String(changeId || ""));
    if (index < 0) return { success: false, error: "改动记录不存在或已撤销" };
    const change = this.fileChanges[index];
    try {
      // 撤销同样要过路径守卫：记录可能来自更早的 run，工作区边界必须重新校验。
      const safePath = this.guard.validatePath(change.path);
      if (change.existedBefore) {
        await fs.writeFile(safePath, change.previousContent, "utf-8");
      } else {
        await fs.rm(safePath, { force: true });
      }
      this.fileChanges.splice(index, 1);
      return { success: true, data: { path: change.path, restored: change.existedBefore } };
    } catch (error) {
      return { success: false, error: `撤销失败：${error.message}` };
    }
  }

  /**
   * 读取写入前的原内容；文件不存在时返回 existedBefore=false。
   */
  async readPreviousState(safePath) {
    try {
      return { existedBefore: true, previousContent: await fs.readFile(safePath, "utf-8") };
    } catch {
      return { existedBefore: false, previousContent: "" };
    }
  }

  /**
   * 执行单个工具调用
   * @param {Object} toolCall - LLM 返回的工具调用对象
   * @param {string} toolCall.name - 工具名称
   * @param {Object} toolCall.parameters - 工具参数
   * @param {Object} [options] - 可选执行选项
   * @param {AbortSignal} [options.signal] - 取消信号（目前仅 execute_command 生效）
   * @returns {Promise<{success: boolean, data?: any, error?: string}>}
   */
  async execute(toolCall, options = {}) {
    const { name, parameters } = toolCall;
    const signal = options ? options.signal : undefined;

    try {
      switch (name) {
        case "read_file":
          return await this.readFile(parameters.path);

        case "list_directory":
          return await this.listDirectory(parameters.path);

        case "search_files":
          return await this.searchFiles(
            parameters.pattern,
            parameters.path,
            parameters.limit
          );

        case "write_file":
          return await this.writeFile(parameters.path, parameters.content);

        case "edit_file":
          return await this.editFile(
            parameters.path,
            parameters.old_content,
            parameters.new_content
          );

        case "execute_command":
          return await this.executeCommand(parameters.command, parameters.cwd, {
            signal,
            timeoutMs: parameters.timeout_ms,
          });

        case "git_status":
          return await this.gitStatus();

        case "git_diff":
          return await this.gitDiff(parameters.file);

        case "git_commit":
          return await this.gitCommit(parameters.message, parameters.files);

        case "write_memory":
          return await this.writeMemory(
            parameters.type,
            parameters.name,
            parameters.content,
            parameters.tags
          );

        default:
          return {
            success: false,
            error: `未知工具：${name}`,
          };
      }
    } catch (error) {
      return {
        success: false,
        error: error.message,
      };
    }
  }

  /**
   * 读取文件内容（截断为 2000 行 / 256KB，先到者）
   * @param {string} filePath - 文件路径（相对于工作区）
   */
  async readFile(filePath) {
    try {
      const safePath = this.guard.validatePath(filePath);
      const buffer = await fs.readFile(safePath);
      const size = buffer.length; // 文件真实字节数

      let content = buffer.toString("utf-8");
      let truncated = false;

      // 先按字节上限截断
      if (buffer.length > READ_FILE_MAX_BYTES) {
        content = buffer.subarray(0, READ_FILE_MAX_BYTES).toString("utf-8");
        truncated = true;
      }

      // 再按行数上限截断（先到者）
      const lines = content.split("\n");
      if (lines.length > READ_FILE_MAX_LINES) {
        content = lines.slice(0, READ_FILE_MAX_LINES).join("\n");
        truncated = true;
      }

      const data = {
        path: filePath,
        content,
        size,
      };
      if (truncated) {
        data.truncated = true;
      }

      return {
        success: true,
        data,
      };
    } catch (error) {
      return {
        success: false,
        error: `读取文件失败：${error.message}`,
      };
    }
  }

  /**
   * 列出目录下的文件
   * @param {string} dirPath - 目录路径（相对于工作区）
   */
  async listDirectory(dirPath = ".") {
    try {
      const safePath = this.guard.validatePath(dirPath);
      const entries = await fs.readdir(safePath, { withFileTypes: true });

      const files = [];
      const directories = [];

      for (const entry of entries) {
        if (entry.isDirectory()) {
          directories.push(entry.name);
        } else {
          files.push(entry.name);
        }
      }

      return {
        success: true,
        data: {
          path: dirPath,
          files,
          directories,
          total: entries.length,
        },
      };
    } catch (error) {
      return {
        success: false,
        error: `列出目录失败：${error.message}`,
      };
    }
  }

  /**
   * 在文件中搜索文本（简单实现，使用字符串匹配；默认 200 命中上限）
   * @param {string} pattern - 搜索模式
   * @param {string} searchPath - 搜索路径（相对于工作区）
   * @param {number} [limit] - 命中上限（默认 200）
   */
  async searchFiles(pattern, searchPath = ".", limit) {
    try {
      const safePath = this.guard.validatePath(searchPath);

      const parsedLimit = Number(limit);
      const maxMatches =
        Number.isFinite(parsedLimit) && parsedLimit > 0
          ? Math.floor(parsedLimit)
          : SEARCH_MATCH_LIMIT_DEFAULT;

      const results = [];

      // 递归搜索函数（达到上限立即停止遍历）
      const searchInDirectory = async (dir) => {
        if (results.length >= maxMatches) {
          return;
        }
        const entries = await fs.readdir(dir, { withFileTypes: true });

        for (const entry of entries) {
          if (results.length >= maxMatches) {
            return;
          }

          const fullPath = path.join(dir, entry.name);
          const relativePath = path.relative(this.workspaceRoot, fullPath);

          // 跳过 node_modules 和 .git
          if (relativePath.includes("node_modules") || relativePath.includes(".git")) {
            continue;
          }

          if (entry.isDirectory()) {
            await searchInDirectory(fullPath);
          } else if (entry.isFile()) {
            try {
              const content = await fs.readFile(fullPath, "utf-8");
              const lines = content.split("\n");

              for (let index = 0; index < lines.length; index++) {
                if (results.length >= maxMatches) {
                  break;
                }
                if (lines[index].includes(pattern)) {
                  results.push({
                    file: relativePath,
                    line: index + 1,
                    content: lines[index].trim(),
                  });
                }
              }
            } catch (err) {
              // 忽略二进制文件或无法读取的文件
            }
          }
        }
      };

      await searchInDirectory(safePath);

      const data = {
        pattern,
        matches: results,
        count: results.length,
      };
      if (results.length >= maxMatches) {
        data.truncated = true;
      }

      return {
        success: true,
        data,
      };
    } catch (error) {
      return {
        success: false,
        error: `搜索文件失败：${error.message}`,
      };
    }
  }

  /**
   * 创建或覆盖文件
   * @param {string} filePath - 文件路径（相对于工作区）
   * @param {string} content - 文件内容
   */
  async writeFile(filePath, content) {
    try {
      const safePath = this.guard.validatePath(filePath);

      // 覆盖前先取原状态，成功写入后才登记，避免失败的写入留下噪声记录。
      const previous = await this.readPreviousState(safePath);

      // 确保目录存在
      const dir = path.dirname(safePath);
      await fs.mkdir(dir, { recursive: true });

      await fs.writeFile(safePath, content, "utf-8");
      this.recordFileChange(filePath, previous.previousContent, previous.existedBefore);

      return {
        success: true,
        data: {
          path: filePath,
          size: content.length,
          lines: content.split("\n").length,
        },
      };
    } catch (error) {
      return {
        success: false,
        error: `写入文件失败：${error.message}`,
      };
    }
  }

  /**
   * 修改文件的特定内容（old_content 必须恰好唯一命中一次）
   * @param {string} filePath - 文件路径（相对于工作区）
   * @param {string} oldContent - 要替换的旧内容
   * @param {string} newContent - 新内容
   */
  async editFile(filePath, oldContent, newContent) {
    try {
      const safePath = this.guard.validatePath(filePath);
      const content = await fs.readFile(safePath, "utf-8");

      // 统计出现次数，必须恰好为 1
      const occurrences = content.split(oldContent).length - 1;
      if (occurrences !== 1) {
        return {
          success: false,
          error: `old_content 未唯一命中（出现 ${occurrences} 次）`,
        };
      }

      // 替换内容（唯一命中语义下等价于替换全部）
      const updatedContent = content.replace(oldContent, newContent);
      await fs.writeFile(safePath, updatedContent, "utf-8");
      // 原内容上面已读到，直接复用；edit_file 是最容易误改的工具，必须可撤销。
      this.recordFileChange(filePath, content, true);

      return {
        success: true,
        data: {
          path: filePath,
          replacements: 1,
        },
      };
    } catch (error) {
      return {
        success: false,
        error: `编辑文件失败：${error.message}`,
      };
    }
  }

  /**
   * 执行命令（PowerShell + 可取消 + 超时 + 输出截断）
   * @param {string} command - 命令字符串
   * @param {string} cwd - 工作目录（可选，相对于工作区）
   * @param {Object} [options] - 可选执行选项
   * @param {AbortSignal} [options.signal] - 取消信号
   * @param {number} [options.timeoutMs] - 超时毫秒（默认 120000，夹到 [1000, 600000]）
   */
  async executeCommand(command, cwd, options = {}) {
    const { signal = null, timeoutMs = null } = options || {};

    try {
      // 验证命令白名单
      const validation = this.guard.validateCommand(command);
      if (!validation.allowed) {
        return {
          success: false,
          error: validation.reason,
        };
      }

      // 确定工作目录
      let workDir = this.workspaceRoot;
      if (cwd) {
        workDir = this.guard.validatePath(cwd);
      }

      // 超时：默认 120s；提供数值时夹到 [1s, 600s]（非正数夹到 1000ms）
      const parsedTimeout = Number(timeoutMs);
      let timeout = COMMAND_TIMEOUT_DEFAULT;
      if (
        timeoutMs !== undefined &&
        timeoutMs !== null &&
        Number.isFinite(parsedTimeout)
      ) {
        timeout = Math.min(
          Math.max(parsedTimeout, COMMAND_TIMEOUT_MIN),
          COMMAND_TIMEOUT_MAX
        );
      }

      if (signal && signal.aborted) {
        return { success: false, error: "命令执行失败：已取消" };
      }

      return await new Promise((resolve) => {
        const child = spawn(
          "powershell.exe",
          ["-NoProfile", "-Command", command],
          { cwd: workDir, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }
        );

        // 血统哨兵：命令开始进入 watch 态（累积捕获后代，不杀），
        // 超时/取消时进入 fire 态（先发即杀，压过 taskkill 的枚举窗口）。
        // 老化预算随命令有效超时（clamp 后）扩展：max(120000, 超时+30000)，
        // owner 存活期间长命令运行（最坏 600s）不会被哨兵老化误退
        if (child.pid) {
          ensureSentinel();
          writeSentinelState("watch", child.pid, {
            watchBudgetMs: resolveSentinelWatchBudgetMs(timeout),
          });
        }

        // stdout/stderr 各限 64KB，超出部分丢弃并标记 truncated
        const stdoutState = { chunks: [], bytes: 0 };
        const stderrState = { chunks: [], bytes: 0 };
        let truncated = false;
        let timedOut = false;
        let aborted = false;
        let settled = false;

        const onChunk = (state) => (chunk) => {
          if (state.bytes >= COMMAND_OUTPUT_LIMIT) {
            truncated = true;
            return;
          }
          const remaining = COMMAND_OUTPUT_LIMIT - state.bytes;
          if (chunk.length > remaining) {
            state.chunks.push(chunk.subarray(0, remaining));
            state.bytes = COMMAND_OUTPUT_LIMIT;
            truncated = true;
          } else {
            state.chunks.push(chunk);
            state.bytes += chunk.length;
          }
        };

        child.stdout.on("data", onChunk(stdoutState));
        child.stderr.on("data", onChunk(stderrState));

        const finish = () => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timer);
          if (signal) {
            try {
              signal.removeEventListener("abort", onAbort);
            } catch (err) {
              // 忽略移除监听失败
            }
          }
        };

        // 超时/取消共用的终止流程：先启动统一杀树，Windows 下立即终止根进程，
        // 再由后台杀树流程继续清理后代和 stdio 管道。close 事件可在杀树
        // 完成前收口，避免并发 taskkill/CIM 启动延迟拖住调用方。
        let terminatePromise = null;
        const terminateAndResolve = (error) => {
          if (settled) {
            return;
          }
          if (!terminatePromise) {
            // 先启动统一杀树，让哨兵进入 fire 态；通过下一轮事件循环启动，
            // 避免 Windows taskkill/CIM 初始化阻塞超时与取消结果返回。
            setImmediate(() => {
              if (terminatePromise) return;
              terminatePromise = this.terminateProcessTree(child);
              if (process.platform === "win32") {
                try {
                  if (child.exitCode === null && child.signalCode === null) child.kill();
                } catch (err) {
                  // 统一杀树会继续尝试 taskkill，忽略即时终止失败。
                }
              }
              terminatePromise.then(() => finish()).catch(() => finish());
            });
          }
          // 先收口调用方；后代清理由后台杀树和哨兵继续完成。
          finish();
          resolve({ success: false, error });
        };

        // 超时 → 统一杀进程树
        const timer = setTimeout(() => {
          timedOut = true;
          terminateAndResolve(`命令执行失败：超时（${timeout}ms 上限）`);
        }, timeout);

        // 取消 → 统一杀进程树
        const onAbort = () => {
          aborted = true;
          terminateAndResolve("命令执行失败：已取消");
        };
        if (signal) {
          signal.addEventListener("abort", onAbort, { once: true });
        }

        child.on("error", (error) => {
          finish();
          resolve({
            success: false,
            error: `命令执行失败：${error.message}`,
          });
        });

        child.on("close", (code) => {
          // 管道收敛信号：close 触发说明所有持有 stdio 的后代均已退出，
          // terminateProcessTree 据此判断是否需要清扫逃逸孤儿
          child[CHILD_CLOSE_FIRED] = true;
          // 命令完整结束（含杀树后管道收敛）：哨兵复位
          writeSentinelState("idle", child.pid);
          finish();

          if (aborted) {
            resolve({ success: false, error: "命令执行失败：已取消" });
            return;
          }
          if (timedOut) {
            resolve({
              success: false,
              error: `命令执行失败：超时（${timeout}ms 上限）`,
            });
            return;
          }

          const stdout = Buffer.concat(stdoutState.chunks).toString("utf-8").trim();
          const stderr = Buffer.concat(stderrState.chunks).toString("utf-8").trim();

          if (code !== 0) {
            resolve({
              success: false,
              error: `命令执行失败：进程退出码 ${code}${stderr ? `\n${stderr}` : ""}`,
            });
            return;
          }

          const data = {
            command,
            stdout,
            stderr,
          };
          if (truncated) {
            data.truncated = true;
          }

          resolve({
            success: true,
            data,
          });
        });
      });
    } catch (error) {
      return {
        success: false,
        error: `命令执行失败：${error.message}`,
      };
    }
  }

  /**
   * 终止子进程及其进程树（超时与取消两条路径共用）
   *
   * 竞态背景（实测复现）：`taskkill /pid <pid> /T /F` 是一次性枚举——枚举完成后、
   * 枚举成员被终止前，链条上正在生成的后代（npm 的 cmd→node 链）会成为孤儿：
   * 其父进程已死，之后任何以原 pid 为根的 taskkill 都无法再枚举到它们，
   * 孤儿会继续运行（写出侧效应文件）并持有 stdio 管道（拖住 close）。
   *
   * win32 流程：
   * 1) 首杀 taskkill /pid <pid> /T /F（spawn，windowsHide），并解析其输出收集
   *    已终止的 pid 集合；
   * 2) 并行启动"收敛清扫"：按已杀 pid 的 ParentProcessId 关系重新枚举并终止
   *    后代（覆盖竞态窗口内新生成的孤儿——这是修复核心）；
   * 3) 轮询根进程退出（200ms 间隔、最多 ~1.5s）；
   * 4) 未退出则重试 taskkill（最多 2 次、间隔 400ms，重试发现的 pid 并入清扫集合）；
   * 5) 仍未退出回退 child.kill()；
   * 6) 管道收敛判定：close 未触发说明仍有后代持有 stdio ⇒ 存在逃逸孤儿，
   *    有界等待清扫完成（超出预算转入后台继续，不阻塞 resolve）。
   *
   * 整个序列有总预算上界（TERMINATE_TOTAL_BUDGET_MS），保证超时/取消路径
   * 的 resolve 时长有界（整体 ≤ 超时值 + ~2.5s）。
   *
   * 非 win32：child.kill()（保持原有行为）。
   *
   * @param {import("child_process").ChildProcess} child
   * @returns {Promise<void>}
   */
  terminateProcessTree(child) {
    if (!child) {
      return Promise.resolve();
    }
    // 同一 child 只执行一次杀树序列（超时与取消可能同时触发）
    if (!child[TERMINATE_PROMISE]) {
      child[TERMINATE_PROMISE] = this._terminateProcessTreeInternal(child).catch(
        () => {
          // 杀树流程自身的异常不应向外传播
        }
      );
    }
    return child[TERMINATE_PROMISE];
  }

  /**
   * 杀树序列实现（win32 taskkill 轮询重试 + 收敛清扫；非 win32 直接 kill）
   * @param {import("child_process").ChildProcess} child
   */
  async _terminateProcessTreeInternal(child) {
    const exited = () =>
      child.exitCode !== null || child.signalCode !== null;

    if (process.platform !== "win32" || !child.pid) {
      if (!exited()) {
        try {
          child.kill();
        } catch (err) {
          // 忽略 kill 失败
        }
      }
      return;
    }

    const startedAt = Date.now();
    const remaining = () =>
      TERMINATE_TOTAL_BUDGET_MS - (Date.now() - startedAt);

    // ---- 0) 哨兵抢先层：立即 fire，尽早终止已捕获血统（抢在
    // npm-cli 生成 run-cmd 之前），从源头消除枚举窗口竞态。
    // 老化预算回落 120000：fire 后的清扫窗口恢复 120s 语义，避免超长驻留 ----
    writeSentinelState("fire", child.pid, {
      watchBudgetMs: SENTINEL_MAX_WATCH_MS,
    });

    // ---- 1) 首杀：taskkill /pid <pid> /T /F，收集被终止的 pid 集合 ----
    const killedPids = new Set([child.pid]);
    await this._taskkillTreeOnce(child.pid, killedPids);

    // ---- 2) 收敛清扫（后台并行启动）----
    // taskkill /T 枚举窗口内新生成的后代在父进程死后成为孤儿，
    // 只能按"已杀 pid 集合的 ParentProcessId 关系"重新枚举捕杀。
    let sweepPromise = this._sweepEscapedDescendants(
      killedPids,
      Math.max(0, Math.min(TERMINATE_SWEEP_AWAIT_MS, remaining()))
    );

    // ---- 3) 轮询根进程退出（200ms 间隔、最多 ~1.5s）----
    let rootExited =
      exited() ||
      (await this._waitForChildExit(
        child,
        Math.max(0, Math.min(TERMINATE_POLL_WINDOW_MS, remaining())),
        TERMINATE_POLL_INTERVAL_MS
      ));

    // ---- 4) 未退出 → 重试 taskkill（最多 2 次、间隔 400ms）----
    let sweepNeedsRefresh = false;
    for (
      let attempt = 0;
      !rootExited && attempt < TERMINATE_RETRY_COUNT && remaining() > 0;
      attempt++
    ) {
      await delay(Math.max(0, Math.min(TERMINATE_RETRY_INTERVAL_MS, remaining())));
      if (exited()) {
        rootExited = true;
        break;
      }
      const beforeSize = killedPids.size;
      await this._taskkillTreeOnce(child.pid, killedPids);
      if (killedPids.size > beforeSize) {
        sweepNeedsRefresh = true;
      }
      rootExited = exited();
    }
    if (sweepNeedsRefresh) {
      // 重试发现了新的被终止 pid：用更新后的集合再启动一次清扫
      sweepPromise = this._sweepEscapedDescendants(
        killedPids,
        Math.max(0, Math.min(TERMINATE_SWEEP_AWAIT_MS, remaining()))
      );
    }

    // ---- 5) 仍未退出 → 回退 child.kill() ----
    if (!rootExited && !exited()) {
      try {
        child.kill();
      } catch (err) {
        // 忽略回退失败
      }
    }

    // ---- 6) 管道收敛判定 + 有界等待清扫 ----
    let converged = child[CHILD_CLOSE_FIRED] === true;
    if (!converged) {
      converged = await this._waitForChildClose(
        child,
        Math.max(0, Math.min(TERMINATE_CONVERGE_GRACE_MS, remaining()))
      );
    }
    if (!converged) {
      // close 未触发时，清扫仍需继续收口逃逸后代，但不能让调用方等待超过
      // 终止总预算；清扫进程自身有超时并会在后台完成。
      void sweepPromise.catch(() => {});
    }
  }

  /**
   * 单次 taskkill /pid <pid> /T /F，并解析输出把被终止的 pid 并入 killedPids
   * @param {number} pid
   * @param {Set<number>} killedPids
   * @returns {Promise<void>}
   */
  _taskkillTreeOnce(pid, killedPids) {
    return new Promise((resolve) => {
      let killer = null;
      let done = false;
      let timer = null;
      const finish = () => {
        if (done) {
          return;
        }
        done = true;
        if (timer) {
          clearTimeout(timer);
        }
        resolve();
      };

      try {
        killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
          windowsHide: true,
          stdio: ["ignore", "pipe", "ignore"],
        });
      } catch (err) {
        finish();
        return;
      }

      // taskkill 输出为 ASCII 兼容编码（GBK/UTF-8 等）：数字与 "PID" 关键字
      // 的字节完全相同，用 latin1 解码即可安全提取，无需按系统语言解析文本。
      const chunks = [];
      killer.stdout.on("data", (chunk) => chunks.push(chunk));
      killer.on("error", finish);
      killer.on("close", () => {
        try {
          const text = Buffer.concat(chunks).toString("latin1");
          for (const line of text.split(/\r?\n/)) {
            // 每行第一个 "PID <n>" 为被终止进程（第二个是其父进程，不属于本树）
            const match = /PID\s+(\d+)/.exec(line);
            if (!match) {
              continue;
            }
            const victim = Number(match[1]);
            if (
              Number.isInteger(victim) &&
              victim > 4 &&
              victim !== process.pid
            ) {
              killedPids.add(victim);
            }
          }
        } catch (err) {
          // 输出解析失败仅影响清扫集合完整性，忽略
        }
        finish();
      });

      // 防御：taskkill 挂死时不无限等待（等待上限内未返回则放弃等待）
      timer = setTimeout(() => {
        try {
          killer.kill();
        } catch (err) {
          // 忽略
        }
        finish();
      }, TERMINATE_TASKKILL_TIMEOUT_MS);
    });
  }

  /**
   * 等待子进程退出（轮询 exitCode/signalCode；返回是否已在窗口内退出）
   * @param {import("child_process").ChildProcess} child
   * @param {number} windowMs
   * @param {number} intervalMs
   * @returns {Promise<boolean>}
   */
  _waitForChildExit(child, windowMs, intervalMs) {
    return new Promise((resolve) => {
      const deadline = Date.now() + Math.max(0, windowMs);
      const check = () => {
        if (child.exitCode !== null || child.signalCode !== null) {
          resolve(true);
          return;
        }
        if (Date.now() >= deadline) {
          resolve(false);
          return;
        }
        setTimeout(check, intervalMs);
      };
      check();
    });
  }

  /**
   * 等待 close 事件（管道收敛信号；close 已触发则立即返回 true）
   * @param {import("child_process").ChildProcess} child
   * @param {number} windowMs
   * @returns {Promise<boolean>}
   */
  _waitForChildClose(child, windowMs) {
    if (child[CHILD_CLOSE_FIRED] === true) {
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      let done = false;
      const finish = (value) => {
        if (done) {
          return;
        }
        done = true;
        clearTimeout(timer);
        child.removeListener("close", onClose);
        resolve(value);
      };
      const onClose = () => finish(true);
      const timer = setTimeout(
        () => finish(child[CHILD_CLOSE_FIRED] === true),
        Math.max(0, windowMs)
      );
      child.once("close", onClose);
    });
  }

  /**
   * 收敛清扫：按已杀 pid 集合的 ParentProcessId 关系重新枚举并终止逃逸孤儿
   *
   * 说明：原 pid 为根的 taskkill /T 在根进程死亡后无法再枚举（父链已断），
   * 但孤儿的 ParentProcessId 字段仍指向已死的被杀 pid，可按该字段重新枚举。
   * 采用轮次循环覆盖"孤儿在清扫期间又生成子进程"的更深一层竞态。
   * 等待上限超出后转入后台继续（powershell 子进程已 unref，不阻塞调用方）。
   *
   * @param {Set<number>} killedPids - 已确认被终止的 pid 集合（含根 pid）
   * @param {number} awaitMs - 等待清扫完成的上限（超出转后台）
   * @returns {Promise<void>}
   */
  _sweepEscapedDescendants(killedPids, awaitMs) {
    const pidList = Array.from(killedPids)
      .filter(
        (value) =>
          Number.isInteger(value) && value > 4 && value !== process.pid
      )
      .slice(0, 32);
    if (pidList.length === 0) {
      return Promise.resolve();
    }

    // 所有 pid 均为 taskkill 输出/Set 中的纯数字，无 shell 注入面
    const script = [
      "$ErrorActionPreference = 'SilentlyContinue';",
      `$known = New-Object System.Collections.Generic.HashSet[int]; foreach ($p in @(${pidList.join(",")})) { [void]$known.Add([int]$p) };`,
      "for ($round = 0; $round -lt 3; $round++) {",
      '  $filterExpr = (($known | ForEach-Object { "ParentProcessId=$_" }) -join " or ");',
      "  $kids = @(Get-CimInstance Win32_Process -Filter $filterExpr -ErrorAction SilentlyContinue | Where-Object { $_.ProcessId -gt 4 -and ($known -notcontains [int]$_.ProcessId) } | Select-Object -ExpandProperty ProcessId);",
      "  if ($kids.Count -eq 0) { break }",
      "  foreach ($k in $kids) { [void]$known.Add([int]$k); Stop-Process -Id $k -Force -ErrorAction SilentlyContinue };",
      "  Start-Sleep -Milliseconds 120;",
      "}",
    ].join(" ");

    return new Promise((resolve) => {
      let sweeper = null;
      try {
        sweeper = spawn(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-Command", script],
          { windowsHide: true, stdio: "ignore" }
        );
      } catch (err) {
        resolve();
        return;
      }

      let done = false;
      const finish = () => {
        if (done) {
          return;
        }
        done = true;
        clearTimeout(timer);
        resolve();
      };

      const timer = setTimeout(finish, Math.max(0, awaitMs));
      sweeper.on("error", finish);
      sweeper.on("close", finish);
      if (typeof sweeper.unref === "function") {
        sweeper.unref();
      }
    });
  }

  /**
   * 以参数化方式运行进程并收集输出（不经 shell 拼接，供 git 工具使用）
   * @param {string} executable - 可执行文件
   * @param {string[]} args - 参数数组
   * @param {Object} [options]
   * @param {string} [options.cwd] - 工作目录
   * @param {number} [options.timeoutMs] - 超时毫秒（可选）
   * @returns {Promise<{stdout: string, stderr: string}>}
   */
  runProcess(executable, args, options = {}) {
    return new Promise((resolve, reject) => {
      const child = spawn(executable, args, {
        cwd: options.cwd,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stdout = "";
      let stderr = "";
      let settled = false;
      let timer = null;

      const finish = (fn, value) => {
        if (settled) {
          return;
        }
        settled = true;
        if (timer) {
          clearTimeout(timer);
        }
        fn(value);
      };

      if (options.timeoutMs) {
        timer = setTimeout(() => {
          // 统一杀树（后台执行，不阻塞这里的 reject）
          this.terminateProcessTree(child);
          finish(reject, new Error(`命令超时（${options.timeoutMs}ms 上限）`));
        }, options.timeoutMs);
      }

      child.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      child.on("error", (error) => {
        finish(reject, error);
      });
      child.on("close", (code) => {
        child[CHILD_CLOSE_FIRED] = true;
        if (code === 0) {
          finish(resolve, { stdout, stderr });
        } else {
          finish(
            reject,
            new Error(stderr.trim() || `${executable} 退出码 ${code}`)
          );
        }
      });
    });
  }

  /**
   * 查看 git 状态
   */
  async gitStatus() {
    try {
      const { stdout } = await execAsync("git status --short", {
        cwd: this.workspaceRoot,
        timeout: TOOL_TIMEOUT,
      });

      return {
        success: true,
        data: {
          status: stdout.trim(),
        },
      };
    } catch (error) {
      return {
        success: false,
        error: `Git status 失败：${error.message}`,
      };
    }
  }

  /**
   * 查看 git diff（参数化 spawn，不经 shell 字符串拼接）
   * @param {string} file - 文件路径（可选；提供时经 WorkspaceGuard 校验，
   *                        无 file 参数时对工作区根目录执行全量 diff）
   */
  async gitDiff(file) {
    try {
      const args = ["diff"];
      if (file) {
        const safePath = this.guard.validatePath(file);
        const relativePath = path.relative(this.workspaceRoot, safePath);
        // -- 分隔符：路径不会被误解析为选项
        args.push("--", relativePath);
      }

      const { stdout } = await this.runProcess("git", args, {
        cwd: this.workspaceRoot,
        timeoutMs: TOOL_TIMEOUT,
      });

      return {
        success: true,
        data: {
          diff: stdout.trim(),
          file: file || "all",
        },
      };
    } catch (error) {
      return {
        success: false,
        error: `Git diff 失败：${error.message}`,
      };
    }
  }

  /**
   * Git 提交（全部参数化 spawn，不做 shell 字符串拼接）
   * @param {string} message - 提交消息
   * @param {string[]} files - 要提交的文件路径数组
   */
  async gitCommit(message, files = []) {
    try {
      // 添加文件（-- 分隔符防止路径被解析为选项）
      if (files.length > 0) {
        for (const file of files) {
          const safePath = this.guard.validatePath(file);
          const relativePath = path.relative(this.workspaceRoot, safePath);
          await this.runProcess("git", ["add", "--", relativePath], {
            cwd: this.workspaceRoot,
            timeoutMs: TOOL_TIMEOUT,
          });
        }
      } else {
        // 如果没有指定文件，添加所有已修改的文件
        await this.runProcess("git", ["add", "-A"], {
          cwd: this.workspaceRoot,
          timeoutMs: TOOL_TIMEOUT,
        });
      }

      // 提交（message 作为独立 argv，含空格/引号也安全）
      const { stdout } = await this.runProcess("git", ["commit", "-m", message], {
        cwd: this.workspaceRoot,
        timeoutMs: TOOL_TIMEOUT,
      });

      return {
        success: true,
        data: {
          message,
          files: files.length > 0 ? files : ["all"],
          output: stdout.trim(),
        },
      };
    } catch (error) {
      return {
        success: false,
        error: `Git commit 失败：${error.message}`,
      };
    }
  }

  /**
   * 写入记忆
   * @param {string} type - 记忆类型：user, project, task
   * @param {string} name - 记忆名称
   * @param {string} content - 记忆内容
   * @param {Array<string>} tags - 标签数组（可选）
   */
  async writeMemory(type, name, content, tags = []) {
    try {
      const result = await this.memoryManager.writeMemory(type, name, content, tags || []);

      if (result.success) {
        return {
          success: true,
          data: {
            id: result.id,
            message: `记忆已保存：${result.id}`,
          },
        };
      } else {
        return {
          success: false,
          error: result.error,
        };
      }
    } catch (error) {
      return {
        success: false,
        error: `写入记忆失败：${error.message}`,
      };
    }
  }
}

module.exports = AgentToolExecutor;
