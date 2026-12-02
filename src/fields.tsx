import { useId } from 'react';
import { readValue, type Config, type Json, type Path, type Snapshot } from './bridge';
import { Icon } from './icons';

export const groups = {
  voice: ['chat_type','model_profile','openai','deepseek','chatgpt','before_prompt','after_prompt','reply_template','audio_synthesis_type','fish_audio','edge-tts','play_audio','audio_random_speed'],
  interaction: ['comment_template','comment_log_type','read_comment','filter','thanks','gift_actions','choose_song','bgm','local_qa','copywriting','schedule','idle_time_task','trends_copywriting','integral','captions','effects','need_lang'],
  connect: ['platform','room_display_id','bilibili','twitch','visual_body','live2d','web_captions_printer'],
  advanced: ['zhipu','langchain_chatchat','tongyi','my_wenxinworkshop','gemini','anythingllm','dify','volcengine','custom_llm','vits','bert_vits2','elevenlabs','openai_tts','gradio_tts','gpt_sovits','azure_tts','cosyvoice','f5_tts','multitts','melotts','index_tts','audio_player','ddsp_svc','so_vits_svc','talk','translate','image_recognition','sd','key_mapping','custom_cmd','search_online','luoxi_project','live_monitor_assistant','unity','EasyAIVtuber','xuniren','metahuman_stream','digital_human_video_player','live2d_TTS_LLM_GPT_SoVITS_Vtuber','assistant_anchor','serial','game','notify','abnormal_alarm','database','header','data_analysis'],
};

const enabledOptions: Record<string, Record<string, string>> = {
  platform: {talk:'本机模式（不连直播平台）', dy:'抖音 · 外部本机监听', dy2:'抖音 · 备用适配器', bilibili:'哔哩哔哩', bilibili2:'哔哩哔哩 Open Live', ks:'快手', live_monitor_assistant:'直播弹幕监听助手', wxlive:'微信视频号', hntv:'电视互动', youtube:'YouTube', twitch:'Twitch', tiktok:'TikTok'},
  chat_type: {none:'不启用模型', chatgpt:'OpenAI 兼容 / DeepSeek', reread:'复读模式', zhipu:'智谱 AI 原生', gemini:'Gemini', tongyi:'通义千问', my_wenxinworkshop:'千帆大模型', langchain_chatchat:'LangChain-Chatchat', anythingllm:'AnythingLLM', dify:'Dify', volcengine:'火山引擎', custom_llm:'自定义模型'},
  model_profile: {openai_compatible:'OpenAI 兼容（含 GLM）', deepseek:'DeepSeek 独立档案'},
  audio_synthesis_type: {none:'不启用语音', fish_audio:'Fish Audio', 'edge-tts':'Edge TTS', vits:'VITS', bert_vits2:'Bert-VITS2', elevenlabs:'ElevenLabs', openai_tts:'OpenAI TTS', gradio_tts:'Gradio TTS', gpt_sovits:'GPT-SoVITS', azure_tts:'Azure TTS', cosyvoice:'CosyVoice', f5_tts:'F5-TTS', multitts:'MultiTTS', melotts:'MeloTTS', index_tts:'IndexTTS'},
  visual_body: {'其他':'舞台 / 其他外置', metahuman_stream:'MetaHuman Stream', EasyAIVtuber:'EasyAIVtuber', xuniren:'虚拟人', digital_human_video_player:'数字人视频播放器', live2d_TTS_LLM_GPT_SoVITS_Vtuber:'Live2D-TTS-LLM'},
};

