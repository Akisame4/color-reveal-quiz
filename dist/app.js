const $ = id => document.getElementById(id);
const state = {
  candidates: [], category: "emoji", questionKind: "emoji", activeId: null, pixels: null, labels: null, groups: [],
  revealedPreview: new Set(), revealedStage: new Set(), revealedTrial: new Set(), history: [],
  selected: 0, mode: null, busy: false, imageName: "", stagePhase: "palette", answerVisible: false,
  playlist: [], playlistIndex: -1, navigating: false, artwork: null
};
const CATALOG_PAGE_SIZE=40;
let catalogPage=0;
const messageTargetOrigin=location.protocol==="file:"?"*":location.origin;
let audienceWindow=null;
let audienceMonitor=null;
const queueHistory=[];
let queueRevision=0,queueSavedRevision=0,queueNextRevision=1,queueSaveOrigin="empty";
const sourceCanvas = $("sourceCanvas"), previewCanvas = $("previewCanvas"), stageCanvas = $("stageCanvas"), trialCanvas = $("trialCanvas");
const sourceCtx = sourceCanvas.getContext("2d", {willReadFrequently:true});
const previewCtx = previewCanvas.getContext("2d");
const stageCtx = stageCanvas.getContext("2d");
const trialCtx = trialCanvas.getContext("2d");

