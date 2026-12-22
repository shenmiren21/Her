import os
import tempfile
import unittest
from unittest.mock import patch
import httpx
from fastapi.testclient import TestClient
from app import app


class ApiTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        env = patch.dict(os.environ, HER_PASSWORD="devtest", HER_DB=folder.name+"/test.db",
                         HER_MODEL="test", HER_BASE_URL="https://example.invalid/v1")
        env.start()
        self.addCleanup(env.stop)
        self.client = TestClient(app)
        self.client.auth = ("her", "devtest")

    def test_login(self):
        self.assertEqual(TestClient(app).get("/api/history").status_code, 401)

    def test_pages(self):
        for path in ("/", "/chat.html"):
            self.assertEqual(self.client.get(path).status_code, 200)

    @patch("app.complete",return_value="回答")
    def test_saved_and_temporary(self,model):
        for text,temp in [("A",False),("B",True),("C",False)]:
            r=self.client.post("/api/chat",json={"text":text,"temporary":temp})
            self.assertEqual(r.json(),{"answer":"回答"})
        self.assertEqual(len(model.call_args_list[1].args[0]),2)
        self.assertEqual(len(model.call_args_list[2].args[0]),4)
        self.assertEqual([x["question"] for x in TestClient(app).get("/api/history", auth=("her","devtest")).json()],["A","C"])

    @patch("app.httpx.post",side_effect=httpx.TimeoutException("private"))
    def test_failure(self,post):
        r=self.client.post("/api/chat",json={"text":"x","temporary":False})
        self.assertEqual(r.status_code,502)
        self.assertNotIn("private",r.text)
        self.assertEqual(self.client.get("/api/history").json(),[])

    def test_empty(self):
        self.assertEqual(self.client.post("/api/chat",json={"text":"  "}).status_code,422)

    @patch("app.httpx.post")
    def test_adapter(self,post):
        post.return_value=httpx.Response(200,request=httpx.Request("POST","https://example.invalid"),json={"choices":[{"message":{"content":"done"}}]})
        self.assertEqual(self.client.post("/api/chat",json={"text":"test"}).json(),{"answer":"done"})
        self.assertEqual(post.call_args.args[0],"https://example.invalid/v1/chat/completions")