const labels: Record<string, string> = {
  platform:'直播平台', room_display_id:'直播间标识', chat_type:'回复引擎', model_profile:'模型档案', api:'兼容服务地址', api_key:'API 密钥', model:'模型名', title:'名称', preset:'角色设定 / 系统提示词', reference_id:'音色 ID', audio_synthesis_type:'语音合成方式', speed:'语速', voice:'音色', rate:'语速偏移', volume:'音量', temperature:'创造性 (Temperature)', top_p:'采样范围 (Top P)', max_tokens:'回复 Token 上限', stream:'流式回复', enable:'启用', openai:'OpenAI 兼容连接', deepseek:'DeepSeek 连接', chatgpt:'模型与人设参数', before_prompt:'弹幕前置提示', after_prompt:'弹幕后置提示', fish_audio:'Fish Audio', 'edge-tts':'Edge TTS 音色', play_audio:'电脑播放', audio_random_speed:'语速扰动', visual_body:'形象输出方式', live2d:'本地舞台', port:'端口', web_captions_printer:'台词字幕服务', api_ip_port:'服务地址', comment_template:'弹幕模板', reply_template:'回复模板', comment_log_type:'弹幕日志类型', read_comment:'念弹幕', filter:'过滤与频率限制', thanks:'进场和感谢', gift_actions:'礼物动作', choose_song:'点歌', bgm:'背景音乐与压低音量', local_qa:'本地问答', copywriting:'文案播报', schedule:'定时任务', idle_time_task:'空闲时互动', trends_copywriting:'轮换文案', integral:'积分玩法', captions:'文案字幕', effects:'舞台效果', need_lang:'语言限制', bilibili:'哔哩哔哩接入', twitch:'Twitch 接入', talk:'麦克风 / 语音识别', ddsp_svc:'DDSP 变声', so_vits_svc:'So-VITS 变声', translate:'翻译', image_recognition:'画面识别', sd:'图像生成', assistant_anchor:'助播', serial:'串口', database:'本地数据记录', data_analysis:'分析参数', coordination_program:'联动程序', key_mapping:'按键映射', custom_cmd:'自定义指令', search_online:'搜索增强', notify:'通知', abnormal_alarm:'异常提醒', audio_player:'外部音频播放器', game:'游戏互动', header:'直播标题信息', username:'用户名', interval:'间隔', path:'路径', file_path:'文件路径', sources:'来源列表', content:'内容', copy:'文案', name:'名称', text:'文本', time:'时段', config:'规则', url:'地址', device_index:'设备序号', key_listener_enable:'启动语音快捷键', show_chat_log:'在互动页显示回复', direct_run_talk:'启动时收听麦克风', out_path:'音频输出路径', name_tts:'语音名称', format:'格式', model_path:'模型文件路径', show_usage:'在输出显示返回的 Token 用量', opacity:'不透明度', x:'横坐标', y:'纵坐标', scale:'角色缩放', bottom:'字幕距底部', width:'字幕宽', font_size:'字幕字号', color:'文本颜色', background:'背景颜色', tcp_ip:'主机地址', host:'主机地址', comment_enable:'记录弹幕', gift_enable:'记录礼物', entrance_enable:'记录进场', text_path:'文案路径', similarity:'匹配阈值', device:'设备', type:'类型', tokens:'Token', password:'密码', token:'访问 Token', cookie:'Cookie', secret:'密钥', secret_key:'私密 Key', access_key_id:'Access Key ID', address:'地址', enabled:'启用', item:'项目', skip:'跳过', limit:'数量限制', max_len:'长度上限', min_len:'最短长度', sleep_time:'等待时间', prefix:'前缀', suffix:'后缀', count:'数量', lora:'LoRA', app_id:'应用 ID', enabled_list:'启用列表', open:'开关', user:'用户', login:'登录方式', lang:'语言', file:'文件', name_list:'名称列表', match:'匹配项', when:'运行时段', loop:'循环', trigger:'触发条件', output:'输出', timeout:'超时', auth:'授权', priority:'优先级', device_name:'设备名称', threshold:'阈值', condition:'条件', host_port:'地址和端口', prefix_list:'前缀列表', suffix_list:'后缀列表', revision:'版本', status:'状态', message:'消息', time_limit:'时间限制', schedule_enable:'启用定时', window_title:'窗口名称', input_device:'输入设备', alarm:'报警', mount:'挂载', mode:'模式', size:'尺寸', layout:'布局', short:'简写', notes:'说明', source:'来源', delay:'延迟', answer:'回复', question:'问题', question_list:'问题列表', rule:'规则', engine:'引擎', sample:'示例', max_count:'最大数量', min_count:'最小数量', prompt:'提示词', start:'开始', stop:'停止', language:'语言', api_type:'接口类型', character:'角色', temperature_factor:'温度系数', image_url:'图片地址', command:'命令', use_api:'使用接口', speaker:'说话人', remove:'移除', voice_id:'声音 ID', file_name:'文件名', music:'音乐', band:'频段', port_name:'串口名', baudrate:'波特率', command_list:'指令列表', data_path:'数据路径', model_id:'模型 ID', count_limit:'次数上限', login_type:'登录方式', KEY:'密钥', base_url:'服务基址', refresh_token:'刷新令牌', cid:'CID', session:'会话', id:'标识', netease:'网易云点歌', target_lang:'目标语言', from_lang:'源语言', restart:'重启', recursion:'递归', rounds:'轮次', words:'词语', finish:'结束', latency:'延时', gif:'动画', lang_type:'语言类型', number:'编号', settings:'设置', main:'主选项', retention:'保留数量', interval_seconds:'间隔秒数', music_volume:'音乐音量', output_dir:'输出目录', file_dir:'文件夹', storage:'存储', input:'输入', action:'动作', live:'直播', key:'按键 / 密钥', keys:'按键列表', resources:'资源', results:'结果', win:'Windows', db:'数据库', executable:'可执行文件', arguments:'参数', args:'参数', file_size:'文件大小', format_type:'文件格式', voice_type:'语音类型', picture:'图片', notify_type:'通知方式', appkey:'应用密钥', access_key:'Access Key', refresh:'刷新', query:'查询内容', path_list:'路径列表', model_name:'模型名称', apikey:'API 密钥'
};

