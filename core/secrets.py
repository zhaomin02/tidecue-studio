import re
from urllib.parse import urlsplit

SECRET_NAMES = frozenset({
    'key', 'apikey', 'secret', 'password', 'passwd', 'token', 'cookie', 'cookies',
    'authorization', 'appkey', 'appid', 'secretid', 'secretkey', 'accesskey', 'accesskeyid',
    'accesstoken', 'refreshtoken', 'privatekey', 'webhook', 'sendkey', 'subscriptionkey',
    'clientsecret', 'authcode', 'roomownerauthcode', 'sessdata', 'bilijct', 'oauth', 'passwd',
})
PUBLIC_KEYS = frozenset({'triggerkey', 'stoptriggerkey', 'shortcutkey', 'keys', 'hotkey'})
INLINE_SECRET = re.compile(r'(?i)(?:bearer\s+[^\s,;]+|sk-[a-z0-9_-]{16,}|gh[pousr]_[a-z0-9]{20,}|github_pat_[a-z0-9_]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)')


def name_key(name):
    return re.sub(r'[^a-z0-9]', '', name.lower())


def secret_name(name):
    normalized = name_key(name)
    return (normalized not in PUBLIC_KEYS and
            (normalized in SECRET_NAMES or normalized in {'bilijct', 'apikeys', 'secretaccesskey', 'accesskeysecret'}
             or normalized.endswith(('apikey', 'password', 'token', 'secret', 'cookie', 'secretkey', 'webhook'))))


def unsafe_string(value):
    if INLINE_SECRET.search(value):
        return True
    if value.lower().startswith(('http://', 'https://', 'ws://', 'wss://')):
        try:
            parsed = urlsplit(value)
            return parsed.username is not None or bool(re.search(r'(?i)(?:^|&)(?:key|token|secret|auth|signature|password|code|access_token)=', parsed.query))
        except ValueError:
            return True
    return False


def placeholder(value):
    if isinstance(value, list):
        return []
    if isinstance(value, dict):
        return {}
    return ''


def scrub(value, path=(), removed=None):
    if isinstance(value, dict):
        clean = {}
        for name, item in value.items():
            item_path = (*path, name)
            if secret_name(name):
                if removed is not None and item:
                    removed[item_path] = item
                clean[name] = placeholder(item)
            else:
                clean[name] = scrub(item, item_path, removed)
        return clean
    if isinstance(value, list):
        return [scrub(item, (*path, index), removed) for index, item in enumerate(value)]
    if isinstance(value, str) and unsafe_string(value):
        if removed is not None:
            removed[path] = value
        return ''
    return value


def redact_text(value, sensitive=()):
    text = INLINE_SECRET.sub('[已隐藏]', str(value))
    for item in sorted(set(sensitive), key=len, reverse=True):
        if len(item) >= 4:
            text = text.replace(item, '[已隐藏]')
    return text


def secret_values(value):
    if isinstance(value, str):
        return [value]
    if isinstance(value, (list, dict)):
        return [secret for item in (value.values() if isinstance(value, dict) else value) for secret in secret_values(item)]
    return []
