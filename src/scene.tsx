import { useId } from 'react';
import type { Frame } from './types';
import './scene.css';

export function Scene({ frame, program = false, avatarSource }: { frame: Frame; program?: boolean; avatarSource?: AvatarSource }) {
  const { scene, subtitle, mouth } = frame;
  const gradient = useId();
  const stars = [[53, 54], [108, 104], [294, 67], [368, 109], [341, 178], [56, 193], [300, 204], [83, 157], [203, 48], [365, 62]];
  return <div className={`scene ${scene.orientation} ${scene.atmosphere}${program ? ' program' : ''}`}>
    <div className="scene-grid" aria-hidden="true"/>
    <div className="scene-brand"><i/> TIDECUE <span>／</span> STUDIO</div>
    <div className="scene-index">NOCTURNE <b>01</b></div>
    <svg className="manta" viewBox="0 0 420 316" role="img" aria-label="原创角色：月汐鳐">
      <defs>
        <linearGradient id={`${gradient}-body`} x1="0" y1="0" x2="0.9" y2="1" gradientUnits="objectBoundingBox">
          <stop stopColor="#e9d5ff"/><stop offset=".49" stopColor="#a982f6"/><stop offset="1" stopColor="#6545bd"/>
        </linearGradient>
        <linearGradient id={`${gradient}-fins`} x1="0" y1="0" x2="1" y2="1" gradientUnits="objectBoundingBox">
          <stop stopColor="#ba9df6"/><stop offset="1" stopColor="#7353c9" stopOpacity=".63"/>
        </linearGradient>
        <radialGradient id={`${gradient}-halo`}>
          <stop stopColor="#a46cfd" stopOpacity=".28"/><stop offset="1" stopColor="#9a63ff" stopOpacity="0"/>
        </radialGradient>
      </defs>
      <circle cx="210" cy="146" r="133" fill={`url(#${gradient}-halo)`}/>
      <circle cx="210" cy="145" r="103" fill="none" stroke="#b488fd" strokeOpacity=".25"/>
      <circle cx="210" cy="145" r="120" fill="none" stroke="#d1b5ff" strokeOpacity=".18" strokeDasharray="2 6"/>
      <path d="M124 107c22-42 70-62 111-47-56 2-82 48-66 89-18-10-36-22-45-42Z" fill="#cdb2ff" opacity=".15"/>
      <ellipse cx="210" cy="174" rx="169" ry="39" fill="none" stroke="#d9bfff" opacity=".26" transform="rotate(-13 210 174)"/>
      {stars.map(([left, top], index) => <circle key={`${left}-${top}`} cx={left} cy={top} r={index % 3 === 0 ? 2 : 1.1} fill="#efddff" opacity={.3 + (index % 4) / 8}/>) }
      <path d="M304 78v18m-9-9h18M95 137v12m-6-6h12" stroke="#dfc7ff" strokeLinecap="round" opacity=".8"/>
      <g className="manta-body">
        <path d="M217 194c7 29 41 27 60 39 22 13 15 32-12 43" fill="none" stroke="#7f5cd1" strokeWidth="6" strokeLinecap="round"/>
        <path d="M204 176c-24-33-54-45-92-44-16 0-43 14-62 1 13 30 37 55 71 62 16 3 39 1 54-8m39-11c24-33 54-45 92-44 16 0 43 14 62 1-13 30-37 55-71 62-16 3-39 1-54-8" fill={`url(#${gradient}-fins)`} stroke="#b38cf1" strokeOpacity=".53" strokeWidth="1.25"/>
        <path d="M112 169c23 7 44 6 66 1m130-1c-23 7-44 6-66 1" stroke="#e6cbff" strokeOpacity=".5" fill="none" strokeWidth="1.3"/>
        <path d="M157 161c0-26 25-47 53-47 29 0 54 21 54 47 0 28-25 48-54 48s-53-20-53-48Z" fill={`url(#${gradient}-body)`} stroke="#d7b9ff" strokeWidth="1.5"/>
        <path d="M188 132c-9 2-18 9-22 18m47-27c10 0 20 3 28 10" fill="none" stroke="#faeaff" strokeWidth="2" opacity=".54" strokeLinecap="round"/>
        <ellipse cx="183" cy="162" rx="5" ry="7.2" fill="#21153d"/><ellipse cx="237" cy="162" rx="5" ry="7.2" fill="#21153d"/>
        <circle cx="184" cy="159" r="1.55" fill="#f8ecff"/><circle cx="238" cy="159" r="1.55" fill="#f8ecff"/>
        <ellipse cx="172" cy="178" rx="7" ry="3.4" fill="#f2b8e6" opacity=".73"/>
        <ellipse cx="248" cy="178" rx="7" ry="3.4" fill="#f2b8e6" opacity=".73"/>
        <ellipse cx="210" cy="177" rx={4.9 + 2.6 * mouth} ry={1.2 + 7 * mouth} fill="#33204f"/>
        <path d="M210 135v11m-5.5-5.5h11" stroke="#f2deff" strokeWidth="1.5" strokeLinecap="round"/>
      </g>
      <path d="M57 240c53-19 104-9 154 7 37 12 83 15 143-4m-287 28c50-14 92-10 140 2 55 14 99 15 143-1" fill="none" stroke="#a687ea" opacity=".23"/>
    </svg>
    {avatarSource && scene.avatar && <AvatarView key={`${avatarSource}:${scene.avatar}`} id={scene.avatar} source={avatarSource} mouth={mouth}/>}
    <div className="scene-title"><span>MOON TIDE RADIO</span><strong>{scene.title}</strong></div>
    {scene.subtitles && subtitle && <div className="scene-caption">{subtitle}</div>}
    <div className="scene-footer">27° N <span>✦</span> 月 汐 夜 航</div>
  </div>;
}
import { AvatarView } from './avatar-view';
import type { AvatarSource } from './avatar-view';
