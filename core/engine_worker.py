import base64
import json
import os
from pathlib import Path
import runpy
import sys
import threading
import traceback

from core.dependencies import missing
from core.secrets import redact_text, scrub, secret_values


ENGINE = Path(__file__).resolve().parents[1] / 'engine'


def run(initial):
    sys.path.insert(0, str(ENGINE))
    os.environ['LUNA_CONFIG_PATH'] = str(ENGINE / 'defaults.json')
    import tidecue_hooks as hooks
    credentials = {}
    scrub(initial['config'], removed=credentials)
    sensitive = [item for value in credentials.values() for item in secret_values(value)]
    protocol = sys.stdout
    sys.stdout = sys.stderr
    lock = threading.Lock()

    def emit(event, **payload):
        sanitized = {key: redact_text(value, sensitive)[:2400] if isinstance(value, str) else value for key, value in payload.items()}
        with lock:
            protocol.write(json.dumps({'event': event, **sanitized}, ensure_ascii=True, allow_nan=False) + '\n')
            protocol.flush()

    hooks.enabled = True
    hooks.config = initial['config']
    hooks.publisher = emit
    from utils.my_log import logger
    logger.remove()
    logger.add(lambda msg: emit('log', text=msg.record['message'], level=msg.record['level'].name), level='INFO', diagnose=False)

    mode = initial.get('mode', 'engine')
    if mode in {'model', 'voice', 'copy'}:
        try:
            if mode == 'model':
                from utils.gpt_model.chatgpt import Chatgpt
                from utils.llm_profile import resolve_llm_profile
                connection, model = resolve_llm_profile(hooks.config)
                model['stream'] = False
                answer = Chatgpt(connection, model).get_gpt_resp('TideCue 测试', '请用一句简短的话打招呼。', stream=False)
                if not isinstance(answer, str) or not answer.strip():
                    raise RuntimeError('empty response')
                emit('test_complete', detail=answer[:250])
            else:
                import asyncio
                from utils.audio import Audio
                audio = Audio(str(ENGINE / 'defaults.json'), type=2)
                text = initial.get('text', '你好，这里是潮汐直播台。')
                if mode == 'copy':
                    draft = Path.cwd() / 'out/copywriting' / 'tidecue-draft.txt'
                    draft.write_text(text, encoding='utf-8')
                    output = asyncio.run(audio.copywriting_synthesis_audio(str(draft), str(draft.parent), hooks.config['audio_synthesis_type']))
                    draft.unlink(missing_ok=True)
                else:
                    output = asyncio.run(audio.audio_synthesis_use_local_config(text, hooks.config['audio_synthesis_type']))
                target = Path(output).resolve() if output else None
                if target is None or not target.is_relative_to(Path.cwd()) or not target.is_file() or target.stat().st_size > 2 * 1024 * 1024:
                    raise RuntimeError('invalid audio output')
                mime = {'wav': 'audio/wav', 'mp3': 'audio/mpeg', 'ogg': 'audio/ogg'}.get(target.suffix.removeprefix('.').lower(), 'audio/mpeg')
                emit('test_complete', detail='试听已生成', audio={'mime': mime, 'bytes': base64.b64encode(target.read_bytes()).decode('ascii')})
        except Exception:
            emit('test_failed', detail='联网测试失败。请核对地址、网络、服务额度和凭据。')
        return

    absent = missing(hooks.config)
    if absent:
        emit('engine_blocked', detail='此配置缺少 ' + '、'.join(absent) + '。请在「系统与版本」指定匹配的扩展环境。')
        return
    import numpy
    from pygame import mixer
    config = hooks.config
    needs_playback = any((config['audio_synthesis_type'] != 'none', config.get('choose_song', {}).get('enable'),
                          config.get('bgm', {}).get('enable'), config.get('local_qa', {}).get('audio', {}).get('enable')))
    if needs_playback and config['play_audio']['enable'] and config['play_audio']['player'] == 'pygame':
        try:
            mixer.init()
        except Exception:
            emit('engine_blocked', detail='无法打开默认 Windows 播放设备。请检查系统音频，或关闭电脑播放后重试。')
            return

    def control():
        for line in sys.stdin:
            try:
                message = json.loads(line)
                operation = message['op']
                anchor = hooks.binding
                if operation == 'stop':
                    os._exit(0)
                if not anchor:
                    continue
                if operation == 'pause':
                    if message['paused']:
                        hooks.paused.set()
                        anchor.audio.clear_queue('message_queue')
                        anchor.audio.clear_queue('voice_tmp_path_queue')
                        anchor.stop_audio()
                    else:
                        hooks.paused.clear()
                    emit('paused', paused=hooks.paused.is_set())
                if operation == 'speak':
                    hooks.manual.active = True
                    try:
                        anchor.reread_handle({'platform': 'desktop', 'username': '导播', 'content': message['text']}, filter=True)
                    finally:
                        hooks.manual.active = False
                if operation == 'copy_pause':
                    if message.get('paused'):
                        anchor.audio.pause_copywriting_play()
                    else:
                        anchor.audio.unpause_copywriting_play()
                if operation == 'simulate' and not hooks.paused.is_set():
                    anchor.process_data({'platform': 'desktop', 'username': '本机测试', 'content': message['text'], '_tidecue_simulated': True}, 'comment')
                if operation == 'usage':
                    from utils.model_usage import model_usage
                    emit('usage', usage=model_usage.snapshot())
            except Exception:
                emit('log', level='ERROR', text='本机主播未能执行操作，请检查音频设备及设置。')
        os._exit(0)

    threading.Thread(target=control, daemon=True).start()
    try:
        runpy.run_path(str(ENGINE / 'main.py'), run_name='__main__')
    except Exception:
        emit('engine_blocked', detail=redact_text(traceback.format_exc(limit=4), sensitive)[-1700:])
        os._exit(2)


if __name__ == '__main__':
    raw = sys.stdin.readline(5 * 1024 * 1024)
    run(json.loads(raw))
