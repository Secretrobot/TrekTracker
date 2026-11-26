'use strict';

// Versioned, validated local state. Storage failures never interrupt play.
const STORAGE_KEY = 'dual-command.game.v1';
const defaults = () => ({version:1, players:[{life:40},{life:40}],settings:{sound:false,hum:false,animations:true,confirmReset:true,intensity:65,scanlines:15}});
const clamp = (n,min,max) => Math.min(max,Math.max(min,n));
const restartAnimation = (element, className) => { element.classList.remove(className); requestAnimationFrame(() => element.classList.add(className)); };

// Imported MP3 blobs live in IndexedDB, independently of the offline app shell.
class SoundEngine {
  static filenames = ['Borgup.mp3','Borgdown.mp3','TNGup.mp3','TNGdown.mp3','Borgwin.mp3','TNGwin.mp3','hum.mp3'];
  constructor() {
    this.tracks = new Map(); this.imported = new Set(); this.effectsEnabled = false; this.humEnabled = false;
    for (const name of SoundEngine.filenames) this.setTrack(name, `./audio/${name}`);
    this.ready = this.restore();
  }
  database() {
    return new Promise((resolve,reject) => {
      const request = indexedDB.open('dual-command-audio',1);
      request.onupgradeneeded = () => request.result.createObjectStore('tracks');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  async restore() {
    try {
      const db = await this.database();
      const entries = await new Promise((resolve,reject) => {
        const tx=db.transaction('tracks'),store=tx.objectStore('tracks'),result=[];
        for (const name of SoundEngine.filenames) {
          const request=store.get(name);
          request.onsuccess=()=>{if(request.result) result.push([name,request.result]);};
        }
        tx.oncomplete=()=>resolve(result);tx.onerror=()=>reject(tx.error);
      });
      db.close();
      for (const [name,blob] of entries) { this.setTrack(name,URL.createObjectURL(blob));this.imported.add(name); }
      this.status();
      this.startHum();
    } catch { this.status('Audio storage unavailable. Bundled audio can still play.'); }
  }
  setTrack(name,src) {
    const old=this.tracks.get(name);
    if(old){old.pause();if(old.src.startsWith('blob:'))URL.revokeObjectURL(old.src);}
    const audio=new Audio(src);audio.preload='none';audio.loop=name==='hum.mp3';audio.volume=audio.loop ? 0.3 : 0.7;
    this.tracks.set(name,audio);
  }
  status(message) {
    const output=document.querySelector('#audio-status');
    if(output)output.textContent=message || `${SoundEngine.filenames.length} bundled sounds ready${this.imported.size ? ` · ${this.imported.size} custom replacements` : ''}.`;
  }
  async importFiles(files) {
    const entries=[];
    for(const file of files){
      const name=SoundEngine.filenames.find(n=>n.toLowerCase()===file.name.toLowerCase());
      if(name && file.size>0 && file.size<=50*1024*1024)entries.push([name,file]);
    }
    if(!entries.length){this.status('Choose a named MP3 sound file (up to 50 MB each).');return;}
    try {
      await this.ready;
      const db=await this.database();
      await new Promise((resolve,reject)=>{
        const tx=db.transaction('tracks','readwrite');
        for(const [name,file] of entries)tx.objectStore('tracks').put(file,name);
        tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);
      });
      db.close();
      for(const [name,file] of entries){this.setTrack(name,URL.createObjectURL(file));this.imported.add(name);}
      this.status();
      if(this.humEnabled)this.startHum();
    } catch {this.status('Could not save MP3s. Check available device storage and try again.');}
  }
  play(player,delta) {
    if(!this.effectsEnabled)return;
    const name=`${player===0?'Borg':'TNG'}${delta>0?'up':'down'}.mp3`,audio=this.tracks.get(name);
    audio.currentTime=0;
    audio.play().catch(()=>this.status(`Could not play ${name}. Try another tap or replace it below.`));
  }
  configure(settings) {
    this.effectsEnabled=settings.sound;this.humEnabled=settings.hum;
    if(!settings.sound)for(const [name,audio] of this.tracks)if(name!=='hum.mp3')audio.pause();
    if(!settings.hum)this.tracks.get('hum.mp3').pause();
  }
  victory(losingPlayer,previousLife,nextLife) {
    // Only the positive-to-zero crossing announces a winner; further losses stay quiet.
    if(!this.effectsEnabled || previousLife<=0 || nextLife>0)return;
    const name=losingPlayer===0?'TNGwin.mp3':'Borgwin.mp3',audio=this.tracks.get(name);
    audio.currentTime=0;
    audio.play().catch(()=>this.status(`Could not play ${name}. Try replacing it below.`));
  }
  startHum() {
    if(!this.humEnabled || document.hidden)return;
    const hum=this.tracks.get('hum.mp3');
    if(hum.paused)hum.play().catch(()=>this.status('Hum is enabled. Tap the table to allow playback.'));
  }
  pauseHum(){this.tracks.get('hum.mp3').pause();}
}

class CommanderTable {
  constructor() {
    this.state = this.restore(); this.history = []; this.sound = new SoundEngine(); this.hold = null;
    this.players = this.state.players.map((_,i) => this.createPlayer(i));
    this.bindControls();this.applySettings();this.render();this.setupOffline();
  }
  restore() {
    const fresh = defaults();
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (!saved || saved.version !== 1 || !Array.isArray(saved.players) || saved.players.length !== 2) return fresh;
      saved.players.forEach((p,i) => ['life'].forEach(key => {if(Number.isInteger(p?.[key])) fresh.players[i][key]=clamp(p[key],key==='life'?-9999:0,9999);}));
      for(const key of ['sound','hum','animations','confirmReset']) if(typeof saved.settings?.[key]==='boolean') fresh.settings[key]=saved.settings[key];
      for(const key of ['intensity','scanlines']) if(Number.isFinite(saved.settings?.[key])) fresh.settings[key]=clamp(saved.settings[key],0,100);
    } catch { /* Use defaults for unavailable or damaged storage. */ }
    return fresh;
  }
  save() {
    try {localStorage.setItem(STORAGE_KEY,JSON.stringify(this.state)); document.querySelector('#save-state').textContent='LOCAL SAVE';}
    catch {document.querySelector('#save-state').textContent='SAVE UNAVAILABLE';}
  }
  snapshot() {
    this.history.push({players:structuredClone(this.state.players)});
    if(this.history.length>100)this.history.shift();
  }
  // Reference-inspired instrumentation stays decorative and never intercepts input.
  starfield() {
    // Three offset layers travel outward using transforms, with no frame-by-frame JS.
    const layer=layerIndex=>Array.from({length:42},(_,i)=>{
      const angle=i*2.399963, radius=130+(i*97)%430, length=25+(i*19)%58;
      const x=550+Math.cos(angle)*radius, y=180+Math.sin(angle)*radius*.42;
      const x1=x.toFixed(1),y1=y.toFixed(1),x2=(x+Math.cos(angle)*length).toFixed(1),y2=(y+Math.sin(angle)*length*.42).toFixed(1),id=`warp-${layerIndex}-${i}`;
      return `<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"><stop stop-color="#78baff"/><stop offset=".16" stop-color="#fff"/><stop offset=".84" stop-color="#fff"/><stop offset="1" stop-color="#ff9489"/></linearGradient></defs><line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="url(#${id})" stroke-width="${i%5===0?1.4:.8}"/>`;
    }).join('');
    return `<div class="starfield">${[0,1,2].map(i=>`<svg viewBox="0 0 1100 360" preserveAspectRatio="xMidYMid slice">${layer(i)}</svg>`).join('')}</div>`;
  }
  instrumentation(collective) {
    if (!collective) return `<div class="lcars-frame"></div><div class="system-spine"><span>STATUS</span><span>POWER</span><span>READY</span></div><div class="data-strip">SYSTEM ONLINE<br>TACTICAL ACTIVE<br>LIFE MONITOR READY</div><div class="readout-scale left-scale"><span>60</span><span>50</span><span>40</span><span>30</span><span>20</span></div><div class="readout-scale right-scale"><span>60</span><span>50</span><span>40</span><span>30</span><span>20</span></div>`;
    const nodes = [[75,80,24],[160,130,15],[255,58,20],[335,115,12],[135,255,22],[240,310,15],[325,270,12],[1025,80,24],[940,130,15],[845,58,20],[765,115,12],[965,255,22],[860,310,15],[775,270,12]];
    return `<svg class="neural-map" viewBox="0 0 1100 360" preserveAspectRatio="xMidYMid slice"><defs><radialGradient id="node-light"><stop stop-color="#041401"/><stop offset=".48" stop-color="#185700"/><stop offset=".8" stop-color="#4bca0b"/><stop offset=".93" stop-color="#baff73"/><stop offset="1" stop-color="#163d00"/></radialGradient><radialGradient id="node-alert-light"><stop stop-color="#210302"/><stop offset=".5" stop-color="#a20e0b"/><stop offset=".82" stop-color="#ff4840"/><stop offset=".94" stop-color="#ffd0a0"/><stop offset="1" stop-color="#490400"/></radialGradient><radialGradient id="target-light"><stop stop-color="#000" offset=".55"/><stop stop-color="#163c08" offset=".9"/><stop stop-color="#62ab16" offset="1"/></radialGradient></defs><g class="neural-links"><path d="M550 190C400 190 440 20 255 58S100 150 75 80M550 190C370 190 380 310 240 310S150 250 135 255M550 190C400 170 340 80 160 130M550 190C370 210 410 100 335 115M550 190C420 190 440 290 325 270M550 190C700 190 660 20 845 58S1000 150 1025 80M550 190C730 190 720 310 860 310S950 250 965 255M550 190C700 170 760 80 940 130M550 190C730 210 690 100 765 115M550 190C680 190 660 290 775 270"/><path class="neural-thread" d="M75 80Q210 10 335 115T550 190T845 58T1025 80M135 255Q230 340 325 270T550 190T775 270T965 255"/></g><g class="target"><circle cx="550" cy="190" r="130" fill="url(#target-light)"/><circle cx="550" cy="190" r="123"/><circle cx="550" cy="190" r="114"/><circle cx="550" cy="190" r="104"/><path d="M550 40v34m0 232v34M396 190h39m230 0h39"/></g><g class="map-nodes">${nodes.map(([x,y,r],i)=>`<circle style="--delay:${i*.27}s" cx="${x}" cy="${y}" r="${r}" fill="url(#node-light)"/>${i%3!==1?`<circle class="alert-node" style="--recovery:${1.8+(i%7)*.36}s" cx="${x}" cy="${y}" r="${r}" fill="url(#node-alert-light)"/>`:""}<path d="M${x-r-9} ${y}h${r*2+18}M${x} ${y-r-9}v${r*2+18}"/>`).join('')}</g><g class="target-guides"><path d="M35 12v336h1030V12ZM20 190h80m900 0h80M550 12v25m0 303v8"/></g></svg><div class="collective-glyphs">◉ ◔ ◈ ⊙ ◒<br>◑ ⊕ ◉ ◔ ⊙</div><div class="collective-glyphs glyphs-right">◔ ◉ ⊕ ◒ ◈<br>⊙ ◑ ◔ ◉ ⊕</div>`;
  }
  createPlayer(index) {
    const collective=index===0, name=collective?'Collective':'Tactical';
    const section=document.createElement('section');section.className=`player ${collective?'borg':'lcars'}`;
    section.setAttribute('aria-label',`${name} player`);
    section.innerHTML=`<div class="decoration" aria-hidden="true"></div>
      <header class="player-header"><div class="identity"><span class="emblem" aria-hidden="true">${collective?'⬡':'◈'}</span><div><h2>${name.toUpperCase()}</h2><small>${collective?'NODE 02 / LINK ESTABLISHED':'STATION 01 / COMMAND ONLINE'}</small></div></div><div class="status"><i></i>${collective?'SYNC ACTIVE':'SYSTEM READY'}<span class="status-bars" aria-hidden="true"><i></i><i></i><i></i></span></div></header>
      <div class="life-area"><button class="life-step minus" aria-label="${name}: decrease life" data-step="-1">−</button><div class="life-core" tabindex="0" role="button" aria-label="${name}: edit life total" aria-describedby="hint-${index}"><span class="life-caption">${collective?'VITAL INTEGRITY':'LIFE SUPPORT'}</span><output class="life-number" aria-label="${name} life">40</output><span class="change-badge" aria-hidden="true"></span><span class="gesture-hint" id="hint-${index}">SWIPE ±5 · DOUBLE TAP TO EDIT</span></div><button class="life-step plus" aria-label="${name}: increase life" data-step="1">+</button></div>`;
    section.querySelector('.decoration').innerHTML = this.instrumentation(collective);
    if(!collective)section.querySelector('.decoration').insertAdjacentHTML('afterbegin',this.starfield());
    document.querySelector('#table').append(section);
    const view={section,core:section.querySelector('.life-core'),number:section.querySelector('.life-number'),badge:section.querySelector('.change-badge')};
    section.querySelectorAll('[data-step]').forEach(button=>this.bindHold(button,index,Number(button.dataset.step)));
    this.bindGestures(view.core,index);
    return view;
  }
  bindHold(button,index,delta) {
    let active=false;
    button.addEventListener('pointerdown',event=>{
      if(event.button!==0)return; event.preventDefault(); this.stopHold(); active=true;
      button.setPointerCapture(event.pointerId); this.snapshot();
      const started=performance.now();
      this.change(index,'life',delta,false);restartAnimation(button,'pressed');
      const repeat=()=>{this.change(index,'life',delta,false);this.hold=setTimeout(repeat,performance.now()-started>=1000?100:250);};
      this.hold=setTimeout(repeat,250);
    });
    for(const event of ['pointerup','pointercancel','lostpointercapture'])button.addEventListener(event,()=>{if(active){this.stopHold();active=false;}});
    // Keyboard and assistive-technology activation have no pointerdown.
    button.addEventListener('click',event=>{if(event.detail===0)this.change(index,'life',delta);});
    button.addEventListener('contextmenu',e=>e.preventDefault());
  }
  stopHold(){clearTimeout(this.hold);this.hold=null;}
  bindGestures(core,index) {
    let start=null,lastTap=0;
    core.addEventListener('pointerdown',e=>{if(e.button!==0)return;start={x:e.clientX,y:e.clientY,time:performance.now()};core.setPointerCapture(e.pointerId);});
    core.addEventListener('pointerup',e=>{
      if(!start)return;
      const dy=(e.clientY-start.y)*(index===0?-1:1), dx=e.clientX-start.x, elapsed=performance.now()-start.time;start=null;
      if(Math.abs(dy)>35&&Math.abs(dy)>Math.abs(dx)*1.2){this.change(index,'life',dy<0?5:-5);lastTap=0;}
      else if(Math.abs(dx)<18&&Math.abs(dy)<18&&elapsed<400){const now=performance.now();if(lastTap&&now-lastTap<350){this.openKeypad(index);lastTap=0;}else lastTap=now;}
    });
    core.addEventListener('pointercancel',()=>{start=null;lastTap=0;});
    core.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();e.stopPropagation();this.openKeypad(index);}});
    core.addEventListener('click',e=>{if(e.detail===0)this.openKeypad(index);});
    core.addEventListener('contextmenu',e=>e.preventDefault());
  }
  change(index,key,delta,record=true) {
    const p=this.state.players[index],next=clamp(p[key]+delta,key==='life'?-9999:0,9999);
    if(next===p[key])return;
    if(record)this.snapshot();
    const previous=p[key],actual=next-previous;p[key]=next;this.render();this.save();
    this.sound.play(index,actual);
    if(key==='life')this.sound.victory(index,previous,next);
    const view=this.players[index];
    view.section.dataset.change=actual>0?'up':'down';
    clearTimeout(view.feedbackTimer);
    view.feedbackTimer=setTimeout(()=>delete view.section.dataset.change,550);
    restartAnimation(view.section,'changed');
    if(actual<0){
      clearTimeout(view.alertTimer);
      restartAnimation(view.section,'red-alert');
      view.alertTimer=setTimeout(()=>view.section.classList.remove('red-alert'),4100);
    }
    if(key==='life'){
      view.badge.textContent=`${actual>0?'+':''}${actual}`;restartAnimation(view.badge,'show');restartAnimation(view.core,'changed');
    }
    clearTimeout(this.announceTimer);this.announceTimer=setTimeout(()=>{document.querySelector('#announcer').textContent=`${index===0?'Collective':'Tactical'} ${key}: ${next}`;},200);
  }
  render() {
    this.players.forEach((view,i)=>{
      const player=this.state.players[i];
      const value=String(player.life);if(view.number.textContent!==value)view.number.textContent=value;
      view.core.setAttribute('aria-label',`${i===0?'Collective':'Tactical'}: ${player.life} life. Activate to edit.`);
      view.number.classList.toggle('long',value.length>3);
    });
  }
  bindControls() {
    this.settingsDialog=document.querySelector('#settings-dialog');this.keypadDialog=document.querySelector('#keypad-dialog');
    document.querySelector('#settings').addEventListener('click',()=>{this.stopHold();this.settingsDialog.showModal();});
    document.querySelector('#reset').addEventListener('click',()=>{this.stopHold();if(this.state.settings.confirmReset)document.querySelector('#reset-dialog').showModal();else this.reset();});
    document.querySelector('#reset-dialog').addEventListener('close',e=>{if(e.target.returnValue==='reset')this.reset();});
    for(const key of Object.keys(this.state.settings))document.getElementById(key).addEventListener('input',e=>{
      this.state.settings[key]=e.target.type==='checkbox'?e.target.checked:Number(e.target.value);this.applySettings();this.save();
      if(key==='hum' && this.state.settings.hum)this.sound.startHum();
    });
    document.querySelector('#audio-files').addEventListener('change',e=>{
      this.sound.importFiles(Array.from(e.target.files));e.target.value='';
    });
    // iPad requires a user gesture before starting restored background audio.
    document.addEventListener('pointerdown',()=>this.sound.startHum());
    document.addEventListener('keydown',()=>this.sound.startHum());
    const keys=document.querySelector('#keys');
    ['1','2','3','4','5','6','7','8','9','±','0','⌫'].forEach(key=>{const b=document.createElement('button');b.type='button';b.textContent=key;b.setAttribute('aria-label',key==='⌫'?'Backspace':key==='±'?'Toggle negative':key);b.addEventListener('click',()=>this.keyInput(key));keys.append(b);});
    document.querySelector('[data-close]').addEventListener('click',()=>this.keypadDialog.close());
    document.querySelector('#keypad-form').addEventListener('submit',e=>{e.preventDefault();this.confirmLife();});
    document.addEventListener('keydown',e=>{
      if(this.keypadDialog.open){if(/^[0-9]$/.test(e.key)){e.preventDefault();this.keyInput(e.key);}else if(e.key==='Backspace'){e.preventDefault();this.keyInput('⌫');}else if(e.key==='-'){e.preventDefault();this.keyInput('±');}else if(e.key==='Enter'){e.preventDefault();this.confirmLife();}return;}
      if(document.querySelector('dialog[open]')||e.target.matches('input'))return;
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();this.undo();return;}
      const mapping={w:[0,1],s:[0,-1],ArrowUp:[1,1],ArrowDown:[1,-1]},action=mapping[e.key]||mapping[e.key.toLowerCase()];
      if(action){e.preventDefault();this.change(action[0],'life',action[1]);}
    });
    window.addEventListener('blur',()=>this.stopHold());
    document.addEventListener('visibilitychange',()=>{if(document.hidden){this.stopHold();this.save();this.sound.pauseHum();}else this.sound.startHum();});
    document.querySelectorAll('dialog').forEach(dialog=>dialog.addEventListener('click',e=>{if(e.target===dialog){const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close();}}));
  }
  applySettings() {
    const s=this.state.settings;
    this.sound.configure(s);
    document.documentElement.classList.toggle('no-motion',!s.animations);
    document.documentElement.style.setProperty('--intensity',s.intensity/100);
    document.documentElement.style.setProperty('--scanlines',s.scanlines/100);
    for(const key of Object.keys(s)){const el=document.getElementById(key);if(el.type==='checkbox')el.checked=s[key];else el.value=s[key];}
  }
  undo(){this.stopHold();const previous=this.history.pop();if(!previous)return;this.state.players=previous.players;this.render();this.save();document.querySelector('#announcer').textContent='Last change undone.';}
  reset(){this.snapshot();this.state.players=defaults().players;this.render();this.save();document.querySelector('#announcer').textContent='New game. Both players have 40 life.';}
  openKeypad(index){this.stopHold();this.editPlayer=index;this.replaceEntry=true;document.querySelector('#life-input').value=this.state.players[index].life;document.querySelector('#keypad-title').textContent=`${index===0?'Collective':'Tactical'} life total`;this.keypadDialog.style.transform=index===0?'rotate(180deg)':'';this.keypadDialog.showModal();}
  keyInput(key){const input=document.querySelector('#life-input');let value=input.value;
    if(key==='⌫'){value=value.slice(0,-1);this.replaceEntry=false;}
    else if(key==='±'){value=value.startsWith('-')?value.slice(1):'-'+value;this.replaceEntry=false;}
    else{if(this.replaceEntry){value='';this.replaceEntry=false;}if(value.replace('-','').length<4)value=(value==='0'?'':value)+key;}
    input.value=value;
  }
  confirmLife(){const value=Number(document.querySelector('#life-input').value);if(!Number.isInteger(value)||Math.abs(value)>9999)return;this.change(this.editPlayer,'life',value-this.state.players[this.editPlayer].life);this.keypadDialog.close();}
  async setupOffline() {
    const status=document.querySelector('#offline-status');
    window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();this.installPrompt=e;document.querySelector('#install').hidden=false;});
    document.querySelector('#install').addEventListener('click',async()=>{if(this.installPrompt){await this.installPrompt.prompt();this.installPrompt=null;document.querySelector('#install').hidden=true;}});
    window.addEventListener('appinstalled',()=>{document.querySelector('#install').hidden=true;});
    if(!('serviceWorker' in navigator)){status.textContent='Offline caching unavailable';return;}
    try{await navigator.serviceWorker.register('./sw.js');await navigator.serviceWorker.ready;status.textContent='Offline systems ready';}
    catch{status.textContent='Offline setup failed · reload to retry';}
  }
}
window.commanderTable = new CommanderTable();
