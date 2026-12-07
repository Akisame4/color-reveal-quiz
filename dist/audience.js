const $ = id => document.getElementById(id);
const allowedOrigin = location.origin;
const messageTargetOrigin = location.protocol === "file:" ? "*" : allowedOrigin;

function showWaiting(){
  $("audienceWaiting").hidden=false;
  $("audienceNumber").textContent="";
  $("audienceImage").hidden=true;
  $("audienceImage").removeAttribute("src");
  $("audiencePalette").replaceChildren();
  $("audienceAnswer").hidden=true;
  $("audienceAnswerText").textContent="";
  $("audienceCredit").hidden=true;
}
function showFrame(frame){
  $("audienceWaiting").hidden=true;
  $("audienceNumber").textContent=((frame.number||"").match(/\d+/g)||[]).join(" / ");
  $("audienceNumber").setAttribute("aria-label",frame.number||"問題番号");
  $("audienceImage").src=frame.image;
  $("audienceImage").hidden=false;
  $("audienceCredit").hidden=!frame.credit;
  $("audienceAnswer").hidden=!frame.answer;
  $("audienceAnswerText").textContent=frame.answer||"";
  const root=$("audiencePalette");root.replaceChildren();
  root.style.setProperty("--palette-count",frame.palette.length);
  for(const item of frame.palette){
    const chip=document.createElement("div");chip.className="stageChip"+(item.revealed?" revealed":"");
    chip.setAttribute("aria-label",`色 ${item.index}${frame.showShares?"、"+item.share:""}${item.revealed?" 表示済み":""}`);
    const swatch=document.createElement("span");swatch.className="stageSwatch";swatch.style.background=item.color;chip.append(swatch);
    if(frame.showShares){const share=document.createElement("span");share.className="stageShare";share.textContent=item.share;chip.append(share);}
    root.append(chip);
  }
}
window.addEventListener("message",event=>{
  if(event.origin!==allowedOrigin||event.source!==window.opener)return;
  const message=event.data;
  if(message?.type==="color-reveal-frame")showFrame(message.frame);
  if(message?.type==="color-reveal-hold")showWaiting();
});
window.addEventListener("keydown",event=>{
  if(event.repeat||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||event.target?.isContentEditable||["INPUT","TEXTAREA","SELECT"].includes(event.target?.tagName))return;
  const command=event.key==="ArrowRight"?"next":event.key==="ArrowLeft"?"previous":null;
  if(!command||!window.opener||window.opener.closed)return;
  event.preventDefault();
  window.opener.postMessage({type:"color-reveal-command",command},messageTargetOrigin);
});
document.querySelector(".audienceView").addEventListener("dblclick",async event=>{
  if(event.target.closest("a"))return;
  try{
    if(document.fullscreenElement)await document.exitFullscreen();
    else await document.documentElement.requestFullscreen?.();
  }catch{}
});
if(window.opener&&!window.opener.closed)window.opener.postMessage({type:"color-reveal-ready"},messageTargetOrigin);
else showWaiting();