export function labelOf(name: string | number) {
  return typeof name === 'number' ? `第 ${name + 1} 项` : labels[name] ?? name.replaceAll('_', ' ');
}

function isKey(name: string) {
  const lower = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  return /^(key|secret|appid|appkey|accesskey|accesskeyid|cookie|cookies|authorization|oauth|sessdata|bilijct|sendkey|secretid|authcode|roomownerauthcode|subscriptionkey|webhook)$/.test(lower) || /(apikeys?|password|token|secret|secretkey|cookie|webhook)$/.test(lower);
}

export type SecretEdit = {path: Path; value: string};
export type FieldsProps = { draft: Config; snapshot: Snapshot; secrets: SecretEdit[]; edit: (path: Path, value: Json) => void; secret: (path: Path, value: string) => void };
const ignored = new Set(['constructor', 'prototype', '__proto__']);

function blank(value: Json): Json {
  if (Array.isArray(value)) return [];
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, blank(item)]));
  if (typeof value === 'string') return '';
  if (typeof value === 'boolean') return false;
  if (typeof value === 'number') return 0;
  return '';
}

const arrayTemplates: Record<string, Json> = {
  sources: '', schedule: {enable: false, time_min: 5, time_max: 10, copy: ['']},
  coordination_program: {enable:false, name:'', executable:'', parameters:[]},
  config: {},
};

const nestedTemplates: Record<string, Json> = {
  'serial.config': {serial_name:'COM1', baudrate:'115200', serial_data_type:'ASCII'},
  'copywriting.config': {file_path:'', audio_path:'./out/copywriting', continuous_play_num:1, max_play_time:5, play_list:[]},
};

