(function(){
    /* Chặn chuột phải / kéo thả để lưu ảnh avatar, pet, ngọc (chỉ chặn thao tác thông thường; ảnh vẫn công khai trên web) */
  document.addEventListener('contextmenu',function(e){if(e.target&&e.target.tagName==='IMG')e.preventDefault()});
  document.addEventListener('dragstart',function(e){if(e.target&&e.target.tagName==='IMG')e.preventDefault()});
  /* ================= Cấu hình ================= */
  var MAX_LEVEL = 18;
  var XP_PER_MSG = 10;
  var COOLDOWN_MS = 62000;        
  var AVATAR_DIR = 'avatars/lvl'; 
  var NAME_RE = /^[a-z0-9_]{3,20}$/;       // nhận diện tên đã có (tài khoản cũ có thể dài tới 20 ký tự)
  var NAME_NEW_RE = /^[a-z0-9_]{3,10}$/;   // tên đăng ký mới: tối đa 10 ký tự
  var STT_MAX = 18, STT_GAP_MS = 5000;     // stt tối đa 18 ký tự; sửa stt cách nhau >= 5 giây (khớp rules)
  // Thông báo hệ thống hiện ở phòng chung mỗi khi có người đăng nhập
  var DEL_TEXT = '[Tin nhắn đã bị xóa]';   // phải giống hệt trong firestore.rules
  var MIN_GAP_MS = 2000;       // khoảng cách tối thiểu giữa 2 tin (server chặn dưới 1 giây)
  var SAME_WINDOW_MS = 60000;  // gửi lại đúng tin vừa gửi trong 60 giây sẽ bị chặn
  var RULES_TEXT = 'Nghiêm cấm sử dụng ngôn từ khiêu khích, chia rẽ, tuyên truyền, chống phá Nhà nước CHXHCN Việt Nam. Nghiêm cấm tuyên truyền các nội dung bị Nhà nước cấm, cũng như các nội dung đi ngược với thuần phong mỹ tục!!!';

  function need(lv){return 1000*lv*lv}   
  function calc(total){var l=1,x=total;while(l<MAX_LEVEL&&x>=need(l)){x-=need(l);l++}return {l:l,xp:x}}
  function safeLv(v){v=parseInt(v,10);return v>=1&&v<=MAX_LEVEL?v:1}
  var noop=function(){};
  var $=function(i){return document.getElementById(i)};

  /* ================= Firebase ================= */
  var auth,fs,rtdb,fbErr=null;
  try{
    if(!window.FIREBASE_CONFIG||/^DAN_/.test(String(FIREBASE_CONFIG.apiKey)))throw new Error('Chưa điền firebaseConfig trong file js/firebase-config.js.');
    firebase.initializeApp(FIREBASE_CONFIG);
    auth=firebase.auth();fs=firebase.firestore();rtdb=firebase.database();
  }catch(e){fbErr=e}

  /* ================= Avatar ================= */
  var COLORS=['#8a6d4b','#7b8794','#6a9a73','#6b8fc0','#a97bc0','#c0787b','#d0a24a','#4fb5b0','#e0e0e0','#e8b84a'];
  var ROLE_FILE={admin:'avatars/admin.png',smod:'avatars/smod.png'};
  var ROLE_NAME={admin:'ADMIN',smod:'SMOD'};
  function safeRole(v){return v==='admin'||v==='smod'?v:'user'}
  function placeholder(lv,role){
    var c=role==='admin'?'#c0392b':role==='smod'?'#10f210':COLORS[(lv-1)%COLORS.length];
    var t=role==='admin'?'A':role==='smod'?'S':lv;
    return 'data:image/svg+xml,'+encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' viewBox='2 2 12 12'><rect x='2' y='2' width='12' height='12' fill='"+c+"'/><rect x='2' y='2' width='12' height='3' fill='#fff' fill-opacity='.25'/><text x='8' y='13' font-size='8' font-family='monospace' font-weight='700' text-anchor='middle' fill='#1a1408'>"+t+"</text></svg>");
  }
  function avatar(lv,el,role){
    role=safeRole(role);
    var img=new Image(); img.draggable=false; img.alt=ROLE_NAME[role]||('Level '+lv); img.title=img.alt;
    img.onerror=function(){img.onerror=null;img.src=placeholder(lv,role)};   // thiếu ảnh -> dùng ô màu thay thế
    img.src=ROLE_FILE[role]||(AVATAR_DIR+lv+'.png');
    el.textContent=''; el.appendChild(img);
  }
  function box(lv,role){var s=document.createElement('span');s.className='av';avatar(lv,s,role);return s}
  function tagEl(role){
    if(!ROLE_NAME[role])return null;
    var t=document.createElement('span');t.className='tag '+role;t.textContent=ROLE_NAME[role];return t;
  }

  /* ================= Trạng thái ================= */
  var me={uid:'',n:'',l:1,r:'user',total:0,last:0,lastTxt:'',mutedUntil:0,muteReason:'',lastSend:0,lastSendText:''};
  var others=[],onlineMap={};
  var stat={},stSel=false,stSelT=0;   // stat: uid -> nội dung stt (nghe từ collection statuses)
  var convs={room:[]},cur='room',unread={},mentioned={},roomLive=false,uidCache={};
  var started=false,unsubs=[],sessionId=0,closed={};   // closed: {tên_người: mốc_giờ_đã_tắt_chat_riêng}
  var log=$('log'),usersEl=$('users'),tabs=$('tabs'),ml=$('mlist');

  function time(ts){var d=ts?new Date(ts):new Date();return ('0'+d.getHours()).slice(-2)+':'+('0'+d.getMinutes()).slice(-2)}
  function canDel(x){
    return x.c==='room'&&x.id&&!x.del&&(me.r==='admin'||(me.r==='smod'&&x.u.r==='user'));
  }
  /* ---- Nhắc tên: @tên trong phòng chung ---- */
  var MENT_SRC='(^|[^a-z0-9_])@([a-z0-9_]{3,20})(?![a-z0-9_])';
  function mentionsMe(text){
    var re=new RegExp(MENT_SRC,'gi'),r;
    while((r=re.exec(text)))if(r[2].toLowerCase()===me.n)return true;
    return false;
  }
  function mentionNodes(p,text){
    var re=new RegExp(MENT_SRC,'gi'),last=0,r;
    while((r=re.exec(text))){
      var at=r.index+r[1].length;   // vị trí dấu @
      if(at>last)p.appendChild(document.createTextNode(text.slice(last,at)));
      var sp=document.createElement('span');
      sp.className='ment'+(r[2].toLowerCase()===me.n?' you':'');
      sp.textContent='@'+r[2];p.appendChild(sp);
      last=at+1+r[2].length;
    }
    if(last<text.length)p.appendChild(document.createTextNode(text.slice(last)));
  }
  var baseTitle=document.title,titlePing=false;
  function pingTitle(){if(document.hidden&&!titlePing){titlePing=true;document.title='@ Bạn được nhắc - '+baseTitle}}
  document.addEventListener('visibilitychange',function(){if(!document.hidden&&titlePing){titlePing=false;document.title=baseTitle}});


    /* ---- Trả lời / trích dẫn tin (chỉ phòng chung) ---- */
  var reply=null;
  function snip(t){t=String(t).replace(/\s+/g,' ');return t.length>60?t.slice(0,60)+'…':t}
  function findMsg(id){var l=convs.room||[];for(var i=0;i<l.length;i++)if(l[i].id===id)return l[i];return null}
  function quoteEl(id){
    var q=findMsg(id),b=document.createElement('button');b.type='button';b.className='rq';
    if(!q)b.textContent='↪ trả lời một tin cũ';
    else if(q.del)b.textContent='↪ tin đã bị xóa';
    else b.textContent='↪ '+q.u.n+': '+snip(q.text);
    b.onclick=function(){
      var el=log.querySelector('.m[data-id="'+id+'"]');
      if(!el)return hint('Tin gốc đã trôi khỏi phần đang tải.');
      el.scrollIntoView({block:'center'});el.classList.remove('hl');void el.offsetWidth;el.classList.add('hl');
    };
    return b;
  }
  function setReply(x){
    reply={id:x.id,n:x.u.n};
    $('rqt').textContent='Trả lời '+x.u.n+': '+snip(x.text);$('rqbar').hidden=false;
    var i=$('in');if(x.u.n!==me.n&&i.value.toLowerCase().indexOf('@'+x.u.n)!==0)i.value='@'+x.u.n+' '+i.value;
    i.focus();
  }
  function clearReply(){reply=null;$('rqbar').hidden=true}
  $('rqx').addEventListener('click',clearReply);


  function draw(x){
    var u=x.u;
    var m=document.createElement('div');m.className='m'+(x.mine?' me':'')+(x.del?' del':'')+(x.ping&&!x.del?' ping':'');
    var b=document.createElement('div');b.className='body';
    var n=document.createElement('span');n.className='name';n.textContent=u.n+':';
    var t=document.createElement('span');t.className='t';t.textContent=x.t;
    var p=document.createElement('p');p.className='txt'+(u.n==='Hệ thống'?' sysb':'');
    var tg=tagEl(u.r);if(tg)p.appendChild(tg);
    p.appendChild(n);
    p.appendChild(document.createTextNode(' '));
    if(x.tag){var tt=tagEl(x.tag);if(tt)p.appendChild(tt)}
    if(x.parts){
      x.parts.forEach(function(q){
        if(q.c){var cs=document.createElement('span');cs.style.color=q.c;cs.textContent=q.t;p.appendChild(cs)}
        else p.appendChild(document.createTextNode(q.t));
      });
    }else if(x.c==='room'&&!x.del&&u.n!=='Hệ thống')mentionNodes(p,x.text);
    else p.appendChild(document.createTextNode(x.del&&x.by?x.text+' (bởi '+x.by+')':x.text));
    p.appendChild(t);
        if(x.rq&&!x.del)b.appendChild(quoteEl(x.rq));
    b.appendChild(p);
    if(x.id)m.dataset.id=x.id;
    m.appendChild(box(u.l,u.r));if(u.p)m.appendChild(petBox(u.p,u.pl));m.appendChild(b);
        if(x.c==='room'&&x.id&&!x.del&&u.n!=='Hệ thống'){
      var rb=document.createElement('button');rb.type='button';rb.className='rbtn';rb.textContent='↩';
      rb.title='Trả lời';rb.setAttribute('aria-label','Trả lời '+u.n);rb.onclick=function(){setReply(x)};
      m.appendChild(rb);
    }
    if(canDel(x)){
      var d=document.createElement('button');d.type='button';d.className='delmsg';d.textContent='×';
      d.title='Xóa tin nhắn';d.setAttribute('aria-label','Xóa tin nhắn của '+u.n);
      d.onclick=function(){delMsg(x)};
      m.appendChild(d);
    }
    log.appendChild(m);
    log.scrollTop=log.scrollHeight;
  }
  function redraw(){
    var top=log.scrollTop;
    log.textContent='';(convs[cur]||[]).forEach(function(x){draw(x)});
    log.scrollTop=top;
  }
  function add(u,text,mine,c,ts,meta){
    c=c||'room';
    var list=(convs[c]=convs[c]||[]);
    if(meta&&meta.id&&list.some(function(x){return x.id===meta.id}))return;
    var x={u:u,text:text,mine:mine,t:time(ts),c:c,id:meta&&meta.id,del:!!(meta&&meta.del),by:(meta&&meta.by)||'',tag:(meta&&meta.tag)||'',parts:(meta&&meta.parts)||null,rq:(meta&&meta.rq)||''};
    list.push(x);
    x.ping=c==='room'&&!mine&&u.n!=='Hệ thống'&&!x.del&&mentionsMe(text);
    if(x.ping&&roomLive){if(c!==cur)mentioned[c]=true;pingTitle()}
    if(c===cur)draw(x);else{unread[c]=(unread[c]||0)+1;renderTabs()}
  }
  function updateMsg(c,id,d){
    var list=convs[c]||[];
    for(var i=0;i<list.length;i++)if(list[i].id===id){
      if(d.del&&!list[i].del){list[i].del=true;list[i].text=String(d.text);list[i].by=d.delBy?String(d.delBy):'';if(c===cur)redraw()}
      return;
    }
  }
  function removeMsg(c,id){
    if(!convs[c])return;
    convs[c]=convs[c].filter(function(x){return x.id!==id});
    if(c===cur)redraw();
  }
  var PET_COLOR={angel:'#ff6fb5',imp:'#ff3b30'};   // Angel hồng, Imp đỏ
  function annShow(id,d){
    var n=String(d.n),t=String(d.type);
    if(!NAME_RE.test(n)||!PET_COLOR[t])return;
    add({n:'Hệ thống',l:me.l},n+' vừa đập box ra '+GEM_TYPES[t].n+'!',false,'room',undefined,
      {id:'ann_'+id,parts:[{t:n+' vừa đập box ra '},{t:GEM_TYPES[t].n,c:PET_COLOR[t]},{t:'!'}]});
  }
  function sys(text,c){add({n:'Hệ thống',l:me.l},text,false,c||cur)}
  var hintTimer=0;
  function hint(t){
    var h=$('hint');h.textContent=t;
    clearTimeout(hintTimer);hintTimer=setTimeout(function(){h.textContent=''},4500);
    return false;
  }

  /* ---- Tab chat riêng ---- */
  function renderTabs(){
    tabs.textContent='';
    Object.keys(convs).forEach(function(c){
      var w=document.createElement('span');w.className='tabw'+(c===cur?' on':'');
      var b=document.createElement('button');b.type='button';b.textContent=c==='room'?'Phòng chung':c;
      if(unread[c]){var d=document.createElement('span');d.className='dot'+(mentioned[c]?' ping':'');d.textContent=(mentioned[c]?'@ ':'')+unread[c];b.appendChild(d)}
      b.onclick=function(){go(c)};w.appendChild(b);
      if(c!=='room'){var x=document.createElement('button');x.type='button';x.className='x';x.textContent='×';x.setAttribute('aria-label','Đóng chat với '+c);x.onclick=function(){closeDm(c)};w.appendChild(x)}
      tabs.appendChild(w);
    });
  }
  function go(c){
    cur=c;unread[c]=0;mentioned[c]=false;mClose();clearReply();log.textContent='';$('tradeb').hidden=(c==='room');
    convs[c].forEach(function(x){draw(x)});
    renderTabs();
    var i=$('in');
        i.placeholder=c==='room'?'Nhập tin nhắn...':'Nhắn riêng cho '+c+'...';i.focus();
    trEval();
  }
  // Ghi nhớ các chat riêng đã tắt (lưu theo tài khoản, đăng nhập máy nào cũng áp dụng)
  function saveClosed(){
    var o={};
    Object.keys(closed).sort(function(a,b){return closed[b]-closed[a]}).slice(0,50).forEach(function(k){o[k]=closed[k]});
    closed=o;
    if(me.uid)fs.doc('prefs/'+me.uid).set({closedDms:closed}).catch(function(err){console.error(err)});
  }
  function closeDm(c){
    delete convs[c];delete unread[c];
    closed[c]=Date.now();saveClosed();
    if(cur===c)go('room');else renderTabs();
  }
  function openDm(u){if(!convs[u.n])convs[u.n]=[];go(u.n)}

  /* ---- Danh sách người online + thanh XP ---- */
  /* ---------- Trạng thái (stt) ---------- */
  function cleanStt(t){return String(t==null?'':t).replace(/\s+/g,' ').trim().slice(0,STT_MAX)}
  function svgIcon(d){
    var ns='http://www.w3.org/2000/svg',v=document.createElementNS(ns,'svg'),p=document.createElementNS(ns,'path');
    v.setAttribute('viewBox','0 0 24 24');v.setAttribute('width','14');v.setAttribute('height','14');v.setAttribute('aria-hidden','true');
    p.setAttribute('d',d);p.setAttribute('fill','currentColor');v.appendChild(p);return v;
  }
  var ICON_PEN='M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z';
  var ICON_DEL='M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z';
  function sttBtn(icon,label,fn){
    var b=document.createElement('button');b.type='button';b.className='sti';b.title=label;b.setAttribute('aria-label',label);
    b.appendChild(svgIcon(icon));
    b.onclick=function(e){e.stopPropagation();fn()};
    b.onkeydown=function(e){e.stopPropagation()};
    return b;
  }
  function sttCount(){$('stc').textContent=$('sti').value.length+'/'+STT_MAX}
  function openStt(){
    $('sti').value=stat[me.uid]||'';sttCount();$('stm').textContent='';
    $('st').hidden=false;$('sti').focus();$('sti').select();
  }
  function delStt(uid,name){
    fs.doc('statuses/'+uid).delete().then(function(){
      hint(uid===me.uid?'Đã xóa stt của bạn.':'Đã xóa stt của '+name+'.');
    }).catch(function(err){console.error(err);hint('Không xóa được stt.')});
  }
  $('sti').addEventListener('input',sttCount);
  $('stx').addEventListener('click',function(){$('st').hidden=true});
  $('stf').addEventListener('submit',function(e){
    e.preventDefault();
    var v=cleanStt($('sti').value),m=$('stm');
    if(!v)return void(m.textContent='Nhập nội dung stt (tối đa '+STT_MAX+' ký tự).');
    if(Date.now()-(me.lastStt||0)<STT_GAP_MS)return void(m.textContent='Bạn sửa stt hơi nhanh, đợi vài giây rồi thử lại.');
    $('sts').disabled=true;
    fs.doc('statuses/'+me.uid).set({n:me.n,text:v,t:firebase.firestore.FieldValue.serverTimestamp()}).then(function(){
      me.lastStt=Date.now();$('st').hidden=true;hint('Đã cập nhật stt.');
    }).catch(function(err){
      console.error(err);
      m.textContent=err&&err.code==='permission-denied'?'Không lưu được stt (đang bị mute/ban hoặc sửa quá nhanh).':'Không lưu được stt, thử lại sau.';
    }).then(function(){$('sts').disabled=false});
  });

  function renderUsers(){
    usersEl.textContent='';
    [me].concat(others).forEach(function(u){
      var li=document.createElement('li');
      var s=document.createElement('span');s.textContent=u.n;
      var col=document.createElement('div');col.className='nm';col.appendChild(s);
      var tx=u.uid?(stat[u.uid]||''):'';
      if(tx){var st=document.createElement('small');st.className='stt';st.textContent=tx;st.title=tx;col.appendChild(st)}
      li.appendChild(box(u.l,u.r));if(u.p)li.appendChild(petBox(u.p,u===me?me.plv:u.pl));li.appendChild(col);var tg=tagEl(u.r);if(tg)li.appendChild(tg);
      // Nút bút / thùng rác: người dùng thấy ở tên MÌNH; admin thấy thùng rác ở tên người khác đang có stt
      var acts=[];
      if(u===me){
        acts.push(sttBtn(ICON_PEN,'Viết stt',openStt));
        if(tx)acts.push(sttBtn(ICON_DEL,'Xóa stt của bạn',function(){delStt(me.uid,me.n)}));
      }else if(me.r==='admin'&&tx&&u.uid){
        acts.push(sttBtn(ICON_DEL,'Xóa stt của '+u.n,function(){delStt(u.uid,u.n)}));
      }
      if(acts.length){var w=document.createElement('div');w.className='stact';acts.forEach(function(b){w.appendChild(b)});li.appendChild(w)}
      usersEl.appendChild(li);
      if(u===me){
        // Trên điện thoại không có "rê chuột": bấm vào tên mình để hiện / ẩn nút bút và thùng rác
        li.className='mine'+(stSel?' sel':'');li.tabIndex=0;
        var tgl=function(){stSel=!stSel;clearTimeout(stSelT);if(stSel)stSelT=setTimeout(function(){stSel=false;renderUsers()},6000);renderUsers()};
        li.onclick=tgl;li.onkeydown=function(e){if(e.key==='Enter')tgl()};
      }else{li.className='dm';li.title='Nhắn riêng';li.tabIndex=0;li.onclick=function(){openDm(u)};li.onkeydown=function(e){if(e.key==='Enter')openDm(u)}}
    });
    $('count').textContent=(others.length+1)+' người đang online';
    if(!ml.hidden)mScan();   // danh sách người online đổi thì gợi ý cũng cập nhật
  }
  function renderMe(pop){
    var c=calc(me.total);me.l=c.l;
    var meAv=$('meAv');avatar(me.l,meAv,me.r);
    var mp=$('mePet');mp.textContent='';mp.hidden=!me.p;if(me.p)mp.appendChild(petImg(me.p,me.plv));
    if(pop){meAv.classList.remove('pop');void meAv.offsetWidth;meAv.classList.add('pop')}
    $('meName').textContent=me.n;
    var bar=$('bar'),xp=$('xp');
    if(me.l>=MAX_LEVEL){bar.style.width='100%';xp.textContent='Level '+me.l+' (tối đa)';return}
    var n=need(me.l);bar.style.width=Math.min(100,c.xp/n*100)+'%';
    xp.textContent='Level '+me.l+' · '+c.xp+'/'+n+' XP';
  }

  /* ================= Presence (ai đang online) – RTDB + Firestore online/{uid} ================= */
  function me2p(){return {n:me.n,l:me.l,r:me.r,p:me.p||'',pl:me.plv||0}}
  function presence(p){
    if(!rtdb||!me.uid)return Promise.resolve();
    var r=rtdb.ref('presence/'+me.uid);
    if(!p)return r.remove().catch(noop);
    fs.doc('online/'+me.uid).set(p).catch(noop);
    r.onDisconnect().remove().catch(noop);
    return r.set(true).catch(noop);
  }

  /* ================= Tính điểm =================
     Tổng XP lưu ở Firestore (accounts/{uid}.total). Rules phía server chỉ cho
     cộng đúng +10 mỗi lần và cách nhau >= 15 giây, nên không tự sửa số được. */
  function resync(){
    fs.doc('accounts/'+me.uid).get().then(function(s){
      if(!s.exists)return;
      me.total=s.data().total||0;renderMe(false);renderUsers();presence(me2p());
    }).catch(noop);
  }
    var GEM_MOD = 50, GEM_MIN_LV = 3, gemTried = 0;
        function claimGem(ts,type){
    var FV=firebase.firestore.FieldValue,f=type==='soul'?{soul:FV.increment(1),sAt:ts}:{bless:FV.increment(1),bAt:ts};
    fs.doc('inv/'+me.uid).update(f)
      .then(function(){ sys('Bạn nhặt được '+GEM_TYPES[type].n+'!','room') })
      .catch(function(e){ console.error('GEM claim lỗi:', e.code, type) });
  }


  /* ================= XP khi ở trong phòng (treo) =================
     Mỗi 10 phút ghi 1 nhịp lastIdle (giờ server). Nhịp trúng (mili giây % 100 < 25) thì nhận +10 XP.
     Các hằng số phải khớp firestore.rules. */
  var IDLE_GAP_MS=600000,IDLE_MOD=100,IDLE_HIT=25,IDLE_XP=10,IDLE_XEN=0.25;
  var idleLast=0,idleTried=0,idleBusy=false,idleBack=0;
   // Khoảng cách giữa 2 nhịp treo (ms). Phải khớp idleGap() trong firestore.rules: gắn zkm thì 600 - 40*cấp giây.
  function idleGap(){return (me.p==='zkm'&&me.peff>0)?(600-40*me.peff)*1000:IDLE_GAP_MS}  
  function idleTick(){
    if(!started||!me.uid||idleBusy||me.l>=MAX_LEVEL)return;
    var now=Date.now();
    if(now<idleBack||now-idleLast<idleGap()+15000)return;
    idleBusy=true;
    fs.doc('accounts/'+me.uid).update({lastIdle:firebase.firestore.FieldValue.serverTimestamp()})
      .catch(function(e){idleBack=Date.now()+120000;console.error('idle nhịp lỗi:',e&&e.code)})
      .then(function(){idleBusy=false});
  }
  function xpPop(n,xen){
    var host=document.querySelector('.chat');if(!host)return;
        var e=document.createElement('div');e.className='xpop';e.textContent='+'+n+' XP'+(xen?' · +'+fmtXen(xen)+' Xen':'');
    e.style.marginLeft=(Math.round(Math.random()*40)-20)+'px';   // lệch nhẹ để các lần liên tiếp không chồng khít
    host.appendChild(e);
    setTimeout(function(){if(e.parentNode)e.parentNode.removeChild(e)},2000);
  }

  function claimIdle(ts){
        fs.doc('accounts/'+me.uid).update({total:firebase.firestore.FieldValue.increment(IDLE_XP),xen:firebase.firestore.FieldValue.increment(IDLE_XEN),idleAt:ts})
      .then(function(){
        var before=me.l;me.total+=IDLE_XP;
        var up=calc(me.total).l>before;
        renderMe(up);if(up){renderUsers();presence(me2p())}
        xpPop(IDLE_XP,IDLE_XEN);
      })
      .catch(function(e){console.error('idle XP lỗi:',e&&e.code)});
  }





    /* ================= Kho đồ ================= */
    var GEM_TYPES={
    bless:{n:'Ngọc ước nguyện',c:'#4fb5b0',img:'avatars/bless.png'},
    soul:{n:'Ngọc Tâm Linh',c:'#a97bc0',img:'avatars/soul.png'},
    angel:{n:'Pet Angel',c:'#e8e0b0',ch:'A',img:'avatars/pet_angel.png',pet:true},
    imp:{n:'Pet Imp',c:'#c0392b',ch:'I',img:'avatars/pet_imp.png',pet:true},
    zkm:{n:'Pet Zakumi',c:'#d0a24a',ch:'Z',img:'avatars/pet_zkm.png',pet:true}
  };
  var GEM_ORDER=['bless','soul','angel','imp'],INV_SLOTS=16,gemCount={},invSel='';
  var invLayout=[],invMove=false,gemsLoaded=false;   // invLayout: ô i đang chứa món nào (null = ô trống)
  
  function gemIcon(c){
    return 'data:image/svg+xml,'+encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><polygon points='8,1 14,6 8,15 2,6' fill='"+c+"'/><polygon points='8,1 14,6 8,6' fill='#fff' fill-opacity='.35'/><polygon points='2,6 8,6 8,15' fill='#000' fill-opacity='.2'/></svg>");
  }
  function gemImg(t){
    var im=new Image();im.draggable=false;im.alt=t.n;
    im.onerror=function(){im.onerror=null;im.src=t.pet?petIcon(t):gemIcon(t.c)};   // thiếu ảnh -> dùng ô màu / viên ngọc SVG
    im.src=t.img;return im;
  }

  // Danh sách ô trong kho: 2 loại ngọc, rồi pet gộp theo (loại + cấp), xếp Angel trước Imp, cấp cao trước
  function invItems(){
    var items=[];
    ['bless','soul'].forEach(function(k){items.push({key:k,type:k,n:gemCount[k]||0,gem:true})});
    var grp={},order={angel:0,imp:1};
    Object.keys(petDocs||{}).forEach(function(id){
      var d=petDocs[id],k=d.t+':'+d.lv;
      if(!grp[k])grp[k]={key:k,type:d.t,lv:d.lv,ids:[],n:0};
      grp[k].ids.push(id);grp[k].n++;
    });
    Object.keys(grp).map(function(k){return grp[k]}).sort(function(a,b){
      return ((order[a.type]||0)-(order[b.type]||0))||(b.lv-a.lv);
    }).forEach(function(g){g.ids.sort();items.push(g)});
    return items;
  }
  function selItem(){
    var r=null;invItems().forEach(function(it){if(it.key===invSel&&it.n>0)r=it});
    return r;
  }
  function slotPetId(it){return petId&&it.ids.indexOf(petId)>=0?petId:it.ids[0]}   // con được dùng khi gắn / nâng cấp
  /* ---- Bố cục ô: ô nào cũng như nhau, món mới tự vào ô trống đầu tiên, người chơi tự đổi chỗ ---- */
  function layoutKey(){return 'invLayout:'+me.uid}
  function loadLayout(){
    invLayout=[];
    try{var a=JSON.parse(localStorage.getItem(layoutKey())||'[]');if(Array.isArray(a))invLayout=a.slice(0,INV_SLOTS)}catch(e){}
    for(var i=0;i<INV_SLOTS;i++)invLayout[i]=typeof invLayout[i]==='string'&&invLayout[i]?invLayout[i]:null;
  }
  function saveLayout(){if(!me.uid)return;try{localStorage.setItem(layoutKey(),JSON.stringify(invLayout))}catch(e){}}
  function syncLayout(items){
    var before=JSON.stringify(invLayout),have={};
    items.forEach(function(it){have[it.key]=1});
    for(var i=0;i<INV_SLOTS;i++)if(invLayout[i]===undefined)invLayout[i]=null;
    if(petsLoaded&&gemsLoaded){   // chỉ xóa món đã hết sau khi dữ liệu tải xong, tránh xóa nhầm bố cục đã lưu
      for(var k=0;k<INV_SLOTS;k++)if(invLayout[k]&&!have[invLayout[k]])invLayout[k]=null;
    }
    items.forEach(function(it){
      if(invLayout.indexOf(it.key)>=0)return;
      var f=invLayout.indexOf(null);if(f>=0)invLayout[f]=it.key;
    });
    if(JSON.stringify(invLayout)!==before)saveLayout();
  }
  function clickSlot(i){
    var key=invLayout[i]||'';
    if(invMove){
      var from=invLayout.indexOf(invSel);
      invMove=false;
      if(from>=0&&from!==i){
        var t=invLayout[i];invLayout[i]=invLayout[from];invLayout[from]=t;saveLayout();
        invSel=invLayout[i];
      }
      renderInv();return;
    }
    invSel=key||('empty:'+i);renderInv();
  }
  function renderInv(){
    var g=$('invgrid');g.textContent='';
    var items=invItems().filter(function(it){return it.n>0}),byKey={};
    syncLayout(items);
    items.forEach(function(it){byKey[it.key]=it});
    var sel=byKey[invSel]||null;
    if(!sel&&invSel.indexOf('empty:')!==0){invSel='';invMove=false}
    for(var i=0;i<INV_SLOTS;i++){
      var it=invLayout[i]?byKey[invLayout[i]]:null,s=document.createElement('button');s.type='button';s.className='slot';
      if(it){
        var t=GEM_TYPES[it.type],label=it.gem?t.n:t.n+' cấp '+it.lv;
        s.className+=' has'+(invSel===it.key?' sel':'');
        s.appendChild(it.gem?gemImg(t):petImg(it.type,it.lv));
        var b=document.createElement('b');b.textContent=it.n;s.appendChild(b);
        s.title=label+' ×'+it.n;s.setAttribute('aria-label',label+', số lượng '+it.n);
      }else{
        if(invSel==='empty:'+i)s.className+=' sel';
        s.setAttribute('aria-label','Ô trống');
      }
      (function(n){s.onclick=function(){clickSlot(n)}})(i);
      g.appendChild(s);
    }
    var d=$('invd'),eq=sel&&!sel.gem&&sel.ids.indexOf(petId)>=0;
    if(invMove&&sel)d.textContent='Bấm vào ô muốn chuyển tới (ô trống thì dời, ô có đồ thì đổi chỗ). Bấm lại ô này để hủy.';
    else if(sel){
      var T=GEM_TYPES[sel.type];
      d.textContent=sel.gem?T.n+' ×'+sel.n:T.n+' cấp '+sel.lv+' ×'+sel.n+' · '+petDesc(sel.type,sel.lv)+(eq?' · đang gắn':'');
    }else d.textContent='Bấm vào một ô để xem chi tiết.';
    var u=$('invuse');u.hidden=!(sel&&!sel.gem);u.textContent=eq?'Gỡ pet':'Gắn pet';
    var mv=$('invmv');mv.hidden=!sel;mv.textContent=invMove?'Hủy di chuyển':'Di chuyển';
    renderUp();if(trCur)trRender();
  }
  $('invmv').addEventListener('click',function(){if(selItem()){invMove=!invMove;renderInv()}});
  $('invb').addEventListener('click',function(){invSel='';invMove=false;renderInv();$('inv').hidden=false});
  $('invx').addEventListener('click',function(){$('inv').hidden=true});

    /* ================= Pet + Xen ================= */
    var XEN_PER_XP=0.25,BOX_COST=100,boxBusy=false,petDocs={},petId='';
  var lastBoxTs=null,petsLoaded=false,boxTried=0,boxWait=false,boxTimer=0;
  function petOf(ms){var r=ms%100;return r<8?'angel':r<10?'imp':r<12?'zkm':''}   
  function petBonus(t,lv){if(!t)return 0;lv=lv||1;return t==='imp'?5+2*lv:t==='angel'?lv:0}  
  function petDesc(t,lv){return t==='imp'?'+'+(5+2*lv)+' XP mỗi lần':t==='angel'?'+'+(10*lv)+'% XP mỗi lần (+'+lv+' XP)':''}
  function safePet(v){return GEM_TYPES[v]&&GEM_TYPES[v].pet?v:''}
  function safePl(v){v=parseInt(v,10);return v>=1&&v<=9?v:1}
  function fmtXen(x){return x.toFixed(2).replace('.',',')}
  function petIcon(t){
    return 'data:image/svg+xml,'+encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' viewBox='2 2 12 12'><rect x='2' y='2' width='12' height='12' fill='"+t.c+"'/><rect x='2' y='2' width='12' height='3' fill='#fff' fill-opacity='.25'/><text x='8' y='13' font-size='8' font-family='monospace' font-weight='700' text-anchor='middle' fill='#1a1408'>"+t.ch+"</text></svg>");
  }
   function petImg(k,lv){
    var T=GEM_TYPES[k],im=new Image();im.draggable=false;lv=parseInt(lv,10)||1;im.alt=T.n;im.title=T.n+(lv>1?' (cấp '+lv+')':'');
    if(lv>=8)im.className='pg'+Math.min(lv,9);   // hiệu ứng ánh sáng cho pet cấp 8, 9 (CSS .pg8, .pg9)
    im.onerror=function(){if(im.src.indexOf(T.img)<0){im.src=T.img;return}im.onerror=null;im.src=petIcon(T)};
    im.src=(lv>1?'avatars/pet_'+k+'_'+lv+'.png':T.img);return im;
  }
  function petBox(k,lv){var s=document.createElement('span');s.className='av';s.appendChild(petImg(k,lv));return s}   // cùng class .av nên cùng kích thước khung với avatar
  function bestId(t){var id='',b=0;Object.keys(petDocs).forEach(function(k){if(petDocs[k].t===t&&petDocs[k].lv>b){b=petDocs[k].lv;id=k}});return id}
  function bestLv(t){var id=bestId(t);return id?petDocs[id].lv:1}
  function syncPet(){
    var d=petId&&petDocs[petId]?petDocs[petId]:null,t=d?d.t:'',lv=d?d.lv:0;me.peff=d?d.eff:0;
    if(t===(me.p||'')&&lv===(me.plv||0))return;
    me.p=t;me.plv=lv;renderMe(false);renderUsers();presence(me2p());renderInv();
  }
  function renderXen(){
    var x=me.xen||0;
    $('xenl').textContent='Xen: '+fmtXen(x);
    $('boxb').disabled=boxBusy||x<BOX_COST;if(trCur)trRender();
  }
  $('invuse').addEventListener('click',function(){
    var it=selItem();if(!it||it.gem||!me.uid)return;
    var id=it.ids.indexOf(petId)>=0?'':slotPetId(it);
    fs.doc('accounts/'+me.uid).update({pet:id}).catch(function(err){console.error(err);$('boxm').textContent='Không gắn được pet.'});
  });
  function boxDone(){boxBusy=false;boxWait=false;clearTimeout(boxTimer);renderXen()}
  // Báo cả phòng khi có người đập ra pet (id thông báo = id pet nên mỗi pet chỉ báo 1 lần)
  function announcePet(id,t){
    fs.doc('announce/'+id).set({n:me.n,type:t,t:firebase.firestore.FieldValue.serverTimestamp()})
      .catch(function(err){console.error('announce lỗi:',err&&err.code)});
  }
  // Tính kết quả box từ lastBox mà SERVER đã xác nhận (cũng chạy khi đăng nhập để nhận lại pet của lần đập gần nhất)
  function settleBox(){
    if(!petsLoaded||!lastBoxTs||!me.uid)return;
    var ms=Math.floor(lastBoxTs.toMillis());
    if(ms<=0||ms===boxTried)return;
    boxTried=ms;
    var t=petOf(ms),wait=boxWait;
    if(!t){
      if(wait)$('boxm').textContent='Tiếc quá, không có pet trong box này. Thử lại nhé!';
      boxDone();return;
    }
    var id=me.uid+'_'+ms;
    if(petDocs[id]){boxDone();return}   // lần đập này đã có pet rồi
    fs.doc('pets/'+id).set({uid:me.uid,type:t,x:lastBoxTs,lv:1}).then(function(){
      $('boxm').textContent=(wait?'Bạn đập ra ':'Đã nhận lại pet từ lần đập box trước: ')+GEM_TYPES[t].n+'!';
      announcePet(id,t);
    }).catch(function(err){
      console.error(err);if(!(err&&err.code==='permission-denied'))boxTried=0;   // pet của lần đập này có thể đã đem giao dịch đi rồi, không thử lại mãi
      if(wait)$('boxm').textContent='Trúng pet nhưng chưa tạo được. Tải lại trang để thử lại.';
    }).then(boxDone);
  }
  $('boxb').addEventListener('click',function(){
    if(boxBusy||!me.uid)return;
    if((me.xen||0)<BOX_COST){$('boxm').textContent='Không đủ Xen (cần '+BOX_COST+').';return}
    boxBusy=true;boxWait=true;renderXen();$('boxm').textContent='Đang đập box...';
    clearTimeout(boxTimer);
    boxTimer=setTimeout(function(){
      if(boxBusy){$('boxm').textContent='Chưa nhận được kết quả box. Tải lại trang để nhận lại nếu trúng.';boxDone()}
    },20000);
    fs.doc('accounts/'+me.uid).update({xen:firebase.firestore.FieldValue.increment(-BOX_COST),lastBox:firebase.firestore.FieldValue.serverTimestamp()})
      .catch(function(err){console.error(err);$('boxm').textContent='Không đập được (thiếu Xen hoặc bấm quá nhanh).';boxDone()});
  });

  /* ================= Nâng cấp pet Angel ================= */
  var UP={2:{b:2,s:0,p:40},3:{b:3,s:0,p:35},4:{b:4,s:0,p:30},5:{b:5,s:0,p:25},6:{b:6,s:0,p:20},7:{b:7,s:1,p:15},8:{b:8,s:2,p:10},9:{b:9,s:3,p:6}};   // Angel: phải giống nhánh Angel của upRate (+ costB/costS) trong rules
  var UPI={2:{b:2,s:0,p:30},3:{b:3,s:0,p:25},4:{b:4,s:0,p:20},5:{b:5,s:0,p:15},6:{b:6,s:0,p:12},7:{b:7,s:1,p:8},8:{b:8,s:2,p:5},9:{b:9,s:3,p:3}};   // Imp: phải giống nhánh 'imp' của upRate (+ costB/costS) trong rules
  function upTab(t){return t==='imp'||t==='zkm'?UPI:UP}
  var upBusy=false,upRes={};
  function upFail(lv){return lv}   // thất bại không rớt cấp, chỉ mất nguyên liệu
  function effLv(x){
    var lv=parseInt(x.lv,10)||1;
    if((String(x.type)!=='angel'&&String(x.type)!=='imp'&&String(x.type)!=='zkm')||!x.upAt||!x.upAt.toMillis)return lv;
    if(x.upDone&&x.upDone.toMillis&&x.upDone.toMillis()===x.upAt.toMillis())return lv;
    var c=upTab(String(x.type))[lv+1];if(!c)return lv;
    return Math.floor(x.upAt.toMillis())%100<c.p?lv+1:upFail(lv);
  }
  function renderUp(){
    var u=$('invup'),i=$('upinfo'),it=selItem();
    if(!it||(it.type!=='angel'&&it.type!=='imp'&&it.type!=='zkm')){u.hidden=true;i.textContent='';return}
    var lv=it.lv;
    if(lv>=9){u.hidden=true;i.textContent=GEM_TYPES[it.type].n+' đã đạt cấp tối đa (9).';return}
    var c=upTab(it.type)[lv+1];
    u.hidden=false;u.textContent='Nâng cấp lên cấp '+(lv+1);
    u.disabled=upBusy||(gemCount.bless||0)<c.b||(gemCount.soul||0)<c.s;
    i.textContent='Cần '+c.b+' bless'+(c.s?' + '+c.s+' soul':'')+' · thành công '+c.p+'% · thất bại giữ nguyên cấp '+upFail(lv)+' (vẫn mất nguyên liệu)';
  }
  $('invup').addEventListener('click',function(){
    if(upBusy||!me.uid)return;
    var it=selItem();if(!it||(it.type!=='angel'&&it.type!=='imp'&&it.type!=='zkm'))return;
    var id=slotPetId(it),lv=it.lv,c=upTab(it.type)[lv+1];if(!c)return;
    if((gemCount.bless||0)<c.b||(gemCount.soul||0)<c.s){$('boxm').textContent='Không đủ ngọc để nâng cấp.';return}
    var FV=firebase.firestore.FieldValue,bt=fs.batch();
    upBusy=true;renderUp();$('boxm').textContent='Đang nâng cấp...';
    var invUp={bless:FV.increment(-c.b),upPet:id};if(c.s>0)invUp.soul=FV.increment(-c.s);bt.update(fs.doc('inv/'+me.uid),invUp);
    bt.update(fs.doc('pets/'+id),{upAt:FV.serverTimestamp()});
    bt.commit().then(function(){
      setTimeout(function(){if(upBusy){upBusy=false;renderUp()}},15000);   // phòng khi chưa nhận được kết quả
    }).catch(function(err){
      console.error(err);$('boxm').textContent='Không nâng cấp được (thiếu ngọc hoặc bấm quá nhanh).';upBusy=false;renderUp();
    });
  });
  // Bước 2: chốt kết quả (cũng tự chạy lại nếu lần trước trả ngọc xong mà chưa chốt kịp)
  function resolveUp(id,x){
    if(upRes[id])return;
    var from=parseInt(x.lv,10)||1,c=upTab(String(x.type))[from+1];if(!c)return;
    upRes[id]=1;
    var win=Math.floor(x.upAt.toMillis())%100<c.p,to=win?from+1:upFail(from);
    fs.doc('pets/'+id).update({lv:to,upDone:x.upAt}).then(function(){
      $('boxm').textContent=win?'Thành công! '+GEM_TYPES[String(x.type)].n+' lên cấp '+to+'.':(to===from?'Thất bại, pet giữ nguyên cấp '+to+'.':'Thất bại, pet xuống cấp '+to+'.');
      if(win)sys(GEM_TYPES[String(x.type)].n+' của bạn đã lên cấp '+to+'!','room');
    }).catch(function(err){console.error(err);$('boxm').textContent='Không chốt được kết quả nâng cấp. Đăng nhập lại để chốt lại.'})
    .then(function(){upRes[id]=0;upBusy=false;renderUp()});
  }

  function award(text){
    var now=Date.now(),t=text.trim().toLowerCase();
    var ok=t.length>=3&&t!==me.lastTxt&&now-me.last>=COOLDOWN_MS&&me.l<MAX_LEVEL;
    me.lastTxt=t;
    if(!ok)return null;
    me.last=now;
    var gain=XP_PER_MSG+petBonus(me.p,me.peff||me.plv);var before=me.l;me.total+=gain;
    xpPop(gain);
    var up=calc(me.total).l>before;
    renderMe(up);
    if(up)renderUsers();   
    return {up:up,gain:gain};
  }

  /* ================= Giao dịch (cả hai bên khóa -> tự chuyển đồ, miễn phí, không giới hạn số lần) =================
     Mỗi cặp người có 1 document trades/{uidA}_{uidB}. Các hằng số phải khớp firestore.rules. */
  var TR_MIN_LV=3,TR_INVITE_MS=120000,TR_LIFE_MS=900000,TR_N=4,TR_MAX_PET=2;   // TR_MAX_PET phải khớp trPets trong rules
  var trDocs={},trCur='',trGone={},trInvId='',trLast={},trPend={},trTried={},trBusy=false,trNote={};
  function trTs(d,k){return d[k]&&d[k].toMillis?d[k].toMillis():0}
  function trAge(d,k){var t=trTs(d,k);return t?Date.now()-t:0}   // chưa có giờ server (đang ghi) thì coi như vừa xong
  function trKey(id,d){return id+'@'+(d?trTs(d,'c'):0)}
  function trEmpty(){var r=[];for(var i=0;i<TR_N;i++)r.push({k:''});return r}
  function trSv(){return firebase.firestore.FieldValue.serverTimestamp()}
  function trSide(d){return d.ua===me.uid?'a':'b'}
  function trSl(d,k){var a=Array.isArray(d['s'+k])?d['s'+k]:[],r=[];for(var i=0;i<TR_N;i++)r.push(a[i]&&typeof a[i]==='object'?a[i]:{k:''});return r}
  function trMsg(t,ok){var e=$('trm');e.textContent=t||'';e.className='amsg'+(ok?' ok':'')}
  function trCancelDoc(id){fs.doc('trades/'+id).update({st:'cancel',u:trSv()}).catch(noop)}

  function trClose(msg){
    if(trCur)trGone[trKey(trCur,trDocs[trCur])]=1;
    trCur='';$('trade').hidden=true;trMsg('');
    if(msg)hint(msg);
  }
  function trEval(){
    if(!me.uid)return;
    var now=Object.keys(trDocs);
    if(trCur){
      var d=trDocs[trCur];
      if(d&&d.st==='done'){var pn=String(d.ua===me.uid?d.nb:d.na);trClose('Giao dịch với '+pn+' hoàn tất!');sys('Giao dịch với '+pn+' đã hoàn tất.','room');return}
      if(!d||d.st==='cancel'){trClose('Giao dịch đã bị hủy.');return}
      if((d.st==='open'&&trAge(d,'u')>TR_LIFE_MS)||(d.st==='invite'&&trAge(d,'u')>TR_INVITE_MS)){trCancelDoc(trCur);trClose('Giao dịch đã hết hạn.');return}
      // đang bận: từ chối lời mời khác
      now.forEach(function(id){
        var x=trDocs[id];
        if(id!==trCur&&x.ub===me.uid&&x.st==='invite'&&trAge(x,'u')<TR_INVITE_MS&&!trGone[trKey(id,x)]){trGone[trKey(id,x)]=1;trCancelDoc(id)}
      });
      trRender();trTryExec(trCur);return;
    }
    var inv='',invD=null;
    now.forEach(function(id){
      var x=trDocs[id];if(trGone[trKey(id,x)])return;
      if(!trCur&&x.st==='open'&&trAge(x,'u')<TR_LIFE_MS)trCur=id;   // mở lại phiên đang dở (sau khi tải lại trang)
      else if(x.ub===me.uid&&x.st==='invite'&&trAge(x,'u')<TR_INVITE_MS&&(!invD||trTs(x,'u')>trTs(invD,'u'))){inv=id;invD=x}
    });
    if(trCur){trInvId='';$('tinv').hidden=true;trRender();trTryExec(trCur);return}
        if(invD&&NAME_RE.test(String(invD.na))){
      var ipn=String(invD.na),ik=trKey(inv,invD);
      if(!trNote[ik]){   // mỗi lời mời chỉ báo 1 lần: mở tab + chấm đỏ như có tin nhắn tới
        trNote[ik]=1;
        if(!convs[ipn])convs[ipn]=[];
        if(cur!==ipn)unread[ipn]=(unread[ipn]||0)+1;
        renderTabs();
      }
      if(cur===ipn){trInvId=inv;$('tinvt').textContent=ipn+' mời bạn giao dịch.';$('tinv').hidden=false}
      else{trInvId='';$('tinv').hidden=true}   // đang ở tab khác thì chưa hiện bảng
    }else{trInvId='';$('tinv').hidden=true}
  }

  function trSlotEl(x,fn){
    var b=document.createElement('button');b.type='button';b.className='slot';
    var im=null,label='';
    if(x&&(x.k==='bless'||x.k==='soul')){im=gemImg(GEM_TYPES[x.k]);label=GEM_TYPES[x.k].n}
    else if(x&&x.k==='pet'){var t=safePet(x.t)||'angel',lv=safePl(x.lv);im=petImg(t,lv);label=GEM_TYPES[t].n+' cấp '+lv}
    if(im){
      if(fn)b.className+=' has';
      b.appendChild(im);b.title=label;b.setAttribute('aria-label',label);
    }else b.setAttribute('aria-label','Ô trống');
    if(fn)b.onclick=fn;
    return b;
  }
  function trPickBtn(im,n,label,fn){
    var b=document.createElement('button');b.type='button';b.className='slot has';
    b.appendChild(im);var c=document.createElement('b');c.textContent=n;b.appendChild(c);
    b.title=label;b.setAttribute('aria-label',label+', còn '+n);b.onclick=fn;return b;
  }
  function trPick(d,s,locked){
    var box=$('trpick');box.textContent='';
    if(locked)return;
    var used={bless:0,soul:0,ids:{}};
    trSl(d,s).forEach(function(x){if(x.k==='bless')used.bless++;else if(x.k==='soul')used.soul++;else if(x.k==='pet')used.ids[x.id]=1});
    invItems().forEach(function(it){
      if(it.gem){
        var n=(gemCount[it.type]||0)-used[it.type];
        if(n>0)box.appendChild(trPickBtn(gemImg(GEM_TYPES[it.type]),n,GEM_TYPES[it.type].n,function(){trAdd({k:it.type})}));
      }else{
        var free=it.ids.filter(function(id){return id!==petId&&!used.ids[id]});
        if(free.length)box.appendChild(trPickBtn(petImg(it.type,it.lv),free.length,GEM_TYPES[it.type].n+' cấp '+it.lv,function(){trAdd({k:'pet',id:free[0],t:it.type,lv:it.lv})}));
      }
    });
    if(!box.firstChild){var p=document.createElement('p');p.className='invd';p.textContent='Không còn đồ nào để đặt (pet đang gắn không giao dịch được).';box.style.display='block';box.appendChild(p)}
    else box.style.display='';
  }
  function trRender(){
    var d=trDocs[trCur];if(!d)return;
    var s=trSide(d),o=s==='a'?'b':'a',peer=String(s==='a'?d.nb:d.na);
    var myOk=!!d['o'+s],opOk=!!d['o'+o],open=d.st==='open',locked=myOk;
    var pv=trLast[trCur];
    if(pv&&open&&d.rev>pv.rev&&pv.lk&&!myOk&&!opOk)trMsg('Bảng vừa được thay đổi nên khóa của cả hai bên đã bị hủy. Hãy xem lại rồi khóa lại.');
    trLast[trCur]={rev:d.rev,lk:myOk||opOk};
    $('trade').hidden=false;
    $('trt').textContent='Giao dịch với '+peer;
    $('trbd').hidden=!open;
    var st=$('trs');
    if(!open)st.textContent='Đang chờ '+peer+' đồng ý...';
    else if(myOk&&opOk)st.textContent='Cả hai đã khóa. Đang thực hiện giao dịch...';
    else if(myOk)st.textContent='Bạn đã khóa. Đang chờ '+peer+' khóa. Nếu '+peer+' đổi đồ thì khóa của cả hai sẽ bị hủy.';
    else if(opOk)st.textContent=peer+' đã khóa. Xem kỹ đồ của '+peer+', đúng thì bấm Khóa. Nếu bạn đổi đồ thì khóa của '+peer+' bị hủy.';
    else st.textContent='Đặt đồ vào các ô, xem đồ của '+peer+', đúng thì bấm Khóa. Cả hai cùng khóa thì giao dịch được thực hiện ngay.';
    var ok=$('trok');ok.hidden=!open;ok.textContent=myOk?'Hủy khóa':'Khóa';
    $('trx').textContent='Hủy giao dịch';
    if(!open)return;
    $('trh2').textContent='Của '+peer;
    var my=$('trmy'),op=$('trop'),mine=trSl(d,s),theirs=trSl(d,o);
    my.textContent='';op.textContent='';
    for(var i=0;i<TR_N;i++){
      (function(i){
        my.appendChild(trSlotEl(mine[i],mine[i].k&&!locked?function(){trDel(i)}:null));
        op.appendChild(trSlotEl(theirs[i],null));
      })(i);
    }
    var xi=$('trxin');xi.disabled=locked;
    if(document.activeElement!==xi)xi.value=d['x'+s]||'';
    $('trxl').textContent='Xen (bạn có '+Math.floor(me.xen||0)+')';
    $('trox').textContent=peer+' đặt: '+(parseInt(d['x'+o],10)||0)+' Xen';
    trPick(d,s,locked);
  }

  function trWrite(d,f){
    var s=trSide(d);f['u']=trSv();f['rev']=firebase.firestore.FieldValue.increment(1);
    f['oa']=false;f['ob']=false;   // đổi đồ là hủy khóa của cả hai bên
    trMsg('');
    fs.doc('trades/'+trCur).update(f).catch(function(e){
      console.error('trade edit lỗi:',e&&e.code);
      trMsg('Không đổi được (đồ không hợp lệ, pet đang gắn / đang nâng cấp, hoặc giao dịch đã hết hạn).');
    });
  }
  function trAdd(x){
    var d=trDocs[trCur];if(!d||d.st!=='open'||d['o'+trSide(d)])return;
    var s=trSide(d),sl=JSON.parse(JSON.stringify(trSl(d,s))),i=-1;
    for(var k=0;k<TR_N;k++)if(!sl[k].k){i=k;break}
    if(i<0){trMsg('Hết ô trống.');return}
    if(x.k==='pet'){var pc=0;sl.forEach(function(y){if(y.k==='pet')pc++});if(pc>=TR_MAX_PET){trMsg('Mỗi bên chỉ đặt tối đa '+TR_MAX_PET+' pet.');return}}
    sl[i]=x;var f={};f['s'+s]=sl;trWrite(d,f);
  }
  function trDel(i){
    var d=trDocs[trCur];if(!d||d.st!=='open'||d['o'+trSide(d)])return;
    var s=trSide(d),sl=JSON.parse(JSON.stringify(trSl(d,s)));
    sl[i]={k:''};var f={};f['s'+s]=sl;trWrite(d,f);
  }
  function trXen(){
    var d=trDocs[trCur];if(!d||d.st!=='open')return;
    var s=trSide(d),xi=$('trxin'),v=xi.value.replace(/\D/g,''),n=v?parseInt(v,10):0;
    if(!isFinite(n))n=0;
    n=Math.min(n,Math.floor(me.xen||0));
    xi.value=n||'';
    if(d['o'+s]||n===(parseInt(d['x'+s],10)||0))return;
    var f={};f['x'+s]=n;trWrite(d,f);
  }
  function trToggleOk(){
    var d=trDocs[trCur];if(!d||d.st!=='open')return;
    var s=trSide(d),f={u:trSv()};
    f['o'+s]=!d['o'+s];f['r'+s]=d.rev;
    trMsg('');
    fs.doc('trades/'+trCur).update(f).catch(function(e){
      console.error('trade ok lỗi:',e&&e.code);
      trMsg('Không khóa được (đồ không còn hợp lệ: thiếu ngọc / Xen, pet đang gắn hoặc đang nâng cấp, hoặc bảng vừa thay đổi).');
    });
  }
  function trInvite(){
    if(cur==='room'||trCur||!me.uid)return;
    if(me.l<TR_MIN_LV){hint('Cần từ level '+TR_MIN_LV+' mới giao dịch được.');return}
    var peer=cur;
    getUid(peer).then(function(pu){
      if(trCur)return;
      var id=me.uid+'_'+pu,sv=trSv();
      var d={ua:me.uid,ub:pu,na:me.n,nb:peer,st:'invite',sa:trEmpty(),sb:trEmpty(),xa:0,xb:0,oa:false,ob:false,ra:-1,rb:-1,rev:0,c:sv,u:sv};
      var loc={};Object.keys(d).forEach(function(k){loc[k]=d[k]});loc.c=null;loc.u=null;
      trDocs[id]=loc;trCur=id;trMsg('');trRender();
      return fs.doc('trades/'+id).set(d).catch(function(e){
        console.error('trade mời lỗi:',e&&e.code);
        delete trDocs[id];trCur='';$('trade').hidden=true;
        hint('Chưa mời được: có thể đang có giao dịch với '+peer+', họ chưa đủ level '+TR_MIN_LV+', hoặc bạn vừa mời. Thử lại sau ít giây.');
      });
    }).catch(function(e){console.error(e);hint('Không tìm thấy '+peer+'.')});
  }
  function trAccept(){
    var id=trInvId;if(!id)return;
    trInvId='';$('tinv').hidden=true;trCur=id;trMsg('');trRender();
    fs.doc('trades/'+id).update({st:'open',u:trSv()}).catch(function(e){
      console.error('trade nhận lỗi:',e&&e.code);
      trGone[trKey(id,trDocs[id])]=1;trCur='';$('trade').hidden=true;
      hint('Không nhận lời được (lời mời đã hết hạn hoặc đã bị hủy).');
    });
  }
  function trDecline(){
    var id=trInvId;if(!id)return;
    trGone[trKey(id,trDocs[id])]=1;trInvId='';$('tinv').hidden=true;trCancelDoc(id);
  }
  function trCancel(){
    if(!trCur)return;
    var d=trDocs[trCur];
    if(d&&(d.st==='invite'||d.st==='open'))trCancelDoc(trCur);
    trClose('');
  }
  /* ---- Thực hiện giao dịch: 1 batch duy nhất, rules kiểm tra từng số liệu nên không gian lận được ---- */
  function trReady(d){return !!d&&d.st==='open'&&d.oa===true&&d.ob===true&&d.ra===d.rev&&d.rb===d.rev}
  function trTryExec(id){
    var d=trDocs[id];
    if(!trReady(d)||trPend[id]||trBusy)return;
    var key=id+'@'+d.rev+'@'+trTs(d,'u');
    if(trTried[key])return;
    trTried[key]=1;
    var wait=(d.ua===me.uid)?0:4000;   // bên mời làm ngay; bên kia chờ 4 giây phòng khi bên mời mất mạng
    setTimeout(function(){
      var x=trDocs[id];
      if(!me.uid||!trReady(x)||trPend[id]||trTs(x,'u')!==trTs(d,'u'))return;
      trExec(id,x);
    },wait);
  }
  function trExec(id,d){
    trBusy=true;trMsg('Đang thực hiện giao dịch...',true);
    var FV=firebase.firestore.FieldValue,sv=trSv(),bt=fs.batch();
    var A=trSl(d,'a'),B=trSl(d,'b');
    var cnt=function(l,k){var n=0;l.forEach(function(x){if(x.k===k)n++});return n};
    var xa=parseInt(d.xa,10)||0,xb=parseInt(d.xb,10)||0;
    bt.update(fs.doc('trades/'+id),{st:'done',u:sv});
    [[d.ua,A,B,xa,xb],[d.ub,B,A,xb,xa]].forEach(function(p){   // [uid, đồ mình đưa, đồ mình nhận, Xen đưa, Xen nhận]
      bt.update(fs.doc('inv/'+p[0]),{bless:FV.increment(cnt(p[2],'bless')-cnt(p[1],'bless')),soul:FV.increment(cnt(p[2],'soul')-cnt(p[1],'soul')),trId:id,trAt:sv});
      bt.update(fs.doc('accounts/'+p[0]),{xen:FV.increment(p[4]-p[3]),trId:id,trAt:sv});
    });
    A.forEach(function(x){if(x.k==='pet')bt.update(fs.doc('pets/'+x.id),{uid:d.ub,trId:id,trAt:sv})});
    B.forEach(function(x){if(x.k==='pet')bt.update(fs.doc('pets/'+x.id),{uid:d.ua,trId:id,trAt:sv})});
    bt.commit().catch(function(e){
      console.error('trade exec lỗi:',e&&e.code,e&&e.message);
      trMsg('Không thực hiện được giao dịch (đồ không còn đủ hoặc không còn hợp lệ). Bấm Hủy khóa, kiểm tra lại đồ rồi khóa lại.');
    }).then(function(){trBusy=false});
  }
  function trReset(){trDocs={};trCur='';trGone={};trInvId='';trLast={};trPend={};trTried={};trBusy=false;trNote={};$('trade').hidden=true;$('tinv').hidden=true;$('tradeb').hidden=true}
  $('tradeb').addEventListener('click',trInvite);
  $('tinvy').addEventListener('click',trAccept);
  $('tinvn').addEventListener('click',trDecline);
  $('trok').addEventListener('click',trToggleOk);
  $('trx').addEventListener('click',trCancel);
  $('trxin').addEventListener('change',trXen);
  $('trxin').addEventListener('keydown',function(e){if(e.key==='Enter'){e.preventDefault();this.blur()}});

  /* ================= Gửi / nhận tin nhắn – Firestore ================= */
  function getUid(name){
    if(uidCache[name])return Promise.resolve(uidCache[name]);
    return fs.doc('usernames/'+name).get().then(function(s){
      if(!s.exists)throw new Error('nouser');
      return (uidCache[name]=s.data().uid);
    });
  }
  // Mỗi tin = 1 batch gồm: tin nhắn + bản ghi limits/{uid}. Rules dùng limits để chặn spam
  // (khoảng cách tối thiểu, lặp lại đúng tin vừa gửi) và để kiểm tra mute.
  function writeMsg(col,data,conv,xp){
    var FV=firebase.firestore.FieldValue,ref=fs.collection(col).doc(),b=fs.batch();
    b.set(ref,data);
    b.set(fs.doc('limits/'+me.uid),{lastMsgAt:FV.serverTimestamp(),lastText:data.text,s:mySess});
    if(xp)b.update(fs.doc('accounts/'+me.uid),{total:FV.increment(xp.gain),xen:FV.increment(XEN_PER_XP),lastXp:FV.serverTimestamp()});
    return b.commit().then(function(){if(xp&&xp.up)presence(me2p())}).catch(function(err){
      console.error(err);
      removeMsg(conv,ref.id);
      if(xp){me.last=Date.now();resync()}
      hint(err&&err.code==='permission-denied'?'Tin nhắn bị từ chối (đang bị mute/ban, gửi quá nhanh hoặc lặp lại tin vừa gửi).':'Không gửi được tin nhắn. Thử lại sau.');
    });
  }
  function sendDm(peer,text){
    getUid(peer).then(function(pu){
      return writeMsg('dms',{pu:[me.uid,pu],n:me.n,to:peer,l:me.l,r:me.r,p:me.p||'',pl:me.plv||0,text:text,t:Date.now()},peer);
    }).catch(function(err){console.error(err);hint('Không gửi được tin nhắn riêng cho '+peer+'.')});
  }
  function delMsg(x){
    fs.doc('room_msgs/'+x.id).update({text:DEL_TEXT,del:true,delBy:me.n}).catch(function(err){
      console.error(err);hint('Không xóa được tin nhắn này (SMOD chỉ xóa được tin của thành viên thường).');
    });
  }
  function fromDoc(d,peer,id){
    add({n:String(d.n),l:safeLv(d.l),r:safeRole(d.r),p:safePet(d.p),pl:safePl(d.pl)},String(d.text),d.n===me.n,peer,d.t,{id:id,del:!!d.del,by:d.delBy?String(d.delBy):'',rq:/^[A-Za-z0-9]{20}$/.test(d.rq)?d.rq:''});
  }
  function byT(a,b){return a.t-b.t}
  function pick(s){
    var a=[],m=[];
    s.docChanges().forEach(function(c){
      var o={id:c.doc.id,d:c.doc.data()};
      if(c.type==='added')a.push(o);else if(c.type==='modified')m.push(o);
    });
    a.sort(function(x,y){return x.d.t-y.d.t});
    return {add:a,mod:m};
  }

  function norm(t){return t.trim().toLowerCase().replace(/\s+/g,' ')}
  function canSend(v){
    var now=Date.now();
    if(me.mutedUntil>now)return hint('Bạn đang bị mute '+banWhen(me.mutedUntil)+(me.muteReason?'. Lý do: '+me.muteReason:'')+'.');
    if(now-me.lastSend<MIN_GAP_MS)return hint('Bạn gửi nhanh quá, chậm lại một chút.');
    if(norm(v)===me.lastSendText&&now-me.lastSend<SAME_WINDOW_MS)
      return hint('Tin này giống tin bạn vừa gửi. Hãy nói điều khác hoặc đợi '+Math.ceil((SAME_WINDOW_MS-(now-me.lastSend))/1000)+' giây.');
    return true;
  }

  $('f').addEventListener('submit',function(e){
    e.preventDefault();
    var i=$('in'),v=i.value.trim();
    if(!v)return;
    if(!canSend(v))return;            // bị chặn thì giữ nguyên nội dung trong ô nhập
    i.value='';$('hint').textContent='';
    me.lastSend=Date.now();me.lastSendText=norm(v);
    if(cur!=='room'){sendDm(cur,v);return}
        var dd={n:me.n,l:me.l,r:me.r,p:me.p||'',pl:me.plv||0,text:v,t:Date.now()};
    if(reply)dd.rq=reply.id;
    clearReply();
      var aw=award(v);                       // chỉ tính XP, chưa ghi lên server
    writeMsg('room_msgs',dd,'room',aw);    // tin + limits + XP đi cùng 1 batch
    if(aw&&aw.up)sys('Bạn đã lên level '+me.l+'.','room');
  });

  /* ================= Gợi ý tên khi gõ @ (chỉ phòng chung) ================= */
  var mi=$('in'),mSel=0,mItems=[],mStart=-1;
  mi.setAttribute('role','combobox');mi.setAttribute('aria-autocomplete','list');mi.setAttribute('aria-controls','mlist');mi.setAttribute('aria-expanded','false');
  function mClose(){ml.hidden=true;ml.textContent='';mItems=[];mStart=-1;mi.setAttribute('aria-expanded','false')}
  function mDraw(){
    ml.textContent='';
    mItems.forEach(function(u,i){
      var li=document.createElement('li');li.setAttribute('role','option');li.setAttribute('aria-selected',i===mSel?'true':'false');
      if(i===mSel)li.className='on';
      li.appendChild(box(u.l,u.r));
      var sp=document.createElement('span');sp.textContent=u.n;li.appendChild(sp);
      var tg=tagEl(u.r);if(tg){tg.style.marginLeft='auto';li.appendChild(tg)}
      li.addEventListener('mousedown',function(e){e.preventDefault();mPick(u.n)});   // giữ nguyên focus ô nhập
      ml.appendChild(li);
    });
    ml.hidden=!mItems.length;
    mi.setAttribute('aria-expanded',mItems.length?'true':'false');
  }
  function mScan(){
    if(cur!=='room'){mClose();return}
    var pos=mi.selectionStart;if(pos==null)pos=mi.value.length;
    var m=/(^|\s)@([a-z0-9_]{0,20})$/i.exec(mi.value.slice(0,pos));
    if(!m){mClose();return}
    var q=m[2].toLowerCase();
    mStart=pos-q.length-1;   // vị trí dấu @
    mItems=others.filter(function(u){return u.n.indexOf(q)===0&&u.n!==me.n})
      .sort(function(a,b){return a.n<b.n?-1:(a.n>b.n?1:0)}).slice(0,5);
    if(mSel>=mItems.length)mSel=0;
    mDraw();
  }
  function mPick(name){
    if(mStart<0)return;
    var v=mi.value,pos=mi.selectionStart;if(pos==null)pos=v.length;
    var nv=(v.slice(0,mStart)+'@'+name+' '+v.slice(pos)).slice(0,200),caret=Math.min(nv.length,mStart+name.length+2);
    mi.value=nv;mClose();mi.focus();mi.setSelectionRange(caret,caret);
  }
  mi.addEventListener('input',function(){mSel=0;mScan()});
  mi.addEventListener('click',mScan);
  mi.addEventListener('keyup',function(e){if(e.key==='ArrowLeft'||e.key==='ArrowRight'||e.key==='Home'||e.key==='End')mScan()});
  mi.addEventListener('keydown',function(e){
    if(ml.hidden||!mItems.length)return;
    if(e.key==='ArrowDown'){e.preventDefault();mSel=(mSel+1)%mItems.length;mDraw()}
    else if(e.key==='ArrowUp'){e.preventDefault();mSel=(mSel+mItems.length-1)%mItems.length;mDraw()}
    else if(e.key==='Enter'||e.key==='Tab'){e.preventDefault();mPick(mItems[mSel].n)}
    else if(e.key==='Escape'){e.preventDefault();mClose()}
  });
  mi.addEventListener('blur',function(){setTimeout(mClose,150)});
  $('f').addEventListener('submit',mClose);

  /* ================= Quản trị (chỉ admin) ================= */
  function adminUi(){
    var isA=me.r==='admin',staff=isA||me.r==='smod';
    $('admb').hidden=!staff;$('admb').textContent=isA?'Quản trị':'Kiểm duyệt';
    $('admt').textContent=isA?'Quản trị':'Kiểm duyệt (SMOD)';
    $('admonly').hidden=!isA;
    [].forEach.call(document.querySelectorAll('#mutet .adminopt'),function(o){o.hidden=!isA;o.disabled=!isA});
    if(!staff)$('adm').hidden=true;
  }
  function admMsg(t,ok){var e=$('admm');e.textContent=t;e.className='amsg'+(ok?' ok':'')}
  function admErr(e){
    console.error(e);
    admMsg(e&&e.code==='permission-denied'?'Không có quyền với tài khoản này (admin không bị tác động; SMOD chỉ xử lý thành viên thường, mute tối đa 24 giờ).':((e&&e.message)||'Có lỗi, thử lại sau.'));
  }
  function setRole(name,role){
    if(name===me.n)return Promise.reject(new Error('Không đổi được chức vụ của chính mình.'));
    return getUid(name).then(function(uid){
      return fs.doc('accounts/'+uid).update({role:role});
    },function(){throw new Error('Không tìm thấy tài khoản "'+name+'".')}).then(refreshSmods);
  }
  function refreshSmods(){
    var ul=$('smods');
    return fs.collection('accounts').where('role','==','smod').get().then(function(s){
      ul.textContent='';
      if(s.empty){var li=document.createElement('li');li.className='none';li.textContent='Chưa có SMOD nào.';ul.appendChild(li);return}
      s.forEach(function(d){
        var n=String(d.data().username);
        var li=document.createElement('li');
        var sp=document.createElement('span');sp.textContent=n;
        var b=document.createElement('button');b.type='button';b.className='out';b.textContent='Hạ chức';
        b.onclick=function(){setRole(n,'user').then(function(){admMsg('Đã hạ '+n+' xuống user.',true)}).catch(admErr)};
        li.appendChild(sp);li.appendChild(b);ul.appendChild(li);
      });
    }).catch(function(err){console.error(err)});
  }
  function setBan(name,ms,reason){
    if(name===me.n)return Promise.reject(new Error('Không tự ban chính mình được.'));
    return getUid(name).then(function(uid){
      return fs.doc('accounts/'+uid).update({bannedUntil:firebase.firestore.Timestamp.fromMillis(ms),banReason:reason||''});
    },function(){throw new Error('Không tìm thấy tài khoản "'+name+'".')}).then(refreshBans);
  }
  function refreshBans(){
    var ul=$('bans');
    return fs.collection('accounts').where('bannedUntil','>',firebase.firestore.Timestamp.now()).get().then(function(s){
      ul.textContent='';
      if(s.empty){var li=document.createElement('li');li.className='none';li.textContent='Không có ai bị ban.';ul.appendChild(li);return}
      s.forEach(function(d){
        var a=d.data(),n=String(a.username);
        var li=document.createElement('li');
        var sp=document.createElement('span');sp.textContent=n+' ('+banWhen(banMs(a))+')';
        if(a.banReason)sp.title='Lý do: '+a.banReason;
        var b=document.createElement('button');b.type='button';b.className='out';b.textContent='Gỡ ban';
        b.onclick=function(){setBan(n,0,'').then(function(){admMsg('Đã gỡ ban '+n+'.',true)}).catch(admErr)};
        li.appendChild(sp);li.appendChild(b);ul.appendChild(li);
      });
    }).catch(function(err){console.error(err)});
  }
  $('banf').addEventListener('submit',function(e){
    e.preventDefault();
    var n=$('banu').value.trim(),d=$('band').value;
    if(!NAME_RE.test(n))return admMsg('Nhập đúng tên tài khoản cần ban.');
    var ms=d==='perm'?PERM_AT:Date.now()+parseInt(d,10);
    setBan(n,ms,$('banr').value.trim().slice(0,100)).then(function(){
      admMsg('Đã ban '+n+' '+banWhen(ms)+'.',true);$('banu').value='';$('banr').value='';
    }).catch(admErr);
  });
  function setMute(name,ms,reason){
    if(name===me.n)return Promise.reject(new Error('Không tự mute chính mình được.'));
    return getUid(name).then(function(uid){
      return fs.doc('accounts/'+uid).update({mutedUntil:firebase.firestore.Timestamp.fromMillis(ms),muteReason:reason||''});
    },function(){throw new Error('Không tìm thấy tài khoản "'+name+'".')}).then(refreshMutes);
  }
  function refreshMutes(){
    var ul=$('mutes');
    return fs.collection('accounts').where('mutedUntil','>',firebase.firestore.Timestamp.now()).get().then(function(s){
      ul.textContent='';
      if(s.empty){var li=document.createElement('li');li.className='none';li.textContent='Không có ai bị mute.';ul.appendChild(li);return}
      s.forEach(function(d){
        var a=d.data(),n=String(a.username);
        var li=document.createElement('li');
        var sp=document.createElement('span');sp.textContent=n+' ('+banWhen(tsMs(a.mutedUntil))+')';
        if(a.muteReason)sp.title='Lý do: '+a.muteReason;
        var b=document.createElement('button');b.type='button';b.className='out';b.textContent='Gỡ mute';
        b.onclick=function(){setMute(n,0,'').then(function(){admMsg('Đã gỡ mute '+n+'.',true)}).catch(admErr)};
        li.appendChild(sp);li.appendChild(b);ul.appendChild(li);
      });
    }).catch(function(err){console.error(err)});
  }
  $('mutef').addEventListener('submit',function(e){
    e.preventDefault();
    var n=$('muteu').value.trim(),d=$('mutet').value;
    if(!NAME_RE.test(n))return admMsg('Nhập đúng tên tài khoản cần mute.');
    if(d==='perm'&&me.r!=='admin')return admMsg('SMOD chỉ mute tối đa 24 giờ.');
    var ms=d==='perm'?PERM_AT:Date.now()+parseInt(d,10);
    setMute(n,ms,$('muter').value.trim().slice(0,100)).then(function(){
      admMsg('Đã mute '+n+' '+banWhen(ms)+'.',true);$('muteu').value='';$('muter').value='';
    }).catch(admErr);
  });
  $('warnf').addEventListener('submit',function(e){
    e.preventDefault();
    var n=$('warnu').value.trim(),r=$('warnr').value.trim().slice(0,100);
    if(!NAME_RE.test(n))return admMsg('Nhập đúng tên tài khoản cần cảnh báo.');
    if(!r)return admMsg('Nhập lý do cảnh báo.');
    if(n===me.n)return admMsg('Không tự cảnh báo chính mình được.');
    getUid(n).then(function(uid){
    return fs.collection('warnings').add({to:uid,by:me.n,r:me.r,reason:r,t:Date.now()});
    },function(){throw new Error('Không tìm thấy tài khoản "'+n+'".')}).then(function(){
      admMsg('Đã gửi cảnh báo cho '+n+'.',true);$('warnu').value='';$('warnr').value='';
    }).catch(admErr);
  });
    var pendingW=[];
  $('warnx').addEventListener('click',function(){$('warn').hidden=true;pendingW.splice(0).forEach(function(id){fs.doc('warnings/'+id).delete().catch(noop)})});
  $('admb').addEventListener('click',function(){
    $('adm').hidden=false;admMsg('');refreshMutes();
    if(me.r==='admin'){refreshSmods();refreshBans();$('admu').focus()}else $('muteu').focus();
  });
  $('admx').addEventListener('click',function(){$('adm').hidden=true});
  $('admf').addEventListener('submit',function(e){
    e.preventDefault();
    var n=$('admu').value.trim();
    if(!NAME_RE.test(n))return admMsg('Nhập đúng tên tài khoản (chữ thường, số, dấu _).');
    setRole(n,'smod').then(function(){admMsg('Đã thăng '+n+' lên SMOD.',true);$('admu').value=''}).catch(admErr);
  });

  function startRoom(r){
    if(started)return;started=true;
    me.uid=r.uid;me.n=r.username;me.r=safeRole(r.role);me.total=r.total||0;me.l=calc(me.total).l;me.last=0;me.lastTxt='';
    renderUsers();renderMe(false);renderTabs();adminUi();
    sys(RULES_TEXT,'room');

    // 0) Theo dõi hồ sơ của mình: admin đổi chức vụ thì cập nhật ngay
    unsubs.push(fs.doc('accounts/'+me.uid).onSnapshot(function(s){
      if(!s.exists)return;
      var a=s.data();
      if(isBanned(a)){kick(a);return}
      if(mySess&&a.sess&&a.sess!==mySess){kickSess();return}   // nơi khác vừa đăng nhập cùng tài khoản
      if(!s.metadata.hasPendingWrites&&a.lastXp&&a.lastXp.toMillis){
        me.last=Math.max(me.last,a.lastXp.toMillis());
        var lx=Math.floor(a.lastXp.toMillis());
                if(lx>0&&lx!==gemTried&&calc(a.total||0).l>=GEM_MIN_LV){
          if(lx%GEM_MOD<1){gemTried=lx;claimGem(a.lastXp,'bless')}
          else if(lx%250===1){gemTried=lx;claimGem(a.lastXp,'soul')}
        }
      }
            if(!s.metadata.hasPendingWrites&&a.lastIdle&&a.lastIdle.toMillis){
        var li=Math.floor(a.lastIdle.toMillis());idleLast=a.lastIdle.toMillis();
        var idleDone=a.idleAt&&a.idleAt.toMillis&&Math.floor(a.idleAt.toMillis())===li;
        if(li>0&&li!==idleTried&&!idleDone&&li%IDLE_MOD<IDLE_HIT&&me.l<MAX_LEVEL){idleTried=li;claimIdle(a.lastIdle)}
      }
      me.xen=a.xen||0;petId=a.pet?String(a.pet):'';syncPet();renderXen();
      if(!s.metadata.hasPendingWrites&&a.lastBox&&a.lastBox.toMillis){lastBoxTs=a.lastBox;settleBox()}
      var wasMuted=me.mutedUntil>Date.now();
      me.mutedUntil=tsMs(a.mutedUntil);me.muteReason=a.muteReason?String(a.muteReason):'';
      var nowMuted=me.mutedUntil>Date.now();
      if(nowMuted&&!wasMuted)sys('Bạn bị mute '+banWhen(me.mutedUntil)+(me.muteReason?'. Lý do: '+me.muteReason:'.')+' Bạn không gửi được tin nhắn trong thời gian này.','room');
      else if(!nowMuted&&wasMuted)sys('Bạn đã được gỡ mute.','room');
      var rr=safeRole(a.role);
      if(rr===me.r)return;
      me.r=rr;renderMe(false);renderUsers();adminUi();presence(me2p());redraw();
      sys(rr==='user'?'Bạn không còn chức vụ đặc biệt.':'Bạn được cấp chức vụ '+ROLE_NAME[rr]+'.','room');
    },function(err){console.error(err)}));

    // 0b) Đếm ngọc trong kho
    gemTried=0;lastBoxTs=null;petsLoaded=false;boxTried=0;boxWait=false;gemsLoaded=false;invMove=false;loadLayout();
        unsubs.push(fs.doc('inv/'+me.uid).onSnapshot(function(s){
      if(!s.exists){fs.doc('inv/'+me.uid).set({bless:0,soul:0}).catch(noop);return}
      var d=s.data();gemCount.bless=d.bless||0;gemCount.soul=d.soul||0;gemsLoaded=true;renderInv();
    },noop));
    unsubs.push(fs.collection('pets').where('uid','==',me.uid).onSnapshot(function(q){
    petDocs={};gemCount.angel=0;gemCount.imp=0;
    q.forEach(function(d){var x=d.data(),t=String(x.type);petDocs[d.id]={t:t,lv:parseInt(x.lv,10)||1,eff:effLv(x)};gemCount[t]=(gemCount[t]||0)+1;if((t==='angel'||t==='imp'||t==='zkm')&&x.upAt&&!d.metadata.hasPendingWrites&&(!x.upDone||x.upDone.toMillis()!==x.upAt.toMillis()))resolveUp(d.id,x)});
    petsLoaded=true;syncPet();renderInv();settleBox();
  },noop));
    // 0c) Giao dịch: lời mời + phiên đang mở (mình là bên mời hoặc bên được mời)
    trReset();
    ['ua','ub'].forEach(function(k){
      unsubs.push(fs.collection('trades').where(k,'==',me.uid).onSnapshot(function(q){
        q.docChanges().forEach(function(c){if(c.type==='removed'){delete trDocs[c.doc.id];delete trPend[c.doc.id]}else{trDocs[c.doc.id]=c.doc.data();trPend[c.doc.id]=c.doc.metadata.hasPendingWrites}});
        trEval();
      },function(err){console.error('trades:',err&&err.code)}));
    });
    var trT=setInterval(trEval,5000);unsubs.push(function(){clearInterval(trT)});
        idleLast=0;idleTried=0;idleBusy=false;idleBack=0;var idleT=setInterval(idleTick,30000);unsubs.push(function(){clearInterval(idleT)});


    // 1) Presence (RTDB báo online + Firestore online/{uid} chứa thông tin đã kiểm duyệt)
    var connRef=rtdb.ref('.info/connected');
    var onConn=function(s){if(s.val()===true)presence(me2p())};
    connRef.on('value',onConn);unsubs.push(function(){connRef.off('value',onConn)});
    var pRef=rtdb.ref('presence');
    var known=null,ann={},onlineIds={};   // known: ai đã online ở lần trước (null = lần đầu, không báo)
    function rebuildPeers(){
      var seen={};others=[];
      Object.keys(onlineIds).forEach(function(k){
        var p=onlineMap[k];
        if(k===me.uid||!p||!NAME_RE.test(String(p.n))||seen[p.n])return;
        seen[p.n]=1;others.push({uid:k,n:p.n,l:safeLv(p.l),r:safeRole(p.r),p:safePet(p.p),pl:safePl(p.pl)});
      });
      var now={};
      others.forEach(function(u){
        now[u.n]=1;
        // Admin/SMOD vừa vào phòng thì báo cho mọi người (tối đa 1 lần/phút mỗi người, tránh báo lặp khi rớt mạng)
        if(known&&!known[u.n]&&ROLE_NAME[u.r]&&Date.now()-(ann[u.n]||0)>60000){
          ann[u.n]=Date.now();add({n:'Hệ thống',l:me.l},'đã đăng nhập.',false,'room',undefined,{tag:u.r});
        }
      });
      known=now;
      renderUsers();
    }
    unsubs.push(fs.collection('online').onSnapshot(function(s){
      s.docChanges().forEach(function(c){
        if(c.type==='removed')delete onlineMap[c.doc.id];
        else onlineMap[c.doc.id]=c.doc.data();
      });
      rebuildPeers();
    },function(err){console.error('online:',err&&err.code)}));
    var onPeers=function(s){
      onlineIds=s.val()||{};
      rebuildPeers();
    };
    pRef.on('value',onPeers,function(err){console.error(err)});
    unsubs.push(function(){pRef.off('value',onPeers)});

    // Trạng thái (stt) của mọi người: cập nhật tức thì vào danh sách online
    unsubs.push(fs.collection('statuses').onSnapshot(function(s){
      s.docChanges().forEach(function(c){
        if(c.type==='removed'){delete stat[c.doc.id];return}
        var v=cleanStt((c.doc.data()||{}).text);
        if(v)stat[c.doc.id]=v;else delete stat[c.doc.id];
      });
      renderUsers();
    },function(err){console.error('statuses:',err&&err.code)}));

    // 2) Tin nhắn phòng chung
    var f2=true;roomLive=false;
    unsubs.push(fs.collection('room_msgs').orderBy('t','desc').limit(60).onSnapshot(function(s){
      var ch=pick(s);
      ch.add.forEach(function(x){fromDoc(x.d,'room',x.id)});
      ch.mod.forEach(function(x){updateMsg('room',x.id,x.d)});
      if(!s.metadata.fromCache)roomLive=true;   // từ đây trở đi mới là tin mới (lần tải đầu là tin cũ, không báo @)
    },function(err){console.error(err);sys('Không tải được tin nhắn ('+err.code+'). Kiểm tra Firestore Rules.','room')}));

    // 3) Tin nhắn riêng
    var sid=++sessionId;
    fs.doc('prefs/'+me.uid).get().then(function(s){
      closed=(s.exists&&s.data().closedDms)||{};
    },function(err){console.error(err);closed={}}).then(function(){
    if(!started||sid!==sessionId)return;   // đã thoát trong lúc đang nạp
    unsubs.push(fs.collection('dms').where('pu','array-contains',me.uid).onSnapshot(function(s){
      var ch=pick(s);
      ch.add.forEach(function(x){
        var d=x.d,p=d.n===me.n?d.to:d.n;
        if(d.t<=(closed[p]||0))return;   // cuộc trò chuyện này đã được tắt, chỉ tin MỚI hơn mới mở lại
        if(!convs[p])convs[p]=[];
        fromDoc(d,p,x.id);
      });
      if(f2){f2=false;unread={};mentioned={}}
      renderTabs();
    },function(err){console.error(err)}));
    });

    
    // Thông báo pet: chỉ hiện thông báo MỚI từ lúc mình vào phòng (bỏ qua lần tải đầu)
    var annFirst=true;
    unsubs.push(fs.collection('announce').orderBy('t','desc').limit(5).onSnapshot(function(s){
      if(annFirst){if(!s.metadata.fromCache)annFirst=false;return}
      s.docChanges().forEach(function(c){if(c.type==='added')annShow(c.doc.id,c.doc.data())});
    },function(err){console.error(err)}));

    var seenKey='warnSeen:'+me.uid;
    function getSeen(){try{return parseInt(localStorage.getItem(seenKey),10)||0}catch(e){return 0}}
    function setSeen(v){try{localStorage.setItem(seenKey,String(v))}catch(e){}}
    unsubs.push(fs.collection('warnings').where('to','==',me.uid).onSnapshot(function(s){
      var seen=getSeen(),max=seen,list=[];
      s.docChanges().forEach(function(c){
        if(c.type!=='added')return;
        var d=c.doc.data();d.id=c.doc.id;if(d.t>seen)list.push(d);
      });
      list.sort(byT).forEach(function(d){
      var rl=safeRole(d.r),w=$('warnt'),tg=tagEl(rl);
        add({n:'Hệ thống',l:me.l},(tg?'':String(d.by)+' ')+'cảnh báo bạn: '+String(d.reason),false,'room',undefined,{tag:rl});
        w.textContent='Cảnh báo từ ';w.appendChild(tg||document.createTextNode(String(d.by)));w.appendChild(document.createTextNode(': '+String(d.reason)));
        $('warn').hidden=false;pendingW.push(d.id);
        if(d.t>max)max=d.t;
      });
      if(max>seen)setSeen(max);
    },function(err){console.error(err)}));
  }
  function stopRoom(){
    unsubs.forEach(function(f){try{f()}catch(e){}});unsubs=[];started=false;
    var p=presence(null);
    me={uid:'',n:'',l:1,r:'user',total:0,last:0,lastTxt:'',mutedUntil:0,muteReason:'',lastSend:0,lastSendText:''};others=[];onlineMap={};
    log.textContent='';convs={room:[]};cur='room';unread={};mentioned={};roomLive=false;mClose();clearReply();uidCache={};closed={};stat={};stSel=false;$('st').hidden=true;$('warn').hidden=true;$('hint').textContent='';$('pw').hidden=true;pwClear();renderUsers();adminUi();
    $('in').placeholder='Nhập tin nhắn...';trReset();
    $('gems').textContent='';gemCount={};invSel='';invMove=false;gemsLoaded=false;petsLoaded=false;invLayout=[];$('inv').hidden=true;renderInv();petDocs={};petId='';boxBusy=false;$('boxm').textContent='';
    rmLeave();
    return p;
  }

  /* ================= Đổi mật khẩu ================= */
  var pwBusy=false;
  function pwMsg(t,ok){var e=$('pwm');e.textContent=t;e.className='amsg'+(ok?' ok':'')}
  function pwClear(){['pw0','pw1','pw2'].forEach(function(i){$(i).value=''})}
  $('pwb').addEventListener('click',function(){pwClear();pwMsg('');$('pw').hidden=false;$('pw0').focus()});
  $('pwx').addEventListener('click',function(){pwClear();$('pw').hidden=true});
  $('pwf').addEventListener('submit',function(e){
    e.preventDefault();
    if(pwBusy)return;
    var u=auth&&auth.currentUser,p0=$('pw0').value,p1=$('pw1').value,p2=$('pw2').value;
    if(!u||!u.email)return pwMsg('Chưa đăng nhập. Hãy đăng nhập lại.');
    if(!p0)return pwMsg('Nhập mật khẩu hiện tại.');
    if(p1.length<6)return pwMsg('Mật khẩu mới cần ít nhất 6 ký tự.');
    if(p1!==p2)return pwMsg('Hai mật khẩu mới chưa giống nhau.');
    if(p1===p0)return pwMsg('Mật khẩu mới phải khác mật khẩu hiện tại.');
    pwBusy=true;$('pws').disabled=true;
    // Xác thực lại bằng mật khẩu hiện tại rồi mới đổi (chống người khác đổi khi mượn máy đang đăng nhập)
    u.reauthenticateWithCredential(firebase.auth.EmailAuthProvider.credential(u.email,p0))
      .then(function(){return u.updatePassword(p1)})
      .then(function(){pwClear();pwMsg('Đã đổi mật khẩu. Lần đăng nhập sau hãy dùng mật khẩu mới.',true)})
      .catch(function(err){
        var c=err&&err.code;
        pwMsg(c==='auth/invalid-credential'||c==='auth/wrong-password'||c==='auth/invalid-login-credentials'?'Mật khẩu hiện tại không đúng.':errMsg(err));
      })
      .then(function(){pwBusy=false;$('pws').disabled=false});
  });

  /* ================= Đăng nhập / đăng ký – Firebase Auth ================= */
  var ERR={
    'auth/invalid-credential':'Sai email hoặc mật khẩu.',
    'auth/invalid-login-credentials':'Sai email hoặc mật khẩu.',
    'auth/user-not-found':'Sai email hoặc mật khẩu.',
    'auth/wrong-password':'Sai email hoặc mật khẩu.',
    'auth/email-already-in-use':'Email này đã được đăng ký.',
    'auth/weak-password':'Mật khẩu quá yếu (tối thiểu 6 ký tự).',
    'auth/invalid-email':'Email chưa đúng định dạng.',
    'auth/too-many-requests':'Thử quá nhiều lần, đợi một lúc rồi thử lại.',
    'auth/network-request-failed':'Lỗi mạng, kiểm tra kết nối.',
    'auth/unauthorized-domain':'Tên miền web chưa được thêm vào Firebase → Authentication → Settings → Authorized domains.',
    'auth/operation-not-allowed':'Chưa bật Email/Password trong Firebase Authentication.'
  };
  function errMsg(e){return (e&&ERR[e.code])||(e&&e.message)||'Có lỗi xảy ra, thử lại sau.'}

  var PERM_AT=Date.UTC(2100,0,1);
  function tsMs(t){return t&&t.toMillis?t.toMillis():0}
  function banMs(a){return a?tsMs(a.bannedUntil):0}
  function isBanned(a){return banMs(a)>Date.now()}
  function fmtDate(ms){
    var d=new Date(ms);function z(n){return ('0'+n).slice(-2)}
    return z(d.getDate())+'/'+z(d.getMonth()+1)+'/'+d.getFullYear()+' '+z(d.getHours())+':'+z(d.getMinutes());
  }
  function banWhen(ms){return ms>=Date.UTC(2090,0,1)?'vĩnh viễn':'đến '+fmtDate(ms)}
  function banText(a){return 'Tài khoản đã bị khóa '+banWhen(banMs(a))+(a.banReason?'. Lý do: '+a.banReason:'.')}
  function kick(a){
    var t=banText(a),p=stopRoom();
    $('room').hidden=true;$('auth').hidden=false;$('ap').value='';$('ap2').value='';
    show('login');msg(t);
    p.then(function(){return auth.signOut()}).catch(noop);
  }

  function loadAccount(user){
    return fs.doc('accounts/'+user.uid).get().then(function(s){
      if(!s.exists)throw new Error('Tài khoản chưa có hồ sơ trong phòng. Hãy đăng ký lại bằng email khác.');
      var a=s.data();
      if(isBanned(a))return auth.signOut().catch(noop).then(function(){throw new Error(banText(a))});
      return {uid:user.uid,username:a.username,total:a.total||0,role:a.role||'user'};
    });
  }
  var api={
    login:function(e,p){
      return auth.signInWithEmailAndPassword(e,p).then(function(c){return loadAccount(c.user)});
    },
    register:function(u,e,p){
      return fs.doc('usernames/'+u).get().then(function(s){
        if(s.exists)throw new Error('Tên tài khoản đã có người dùng.');
        return auth.createUserWithEmailAndPassword(e,p);
      }).then(function(c){
        var user=c.user,b=fs.batch();
        b.set(fs.doc('usernames/'+u),{uid:user.uid});
        b.set(fs.doc('accounts/'+user.uid),{username:u,total:0,lastXp:firebase.firestore.Timestamp.fromMillis(0)});
        return b.commit().then(function(){
          return {uid:user.uid,username:u,total:0};
        },function(err){
          console.error(err);
          return user.delete().catch(noop).then(function(){throw new Error('Không tạo được hồ sơ (tên có thể vừa bị người khác lấy, hoặc Firestore Rules chưa đúng).')});
        });
      });
    },
    forgot:function(e){
      return auth.sendPasswordResetEmail(e).catch(function(err){if(!err||err.code!=='auth/user-not-found')throw err});
    }
  };

  var V={
    login:{t:'Đăng nhập',s:'Xóm không ngủ, chuyện không cũ.',b:'Đăng nhập',l:[['register','Đăng ký'],['forgot','Quên mật khẩu?']]},
    register:{t:'Đăng ký',s:'Tạo tài khoản một lần, lần sau chỉ cần đăng nhập.',b:'Tạo tài khoản',l:[['login','Đã có tài khoản? Đăng nhập']]},
    forgot:{t:'Quên mật khẩu',s:'Nhập email đã đăng ký, mình sẽ gửi liên kết đặt lại mật khẩu.',b:'Gửi liên kết',l:[['login','Quay lại đăng nhập']]}
  };
  /* ---- Ghi nhớ email đăng nhập ---- */
  var RM_KEY='savedLogin';
  function rmGet(){try{return localStorage.getItem(RM_KEY)||''}catch(e){return ''}}
  function rmSet(v){try{if(v)localStorage.setItem(RM_KEY,v);else localStorage.removeItem(RM_KEY)}catch(e){}}
  function rmLeave(){if(!$('rm').checked){rmSet('');$('ae').value='';$('au').value=''}}
  (function(){var s=rmGet();if(s){$('ae').value=s;$('rm').checked=true}})();
  $('rm').addEventListener('change',function(){if(!this.checked)rmSet('')});

  var view='login',busy=false,l1=$('l1'),l2=$('l2'),am=$('am');
  function msg(t,ok){am.textContent=t;am.className='amsg'+(ok?' ok':'')}
  function show(v){
    view=v;var d=V[v];
    $('rmw').hidden=(v!=='login');
    $('at').textContent=d.t;$('as').textContent=d.s;$('ab').textContent=d.b;
    document.querySelectorAll('#af .fld').forEach(function(l){l.hidden=l.getAttribute('data-v').split(' ').indexOf(v)<0});
    [l1,l2].forEach(function(b,i){var x=d.l[i];b.hidden=!x;if(x){b.textContent=x[1];b.setAttribute('data-go',x[0])}});
    $('ae').autocomplete=v==='register'?'email':'username';
    $('ap').autocomplete=v==='register'?'new-password':'current-password';
    msg('');
  }
  document.querySelector('.links').addEventListener('click',function(e){var g=e.target.getAttribute&&e.target.getAttribute('data-go');if(g)show(g)});

  /* ---- Mỗi tài khoản chỉ có 1 phiên: đăng nhập mới thì phiên cũ bị thoát ---- */
  var mySess='';
  function newSess(){
    try{var a=new Uint8Array(12);crypto.getRandomValues(a);return Array.prototype.map.call(a,function(b){return ('0'+b.toString(16)).slice(-2)}).join('')}
    catch(e){return Date.now().toString(36)+Math.random().toString(36).slice(2,12)}
  }
  function kickSess(){
    var p=stopRoom();
    $('room').hidden=true;$('auth').hidden=false;$('ap').value='';$('ap2').value='';
    show('login');msg('Tài khoản này vừa được đăng nhập ở nơi khác nên phiên này đã bị thoát.');
    p.then(function(){return auth.signOut()}).catch(noop);
  }
  function enter(r){
    mySess=newSess();
    var upd=fs.doc('accounts/'+r.uid).update({sess:mySess});
    var limit=new Promise(function(_,rej){setTimeout(function(){rej({code:'timeout'})},10000)});
    return Promise.race([upd,limit]).then(function(){
      $('auth').hidden=true;$('room').hidden=false;
      startRoom(r);
      $('in').focus();
    },function(err){
      // Không ghi được mã phiên thì không cho vào, để không bao giờ có 2 nơi cùng đăng nhập 1 tài khoản
      console.error(err);mySess='';
      $('auth').hidden=false;$('room').hidden=true;show('login');
      msg(err&&err.code==='timeout'?'Không kết nối được máy chủ, thử lại sau.':'Không ghi được phiên đăng nhập (kiểm tra Firestore Rules cho trường sess).');
      return auth.signOut().catch(noop);
    });
  }

  $('af').addEventListener('submit',function(e){
    e.preventDefault();if(busy||!tabOk)return;
    if(fbErr)return msg(fbErr.message||'Firebase chưa sẵn sàng.');
    var u=$('au').value.trim(),em=$('ae').value.trim(),p=$('ap').value,p2=$('ap2').value,job;
    var okMail=/^\S+@\S+\.\S+$/.test(em);
    if(view==='login'){
      if(!okMail)return msg('Nhập email đã đăng ký.');
      if(!p)return msg('Nhập mật khẩu.');
      job=api.login(em,p).then(function(r){rmSet($('rm').checked?em:'');return r}).then(enter);
    }else if(view==='register'){
      if(u.length<3)return msg('Tên tài khoản cần ít nhất 3 ký tự.');
      if(!NAME_NEW_RE.test($('au').value)||u==='room')return msg('Tên tài khoản chỉ gồm chữ thường (a-z), số và dấu _ (3-10 ký tự).');
      if(!okMail)return msg('Email chưa đúng định dạng.');
      if(p.length<6)return msg('Mật khẩu cần ít nhất 6 ký tự.');
      if(p!==p2)return msg('Hai mật khẩu chưa giống nhau.');
      job=api.register(u,em,p).then(enter);
    }else{
      if(!okMail)return msg('Email chưa đúng định dạng.');
      job=api.forgot(em).then(function(){msg('Nếu email này đã đăng ký, liên kết đặt lại mật khẩu đã được gửi.',true)});
    }
    busy=true;$('ab').disabled=true;
    job.catch(function(err){msg(errMsg(err))}).then(function(){busy=false;$('ab').disabled=false});
  });

  $('out').addEventListener('click',function(){
    var p=stopRoom();
    $('room').hidden=true;$('auth').hidden=false;
    $('ap').value='';$('ap2').value='';show('login');$('ae').focus();
    p.then(function(){return auth.signOut()}).catch(noop);
  });

  /* ---- Mỗi trình duyệt chỉ mở được 1 tab (nên chỉ có 1 tài khoản) ---- */
  var tabOk=false;
  function takeTab(cb){
    if(!(navigator.locks&&navigator.locks.request)){cb(true);return}   // trình duyệt quá cũ: bỏ qua
    navigator.locks.request('phongchung-tab',{ifAvailable:true},function(lock){
      if(!lock){cb(false);return}
      cb(true);
      return new Promise(function(){});   // giữ khóa cho đến khi đóng tab
    });
  }
  function autoLogin(user){
    if(!tabOk||!user||busy||started)return;
    busy=true;
    loadAccount(user).then(enter).catch(function(e){msg(errMsg(e))}).then(function(){busy=false});
  }
  function checkTab(n){
    takeTab(function(ok){
      if(ok){
        tabOk=true;$('dup').hidden=true;
        if(!started)$('auth').hidden=false;
        if(auth&&auth.currentUser)autoLogin(auth.currentUser);
        return;
      }
      if(n>0){setTimeout(function(){checkTab(n-1)},400);return}   // tải lại trang: đợi tab cũ nhả khóa
      $('auth').hidden=true;$('room').hidden=true;$('dup').hidden=false;
    });
  }
  $('dupr').addEventListener('click',function(){checkTab(0)});

  // Tab đang ngủ/ẩn rồi quay lại: kiểm tra ngay trên server xem có nơi khác đã đăng nhập chưa
  document.addEventListener('visibilitychange',function(){
    if(document.hidden||!started||!mySess||!auth||!auth.currentUser)return;
    fs.doc('accounts/'+auth.currentUser.uid).get({source:'server'}).then(function(s){
      var a=s.data();
      if(a&&a.sess&&mySess&&a.sess!==mySess&&started)kickSess();
    }).catch(noop);
  });

  // Tự đăng nhập lại khi mở lại trang (Firebase nhớ phiên)
  if(auth)auth.onAuthStateChanged(autoLogin);
  show('login');
  checkTab(3);
})();
