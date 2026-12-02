"""Resolve the selected OpenAI-compatible connection without mutating configuration."""
from urllib.parse import urlsplit

OPENAI_COMPATIBLE = "openai_compatible"
DEEPSEEK = "deepseek"
DEEPSEEK_API = "https://api.deepseek.com"
DEEPSEEK_MODEL = "deepseek-flash"


def _connection(data):
    result = dict(data)
    if isinstance(result.get('api_key'), str):
        key = result['api_key'].strip()
        result['api_key'] = [key] if key else []
    return result


def resolve_llm_profile(config):
    profile = config.get("model_profile") or OPENAI_COMPATIBLE
    model = dict(config.get("chatgpt") or {})
    if profile == OPENAI_COMPATIBLE:
        return _connection(config.get("openai") or {}), model
    if profile == DEEPSEEK:
        deepseek = config.get("deepseek") or {}
        model["model"] = deepseek.get("model", "")
        return _connection({"api": deepseek.get("api", ""), "api_key": deepseek.get("api_key") or []}), model
    raise ValueError(f"不支持的大模型配置档案：{profile}")


def validate_llm_profile(config):
    if config.get("chat_type") != "chatgpt":
        return None
    try:
        connection, model = resolve_llm_profile(config)
    except ValueError as error:
        return str(error)
    api = connection.get("api")
    if not api:
        return "请填写当前大模型的 API 地址"
    try:
        url = urlsplit(api)
        if (url.scheme not in ('http', 'https') or not url.hostname or url.username or url.password
                or url.query or url.fragment):
            return "当前大模型的 API 地址无效，请填写不含凭据的 HTTP(S) 地址"
        url.port
    except (TypeError, ValueError):
        return "当前大模型的 API 地址无效，请填写不含凭据的 HTTP(S) 地址"
    keys = connection.get("api_key") or []
    keys = [keys] if isinstance(keys, str) else keys
    if not any(isinstance(key, str) and key.strip() for key in keys):
        return "请填写当前大模型的 API 密钥"
    if not model.get("model"):
        return "请填写当前大模型的模型名"
    return None
