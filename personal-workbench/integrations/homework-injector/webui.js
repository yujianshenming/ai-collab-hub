// webui.js — 作业注入器本地 Web 界面
// 独立: node webui.js [port]
// 工作台: node webui.js --host 127.0.0.1 --port <port> --data-root <dir> --auth-token <token>
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { runInject } = require('./core');

const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;

function parseCli(argv) {
  const args = {
    host: '127.0.0.1',
    port: Number(process.env.WEBUI_PORT || 7788),
    dataRoot: '',
    authToken: ''
  };
  const raw = argv.slice(2);
  for (let i = 0; i < raw.length; i++) {
    const a = raw[i];
    if (a === '--host') args.host = String(raw[++i] || args.host);
    else if (a === '--port') args.port = Number(raw[++i]);
    else if (a === '--data-root') args.dataRoot = String(raw[++i] || '');
    else if (a === '--auth-token') args.authToken = String(raw[++i] || '');
    else if (/^\d+$/.test(a)) args.port = Number(a);
  }
  if (process.env.PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_DATA) {
    args.dataRoot = args.dataRoot || process.env.PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_DATA;
  }
  if (process.env.PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_TOKEN) {
    args.authToken = args.authToken || process.env.PERSONAL_WORKBENCH_HOMEWORK_INJECTOR_TOKEN;
  }
  return args;
}

