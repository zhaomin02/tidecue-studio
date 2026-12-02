import threading
import traceback
from collections import OrderedDict
from copy import deepcopy
from urllib.parse import urlsplit
import openai
from packaging import version

from utils.common import Common
from utils.my_log import logger
from utils.config import redact_secret_text


class Chatgpt:
    # 设置会话初始值
    # session_config = {'msg': [{"role": "system", "content": config_data['chatgpt']['preset']}]}
    session_config = {}
    # sessionid 用的是观众名，一场直播下来会有几万个不同的 key，每个 key 还挂着
    # 一条只会变长的 msg 历史。装不下时按「最久没开口」丢一条，不掉线的观众不受影响。
    MAX_SESSIONS = 10000
    data_openai = {}
    data_chatgpt = {}
    # 这几个采样参数以前只写进 config.json、UI 上也能改，但请求里从来没带过，
    # 调温度、调 max_tokens 都等于没动。现在统一从这里取。
    SAMPLING_KEYS = ("temperature", "max_tokens", "top_p", "presence_penalty", "frequency_penalty")
    # 上游明确不接受的参数。mercury 这类转接模型常常只支持一部分参数，
    # 拒一次就记下来，本进程后续不再发送，避免每条弹幕都先失败一次。

    def __init__(self, data_openai, data_chatgpt):
        self.common = Common()
        self.sessions = OrderedDict()
        self.sessions_lock = threading.Lock()
        self.current_key_index = 0
        self.unsupported_sampling = set()
        # 仅由直播主程序注入；WebUI 测试与自检不会混入直播统计。
        self.usage_callback = None
        self.unsupported_stream_usage = False
        # 设置会话初始值
        self.session_config = {'msg': [{"role": "system", "content": data_chatgpt["preset"]}]}
        self.data_openai = data_openai
        self.data_chatgpt = data_chatgpt

    def safe_error(self, error):
        keys = self.data_openai.get('api_key') or []
        return redact_secret_text(error, [keys] if isinstance(keys, str) else keys)

    def _record_usage(self, usage):
        if self.usage_callback is not None:
            try:
                self.usage_callback(usage)
            except Exception:
                logger.warning('模型用量统计失败，不影响回复')

    @staticmethod
    def _usage(response):
        return response.get('usage') if isinstance(response, dict) else getattr(response, 'usage', None)

    def _record_stream(self, response):
        """保留原始数据块；流结束时仅累计一次上游最后给出的 usage。"""
        usage = None
        completed = False
        try:
            for chunk in response:
                candidate = self._usage(chunk)
                if candidate is not None:
                    usage = candidate
                yield chunk
            completed = True
        finally:
            # 中途断开时已有 usage 可能只是中间值，不能冒充完整总用量。
            self._record_usage(usage if completed else None)
            close = getattr(response, 'close', None)
            if callable(close):
                try:
                    close()
                except Exception:
                    logger.warning('模型流关闭失败')


    # chatgpt相关
    def chat(self, msg, sessionid):
        """
        ChatGPT 对话函数
        :param msg: 用户输入的消息
        :param sessionid: 当前会话 ID
        :return: ChatGPT 返回的回复内容
        """
        try:
            # 获取当前会话
            session = self.get_chat_session(sessionid)

            # 将用户输入的消息添加到会话中
            session['msg'].append({"role": "user", "content": msg})

            # 添加当前时间到会话中
            session['msg'][1] = {"role": "system", "content": "current time is:" + self.common.get_bj_time()}

            # 调用 ChatGPT 接口生成回复消息
            message = self.chat_with_gpt(session['msg'])

            if message is None:
                return None

            # 如果返回的消息包含最大上下文长度限制，则删除超长上下文并重试
            if message.__contains__("This model's maximum context length is 409"):
                # 只丢对话轮次，留着开头两条 system（预设人设 + 当前时间）。
                # 原来删的是 [0:3]，把两条 system 和刚加的 user 全删了，重试那次
                # 给只有 1 个元素的列表做 msg[1] = ... 直接 IndexError，
                # 撞上上下文超长就永远只会返回 None
                del session['msg'][2:]
                # 重试那一次自己会把 assistant 回复写回会话，所以这里必须直接返回，
                # 再往下走会又 append 一遍，历史里留下两条一模一样的回复
                return self.chat(msg, sessionid)

            # 将 ChatGPT 返回的回复消息添加到会话中
            session['msg'].append({"role": "assistant", "content": message})

            # 输出会话 ID 和 ChatGPT 返回的回复消息
            logger.info("会话ID: " + str(sessionid))
            logger.debug("ChatGPT返回内容: ")
            logger.debug(self.safe_error(message))

            # 返回 ChatGPT 返回的回复消息
            return message

        # 捕获异常并打印堆栈跟踪信息
        except Exception as error:
            logger.error(self.safe_error(traceback.format_exc()))
            return None


    def get_chat_session(self, sessionid):
        """
        获取指定 ID 的会话，如果不存在则创建一个新的会话
        :param sessionid: 会话 ID
        :return: 指定 ID 的会话
        """
        sessionid = str(sessionid)
        with self.sessions_lock:
            session = self.sessions.get(sessionid)
            if session is not None:
                # 用过就挪到末尾，淘汰时丢的是最久没开口的观众，不是最早进直播间的那个
                self.sessions.move_to_end(sessionid)
                return session

            config = deepcopy(self.session_config)
            config['id'] = sessionid
            config['msg'].append({"role": "system", "content": "current time is:" + self.common.get_bj_time()})
            self.sessions[sessionid] = config

            while len(self.sessions) > self.MAX_SESSIONS:
                self.sessions.popitem(last=False)

            return self.sessions[sessionid]


    def get_sampling_params(self):
        """取当前会话要发的采样参数；配置里没填或已被上游拒绝的项直接跳过。"""
        params = {}
        for key in self.SAMPLING_KEYS:
            if key in self.unsupported_sampling:
                continue
            value = self.data_chatgpt.get(key)
            if value is None or value == "":
                continue
            params[key] = value
        return params

    def create_completion(self, client, stream=False, **kwargs):
        """带采样参数发起请求，上游拒哪个就去掉哪个重试，不让一个参数把整条直播链路挂掉。"""
        params = self.get_sampling_params()
        # 智谱官方流式响应本身包含 usage，文档未列出 stream_options；DeepSeek / OpenAI 使用该选项。
        model_name = str(kwargs.get('model') or '').lower()
        host = (urlsplit(str(self.data_openai.get('api') or '')).hostname or '').lower()
        is_glm = model_name.startswith(('glm-', 'chatglm')) or host == 'bigmodel.cn' or host.endswith('.bigmodel.cn')
        request_usage = stream and self.usage_callback is not None and not self.unsupported_stream_usage and not is_glm
        while True:
            request = dict(kwargs)
            request.update(params)
            if stream:
                request["stream"] = True
                if request_usage:
                    request['stream_options'] = {'include_usage': True}
            try:
                return client.chat.completions.create(**request)
            except (openai.BadRequestError, openai.UnprocessableEntityError) as error:
                if request_usage and any(name in str(error).lower() for name in ('stream_options', 'include_usage')):
                    request_usage = False
                    self.unsupported_stream_usage = True
                    logger.warning('上游不支持流式用量参数；继续回复，未返回的用量标记为未知')
                    continue
                # 报文里点名的参数才丢，避免把无关的 400 也吞成重试
                dropped = [key for key in params if key in str(error)]
                if not dropped:
                    raise
                for key in dropped:
                    params.pop(key, None)
                    self.unsupported_sampling.add(key)
                logger.warning(f"上游不接受参数 {dropped}，去掉后重试：{self.safe_error(error)}")

    def chat_with_gpt(self, messages):
        """
        使用 ChatGPT 接口生成回复消息
        :param messages: 上下文消息列表
        :return: ChatGPT 返回的回复消息
        """
        max_length = len(self.data_openai['api_key']) - 1

        try:
            if not self.data_openai['api_key']:
                logger.error(f"请设置openai Api Key")
                return None
            else:
                # 判断是否所有 API key 均已达到速率限制
                if self.current_key_index > max_length:
                    self.current_key_index = 0
                    logger.warning(f"全部Key均已达到速率限制,请等待一分钟后再尝试")
                    return None
                api_key = self.data_openai['api_key'][self.current_key_index]

            logger.debug(f"openai.__version__={openai.__version__}")

            # 判断openai库版本，1.x.x和0.x.x有破坏性更新
            if version.parse(openai.__version__) < version.parse('1.0.0'):
                # 调用 ChatGPT 接口生成回复消息
                resp = openai.ChatCompletion.create(
                    model=self.data_chatgpt['model'],
                    messages=messages,
                    api_base=self.data_openai['api'],
                    api_key=api_key,
                    timeout=30,
                    **self.get_sampling_params()
                )
                self._record_usage(self._usage(resp))
                resp = resp['choices'][0]['message']['content']
            else:

                client = openai.OpenAI(base_url=self.data_openai['api'], api_key=api_key)
                # 调用 ChatGPT 接口生成回复消息
                resp = self.create_completion(
                    client,
                    model=self.data_chatgpt['model'],
                    messages=messages,
                    timeout=30
                )
                self._record_usage(self._usage(resp))
                resp = resp.choices[0].message.content
        # 处理 OpenAIError 异常
        except openai.OpenAIError as e:
            if str(e).__contains__("Rate limit reached for default-gpt-3.5-turbo") and self.current_key_index <= max_length:
                self.current_key_index = self.current_key_index + 1
                logger.warning("速率限制，尝试切换key")
                msg = self.chat_with_gpt(messages)
                return msg
            elif str(e).__contains__(
                    "Your access was terminated due to violation of our policies") and self.current_key_index <= max_length:
                logger.warning("请确认当前 API Key 是否正常，若异常，请移除")

                # 判断是否所有 API key 均已尝试
                if self.current_key_index + 1 > max_length:
                    logger.error('openai 接口报错: ' + self.safe_error(e))
                    return None
                else:
                    logger.warning("访问被阻止，尝试切换Key")
                    self.current_key_index = self.current_key_index + 1
                    msg = self.chat_with_gpt(messages)
                    return msg
            else:
                logger.error('openai 接口报错: ' + self.safe_error(e))
                return None

        return resp

    def chat_stream(self, msg, sessionid):
        """
        ChatGPT 流式对话函数
        :param msg: 用户输入的消息
        :param sessionid: 当前会话 ID
        :return: resp - 响应消息
        """
        try:
            # 获取当前会话
            session = self.get_chat_session(sessionid)

            # 将用户输入的消息添加到会话中
            session['msg'].append({"role": "user", "content": msg})

            # 添加当前时间到会话中
            session['msg'][1] = {"role": "system", "content": "current time is:" + self.common.get_bj_time()}

            # logger.warning(sessionid)
            # logger.warning(session)

            messages = session['msg']

            max_length = len(self.data_openai['api_key']) - 1

            if not self.data_openai['api_key']:
                logger.error(f"请设置openai Api Key")
                return None
            else:
                # 判断是否所有 API key 均已达到速率限制
                if self.current_key_index > max_length:
                    self.current_key_index = 0
                    logger.warning(f"全部Key均已达到速率限制,请等待一分钟后再尝试")
                    return None
                api_key = self.data_openai['api_key'][self.current_key_index]

            logger.debug(f"openai.__version__={openai.__version__}")

            # 判断openai库版本，1.x.x和0.x.x有破坏性更新
            if version.parse(openai.__version__) < version.parse('1.0.0'):
                # 调用 ChatGPT 接口生成回复消息
                resp = openai.ChatCompletion.create(
                    model=self.data_chatgpt['model'],
                    messages=messages,
                    api_base=self.data_openai['api'],
                    api_key=api_key,
                    timeout=30,
                    stream=True,
                    **self.get_sampling_params()
                )

            else:

                client = openai.OpenAI(base_url=self.data_openai['api'], api_key=api_key)
                # 调用 ChatGPT 接口生成回复消息
                resp = self.create_completion(
                    client,
                    stream=True,
                    model=self.data_chatgpt['model'],
                    messages=messages,
                    timeout=30
                )

            return self._record_stream(resp) if self.usage_callback is not None else resp

        except Exception as e:
            logger.error(self.safe_error(traceback.format_exc()))
            return None


    # 调用gpt接口，获取返回内容
    def get_gpt_resp(self, username, prompt, stream=False):
        try:
            if not stream:
                # 调用 ChatGPT 接口生成回复消息
                resp_content = self.chat(prompt, username)
            else:
                resp_content = self.chat_stream(prompt, username)

            return resp_content
        except Exception as e:
            logger.error(self.safe_error(traceback.format_exc()))
            return None
    
    # 添加AI返回消息到会话，用于提供上下文记忆
    def add_assistant_msg_to_session(self, username, message):
        try:
            # 获取当前用户的会话
            session = self.get_chat_session(str(username))
            # 将 ChatGPT 返回的回复消息添加到会话中
            session['msg'].append({"role": "assistant", "content": message})

            # logger.warning(str(username))
            # logger.warning(session)

            return {"ret": True}
        except Exception as e:
            logger.error(self.safe_error(traceback.format_exc()))
            return {"ret": False}