function syncCurrentQuestion(){
  $("queueCurrentAnswer").textContent=$("answerInput").value.trim()||state.imageName||"画像を選択してください";
}
function note(message) {$("busyNote").textContent = message;syncCurrentQuestion();}
function hex(rgb) {return "#" + rgb.map(v => Math.round(v).toString(16).padStart(2,"0")).join("");}
function lab(rgb) {
  const linear = rgb.map(x => {x/=255; return x<=.04045?x/12.92:((x+.055)/1.055)**2.4;});
  const [r,g,b] = linear;
  const xyz = [(r*.4124564+g*.3575761+b*.1804375)/.95047,(r*.2126729+g*.7151522+b*.0721750),(r*.0193339+g*.1191920+b*.9503041)/1.08883];
  const f = v => v>.008856 ? Math.cbrt(v) : 7.787*v+16/116;
  const [x,y,z] = xyz.map(f);
  return [116*y-16,500*(x-y),200*(y-z)];
}
function distance(a,b) {return (a[0]-b[0])**2+(a[1]-b[1])**2+(a[2]-b[2])**2;}
function binKey(r,g,b) {return (r>>3)<<10 | (g>>3)<<5 | b>>3;}
function sizeCanvases(width,height) {
  for(const canvas of [sourceCanvas,previewCanvas,stageCanvas,trialCanvas]) {canvas.width=width;canvas.height=height;}
}
function clearImage() {
  state.pixels=null;state.labels=null;state.groups=[];
  state.revealedTrial.clear();
  sizeCanvases(1,1);sourceCtx.clearRect(0,0,1,1);
  renderSetupPalette(); renderStagePalette();
  $("startBtn").disabled=true;
  $("addQueueBtn").disabled=true;
  $("fileStatus").textContent="PNGを選んでください";
}
async function loadImage(src,name,skipGrouping=false) {
  const previousLabels=state.labels;
  state.labels=null;
  note("画像を読み込んでいます…"); state.busy=true;
  $("startBtn").disabled=true;
  $("addQueueBtn").disabled=true;
  const image = new Image();
  image.src=window.COLOR_REVEAL_PACKAGE?.assets?.[src]||src;
  try {await image.decode();} catch {state.labels=previousLabels;state.busy=false;$("startBtn").disabled=!state.labels;$("addQueueBtn").disabled=!state.labels;note("画像を開けませんでした。PNGを確認してください。");return false;}
  if(image.naturalWidth*image.naturalHeight>16_000_000) {
    state.labels=previousLabels;state.busy=false;$("startBtn").disabled=!state.labels;$("addQueueBtn").disabled=!state.labels;note("画像が大きすぎます。縦×横を1600万画素以下にしてください。");return false;
  }
  sizeCanvases(image.naturalWidth,image.naturalHeight);
  sourceCtx.clearRect(0,0,sourceCanvas.width,sourceCanvas.height);
  sourceCtx.drawImage(image,0,0);
  state.pixels=sourceCtx.getImageData(0,0,sourceCanvas.width,sourceCanvas.height);
  state.imageName=name;
  $("fileStatus").textContent=name;
  state.revealedPreview.clear();state.revealedStage.clear();state.revealedTrial.clear();state.history=[];state.selected=0;state.mode=null;state.stagePhase="palette";
  if(skipGrouping) {state.busy=false;return true;}
  await regroup();
  return true;
}
async function regroup() {
  if(!state.pixels) {note("先にPNGを選んでください。");return;}
  state.busy=true;note("色を解析しています…");$("startBtn").disabled=true;
  $("addQueueBtn").disabled=true;
  await new Promise(resolve=>setTimeout(resolve,30));
  try {
    const {width,height,data}=state.pixels;
    const hist=new Map();
    for(let i=0;i<width*height;i++) {
      const n=i*4,a=data[n+3];if(!a)continue;
      const key=binKey(data[n],data[n+1],data[n+2]),weight=a/255;
      let item=hist.get(key);
      if(!item){item={key,w:0,r:0,g:0,b:0};hist.set(key,item);}
      item.w+=weight;item.r+=data[n]*weight;item.g+=data[n+1]*weight;item.b+=data[n+2]*weight;
    }
    const bins=[...hist.values()].map(v=>({...v,rgb:[v.r/v.w,v.g/v.w,v.b/v.w],lab:lab([v.r/v.w,v.g/v.w,v.b/v.w])}));
    if(!bins.length)throw Error("透明な部分だけの画像です。");
    const requested=Number($("groupCount").value),k=Math.min(requested,bins.length);
    const isFlatPalette=bins.length<=requested;
    const first=bins.reduce((a,b)=>b.w>a.w?b:a);
    const centers=[first.lab.slice()];
    while(centers.length<k) {
      let best=null,bestScore=-1;
      for(const bin of bins) {
        let nearest=Infinity;for(const center of centers)nearest=Math.min(nearest,distance(bin.lab,center));
        const score=nearest*Math.sqrt(bin.w);
        if(score>bestScore){bestScore=score;best=bin;}
      }
      centers.push(best.lab.slice());
    }
    for(let iteration=0;iteration<12;iteration++){
      const sums=Array.from({length:k},()=>[0,0,0,0]);
      for(const bin of bins) {
        let best=0,min=Infinity;
        for(let c=0;c<k;c++){const d=distance(bin.lab,centers[c]);if(d<min){min=d;best=c;}}
        bin.group=best;const s=sums[best];s[0]+=bin.lab[0]*bin.w;s[1]+=bin.lab[1]*bin.w;s[2]+=bin.lab[2]*bin.w;s[3]+=bin.w;
      }
      for(let c=0;c<k;c++)if(sums[c][3])centers[c]=sums[c].slice(0,3).map(v=>v/sums[c][3]);
    }
    const lookup=new Uint8Array(32768);
    for(const bin of bins) {
      let best=0,min=Infinity;
      for(let c=0;c<k;c++){const d=distance(bin.lab,centers[c]);if(d<min){min=d;best=c;}}
      lookup[bin.key]=best;
    }
    const labels=new Uint8Array(width*height);
    for(let i=0;i<labels.length;i++) {
      const n=i*4;labels[i]=data[n+3]?lookup[binKey(data[n],data[n+1],data[n+2])]:255;
    }
    state.labels=labels;state.groups=Array.from({length:k},()=>({rgb:[0,0,0],count:0}));
    recount();
    // Tiny highlight and outline clusters do not make useful quiz choices.
    // Assign their original pixels to the closest remaining color group.
    const opaque=state.groups.reduce((sum,g)=>sum+g.count,0);
    while(state.groups.length>4&&!isFlatPalette) {
      let smallest=0;
      state.groups.forEach((g,i)=>{if(g.count<state.groups[smallest].count)smallest=i;});
      if(state.groups[smallest].count>=opaque*.002)break;
      const old=lab(state.groups[smallest].rgb);
      let target=-1,best=Infinity;
      state.groups.forEach((g,i)=>{if(i!==smallest){const d=distance(old,lab(g.rgb));if(d<best){best=d;target=i;}}});
      for(let i=0;i<labels.length;i++) {
        if(labels[i]===smallest)labels[i]=target;
        if(labels[i]!==255&&labels[i]>smallest)labels[i]--;
      }
      state.groups.splice(smallest,1);
      recount();
    }
    const order=state.groups.map((g,i)=>({i,h:hue(g.rgb)})).sort((a,b)=>a.h-b.h);
    const remap=new Uint8Array(state.groups.length);order.forEach((o,i)=>remap[o.i]=i);
    for(let i=0;i<labels.length;i++)if(labels[i]!==255)labels[i]=remap[labels[i]];
    state.groups=order.map(o=>state.groups[o.i]);
    state.selected=0;state.revealedPreview.clear();state.revealedStage.clear();state.history=[];
    renderAll();note(`${state.groups.length}色に分けました。気になる箇所は色見本を選んで調整できます。`);
  } catch(error){note(error.message||"色分けに失敗しました。");console.error(error);}
  finally{state.busy=false;$("startBtn").disabled=!state.labels;$("addQueueBtn").disabled=!state.labels;}
}
function hue([r,g,b]) {
  const max=Math.max(r,g,b),min=Math.min(r,g,b),delta=max-min;
  if(delta<12)return 360+max/255*60;
  let h=max===r?(g-b)/delta:max===g?(b-r)/delta+2:(r-g)/delta+4;
  return (h*60+360)%360;
}
function recount(){
  if(!state.labels||!state.pixels)return;
  const sums=state.groups.map(()=>[0,0,0,0,0]),data=state.pixels.data;
  for(let i=0;i<state.labels.length;i++){
    const g=state.labels[i];if(g===255||!sums[g])continue;
    const n=i*4,a=data[n+3]/255,s=sums[g];
    s[0]+=data[n]*a;s[1]+=data[n+1]*a;s[2]+=data[n+2]*a;s[3]+=a;s[4]++;
  }
  state.groups.forEach((g,i)=>{const s=sums[i];g.count=s[4];if(s[3])g.rgb=[s[0]/s[3],s[1]/s[3],s[2]/s[3]];});
}
function renderReveal(canvas,ctx,revealed){
  if(!state.pixels||!state.labels){ctx.clearRect(0,0,canvas.width,canvas.height);return;}
  if(revealed.size===state.groups.length){ctx.putImageData(state.pixels,0,0);return;}
  const output=ctx.createImageData(state.pixels.width,state.pixels.height),src=state.pixels.data,dst=output.data;
  for(let i=0;i<state.labels.length;i++)if(revealed.has(state.labels[i])){
    const n=i*4;dst[n]=src[n];dst[n+1]=src[n+1];dst[n+2]=src[n+2];dst[n+3]=src[n+3];
  }
  ctx.putImageData(output,0,0);
}
function renderSetupPalette(){
  const root=$("setupPalette");root.replaceChildren();
  const total=state.groups.reduce((n,g)=>n+g.count,0);
  state.groups.forEach((group,i)=>{
    const box=document.createElement("div");box.className="setupColor"+(state.selected===i?" selected":"");
    const top=document.createElement("div");top.className="setupColorTop";
    const dot=document.createElement("span");dot.className="colorDot";dot.style.background=hex(group.rgb);
    const info=document.createElement("span");info.textContent=`色 ${i+1} ・ ${Math.round(group.count/Math.max(1,total)*100)}%`;
    top.append(dot,info);
    const actions=document.createElement("div");actions.className="setupColorButtons";
    const toggle=document.createElement("button");toggle.type="button";toggle.textContent=state.revealedPreview.has(i)?"隠す":"試す";
    toggle.className=state.revealedPreview.has(i)?"isOn":"";
    toggle.onclick=()=>{if(state.revealedPreview.has(i))state.revealedPreview.delete(i);else state.revealedPreview.add(i);renderSetupPalette();renderReveal(previewCanvas,previewCtx,state.revealedPreview);};
    const select=document.createElement("button");select.type="button";select.textContent=state.mode==="merge"&&state.selected!==i?"ここへ結合":"対象";
    select.onclick=()=>{if(state.mode==="merge"&&state.selected!==i)mergeGroups(state.selected,i);else{state.selected=i;renderSetupPalette();note(`色 ${i+1} を対象にしました。`);}};
    actions.append(toggle,select);box.append(top,actions);root.append(box);
  });
}
function formatShare(count,total){return (Math.round(count/Math.max(total,1)*1000)/10).toFixed(1)+"%";}
function renderTrial(){
  renderReveal(trialCanvas,trialCtx,state.revealedTrial);
  const root=$("trialPalette");root.replaceChildren();
  const available=!!state.labels&&!state.navigating&&!state.busy;
  $("trialProgress").textContent=`${state.revealedTrial.size} / ${state.groups.length}色`;
  state.groups.forEach((group,i)=>{
    const shown=state.revealedTrial.has(i);
    const button=document.createElement("button");button.type="button";button.className="trialChip";
    button.disabled=!available;button.setAttribute("aria-pressed",String(shown));
    button.setAttribute("aria-label",`試し見 色 ${i+1}、${shown?"表示中。押すと隠す":"非表示。押すと試す"}`);
    const swatch=document.createElement("span");swatch.className="trialSwatch";swatch.style.background=hex(group.rgb);swatch.setAttribute("aria-hidden","true");
    const name=document.createElement("span");name.textContent=`色 ${i+1}`;
    const action=document.createElement("span");action.className="trialAction";action.textContent=shown?"隠す":"試す";
    button.append(swatch,name,action);
    button.onclick=()=>{
      if(state.navigating||state.busy)return;
      if(state.revealedTrial.has(i))state.revealedTrial.delete(i);else state.revealedTrial.add(i);
      renderTrial();root.children[i]?.focus({preventScroll:true});
    };
    root.append(button);
  });
  $("trialRevealBtn").disabled=!available||state.revealedTrial.size===state.groups.length;
  $("trialResetBtn").disabled=!available||!state.revealedTrial.size;
}
function renderStagePalette(){
  const root=$("stagePalette");root.replaceChildren();
  const total=state.groups.reduce((n,g)=>n+g.count,0);
  state.groups.forEach((group,i)=>{
    const button=document.createElement("button");button.type="button";button.className="stageChip"+(state.revealedStage.has(i)?" revealed":"")+(state.stagePhase==="palette"?" waiting":"");
    const share=formatShare(group.count,total),showShare=state.stagePhase!=="palette";
    button.setAttribute("aria-label",`色 ${i+1}${showShare?"、"+share:""}${state.revealedStage.has(i)?" 表示済み":""}`);
    button.disabled=state.stagePhase==="palette"||state.revealedStage.has(i);
    const swatch=document.createElement("span");swatch.className="stageSwatch";swatch.style.background=hex(group.rgb);button.append(swatch);
    if(showShare){const badge=document.createElement("span");badge.className="stageShare";badge.textContent=share;button.append(badge);}
    button.onclick=()=>{state.stagePhase="revealing";state.revealedStage.add(i);state.history.push(i);renderStage();};
    root.append(button);
  });
}
function renderStage(){
  if(state.revealedStage.size<state.groups.length)state.answerVisible=false;
  renderReveal(stageCanvas,stageCtx,state.revealedStage);
  renderStagePalette();
  renderTrial();
  const done=state.revealedStage.size,total=state.groups.length;
  $("stageProgress").textContent=done===total&&total?"完成！":state.stagePhase==="palette"?"① パレット":state.stagePhase==="shares"?"② 色の割合":`③ ${done} / ${total} 色`;
  $("stageInstruction").textContent=done===total&&total?"すべての色が元の場所に戻りました。":state.stagePhase==="palette"?"まずは使われている色を見てください。":state.stagePhase==="shares"?"各色の面積比です。色を押すと、その場所が戻ります。":"次の色を選んでください。";
  $("showSharesBtn").hidden=state.stagePhase!=="palette";
  $("undoBtn").disabled=!state.history.length;
  $("revealBtn").disabled=state.stagePhase==="palette"||done===total;
  $("answerBtn").disabled=!total||done!==total;
  $("answerBtn").textContent=state.answerVisible?"正解を隠す":"正解を表示";
  $("answerText").textContent=$("answerInput").value.trim()||"正解が未設定です";
  $("answerCard").hidden=!state.answerVisible;
  $("presenterAnswer").textContent=`この問題の正解：${$("answerInput").value.trim()||"未設定"}`;
  $("stageQueueIndicator").textContent=state.playlistIndex>=0?`${state.playlistIndex+1} / ${state.playlist.length}問`:"単発問題";
  $("prevQuestionBtn").disabled=state.navigating||state.playlistIndex<=0;
  $("nextQuestionBtn").disabled=state.navigating||state.playlistIndex<0||state.playlistIndex>=state.playlist.length-1;
  for(const id of ["showSharesBtn","undoBtn","resetBtn","revealBtn","answerBtn","backBtn"]){
    if(state.navigating)$(id).disabled=true;
  }
  $("resetBtn").disabled=state.navigating;
  $("backBtn").disabled=state.navigating;
  $("showSharesBtn").disabled=state.navigating;
  if(state.navigating)for(const chip of $("stagePalette").children)chip.disabled=true;
  publishStage();
}
function sendAudience(message){
  if(!audienceWindow||audienceWindow.closed)return;
  try{audienceWindow.postMessage(message,messageTargetOrigin);}catch{}
}
function publishStage(){
  if($("stageView").hidden||!state.pixels||state.navigating)return;
  const total=state.groups.reduce((n,g)=>n+g.count,0);
  sendAudience({type:"color-reveal-frame",frame:{
    question:$("stageQuestion").textContent,
    number:state.playlistIndex>=0?`第${state.playlistIndex+1}問 / 全${state.playlist.length}問`:"第1問",
    progress:$("stageProgress").textContent,
    instruction:state.stagePhase==="palette"?"使われている色から推理してください。":state.stagePhase==="shares"?"各色の面積の割合です。":state.revealedStage.size===state.groups.length?"すべての色が戻りました。":"少しずつ、色が元の場所へ戻ります。",
    image:stageCanvas.toDataURL("image/png"),
    showShares:state.stagePhase!=="palette",
    palette:state.groups.map((group,i)=>({index:i+1,color:hex(group.rgb),share:formatShare(group.count,total),revealed:state.revealedStage.has(i)})),
    answer:state.answerVisible?$("answerText").textContent:"",
    credit:usesTwemoji()
  }});
}
function monitorAudienceWindow(){
  clearInterval(audienceMonitor);
  audienceMonitor=setInterval(()=>{
    if(audienceWindow&&!audienceWindow.closed)return;
    clearInterval(audienceMonitor);audienceMonitor=null;
    $("audienceStatus").textContent="回答者用ウィンドウが閉じています。右のボタンで開き直せます。";
  },1000);
}
function openAudienceWindow(){
  if(audienceWindow&&!audienceWindow.closed){audienceWindow.focus();publishStage();return true;}
  audienceWindow=window.open(new URL("audience.html",location.href).href,"colorRevealAudience","popup,width=1280,height=800");
  if(!audienceWindow){$("audienceStatus").textContent="別ウィンドウを開けませんでした。ブラウザーのポップアップ設定を確認して、右のボタンから再試行してください。";return false;}
  $("audienceStatus").textContent="回答者用ウィンドウを接続しています…";
  monitorAudienceWindow();audienceWindow.focus();return true;
}
function beginStage(){
  state.stagePhase="palette";state.revealedStage.clear();state.revealedTrial.clear();state.history=[];state.answerVisible=false;
  $("stageQuestion").textContent=state.questionKind==="flag"?"どこの国・地域の旗でしょう？":state.questionKind==="emoji"?"何の絵文字でしょう？":"何の絵でしょう？";
  $("stageCredit").hidden=!usesTwemoji();
  $("setupView").hidden=true;$("stageView").hidden=false;scrollTo(0,0);
  renderStage();
}
function renderAll(){renderSetupPalette();renderReveal(previewCanvas,previewCtx,state.revealedPreview);renderStage();}
function mergeGroups(source,target){
  if(source===target)return;
  for(let i=0;i<state.labels.length;i++){
    if(state.labels[i]===source)state.labels[i]=target;
    if(state.labels[i]!==255&&state.labels[i]>source)state.labels[i]--;
  }
  state.groups.splice(source,1);
  state.selected=target>source?target-1:target;
  state.mode=null;state.revealedPreview.clear();state.revealedStage.clear();state.history=[];
  recount();renderAll();setMode(null);note("二つの色グループを結合しました。");
}
function setMode(mode){
  state.mode=mode;
  $("splitBtn").classList.toggle("isActive",mode==="split");
  $("mergeBtn").classList.toggle("isActive",mode==="merge");
  sourceCanvas.classList.toggle("pickable",mode==="split");
  $("adjustHint").textContent=mode==="split"?"左の元画像で、分けたい色の箇所をクリックしてください。":mode==="merge"?"結合先の色見本の「ここへ結合」を押してください。":"色見本の「対象」を押すと、分割や結合の対象を選べます。";
  renderSetupPalette();
}
function splitAt(event){
  if(state.mode!=="split"||!state.pixels||state.groups.length>=12)return;
  const rect=sourceCanvas.getBoundingClientRect();
  const x=Math.max(0,Math.min(sourceCanvas.width-1,Math.floor((event.clientX-rect.left)/rect.width*sourceCanvas.width)));
  const y=Math.max(0,Math.min(sourceCanvas.height-1,Math.floor((event.clientY-rect.top)/rect.height*sourceCanvas.height)));
  const pixel=y*sourceCanvas.width+x,n=pixel*4;
  if(state.labels[pixel]!==state.selected){note("選択中の色に含まれる場所をクリックしてください。");return;}
  const seed=[state.pixels.data[n],state.pixels.data[n+1],state.pixels.data[n+2]];
  const old=lab(state.groups[state.selected].rgb),fresh=lab(seed);
  if(distance(old,fresh)<.25){note("その箇所は代表色に近いため分割できません。別の濃淡を選んでください。");return;}
  const newId=state.groups.length,memo=new Map(),data=state.pixels.data;
  let moved=0,remained=0;
  for(let i=0;i<state.labels.length;i++)if(state.labels[i]===state.selected){
    const j=i*4,key=binKey(data[j],data[j+1],data[j+2]);
    let item=memo.get(key);if(item===undefined){item=distance(lab([data[j],data[j+1],data[j+2]]),fresh)<distance(lab([data[j],data[j+1],data[j+2]]),old);memo.set(key,item);}
    if(item){state.labels[i]=newId;moved++;}else remained++;
  }
  if(!moved||!remained){for(let i=0;i<state.labels.length;i++)if(state.labels[i]===newId)state.labels[i]=state.selected;note("この色は分割できませんでした。別の箇所を試してください。");return;}
  state.groups.push({rgb:seed,count:moved});state.selected=newId;
  state.revealedPreview.clear();state.revealedStage.clear();state.history=[];
  recount();setMode(null);renderAll();note("色グループを二つに分けました。");
}
function makeFlagMemo(c){
  const roles=c.palette.map(([color,role])=>role+" "+color).join("、");
  return [
    c.answer+"の国旗の図案メモ。",
    c.brief,
    "使用色は次の"+c.palette.length+"色。"+roles+"。",
    "図案の参考資料: "+c.source,
    "国旗の縦横比と領域の配置を守り、文字や付加的な模様を入れない。PNGで保存する。"
  ].join("\n");
}
function usesTwemoji(){return state.artwork==="twemoji"||state.questionKind==="emoji";}
function renderArtGuide(c){
  const root=$("artGuide");root.hidden=!c;
  if(!c)return;
  const isFlag=c.category==="flag";
  const isFlatFlag=isFlag&&Array.isArray(c.palette);
  $("promptText").hidden=true;
  $("copyPromptBtn").hidden=!isFlatFlag;
  $("promptText").value=isFlatFlag?makeFlagMemo(c):"";
  $("artGuideTitle").textContent=isFlatFlag?c.answer+"の国旗 ・ "+c.palette.length+"色":c.answer+(isFlag?"の旗":"の絵文字")+" ・ 推奨"+c.groupCount+"色";
  $("artGuideWhy").textContent=isFlatFlag?c.brief:c.why;
  $("artGuideSource").href=c.source;
  $("artGuideSource").textContent=isFlatFlag?"図案の参考資料":"使用した画像の出典";
  $("artGuideLicense").textContent=isFlatFlag?"公式の図案をもとに作成した試作画像です。":"Twemoji（CC BY 4.0）の画像です。";
  const palette=$("artGuidePalette");palette.replaceChildren();
  (c.palette||[]).forEach(([color,role])=>{
    const item=document.createElement("span");item.className="artColor";
    const swatch=document.createElement("i");swatch.style.background=color;swatch.setAttribute("aria-hidden","true");
    const name=document.createElement("span");name.textContent=role;
    item.append(swatch,name);palette.append(item);
  });
}
function renderCategoryTabs(){
  $("emojiTab").setAttribute("aria-pressed",String(state.category==="emoji"));
  $("flagTab").setAttribute("aria-pressed",String(state.category==="flag"));
}
function renderCatalogMeta(){
  const emoji=state.candidates.filter(c=>c.category==="emoji").length;
  const flag=state.candidates.filter(c=>c.category==="flag").length;
  $("totalCount").textContent=emoji+flag;
  $("introBreakdown").textContent=`絵文字${emoji}問＋旗${flag}問`;
  $("catalogSummary").textContent=`すぐに出題できる${emoji+flag}問`;
  $("emojiCount").textContent=emoji;
  $("flagCount").textContent=flag;
}
function normalizeSearch(value){
  return value.normalize("NFKC").toLocaleLowerCase("ja").replace(/[ァ-ヶ]/g,c=>String.fromCharCode(c.charCodeAt(0)-0x60));
}
function renderGenreOptions(all){
  const select=$("candidateGenre"),current=select.value;
  const genres=[...new Set(all.map(c=>c.genre).filter(Boolean))];
  if(select.dataset.category===state.category)return;
  select.replaceChildren();
  const any=document.createElement("option");any.value="";any.textContent=state.category==="flag"?"すべての地域":"すべてのジャンル";select.append(any);
  for(const genre of genres){
    const option=document.createElement("option");option.value=genre;
    option.textContent=`${genre}（${all.filter(c=>c.genre===genre).length}）`;select.append(option);
  }
  select.value=genres.includes(current)?current:"";select.dataset.category=state.category;
}
function renderCandidates(){
  const root=$("candidateList");root.replaceChildren();
  renderCategoryTabs();
  const all=state.candidates.filter(c=>c.category===state.category);
  renderGenreOptions(all);
  const query=normalizeSearch($("candidateSearch").value.trim());
  const terms=query.split(/\s+/).filter(Boolean),genre=$("candidateGenre").value;
  const matches=all.filter(c=>(!genre||c.genre===genre)&&terms.every(term=>normalizeSearch([c.answer,...c.aliases,...(c.keywords||[])].join(" ")).includes(term)));
  const pages=Math.max(1,Math.ceil(matches.length/CATALOG_PAGE_SIZE));
  catalogPage=Math.max(0,Math.min(catalogPage,pages-1));
  const offset=catalogPage*CATALOG_PAGE_SIZE,visible=matches.slice(offset,offset+CATALOG_PAGE_SIZE);
  $("candidateCount").textContent=`${matches.length}問`;
  $("catalogPageStatus").textContent=matches.length?`${offset+1}–${offset+visible.length} / ${matches.length}問`:"0問";
  $("catalogPrevBtn").disabled=catalogPage===0;
  $("catalogNextBtn").disabled=catalogPage===pages-1;
  $("catalogPagination").hidden=matches.length<=CATALOG_PAGE_SIZE;
  $("clearCatalogFiltersBtn").hidden=!query&&!genre;
  if(!visible.length){const empty=document.createElement("p");empty.className="candidateEmpty";empty.textContent="該当する問題がありません。検索語を変えるか、絞り込みを解除してください。";root.append(empty);}
  const fragment=document.createDocumentFragment();
  visible.forEach(c=>{
    const button=document.createElement("button");button.type="button";
    button.className="candidate"+(state.activeId===c.id?" active":"")+(c.asset?" hasImage":"");
    button.setAttribute("aria-pressed",String(state.activeId===c.id));
    const line=document.createElement("div");line.className="candidateLine";
    const title=document.createElement("strong");title.textContent=c.answer;
    const tag=document.createElement("span");tag.className="tag";tag.textContent=c.genre||"出題できる";
    line.append(title,tag);
    const sub=document.createElement("p");sub.textContent=c.difficulty+" ・ 推奨"+(c.groupCount||c.palette.length)+"色";
    button.append(line,sub);button.title=c.brief;
    if(state.activeId===c.id){const brief=document.createElement("p");brief.className="candidateBrief";brief.textContent=c.why;button.append(brief);}
    button.onclick=()=>selectCandidate(c);
    fragment.append(button);
  });
  root.append(fragment);
}
async function selectCandidate(c){
  if(!c||state.busy)return;
  state.category=c.category;state.questionKind=c.category;state.activeId=c.id;state.artwork=c.artwork||null;state.answerVisible=false;renderCandidates();
  $("answerInput").value=c.answer;$("aliasesInput").value=c.aliases.join("、");
  renderArtGuide(c);
  const count=c.groupCount||c.palette.length;
  $("groupCount").value=count;$("groupCountValue").textContent=count;
  if(c.asset)await loadImage(c.asset,`${c.answer}（${c.category==="emoji"?"絵文字":c.artwork==="twemoji"?"旗":"試作国旗"}）`);
  else {clearImage();note(c.brief+" PNGを読み込むと出題できます。");}
}
function queueHasUnsavedChanges(){return queueRevision!==queueSavedRevision;}
function rememberQueueChange(){
  queueHistory.push({questions:state.playlist.slice(),index:state.playlistIndex,revision:queueRevision});
  if(queueHistory.length>30)queueHistory.shift();
  queueRevision=queueNextRevision++;
}
function renderQueueStatus(){
  const dirty=queueHasUnsavedChanges(),badge=$("queueSaveState");
  badge.dataset.dirty=String(dirty);
  badge.textContent=dirty?"変更あり・未保存":queueSaveOrigin==="import"?"ファイルから読み込み済み":state.playlist.length?"保存用JSONを作成済み":"リストは空です";
  $("undoQueueBtn").disabled=!queueHistory.length;
}
function focusQueueAction(index,action="remove"){
  const row=$("queueList").children[index];
  const button=row?.querySelector(`[data-queue-action="${action}"]:not(:disabled)`)||row?.querySelector("button:not(:disabled)");
  (button||$("addQueueBtn")).focus();
}
function undoQueueChange(){
  const previous=queueHistory.pop();if(!previous)return;
  state.playlist=previous.questions.slice();state.playlistIndex=previous.index;queueRevision=previous.revision;
  renderQueue();note("出題リストの変更を元に戻しました。");
  ($("undoQueueBtn").disabled?$("addQueueBtn"):$("undoQueueBtn")).focus();
}
function renderQueue(){
  const root=$("queueList");root.replaceChildren();
  $("queueCount").textContent=`${state.playlist.length}問`;
  $("queueEmpty").hidden=state.playlist.length>0;
  $("clearQueueBtn").hidden=state.playlist.length===0;
  $("saveQueueBtn").disabled=state.playlist.length===0;
  $("startBtn").hidden=!state.playlist.length;
  renderQueueStatus();syncCurrentQuestion();
  state.playlist.forEach((item,index)=>{
    const row=document.createElement("li");row.className="queueItem";
    const number=document.createElement("span");number.className="queueNumber";number.textContent=index+1;
    const name=document.createElement("span");name.className="queueName";name.textContent=item.answer||item.imageName;
    const actions=document.createElement("div");actions.className="queueItemActions";
    const move=(text,label,target)=>{
      const button=document.createElement("button");button.type="button";button.textContent=text;
      button.setAttribute("aria-label",`${index+1}番目の${name.textContent}を${label}`);
      button.dataset.queueAction=target<index?"up":"down";
      button.disabled=target<0||target>=state.playlist.length;
      button.onclick=()=>{rememberQueueChange();[state.playlist[index],state.playlist[target]]=[state.playlist[target],state.playlist[index]];state.playlistIndex=-1;renderQueue();note("出題順を変更しました。");focusQueueAction(target,button.dataset.queueAction);};
      actions.append(button);
    };
    move("↑","上へ",index-1);move("↓","下へ",index+1);
    const remove=document.createElement("button");remove.type="button";remove.textContent="外す";
    remove.setAttribute("aria-label",`${index+1}番目の${name.textContent}を外す`);
    remove.dataset.queueAction="remove";
    remove.onclick=()=>{rememberQueueChange();state.playlist.splice(index,1);state.playlistIndex=-1;renderQueue();note("問題をリストから外しました。「元に戻す」で復元できます。");focusQueueAction(Math.min(index,state.playlist.length-1));};
    actions.append(remove);row.append(number,name,actions);root.append(row);
  });
}
function addCurrentToQueue(){
  if(!state.pixels||!state.labels||state.busy){note("画像の色分けが終わってから追加してください。");return;}
  if(state.playlist.length>=100){note("出題リストには最大100問まで追加できます。");return;}
  const candidate=state.candidates.find(c=>c.id===state.activeId);
  rememberQueueChange();
  state.playlist.push({
    image:candidate?.asset||sourceCanvas.toDataURL("image/png"),
    imageName:state.imageName,
    width:state.pixels.width,
    height:state.pixels.height,
    labels:state.labels.slice(),
    groups:state.groups.map(g=>({rgb:g.rgb.slice()})),
    answer:$("answerInput").value.trim(),
    aliases:$("aliasesInput").value,
    questionKind:state.questionKind,
    artwork:state.artwork,
    category:state.category,
    activeId:state.activeId
  });
  state.playlistIndex=-1;renderQueue();note(`出題リストの${state.playlist.length}問目に追加しました。`);
}
async function goToPlaylistQuestion(index){
  if(state.navigating||index<0||index>=state.playlist.length)return;
  state.navigating=true;
  sendAudience({type:"color-reveal-hold"});
  renderStage();
  const item=state.playlist[index];
  const previous={pixels:state.pixels,labels:state.labels,groups:state.groups,imageName:state.imageName,
    revealedPreview:new Set(state.revealedPreview),revealedStage:new Set(state.revealedStage),revealedTrial:new Set(state.revealedTrial),history:state.history.slice(),
    selected:state.selected,mode:state.mode,stagePhase:state.stagePhase,answerVisible:state.answerVisible,artwork:state.artwork};
  try{
    if(!await loadImage(item.image,item.imageName,true))throw Error("出題リストの画像を読み込めませんでした。");
    if(state.pixels.width!==item.width||state.pixels.height!==item.height)throw Error("出題リストの画像と色分けのサイズが一致しません。");
    state.labels=item.labels.slice();state.groups=item.groups.map(g=>({rgb:g.rgb.slice(),count:0}));
    state.activeId=item.activeId;state.category=item.category;state.questionKind=item.questionKind;state.artwork=item.artwork||null;
    $("answerInput").value=item.answer;$("aliasesInput").value=item.aliases;
    $("groupCount").value=Math.max(2,state.groups.length);$("groupCountValue").textContent=state.groups.length;
    recount();renderCandidates();renderArtGuide(state.candidates.find(c=>c.id===item.activeId)||null);
    renderSetupPalette();renderReveal(previewCanvas,previewCtx,state.revealedPreview);
    $("startBtn").disabled=false;$("addQueueBtn").disabled=false;note("出題リストの問題を読み込みました。");
    state.playlistIndex=index;beginStage();
  }catch(error){
    Object.assign(state,previous);
    if(state.pixels){sizeCanvases(state.pixels.width,state.pixels.height);sourceCtx.putImageData(state.pixels,0,0);}
    state.busy=false;$("startBtn").disabled=!state.labels;$("addQueueBtn").disabled=!state.labels;
    note(error.message||"次の問題を読み込めませんでした。");
    $("audienceStatus").textContent=`${error.message||"問題の読み込みに失敗しました。"} 前の表示を保持しています。`;
  }
  finally{state.navigating=false;renderStage();}
}
function encodeBytes(bytes){
  let binary="";const size=32768;
  for(let i=0;i<bytes.length;i+=size)binary+=String.fromCharCode(...bytes.subarray(i,i+size));
  return btoa(binary);
}
function decodeBytes(base64){const binary=atob(base64),bytes=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);return bytes;}
function downloadQueue(){
  if(!state.playlist.length)return;
  const project={type:"color-reveal-playlist-v1",questions:state.playlist.map(item=>({...item,labels:encodeBytes(item.labels)}))};
  const url=URL.createObjectURL(new Blob([JSON.stringify(project)],{type:"application/json"}));
  const anchor=document.createElement("a");anchor.href=url;anchor.download="色が戻るクイズ_出題リスト.json";anchor.click();
  queueSavedRevision=queueRevision;queueSaveOrigin="export";renderQueueStatus();
  setTimeout(()=>URL.revokeObjectURL(url),1000);note(`${state.playlist.length}問の保存用JSONを作成しました。ダウンロード先のファイルを確認してください。`);
}
async function importQueue(file){
  try{
    const project=JSON.parse(await file.text());
    if(project.type!=="color-reveal-playlist-v1"||!Array.isArray(project.questions)||!project.questions.length||project.questions.length>100)throw Error("対応していない出題リストです（最大100問）。");
    const questions=project.questions.map(item=>{
      const candidate=state.candidates.find(c=>c.id===item.activeId&&c.asset===item.image);
      if(!candidate&&!(typeof item.image==="string"&&item.image.startsWith("data:image/png;base64,")))throw Error("出題リストに読み込めない画像があります。");
      if(!Number.isInteger(item.width)||!Number.isInteger(item.height)||item.width<1||item.height<1||item.width*item.height>16_000_000)throw Error("出題リストの画像サイズが不正です。");
      if(!Array.isArray(item.groups)||!item.groups.length||item.groups.length>12||item.groups.some(g=>!Array.isArray(g.rgb)||g.rgb.length!==3||g.rgb.some(v=>!Number.isFinite(v)||v<0||v>255)))throw Error("出題リストの色が不正です。");
      const labels=decodeBytes(item.labels);
      if(labels.length!==item.width*item.height||labels.some(id=>id!==255&&id>=item.groups.length))throw Error("出題リストの色分けが壊れています。");
      if(typeof item.answer!=="string"||typeof item.aliases!=="string"||typeof item.imageName!=="string")throw Error("出題リストの問題情報が不正です。");
      return {image:item.image,imageName:item.imageName,width:item.width,height:item.height,labels,
        groups:item.groups.map(g=>({rgb:g.rgb.slice()})),answer:item.answer,aliases:item.aliases,
        questionKind:["emoji","flag","custom"].includes(item.questionKind)?item.questionKind:"custom",
        artwork:candidate?.artwork|| (item.artwork==="twemoji"?"twemoji":null),
        category:candidate?.category||"emoji",activeId:candidate?.id||null};
    });
    rememberQueueChange();state.playlist=questions;state.playlistIndex=-1;
    queueSavedRevision=queueRevision;queueSaveOrigin="import";
    renderQueue();note(`${questions.length}問の出題リストを読み込みました。`);
  }catch(error){note(error.message||"出題リストを読み込めませんでした。");}
}
function downloadProject(){
  if(!state.labels){note("保存する画像がありません。");return;}
  const project={type:"color-reveal-quiz-v1",answer:$("answerInput").value,aliases:$("aliasesInput").value,
    image:sourceCanvas.toDataURL("image/png"),width:sourceCanvas.width,height:sourceCanvas.height,
    groups:state.groups.map(g=>({rgb:g.rgb})),labels:encodeBytes(state.labels),questionKind:state.questionKind,artwork:state.artwork};
  const url=URL.createObjectURL(new Blob([JSON.stringify(project)],{type:"application/json"}));
  const anchor=document.createElement("a");anchor.href=url;anchor.download=`色が戻るクイズ_${project.answer||"問題"}.json`;anchor.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);note("問題設定を保存しました。PNGと色分けを含むJSONです。");
}
async function importProject(file){
  try{
    const project=JSON.parse(await file.text());
    if(project.type!=="color-reveal-quiz-v1"||!project.image||!Array.isArray(project.groups)||project.groups.length>12||project.groups.length<1)throw Error("対応していない問題設定です。");
    if(!await loadImage(project.image,file.name,true))return;
    const labels=decodeBytes(project.labels);
    if(labels.length!==state.pixels.width*state.pixels.height||project.width!==state.pixels.width||project.height!==state.pixels.height)throw Error("画像と色分けのサイズが一致しません。");
    if(labels.some(id=>id!==255&&id>=project.groups.length))throw Error("色分けデータが壊れています。");
    state.labels=labels;state.groups=project.groups.map(g=>({rgb:g.rgb,count:0}));
    state.activeId=null;state.questionKind=["emoji","flag"].includes(project.questionKind)?project.questionKind:"custom";
    state.artwork=project.artwork==="twemoji"?"twemoji":null;
    state.answerVisible=false;renderArtGuide(null);$("answerInput").value=project.answer||"";$("aliasesInput").value=project.aliases||"";
    recount();renderCandidates();renderAll();$("startBtn").disabled=false;$("addQueueBtn").disabled=false;note("保存した問題を読み込みました。");
  }catch(error){note(error.message||"問題設定を読み込めませんでした。");}
}
async function init(){
  try{
    if(window.COLOR_REVEAL_PACKAGE?.candidates){
      state.candidates=window.COLOR_REVEAL_PACKAGE.candidates;
    }else{
      const response=await fetch("candidates.json");
      if(!response.ok)throw Error("問題一覧が読み込めませんでした。");
      state.candidates=await response.json();
    }
    renderCatalogMeta();renderCandidates();
    await selectCandidate(state.candidates.find(c=>c.category==="emoji"&&c.asset));
  }catch(error){note(error.message);}
}
$("pngInput").addEventListener("change",async e=>{
  const file=e.target.files?.[0];if(!file)return;
  if(file.type!=="image/png"&&!file.name.toLowerCase().endsWith(".png")){note("PNGファイルを選んでください。");return;}
  state.activeId=null;state.questionKind="custom";state.artwork=null;renderCandidates();renderArtGuide(null);
  const url=URL.createObjectURL(file);await loadImage(url,file.name);URL.revokeObjectURL(url);e.target.value="";
});
$("copyPromptBtn").addEventListener("click",async()=>{
  const candidate=state.candidates.find(c=>c.id===state.activeId);if(!candidate)return;
  try{await navigator.clipboard.writeText(makeFlagMemo(candidate));note("図案メモをコピーしました。");}
  catch{
    const field=$("promptText");field.hidden=false;field.focus();field.select();
    note("図案メモを下に表示・選択しました。コピーして使えます。");
  }
});
$("projectInput").addEventListener("change",async e=>{const file=e.target.files?.[0];if(file)await importProject(file);e.target.value="";});
for(const [button,input] of [["uploadPngBtn","pngInput"],["openProjectBtn","projectInput"],["openQueueBtn","queueInput"]]){
  $(button).addEventListener("click",()=>$(input).click());
}
$("answerInput").addEventListener("input",syncCurrentQuestion);
for(const [id,category] of [["emojiTab","emoji"],["flagTab","flag"]]){
  $(id).addEventListener("click",()=>{if(state.busy)return;$("candidateSearch").value="";$("candidateGenre").value="";catalogPage=0;selectCandidate(state.candidates.find(c=>c.category===category));});
}
function resetCatalogPage(){catalogPage=0;renderCandidates();$("candidateList").scrollTop=0;}
$("candidateSearch").addEventListener("input",resetCatalogPage);
$("candidateGenre").addEventListener("change",resetCatalogPage);
$("clearCatalogFiltersBtn").addEventListener("click",()=>{$("candidateSearch").value="";$("candidateGenre").value="";resetCatalogPage();$("candidateSearch").focus();});
for(const [id,direction] of [["catalogPrevBtn",-1],["catalogNextBtn",1]]){
  $(id).addEventListener("click",()=>{catalogPage+=direction;renderCandidates();$("candidateList").scrollTop=0;});
}
$("copyCreditBtn").addEventListener("click",async()=>{
  const credit="絵文字画像：Twemoji（CC BY 4.0） https://github.com/jdecked/twemoji ｜ライセンス：https://creativecommons.org/licenses/by/4.0/ ｜クイズ用に色の解析・色別表示を行っています。";
  try{await navigator.clipboard.writeText(credit);note("動画用クレジットをコピーしました。");}
  catch{note("コピーできませんでした。画面下のTwemojiのクレジットを概要欄に記載してください。");}
});
$("groupCount").addEventListener("input",e=>$("groupCountValue").textContent=e.target.value);
$("regroupBtn").addEventListener("click",()=>{if(!state.busy)regroup();});
$("clearPreviewBtn").addEventListener("click",()=>{state.revealedPreview.clear();renderSetupPalette();renderReveal(previewCanvas,previewCtx,state.revealedPreview);});
$("splitBtn").addEventListener("click",()=>{if(state.labels)setMode(state.mode==="split"?null:"split");});
$("mergeBtn").addEventListener("click",()=>{if(state.labels)setMode(state.mode==="merge"?null:"merge");});
sourceCanvas.addEventListener("click",splitAt);
$("saveProjectBtn").addEventListener("click",downloadProject);
$("addQueueBtn").addEventListener("click",addCurrentToQueue);
$("clearQueueBtn").addEventListener("click",()=>{if(!state.playlist.length)return;rememberQueueChange();state.playlist=[];state.playlistIndex=-1;renderQueue();note("出題リストを空にしました。「元に戻す」で復元できます。");$("undoQueueBtn").focus();});
$("undoQueueBtn").addEventListener("click",undoQueueChange);
$("saveQueueBtn").addEventListener("click",downloadQueue);
$("queueInput").addEventListener("change",async e=>{const file=e.target.files?.[0];if(file)await importQueue(file);e.target.value="";});
$("startBtn").addEventListener("click",async()=>{
  if(state.busy||state.navigating||(!state.playlist.length&&!state.labels))return;
  openAudienceWindow();
  if(state.playlist.length)await goToPlaylistQuestion(0);
  else{state.playlistIndex=-1;beginStage();}
});
$("openAudienceBtn").addEventListener("click",openAudienceWindow);
$("prevQuestionBtn").addEventListener("click",()=>goToPlaylistQuestion(state.playlistIndex-1));
$("nextQuestionBtn").addEventListener("click",()=>goToPlaylistQuestion(state.playlistIndex+1));
$("showSharesBtn").addEventListener("click",()=>{state.stagePhase="shares";renderStage();});
$("trialRevealBtn").addEventListener("click",()=>{
  if(state.navigating||state.busy||!state.labels)return;
  state.groups.forEach((_,i)=>state.revealedTrial.add(i));renderTrial();
});
$("trialResetBtn").addEventListener("click",()=>{
  if(state.navigating||state.busy)return;
  state.revealedTrial.clear();renderTrial();
});
$("undoBtn").addEventListener("click",()=>{const last=state.history.pop();if(last!==undefined)state.revealedStage.delete(last);renderStage();});
$("resetBtn").addEventListener("click",()=>{state.stagePhase="palette";state.revealedStage.clear();state.revealedTrial.clear();state.history=[];state.answerVisible=false;renderStage();});
$("revealBtn").addEventListener("click",()=>{state.stagePhase="revealing";state.groups.forEach((_,i)=>state.revealedStage.add(i));state.history=[];renderStage();});
$("answerBtn").addEventListener("click",()=>{state.answerVisible=!state.answerVisible;renderStage();});
$("backBtn").addEventListener("click",()=>{if(document.fullscreenElement)document.exitFullscreen();$("stageView").hidden=true;$("setupView").hidden=false;sendAudience({type:"color-reveal-hold"});scrollTo(0,0);});
$("fullscreenBtn").addEventListener("click",()=>{if(document.fullscreenElement)document.exitFullscreen();else $("stageView").requestFullscreen?.();});
function handleQuestionKey(key){
  if($("stageView").hidden)return;
  if(key==="ArrowRight")goToPlaylistQuestion(state.playlistIndex+1);
  if(key==="ArrowLeft")goToPlaylistQuestion(state.playlistIndex-1);
}
document.addEventListener("keydown",event=>{
  if($("stageView").hidden||event.repeat||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||event.target?.isContentEditable||["INPUT","TEXTAREA","SELECT"].includes(event.target?.tagName))return;
  if(event.key==="ArrowRight"||event.key==="ArrowLeft"){event.preventDefault();handleQuestionKey(event.key);}
});
window.addEventListener("message",event=>{
  if(event.origin!==location.origin||event.source!==audienceWindow)return;
  if(event.data?.type==="color-reveal-ready"){
    $("audienceStatus").textContent="回答者用ウィンドウを画面共有してください。操作はこの画面で行えます。";
    if($("stageView").hidden)sendAudience({type:"color-reveal-hold"});else publishStage();
  }
  if(event.data?.type==="color-reveal-command")handleQuestionKey(event.data.command==="next"?"ArrowRight":event.data.command==="previous"?"ArrowLeft":"");
});
window.addEventListener("beforeunload",event=>{
  if(!queueHasUnsavedChanges())return;
  event.preventDefault();event.returnValue="";
});
// 準備画面の「選んだ問題」表示と、出題画面のボタン整理
const heroCanvas=$("heroCanvas"),heroCtx=heroCanvas.getContext("2d");
function renderHero(){
  const ready=!!state.pixels&&!!state.labels;
  if(ready){heroCanvas.width=sourceCanvas.width;heroCanvas.height=sourceCanvas.height;heroCtx.drawImage(sourceCanvas,0,0);}
  heroCanvas.hidden=!ready;
  const root=$("heroPalette");root.replaceChildren();
  const total=state.groups.reduce((n,g)=>n+g.count,0);
  state.groups.forEach((group,i)=>{
    const chip=document.createElement("span");chip.className="heroChip";
    const sw=document.createElement("i");sw.style.background=hex(group.rgb);
    const label=document.createElement("small");label.textContent=formatShare(group.count,total);
    chip.title=`色 ${i+1}`;chip.append(sw,label);root.append(chip);
  });
}
const baseRenderAll=renderAll;
renderAll=function(){baseRenderAll();renderHero();};
const baseRenderStage=renderStage;
renderStage=function(){baseRenderStage();$("queueNav").hidden=state.playlistIndex<0;};
new MutationObserver(()=>{$("startSingleBtn").disabled=$("startBtn").disabled;renderHero();}).observe($("startBtn"),{attributes:true,attributeFilter:["disabled"]});
$("startSingleBtn").addEventListener("click",()=>{
  if(state.busy||state.navigating||!state.labels)return;
  openAudienceWindow();state.playlistIndex=-1;beginStage();
});
renderQueue();init();
