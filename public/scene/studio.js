const layout = document.body.dataset.layout;
const dimensions = layout === 'portrait' ? [1080, 1920] : [1920, 1080];
const baseline = layout === 'portrait' ? [-22, 500, 1.25] : [510, -5, 1];
const stage = document.querySelector('.scene');
const character = document.querySelector('#character');
const mouth = document.querySelector('#mouth');
const caption = document.querySelector('#caption');
const title = document.querySelector('#title');
const usage = document.querySelector('#usage');
let lastSettings = '';
let lastEffect;
const thinking = document.querySelector('#thinking');
const effect = document.querySelector('#effect');

async function refresh() {
  try {
    const response = await fetch('./studio-state.json', {cache: 'no-store'});
    if (!response.ok) return;
    const data = await response.json();
    const settings = data.stage?.[layout];
    const serialized = JSON.stringify(settings);
    if (settings && serialized !== lastSettings) {
      lastSettings = serialized;
      const model = settings.model;
      const subtitles = settings.caption;
      character.style.left = `${50 + (model.x - baseline[0]) / dimensions[0] * 100}%`;
      character.style.top = `${53 + (model.y - baseline[1]) / dimensions[1] * 100}%`;
      character.style.transform = `translate(-50%,-50%) scale(${model.scale / baseline[2]})`;
      title.textContent = settings.header.title;
      const background = /^assets\/stage-backgrounds\/[a-f0-9]{64}\.(?:png|jpg|webp)$/.test(settings.background);
      stage.style.backgroundImage = background ? `url(./${settings.background})` : '';
      caption.style.left = `${subtitles.x / dimensions[0] * 100}%`;
      caption.style.bottom = `${subtitles.bottom / dimensions[1] * 100}%`;
      caption.style.width = `${subtitles.width / dimensions[0] * 100}%`;
      caption.style.fontSize = `${subtitles.font_size / dimensions[0] * 100}cqw`;
      caption.style.color = subtitles.color;
      caption.style.backgroundColor = `${subtitles.background}${Math.round(subtitles.opacity * 255).toString(16).padStart(2, '0')}`;
    }
    mouth.style.transform = `scaleY(${.32 + data.mouth * 2.8})`;
    window.__songroomLipSync = data.mouth;
    caption.textContent = data.caption?.text || '';
    caption.hidden = !caption.textContent;
    thinking.hidden = !data.thinking;
    if (data.effect && lastEffect !== data.effect.seq && Date.now() / 1000 - data.effect.at < 2) {
      lastEffect = data.effect.seq;
      effect.classList.remove('play');
      void effect.offsetWidth;
      effect.classList.add('play');
    }
    const measured = ['available', 'partial'].includes(data.usage?.status);
    usage.textContent = settings?.header.show_usage ? `Token ${measured ? data.usage.total_tokens : '—'}${data.usage?.status === 'partial' ? '（部分）' : ''}` : '';
  } catch {
    caption.hidden = true;
    thinking.hidden = true;
    mouth.style.transform = 'scaleY(.33)';
  } finally {
    window.setTimeout(refresh, 180);
  }
}

refresh();
