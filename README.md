# HER Desktop

Wails v2 + Go + 原生 HTML/CSS/JS。采用 WebView2（Windows）或 WKWebView（macOS）。无 Python 服务、账号系统、监听端口或云数据库。原型页面通过 Wails 绑定与 Go 通信。

## 本地使用

1. 启动本机 Magpie，提供 OpenAI 兼容的 GET /v1/models 和 POST /v1/chat/completions。HER 只访问 http://127.0.0.1:3425/v1，不跟随重定向。若需认证，启动 HER 前设置环境变量 MAGPIE_API_KEY。
2. 从齿轮进入「模型与接口 → 新增模型」，拉取或手动填写模型 ID，点选默认模型并「添加并使用」。测试连接只验证模型列表。上传截图前须选择支持图像输入的模型，并勾选「支持图片输入」。
3. 首页默认临时分析。关联联系人后保存，或先建联系人再新建分析。Bot 页支持私聊、群聊、@ 指定角色。不同成员使用本轮开始前的同一份群内历史，独立发起 SSE 请求。再次点发送位置的停止键可取消当前批次。
4. 在「空间 → Bot 管理」设置角色、模型与 Skill。未绑定模型的角色使用默认模型。Skill 仅作为文本指令。没有自动执行系统命令的能力。

## 构建与测试

使用 Go 1.24.5 或兼容版本。前端内嵌，不依赖 npm、前端构建服务器或额外安装 Wails CLI。

- Windows 安装 WebView2 Runtime，在项目目录执行 PowerShell 脚本 ./build.ps1 生成 build/bin/HER.exe。
- macOS 安装 Xcode Command Line Tools，运行 bash build-mac.sh，在本机架构上生成 build/bin/HER.dmg。采用本机临时签名，未做 Apple 公证。
- go test ./... 验证 SQLite、附件及模拟 SSE。node tests/frontend.cjs 验证绑定交互，不需要真实密钥。

## 数据边界

Windows 使用 %LOCALAPPDATA%/HER，macOS 使用 ~/Library/Application Support/HER。her.db 使用 modernc.org/sqlite，消息按会话和顺序存储。其余配置、联系人及角色等保存在版本化 JSON 状态中。截图保存在 screenshots 目录，以内容摘要去重。清空会话后清理无引用截图。JSON 导出不含截图。完整迁移请先退出程序再备份整个数据目录。旧版 Python 库和网页浏览器数据没有自动迁移。

- 数据未加密。使用合成数据试运行。模型可能经由 Magpie 转发至云服务。临时分析跳过 HER 持久化，不能控制网关日志或第三方留存。
- 已授权的对话可能包含个人资料、同一联系人的历史分析、记忆和事件。群聊可读取群内历史，不读取角色私聊。图片仅随当前问题发送。
- 保存时仍会传输并比对全量文字，仅改写发生变化的消息。截图提交后使用本地引用，随页面按需读取。启动仍会加载全部文字。每张图上限 16 MiB。模型上下文过长时请开启新会话。视觉分析基于模型能力，尚无独立 OCR 校正、去重或自动学习。
- 本次范围为桌面实现，iOS 留待后续。docs/HER_PRD_V1.0.md 记录原始产品需求，其中 Web/PWA 发布、登录和服务端存储部分以本次桌面设计为准。