function tokensEqual(supplied, expected) {
  const left = Buffer.from(String(supplied || ''), 'utf8');
  const right = Buffer.from(String(expected || ''), 'utf8');
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

const cli = parseCli(process.argv);
const HOST = cli.host || '127.0.0.1';
const PORT = Number.isFinite(cli.port) ? cli.port : 7788;
const ACCESS_TOKEN = String(cli.authToken || '').trim();
const DATA_ROOT = cli.dataRoot
  ? path.resolve(cli.dataRoot)
  : path.join(__dirname, 'tmp');
const TMP_DIR = path.join(DATA_ROOT, cli.dataRoot ? 'tmp' : '');
if (!fs.existsSync(TMP_DIR)) fs.mkdirSync(TMP_DIR, { recursive: true });

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function readBody(req, limit = MAX_UPLOAD_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function isInsideDir(filePath, dir) {
  const resolved = path.resolve(filePath);
  const root = path.resolve(dir) + path.sep;
  return resolved === path.resolve(dir) || resolved.startsWith(root);
}

function readAccessToken(req, url) {
  return req.headers['x-workbench-token'] || url.searchParams.get('token') || '';
}

function requiresApiToken(pathname) {
  if (!ACCESS_TOKEN) return false;
  if (pathname === '/health' || pathname === '/api/health') return false;
  return pathname.startsWith('/api/');
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');

  if (requiresApiToken(u.pathname) && !tokensEqual(readAccessToken(req, u), ACCESS_TOKEN)) {
    sendJson(res, 401, { error: '本地服务访问令牌无效或已缺失' });
    return;
  }

  if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/index.html')) {
    const html = fs.readFileSync(path.join(__dirname, 'webui.html'), 'utf8');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
    return;
  }

  if (req.method === 'GET' && (u.pathname === '/health' || u.pathname === '/api/health')) {
    sendJson(res, 200, { ok: true, service: 'homework-injector', ts: Date.now() });
    return;
  }

  if (req.method === 'GET' && u.pathname === '/api/models') {
    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
    sendJson(res, 200, { models: cfg.llm.models, defaultModel: cfg.llm.model });
    return;
  }

  if (req.method === 'POST' && u.pathname === '/api/inject') {
  let streaming = false;
  let filePaths = [];
  let sourceNames = [];
  let cookieFile = '';
  let jwtFile = '';
    const writeEvent = (obj) => {
      if (!streaming) return;
      res.write(JSON.stringify(obj) + '\n');
    };
    try {
      const buf = await readBody(req);
      const p = JSON.parse(buf.toString('utf8'));

      if (!p.cookie || !p.cookie.trim()) {
        sendJson(res, 400, { error: 'Cookie 不能为空（每次使用需粘贴最新 Cookie）' });
        return;
      }

      const uploads = Array.isArray(p.files) && p.files.length
        ? p.files
        : (p.fileData ? [{ fileName: p.fileName, fileData: p.fileData }] : []);
      if (p.filePath && !uploads.length) uploads.push({ filePath: p.filePath });
      for (let i = 0; i < uploads.length; i++) {
        const f = uploads[i];
        if (f.fileData) {
          const safeName = path.basename(String(f.fileName || 'upload')).replace(/[<>:"/\\|?*\u0000]/g, '_');
          const fp = path.join(TMP_DIR, `${Date.now()}_${i}_${safeName}`);
          fs.writeFileSync(fp, Buffer.from(f.fileData, 'base64'));
          filePaths.push(fp);
          sourceNames.push(safeName);
        } else if (f.filePath) {
          const resolved = path.resolve(f.filePath);
          if (!isInsideDir(resolved, TMP_DIR) && !isInsideDir(resolved, DATA_ROOT)) {
            sendJson(res, 400, { error: '文件路径不在允许的数据目录内' });
            return;
          }
          filePaths.push(resolved);
          sourceNames.push(path.basename(resolved));
        }
      }
      if (!filePaths.length && p.filePath) {
        const resolved = path.resolve(p.filePath);
        if (!isInsideDir(resolved, TMP_DIR) && !isInsideDir(resolved, DATA_ROOT)) {
          sendJson(res, 400, { error: '文件路径不在允许的数据目录内' });
          return;
        }
        filePaths.push(resolved);
        sourceNames.push(path.basename(resolved));
      }
      if (!filePaths.length) { sendJson(res, 400, { error: '缺少文件' }); return; }

      cookieFile = path.join(TMP_DIR, `${Date.now()}_cookie.txt`);
      jwtFile = path.join(TMP_DIR, `${Date.now()}_jwt.txt`);
      if (p.cookie) fs.writeFileSync(cookieFile, p.cookie.trim(), 'utf8');
      if (p.jwt) fs.writeFileSync(jwtFile, p.jwt.trim(), 'utf8');

      if (res.socket) res.socket.setNoDelay(true);
      res.writeHead(200, {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no'
      });
      if (typeof res.flushHeaders === 'function') res.flushHeaders();
      streaming = true;
      writeEvent({ type: 'log', line: '▶ 已收到任务，开始处理（日志实时推送）...' });

      const result = await runInject({
        filePath: filePaths[0],
        filePaths,
        sourceNames,
        url: p.url,
        cookieFile: p.cookie ? cookieFile : undefined,
        jwtFile: p.jwt ? jwtFile : undefined,
        type: p.type || 'auto',
        mode: p.mode || 'api',
        contentMode: p.contentMode || p.injectMode || (p.questionsOnly === true ? 'questions-only' : undefined),
        model: p.model,
        direct: !!p.direct,
        scoreMode: p.scoreMode,
        scorePolicy: p.scorePolicy,
        namePolicy: p.namePolicy || p.scoreItemNamePolicy,
        totalScore: p.totalScore != null && p.totalScore !== '' ? Number(p.totalScore) : undefined,
        score: p.score != null && p.score !== '' ? Number(p.score) : undefined,
        scores: p.scores,
        batch: p.batch ? Number(p.batch) : undefined,
        name: p.name,
        aiGenerate: p.aiGenerate !== false,
        aiDesc: p.aiDesc !== false,
        term: p.term ? Number(p.term) : undefined,
        onLog: (line) => writeEvent({ type: 'log', line })
      });
      writeEvent({ type: 'result', data: result });
      res.end();
    } catch (e) {
      if (streaming) {
        writeEvent({ type: 'error', error: e.message, stack: (e.stack || '').substring(0, 500) });
        res.end();
      } else {
        sendJson(res, 500, { error: e.message, stack: (e.stack || '').substring(0, 500) });
      }
    } finally {
      try {
        filePaths.forEach(fp => {
          if (fp && fs.existsSync(fp) && isInsideDir(fp, TMP_DIR)) fs.unlinkSync(fp);
        });
        if (cookieFile && fs.existsSync(cookieFile)) fs.unlinkSync(cookieFile);
        if (jwtFile && fs.existsSync(jwtFile)) fs.unlinkSync(jwtFile);
      } catch (e) { /* ignore */ }
    }
    return;
  }

  sendJson(res, 404, { error: 'not found' });
});

server.listen(PORT, HOST, () => {
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : PORT;
  console.log(`作业注入器 Web 界面已启动: http://${HOST}:${actualPort}`);
});
