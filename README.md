# HER · 私人沟通顾问

[产品需求文档](docs/HER_PRD_V1.0.md) · 第一轮本机开发版

## Windows 快速启动

安装 Python 3.12，在仓库根目录打开 PowerShell，运行

```powershell
.\start.ps1
```

启动脚本会创建虚拟环境、安装依赖并提示输入本机登录密码、可信的 HTTPS 服务地址（含版本路径）、模型 ID 和 API Key。密码使用至少 8 位无空格 ASCII 字符。模型服务须兼容 OpenAI Chat Completions。留空服务地址可仅查看 UI。不要把密钥放进 URL、聊天消息或代码。

- [文字对话](http://127.0.0.1:8000/chat.html) 使用服务端模型配置。浏览器登录用户名为 her，密码为启动时设置的本机密码。默认临时提问只发本次文字。取消勾选后进入单一私人会话，最近 6 轮随新问题一起发送给服务商，显示最近 50 轮。失败不会保存。
- [原型首页](http://127.0.0.1:8000/) 保留原有截图、Bot 和空间演示。演示回复和浏览器存储独立于文字对话。模型设置表单不会修改服务端配置。

停止服务请按 Ctrl+C。仅绑定本机回环地址，禁止直接暴露到公网。HTTP Basic 仅用于本机 API，静态资源公开可读。浏览器可能缓存登录信息。数据库 data/her.sqlite 未加密，临时问题仍会发送至配置的模型提供商。请先用合成数据测试。正式的联系人隔离、截图识别、流式输出、群聊推理与手机访问尚未接入。

## 手动运行与测试

使用 Python 3.12 安装 requirements.txt，设置 HER_PASSWORD、HER_BASE_URL、HER_MODEL 和 HER_API_KEY 环境变量。HER_DB 可覆盖数据库路径。

```sh
python -m pip install -r requirements.txt
python -m unittest discover -s tests -v
python -m uvicorn app:app --host 127.0.0.1 --port 8000
```

自动化测试使用临时 SQLite 数据库和模拟模型响应，不需要 API Key。
