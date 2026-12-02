from copy import deepcopy
import json
import math
import os
from pathlib import Path
import socket
import struct
import tempfile
import time
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import urlopen
import wave

from core.handoff import export_collection
from core.session import Session, tcp
from core.storage import Profile, read_json, atomic_json
from engine.utils.llm_profile import resolve_llm_profile
from engine.utils.model_usage import ModelUsage


def port():
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0))
        return probe.getsockname()[1]


class TestVault:
    def __init__(self):
        self.data = {}

    def seal(self, data):
        key = str(len(self.data) + 1)
        self.data[key] = deepcopy(data)
        return key

    def open(self, key):
        return deepcopy(self.data.get(key, {}))


class StorageTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='潮汐 配置测试')
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.profile = Profile(self.directory / 'data', TestVault())

    def test_revision_backup_and_independent_stage(self):
        start = self.profile.public()
        data = deepcopy(start['config'])
        data['chat_type'] = 'reread'
        self.profile.save_config(0, data, [])
        with self.assertRaisesRegex(ValueError, '配置已更改'):
            self.profile.save_config(0, data, [])
        backup = self.profile.backup()
        start['stage']['portrait']['header']['title'] = '竖屏测试'
        self.profile.save_stage(0, start['stage'])
        self.assertEqual(self.profile.public()['revision'], 1)
        self.assertEqual(self.profile.public()['stageRevision'], 1)
        self.profile.restore(backup)
        self.assertNotEqual(self.profile.public()['stage']['portrait']['header']['title'], '竖屏测试')

    def test_import_review_and_credentials_never_in_clear_profile(self):
        config_file = self.directory / 'config.local.json'
        original = {'platform':'dy', 'chat_type':'chatgpt', 'openai': {'api_key':['private-sample-key'], 'api':'https://example.test/v1'},
                    'bilibili': {'cookie':'never-import-this'}, 'webui':{'port':8000}, 'live2d':{'port':12346}}
        atomic_json(config_file, original)
        before = config_file.read_bytes()
        view = self.profile.preview_import(config_file)
        self.assertIn('webui', view['retired'])
        self.assertEqual(view['importableKeys'], ['openai.api_key'])
        self.assertNotIn('private-sample-key', json.dumps(view))
        self.assertFalse(self.profile.file.exists())
        self.profile.commit_import(view['token'], keep_keys=True)
        self.assertEqual(self.profile.effective()['openai']['api_key'], ['private-sample-key'])
        self.assertNotIn('private-sample-key', self.profile.file.read_text(encoding='utf-8'))
        self.assertNotIn('never-import-this', json.dumps(self.profile.effective()))
        self.assertEqual(before, config_file.read_bytes())

    def test_incompatible_profile_is_not_overwritten(self):
        atomic_json(self.profile.file, {'schema':999, 'not_for_this_version': True})
        contents = self.profile.file.read_bytes()
        reopened = Profile(self.profile.home, TestVault())
        self.assertTrue(reopened.recovery)
        with self.assertRaises(ValueError):
            reopened.save_config(0, reopened.defaults, [])
        self.assertEqual(contents, self.profile.file.read_bytes())

    def test_imported_browser_only_fields_are_retired(self):
        config = self.profile.public()['config']
        config['webui'] = {'local_dir_to_endpoint': {'enable':True}, 'ip':'0.0.0.0'}
        config['api_port'] = 20400
        config['login'] = {'username':'never', 'password':'private-sample-password'}
        saved = self.profile.save_config(0, config, [])
        self.assertFalse(saved['config']['webui']['local_dir_to_endpoint']['enable'])
        self.assertNotIn('login', saved['config'])
        self.assertNotEqual(saved['config']['api_port'], 20400)

    def test_obs_output_uses_selected_orientation_and_port(self):
        path = self.directory / 'portrait.json'
        export_collection(path, 15425, 'portrait')
        info = read_json(path)
        browser, scene = info['sources']
        self.assertEqual(browser['id'], 'browser_source')
        self.assertEqual((browser['settings']['width'], browser['settings']['height']), (1080, 1920))
        self.assertEqual(browser['settings']['url'], 'http://127.0.0.1:15425/Live2D/stage-portrait.html')
        self.assertEqual(scene['settings']['items'][0]['source_uuid'], browser['uuid'])

    def test_import_does_not_write_logs_or_database_to_legacy_project(self):
        legacy = self.directory / 'legacy'
        legacy.mkdir()
        prior = legacy / 'legacy-database.db'
        prior.write_bytes(b'legacy marker')
        config = legacy / 'config.json'
        atomic_json(config, {'platform':'talk', 'database':{'path': str(prior)}, 'captions': {'file_path': str(prior)}})
        preview = self.profile.preview_import(config)
        self.profile.commit_import(preview['token'])
        result = self.profile.public()['config']
        self.assertEqual(result['database']['path'], 'data/data.db')
        self.assertEqual(result['captions']['file_path'], './log/captions.txt')
        self.assertEqual(prior.read_bytes(), b'legacy marker')