export function Field(props: FieldsProps & {path: Path; depth?: number}) {
  const {draft, snapshot, secrets, edit, secret, path, depth = 0} = props;
  const name = String(path.at(-1));
  const id = useId();
  const value = readValue(draft, path);
  const title = labelOf(path.at(-1) ?? '');
  if (ignored.has(name) || value === undefined) return null;
  if (isKey(name)) {
    const pathKey = JSON.stringify(path);
    const inserted = secrets.find(item => JSON.stringify(item.path) === pathKey);
    const present = snapshot.credentialPaths.some(item => JSON.stringify(item) === pathKey);
    return <div className="field small-field"><label htmlFor={id}>{title}</label><div className="input-row">
      <input id={id} type="password" autoComplete="off" spellCheck={false} value={inserted?.value ?? ''} placeholder={present && !inserted ? '已保存在 Windows · 输入替换' : '未填 / 密钥不会回显'} onChange={event => secret(path, event.target.value)}/>
      {present && <button type="button" className="button subtle small" onClick={() => secret(path, '')}>清除</button>}
    </div></div>;
  }
  if (Array.isArray(value)) {
    return <fieldset className="repeat-field"><legend>{title} <small>{value.length} 项</small></legend>
      {value.map((_, index) => <div className="repeat-item" key={index}>
        <Field {...props} path={[...path, index]} depth={depth + 1}/>
        <button type="button" className="button subtle small" aria-label={`删除${title}第 ${index + 1} 项`} onClick={() => edit(path, value.filter((_, counter) => counter !== index))}><Icon name="close" size={15}/></button>
      </div>)}
      <button className="button small" type="button" onClick={() => edit(path, [...value, structuredClone(nestedTemplates[path.join('.')] ?? (value.length ? blank(value[0]) : arrayTemplates[name] ?? ''))])}>＋ 添加</button>
    </fieldset>;
  }
  if (value !== null && typeof value === 'object') return <fieldset className="nested-fields"><legend>{title}</legend>
    <FieldList {...props} paths={Object.keys(value).map(key => [...path, key])} depth={depth + 1}/>
  </fieldset>;
  if (typeof value === 'boolean') return <label className="toggle" htmlFor={id}><span>{title}</span>
    <input id={id} type="checkbox" checked={value} onChange={event => edit(path, event.target.checked)}/><i aria-hidden="true"/>
  </label>;
  const options = enabledOptions[name];
  if (options && typeof value === 'string') return <div className="field"><label htmlFor={id}>{title}</label><select id={id} value={value} onChange={event => edit(path, event.target.value)}>
    {!(value in options) && <option value={value}>{value || '请选择'}</option>}
    {Object.entries(options).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
  </select></div>;
  if (typeof value === 'number') return <div className="field"><label htmlFor={id}>{title}</label><input id={id} type="number" step="any" value={value} onChange={event => (event.target.value === '' || Number.isFinite(event.target.valueAsNumber)) && edit(path, event.target.value === '' ? 0 : event.target.valueAsNumber)}/></div>;
  return <div className="field"><label htmlFor={id}>{title}</label>{(typeof value === 'string' && value.length > 100) || ['preset','before_prompt','after_prompt','prompt'].includes(name)
    ? <textarea id={id} spellCheck={false} rows={name === 'preset' ? 6 : 3} value={String(value ?? '')} onChange={event => edit(path, event.target.value)}/>
    : <input id={id} spellCheck={false} value={String(value ?? '')} onChange={event => edit(path, event.target.value)}/>}</div>;
}

export function FieldList(props: FieldsProps & {paths: Path[]; depth?: number}) {
  return <div className="fields">{props.paths.map(path => <Field {...props} key={JSON.stringify(path)} path={path}/>)}</div>;
}

export function AccordionFields({names, ...props}: FieldsProps & {names: string[]}) {
  return <div className="accordion-list">{names.filter(name => readValue(props.draft, [name]) !== undefined).map(name => <details key={name}>
    <summary>{labelOf(name)} <Icon name="chevron" size={15}/></summary>
    <div className="accordion-body"><Field {...props} path={[name]}/></div>
  </details>)}</div>;
}
