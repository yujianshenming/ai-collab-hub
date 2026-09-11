# 作业注入器｜独立分享包

这是可以单独交给他人使用的 Windows 版本，不需要安装个人工作台。

## 运行环境

- Windows 10/11。
- Node.js 18 或更高版本（推荐 LTS 版本，安装时勾选加入 PATH）。npm 会随 Node.js 一起安装。
- 需要识别“图片型 DOCX”时，另需本机 Python 3.10+ 和 `winocr`：`python -m pip install winocr`。
- 需要 EMF/WMF 图片时，使用 Windows PowerShell 和 `System.Drawing`；PNG/JPG 不需要额外处理。
- 浏览器自动填写模式需要本机 Chrome，以及首次依赖安装时可访问 npm；仅使用平台 API 写入时不需要 Playwright 浏览器驱动。

## 启动

1. 解压整个 ZIP，保持文件夹结构不变。
2. 双击 `start-homework-injector.cmd`。
3. 第一次启动会执行 `npm ci` 安装依赖，完成后自动打开 `http://127.0.0.1:7788`。
4. 如果浏览器没有自动打开，手动访问上面的地址；关闭启动窗口即可停止服务。

依赖只安装在解压目录的 `node_modules`，运行时上传文件、Cookie/JWT 临时文件和 OCR 缓存写入 `%LOCALAPPDATA%\HomeworkInjector`，任务结束后会清理临时上传文件。

## 使用提示

- 在页面中填写目标 Polymas 页面 URL、Cookie / JWT，再选择源文件和注入内容模式。
- `完整模式` 会调用评分模型；`仅注入题目` 不调用模型；`按文档直接注入` 直接读取文档中的题目和评分细则。
- 留空批阅名称会使用源文件名，留空批阅描述会生成本地说明。文件列表中的“移除/清空”只改变待上传选择，不会删除电脑上的源文件。
- Cookie、JWT、模型 API Key 属于使用者自己的凭证，请不要把它们写进 ZIP 或转发给他人。

## 常见问题

- `npm ci` 失败：检查网络、代理或公司安全软件，重新双击启动脚本即可重试。
- 端口 `7788` 被占用：关闭已有的作业注入器窗口，或手动运行 `node webui.js --port 7789 --data-root "%LOCALAPPDATA%\HomeworkInjector"`，然后访问 `http://127.0.0.1:7789`。
- 图片型 DOCX 识别不完整：确认 Python 与 `winocr` 已安装，并使用 Windows PowerShell 运行。
- 不要把启动服务改为监听 `0.0.0.0`，也不要把含凭证的日志或临时目录打包转发。

更多格式、平台字段和安全边界说明见同目录的 `README.md`。
