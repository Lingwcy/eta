/** How long the on-screen pointer rests after an action. Its occlusion check only runs per action. */
export const POINTER_REST_MS = 2000;
/** Distance from the pointer window's edges to its hotspot. */
export const POINTER_INSET = 24;
/** Travel time between two targets, shared by the preview and the on-screen pointer. */
export const POINTER_GLIDE_MS = 160;

// Each shape is placed so that its own hotspot sits on the action point.
const cursors = {
  arrow: {
    hotspot: [4, 3],
    path: "M4 3.6v17.1c0 .9 1.1 1.3 1.7.7l4-4.2c.3-.3.6-.4 1-.4h5.9c.9 0 1.3-1.1.7-1.7L5.6 2.9C5 2.3 4 2.7 4 3.6Z",
  },
  press: {
    hotspot: [11, 3],
    path: "M11 2.5a2.2 2.2 0 0 1 2.2 2.2v7.1l6.6 1.5a3.4 3.4 0 0 1 2.6 3.8l-.8 5.3a4 4 0 0 1-4 3.4h-4.9a4.6 4.6 0 0 1-3.5-1.6l-4.9-5.8a1.9 1.9 0 0 1 2.7-2.7l1.8 1.5V4.7A2.2 2.2 0 0 1 11 2.5Z",
  },
  grab: {
    hotspot: [14, 13],
    path: "M8.2 11.2a2 2 0 0 1 3.4-1.4 2 2 0 0 1 3.4-.2 2 2 0 0 1 3.4.5 1.9 1.9 0 0 1 3.1 1.5v5.6a6.4 6.4 0 0 1-6.4 6.4h-1.9a6.4 6.4 0 0 1-5-2.4l-2.5-3.2a1.8 1.8 0 0 1 2.5-2.5Z",
  },
} as const;

const shapes = Object.entries(cursors)
  .map(
    ([name, { hotspot, path }]) =>
      `<svg class="${name}" viewBox="0 0 28 28" aria-hidden="true" style="left:${-hotspot[0]}px;top:${-hotspot[1]}px;transform-origin:${hotspot[0]}px ${hotspot[1]}px"><path d="${path}" fill="url(#tint)" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>`,
  )
  .join("");

/**
 * The isolated presentation renderer receives only target images/coordinates, never control APIs.
 * The preview has no surface of its own: the window behind it supplies the system glass, corners
 * and shadow, so only translucent tints are painted here.
 */