class RuntimeTest(unittest.TestCase):
    def setUp(self):
        home = tempfile.TemporaryDirectory(prefix='潮汐 空白配置')
        self.addCleanup(home.cleanup)
        self.profile = Profile(home.name, TestVault())
        self.session = Session(self.profile.home)
        self.addCleanup(self.close)

    def close(self):
        self.session.cancel.set()
        if self.session.thread:
            self.session.thread.join(timeout=8)
        self.session.cleanup()

    def wait_for(self, predicate, timeout=18):
        for _ in range(int(timeout / .1)):
            if predicate():
                return
            time.sleep(.1)
        state = self.session.snapshot()
        self.fail(f'state={state["phase"]}: {state["detail"]}; {list(self.session.logs)[-7:]}')

    def configure(self, stage_port, captions=False):
        snapshot = self.profile.public()
        config = snapshot['config']
        config['live2d']['port'] = stage_port
        config['web_captions_printer']['enable'] = captions
        config['chat_type'] = 'reread'
        self.profile.save_config(snapshot['revision'], config, [])

    def test_real_engine_spawn_and_recovery_from_crash(self):
        stage_port = port()
        self.configure(stage_port, captions=not tcp(5500))
        self.session.start(self.profile)
        with self.assertRaisesRegex(ValueError, '先停止'):
            self.session.start(self.profile)
        self.wait_for(lambda: self.session.phase in {'local_ready', 'blocked'})
        self.assertEqual(self.session.phase, 'local_ready', list(self.session.logs)[-9:])
        base = self.session.source_url
        with urlopen(base + 'stage-landscape.html', timeout=4) as response:
            self.assertIn('data-layout="landscape"', response.read().decode())
        with self.assertRaises(HTTPError) as denied:
            urlopen(base + '../profile.json', timeout=4)
        self.assertEqual(denied.exception.code, 404)
        self.session.engine_command({'op':'pause','paused': True})
        self.wait_for(lambda: self.session.paused)
        self.session.engine_command({'op':'pause','paused': False})
        self.wait_for(lambda: not self.session.paused)
        self.session.engine_command({'op':'simulate','text': '合成测试，不是平台事件'})
        self.wait_for(lambda: any(row['simulated'] for row in self.session.feed))
        self.assertIsNone(self.session.last_comment)
        self.assertFalse(self.session.confirmed)
        self.session.children['engine'].kill()
        self.wait_for(lambda: self.session.phase == 'interrupted' and not self.session.thread.is_alive())
        self.assertFalse(tcp(stage_port))
        self.session.start(self.profile)
        self.wait_for(lambda: self.session.phase in {'local_ready', 'blocked'})
        self.assertEqual(self.session.phase, 'local_ready', list(self.session.logs)[-9:])
        self.session.stop()
        self.wait_for(lambda: self.session.phase == 'idle')
        self.assertFalse(tcp(stage_port))

    def test_port_conflict_leaves_owner_running(self):
        with socket.socket() as owner:
            owner.bind(('127.0.0.1', 0))
            owner.listen()
            stage_port = owner.getsockname()[1]
            self.configure(stage_port)
            self.session.start(self.profile)
            self.wait_for(lambda: self.session.phase == 'blocked')
            self.assertIn(str(stage_port), self.session.detail)
            self.assertTrue(tcp(stage_port))
            self.assertEqual(self.session.children, {})

    def test_driver_failure_points_to_playback_and_releases_stage(self):
        snapshot = self.profile.public()
        conf = snapshot['config']
        stage_port = port()
        conf['live2d']['port'] = stage_port
        conf['web_captions_printer']['enable'] = False
        conf['local_qa']['audio']['enable'] = True
        self.profile.save_config(0, conf, [])
        with patch.dict(os.environ, {'SDL_AUDIODRIVER': 'tidecue-device-fixture-unavailable'}):
            self.session.start(self.profile)
            self.wait_for(lambda: self.session.phase == 'blocked' and not self.session.thread.is_alive())
        self.assertIn('播放设备', self.session.detail)
        self.assertFalse(tcp(stage_port))

    def test_event_evidence_keeps_simulation_and_platform_separate(self):
        self.session.active = {'platform': 'dy'}
        self.session.event('engine', {'event':'comment','platform':'desktop','simulated':True})
        self.assertIsNone(self.session.last_comment)
        self.session.event('engine', {'event':'comment','platform':'dy','simulated':False})
        self.assertIsNotNone(self.session.last_comment)
        self.assertFalse(self.session.confirmed)

    def test_model_profile_and_usage_engine_regression(self):
        settings = self.profile.public()['config']
        settings['model_profile'] = 'deepseek'
        settings['deepseek']['model'] = 'fixture-deepseek'
        settings['chatgpt']['preset'] = '系统消息'
        _, model = resolve_llm_profile(settings)
        self.assertEqual(model['model'], 'fixture-deepseek')
        self.assertEqual(model['preset'], '系统消息')
        usage = ModelUsage()
        usage.record({'total_tokens':42})
        usage.record(None)
        self.assertEqual(usage.snapshot()['status'], 'partial')
        self.assertEqual(usage.snapshot()['total_tokens'], 42)

    @unittest.skipUnless(os.name == 'nt' and os.environ.get('TIDECUE_TEST_PHYSICAL_AUDIO') == '1', 'requires local playback device; opt in')
    def test_local_qa_emits_real_playback_caption_and_wasapi_peak(self):
        if tcp(5500):
            self.skipTest('caption port belongs to an external service')
        audio = self.profile.home / '本地问答'
        audio.mkdir()
        fixture = audio / '潮汐回声.wav'
        with wave.open(str(fixture), 'wb') as stream:
            stream.setparams((1, 2, 24000, 0, 'NONE', 'not compressed'))
            stream.writeframes(b''.join(struct.pack('<h', int(2400 * math.sin(frame * math.tau * 440 / 24000))) for frame in range(24000 * 4)))
        stage = port()
        cfg = self.profile.public()['config']
        cfg['live2d']['port'] = stage
        cfg['chat_type'] = 'reread'
        cfg['need_lang'] = 'none'
        cfg['local_qa']['audio'].update(enable=True, file_path=str(audio), similarity=.8)
        self.profile.save_config(0, cfg, [])
        self.session.start(self.profile)
        self.wait_for(lambda: self.session.phase in {'local_ready', 'blocked'})
        self.assertEqual(self.session.phase, 'local_ready', list(self.session.logs)[-9:])
        with self.assertRaises(HTTPError) as denied:
            urlopen('http://127.0.0.1:5500/send_message?content=invalid', timeout=2)
        self.assertEqual(denied.exception.code, 403)
        self.session.engine_command({'op':'simulate','text':'潮汐回声'})
        self.wait_for(lambda: '潮汐回声' in self.session.snapshot()['caption'], timeout=9)
        def actual_output():
            with urlopen(self.session.source_url + 'studio-state.json', timeout=2) as response:
                return json.load(response)['mouth'] > .01
        self.wait_for(actual_output, timeout=6)
        self.assertIsNone(self.session.last_comment)


if __name__ == '__main__':
    unittest.main()
