import json
import os
from pathlib import Path

SENSITIVE_NAMES = {"api_key", "api_keys", "password", "passwd", "token", "secret", "secret_key", "cookie", "cookies", "authorization", "private_key", "access_key", "access_key_id", "access_key_secret", "app_key", "appkey", "sendkey", "subscription_key", "room_owner_auth_code", "webhook"}
SENSITIVE_SUFFIXES = ("_password", "_token", "_secret", "_api_key", "_secret_key")


def resolve_config_path(root=None):
    explicit = os.environ.get("LUNA_CONFIG_PATH")
    if explicit:
        return explicit
    root = Path(root) if root is not None else Path(__file__).resolve().parent.parent
    local = root / "config.local.json"
    return str(local if local.is_file() else root / "config.json")


def redact_config_secrets(value):
    if isinstance(value, list):
        return [redact_config_secrets(item) for item in value]
    if not isinstance(value, dict):
        return value
    redacted = {}
    for key, item in value.items():
        name = str(key).lower()
        if name in SENSITIVE_NAMES or name.endswith(SENSITIVE_SUFFIXES):
            if isinstance(item, list):
                redacted[key] = ["" for _ in item]
            elif isinstance(item, dict):
                redacted[key] = {}
            else:
                redacted[key] = "" if item is not None else None
        else:
            redacted[key] = redact_config_secrets(item)
    return redacted


def collect_config_secrets(value):
    secrets = []
    if isinstance(value, list):
        for item in value:
            secrets.extend(collect_config_secrets(item))
    elif isinstance(value, dict):
        for key, item in value.items():
            name = str(key).lower()
            if name in SENSITIVE_NAMES or name.endswith(SENSITIVE_SUFFIXES):
                candidates = item if isinstance(item, list) else [item]
                secrets.extend(candidate for candidate in candidates if isinstance(candidate, str) and candidate)
            else:
                secrets.extend(collect_config_secrets(item))
    return secrets


def redact_secret_text(value, secrets):
    text = str(value)
    for secret in secrets:
        if isinstance(secret, str) and secret:
            text = text.replace(secret, '[已隐藏]')
    return text

class Config:
    # 单例模式
    # _instance = None
    config = None

    # def __new__(cls, *args, **kwargs):
    #     if not cls._instance:
    #         cls._instance = super(Config, cls).__new__(cls)  # 不再传递 *args, **kwargs
    #     return cls._instance

    def __init__(self, config_file):
        from tidecue_hooks import config as desktop_config
        if desktop_config is not None:
            from copy import deepcopy
            self.config = deepcopy(desktop_config)
            return
        if self.config is None:
            with open(config_file, 'r', encoding="utf-8") as f:
                self.config = json.load(f)
    
    def __getitem__(self, key):
        return self.config.get(key)
    
    def get(self, *keys):
        result = self.config
        for key in keys:
            result = result.get(key, None)
            if result is None:
                break
        return result
