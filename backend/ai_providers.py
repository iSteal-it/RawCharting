"""Translate the shared chart conversation to Chat Completions or Messages."""
from __future__ import annotations

import base64
import json
from urllib.parse import urlsplit
from uuid import uuid4

import requests
from google.genai import types

PROVIDERS = {
    "google": "",
    "openai": "https://api.openai.com/v1/chat/completions",
    "anthropic": "https://api.anthropic.com/v1/messages",
    "custom": "",
}


def endpoint_for(provider: str, url: str = "") -> str:
    if provider not in PROVIDERS:
        raise ValueError("Unknown AI provider.")
    if provider != "custom":
        return PROVIDERS[provider]
    url = url.strip().rstrip("/")
    parts = urlsplit(url)
    local = parts.hostname in {"localhost", "127.0.0.1", "::1"}
    if (not parts.hostname or parts.username is not None or parts.password is not None
            or parts.query or parts.fragment or "\\" in url or any(c.isspace() for c in url)
            or not (parts.scheme == "https" or (local and parts.scheme == "http"))):
        raise ValueError("Use an HTTPS endpoint without credentials or query parameters. HTTP is allowed on localhost.")
    return url if parts.path.endswith("/chat/completions") else url + "/chat/completions"


def _image(blob, anthropic):
    data = base64.b64encode(blob.data).decode("ascii")
    if anthropic:
        return {"type": "image", "source": {"type": "base64", "media_type": blob.mime_type, "data": data}}
    return {"type": "image_url", "image_url": {"url": f"data:{blob.mime_type};base64,{data}"}}


def messages_for(contents, anthropic):
    messages = []
    for content in contents:
        role = "assistant" if content.role == "model" else "user"
        blocks, calls, results = [], [], []
        for part in content.parts or []:
            if part.function_call:
                call = part.function_call
                if anthropic:
                    blocks.append({"type": "tool_use", "id": call.id, "name": call.name, "input": call.args or {}})
                else:
                    calls.append({"type": "function", "id": call.id, "function": {
                        "name": call.name, "arguments": json.dumps(call.args or {})}})
            elif part.function_response:
                result = part.function_response
                text = json.dumps(result.response, ensure_ascii=False)
                images = [_image(p.inline_data, anthropic) for p in result.parts or [] if p.inline_data]
                if anthropic:
                    results.append({"type": "tool_result", "tool_use_id": result.id,
                                    "content": [{"type": "text", "text": text}, *images]})
                else:
                    messages.append({"role": "tool", "tool_call_id": result.id, "content": text})
                    blocks.extend(images)
            elif part.inline_data:
                blocks.append(_image(part.inline_data, anthropic))
            elif part.text and not part.thought:
                blocks.append({"type": "text", "text": part.text})
        if blocks or calls or results:
            if anthropic:
                messages.append({"role": role, "content": results + blocks})
            else:
                value = blocks or None
                if blocks and all(b["type"] == "text" for b in blocks):
                    value = "\n".join(b["text"] for b in blocks)
                message = {"role": role, "content": value}
                if calls:
                    message["tool_calls"] = calls
                messages.append(message)
    return messages


def _parse_reply(data, anthropic, allowed):
    parts = []

    def add_call(name, args, call_id):
        if name not in allowed or not isinstance(args, dict):
            raise ValueError("The AI returned an unsupported chart action.")
        parts.append(types.Part(function_call=types.FunctionCall(
            id=call_id or uuid4().hex, name=name, args=args)))

    if anthropic:
        for block in data["content"]:
            if block["type"] == "text":
                parts.append(types.Part.from_text(text=block["text"]))
            elif block["type"] == "tool_use":
                add_call(block["name"], block["input"], block["id"])
    else:
        message = data["choices"][0]["message"]
        if message.get("content"):
            parts.append(types.Part.from_text(text=message["content"]))
        for call in message.get("tool_calls") or []:
            fn = call["function"]
            add_call(fn["name"], json.loads(fn["arguments"]), call.get("id"))
    if not parts:
        raise ValueError("The model returned no text or chart actions.")
    return types.Content(role="model", parts=parts)


def request_model(settings, model, instruction, contents, declarations):
    anthropic = settings["provider"] == "anthropic"
    headers = {}
    if anthropic:
        headers["x-api-key"] = settings["api_key"]
        headers["anthropic-version"] = "2023-06-01"
    elif settings["api_key"]:
        headers["Authorization"] = "Bearer " + settings["api_key"]
    messages = messages_for(contents, anthropic)
    payload = {"model": model, "messages": messages}
    if anthropic:
        payload.update(system=instruction, max_tokens=4096)
    else:
        messages.insert(0, {"role": "system", "content": instruction})
    if declarations:
        tools = []
        for decl in declarations:
            spec = {"name": decl.name, "description": decl.description,
                    "input_schema" if anthropic else "parameters": decl.parameters_json_schema or
                    {"type": "object", "properties": {}}}
            tools.append(spec if anthropic else {"type": "function", "function": spec})
        payload["tools"] = tools
    try:
        response = requests.post(settings["endpoint"], headers=headers, json=payload,
                                 timeout=(10, 150), allow_redirects=False)
    except requests.RequestException:
        raise ValueError("Could not reach the AI provider. Check the endpoint and connection.") from None
    if not 200 <= response.status_code < 300:
        hint = {
            401: "Check the API key.",
            403: "Check the key and model permissions.",
            404: "Check the endpoint and model ID.",
            429: "Rate limit reached. Check your quota or retry later.",
        }.get(response.status_code, "Check model support for tools and images, or turn off chart tools.")
        raise ValueError(f"AI provider returned HTTP {response.status_code}. {hint}")
    try:
        return _parse_reply(response.json(), anthropic, {decl.name for decl in declarations})
    except (KeyError, TypeError, IndexError, json.JSONDecodeError, requests.exceptions.JSONDecodeError):
        raise ValueError("Unexpected AI response. Check the endpoint format and model ID.") from None

