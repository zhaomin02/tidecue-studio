from importlib.util import find_spec


def configured_modules(config):
    platform = config.get('platform')
    chat = config.get('chat_type')
    tts = config.get('audio_synthesis_type')
    features = []
    platform_modules = {'dy': ('websocket', 'websocket-client'), 'bilibili': ('bilibili_api', 'bilibili-api-python'),
                        'bilibili2': ('brotli', 'brotli'), 'dy2': ('betterproto', 'betterproto'), 'wxlive': ('playwright', 'playwright'),
                        'youtube': ('pytchat', 'pytchat'), 'tiktok': ('TikTokLive', 'TikTokLive')}
    model_modules = {'tongyi': ('dashscope', 'dashscope'), 'gemini': ('google.generativeai', 'google-generativeai'),
                     'zhipu': ('zhipuai', 'zhipuai'), 'my_wenxinworkshop': ('wenxinworkshop', 'WenXinWorkshop SDK'),
                     'volcengine': ('volcenginesdkarkruntime', 'volcengine-python-sdk[ark]')}
    voice_modules = {'gradio_tts': ('gradio_client', 'gradio-client'), 'elevenlabs': ('elevenlabs', 'elevenlabs')}
    for value, options in ((platform, platform_modules), (chat, model_modules), (tts, voice_modules)):
        if value in options:
            features.append(options[value])
    talk = config.get('talk', {})
    if talk.get('direct_run_talk') or talk.get('key_listener_enable'):
        if talk.get('type') == 'faster_whisper':
            features.append(('faster_whisper', 'faster-whisper'))
        if talk.get('type') == 'sensevoice':
            features.append(('funasr', 'funasr'))
    if config.get('sd', {}).get('enable'):
        features.append(('webuiapi', 'webuiapi'))
    return features


def missing(config):
    absent = []
    for module, distribution in configured_modules(config):
        try:
            if find_spec(module) is None:
                absent.append(distribution)
        except (ImportError, ValueError):
            absent.append(distribution)
    return list(dict.fromkeys(absent))