export function computerOverlayDocument(kind: "preview" | "pointer") {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Eta Computer use</title><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'nonce-eta-computer-overlay'"><style>
:root{--text:#1d1d1fe0;--muted:#1d1d1f99;--tint:#ffffff26;--well:#0000000d;--line:#00000014;--hover:#00000014}
@media(prefers-color-scheme:dark){:root{--text:#ffffffe6;--muted:#ffffff99;--tint:#ffffff0a;--well:#0000002e;--line:#ffffff1f;--hover:#ffffff24}}
*{box-sizing:border-box}[hidden]{display:none!important}html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;font:12px -apple-system,BlinkMacSystemFont,sans-serif;color:var(--text);user-select:none}
#card{position:absolute;inset:0;padding:0 6px 6px;display:flex;flex-direction:column;background:linear-gradient(var(--tint),transparent 60%);-webkit-app-region:drag}
#bar{height:32px;min-height:32px;display:flex;gap:7px;align-items:center;padding:0 5px 0 1px}
button{-webkit-app-region:no-drag;border:0;background:transparent;color:inherit;cursor:pointer;border-radius:50%;width:22px;height:22px;font-size:17px;line-height:20px;padding:0}button:hover{background:var(--hover)}button:focus-visible{outline:2px solid #ac8eff}
#title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}#dot{width:6px;height:6px;border-radius:50%;background:#9d7bff;flex-shrink:0}
#viewport{position:relative;flex:1;min-height:0;display:grid;place-items:center;overflow:hidden;border-radius:8px;background:var(--well);box-shadow:inset 0 0 0 .5px var(--line)}#image{width:100%;height:100%;object-fit:contain;display:block;position:absolute;inset:0}#empty{color:var(--muted);padding:12px;text-align:center}
#agent{position:absolute;left:0;top:0;display:none;width:0;height:0;pointer-events:none;z-index:3;transition:transform ${POINTER_GLIDE_MS}ms cubic-bezier(.2,.7,.3,1),opacity .25s ease-out}#agent.direct{transition:opacity .25s ease-out}#agent.rest{opacity:0}
#agent svg{position:absolute;width:28px;height:28px;opacity:0;filter:drop-shadow(0 1px 2px #0006);transition:transform .12s ease-out}#agent[data-cursor=arrow] .arrow,#agent[data-cursor=press] .press,#agent[data-cursor=grab] .grab{opacity:1}#agent[data-cursor=press] .press,#agent[data-cursor=grab] .grab{transform:scale(.88)}
#ring{position:absolute;left:-15px;top:-15px;width:30px;height:30px;border:2px solid #9d74ff;background:#a98aff35;border-radius:50%;opacity:0;transform:scale(.5)}#agent[data-cursor=press] #ring{opacity:.9;transform:scale(.7);transition:transform .12s ease-out}#agent.click #ring{animation:click .32s ease-out both}@keyframes click{from{transform:scale(.7);opacity:.9}to{transform:scale(1.35);opacity:0}}
@media(prefers-reduced-motion:reduce){#agent,#agent svg,#agent #ring{transition:none!important}#agent.click #ring{animation:none}}
body.pointer #card{display:none}
</style></head><body class="${kind}"><section id="card"><header id="bar"><button id="stop" aria-label="Stop computer use">×</button><i id="dot"></i><span id="title"></span></header><div id="viewport"><span id="empty"></span><img id="image" hidden></div></section><div id="agent" data-cursor="arrow"><svg width="0" height="0" aria-hidden="true"><defs><linearGradient id="tint" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#b497ff"/><stop offset="1" stop-color="#7a4df0"/></linearGradient></defs></svg><i id="ring"></i>${shapes}</div><script nonce="eta-computer-overlay">
const kind=${JSON.stringify(kind)},image=document.getElementById('image'),viewport=document.getElementById('viewport'),agent=document.getElementById('agent');
let current,held=false,pressedAt=0,releaseTimer,ringTimer,restTimer;
if(kind==='preview')viewport.append(agent);
function place(x,y){agent.style.transform='translate('+x+'px,'+y+'px)';agent.style.display='block'}
function paint(){
  if(!current)return;
  const p=current.pointer,b=current.bounds;
  if(kind==='pointer'){place(${POINTER_INSET},${POINTER_INSET});return}
  if(!p||!b||!image.naturalWidth){agent.style.display='none';return}
  const r=viewport.getBoundingClientRect(),scale=Math.min(r.width/image.naturalWidth,r.height/image.naturalHeight),w=image.naturalWidth*scale,h=image.naturalHeight*scale;
  place((r.width-w)/2+(p.point.x-b.x)*w/b.width,(r.height-h)/2+(p.point.y-b.y)*h/b.height);
}
function release(){
  agent.dataset.cursor='arrow';
  clearTimeout(ringTimer);agent.classList.remove('click');void agent.offsetWidth;agent.classList.add('click');
  ringTimer=setTimeout(()=>agent.classList.remove('click'),320);
}
function press(){clearTimeout(releaseTimer);clearTimeout(ringTimer);agent.classList.remove('click');agent.dataset.cursor='press';pressedAt=performance.now()}
// Native clicks go down and up within milliseconds; hold the pressed shape long enough to be seen.
function act(phase){
  agent.classList.remove('rest');clearTimeout(restTimer);
  if(phase==='down'){press();held=true}
  else if(phase==='up'){
    if(!held)press();
    held=false;clearTimeout(releaseTimer);
    releaseTimer=setTimeout(release,Math.max(0,200-(performance.now()-pressedAt)));
  }else if(held)agent.dataset.cursor='grab';
  agent.classList.toggle('direct',held);
  if(kind==='pointer'&&!held)restTimer=setTimeout(()=>agent.classList.add('rest'),${POINTER_REST_MS - 250});
}
function reset(){held=false;clearTimeout(releaseTimer);agent.dataset.cursor='arrow'}
image.onload=paint;new ResizeObserver(paint).observe(viewport);
document.getElementById('stop').onclick=()=>{if(current)window.etaComputerOverlay.stop(current.id)};
window.etaComputerOverlay.subscribe(state=>{
  if(!state)return;
  const previous=current;current=state;
  document.getElementById('title').textContent=state.title;
  document.getElementById('empty').textContent=state.waiting;
  document.getElementById('stop').setAttribute('aria-label',state.stopLabel);
  if(state.imageVersion!==previous?.imageVersion){
    if(state.image){
      const src='data:'+state.image.mimeType+';base64,'+state.image.data;
      if(image.getAttribute('src')!==src)image.src=src;
      image.hidden=false;document.getElementById('empty').hidden=true;
    }else{image.removeAttribute('src');image.hidden=true;document.getElementById('empty').hidden=false}
  }
  if(!state.pointer)reset();
  else if(state.pointerSequence!==previous?.pointerSequence)act(state.pointer.phase);
  paint();
});
</script></body></html>`;
}
