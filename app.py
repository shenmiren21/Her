"""Single-user development server. Bind to loopback only."""
import os
import secrets
import sqlite3
from contextlib import closing
from pathlib import Path

import httpx
from fastapi import Depends, FastAPI, HTTPException
from fastapi.security import HTTPBasic, HTTPBasicCredentials
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

root = Path(__file__).resolve().parent
auth = HTTPBasic()


def login(user: HTTPBasicCredentials = Depends(auth)):
    password = os.getenv("HER_PASSWORD", "")
    if not password or user.username != "her" or not secrets.compare_digest(
        user.password.encode(), password.encode()
    ):
        raise HTTPException(401, "请检查账号与密码", headers={"WWW-Authenticate": "Basic"})


app = FastAPI(dependencies=[Depends(login)], docs_url=None, redoc_url=None, openapi_url=None)


def database():
    path = Path(os.getenv("HER_DB", root / "data" / "her.sqlite"))
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path)
    db.row_factory = sqlite3.Row
    db.execute("""CREATE TABLE IF NOT EXISTS exchanges (
        id INTEGER PRIMARY KEY, question TEXT NOT NULL, answer TEXT NOT NULL,
        created TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL)""")
    return db


class Message(BaseModel):
    text: str = Field(min_length=1, max_length=12000)
    temporary: bool = True


@app.get("/api/history")
def history():
    with closing(database()) as db:
        rows = db.execute("SELECT * FROM exchanges ORDER BY id DESC LIMIT 50").fetchall()
        return [dict(r) for r in reversed(rows)]


def complete(messages):
    url = os.getenv("HER_BASE_URL", "").rstrip("/")
    model = os.getenv("HER_MODEL")
    if not model or not url.startswith("https://"):
        raise HTTPException(503, "请在服务端配置 HTTPS 接口和模型名称")
    headers = {}
    if key := os.getenv("HER_API_KEY"):
        headers["Authorization"] = "Bearer " + key
    try:
        res = httpx.post(url + "/chat/completions", headers=headers,
                         json={"model": model, "messages": messages}, timeout=45)
        res.raise_for_status()
        answer = res.json()["choices"][0]["message"]["content"]
        if isinstance(answer, str) and answer.strip():
            return answer
    except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError):
        pass
    raise HTTPException(502, "模型请求失败或响应为空，请检查服务端配置")


@app.post("/api/chat")
def chat(data: Message):
    text = data.text.strip()
    if not text:
        raise HTTPException(422, "请输入文字")
    messages = [{"role": "system", "content": "你是 HER，私人沟通顾问。区分事实和猜测，给出自然的回复建议。"}]
    if not data.temporary:
        for row in history()[-6:]:
            messages.extend([{"role": "user", "content": row["question"]},
                             {"role": "assistant", "content": row["answer"]}])
    answer = complete(messages + [{"role": "user", "content": text}])
    if not data.temporary:
        with closing(database()) as db, db:
            db.execute("INSERT INTO exchanges(question,answer) VALUES (?,?)", (text, answer))
    return {"answer": answer}


app.mount("/", StaticFiles(directory=root / "web", html=True))
