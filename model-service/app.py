import asyncio
from contextlib import asynccontextmanager
import os
import re
import secrets

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
import httpx
from pydantic import ValidationError

from deepseek import SelectionRequest, TranslationRequest, request_response
import speech

MAX_BODY = 10 * 1024 * 1024
BEARER = re.compile(r"Bearer ([!-~]{1,300})\Z")
UPSTREAM_ERRORS = {
    400: "DeepSeek 无法处理本次请求，可以尝试缩小选区。",
    401: "DeepSeek 密钥无效，请在设置中更新后重试。",
    402: "DeepSeek API 账户余额不足。",
    403: "DeepSeek 拒绝了该请求，请检查密钥权限。",
    413: "选区图片过大，请缩小选区后重试。",
    422: "DeepSeek 无法处理本次选区，请重新框选。",
    429: "DeepSeek 当前请求较多，请稍后重试。",
}


@asynccontextmanager
async def lifespan(application: FastAPI):
    token = os.environ.get("MODEL_SERVICE_TOKEN", "")
    if not token:
        raise RuntimeError("MODEL_SERVICE_TOKEN must be configured")
    application.state.token = token
    application.state.api_key = os.environ.get("DEEPSEEK_API_KEY", "").strip()
    timeout = httpx.Timeout(135, connect=8, write=20, pool=8)
    async with httpx.AsyncClient(timeout=timeout, follow_redirects=False) as client:
        application.state.client = client
        yield


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


def error(status: int, message: str):
    return JSONResponse({"error": message}, status_code=status)


def authorized(request: Request):
    supplied = request.headers.get("x-reader-internal-token", "")
    return secrets.compare_digest(supplied.encode(), request.app.state.token.encode())


@app.get("/internal/health")
async def health(request: Request):
    if not authorized(request):
        return error(403, "请求来源无效。")
    configured = bool(request.app.state.api_key)
    return Response(status_code=200, headers={"X-Reader-Key-Configured": str(configured).lower()})


@app.post("/internal/transcribe")
async def transcribe(request: Request):
    if not authorized(request):
        return error(403, "请求来源无效。")
    if request.headers.get("content-type") != "application/octet-stream":
        return error(415, "录音格式不正确。")
    pcm = bytearray()
    async for chunk in request.stream():
        if len(pcm) + len(chunk) > speech.MAX_BYTES:
            return error(413, "录音过长，请分段说话。")
        pcm.extend(chunk)
    try:
        text = await asyncio.to_thread(speech.transcribe, pcm)
    except FileNotFoundError:
        return error(503, "请先运行 python model-service/speech.py 安装语音模型。")
    except ImportError:
        return error(503, "请安装 model-service/requirements.txt 中的语音识别依赖。")
    except RuntimeError:
        return error(503, "本机语音模型运行失败。")
    if not text:
        return error(422, "没有听清，请按住再说一次。")
    return {"text": text}


@app.post("/internal/answer")
async def answer(request: Request):
    return await stream_reply(request, SelectionRequest, "问题、选区或对话内容无效，请检查后重试。")


@app.post("/internal/translate")
async def translate(request: Request):
    return await stream_reply(request, TranslationRequest, "选中的文字无效或超过 6000 字，请重新选择。")


async def stream_reply(request: Request, payload_type: type[SelectionRequest] | type[TranslationRequest],
                       invalid_message: str):
    if not authorized(request):
        return error(403, "请求来源无效。")
    override = BEARER.fullmatch(request.headers.get("authorization", ""))
    key = override.group(1) if override else request.app.state.api_key
    if not key:
        return error(401, "请先在设置中配置 DeepSeek API 密钥。")
    if request.headers.get("content-type", "").split(";", 1)[0].strip().lower() != "application/json":
        return error(415, "请发送 JSON 请求。")

    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > MAX_BODY:
            return error(413, "请求过大，请缩小选区。")
        body.extend(chunk)
    try:
        payload = payload_type.model_validate_json(body)
    except ValidationError:
        return error(400, invalid_message)

    try:
        upstream = await request_response(request.app.state.client, payload, key)
    except httpx.TimeoutException:
        return error(504, "连接 DeepSeek 超时，请重试。")
    except httpx.HTTPError:
        return error(502, "无法连接 DeepSeek，请检查网络后重试。")

    if not upstream.is_success:
        await upstream.aclose()
        message = UPSTREAM_ERRORS.get(upstream.status_code)
        return error(upstream.status_code, message) if message else error(502, "DeepSeek 暂时无法完成请求。")
    if "text/event-stream" not in upstream.headers.get("content-type", ""):
        await upstream.aclose()
        return error(502, "DeepSeek 返回了无法读取的内容，请重试。")

    async def events():
        try:
            async with asyncio.timeout(145):
                async for chunk in upstream.aiter_bytes():
                    yield chunk
        except (TimeoutError, httpx.HTTPError):
            yield b'\n\ndata: {"type":"response.failed"}\n\n'
        finally:
            await upstream.aclose()

    return StreamingResponse(events(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache, no-transform"})
