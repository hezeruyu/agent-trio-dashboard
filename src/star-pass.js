// Local idle play. No dispatch data, network or shared timer with live handoffs.
(() => {
  'use strict';
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(n, hi));
  const lerp = (a, b, t) => a + (b - a) * t;
  const tau = Math.PI * 2;

  // A ballistic arc in screen space. Reserve the top edge for the whole
  // star, even when the mini window has only a few pixels above a horn.
  function arc(from, to, t, radius) {
    const height = Math.max(0, Math.min(Math.min(from.y, to.y) - radius - 3,
      Math.abs(to.x - from.x) * .38 + radius));
    return {x:lerp(from.x, to.x, t), y:lerp(from.y, to.y, t) - 4 * height * t * (1 - t)};
  }

  // Visit each partner on an unattended round. A deliberate pass may cross
  // the middle seat or revisit a previous holder.
  function nextSeat(seats, holder, seen) {
    return seats.filter(seat => seat!==holder && !seen.has(seat))
      .sort((a,b)=>Math.abs(a.x-holder.x) - Math.abs(b.x-holder.x))[0];
  }

  // A rounded five-point silhouette, in local coordinates with radius 32.
  function starPath() {
    const points = Array.from({length:10}, (_, i)=>{
      const angle=i*tau/10 - Math.PI/2, r=i%2 ? 20.8 : 36;
      return {x:Math.cos(angle)*r,y:Math.sin(angle)*r};
    });
    const path=new Path2D();
    points.forEach(({x,y},i)=>{
      const a=points[(i+9)%10], b=points[(i+1)%10], round=i%2 ? .12 : .34;
      path[i?'lineTo':'moveTo'](lerp(x,a.x,round),lerp(y,a.y,round));
      path.quadraticCurveTo(x,y,lerp(x,b.x,round),lerp(y,b.y,round));
    });
    path.closePath();
    return path;
  }

  function brush(canvas, width, height, radius) {
    const ratio=Math.min(2,window.devicePixelRatio||1);
    canvas.width=Math.round(width*ratio);
    canvas.height=Math.round(height*ratio);
    const ctx=canvas.getContext('2d');
    ctx.scale(ratio,ratio);
    const shape=starPath(), trail=[], sparks=[];
    const colors=['#f3aa37','#ffcf51','#fff9cb','#84b9f9','#f5979b'];
    function dot(x,y,size,color) {
      ctx.fillStyle=color;
      ctx.beginPath();ctx.arc(x,y,size,0,tau);ctx.fill();
    }
    function glint(x,y,size,color,twist) {
      ctx.save();
      ctx.translate(x,y);ctx.rotate(twist);ctx.scale(size,size);
      ctx.beginPath();ctx.moveTo(0,-1.2);
      ctx.quadraticCurveTo(.12,-.14,.86,0);ctx.quadraticCurveTo(.12,.14,0,1.2);
      ctx.quadraticCurveTo(-.12,.14,-.86,0);ctx.quadraticCurveTo(-.12,-.14,0,-1.2);
      ctx.fillStyle=color;ctx.fill();ctx.restore();
    }
    function star(p, scale, angle, blink=false) {
      ctx.save();
      ctx.translate(p.x,p.y);
      const zoom=radius*scale/32;
      ctx.scale(zoom,zoom);
      ctx.rotate(angle);
      const halo=ctx.createRadialGradient(0,0,13,0,0,64);
      halo.addColorStop(0,'#ffdb65ad');halo.addColorStop(1,'#ffe87700');
      dot(0,0,64,halo);
      const fill=ctx.createLinearGradient(-6,-30,8,30);
      fill.addColorStop(0,'#fffac2');fill.addColorStop(.36,'#ffe269');
      fill.addColorStop(.72,'#ffc435');fill.addColorStop(1,'#ff9727');
      ctx.save();ctx.translate(0,2);ctx.lineWidth=5;
      ctx.strokeStyle='#fffefa';ctx.stroke(shape);
      ctx.fillStyle='#e68c26';ctx.fill(shape);ctx.restore();
      ctx.fillStyle=fill;ctx.fill(shape);ctx.lineWidth=1.5;
      ctx.strokeStyle='#ed9d25';ctx.stroke(shape);
      ctx.lineCap='round';ctx.beginPath();ctx.moveTo(-6,-18);ctx.lineTo(-2,-25);
      ctx.strokeStyle='#fffce5';ctx.lineWidth=3;ctx.stroke();
      dot(-19,-9,2.1,'#fffce6');
      ctx.lineWidth=3.5;ctx.strokeStyle='#78451f';
      for (const x of [-8,8]) {
        ctx.beginPath();
        if(blink){ctx.moveTo(x-2,1);ctx.quadraticCurveTo(x,-3,x+2,1);}
        else {ctx.moveTo(x,-1.5);ctx.lineTo(x,1.5);}
        ctx.stroke();dot(x*1.5,5,2.7,'#f98a50a8');
      }
      ctx.lineWidth=2.1;ctx.beginPath();ctx.moveTo(-3,4);ctx.quadraticCurveTo(0,8,3,4);ctx.stroke();
      ctx.restore();
    }
    function burst(p,now,big=false) {
      const count=big?32:12;
      for(let i=0;i<count;i++){
        const angle=tau*i/count, speed=radius*(big?5.2:2.25)*(.65+.35*Math.sin(i*19)**2);
        sparks.push({p,now,dx:Math.cos(angle)*speed,dy:Math.sin(angle)*speed,
          life:(big?1020:560)+(i%4)*70, color:colors[i%(big?5:3)],i});
      }
    }
    function clear(now) {
      ctx.clearRect(0,0,width,height);
      while(trail.length && now-trail[0].now>305) trail.shift();
      for(let i=0;i<trail.length;i++){
        const {p,now:at}=trail[i], a=1-(now-at)/305;
        ctx.globalAlpha=a*.78;
        if(i) {
          const prev=trail[i-1].p;
          ctx.beginPath();ctx.moveTo(prev.x,prev.y);ctx.lineTo(p.x,p.y);
          ctx.strokeStyle='#ffcb52';ctx.lineWidth=radius*a*.53;ctx.lineCap='round';ctx.stroke();
          ctx.strokeStyle='#ffffeb';ctx.lineWidth=radius*a*.21;ctx.stroke();
        }
        if(Math.floor(at/22)%3===0) glint(p.x,p.y+Math.sin(at)*radius*.58,radius*.26*a,'#eca52b',a);
      }
      for(let i=sparks.length-1;i>=0;i--) {
        const s=sparks[i], t=(now-s.now)/s.life;
        if(t>=1){sparks.splice(i,1);continue;}
        const step=t*(2-t), x=s.p.x+s.dx*step, y=s.p.y+s.dy*step+radius*2.25*t*t;
        ctx.globalAlpha=Math.min(1,(1-t)*2.5);
        if(s.i%3) glint(x,y,radius*(.14+.15*(s.i%2))*(1-t*t),s.color,t*1.4);
        else dot(x,y,radius*.1*(1-t),s.color);
      }
      ctx.globalAlpha=1;
    }
    return {clear,burst,star,trail:(p,now)=>trail.push({p,now})};
  }

  function start(cast, first, done, changed) {
    const room=cast[0].shell.closest('.workroom');
    const frame=room.getBoundingClientRect();
    if (!frame.width || !frame.height) return null;
    const canvas=document.createElement('canvas');
    canvas.className='star-canvas';
    canvas.setAttribute('aria-hidden','true');
    const seats=cast.map(({agent,shell,pet})=>{
      const body=shell.querySelector('.actor-body');
      shell.dataset.star='watch';
      delete shell.dataset.lean;
      const box=body.getBoundingClientRect();
      return {agent,shell,pet,body, label:body.getAttribute('aria-label'),
        x:box.left-frame.left+box.width/2, top:box.top-frame.top, size:box.height};
    });
    const radius=clamp(Math.min(...seats.map(s=>s.size))*.125,13,35);
    for(const seat of seats){
      seat.y=Math.max(radius+4,seat.top-radius*.54);
      const clearance=document.documentElement.dataset.view==='mini'?38:64;
      const bubble=Math.max(3,seat.top-clearance)-(seat.shell.getBoundingClientRect().top-frame.top);
      seat.shell.style.setProperty('--call-top',bubble+'px');
      seat.body.setAttribute('aria-label','传星星给'+seat.shell.querySelector('strong').textContent);
    }
    const paint=brush(canvas,frame.width,frame.height,radius);
    const center={x:frame.width/2, y:Math.max(radius*1.5,Math.min(...seats.map(s=>s.y))*.46)};
    room.append(canvas);
    const seen=new Set();
    let phase='enter', since=performance.now(), holder=seats[first], target=holder;
    let queued=null, request, flight, duration, catches=0, closed=false;
    const wave=(seat,action,pose,label)=>{
      seat.shell.dataset.star=action;
      seat.pet.join(pose,label);
    };
    const look=(s,at)=>s.shell.style.setProperty('--look',String(Math.sign(at.x-s.x)));
    function watch(at) {
      for(const s of seats) {
        s.pet.hush();look(s,at);
        wave(s,s===at?'ready':'watch',s===at?'surprised':'listening',s===at?'准备接住':'看星星');
      }
    }
    function move(to) {
      if(phase==='finish' || phase==='cheer') {
        paint.burst(to,performance.now());
        return;
      }
      // Never send a pass back to its own destination. Tapping the current
      // player means "throw now", including when the star is still on its way.
      if(to===target) to=nextSeat(seats,target,seen) || seats[(seats.indexOf(target)+1)%seats.length];
      queued=to;
      for(const s of seats) {
        s.pet.hush();
        s.shell.toggleAttribute('data-picked',s===queued);
      }
      if(phase==='hold' || phase==='windup') look(holder,to);
      to.pet.say('传给我！');
    }
    function landed(now) {
      holder=target;
      seen.add(holder);
      catches++;
      phase='hold';since=now;
      paint.burst(holder,now);
      wave(holder,'catch','stretch','接住啦');
      for(const s of seats) {
        look(s,holder);
        if(s!==holder) wave(s,'watch','listening','等着接');
      }
      if (queued) look(holder,queued);
      else if (seen.size<seats.length) nextSeat(seats,holder,seen).pet.say(catches===1?'这边，这边！':'轮到我啦！');
      else seats.find(s=>s!==holder).pet.say('一起许愿吧！');
    }
    function launch(now,p) {
      const finish=!queued && seen.size===seats.length;
      target=finish?center:queued||nextSeat(seats,holder,seen);
      queued=null;
      for(const s of seats) {
        s.shell.removeAttribute('data-picked');
        s.pet.hush();look(s,target);
        if(s===target) wave(s,'ready','surprised','准备接住');
      }
      wave(holder,'throw','stretch',finish?'一起许愿':'传出去');
      phase=finish?'finish':'flight';
      if (finish) {
        changed();
        for(const s of seats) s.body.setAttribute('aria-label','为'+s.shell.querySelector('strong').textContent+'点亮星光');
      }
      since=now;flight=p;
      duration=finish?660:clamp(650+Math.abs(target.x-holder.x)*.54,730,1040);
    }
    function draw(now) {
      if(closed) return;
      if(document.hidden || document.querySelector('dialog[open]')) return done();
      const ms=Math.max(0,now-since);
      paint.clear(now);
      if(phase==='enter' || phase==='flight') {
        const entry=phase==='enter';
        const t=Math.min(1,ms/(entry?780:duration));
        const p=entry?{x:lerp(center.x,target.x,1-(1-t)**2),y:lerp(-radius,target.y,t*t)}
          :arc(flight,target,t,radius);
        if(t>.58 && target.shell.dataset.star!=='reach') wave(target,'reach','stretch','我来接');
        paint.trail(p,now);
        paint.star(p,entry ? .65+t*.35 : 1,entry?(t-1)*2.2:(t-1)*tau*Math.sign(target.x-flight.x));
        if(t===1) landed(now);
      } else if(phase==='hold') {
        const finish=seen.size===seats.length;
        const rise=radius*(.78+.52*Math.sin(ms*.007)+.25*Math.sin(ms*.012)) * Math.min(1,ms/175);
        const p={x:holder.x,y:Math.max(radius+3,holder.y-rise)};
        paint.star(p,1+.055*Math.sin(ms*.009),.14*Math.sin(ms*.006),ms<155);
        if(ms>440 && holder.shell.dataset.star==='catch') wave(holder,'hold','happy','接住啦');
        if(ms>=(queued ? 410 : finish ? 1260 : 1570)) {
          phase='windup';since=now;flight=p;
          look(holder,queued || nextSeat(seats,holder,seen) || center);
          wave(holder,'windup','hum','准备抛起');
        }
      } else if(phase==='windup') {
        const t=Math.min(1,ms/180);
        const p={x:holder.x,y:lerp(flight.y,holder.y,t)+radius*.24*Math.sin(t*Math.PI)};
        paint.star(p,1-.1*Math.sin(t*Math.PI),0,true);
        if(t===1) launch(now,p);
      } else if(phase==='finish') {
        const t=Math.min(1,ms/duration), ease=1-(1-t)**2;
        const p={x:lerp(flight.x,center.x,ease),y:lerp(flight.y,center.y,ease)};
        paint.trail(p,now);paint.star(p,1+t*.42,t*tau,true);
        if(t===1) {
          phase='cheer';since=now;paint.burst(center,now,true);
          for(const s of seats) {look(s,s);wave(s,'watch','surprised','哇！');}
        }
      } else {
        for(const s of seats){
          const t=clamp((ms-50)/500,0,1);
          if(t<1) paint.star(arc(center,s,t,radius*.55),.55,t*tau);
          else if(s.shell.dataset.star!=='cheer') {
            wave(s,'cheer','stretch','好耶！');
            paint.burst(s,now);
          } else if(ms>870 && s.shell.dataset.pose!=='happy') wave(s,'cheer','happy','好耶！');
        }
        if(ms>=1720) return done();
      }
      request=requestAnimationFrame(draw);
    }
    watch(target);
    request=requestAnimationFrame(draw);
    const size=new ResizeObserver(()=>{
      if(!closed && (Math.abs(room.clientWidth-frame.width)>1 || Math.abs(room.clientHeight-frame.height)>1)) done();
    });
    size.observe(room);
    return {
      pass(agent) {
        const to=seats.find(s=>s.agent===agent);
        if(!to || closed) return false;
        move(to);
        return true;
      },
      finishing:()=>phase==='finish' || phase==='cheer',
      stop() {
        closed=true;
        cancelAnimationFrame(request);
        size.disconnect();
        canvas.remove();
        for(const {shell,body,label} of seats) {
          body.setAttribute('aria-label',label);
          delete shell.dataset.star;
          shell.removeAttribute('data-picked');
          shell.style.removeProperty('--look');
          shell.style.removeProperty('--call-top');
        }
      }
    };
  }
  window.trioStarPass={start,arc,nextSeat};
})();
