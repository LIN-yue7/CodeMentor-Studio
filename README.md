# CodeMentor Studio R11

CodeMentor Studio 是面向编程学习者的 AI 编程学习工作台。打开首页即可编辑 `main.py`。从一段代码开始，可以逐步增加文件、运行入口、输入和预期输出，再结合源码、实际轨迹及模型讲解检查修改。

[直接打开国赛在线体验](https://lin-yue7.github.io/CodeMentor-Studio/) · [下载源码、技术报告、演示视频和截图](https://github.com/LIN-yue7/CodeMentor-Studio/releases/tag/r11-national)

## 参赛团队

2026 年第九届传智杯 AI WEB 网页开发挑战赛全国总决赛。商丘师范学院 TU0（42357）。团队成员为耿明杰、高鸿飞、赵一昂，指导教师为郭梦利。团队信息沿用本项目省赛公开记录。

## 在线体验

[打开可交互的国赛体验页](https://lin-yue7.github.io/CodeMentor-Studio/)。页面在访问者的浏览器中运行 CPython，可修改源码、输入和预期后复跑，按自己的代码、问题和真实异常从 160 张教学卡中检索参考依据，并查阅固定任务的真实模型回执。实时导师、图像上传、持久项目记录和完整学习工作流使用下方完整服务。

静态体验源码为 workbench-web/src/reviewer.tsx。运行 npm --prefix workbench-web run build:review，可重建独立页面。站点的评测记录来自 docs/evidence/studio-r10/r11-acceptance.json。

## 完整服务部署

部署配置在 render.yaml，选择 Free 实例即可。演示使用浏览器会话隔离项目，初次访问可能需要等待实例唤醒；免费实例重启后，服务器上的临时项目记录可能丢失。可从工作台导出练习草稿。公共实例不内置参赛团队的模型密钥。访客可用自己的会话密钥试用导师或视觉模型。本地运行、用例、知识检索和练习支持无密钥体验。

[使用国赛分支部署到 Render](https://render.com/deploy?repo=https://github.com/LIN-yue7/CodeMentor-Studio/tree/national-r11)

## 本地安装与一键启动

Windows 安装 Python 3.11 并启用安装器的 py 启动器后，双击 **Start-Studio.cmd**。首次启动会创建独立虚拟环境、安装依赖，启动后自动打开浏览器。首次安装需联网。ZIP 交付包随附前端构建产物。直接从 GitHub 下载源码时，还需安装 Node.js 22.12 或更高版本，启动脚本会自动构建缺少的前端。以后仍通过同一个文件启动。
打开 http://127.0.0.1:8780/ 。直接输入代码或粘贴多行文本。编辑、检查 Python 语法、受限执行和指定用例比较均可在本机进行。项目草稿可导出备份。

## 第一次验证自己的代码

输入以下代码，再运行选定入口。

```python
n = int(input())
print(n * n)
```

在输入面板填入一行 `3`，运行后应看到 `9`。添加测试用例，把预期输出写成 `9`，再运行即可检查断言。将乘法改为加法，原输入会输出 `6`；查看失败用例的实际值、预期值和执行位置。没有设置期望时，输出面板只报告程序的执行状态。

## 模型讲解与截图识读

将 `config/deepseek.env.example` 的模型字段追加到项目根目录的 `.env`，保留已有的本地会话设置；视觉服务配置见下文，再用以下命令启动 Live 模式。凭据由后端读取。页面支持项目级授权、上下文预览、工具调用记录和修改审阅。使用截图识读时会显示发送前预览，核对识读结果后才加入当前任务。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/start_workbench.ps1 -Python .venv/Scripts/python.exe -Port 8780 -Live
```

## 项目功能与实现

「运行与测试」按源码行展示受限解释器的执行轨迹，逐例比较标准输出。「Python 实验室」在浏览器内加载项目自带的 Pyodide，通过独立 Worker 执行 CPython，适用于标准库、列表推导等练习。实验室的输出和异常来自该次执行。主运行入口遇到受限语法时会用浏览器 CPython 复跑相同的输入及用例。

项目 AI 经授权后读取预览范围内的代码。流式界面显示实际工具事件及正在生成的讲解，最终引用与补丁以校验结束后的结果为准。

| 模块 | 代码位置与职责 |
| --- | --- |
| 编辑工作台 | `workbench-web/src` 中的 React、TypeScript 与 CodeMirror 组件管理多文件草稿、导航、执行面板和导师反馈。 |
| 本地证据 | `app/services/project_runs.py` 对同一源码版本逐例创建独立执行状态。输入、实际输出、异常位置与预期比较分别记录。 |
| 教学工作流 | `project_retrieval.py` 沿导入与符号关系检索关联文件。`project_agent.py` 调用模型原生工具。`project_review.py` 校验逐行引用和结构化建议。 |
| 练习与学习记录 | `app/api/project_practice.py` 在服务端核对首次答案，按项目、文件与版本保存。 |
| 真实模型评测 | `evaluation/studio-r10/teaching-cases.json` 保存题目和独立核对标准。`tools/evaluate_studio_r10.py` 按每次 HTTP 请求登记预算，保留失败响应。 |

运行 `.venv/Scripts/python.exe -m pytest -o addopts= -q` 检查后端，运行 `npm --prefix workbench-web run build` 检查 TypeScript 和前端生产构建。浏览器回归使用 Playwright 与 Edge。


## 国赛版学习工作流

运行后可在反馈面板查看逐例输出和轨迹。项目 AI 支持一次授权后发送问题、查看发送内容以及继续追问。模型输出的代码修改需要审核后应用。界面会显示已确认用例在修改前后的状态。“换一道题试试”按本次误区选择练习，也可请求服务端对话模型生成一道独立预测题。模型只接收误区名称，题目须通过本地执行与唯一答案校验。学习洞察统计本项目的运行、修复与首次答题记录，可导出 HTML 或 Word。

知识检索资料在 knowledge_base/python_misconceptions.json。可用 python tools/evaluate_r10_knowledge.py --offline --output docs/evidence/studio-r10 复测离线检索。模型和学习效果的实测范围见随附验收材料。

## Docker 本地部署

安装 Docker Compose 后运行 docker compose up --build -d，在本机浏览器打开 http://localhost:8780/ 。项目数据保存在 studio-data 卷中。容器默认使用本地模式。对话模型使用 LLM__ 系列配置，服务端视觉模型使用独立的 VISION_LLM__MODEL、VISION_LLM__BASE_URL 和 VISION_LLM__API_KEY。保持同一站点提供页面和 API。
